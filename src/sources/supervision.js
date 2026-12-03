// "Supervision" tile: Supervision request blocks (run on MyFiteco) and indicators (Supervision API)
const { MONGO_MYFITECO_URI, MONGO_MYFITECO_DB, MONGO_SUPERVISION_URI, MONGO_SUPERVISION_DB, SUPERVISION_BLOCS, SUPERVISION_WEB_URL } = require('../config');
const { fetchText } = require('../lib/http');
const { mongoDb } = require('../lib/mongo');
const { MINUTE_MS } = require('../lib/util');
const { remember, recall } = require('../cache');

// Date variables allowed in the Supervision pipelines, as in Supervision-API's RequestService:
// {date}, {dateHeure-1j}, {dateTiret+2h}... (units: j = days, h = hours, m = months)
const SUPERVISION_DATE_FORMATS = {
  date: 'YYYY/MM/DD',
  dateFr: 'DD/MM/YYYY',
  date2DigitsYear: 'DD/MM/YY',
  dateTiret: 'YYYY-MM-DD',
  dateOnlyDigits: 'YYYYMMDD',
  dateHeureTiret: 'YYYY-MM-DD_HH-mm-ss',
  dateHeureTiretJour: 'YYYY-MM-DD_HH-mm-ss',
  dateHeure: 'YYYY/MM/DD-HH:mm:ss',
  dateHeureJour: 'YYYY/MM/DD-HH:mm:ss',
};

function formatSupervisionDate(date, format) {
  const pad = (n) => String(n).padStart(2, '0');
  const parts = {
    YYYY: String(date.getFullYear()), YY: pad(date.getFullYear() % 100), MM: pad(date.getMonth() + 1), DD: pad(date.getDate()),
    HH: pad(date.getHours()), mm: pad(date.getMinutes()), ss: pad(date.getSeconds()),
  };
  return format.replace(/YYYY|YY|MM|DD|HH|mm|ss/g, (token) => parts[token]);
}

function resolveSupervisionPipeline(pipeline) {
  return pipeline.replace(/\{(\w+?)(?:([+-])(\d+)([jhm]))?\}/g, (whole, name, operator, value, unit) => {
    const format = SUPERVISION_DATE_FORMATS[name];
    if (!format) return whole;
    const date = new Date();
    if (operator) {
      const amount = Number(value) * (operator === '+' ? 1 : -1);
      if (unit === 'j') date.setDate(date.getDate() + amount);
      else if (unit === 'h') date.setHours(date.getHours() + amount);
      else date.setMonth(date.getMonth() + amount);
    }
    if (name.endsWith('Jour')) date.setHours(0, 0, 0, 0);
    return formatSupervisionDate(date, format);
  });
}

// Runs the requests of the Supervision blocks listed in SUPERVISION_BLOCS against MyFiteco, like the Supervision
// dashboard: a request is red when its count reaches its threshold, or when it fails.
async function getSupervision() {
  const supervision = mongoDb(MONGO_SUPERVISION_URI, MONGO_SUPERVISION_DB, 'MONGO_SUPERVISION_URI');
  const myfiteco = mongoDb(MONGO_MYFITECO_URI, MONGO_MYFITECO_DB, 'MONGO_MYFITECO_URI');
  const titles = SUPERVISION_BLOCS.split(',').map((t) => t.trim()).filter(Boolean);
  const blocs = await supervision.collection('requestsBlocs').find({ title: { $in: titles } }, {
    projection: { title: 1, description: 1, 'requests.name': 1, 'requests.collectionName': 1, 'requests.pipeline': 1, 'requests.threshold': 1 },
  }).toArray();

  return Promise.all(titles.map(async (title) => {
    const bloc = blocs.find((b) => b.title === title);
    if (!bloc) return { title, error: 'Bloc introuvable dans Supervision' };
    const requests = await Promise.all((bloc.requests || []).map(async (request) => {
      let count;
      try {
        const pipeline = JSON.parse(resolveSupervisionPipeline(request.pipeline));
        pipeline.push({ $count: 'count' });
        const [result] = await myfiteco.collection(request.collectionName).aggregate(pipeline, { maxTimeMS: 10 * 60 * 1000 }).toArray();
        count = result?.count || 0;
      } catch {
        count = 'ERREUR';
      }
      return { name: request.name, count, threshold: request.threshold, failed: count === 'ERREUR' || count >= request.threshold };
    }));
    return { title, description: bloc.description, total: requests.length, failed: requests.filter((r) => r.failed) };
  }));
}

// Some Supervision requests take minutes, so they run in the background at the refresh times (see server.js) and the
// tile gets the last finished check right away (it only waits for the very first one).
let supervisionLast = null;
let supervisionRunning = null;
function refreshSupervision() {
  if (supervisionRunning) return supervisionRunning;
  supervisionRunning = getSupervision()
    .then((blocs) => {
      supervisionLast = { checkedAt: new Date(), blocs };
      // Also kept in the saved cache, so that a restart shows the last check instead of waiting minutes
      remember('supervision', supervisionLast);
      return supervisionLast;
    })
    .finally(() => { supervisionRunning = null; });
  return supervisionRunning;
}
function getSupervisionStatus() {
  supervisionLast ??= recall('supervision') || null; // last check saved before a restart
  if (supervisionLast) return Promise.resolve({ ...supervisionLast, refreshing: !!supervisionRunning });
  return refreshSupervision();
}

// Indicators of the Supervision dashboard, read from its API (cached on its side) with the same red rules as its widgets.
// Each one gives { title, value, ok, detail }; one failing indicator does not hide the others.
async function supervisionApi(path) {
  const { status, body } = await fetchText(`${SUPERVISION_WEB_URL.replace(/\/$/, '')}/api${path}`, 30000);
  if (status === 204) return null;
  if (status !== 200) throw new Error(`Supervision a répondu ${status}`);
  return JSON.parse(body);
}

const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
// Supervision dates come as "YYYY/MM/DD-HH:mm:ss" (local time)
const parseSupervisionDate = (text) => new Date(text.replace(/\//g, '-').replace(/-(\d\d:)/, 'T$1'));
// An indicator with its title, also kept when reading it fails
const named = (title, read) => () => read().then((result) => ({ title, ...result }), (err) => ({ title, error: err.message }));
const runningIndicator = (title, path) => named(title, async () => {
  const { isRunning, lastExecutionFromNow } = await supervisionApi(path);
  return { value: isRunning ? '✓' : '✗', ok: isRunning, detail: `Dernière exécution ${lastExecutionFromNow}`,
    summary: `Arrêté (dernière exécution ${lastExecutionFromNow})` };
});

const SUPERVISION_INDICATORS = [
  named('HealthChecks', async () => {
    const checks = await supervisionApi('/healthchecks/checks?forceCache=true');
    const down = checks.filter((c) => c.status === 'down');
    return { value: `${down.length}/${checks.length}`, ok: !down.length,
      detail: down.length ? 'Jobs en erreur :\n' + down.map((c) => '- ' + c.name).join('\n') : 'Aucun job en erreur',
      summary: `${down.length}/${checks.length} jobs en erreur (${down.map((c) => c.name).join(', ')})` };
  }),
  named('MyFiteco → Coala', async () => {
    const sites = await supervisionApi('/gestinfo/sites/all?forceCache=true');
    const statuses = await Promise.all(sites.map((s) => supervisionApi(`/coala/servers/${s.ip}/status?forceCache=true`).catch(() => null)));
    const down = sites.filter((s, i) => statuses[i]?.status !== 'unpaused');
    return { value: `${sites.length - down.length}/${sites.length}`, ok: !down.length,
      detail: down.length ? 'Serveurs inactifs ou en erreur :\n' + down.map((s) => '- ' + s.label).join('\n') : 'Tous les serveurs sont actifs',
      summary: `${down.length}/${sites.length} serveurs inactifs ou en erreur (${down.map((s) => s.label).join(', ')})` };
  }),
  named('Coala → MyFiteco', async () => {
    const sites = await supervisionApi('/coala/imports/sites/not-sync?forceCache=true');
    return { value: String(sites.length), ok: !sites.length,
      detail: sites.length ? 'Sites non synchronisés :\n' + sites.map((s) => '- ' + s.site).join('\n') : 'Tous les sites sont synchronisés',
      summary: `${plural(sites.length, 'site')} non synchronisé(s) (${sites.map((s) => s.site).join(', ')})` };
  }),
  named('Processus PM2', async () => {
    const required = (await supervisionApi('/myfiteco/pm2/processes?forceCache=true')).filter((p) => p.isRequired);
    const down = required.filter((p) => !p.instances?.length || p.instances.some((i) => i.status !== 'online'));
    return { value: `${required.length - down.length}/${required.length}`, ok: !down.length,
      detail: down.length ? 'Processus arrêtés :\n' + down.map((p) => `- ${p.name} (${p.machine})`).join('\n') : 'Tous les processus sont en ligne',
      summary: `${down.length}/${required.length} processus arrêtés (${down.map((p) => `${p.name} sur ${p.machine}`).join(', ')})` };
  }),
  named('Emails My Fiteco', async () => {
    const blocked = await supervisionApi('/myfiteco/emails/getBlocked?forceCache=true');
    const text = plural(blocked, 'email') + ' bloqué(s) depuis plus de 30 min';
    return { value: String(blocked), ok: !blocked, detail: text, summary: text };
  }),
  named('Fichiers FTP', async () => {
    const files = await supervisionApi('/files/ftp/count/blocked?forceCache=true');
    const count = files.blocked.count + files.errored.count;
    return { value: String(count), ok: !count, detail: `${files.blocked.count} bloqué(s), ${files.errored.count} en erreur`,
      summary: `${plural(count, 'fichier')} FTP (${files.blocked.count} bloqué(s), ${files.errored.count} en erreur)` };
  }),
  named('Fichiers GED', async () => {
    const files = await supervisionApi('/files/ged/count/blocked?forceCache=true');
    const count = files.blocked.count + files.withoutExtension.length;
    return { value: String(count), ok: !count, detail: `${files.blocked.count} bloqué(s), ${files.withoutExtension.length} sans extension`,
      summary: `${plural(count, 'fichier')} GED (${files.blocked.count} bloqué(s), ${files.withoutExtension.length} sans extension)` };
  }),
  runningIndicator('Queue Laravel', '/gestinfo/journals/laravel-queue/running'),
  runningIndicator('N2F', '/ndf/last-action'),
  named('Commentaires Wisebot', async () => {
    const [count, oldest] = await Promise.all([
      supervisionApi('/wisebot/comments/count?forceCache=true'),
      supervisionApi('/wisebot/comments/getOldest?forceCache=true'),
    ]);
    // Red when the oldest waiting comment is more than an hour old
    const late = !!oldest && Date.now() - parseSupervisionDate(oldest.dateCreation) > 60 * MINUTE_MS;
    return { value: String(count), ok: !late,
      detail: plural(count, 'commentaire') + ' en attente' + (oldest ? ` (le plus ancien : ${oldest.dateCreation})` : ''),
      summary: plural(count, 'commentaire') + ' en attente depuis plus d\'1 h' + (oldest ? ` (le plus ancien : ${oldest.dateCreation})` : '') };
  }),
  named('Dossiers Wisebot', async () => {
    const rate = await supervisionApi('/wisebot/bots/getErrorRate?interval=3&forceCache=true');
    const percent = rate.total ? (rate.clientsKo / rate.total) * 100 : 0;
    return { value: percent.toFixed(2) + ' %', ok: percent <= 1,
      detail: `${rate.clientsKo} dossier(s) en erreur sur ${rate.total} depuis 3 jours`,
      summary: `${percent.toFixed(2)}% en erreur depuis le ${new Date(Date.now() - 3 * 24 * 60 * MINUTE_MS).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })}`
        + ` (${rate.clientsKo} dossier(s) sur ${rate.total})` };
  }),
  named('DeskRH', async () => {
    const checks = await supervisionApi('/deskrh/checks/getAll');
    const labels = {
      employeesToCreate: 'Salariés en attente de création', employeesToCreateWithError: 'Salariés en erreur de création',
      employeesToUpdateWithError: 'Salariés en erreur de mise à jour', notificationsToSend: "Notifications en attente d'envoi",
      notificationsToSendWithError: "Notifications en erreur d'envoi",
    };
    const entries = Object.entries(labels).map(([key, label]) => ({ label, count: checks[key] ?? 0 }));
    const ko = entries.filter((e) => e.count > 20);
    return { value: `${entries.length - ko.length}/${entries.length}`, ok: !ko.length,
      detail: entries.map((e) => `${e.count > 20 ? '✗' : '✓'} ${e.label} : ${e.count}`).join('\n'),
      summary: ko.map((e) => `${e.count} ${e.label}`).join(', ') };
  }),
];

function getSupervisionIndicators() {
  return Promise.all(SUPERVISION_INDICATORS.map((indicator) => indicator()));
}

module.exports = { refreshSupervision, getSupervisionStatus, getSupervisionIndicators };
