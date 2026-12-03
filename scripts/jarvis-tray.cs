// JARVIS on the Windows taskbar (compiled by jarvis-tray.ps1 with Add-Type, so C# 5 only).
// - A ring in the notification area (among the hidden icons), the cyan of the dashboard's JARVIS mode: bright while
//   the eye is shown, dull otherwise. Left click: show/hide the eye; right click: menu.
// - Ctrl+Shift+Alt+J (global hotkey) shows the eye of JARVIS over the screen, the same combination hides it.
// - The eye is the core of the JARVIS mode (public/jarvis.js): rings turning at their own speeds, the seconds filling
//   the ring around the disc, an iris that blinks now and then. The window is transparent, always on top and
//   click-through, so it never gets in the way.
// - As soon as the eye is shown, the microphone listens; what is said is transcribed locally by Whisper
//   (jarvis-voice.cs) as it is spoken, shown in a bubble at the top right of the eye, until 1.5 s of silence; the eye
//   pulses with the voice. Claude (jarvis-answer.cs) answers in a second bubble a question, a sentence naming
//   JARVIS, or anything said after Shift+Space (while the eye is shown), which starts a new listening session.
//   "Mets-toi en veille" (and the like) hides the eye.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using System.Windows.Threading;

public static class JarvisTray
{
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint modifiers, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hWnd, int index);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr hWnd, int index, int value);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string className, string windowName);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    delegate IntPtr KeyboardProc(int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int hook, KeyboardProc proc, IntPtr module, uint threadId);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    [StructLayout(LayoutKind.Sequential)] struct KBDLLHOOKSTRUCT { public uint vkCode, scanCode, flags, time; public IntPtr extraInfo; }
    const int WH_KEYBOARD_LL = 13, WM_KEYDOWN = 0x100, WM_KEYUP = 0x101, WM_SYSKEYDOWN = 0x104, WM_SYSKEYUP = 0x105;
    const uint LLKHF_INJECTED = 0x10, VK_SPACE = 0x20, WM_QUIT = 0x12;
    [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hWnd, uint min, uint max);
    [DllImport("user32.dll")] static extern bool PostThreadMessage(uint threadId, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public int x, y; }

    const int HOTKEY_ID = 0x4A41; // "JA"
    const uint MOD_ALT = 0x1, MOD_CONTROL = 0x2, MOD_SHIFT = 0x4, MOD_NOREPEAT = 0x4000, VK_J = 0x4A;
    const int WM_HOTKEY = 0x0312, GWL_EXSTYLE = -20;
    const int WS_EX_TRANSPARENT = 0x20, WS_EX_TOOLWINDOW = 0x80, WS_EX_LAYERED = 0x80000, WS_EX_NOACTIVATE = 0x08000000;
    const uint SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOACTIVATE = 0x10;
    static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    const double SIZE = 460; // window size; the eye is drawn on a 400 x 400 canvas, like the SVG of the dashboard (the
                             // margin leaves room for it to swell with the voice)

    static readonly Color Cyan = Color.FromRgb(0x00, 0xE5, 0xFF);
    static readonly Color White = Color.FromRgb(0xEA, 0xFF, 0xFF);

    static Application app;
    static Window window;
    static System.Windows.Forms.NotifyIcon trayIcon;
    static bool hotkeyTaken;
    static System.Windows.Forms.ToolStripMenuItem toggleItem;
    static HwndSource hotkeyWindow;
    static readonly List<Canvas> rings = new List<Canvas>(); // from the centre outwards
    static TranslateTransform lidMove;
    static Path seconds;
    // The eye following the voice: the whole eye and (more) its core swell with loudness, the glow brightens with it
    // and changes colour with intonation (deep blue for low, cyan for usual, white for high), the pupil narrows on
    // high notes and widens on low ones
    static ScaleTransform eyeScale, coreScale, pupilScale;
    static Canvas eyeCanvas;
    static DropShadowEffect eyeGlow;
    static bool hearing, followingVoice;
    static double loudTarget, loud, pitchTarget = 0.5, pitch = 0.5;
    static DateTime lastVoiced;
    static readonly Color Low = Color.FromRgb(0x2A, 0x5B, 0xFF);
    static DispatcherTimer secondsTimer, blinkTimer;
    static readonly Random random = new Random();
    static bool active, busy;

    // Voice (jarvis-voice.cs): heard until 1.5 s of silence, transcribed by Whisper as it is spoken, shown in a bubble beside the eye
    static Jarvis.JarvisVoice voice;
    static KeyboardProc keyboardProc; // kept referenced: the hook calls it from native code
    static IntPtr keyboardHook = IntPtr.Zero;
    static Thread hookThread;
    static uint hookThreadId;
    static volatile bool spaceSwallowed; // the Space of a Shift+Space, kept from the other apps until released
    static bool listening;
    static HudBubble heardBubble, answerBubble;
    static Jarvis.JarvisAnswer answers; // questions answered by Claude (jarvis-answer.cs)

    public static void Run()
    {
        app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        BuildBackdrop();
        BuildWindow();
        BuildTrayIcon();
        BuildBubble();
        RegisterHotkey();
        app.Exit += delegate { Jarvis.JarvisLog.Write("ARRÊT", "JARVIS quitté (menu Quitter ou fin de session)"); Cleanup(); };
        Jarvis.JarvisLog.Write("DÉMARRAGE", "JARVIS lancé dans la zone de notification (Ctrl+Maj+Alt+J pour l'œil)");
        app.Run();
    }

    // ---------- Icon in the notification area ----------

    // A ring in the cyan of the dashboard's JARVIS mode, in the notification area (Windows puts a new icon among
    // the hidden icons): bright while the eye is shown, dull otherwise. Left click: show/hide the eye; right click: menu.
    static void BuildTrayIcon()
    {
        toggleItem = new System.Windows.Forms.ToolStripMenuItem { ShortcutKeyDisplayString = "Ctrl+Maj+Alt+J" };
        toggleItem.Click += delegate { Toggle(); };
        var menu = new System.Windows.Forms.ContextMenuStrip();
        menu.Items.Add(toggleItem);
        menu.Items.Add(new System.Windows.Forms.ToolStripSeparator());
        menu.Items.Add("Quitter", null, delegate { app.Shutdown(); });
        trayIcon = new System.Windows.Forms.NotifyIcon { ContextMenuStrip = menu };
        trayIcon.MouseClick += (sender, e) => { if (e.Button == System.Windows.Forms.MouseButtons.Left) Toggle(); };
        UpdateTrayIcon();
        trayIcon.Visible = true;
    }

    static void UpdateTrayIcon()
    {
        var old = trayIcon.Icon;
        trayIcon.Icon = RingIcon(active);
        if (old != null) { DestroyIcon(old.Handle); old.Dispose(); }
        trayIcon.Text = hotkeyTaken ? "J.A.R.V.I.S · Ctrl+Maj+Alt+J pris : clic pour l'œil"
            : active ? "J.A.R.V.I.S · actif" : "J.A.R.V.I.S · en veille (Ctrl+Maj+Alt+J)";
        toggleItem.Text = active ? "Masquer l'œil" : "Afficher l'œil";
    }

    // The ring drawn at the size of the notification area's icons: a tube with a thin core, and a halo when lit
    static System.Drawing.Icon RingIcon(bool lit)
    {
        int size = System.Windows.Forms.SystemInformation.SmallIconSize.Width;
        using (var bmp = new System.Drawing.Bitmap(size, size))
        using (var g = System.Drawing.Graphics.FromImage(bmp))
        {
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            float s = size, w = s * 0.14f, inset = s * 0.18f;
            var ring = new System.Drawing.RectangleF(inset, inset, s - 2 * inset, s - 2 * inset);
            var tube = lit ? System.Drawing.Color.FromArgb(0x00, 0xE5, 0xFF) : System.Drawing.Color.FromArgb(70, 140, 156);
            var core = lit ? System.Drawing.Color.FromArgb(0xEA, 0xFF, 0xFF) : System.Drawing.Color.FromArgb(120, 170, 180);
            if (lit)
                for (int i = 3; i >= 1; i--)
                    using (var halo = new System.Drawing.Pen(System.Drawing.Color.FromArgb(40, tube), w + i * s * 0.07f))
                        g.DrawEllipse(halo, ring);
            using (var pen = new System.Drawing.Pen(tube, w)) g.DrawEllipse(pen, ring);
            using (var pen = new System.Drawing.Pen(core, Math.Max(1f, w * 0.35f))) g.DrawEllipse(pen, ring);
            return System.Drawing.Icon.FromHandle(bmp.GetHicon());
        }
    }

    // ---------- Global hotkey ----------

    // A message-only window receives WM_HOTKEY
    static void RegisterHotkey()
    {
        var p = new HwndSourceParameters("JarvisHotkey") { ParentWindow = new IntPtr(-3) }; // HWND_MESSAGE
        hotkeyWindow = new HwndSource(p);
        hotkeyWindow.AddHook(HotkeyHook);
        if (!RegisterHotKey(hotkeyWindow.Handle, HOTKEY_ID, MOD_CONTROL | MOD_SHIFT | MOD_ALT | MOD_NOREPEAT, VK_J))
            { hotkeyTaken = true; UpdateTrayIcon(); }
    }

    static IntPtr HotkeyHook(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == WM_HOTKEY && wParam.ToInt32() == HOTKEY_ID) { Toggle(); handled = true; }
        return IntPtr.Zero;
    }

    static void Cleanup()
    {
        if (hotkeyWindow != null) { UnregisterHotKey(hotkeyWindow.Handle, HOTKEY_ID); hotkeyWindow.Dispose(); }
        if (trayIcon != null) { trayIcon.Visible = false; trayIcon.Dispose(); } // otherwise it lingers until hovered
    }

    // ---------- Show / hide ----------

    static void Toggle()
    {
        if (busy) return;
        if (active) Hide(); else Show();
    }

    // The core unfolds ring after ring from the centre outwards, each one turning into place
    static void Show()
    {
        Jarvis.JarvisLog.Write("AFFICHAGE", "Œil affiché, micro ouvert");
        active = true;
        UpdateTrayIcon();
        var area = SystemParameters.WorkArea;
        window.Left = area.Left + (area.Width - SIZE) / 2;
        window.Top = area.Top + (area.Height - SIZE) / 2;
        ShowBackdrop(); // before the eye, so that the eye and the bubbles stay above it
        window.Show();
        // A bubble still shown from the last time is brought back above the veil
        foreach (var b in new[] { heardBubble, answerBubble })
            if (b.Win.IsVisible) { b.Win.Topmost = false; b.Win.Topmost = true; }
        UpdateSeconds();
        secondsTimer.Start();
        ScheduleBlink();
        StartListening();
        var ease = new QuarticEase { EasingMode = EasingMode.EaseOut };
        for (int i = 0; i < rings.Count; i++)
        {
            var begin = TimeSpan.FromMilliseconds(i * 70);
            var duration = TimeSpan.FromMilliseconds(650);
            Animate(rings[i], 0.3, 1, -120, 0, 0, 1, begin, duration, ease);
        }
    }

    // ---------- Voice ----------

    // The microphone opens as soon as the eye is shown; what is said is transcribed as it is spoken, and 1.5 s of
    // silence after speech end the request.
    // While the eye is shown, Shift+Space belongs to JARVIS (a low-level keyboard hook keeps it from the other apps)
    // and starts a new listening session. A new request replaces the bubbles and drops the one before.
    static void StartListening()
    {
        if (voice == null)
        {
            voice = new Jarvis.JarvisVoice(app.Dispatcher);
            // What was said so far shows up while speaking; it stays (faint) while the end is transcribed
            voice.Partial = text => { partialShown = text; if (listening) heardBubble.Show(text, true, 3600); };
            voice.Transcribing = () => ShowBubble(partialShown != null ? partialShown + " …" : "Transcription…", true);
            voice.Transcribed = OnTranscribed;
            voice.Ready = () => { if (listening && partialShown == null) heardBubble.Show("Je t'écoute…", true, 3600); };
            voice.Silence = EndListening;
            voice.Failed = message => { Jarvis.JarvisLog.Write("ERREUR MICRO", message); StopHearing(); ShowBubble(message, false); };
            voice.Heard = (loudness, intonation) =>
            {
                // A sudden rise in loudness (a syllable hit) sends a ripple out of the core
                if (loudness - loudTarget > 0.2 && loudness > 0.4) Ripple(loudness);
                loudTarget = loudness;
                if (intonation >= 0) { pitchTarget = intonation; lastVoiced = DateTime.Now; }
            };
            answers = new Jarvis.JarvisAnswer(app.Dispatcher);
            answers.Answered = text => { heardBubble.Show(lastHeard, false, 45); answerBubble.Show(text, false, 45); };
            answers.Failed = message => answerBubble.Show(message, false, 20);
        }
        StartHook();
        Listen();
    }

    // A listening session: the microphone stays open until 1.5 s of silence follow speech
    static string partialShown; // text transcribed so far in this session (null: nothing yet)
    static bool requested;      // session started by Shift+Space: what is said is for JARVIS, question or not
    static void ListenOnRequest() { Listen(); requested = true; }
    static void Listen()
    {
        partialShown = null;
        requested = false;
        if (!active || !voice.Begin()) return;
        listening = true;
        answers.Cancel();
        answerBubble.Hide();
        heardBubble.Show("Ouverture du micro…", true, 3600); // "Je t'écoute…" once it delivers sound (voice.Ready)
        Hearing(true);
    }

    static void EndListening()
    {
        if (!listening) return;
        StopHearing();
        if (active) voice.End();
    }

    static void StopHearing()
    {
        listening = false;
        Hearing(false);
    }

    // The hook runs on a thread of its own: Windows silently skips (and may remove) a low-level hook whose thread is
    // slow to answer, and the UI thread is busy drawing the eye. Its callbacks only post work to the UI thread.
    static void StartHook()
    {
        if (hookThread != null) return;
        if (keyboardProc == null) keyboardProc = OnKey;
        var ready = new ManualResetEvent(false);
        hookThread = new Thread(() =>
        {
            hookThreadId = GetCurrentThreadId();
            keyboardHook = SetWindowsHookEx(WH_KEYBOARD_LL, keyboardProc, GetModuleHandle(null), 0);
            ready.Set();
            MSG m;
            while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) { }
            UnhookWindowsHookEx(keyboardHook);
            keyboardHook = IntPtr.Zero;
        }) { IsBackground = true, Name = "Keyboard hook" };
        hookThread.Start();
        ready.WaitOne();
    }

    static void StopHook()
    {
        if (hookThread == null) return;
        PostThreadMessage(hookThreadId, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
        hookThread = null;
    }

    static void StopListening()
    {
        StopHook();
        spaceSwallowed = false;
        StopHearing();
        if (voice != null) voice.Cancel();
        if (answers != null) answers.Cancel();
        HideBubble();
    }

    // What was said: shown; a question also gets an answer from Claude, in a second bubble below
    static string lastHeard = "";
    static void OnTranscribed(string text)
    {
        if (text.Length == 0) { bool r = requested; Listen(); requested = r; return; } // nothing understood: listening again
        lastHeard = text;
        if (Jarvis.JarvisAnswer.IsSleep(text))
        {
            Jarvis.JarvisLog.Write("ACTION", "Mise en veille demandée à la voix : " + text);
            if (!busy) Hide();
            return;
        }
        // Answered: anything said after Shift+Space, a question, or a sentence naming JARVIS; the rest (talk heard in
        // the room once the eye opened) is only shown
        if (!requested && !Jarvis.JarvisAnswer.IsQuestion(text) && !Jarvis.JarvisAnswer.IsAddressed(text))
        {
            Jarvis.JarvisLog.Write("ENTENDU", "Pas pour JARVIS (ni question, ni son nom, ni Maj+Espace), affiché seulement : " + text);
            ShowBubble(text, false);
            return;
        }
        heardBubble.Show(text, false, 90);
        answerBubble.Show("Réflexion…", true, 90);
        answers.Ask(text);
    }

    // Must answer at once (Windows drops slow hooks): the work is posted to the UI thread. Only Shift+Space (without
    // Ctrl, Alt or Windows) is taken; its repeats and its release are kept from the other apps too.
    static IntPtr OnKey(int code, IntPtr message, IntPtr data)
    {
        if (code >= 0)
        {
            var key = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(data, typeof(KBDLLHOOKSTRUCT));
            int msg = message.ToInt32();
            if (key.vkCode == VK_SPACE && (key.flags & LLKHF_INJECTED) == 0)
            {
                bool down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN, up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
                if (down && spaceSwallowed) return new IntPtr(1); // key repeat
                if (down && KeyHeld(0x10) && !ModifierHeld())
                {
                    spaceSwallowed = true;
                    app.Dispatcher.BeginInvoke(new Action(ListenOnRequest));
                    return new IntPtr(1);
                }
                if (up && spaceSwallowed)
                {
                    spaceSwallowed = false;
                    return new IntPtr(1);
                }
            }
        }
        return CallNextHookEx(keyboardHook, code, message, data);
    }

    static bool KeyHeld(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

    static bool ModifierHeld()
    {
        foreach (int vk in new[] { 0x11, 0x12, 0x5B, 0x5C }) // Ctrl, Alt, left and right Windows
            if (KeyHeld(vk)) return true;
        return false;
    }

    // ---------- The eye following the voice ----------

    // While recording, the eye follows the voice on every frame drawn; afterwards it settles back, then stops
    static void Hearing(bool on)
    {
        hearing = on;
        if (!on) { loudTarget = 0; pitchTarget = 0.5; }
        if (!followingVoice)
        {
            followingVoice = true;
            CompositionTarget.Rendering += FollowVoice;
        }
    }

    static void FollowVoice(object sender, EventArgs e)
    {
        // A note held a while ago no longer counts: back to the usual pitch between words
        if (hearing && (DateTime.Now - lastVoiced).TotalMilliseconds > 400) pitchTarget = 0.5;
        // Quick to rise, slower to fall, like a VU meter
        loud += (loudTarget - loud) * (loudTarget > loud ? 0.45 : 0.12);
        pitch += (pitchTarget - pitch) * 0.15;

        eyeScale.ScaleX = eyeScale.ScaleY = 1 + 0.07 * loud;
        coreScale.ScaleX = coreScale.ScaleY = 1 + 0.38 * loud;
        pupilScale.ScaleX = pupilScale.ScaleY = 1 + (0.5 - pitch) * 0.9 * Math.Max(loud, 0.4);
        eyeGlow.BlurRadius = 8 + 32 * loud;
        eyeGlow.Opacity = 0.8 + 0.2 * loud;
        eyeGlow.Color = pitch < 0.5 ? Mix(Low, Cyan, pitch * 2) : Mix(Cyan, White, (pitch - 0.5) * 2);

        if (!hearing && loud < 0.005 && Math.Abs(pitch - 0.5) < 0.005)
        {
            loud = 0;
            pitch = 0.5;
            CompositionTarget.Rendering -= FollowVoice;
            followingVoice = false;
        }
    }

    // A ring of light leaving the core and fading out on the outer rings, brighter and thicker for a louder hit
    static DateTime lastRipple;
    static void Ripple(double strength)
    {
        if ((DateTime.Now - lastRipple).TotalMilliseconds < 160) return;
        lastRipple = DateTime.Now;
        var ring = Circle(90, null, new SolidColorBrush(eyeGlow.Color), 1 + 3 * strength);
        ring.Effect = new DropShadowEffect { Color = eyeGlow.Color, BlurRadius = 12, ShadowDepth = 0 };
        var grow = new ScaleTransform(1, 1, 200 - Canvas.GetLeft(ring), 200 - Canvas.GetTop(ring));
        ring.RenderTransform = grow;
        eyeCanvas.Children.Add(ring);
        var duration = TimeSpan.FromMilliseconds(700);
        var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
        var spread = new DoubleAnimation(1, 2.25, duration) { EasingFunction = ease };
        var fade = new DoubleAnimation(Math.Min(1, 0.4 + strength), 0, duration);
        fade.Completed += delegate { eyeCanvas.Children.Remove(ring); };
        grow.BeginAnimation(ScaleTransform.ScaleXProperty, spread);
        grow.BeginAnimation(ScaleTransform.ScaleYProperty, spread);
        ring.BeginAnimation(UIElement.OpacityProperty, fade);
    }

    static Color Mix(Color a, Color b, double t)
    {
        t = Math.Max(0, Math.Min(1, t));
        return Color.FromRgb((byte)(a.R + (b.R - a.R) * t), (byte)(a.G + (b.G - a.G) * t), (byte)(a.B + (b.B - a.B) * t));
    }

    // ---------- Bubbles ----------

    // HUD panels at the top right of the eye: what was heard, and below it JARVIS's answer to a question. The pair
    // stacks upwards from the outer ring. Click-through like the eye; each fades out after a while or with the eye.
    sealed class HudBubble
    {
        public readonly Window Win;
        readonly TextBlock text;
        readonly DispatcherTimer timer = new DispatcherTimer();

        public HudBubble(string title)
        {
            Win = new Window
            {
                WindowStyle = WindowStyle.None, AllowsTransparency = true, Background = Brushes.Transparent, Topmost = true,
                ShowInTaskbar = false, ShowActivated = false, Focusable = false, ResizeMode = ResizeMode.NoResize,
                SizeToContent = SizeToContent.WidthAndHeight, Title = "J.A.R.V.I.S · " + title.ToLowerInvariant(),
            };
            Win.SourceInitialized += delegate
            {
                var h = new WindowInteropHelper(Win).Handle;
                SetWindowLong(h, GWL_EXSTYLE, GetWindowLong(h, GWL_EXSTYLE) | WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE);
            };
            var label = new TextBlock
            {
                Text = "J.A.R.V.I.S · " + title, FontFamily = new FontFamily("Segoe UI"), FontSize = 10, FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(Cyan), Margin = new Thickness(0, 0, 0, 6),
                Effect = new DropShadowEffect { Color = Cyan, BlurRadius = 6, ShadowDepth = 0 },
            };
            text = new TextBlock
            {
                FontFamily = new FontFamily("Segoe UI"), FontSize = 16, TextWrapping = TextWrapping.Wrap, MaxWidth = 380,
                Foreground = new SolidColorBrush(Color.FromRgb(0xDF, 0xFC, 0xFF)),
            };
            var stack = new StackPanel();
            stack.Children.Add(label);
            stack.Children.Add(text);
            Win.Content = new Border
            {
                Margin = new Thickness(MARGIN), Padding = new Thickness(16, 12, 16, 14), CornerRadius = new CornerRadius(4), Child = stack,
                Background = new SolidColorBrush(Color.FromArgb(0xE6, 0x02, 0x13, 0x20)),
                BorderBrush = new SolidColorBrush(Color.FromArgb(0xB3, 0x00, 0xE5, 0xFF)), BorderThickness = new Thickness(1),
                Effect = new DropShadowEffect { Color = Cyan, BlurRadius = 18, ShadowDepth = 0, Opacity = 0.6 },
            };
            Win.SizeChanged += delegate { PlaceBubbles(); };
            timer.Tick += delegate { Hide(); };
        }

        public const double MARGIN = 16; // transparent margin around the panel, for its glow
        public bool Shown { get { return Win.IsVisible && Win.Opacity > 0; } }
        public bool Leaving { get; private set; }

        // pending: faint italics (listening, transcribing, thinking). An open bubble only changes its text; a closed
        // one fades in. It goes away after the given time.
        public void Show(string s, bool pending, double seconds)
        {
            text.Text = s;
            text.FontStyle = pending ? FontStyles.Italic : FontStyles.Normal;
            text.Opacity = pending ? 0.6 : 1;
            Leaving = false;
            if (!Win.IsVisible || Win.Opacity < 1)
            {
                Win.BeginAnimation(UIElement.OpacityProperty, null);
                Win.Opacity = 0;
                Win.Show();
                PlaceBubbles();
                Win.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(250)));
            }
            timer.Stop();
            timer.Interval = TimeSpan.FromSeconds(seconds);
            timer.Start();
        }

        public void Hide()
        {
            timer.Stop();
            if (!Win.IsVisible || Leaving) return;
            Leaving = true;
            var fade = new DoubleAnimation(0, TimeSpan.FromMilliseconds(300));
            fade.Completed += delegate { if (Leaving) { Win.Hide(); Leaving = false; PlaceBubbles(); } };
            Win.BeginAnimation(UIElement.OpacityProperty, fade);
        }
    }

    static void BuildBubble()
    {
        heardBubble = new HudBubble("TRANSCRIPTION");
        answerBubble = new HudBubble("RÉPONSE");
    }

    // Transcription bubble (kept as long as an answer is on its way or shown)
    static void ShowBubble(string text, bool pending) { heardBubble.Show(text, pending, pending ? 60 : 20); }
    static void HideBubble() { heardBubble.Hide(); answerBubble.Hide(); }

    // The lowest bubble shown has its lower left corner (inside its margin) on the outer ring, at its top right (45°);
    // the transcription sits just above the answer when both are shown. Kept on the screen.
    static void PlaceBubbles()
    {
        if (window == null || heardBubble == null || answerBubble == null) return;
        var area = SystemParameters.WorkArea;
        double m = HudBubble.MARGIN, gap = 8;
        double cornerX = window.Left + SIZE / 2 + 196 * 0.7071, cornerY = window.Top + SIZE / 2 - 196 * 0.7071;
        double bottom = cornerY + m; // lower edge of the lowest window
        foreach (var b in new[] { answerBubble, heardBubble })
        {
            if (!b.Win.IsVisible || (b == answerBubble && b.Leaving)) continue;
            double w = b.Win.ActualWidth, h = b.Win.ActualHeight;
            b.Win.Left = Math.Max(area.Left, Math.Min(area.Right - w, cornerX - m));
            b.Win.Top = Math.Max(area.Top, Math.Min(area.Bottom - h, bottom - h));
            bottom = b.Win.Top + 2 * m - gap; // the next panel ends a gap above this one's
        }
    }

    // The core is sucked away: its rings, the outer ones first, whirl into the centre and fade out
    static void Hide()
    {
        Jarvis.JarvisLog.Write("MASQUAGE", "Œil masqué, micro fermé, question en cours abandonnée");
        active = false;
        busy = true;
        UpdateTrayIcon();
        StopListening();
        HideBackdrop();
        var ease = new CubicEase { EasingMode = EasingMode.EaseIn };
        for (int i = 0; i < rings.Count; i++)
        {
            int fromOutside = rings.Count - 1 - i;
            double turn = (fromOutside % 2 == 0 ? 1 : -1) * 280;
            Animate(rings[i], 1, 0.12, 0, turn, 1, 0, TimeSpan.FromMilliseconds(fromOutside * 16), TimeSpan.FromMilliseconds(600), ease);
        }
        var done = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(16 * rings.Count + 650) };
        done.Tick += delegate
        {
            done.Stop();
            window.Hide();
            secondsTimer.Stop();
            blinkTimer.Stop();
            busy = false;
        };
        done.Start();
    }

    static void Animate(Canvas ring, double scaleFrom, double scaleTo, double angleFrom, double angleTo, double opacityFrom, double opacityTo,
        TimeSpan begin, TimeSpan duration, IEasingFunction ease)
    {
        var group = (TransformGroup)ring.RenderTransform;
        var scale = (ScaleTransform)group.Children[0];
        var rotate = (RotateTransform)group.Children[1];
        Func<double, double, DoubleAnimation> anim = (from, to) => new DoubleAnimation(from, to, duration)
        {
            BeginTime = begin, EasingFunction = ease, FillBehavior = FillBehavior.HoldEnd,
        };
        scale.BeginAnimation(ScaleTransform.ScaleXProperty, anim(scaleFrom, scaleTo));
        scale.BeginAnimation(ScaleTransform.ScaleYProperty, anim(scaleFrom, scaleTo));
        rotate.BeginAnimation(RotateTransform.AngleProperty, anim(angleFrom, angleTo));
        ring.Opacity = opacityFrom;
        ring.BeginAnimation(UIElement.OpacityProperty, anim(opacityFrom, opacityTo));
    }

    // ---------- Backdrop ----------

    // While the eye is shown, every screen is dimmed by a dark veil (click-through like the eye, so the apps below
    // still work). It fades in with the eye and out with it.
    const double BACKDROP_OPACITY = 0.6;
    static Window backdrop;

    static void BuildBackdrop()
    {
        backdrop = new Window
        {
            WindowStyle = WindowStyle.None, AllowsTransparency = true, Topmost = true,
            Background = new SolidColorBrush(Color.FromRgb(0x00, 0x05, 0x0A)),
            ShowInTaskbar = false, ShowActivated = false, Focusable = false, ResizeMode = ResizeMode.NoResize,
            Title = "J.A.R.V.I.S · fond", Opacity = 0,
        };
        backdrop.SourceInitialized += delegate
        {
            var h = new WindowInteropHelper(backdrop).Handle;
            SetWindowLong(h, GWL_EXSTYLE, GetWindowLong(h, GWL_EXSTYLE) | WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE);
        };
    }

    static void ShowBackdrop()
    {
        // All the screens (read each time: a screen may have been plugged in or out)
        backdrop.Left = SystemParameters.VirtualScreenLeft;
        backdrop.Top = SystemParameters.VirtualScreenTop;
        backdrop.Width = SystemParameters.VirtualScreenWidth;
        backdrop.Height = SystemParameters.VirtualScreenHeight;
        backdrop.BeginAnimation(UIElement.OpacityProperty, null);
        backdrop.Opacity = 0;
        backdrop.Show();
        backdrop.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, BACKDROP_OPACITY, TimeSpan.FromMilliseconds(350)));
    }

    static void HideBackdrop()
    {
        var fade = new DoubleAnimation(0, TimeSpan.FromMilliseconds(600));
        fade.Completed += delegate { if (!active) backdrop.Hide(); };
        backdrop.BeginAnimation(UIElement.OpacityProperty, fade);
    }

    // ---------- The eye ----------

    static void BuildWindow()
    {
        window = new Window
        {
            WindowStyle = WindowStyle.None, AllowsTransparency = true, Background = Brushes.Transparent, Topmost = true,
            ShowInTaskbar = false, ShowActivated = false, Focusable = false, ResizeMode = ResizeMode.NoResize,
            Width = SIZE, Height = SIZE, Title = "J.A.R.V.I.S",
        };
        // Click-through, kept out of Alt+Tab and never activated
        window.SourceInitialized += delegate
        {
            var h = new WindowInteropHelper(window).Handle;
            SetWindowLong(h, GWL_EXSTYLE, GetWindowLong(h, GWL_EXSTYLE) | WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE);
        };
        var canvas = new Canvas
        {
            Width = 400, Height = 400, Margin = new Thickness((SIZE - 400) / 2), IsHitTestVisible = false,
        };
        eyeGlow = new DropShadowEffect { Color = Cyan, BlurRadius = 8, ShadowDepth = 0, Opacity = 0.8 };
        canvas.Effect = eyeGlow;
        eyeCanvas = canvas;
        eyeScale = new ScaleTransform(1, 1, 200, 200);
        canvas.RenderTransform = eyeScale;
        window.Content = canvas;

        // [radius, stroke width, dash pattern, turn duration in s (negative: the other way, 0: still), opacity, bright arc]
        // Same rings as public/jarvis.js, from the outside in
        var specs = new object[][]
        {
            new object[] { 196, 1, "2 4", 120, 0.8, false },
            new object[] { 184, 3, "60 20 4 20", -50, 0.9, false },
            new object[] { 176, 2.5, "180 926", -3.5, 1, true },
            new object[] { 168, 0.8, "", 0, 0.45, false },
            new object[] { 158, 10, "1 4", 80, 0.45, false },
            new object[] { 142, 2, "90 30 10 30", -30, 1, false },
            new object[] { 128, 6, "140 664", 2.2, 1, true },
            new object[] { 116, 0.8, "3 4", 60, 0.8, false },
            new object[] { 104, 14, "40 12", 24, 0.35, false },
            new object[] { 90, 1.2, "20 6", -18, 0.9, false },
        };
        var outer = new List<Canvas>();
        foreach (var r in specs)
            outer.Add(Ring(canvas, D(r[0]), D(r[1]), (string)r[2], D(r[3]), D(r[4]), (bool)r[5]));

        // Seconds ring around the disc, drawn as an arc from the top
        var secondsLayer = Layer(canvas);
        seconds = new Path { Stroke = new SolidColorBrush(White), StrokeThickness = 3 };
        secondsLayer.Children.Add(seconds);
        outer.Add(secondsLayer);

        // Disc and iris
        var center = Layer(canvas);
        var disc = Circle(72, new SolidColorBrush(Color.FromArgb(0xD9, 0x00, 0x11, 0x1A)), new SolidColorBrush(Cyan), 2);
        disc.Effect = new DropShadowEffect { Color = Cyan, BlurRadius = 12, ShadowDepth = 0 };
        center.Children.Add(disc);
        var discClip = new Canvas { Width = 400, Height = 400, Clip = new EllipseGeometry(new Point(200, 200), 70, 70) };
        center.Children.Add(discClip);
        var iris = new Canvas { Width = 400, Height = 400 };
        discClip.Children.Add(iris);

        var irisFill = new RadialGradientBrush();
        irisFill.GradientStops.Add(new GradientStop(Color.FromArgb(0xE6, 0xEA, 0xFF, 0xFF), 0.3));
        irisFill.GradientStops.Add(new GradientStop(Color.FromArgb(0xBF, 0x00, 0xE5, 0xFF), 0.55));
        irisFill.GradientStops.Add(new GradientStop(Color.FromArgb(0x73, 0x00, 0x77, 0xFF), 0.85));
        irisFill.GradientStops.Add(new GradientStop(Color.FromArgb(0x33, 0x00, 0xE5, 0xFF), 1));
        iris.Children.Add(Circle(38, irisFill, null, 0));

        // Fibres of the iris, slowly turning
        var fibres = new Canvas { Width = 400, Height = 400, Opacity = 0.55 };
        for (int i = 0; i < 36; i++)
        {
            double a = i / 36.0 * Math.PI * 2, r1 = i % 2 == 1 ? 17 : 15;
            fibres.Children.Add(new Line
            {
                X1 = 200 + Math.Cos(a) * r1, Y1 = 200 + Math.Sin(a) * r1, X2 = 200 + Math.Cos(a) * 36, Y2 = 200 + Math.Sin(a) * 36,
                Stroke = new SolidColorBrush(White), StrokeThickness = 0.8,
            });
        }
        Spin(fibres, 40);
        iris.Children.Add(fibres);

        var edge = Circle(38, null, new SolidColorBrush(Cyan), 2.5);
        edge.Effect = new DropShadowEffect { Color = Cyan, BlurRadius = 6, ShadowDepth = 0 };
        iris.Children.Add(edge);

        // Pupil breathing
        var pupil = Circle(13, new SolidColorBrush(Color.FromRgb(0x00, 0x08, 0x0D)), new SolidColorBrush(Cyan), 1.5);
        var breath = new ScaleTransform(1, 1);
        pupilScale = new ScaleTransform(1, 1);
        var pupilTransforms = new TransformGroup();
        pupilTransforms.Children.Add(breath);
        pupilTransforms.Children.Add(pupilScale);
        pupil.RenderTransformOrigin = new Point(0.5, 0.5);
        pupil.RenderTransform = pupilTransforms;
        var breathe = new DoubleAnimation(1, 1.25, TimeSpan.FromSeconds(2))
        {
            AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever, EasingFunction = new SineEase { EasingMode = EasingMode.EaseInOut },
        };
        breath.BeginAnimation(ScaleTransform.ScaleXProperty, breathe);
        breath.BeginAnimation(ScaleTransform.ScaleYProperty, breathe);
        iris.Children.Add(pupil);

        var glint = new Ellipse { Width = 8, Height = 8, Fill = Brushes.White, Opacity = 0.85 };
        Canvas.SetLeft(glint, 187);
        Canvas.SetTop(glint, 186);
        iris.Children.Add(glint);

        // Eyelid, clipped to the iris, above it until a blink brings it down
        var lidClip = new Canvas { Width = 400, Height = 400, Clip = new EllipseGeometry(new Point(200, 200), 40, 40) };
        var lid = new Canvas { Width = 400, Height = 400 };
        lidMove = new TranslateTransform(0, -100);
        lid.RenderTransform = lidMove;
        lid.Children.Add(new Path { Data = Geometry.Parse("M158 150 H242 V236 Q200 250 158 236 Z"), Fill = new SolidColorBrush(Color.FromRgb(0x02, 0x13, 0x20)) });
        lid.Children.Add(new Path
        {
            Data = Geometry.Parse("M158 236 Q200 250 242 236"), Stroke = new SolidColorBrush(Cyan), StrokeThickness = 2,
            Effect = new DropShadowEffect { Color = Cyan, BlurRadius = 5, ShadowDepth = 0 },
        });
        lidClip.Children.Add(lid);
        iris.Children.Add(lidClip);
        // The core swells with the voice: a third transform, after the two the show/hide animations use
        coreScale = new ScaleTransform(1, 1, 200, 200);
        ((TransformGroup)center.RenderTransform).Children.Add(coreScale);
        outer.Add(center);

        outer.Reverse();
        rings.AddRange(outer);

        secondsTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        secondsTimer.Tick += delegate { UpdateSeconds(); };
        blinkTimer = new DispatcherTimer();
        blinkTimer.Tick += delegate { Blink(); ScheduleBlink(); };
    }

    static double D(object o) { return Convert.ToDouble(o, CultureInfo.InvariantCulture); }

    // A full-size layer that the show/hide animations scale and turn around the centre
    static Canvas Layer(Canvas parent)
    {
        var layer = new Canvas { Width = 400, Height = 400 };
        var group = new TransformGroup();
        group.Children.Add(new ScaleTransform(1, 1, 200, 200));
        group.Children.Add(new RotateTransform(0, 200, 200));
        layer.RenderTransform = group;
        parent.Children.Add(layer);
        return layer;
    }

    // A circle centred on the canvas with its stroke on the radius (WPF draws a shape's stroke inside its bounds)
    static Ellipse Circle(double r, Brush fill, Brush stroke, double width)
    {
        var e = new Ellipse { Width = 2 * r + width, Height = 2 * r + width, Fill = fill, Stroke = stroke, StrokeThickness = width };
        Canvas.SetLeft(e, 200 - r - width / 2);
        Canvas.SetTop(e, 200 - r - width / 2);
        return e;
    }

    static Canvas Ring(Canvas parent, double r, double width, string dash, double turn, double opacity, bool arc)
    {
        var layer = Layer(parent);
        var e = Circle(r, null, new SolidColorBrush(arc ? White : Cyan), width);
        e.Opacity = opacity;
        // SVG dashes are in pixels, WPF dashes in multiples of the stroke width
        if (dash.Length > 0)
            e.StrokeDashArray = new DoubleCollection(dash.Split(' ').Select(x => double.Parse(x, CultureInfo.InvariantCulture) / width));
        if (arc)
        {
            e.StrokeDashCap = PenLineCap.Round;
            e.Effect = new DropShadowEffect { Color = Cyan, BlurRadius = 14, ShadowDepth = 0 };
        }
        if (turn != 0) Spin(e, turn);
        layer.Children.Add(e);
        return layer;
    }

    // Endless turn around the element's centre (negative duration: anticlockwise)
    static void Spin(FrameworkElement element, double seconds)
    {
        var rotate = new RotateTransform();
        element.RenderTransformOrigin = new Point(0.5, 0.5);
        element.RenderTransform = rotate;
        rotate.BeginAnimation(RotateTransform.AngleProperty,
            new DoubleAnimation(0, seconds > 0 ? 360 : -360, TimeSpan.FromSeconds(Math.Abs(seconds))) { RepeatBehavior = RepeatBehavior.Forever });
    }

    // The ring around the disc fills up with the seconds, clockwise from the top
    static void UpdateSeconds()
    {
        double angle = Math.Min((DateTime.Now.Second + 1) / 60.0 * 360, 359.9) * Math.PI / 180;
        var end = new Point(200 + 80 * Math.Sin(angle), 200 - 80 * Math.Cos(angle));
        var figure = new PathFigure { StartPoint = new Point(200, 120) };
        figure.Segments.Add(new ArcSegment(end, new Size(80, 80), 0, angle > Math.PI, SweepDirection.Clockwise, true));
        var geometry = new PathGeometry();
        geometry.Figures.Add(figure);
        seconds.Data = geometry;
    }

    static void ScheduleBlink()
    {
        blinkTimer.Stop();
        blinkTimer.Interval = TimeSpan.FromMilliseconds(random.Next(3000, 9000));
        blinkTimer.Start();
    }

    static void Blink()
    {
        var blink = new DoubleAnimationUsingKeyFrames { Duration = TimeSpan.FromMilliseconds(320) };
        blink.KeyFrames.Add(new EasingDoubleKeyFrame(-100, KeyTime.FromPercent(0)));
        blink.KeyFrames.Add(new EasingDoubleKeyFrame(0, KeyTime.FromPercent(0.4)));
        blink.KeyFrames.Add(new EasingDoubleKeyFrame(0, KeyTime.FromPercent(0.55)));
        blink.KeyFrames.Add(new EasingDoubleKeyFrame(-100, KeyTime.FromPercent(1)));
        lidMove.BeginAnimation(TranslateTransform.YProperty, blink);
    }
}
