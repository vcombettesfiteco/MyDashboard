// MyDashboard HTTP server: data routes (src/sources, cached by src/cache.js), protected actions, the page
// (src/page.js) and its static files (public/), gzip compression, live reload and startup.
const fs = require('fs');
const http = require('http');
const path = require('path');

// Settings from .env, loaded before any module reads them (variables already set in the environment win). Not with
// node's --env-file option: in watch mode it makes node watch the whole project folder, so every line written in
// logs\ (server.log, jarvis.log...) restarted the server, e.g. in the middle of POST /api/jarvis-restart.
if (fs.existsSync(path.join(__dirname, '.env'))) process.loadEnvFile(path.join(__dirname, '.env'));

const zlib = require('zlib');
const crypto = require('crypto');
const { exec } = require('child_process');

const {
  PORT, DASHBOARD_URL, MONGO_SUPERVISION_URI, MONGO_MYFITECO_URI, CLAUDE_WEEKLY_RESET, CLAUDE_LIMIT_5H, CLAUDE_LIMIT_WEEK,
} = require('./src/config');
const { cached, SCHEDULED, atRefreshTimes } = require('./src/cache');
const { MINUTE_MS } = require('./src/lib/util');
const { renderPage } = require('./src/page');
const { startLayout, openFolder, restartJarvis } = require('./src/launcher');
const { TILES, getStatusTile, getSprintSummary, getMyWork, searchTickets } = require('./src/sources/jira');
const { getReleases } = require('./src/sources/releases');
const { getAssistances } = require('./src/sources/assistances');
const { refreshSupervision, getSupervisionStatus, getSupervisionIndicators } = require('./src/sources/supervision');
const { getMyLeaves } = require('./src/sources/conges');
const { getNextMeetings } = require('./src/sources/calendar');
const { warmDocsIndex, searchDocs } = require('./src/sources/docs');
const { searchNotes, listNoteFolders, listNoteEntries, createNote } = require('./src/sources/obsidian');
const { searchPeople, getPerson, searchSites, getSite, searchCompanies, getCompany } = require('./src/sources/lookups');
const { readTodos, updateTodos } = require('./src/sources/todos');
const { getClaudeUsage } = require('./src/sources/claude-usage');
const JAPANESE_WORDS = require('./src/data/japanese-words');
const { backupNow } = require('./src/backup');

const PUBLIC_DIR = path.join(__dirname, 'public');
const SUPERVISION_ON = !!(MONGO_SUPERVISION_URI && MONGO_MYFITECO_URI);

// ---------- Routes ----------

// Tile data (GET), cached: refreshed in the background at the refresh times (SCHEDULED) or after a duration
const DATA_ROUTES = {
  '/api/claude-usage': () => cached('claude-usage', 5 * MINUTE_MS, () => getClaudeUsage({
    weeklyResetAnchor: CLAUDE_WEEKLY_RESET,
    limit5h: Number(CLAUDE_LIMIT_5H),
    limitWeek: Number(CLAUDE_LIMIT_WEEK),
  })),
  '/api/assistances': () => cached('assistances', SCHEDULED, getAssistances),
  '/api/releases': () => cached('releases', SCHEDULED, getReleases),
  '/api/conges': () => cached('conges', SCHEDULED, getMyLeaves),
  '/api/agenda': () => cached('agenda', SCHEDULED, getNextMeetings),
  '/api/my-work': () => cached('my-work', SCHEDULED, getMyWork),
  '/api/supervision': getSupervisionStatus,
  '/api/supervision-indicators': () => cached('supervision-indicators', SCHEDULED, getSupervisionIndicators),
  '/api/sprint': () => cached('sprint', SCHEDULED, getSprintSummary),
  '/api/japanese-words': async () => JAPANESE_WORDS,
  ...Object.fromEntries(TILES.map((t) => [`/api/tiles/${t.id}`, () => cached(`tile:${t.id}`, SCHEDULED, () => getStatusTile(t))])),
};

const param = (p, name) => (p.get(name) || '').trim();

// Searches and lookups (GET, query string), not cached except the documentation
const QUERY_ROUTES = {
  '/api/notes-search': (p) => (param(p, 'q').length < 2 ? [] : searchNotes(param(p, 'q'))),
  '/api/docs-search': (p) => {
    const q = param(p, 'q');
    return q.length < 2 ? [] : cached(`docs:${q.toLowerCase()}`, 5 * MINUTE_MS, () => searchDocs(q));
  },
  '/api/jira-search': (p) => (param(p, 'q').length < 1 ? [] : searchTickets(param(p, 'q'))),
  '/api/notes-folders': () => listNoteFolders(),
  '/api/notes-list': () => listNoteEntries(),
  // "ut:" shortcut: candidates by name, then the details of one person
  '/api/people': (p) => (param(p, 'q').length < 2 ? [] : searchPeople(param(p, 'q'))),
  '/api/person': (p) => getPerson(param(p, 'code')),
  // "soc:" shortcut: candidates by tenant, then the details of one company
  '/api/companies': (p) => (param(p, 'q') ? searchCompanies(param(p, 'q')) : []),
  '/api/company': (p) => getCompany(param(p, 'id')),
  // "site:" shortcut: candidates by code or name, then the details of one site
  '/api/sites': (p) => (param(p, 'q') ? searchSites(param(p, 'q')) : []),
  '/api/site': (p) => getSite(param(p, 'id')),
};

// Request body as JSON, up to limit bytes
async function readJson(req, limit) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw Object.assign(new Error('Requête trop longue'), { status: 413 });
  }
  try {
    return JSON.parse(body || '{}');
  } catch {
    throw Object.assign(new Error('Requête invalide'), { status: 400 });
  }
}

// Actions (POST). They must carry the X-MyDashboard header: a cross-site request with it needs a CORS preflight,
// which this server never allows, so another web page can't trigger them.
const ACTION_ROUTES = {
  // "start:" shortcut: opens the project's terminal layout
  '/api/start': (req, p) => {
    startLayout(param(p, 'name'));
    return null;
  },
  // "open:" shortcut: opens a local folder
  '/api/open': (req, p) => {
    openFolder(param(p, 'name'));
    return null;
  },
  // Play button of the JARVIS mode: restarts JARVIS on the taskbar
  '/api/jarvis-restart': async () => {
    await restartJarvis();
    return null;
  },
  // To-do reminders: { action: 'add' | 'edit' | 'level' | 'delete', ... }, answered with the new list
  '/api/todos': async (req) => {
    updateTodos(await readJson(req, 64 * 1024));
    return readTodos();
  },
  // New Obsidian note (or text added to an existing one): { category, title, content, append }
  '/api/notes': async (req) => createNote(await readJson(req, 2 * 1024 * 1024)),
};

function checkAction(req) {
  if (req.headers['x-mydashboard'] !== '1') throw Object.assign(new Error('Requête refusée'), { status: 403 });
}

// ---------- Responses ----------

// Text answers are gzipped when the browser accepts it
function send(req, res, status, headers, body) {
  if (body != null && body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    body = zlib.gzipSync(body);
    headers = { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' };
  }
  res.writeHead(status, headers);
  res.end(body);
}

function sendJson(req, res, status, data) {
  if (data === null || data === undefined) {
    res.writeHead(204);
    res.end();
    return;
  }
  send(req, res, status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, Buffer.from(JSON.stringify(data)));
}

// Static files of public/, sent with a version (?v=…): the browser keeps them as long as they don't change
const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const versions = new Map();
function asset(name) {
  if (!versions.has(name)) {
    let v = 'missing';
    try { v = crypto.createHash('sha1').update(fs.readFileSync(path.join(PUBLIC_DIR, name))).digest('hex').slice(0, 10); } catch { /* file missing */ }
    versions.set(name, v);
  }
  return `/${name}?v=${versions.get(name)}`;
}

function sendStatic(req, res, pathname, versioned) {
  const name = pathname === '/favicon.ico' ? 'favicon.svg' : pathname.slice(1);
  const file = path.join(PUBLIC_DIR, name);
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !TYPES[path.extname(file)]) return false;
  let body;
  try { body = fs.readFileSync(file); } catch { return false; }
  send(req, res, 200, {
    'Content-Type': TYPES[path.extname(file)],
    'Cache-Control': versioned ? 'public, max-age=31536000, immutable' : 'no-cache',
  }, body);
  return true;
}

// ---------- Server ----------

const BOOT_ID = String(Date.now());
let liveReloadClients = 0;

// Only this machine may reach the dashboard: it listens on the loopback interface only (see server.listen), and a
// request must name localhost as its host, so that a web page can't reach it through DNS rebinding.
const LOCAL_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

const server = http.createServer(async (req, res) => {
  if (!LOCAL_HOSTS.has(String(req.headers.host).toLowerCase())) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Accès refusé');
    return;
  }
  const [pathname, search = ''] = req.url.split('?');
  const params = new URLSearchParams(search);
  try {
    // Lightweight check used by the new tab extension and the logon supervisor
    if (pathname === '/health') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Live reload: a page reloads when the boot id changes (node --watch restarted the server)
    if (pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`retry: 500\nevent: boot\ndata: ${BOOT_ID}\n\n`);
      liveReloadClients++;
      req.on('close', () => liveReloadClients--);
      return;
    }

    if (ACTION_ROUTES[pathname] && req.method === 'POST') {
      checkAction(req);
      sendJson(req, res, 200, await ACTION_ROUTES[pathname](req, params));
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (DATA_ROUTES[pathname]) {
        sendJson(req, res, 200, await DATA_ROUTES[pathname]());
        return;
      }
      if (pathname === '/api/todos') {
        sendJson(req, res, 200, readTodos());
        return;
      }
      if (QUERY_ROUTES[pathname]) {
        sendJson(req, res, 200, await QUERY_ROUTES[pathname](params));
        return;
      }
      if (pathname === '/' || pathname === '/index.html') {
        send(req, res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, Buffer.from(renderPage(asset)));
        return;
      }
      if (sendStatic(req, res, pathname, params.has('v'))) return;
    }

    if (pathname.startsWith('/api/')) throw Object.assign(new Error('Route inconnue'), { status: 404 });
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Introuvable');
  } catch (err) {
    if (res.headersSent) return res.end();
    sendJson(req, res, err.status || (ACTION_ROUTES[pathname] ? 400 : 500), { error: err.message });
  }
});

function openBrowser() {
  exec(process.platform === 'win32' ? `start "" "${DASHBOARD_URL}"` : `xdg-open "${DASHBOARD_URL}"`);
}

// Another instance (e.g. the one started at Windows logon) already serves the dashboard: just show it
server.on('error', (err) => {
  if (err.code !== 'EADDRINUSE') throw err;
  console.log(`Le dashboard tourne déjà sur ${DASHBOARD_URL}`);
  if (!process.env.NO_OPEN) openBrowser();
  process.exit(0);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Serveur démarré sur ${DASHBOARD_URL}`);

  // Keep every tile's data warm: the page then gets cached values at once. Each source refreshes on its own.
  const warmUp = () => {
    for (const [url, route] of Object.entries(DATA_ROUTES)) {
      if (url !== '/api/supervision') Promise.resolve().then(route).catch((err) => console.error(`Préchauffage ${url} :`, err.message));
    }
  };
  warmUp();
  atRefreshTimes(warmUp);

  // Supervision checks (some take minutes): run in the background at the refresh times; the first one now unless a
  // saved check exists
  if (SUPERVISION_ON) {
    const runSupervision = () => refreshSupervision().catch((err) => console.error('Supervision :', err.message));
    getSupervisionStatus().catch((err) => console.error('Supervision :', err.message));
    atRefreshTimes(runSupervision);
  }

  // Documentation search index: built now unless the saved one is recent
  warmDocsIndex();

  // Backup of the dashboard's own files (src/backup.js): a little after startup, then at the refresh times
  setTimeout(backupNow, 10 * 1000);
  atRefreshTimes(backupNow);

  // Open the browser only if no already-open page reconnected (first launch, not a watch restart).
  // NO_OPEN is set by the logon launcher: the new tab page shows the dashboard anyway.
  if (process.env.NO_OPEN) return;
  setTimeout(() => {
    if (liveReloadClients === 0) openBrowser();
  }, 2000);
});
