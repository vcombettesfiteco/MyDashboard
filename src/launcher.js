// "start:" and "open:" shortcuts: Windows Terminal layouts and local folders
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

// "start:" shortcut: opens a Windows Terminal window laid out for a project, one tab per app. Each tab uses the
// app's Windows Terminal profile (name, icon, tab color and folder come from it) and is split in two: the left pane
// runs the app (one or more commands stacked top to bottom), the right pane is a free shell in the same folder.
// Mya-API: "npm run watch" builds dist, then starts "tsc -w" and "tsc-alias -w", which rewrite all of dist once more
// (about a thousand files): nodemon started before that ends restarts over and over. So the watch output is copied
// to a log file, and "npm run serve" waits for "tsc -w" to say it is watching (after its first emit), plus a few
// seconds for tsc-alias to rewrite the import paths.
const MYA_API_WATCH_LOG = '$env:TEMP\\mya-api-watch.log';
const MYA_API_WATCH = `npm run watch | Tee-Object -FilePath ${MYA_API_WATCH_LOG}`;
const MYA_API_SERVE_AFTER_WATCH = [
  '$started = Get-Date',
  `$log = "${MYA_API_WATCH_LOG}"`,
  'Write-Host "En attente de npm run watch (tsc -w)..."',
  'while (-not ((Test-Path $log) -and (Get-Item $log).LastWriteTime -gt $started -and (Select-String -Path $log -SimpleMatch -Quiet "Watching for file changes"))) { Start-Sleep -Seconds 1 }',
  'Start-Sleep -Seconds 5',
  'npm run serve',
].join('; ');

const START_LAYOUTS = {
  mya: [
    { profile: 'Mya-API', commands: [MYA_API_WATCH, MYA_API_SERVE_AFTER_WATCH] },
    { profile: 'Mya-Web', commands: ['npm run serve'] },
    { profile: 'MyFiteco-API', commands: ['npm run serve'] },
  ],
  myf: [
    { profile: 'MyFiteco-Web', commands: ['npm run serve'] },
    { profile: 'MyFiteco-API', commands: ['npm run serve'] },
  ],
  // Local Azure blob storage (Azurite) on top, the app below
  mysi: [
    { profile: 'MySI', commands: ['npx --package azurite azurite-blob --location $HOME\\.azurite --skipApiVersionCheck', 'npm run dev'] },
  ],
};

// Windows Terminal arguments for a layout: new window, then per tab the first command, the free right pane,
// and the other commands split below the first one on the left; the first tab is shown at the end.
// Each command is passed base64-encoded: a ";" would split the Windows Terminal command line, and quotes do not
// survive it.
function startArgs(tabs) {
  const shell = (command) => ['powershell', '-NoExit', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')];
  const args = ['-w', 'new'];
  tabs.forEach((tab, i) => {
    if (i) args.push(';');
    args.push('new-tab', '-p', tab.profile, ...shell(tab.commands[0]));
    args.push(';', 'split-pane', '-V', '-p', tab.profile);
    // Back to the first (left) pane by its id: "move-focus left" is not applied reliably from the command line
    if (tab.commands.length > 1) args.push(';', 'focus-pane', '-t', '0');
    for (const command of tab.commands.slice(1)) args.push(';', 'split-pane', '-H', '-p', tab.profile, ...shell(command));
  });
  args.push(';', 'focus-tab', '-t', '0');
  return args;
}

function startLayout(name) {
  const tabs = START_LAYOUTS[name];
  if (!tabs) throw new Error(`Aucun démarrage défini pour « ${name} »`);
  spawn('wt.exe', startArgs(tabs), { detached: true, stdio: 'ignore', windowsHide: false }).unref();
}

// "open:" shortcut: opens a local folder in the Windows file explorer
const OPEN_FOLDERS = {
  mya: 'C:\\Fiteco\\Mya',
  myf: 'C:\\Fiteco\\MyFiteco',
  mysi: 'C:\\Fiteco\\MySI',
  lib: 'C:\\Fiteco\\Lib',
  autres: 'C:\\Fiteco\\Autres',
  intranet: 'C:\\wamp\\www',
};

function openFolder(name) {
  const folder = OPEN_FOLDERS[name];
  if (!folder) throw new Error(`Aucun dossier défini pour « ${name} »`);
  if (!fs.existsSync(folder)) throw new Error(`Dossier introuvable : ${folder}`);
  spawn('explorer.exe', [folder], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
}

// Journal shared with JARVIS itself (scripts/jarvis-answer.cs, JarvisLog): "yyyy-MM-dd HH:mm:ss | ACTION | summary"
const JARVIS_LOG = path.join(__dirname, '..', 'logs', 'jarvis.log');
function logJarvis(action, summary) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  try {
    fs.mkdirSync(path.dirname(JARVIS_LOG), { recursive: true });
    fs.appendFileSync(JARVIS_LOG, `${stamp} | ${action} | ${summary}\n`, 'utf8');
  } catch { /* a log that can't be written must not stop the restart */ }
}

// JARVIS on the taskbar (scripts/jarvis-tray.ps1): the running copy is stopped, then a new one is started by
// jarvis-tray.vbs (no console window), which picks up the latest jarvis-*.cs. Resolves once the new copy is started.
// The running copy is found with a read-only query (leaving out the query itself, whose command line holds the same
// name) and stopped from Node (no encoded PowerShell command).
const JARVIS_VBS = path.join(__dirname, '..', 'scripts', 'jarvis-tray.vbs');
const JARVIS_FIND = "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*jarvis-tray.ps1*' -and $_.ProcessId -ne $PID } | ForEach-Object { $_.ProcessId }";

function runningJarvis() {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', JARVIS_FIND], { windowsHide: true, timeout: 15000 },
      (err, stdout) => resolve(err ? [] : String(stdout).split(/\s+/).map(Number).filter((n) => n > 0)));
  });
}

async function restartJarvis() {
  logJarvis('RELANCE', 'Relance de JARVIS demandée depuis le dashboard (bouton Play du mode JARVIS)');
  for (const pid of await runningJarvis()) {
    try { process.kill(pid); } catch { /* already gone */ }
  }
  await new Promise((r) => setTimeout(r, 800));
  await new Promise((resolve, reject) => {
    const vbs = spawn('wscript.exe', [JARVIS_VBS], { detached: true, stdio: 'ignore', windowsHide: true });
    vbs.on('error', (e) => reject(new Error(`Relance de JARVIS impossible : ${e.message}`)));
    vbs.on('spawn', () => { vbs.unref(); resolve(); });
  });
}

module.exports = { startLayout, openFolder, restartJarvis };
