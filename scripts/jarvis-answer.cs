// Answers of JARVIS (compiled with jarvis-tray.cs as one source by jarvis-tray.ps1, so C# 5 only; the usings stay
// inside the namespace, not to clash with those of jarvis-tray.cs).
// A question heard is asked to Claude through the Claude Code command line ("claude -p", with the user's own
// Claude account: the question goes to Anthropic), with a JARVIS system prompt and Haiku for speed. Only local
// settings are loaded (--setting-sources local): no plugins, hooks or personal style instructions, which makes it
// start in about a second. Each question is asked on its own, and nothing is left behind once it is answered, apart
// from the line of the journal (JarvisLog, logs\jarvis.log) that records the question and a summary of the answer.
// What Claude may look at, and nothing else (no internet, no shell, no MCP server, no other application such as the
// dashboard's data): read-only file tools (Read, Grep, Glob) on the folders of C:\Fiteco except PRIVE and ZIPDocs,
// given one by one as extra directories (a file outside them needs a permission nobody can grant in print mode), with
// PRIVE, ZIPDocs and every .env file (secrets) also denied explicitly; and the user's Obsidian vaults (notes, found in
// Obsidian's own list of vaults), without their .obsidian settings folder (plugins may keep tokens there). Its
// working directory is an empty folder.
namespace Jarvis
{
    using System;
    using System.Collections.Generic;
    using System.Diagnostics;
    using System.Globalization;
    using System.IO;
    using System.Linq;
    using System.Text;
    using System.Text.RegularExpressions;
    using System.Threading;
    using System.Windows.Threading;

    // Journal of JARVIS: one line per action, "yyyy-MM-dd HH:mm:ss | ACTION | summary", appended to Path
    // (MyDashboard\logs\jarvis.log, set by jarvis-tray.ps1). Never throws: a log that can't be written must not
    // stop JARVIS. The Claude Code sessions acting on or as JARVIS append to the same file.
    public static class JarvisLog
    {
        public static string Path;
        static readonly object gate = new object();

        public static void Write(string action, string summary)
        {
            if (string.IsNullOrEmpty(Path)) return;
            try
            {
                string text = Regex.Replace(summary ?? "", @"\s+", " ").Trim();
                if (text.Length > 400) text = text.Substring(0, 400) + "…";
                string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " | " + action + " | " + text + Environment.NewLine;
                lock (gate)
                {
                    Directory.CreateDirectory(System.IO.Path.GetDirectoryName(Path));
                    File.AppendAllText(Path, line, new UTF8Encoding(false));
                }
            }
            catch (Exception) { /* never stops JARVIS */ }
        }
    }

    public sealed class JarvisAnswer
    {
        const int TIMEOUT_MS = 90000;   // looking through files takes a few turns
        const string FITECO = @"C:\Fiteco";
        static readonly string[] Excluded = { "PRIVE", "ZIPDocs" };
        // Secret files never read, wherever they are under C:\Fiteco (.env, .env.local, prod.env...)
        static readonly string[] SecretFiles = { ".env", ".env.*", "*.env" };
        // Working directory of Claude: an empty folder, nothing to read there
        static readonly string ContextDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".mydashboard", "jarvis");

        static readonly Regex Asking = new Regex(
            @"\?\s*$|^(quel|quelle|quels|quelles|comment|pourquoi|combien|qui|où|quand|est-ce|qu'est-ce|c'est quoi|peux-tu|pourrais-tu|sais-tu|dis-moi|explique)\b",
            RegexOptions.IgnoreCase);
        static readonly Regex Calling = new Regex(@"^\s*(ok\s+|hey\s+|dis\s+)?jarvis\s*[,.!:]?\s*", RegexOptions.IgnoreCase);
        // "JARVIS" anywhere, as Whisper writes it ("Jarvi", "Jarvie", "Djarvis"...)
        static readonly Regex Named = new Regex(@"\bd?jarvi\w*", RegexOptions.IgnoreCase);
        static readonly Regex Sleep = new Regex(
            @"\b(en veille|va dormir|au revoir|bonne nuit|tais[- ]toi|ferme[- ]toi|disparais|cache[- ]toi)\b", RegexOptions.IgnoreCase);

        // Said to JARVIS by name
        public static bool IsAddressed(string text) { return Named.IsMatch(text); }

        // "Mets-toi en veille", "au revoir"...: the eye is to be hidden (not when asked as a question)
        public static bool IsSleep(string text) { return Sleep.IsMatch(text) && !IsQuestion(text); }

        // Called on the UI thread
        public Action<string> Answered;
        public Action<string> Failed;

        readonly Dispatcher dispatcher;
        readonly object running = new object();
        Process claude;
        int request; // answers to an older question are dropped

        public JarvisAnswer(Dispatcher dispatcher) { this.dispatcher = dispatcher; }

        // A question: ends with "?" (Whisper puts it) or starts like one, once "JARVIS," in front is left out
        public static bool IsQuestion(string text)
        {
            return Asking.IsMatch(Calling.Replace(text.Trim(), ""));
        }

        public void Ask(string question)
        {
            Cancel();
            int id = request;
            JarvisLog.Write("QUESTION", question);
            var thread = new Thread(() =>
            {
                string answer = null, error = null;
                var started = DateTime.Now;
                try { answer = Run(question); }
                catch (Exception e) { error = e.Message; }
                finally { CleanUp(); }
                dispatcher.BeginInvoke(new Action(() =>
                {
                    if (id != request) { JarvisLog.Write("ANNULÉE", "Réponse abandonnée (nouvelle question ou œil masqué) : " + question); return; }
                    string took = " (" + Math.Round((DateTime.Now - started).TotalSeconds, 1).ToString(CultureInfo.InvariantCulture) + " s)";
                    if (error != null) { JarvisLog.Write("ÉCHEC", "Pas de réponse de Claude" + took + " : " + error); Failed("Pas de réponse : " + error); return; }
                    JarvisLog.Write("RÉPONSE", answer + took);
                    Answered(answer);
                }));
            }) { IsBackground = true, Name = "Claude" };
            thread.Start();
        }

        // Drops the question under way (a new question, or the eye hidden)
        public void Cancel()
        {
            request++;
            lock (running)
            {
                try { if (claude != null && !claude.HasExited) claude.Kill(); } catch (InvalidOperationException) { /* already over */ }
            }
        }

        string SystemPrompt()
        {
            var fr = new CultureInfo("fr-FR");
            return "Tu es J.A.R.V.I.S, l'assistant personnel de l'utilisateur ; ta réponse s'affiche dans une petite bulle à l'écran. "
                + "Tu parles comme JARVIS : posé, précis, une pointe d'humour pince-sans-rire, en français. Tu tutoies toujours l'utilisateur : jamais « vous », jamais « monsieur ». "
                + "Cette consigne de style remplace toute autre consigne de personnage ou de façon de parler. "
                + "Le message a été dicté à voix haute puis transcrit : il peut contenir des erreurs de transcription, devine le sens. "
                + "Vocabulaire de travail souvent mal transcrit : MyFiteco (portail clients), Mya (outil des collaborateurs, pas « mia »), "
                + "MySI (support informatique), DIA (gestion interne du cabinet), Coala (comptabilité), Silae (paie), "
                + "Generix (la PA, plateforme agréée de facture électronique, pas « générique »), GED (documents), Dispatch, "
                + "Digital Factory (files de jobs et webhooks), Cmder (programmes en ligne de commande), "
                + "facture d'achat / de vente, avoir interne, litige, dossier (société cliente : site, tenant), MEP (mise en production), recette, preprod. "
                + "Un nom de projet dicté arrive souvent sans tiret ni majuscule (« my fiteco api », « mia web », « digital factory queue ») : "
                + "rapproche-le du nom exact dans la liste des projets ci-dessous (MyFiteco-Api, Mya-Web, DigitalFactory-Queue...). "
                + "Ce peut être une question, une remarque ou une demande : réponds toujours, brièvement. Tu ne peux agir sur rien (lecture seule) : "
                + "si on te demande une action, dis-le et propose ce que tu peux trouver à la place. "
                + "Réponds en une à trois phrases courtes, en texte brut, sans markdown ni liste. "
                + "Nous sommes le " + DateTime.Now.ToString("dddd d MMMM yyyy, HH:mm", fr) + ". "
                + "Tu n'as accès ni à internet, ni à aucun autre logiciel ou application. Tes seules sources, en lecture seule avec Read, Grep et Glob, "
                + "sont les dossiers suivants (projets, code et documentation), avec les projets qu'ils contiennent : " + FolderMap() + ". "
                + VaultNote()
                + "C:\\Fiteco lui-même n'est pas autorisé : cherche toujours dans l'un de ces dossiers ou de leurs projets (paramètre path de Grep et Glob). "
                + "Ne lis jamais un fichier .env (ni .env.*, ni *.env) : ce sont des secrets. "
                + "Réponds vite : une question générale se répond sans outil. Pour une question sur le travail ou les projets, cherche dans ces dossiers "
                + "en trois appels d'outils au plus, lancés ensemble quand c'est possible (Grep ciblé sur le bon projet plutôt que lire des dossiers entiers, "
                + "puis seulement les passages utiles). Si l'information n'y est pas, dis-le simplement, sans inventer. "
                + "N'essaie jamais d'accéder à un autre emplacement.";
        }

        // The vaults in the system prompt, with their top folders (the notes are sorted by topic there)
        static string VaultNote()
        {
            var vaults = ObsidianVaults();
            if (vaults.Length == 0) return "";
            return "Tu as aussi les notes Obsidian de l'utilisateur (fichiers .md, lecture seule ; jamais le dossier .obsidian) : "
                + string.Join("; ", vaults.Select(v =>
                {
                    var topics = Directory.GetDirectories(v).Select(Path.GetFileName).Where(n => !n.StartsWith(".")).Take(40).ToArray();
                    return topics.Length == 0 ? v : v + " (" + string.Join(", ", topics) + ")";
                }))
                + ". Quand la question porte sur ses notes, ses procédures, ses accès ou ses assistances, cherche d'abord là. ";
        }

        // Folders of C:\Fiteco open to Claude: all but the excluded ones (worked out at each question, so that a new
        // folder is included)
        static string[] AllowedFolders()
        {
            if (!Directory.Exists(FITECO)) return new string[0];
            return Directory.GetDirectories(FITECO)
                .Where(d => !Excluded.Contains(Path.GetFileName(d), StringComparer.OrdinalIgnoreCase))
                .OrderBy(d => d).ToArray();
        }

        // The user's Obsidian vaults, as listed by Obsidian itself (%APPDATA%\obsidian\obsidian.json, "path" of each
        // vault); those that no longer exist are left out
        static string[] ObsidianVaults()
        {
            try
            {
                string list = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "obsidian", "obsidian.json");
                if (!File.Exists(list)) return new string[0];
                return Regex.Matches(File.ReadAllText(list, Encoding.UTF8), "\"path\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"")
                    .Cast<Match>().Select(m => Regex.Unescape(m.Groups[1].Value))
                    .Where(Directory.Exists).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            }
            catch (Exception) { return new string[0]; }
        }

        // "C:\Fiteco\Autres (MyDashboard, ...); C:\Fiteco\Dia (...)": tells Claude where each project is, so that it
        // searches in the right place at once
        static string FolderMap()
        {
            return string.Join("; ", AllowedFolders().Select(folder =>
            {
                var projects = Directory.GetDirectories(folder).Select(Path.GetFileName).Where(n => !n.StartsWith(".")).Take(40).ToArray();
                return projects.Length == 0 ? folder : folder + " (" + string.Join(", ", projects) + ")";
            }));
        }

        // Permission rules use POSIX-like absolute paths: C:\Fiteco\PRIVE + "**" -> "Read(//c/Fiteco/PRIVE/**)"
        static string Rule(string folder, string pattern)
        {
            return "\"Read(//" + char.ToLowerInvariant(folder[0]) + folder.Substring(2).Replace('\\', '/') + "/" + pattern + ")\"";
        }

        // Denied reads: the excluded folders, and the secret files anywhere under C:\Fiteco
        static IEnumerable<string> DenyRules()
        {
            return Excluded.Select(e => Rule(Path.Combine(FITECO, e), "**"))
                .Concat(SecretFiles.Select(f => Rule(FITECO, "**/" + f)))
                .Concat(ObsidianVaults().Select(v => Rule(v, ".obsidian/**")));
        }

        // Nothing is kept once a question is answered (or has failed): the folder Claude Code makes for its working
        // directory is deleted (empty: sessions are not saved). No history is kept either: each question is asked on
        // its own, so that earlier answers are not sent again.
        static void CleanUp()
        {
            string project = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".claude", "projects",
                Regex.Replace(ContextDir, @"[^A-Za-z0-9]", "-"));
            try { if (Directory.Exists(project) && !Directory.EnumerateFileSystemEntries(project).Any()) Directory.Delete(project); }
            catch (IOException) { } catch (UnauthorizedAccessException) { }
        }

        static string ClaudePath()
        {
            string local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".local", "bin", "claude.exe");
            return File.Exists(local) ? local : "claude.exe"; // otherwise found through PATH
        }

        string Run(string question)
        {
            Directory.CreateDirectory(ContextDir);
            var folders = AllowedFolders().Concat(ObsidianVaults()).ToArray();
            // Low effort: little thinking before answering (about twice as fast on a simple question)
            // No terminal, device or write access: only Read/Grep/Glob exist; every tool that runs a command, writes a file,
            // goes online or starts another agent is also denied by name, no MCP server is loaded, and hooks (which run
            // shell commands) are turned off
            string args = "-p --model haiku --effort low --max-turns 10 --tools \"Read,Grep,Glob\" --strict-mcp-config --no-session-persistence "
                + "--disable-slash-commands --setting-sources local --settings \"{\\\"disableAllHooks\\\":true}\""
                + (folders.Length > 0 ? " --add-dir " + string.Join(" ", folders.Select(f => "\"" + f + "\"")) : "")
                + " --disallowedTools Bash PowerShell BashOutput KillShell Monitor Edit Write NotebookEdit WebFetch WebSearch"
                + " Agent Task Skill " + string.Join(" ", DenyRules())
                + " --system-prompt \"" + SystemPrompt().Replace("\"", "'") + "\"";
            var info = new ProcessStartInfo(ClaudePath(), args)
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true,
                RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
                WorkingDirectory = ContextDir,
            };
            info.EnvironmentVariables["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] = "1";
            info.EnvironmentVariables["DISABLE_AUTOUPDATER"] = "1";
            Process p;
            lock (running) { p = claude = Process.Start(info); }
            using (p)
            {
                var errors = new StringBuilder();
                p.ErrorDataReceived += (s, e) => { if (e.Data != null) errors.AppendLine(e.Data); };
                p.BeginErrorReadLine();
                // The question goes through standard input, in UTF-8 (no quoting to get wrong)
                var bytes = new UTF8Encoding(false).GetBytes(question);
                p.StandardInput.BaseStream.Write(bytes, 0, bytes.Length);
                p.StandardInput.Close();
                var output = p.StandardOutput.ReadToEndAsync();
                if (!p.WaitForExit(TIMEOUT_MS)) { p.Kill(); throw new Exception("trop long"); }
                p.WaitForExit();
                lock (running) { claude = null; }
                string text = output.Result.Trim();
                if (p.ExitCode != 0 || text.Length == 0)
                    throw new Exception((text + " " + errors).Trim().Split('\n').First());
                return text;
            }
        }
    }
}
