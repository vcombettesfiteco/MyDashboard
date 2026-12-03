// Automatic backups of the dashboard's own files, so that it can be rebuilt if the project folder is damaged.
// - The code (everything but node_modules, logs, .git and .env) is copied to BACKUP_DIR, one folder per day
//   (yyyy-mm-dd), only when it changed since the last backup; the BACKUP_KEEP latest are kept. By default BACKUP_DIR is
//   in OneDrive (Documents\MyDashboard-sauvegardes), so a copy survives the loss of this PC.
// - .env (identifiers) is never sent to OneDrive: it is copied next to the to-do reminders, in
//   %USERPROFILE%\.mydashboard\env-backup\.env.
// Runs at startup and at the refresh times (see server.js). Restoring: see README.md.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PROJECT_DIR = path.join(__dirname, '..');
const ONEDRIVE = process.env.OneDriveCommercial || process.env.OneDrive;
const DEFAULT_DIR = ONEDRIVE
  ? path.join(ONEDRIVE, 'Documents', 'MyDashboard-sauvegardes')
  : path.join(os.homedir(), '.mydashboard', 'backups');
const BACKUP_DIR = process.env.BACKUP_DIR || DEFAULT_DIR;
const BACKUP_KEEP = Number(process.env.BACKUP_KEEP) || 30;
const ENV_BACKUP = path.join(os.homedir(), '.mydashboard', 'env-backup', '.env');
const SKIPPED = new Set(['node_modules', 'logs', '.git', '.env']);
const STAMP_FILE = '.fingerprint';

// Files of the project to back up, relative paths
function projectFiles(dir = PROJECT_DIR, prefix = '') {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED.has(entry.name)) continue;
    const rel = path.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...projectFiles(path.join(dir, entry.name), rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files.sort();
}

// One hash for all the files' paths and contents: a new backup only when something changed
function fingerprint(files) {
  const hash = crypto.createHash('sha1');
  for (const rel of files) hash.update(rel).update('\0').update(fs.readFileSync(path.join(PROJECT_DIR, rel)));
  return hash.digest('hex');
}

function latestBackup() {
  if (!fs.existsSync(BACKUP_DIR)) return null;
  const days = fs.readdirSync(BACKUP_DIR).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort();
  return days.length ? path.join(BACKUP_DIR, days[days.length - 1]) : null;
}

function backupEnv() {
  const env = path.join(PROJECT_DIR, '.env');
  if (!fs.existsSync(env)) return;
  fs.mkdirSync(path.dirname(ENV_BACKUP), { recursive: true });
  fs.copyFileSync(env, ENV_BACKUP);
}

function backupNow() {
  try {
    backupEnv();
    const files = projectFiles();
    // A damaged project (the server itself missing) must not replace a good backup
    if (!files.includes('server.js') || !files.includes(path.join('src', 'page.js'))) {
      console.error('Sauvegarde ignorée : le projet semble incomplet');
      return;
    }
    const print = fingerprint(files);
    const latest = latestBackup();
    if (latest && fs.existsSync(path.join(latest, STAMP_FILE)) && fs.readFileSync(path.join(latest, STAMP_FILE), 'utf8') === print) return;

    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const target = path.join(BACKUP_DIR, day);
    const temp = `${target}.tmp`;
    fs.rmSync(temp, { recursive: true, force: true });
    for (const rel of files) {
      fs.mkdirSync(path.dirname(path.join(temp, rel)), { recursive: true });
      fs.copyFileSync(path.join(PROJECT_DIR, rel), path.join(temp, rel));
    }
    fs.writeFileSync(path.join(temp, STAMP_FILE), print);
    fs.rmSync(target, { recursive: true, force: true }); // today's earlier backup, replaced
    fs.renameSync(temp, target);

    // Only the latest BACKUP_KEEP days are kept
    const days = fs.readdirSync(BACKUP_DIR).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort();
    for (const old of days.slice(0, Math.max(0, days.length - BACKUP_KEEP))) fs.rmSync(path.join(BACKUP_DIR, old), { recursive: true, force: true });
    console.log(`Sauvegarde du dashboard : ${target}`);
  } catch (err) {
    console.error('Sauvegarde du dashboard :', err.message);
  }
}

module.exports = { backupNow, BACKUP_DIR, ENV_BACKUP };
