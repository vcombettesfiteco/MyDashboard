// Voice of JARVIS (compiled with jarvis-tray.cs as one source by jarvis-tray.ps1, so C# 5 only; the usings stay
// inside the namespace, not to clash with those of jarvis-tray.cs).
// Begin() opens the default microphone (waveIn, 16 kHz mono 16-bit) and records, End() closes it and has whisper.cpp
// (whisper-cli.exe, run locally, nothing leaves the computer) transcribe the recording in French. Silence tells when
// 1.5 s of silence followed speech, so that the caller can end the recording. The microphone is only open between the
// two. While speech goes on, what was said so far is transcribed again and again (Partial, one at a time), so that it
// shows up as it is spoken; when the recording ends on silence and the last of these already holds all the speech,
// it is the final text at once, without another Whisper run. A new Begin() drops the request before it (its
// transcription is stopped and its result never shown).
// Whisper's files live in %USERPROFILE%\.mydashboard\whisper (see README.md).
namespace Jarvis
{
    using System;
    using System.Collections.Concurrent;
    using System.Collections.Generic;
    using System.Diagnostics;
    using System.IO;
    using System.Linq;
    using System.Runtime.InteropServices;
    using System.Text;
    using System.Text.RegularExpressions;
    using System.Threading;
    using System.Windows.Threading;

    public sealed class JarvisVoice
    {
        [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr handle, uint deviceId, ref WAVEFORMATEX format, IntPtr callback, IntPtr instance, uint flags);
        [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr handle, IntPtr header, int size);
        [DllImport("winmm.dll")] static extern int waveInUnprepareHeader(IntPtr handle, IntPtr header, int size);
        [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr handle, IntPtr header, int size);
        [DllImport("winmm.dll")] static extern int waveInStart(IntPtr handle);
        [DllImport("winmm.dll")] static extern int waveInReset(IntPtr handle);
        [DllImport("winmm.dll")] static extern int waveInClose(IntPtr handle);

        [StructLayout(LayoutKind.Sequential, Pack = 2)]
        struct WAVEFORMATEX { public ushort wFormatTag, nChannels; public uint nSamplesPerSec, nAvgBytesPerSec; public ushort nBlockAlign, wBitsPerSample, cbSize; }
        [StructLayout(LayoutKind.Sequential)]
        struct WAVEHDR { public IntPtr lpData; public uint dwBufferLength, dwBytesRecorded; public IntPtr dwUser; public uint dwFlags, dwLoops; public IntPtr lpNext, reserved; }

        const int RATE = 16000;
        const int FRAME_BYTES = RATE * 2 / 20; // one buffer = 50 ms, so that the eye follows the voice closely
        const int BUFFERS = 40;
        const uint WAVE_MAPPER = 0xFFFFFFFF, WHDR_DONE = 0x1;
        const int MIN_BYTES = RATE * 2 * 3 / 10;  // under 0.3 s: nothing to transcribe
        const int MAX_BYTES = RATE * 2 * 30;      // Whisper reads 30 s at most: the rest is left out
        const double MIN_PEAK = 300;              // loudest 50 ms (RMS of 16-bit samples) under this: nothing was said
        const int MIN_LAG = RATE / 400, MAX_LAG = RATE / 70; // voice pitch looked for between 70 and 400 Hz
        const double MAX_GAIN = 20;               // a quiet microphone is turned up to this much before Whisper

        static readonly string WhisperDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".mydashboard", "whisper");
        static readonly string WavPath = Path.Combine(Path.GetTempPath(), "jarvis-voice.wav"); // deleted after each transcription
        static readonly int HeaderSize = Marshal.SizeOf(typeof(WAVEHDR));
        static readonly int FlagsOffset = (int)Marshal.OffsetOf(typeof(WAVEHDR), "dwFlags");
        static readonly int RecordedOffset = (int)Marshal.OffsetOf(typeof(WAVEHDR), "dwBytesRecorded");
        // What Whisper tends to "hear" in noise or silence (subtitle credits of its training videos)
        static readonly Regex Hallucination = new Regex(@"^\W*$|sous-titr|amara\.org|merci d'avoir regardé|abonnez-vous|^\(.*\)$|^\[.*\]$", RegexOptions.IgnoreCase);

        // Called on the UI thread: the recording is being transcribed / the text (empty: nothing understood) / an error
        public Action Transcribing;
        public Action<string> Transcribed;
        public Action<string> Failed;
        // Called on the UI thread for every 50 ms recorded: loudness (0 to 1, against the loudest heard lately) and
        // intonation (0 = low, 0.5 = the speaker's usual pitch, 1 = high; -1 when the sound is not voiced)
        public Action<double, double> Heard;
        // Called on the UI thread when the microphone delivers its first sound: speaking can start
        public Action Ready;
        // Called on the UI thread (once per recording) when, after speech, SILENCE_MS of silence were heard, or when
        // the recording is full: the caller then ends it with End()
        public Action Silence;
        // Called on the UI thread while recording: the text of what was said so far
        public Action<string> Partial;

        const int SILENCE_MS = 1500;
        const int PARTIAL_MS = 700; // a new partial transcription at most this often, once the one before is done
        // Partial transcriptions of the current recording (UI thread only)
        long voicedLength;          // length of the recording at the end of the last frame of speech
        long partialLength;         // length sent in the partial transcription under way, or in the last one
        bool partialRunning, endWaiting; // endWaiting: End() waits for the partial under way, which holds all the speech
        string partialText;         // text of the last partial transcription done (null: none)
        long partialTextLength;     // length of the recording it was made from
        DateTime lastPartial;
        const int LEAD_BYTES = RATE * 2 / 2; // before anything is said, only the last 0.5 s is kept
        double loudest = 1000, usualPitch = 0; // follow the microphone's level and the speaker's voice
        double noise;                          // background level, to tell speech from the room
        bool spoke, silenceSignalled;
        int silentMs;

        readonly Dispatcher dispatcher;
        readonly DispatcherTimer poll;
        readonly BlockingCollection<Request> queue = new BlockingCollection<Request>();
        MemoryStream recording = new MemoryStream(); // a new one per recording (the last one may still be closing)
        bool ready;
        readonly object running = new object();
        Process whisper; // the transcription under way, stopped by a new request
        IntPtr device = IntPtr.Zero;
        IntPtr[] headers;
        int next;
        int session; // results of an older request are dropped

        // Dropped: a partial transcription no longer needed (skipped if not started yet, its result left out)
        sealed class Request { public int Session; public byte[] Pcm; public bool Partial; public volatile bool Dropped; }
        Request currentPartial;

        public JarvisVoice(Dispatcher dispatcher)
        {
            this.dispatcher = dispatcher;
            // Normal priority: at Background, the animations of the eye would starve it
            poll = new DispatcherTimer(DispatcherPriority.Normal, dispatcher) { Interval = TimeSpan.FromMilliseconds(25) };
            poll.Tick += delegate { Drain(); };
            var worker = new Thread(Work) { IsBackground = true, Name = "Whisper" };
            worker.Start();
        }

        public bool Recording { get { return device != IntPtr.Zero; } }

        public static string MissingWhisper()
        {
            if (!File.Exists(CliPath())) return "whisper-cli.exe introuvable dans " + WhisperDir + "\\bin\\Release";
            if (ModelPath() == null) return "Aucun modèle ggml-*.bin dans " + WhisperDir;
            return null;
        }

        // Opens the microphone and records; the request before is dropped. False when it could not start.
        // The microphone takes a moment to deliver its first sound (close to a second on some laptops): Ready is
        // called then, so that the user knows when to speak.
        public bool Begin()
        {
            Cancel();
            string missing = MissingWhisper();
            if (missing != null) { Failed(missing); return false; }
            var format = new WAVEFORMATEX { wFormatTag = 1, nChannels = 1, nSamplesPerSec = RATE, nAvgBytesPerSec = RATE * 2, nBlockAlign = 2, wBitsPerSample = 16 };
            int err = waveInOpen(out device, WAVE_MAPPER, ref format, IntPtr.Zero, IntPtr.Zero, 0);
            if (err != 0) { device = IntPtr.Zero; Failed("Micro indisponible (erreur waveIn " + err + ")."); return false; }
            headers = new IntPtr[BUFFERS];
            for (int i = 0; i < BUFFERS; i++)
            {
                var h = new WAVEHDR { lpData = Marshal.AllocHGlobal(FRAME_BYTES), dwBufferLength = FRAME_BYTES };
                headers[i] = Marshal.AllocHGlobal(HeaderSize);
                Marshal.StructureToPtr(h, headers[i], false);
                waveInPrepareHeader(device, headers[i], HeaderSize);
                waveInAddBuffer(device, headers[i], HeaderSize);
            }
            next = 0;
            ready = false;
            spoke = silenceSignalled = false;
            silentMs = 0;
            voicedLength = partialLength = partialTextLength = 0;
            partialRunning = endWaiting = false;
            partialText = null;
            recording = new MemoryStream();
            waveInStart(device);
            poll.Start();
            return true;
        }

        // Closes the microphone and sends what was recorded to Whisper (unless nothing was said). Ended on silence, all
        // the speech was seen by WatchSilence: a partial transcription holding all of it is the final text (done:
        // given at once; under way: waited for). Otherwise (ended by hand, mid-speech) the whole recording is sent.
        public void End()
        {
            if (!Recording) return;
            int id = session;
            var rec = recording;
            bool allSeen = silenceSignalled;
            long spoken = voicedLength;
            Close(true, () =>
            {
                if (id != session) return;
                byte[] pcm = rec.ToArray();
                if (pcm.Length < MIN_BYTES || PeakLevel(pcm) < MIN_PEAK) { Transcribed(""); return; }
                if (allSeen && !string.IsNullOrEmpty(partialText) && partialTextLength >= spoken) { Transcribed(partialText); return; }
                Transcribing();
                if (allSeen && partialRunning && partialLength >= spoken) { endWaiting = true; return; }
                StopPartial();
                queue.Add(new Request { Session = id, Pcm = pcm });
            });
        }

        // While speech goes on: what was said so far is sent to Whisper, at most every PARTIAL_MS, one at a time
        void MaybePartial()
        {
            if (Partial == null || !spoke || silenceSignalled || partialRunning || voicedLength <= partialLength) return;
            if ((DateTime.Now - lastPartial).TotalMilliseconds < PARTIAL_MS || recording.Length < MIN_BYTES) return;
            byte[] pcm = recording.ToArray();
            partialRunning = true;
            partialLength = pcm.Length;
            lastPartial = DateTime.Now;
            currentPartial = new Request { Session = session, Pcm = pcm, Partial = true };
            queue.Add(currentPartial);
        }

        // A partial transcription is done (UI thread): shown, or the final text when End() waits for it
        void PartialDone(string text, string error)
        {
            partialRunning = false;
            if (error == null) { partialText = text; partialTextLength = partialLength; }
            if (endWaiting)
            {
                endWaiting = false;
                if (error == null && text.Length > 0) Transcribed(text);
                else Transcribed(""); // not understood: listening again
                return;
            }
            if (error == null && text.Length > 0 && Recording) Partial(text);
        }

        // The partial transcription under way is not needed any more: stopped, so that the final one runs at once
        void StopPartial()
        {
            if (!partialRunning) return;
            partialRunning = false;
            currentPartial.Dropped = true;
            lock (running)
            {
                try { if (whisper != null && !whisper.HasExited) whisper.Kill(); } catch (InvalidOperationException) { /* already over */ }
            }
        }

        // Drops everything: recording, transcription under way, result to come
        public void Cancel()
        {
            session++;
            if (Recording) Close(false, null);
            lock (running)
            {
                try { if (whisper != null && !whisper.HasExited) whisper.Kill(); } catch (InvalidOperationException) { /* already over */ }
            }
        }

        // Stopping a microphone can take half a second: it is done on another thread, which reads what the buffers
        // still hold (keep), frees them, then calls closed back on the UI thread. A new recording can start meanwhile.
        void Close(bool keep, Action closed)
        {
            poll.Stop();
            var dev = device;
            var hdrs = headers;
            int first = next;
            var rec = recording;
            device = IntPtr.Zero;
            ThreadPool.QueueUserWorkItem(delegate
            {
                waveInReset(dev); // hands back every buffer, the one being filled with what it holds so far
                for (int n = 0, i = first; keep && n < BUFFERS && (Marshal.ReadInt32(hdrs[i], FlagsOffset) & WHDR_DONE) != 0; n++, i = (i + 1) % BUFFERS)
                {
                    int length = Marshal.ReadInt32(hdrs[i], RecordedOffset);
                    if (length <= 0 || rec.Length + length > MAX_BYTES) continue;
                    var frame = new byte[length];
                    Marshal.Copy(Marshal.ReadIntPtr(hdrs[i]), frame, 0, length);
                    rec.Write(frame, 0, length);
                }
                foreach (var h in hdrs)
                {
                    waveInUnprepareHeader(dev, h, HeaderSize);
                    Marshal.FreeHGlobal(((WAVEHDR)Marshal.PtrToStructure(h, typeof(WAVEHDR))).lpData);
                    Marshal.FreeHGlobal(h);
                }
                waveInClose(dev);
                if (closed != null) dispatcher.BeginInvoke(closed);
            });
        }

        // The buffers come back filled in the order they were given: keep each finished one, then hand it back
        void Drain()
        {
            for (int n = 0; device != IntPtr.Zero && n < BUFFERS && (Marshal.ReadInt32(headers[next], FlagsOffset) & WHDR_DONE) != 0; n++)
            {
                var h = headers[next];
                int length = Marshal.ReadInt32(h, RecordedOffset);
                if (length > 0 && recording.Length + length <= MAX_BYTES)
                {
                    var frame = new byte[length];
                    Marshal.Copy(Marshal.ReadIntPtr(h), frame, 0, length);
                    recording.Write(frame, 0, length);
                    if (!ready) { ready = true; if (Ready != null) Ready(); }
                    WatchSilence(frame);
                    if (Heard != null) Analyse(frame);
                }
                Marshal.WriteInt32(h, FlagsOffset, Marshal.ReadInt32(h, FlagsOffset) & ~(int)WHDR_DONE);
                waveInAddBuffer(device, h, HeaderSize);
                next = (next + 1) % BUFFERS;
            }
            if (device != IntPtr.Zero) MaybePartial();
        }

        // End of speech: a frame is speech when clearly above the background level (followed quickly downwards,
        // slowly upwards). Before anything is said, the recording only keeps its last LEAD_BYTES; once something was
        // said, SILENCE_MS without speech (or a full recording) signals Silence. Posted, not called: the caller closes
        // the microphone, which must not happen in the middle of Drain.
        void WatchSilence(byte[] frame)
        {
            double sum = 0;
            int n = frame.Length / 2;
            for (int i = 0; i < n; i++) { double s = BitConverter.ToInt16(frame, i * 2); sum += s * s; }
            double level = n == 0 ? 0 : Math.Sqrt(sum / n);
            noise = noise <= 0 ? level : level < noise ? noise * 0.8 + level * 0.2 : noise * 0.998 + level * 0.002;
            bool voiced = level >= Math.Max(MIN_PEAK, noise * 3);
            if (voiced) { spoke = true; silentMs = 0; voicedLength = recording.Length; }
            else if (spoke) silentMs += frame.Length * 1000 / (RATE * 2);
            else if (recording.Length > 2 * LEAD_BYTES)
            {
                byte[] all = recording.ToArray();
                recording = new MemoryStream();
                recording.Write(all, all.Length - LEAD_BYTES, LEAD_BYTES);
            }
            if (spoke && !silenceSignalled && (silentMs >= SILENCE_MS || recording.Length + FRAME_BYTES > MAX_BYTES))
            {
                silenceSignalled = true;
                if (Silence != null) dispatcher.BeginInvoke(Silence);
            }
        }

        // Loudness against the loudest frame heard lately (which slowly fades, so that the scale follows the microphone
        // and the voice), and pitch by autocorrelation, compared (in semitones, ±6 mapped to 0..1) to the speaker's
        // usual pitch, itself followed over time
        void Analyse(byte[] frame)
        {
            int n = frame.Length / 2;
            var s = new double[n];
            double sum = 0;
            for (int i = 0; i < n; i++) { s[i] = BitConverter.ToInt16(frame, i * 2); sum += s[i] * s[i]; }
            double level = n == 0 ? 0 : Math.Sqrt(sum / n);
            loudest = Math.Max(Math.Max(MIN_PEAK, level), loudest * 0.995);
            double loudness = level < MIN_PEAK / 2 ? 0 : Math.Min(1, level / loudest);

            double intonation = -1;
            if (level >= MIN_PEAK && n > MAX_LAG * 2)
            {
                int bestLag = 0;
                double best = 0;
                for (int lag = MIN_LAG; lag <= MAX_LAG; lag++)
                {
                    double c = 0, e1 = 0, e2 = 0;
                    for (int i = 0; i + lag < n; i++) { c += s[i] * s[i + lag]; e1 += s[i] * s[i]; e2 += s[i + lag] * s[i + lag]; }
                    double r = c / Math.Sqrt(e1 * e2 + 1);
                    if (r > best) { best = r; bestLag = lag; }
                }
                if (best > 0.5)
                {
                    double pitch = (double)RATE / bestLag;
                    usualPitch = usualPitch == 0 ? pitch : usualPitch * 0.97 + pitch * 0.03;
                    double semitones = 12 * Math.Log(pitch / usualPitch, 2);
                    intonation = Math.Max(0, Math.Min(1, 0.5 + semitones / 12));
                }
            }
            Heard(loudness, intonation);
        }

        // Loudness of the loudest 50 ms
        static double PeakLevel(byte[] pcm)
        {
            double peak = 0;
            for (int start = 0; start + 1 < pcm.Length; start += FRAME_BYTES)
            {
                int end = Math.Min(pcm.Length - 1, start + FRAME_BYTES);
                double sum = 0;
                int n = 0;
                for (int i = start; i < end; i += 2, n++) { double s = BitConverter.ToInt16(pcm, i); sum += s * s; }
                if (n > 0) peak = Math.Max(peak, Math.Sqrt(sum / n));
            }
            return peak;
        }

        // ---------- Whisper (one request at a time, on its own thread) ----------

        static string CliPath() { return Path.Combine(WhisperDir, "bin", "Release", "whisper-cli.exe"); }

        // The large-v3-turbo model when it is there, otherwise the first ggml-*.bin found
        static string ModelPath()
        {
            if (!Directory.Exists(WhisperDir)) return null;
            var models = Directory.GetFiles(WhisperDir, "ggml-*.bin");
            return models.OrderBy(m => m.Contains("turbo") ? 0 : 1).FirstOrDefault();
        }

        void Work()
        {
            foreach (var request in queue.GetConsumingEnumerable())
            {
                if (request.Session != session || request.Dropped) continue;
                string text = null, error = null;
                try { text = Transcribe(request.Pcm); }
                catch (Exception e) { error = "Whisper : " + e.Message; }
                // The recording is not kept once transcribed
                finally { try { File.Delete(WavPath); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
                var r = request;
                dispatcher.BeginInvoke(new Action(() =>
                {
                    if (r.Session != session || r.Dropped) return;
                    if (r.Partial) PartialDone(text, error);
                    else if (error != null) Failed(error);
                    else Transcribed(text);
                }));
            }
        }

        // Whisper's initial prompt: the work vocabulary it would otherwise mishear (Mya heard as "mia", Generix as
        // "générique"...). Kept short (Whisper reads at most ~220 tokens of it) and without accents, since the
        // command line goes through the ANSI code page.
        const string Prompt = "Conversation avec JARVIS sur le travail chez Fiteco : MyFiteco, Mya, MySI, DIA, Coala, Silae, "
            + "Generix, la PA, Bridge, la GED, Dispatch, Digital Factory, Cmder, webhook, queue, facture d'achat, facture de vente, "
            + "avoir interne, litige, dossier, tenant, SIREN, SIRET, MEP, recette, preprod, release, merge, commit, Jira. "
            + "Projets : MyFiteco-Api, MyFiteco-Web, Myfiteco-Cmder, MyFiteco-Idp, MyFiteco-Notifier, MyFiteco-Export-Facture, "
            + "Mya-API, Mya-Web, Mya-Cmder, DIA-GestionInterne, DigitalFactory-Queue, DigitalFactory-Queue-Webhooks, "
            + "ged-facture-api, Lib-Generix, Lib-MyFitecoSchemas, Supervision-API, MyDashboard.";

        string Transcribe(byte[] pcm)
        {
            string wav = WavPath;
            Normalize(pcm);
            WriteWav(wav, pcm);
            double seconds = pcm.Length / 2.0 / RATE;
            // Whisper encodes a 30 s window (1500 positions) whatever the length: cut to the audio's length (plus a
            // margin), which makes a short sentence several times faster to transcribe
            int audioCtx = Math.Min(1500, (int)Math.Ceiling(seconds / 30 * 1500) + 128);
            int threads = Math.Max(4, Math.Min(12, Environment.ProcessorCount - 2));
            var info = new ProcessStartInfo(CliPath(), string.Format(
                "-m \"{0}\" -f \"{1}\" -l fr -nt -np -t {2} -ac {3} -bs 1 -bo 1 --prompt \"{4}\"", ModelPath(), wav, threads, audioCtx, Prompt))
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, WorkingDirectory = Path.GetDirectoryName(CliPath()),
            };
            Process p;
            lock (running) { p = whisper = Process.Start(info); }
            using (p)
            {
                p.ErrorDataReceived += delegate { };
                p.BeginErrorReadLine();
                string output = p.StandardOutput.ReadToEnd();
                p.WaitForExit();
                lock (running) { whisper = null; }
                if (p.ExitCode != 0) throw new Exception("code de sortie " + p.ExitCode);
                string text = string.Join(" ", output.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0));
                return Hallucination.IsMatch(text) ? "" : text;
            }
        }

        // Peak brought to 80 % of full scale (at most MAX_GAIN times louder): Whisper does better on a clear level
        static void Normalize(byte[] pcm)
        {
            int peak = 1;
            for (int i = 0; i + 1 < pcm.Length; i += 2) peak = Math.Max(peak, Math.Abs((int)BitConverter.ToInt16(pcm, i)));
            double gain = Math.Min(MAX_GAIN, 0.8 * short.MaxValue / peak);
            if (gain <= 1) return;
            for (int i = 0; i + 1 < pcm.Length; i += 2)
            {
                short s = (short)Math.Max(short.MinValue, Math.Min(short.MaxValue, BitConverter.ToInt16(pcm, i) * gain));
                pcm[i] = (byte)(s & 0xFF);
                pcm[i + 1] = (byte)((s >> 8) & 0xFF);
            }
        }

        static void WriteWav(string path, byte[] pcm)
        {
            using (var w = new BinaryWriter(File.Create(path)))
            {
                w.Write(Encoding.ASCII.GetBytes("RIFF")); w.Write(36 + pcm.Length); w.Write(Encoding.ASCII.GetBytes("WAVE"));
                w.Write(Encoding.ASCII.GetBytes("fmt ")); w.Write(16); w.Write((short)1); w.Write((short)1);
                w.Write(RATE); w.Write(RATE * 2); w.Write((short)2); w.Write((short)16);
                w.Write(Encoding.ASCII.GetBytes("data")); w.Write(pcm.Length); w.Write(pcm);
            }
        }
    }
}
