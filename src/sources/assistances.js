// "Assistances" tile: open GestInfo assistances (MySQL)
const { SQL_PORT, GESTINFO_DB_HOST, GESTINFO_DB_DATABASE, GESTINFO_DB_USERNAME, GESTINFO_DB_PASSWORD, GESTINFO_SUBTYPES, GESTINFO_RUBRIQUES, GESTINFO_ASSIGNEES, INTRANET_OUTILS_URL } = require('../config');
const { DAY_MS, htmlToText, excerpt } = require('../lib/util');

// GestInfo assistance statuses (statut.numestat)
const ASSISTANCE_WAITING = 1; // En attente d'affectation
const ASSISTANCE_IN_PROGRESS = 2; // En cours de résolution

let gestinfoPool;
function gestinfo() {
  if (!GESTINFO_DB_HOST || !GESTINFO_DB_USERNAME) {
    throw new Error('GESTINFO_DB_HOST et GESTINFO_DB_USERNAME doivent être définis dans le fichier .env');
  }
  // mysql2 is loaded on first use, to keep the server start fast
  gestinfoPool ??= require('mysql2/promise').createPool({
    host: GESTINFO_DB_HOST,
    port: Number(SQL_PORT),
    database: GESTINFO_DB_DATABASE,
    user: GESTINFO_DB_USERNAME,
    password: GESTINFO_DB_PASSWORD,
    connectionLimit: 4,
    connectTimeout: 8000,
  });
  return gestinfoPool;
}

const idList = (value) => {
  const ids = value.split(',').map(Number).filter(Boolean);
  return ids.length ? ids : [0]; // "IN ()" is invalid SQL
};

// Open assistances of the configured subtypes or rubrics, split between waiting for assignment and in progress
async function getAssistances() {
  const [rows] = await gestinfo().query(
    `SELECT a.numeassis AS id, a.dateassis AS date, a.numestat AS status, a.libeassis AS description,
            s.libesstypb AS subtype, a.codeutaf AS assigneeCode
       FROM assistance a
       JOIN sstypepb s ON s.numesstypb = a.numesstypb
      WHERE a.numestat IN (?, ?) AND a.dateannu IS NULL
        AND (a.numesstypb IN (?) OR a.num_rubrique IN (?))
      ORDER BY a.dateassis DESC, a.numeassis DESC`,
    [ASSISTANCE_WAITING, ASSISTANCE_IN_PROGRESS, idList(GESTINFO_SUBTYPES), idList(GESTINFO_RUBRIQUES)],
  );

  // Late = open for more than 1 day while waiting for assignment, more than 2 days while in progress
  const lateDays = { [ASSISTANCE_WAITING]: 1, [ASSISTANCE_IN_PROGRESS]: 2 };
  const toItem = (row) => ({
    id: row.id,
    date: row.date,
    late: Date.now() - new Date(row.date).getTime() > lateDays[row.status] * DAY_MS,
    subtype: row.subtype,
    excerpt: excerpt(htmlToText(row.description || ''), 120),
    url: INTRANET_OUTILS_URL ? `${INTRANET_OUTILS_URL.replace(/\/$/, '')}/informatique/assistance-informatique/assistances/${row.id}` : null,
  });
  const assignees = GESTINFO_ASSIGNEES.split(',').map((code) => code.trim()).filter(Boolean);
  const inProgress = rows
    .filter((r) => r.status === ASSISTANCE_IN_PROGRESS && (!assignees.length || assignees.includes(r.assigneeCode)))
    .map(toItem);
  return {
    waiting: rows.filter((r) => r.status === ASSISTANCE_WAITING).map(toItem),
    inProgress,
  };
}

module.exports = { getAssistances, gestinfo };
