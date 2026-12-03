// Jira: status tiles, sprint summary and my current work
const { JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN, JIRA_COMPONENT, JIRA_BOARD_ID, JIRA_PROJECT_KEY, JIRA_RECETTE_STATUS, JIRA_REVUE_STATUS, JIRA_MEP_STATUS, JIRA_DEV_STATUS, JIRA_REVUE_TERMINEE_STATUS, JIRA_DEV_IN_PROGRESS_STATUS, JIRA_REVIEW_IN_PROGRESS_STATUS, JIRA_RECETTE_IN_PROGRESS_STATUS, JIRA_MEP_IN_PROGRESS_STATUS, JIRA_REVIEWER_FIELD_ID } = require('../config');
const { excerpt } = require('../lib/util');
const { cached } = require('../cache');

// One tile per Jira status, displayed in this order
const TILES = [
  // Current sprint only, listing every ticket: mine in green, and in red the ones waiting in the status
  // for more than a day (code review, acceptance testing, review done); no red in development
  { id: 'dev', status: JIRA_DEV_STATUS, currentSprint: true },
  { id: 'revue', status: JIRA_REVUE_STATUS, currentSprint: true, red: 'stale' },
  { id: 'recette', status: JIRA_RECETTE_STATUS, currentSprint: true, red: 'stale' },
  { id: 'revue-terminee', status: JIRA_REVUE_TERMINEE_STATUS, currentSprint: true, red: 'stale' },
  // Ready for release: the current sprint and the two previous ones, listing every ticket (mine in green)
  { id: 'mep', status: JIRA_MEP_STATUS, recentClosedSprints: 2, listAll: true },
];

// Runs a JQL search on Jira Cloud and returns the matching issues (paginated), at most `limit` of them
async function searchJira(jql, fields, limit = Infinity) {
  if (!JIRA_EMAIL || !JIRA_API_TOKEN) {
    throw new Error('JIRA_EMAIL et JIRA_API_TOKEN doivent être définis dans le fichier .env');
  }
  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64');
  const issues = [];
  let nextPageToken;

  do {
    const res = await fetch(`${JIRA_BASE_URL}/rest/api/3/search/jql`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jql, fields, maxResults: Math.min(100, limit - issues.length), nextPageToken }),
    });
    if (!res.ok) {
      throw new Error(`Jira a répondu ${res.status} : ${await res.text()}`);
    }
    const data = await res.json();
    issues.push(...data.issues);
    nextPageToken = data.nextPageToken;
  } while (nextPageToken && issues.length < limit);

  return issues;
}

// Ids of the open sprint(s) and of the last `closedCount` closed sprints of the Jira board
async function getRecentSprintIds(closedCount) {
  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64');
  const sprints = [];
  for (let startAt = 0; ; startAt += 50) {
    const res = await fetch(`${JIRA_BASE_URL}/rest/agile/1.0/board/${JIRA_BOARD_ID}/sprint?state=active,closed&startAt=${startAt}&maxResults=50`, {
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`Jira a répondu ${res.status} : ${await res.text()}`);
    const data = await res.json();
    sprints.push(...data.values);
    if (data.isLast || !data.values.length) break;
  }
  const closed = sprints.filter((s) => s.state === 'closed')
    .sort((a, b) => new Date(b.completeDate || b.endDate) - new Date(a.completeDate || a.endDate));
  return [...sprints.filter((s) => s.state === 'active'), ...closed.slice(0, closedCount)].map((s) => s.id);
}

// Status tile. By default every sprint, closed ones included (a ticket left behind in a closed sprint still
// shows up), listing my tickets. With currentSprint (only the open sprint) or listAll, every ticket is listed with a tone:
// 'red' (unassigned, or in the status for more than a day, depending on the tile's red rule), 'green' (mine)
// or '' (someone else's). Red wins over green.
async function getStatusTile({ status, currentSprint, recentClosedSprints, listAll, red }) {
  let sprintFilter = currentSprint ? 'sprint in openSprints()' : 'sprint is not EMPTY';
  // Current sprint plus the last closed ones
  if (recentClosedSprints) {
    const ids = await cached('recent-sprints', 60 * 60 * 1000, () => getRecentSprintIds(recentClosedSprints));
    sprintFilter = `sprint in (${ids.join(',')})`;
  }
  const filter = `component = "${JIRA_COMPONENT}" AND status = "${status}" AND ${sprintFilter}`;
  const jql = `${filter} ORDER BY updated DESC`;
  const [issues, myIssues, staleIssues] = await Promise.all([
    searchJira(jql, ['summary', 'assignee', 'parent']),
    searchJira(`${filter} AND assignee = currentUser()`, ['summary', 'parent']),
    // No status change for a day: the ticket has been in this status since then
    red === 'stale' ? searchJira(`${filter} AND NOT status CHANGED AFTER -1d`, ['summary']) : [],
  ]);
  const myKeys = new Set(myIssues.map((i) => i.key));
  const staleKeys = new Set(staleIssues.map((i) => i.key));
  const isRed = (i) => (red === 'unassigned' ? !i.fields.assignee : red === 'stale' ? staleKeys.has(i.key) : false);
  const link = (i) => ({
    key: i.key,
    summary: i.fields.summary,
    url: `${JIRA_BASE_URL}/browse/${i.key}`,
    tone: isRed(i) ? 'red' : myKeys.has(i.key) ? 'green' : '',
    // Assigned to me, also when the ticket is red (it stays in bold)
    mine: myKeys.has(i.key),
    redReason: isRed(i) ? (red === 'stale' ? "En attente depuis plus d'un jour" : 'Non assigné') : '',
    // Epic theme (same grouping as the sprint summary), the tile lists its tickets under one heading per theme
    epic: i.fields.parent ? themeOf(i.fields.parent.fields.summary) : 'Sans epic',
  });
  return {
    count: issues.length,
    myCount: myIssues.length,
    jiraUrl: `${JIRA_BASE_URL}/issues/?jql=${encodeURIComponent(jql)}`,
    issues: issues.map((i) => ({ key: i.key, summary: i.fields.summary })),
    links: (currentSprint || listAll ? issues : myIssues).map(link),
    colored: !!(currentSprint || listAll),
  };
}

// Flattens a Jira rich-text (ADF) document into plain text
function adfToText(node) {
  if (!node) return '';
  if (node.type === 'text') return node.text;
  return (node.content || []).map(adfToText).join(node.type === 'doc' ? '\n' : ' ');
}

// Current sprint summary for the component: tickets grouped by the number prefixing their Jira status
// ("07. DEV EN COURS" -> 7). Tickets not started yet (before 07) are left out.
const SPRINT_GROUPS = [
  { id: 'inProgress', label: 'En cours', from: 7, to: 15 }, // development, blocked, code review, acceptance testing
  { id: 'readyForRelease', label: 'Recette terminée', from: 16, to: 16 }, // 16. PRÊT POUR MEP
  { id: 'released', label: 'En Prod', from: 17, to: 99 }, // 17. MEP EN COURS, 20. TERMINER
];
// Jira "Sprint" custom field
const JIRA_SPRINT_FIELD = 'customfield_10020';
// Themes gathering epics of the same kind, matched on the epic name in this order (first match wins).
// Epics matching none of them keep their own name.
const SPRINT_THEMES = [
  { name: 'MySI', match: /mysi/i },
  { name: 'Bugs et urgences', match: /bug|urgence/i },
  { name: 'Plateforme Achats', match: /^PA\b/ },
  { name: 'Améliorations', match: /am[ée]lioration/i },
  { name: 'Intranet', match: /intranet/i },
];
const themeOf = (epicName) => (SPRINT_THEMES.find((t) => t.match.test(epicName)) || { name: epicName }).name;

async function getSprintSummary() {
  const jql = `component = "${JIRA_COMPONENT}" AND sprint in openSprints() ORDER BY status, updated DESC`;
  const issues = await searchJira(jql, ['summary', 'status', 'parent', JIRA_SPRINT_FIELD]);
  const sprint = issues.flatMap((i) => i.fields[JIRA_SPRINT_FIELD] || []).find((s) => s.state === 'active');
  const groups = SPRINT_GROUPS.map((g) => ({ id: g.id, label: g.label, issues: [] }));
  for (const issue of issues) {
    const number = parseInt(issue.fields.status.name, 10);
    const index = SPRINT_GROUPS.findIndex((g) => number >= g.from && number <= g.to);
    if (index === -1) continue;
    groups[index].issues.push({
      key: issue.key,
      summary: issue.fields.summary.replace(/\s+/g, ' ').trim(),
      status: issue.fields.status.name.replace(/^\d+\.\s*/, ''),
      url: `${JIRA_BASE_URL}/browse/${issue.key}`,
      // Parent epic, and its theme used to split each group into sub-sections
      epic: issue.fields.parent ? { key: issue.fields.parent.key, name: issue.fields.parent.fields.summary } : null,
      theme: issue.fields.parent ? themeOf(issue.fields.parent.fields.summary) : 'Sans epic',
    });
  }
  return {
    sprint: sprint ? { name: sprint.name, endDate: sprint.endDate } : null,
    total: issues.length,
    groups,
  };
}

// My current work: development assigned to me, code review where I am the reviewer,
// acceptance testing ("recette") and release ("MEP en cours") that I moved into that status myself
async function getMyWork() {
  const jql = `component = "${JIRA_COMPONENT}" AND (
    (status = "${JIRA_DEV_IN_PROGRESS_STATUS}" AND assignee = currentUser())
    OR (status = "${JIRA_REVIEW_IN_PROGRESS_STATUS}" AND cf[${JIRA_REVIEWER_FIELD_ID}] = currentUser())
    OR (status = "${JIRA_RECETTE_IN_PROGRESS_STATUS}" AND status CHANGED TO "${JIRA_RECETTE_IN_PROGRESS_STATUS}" BY currentUser())
    OR (status = "${JIRA_MEP_IN_PROGRESS_STATUS}" AND status CHANGED TO "${JIRA_MEP_IN_PROGRESS_STATUS}" BY currentUser())
  ) ORDER BY status, updated DESC`;
  const issues = await searchJira(jql, ['summary', 'description', 'status']);
  return issues.map((i) => ({
    key: i.key,
    summary: i.fields.summary,
    status: i.fields.status.name.replace(/^\d+\.\s*/, ''),
    inDevelopment: i.fields.status.name === JIRA_DEV_IN_PROGRESS_STATUS,
    excerpt: excerpt(adfToText(i.fields.description)) || 'Pas de description',
    url: `${JIRA_BASE_URL}/browse/${i.key}`,
  }));
}

// Search of every Jira ticket (Alt+J), most recently updated first:
// - by key: "MYF2-123", or the number alone in JIRA_PROJECT_KEY;
// - by text: title, description and comments (Jira's own text search; a single word also matches as a prefix).
// Answered as the documentation search: [{ title, space, url, snippet }]
const TICKET_SEARCH_LIMIT = 30;
async function searchTickets(query) {
  const text = query.trim();
  const key = /^[A-Z][A-Z0-9]+-\d+$/i.test(text) ? text.toUpperCase() : /^\d+$/.test(text) ? `${JIRA_PROJECT_KEY}-${text}` : null;
  const words = text.replace(/["\\]/g, ' ').trim();
  const fields = ['summary', 'status', 'assignee', 'issuetype', 'updated'];
  const [byKey, byText] = await Promise.all([
    // An unknown key is a JQL error: no result then
    key ? searchJira(`key = "${key}"`, fields, 1).catch(() => []) : [],
    words && !/^\d+$/.test(words)
      ? searchJira(`text ~ "${/\s/.test(words) ? words : words + '*'}" ORDER BY updated DESC`, fields, TICKET_SEARCH_LIMIT).catch((err) => {
        if (key) return []; // "MYF2-123" is not searchable as text
        throw err;
      })
      : [],
  ]);
  const seen = new Set();
  return [...byKey, ...byText].filter((i) => !seen.has(i.key) && seen.add(i.key)).map((i) => ({
    title: `${i.key} - ${i.fields.summary}`,
    space: [i.fields.status?.name, i.fields.assignee?.displayName || 'Non assigné'].filter(Boolean).join(' · '),
    url: `${JIRA_BASE_URL.replace(/\/$/, '')}/browse/${i.key}`,
  }));
}

module.exports = { TILES, getStatusTile, getSprintSummary, getMyWork, searchTickets };
