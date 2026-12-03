// The dashboard page (HTML only: the styles and the page code are the static files of public/)
const { JIRA_BASE_URL, JIRA_COMPONENT, JIRA_BOARD_ID, MEP_BASE_URL, AZURE_DEVOPS_ORG, SUPERVISION_WEB_URL, SHORTCUT_SCOPES } = require('./config');
const { RE7_ENVIRONMENTS } = require('./sources/releases');
const { TILES } = require('./sources/jira');

// Line icons shown in the blue badge at the top right of each tile; each badge links to the related tool.
// Web pages open in a new tab; an app link (such as claude://, which opens the Claude desktop app) opens in place.
const svg = (body, variant = '') => (href, label) => {
  // No link configured: a plain badge
  if (!href) return `<span class="card-icon ${variant}" aria-hidden="true"><svg viewBox="0 0 24 24">${body}</svg></span>`;
  const target = /^https?:/.test(href) ? ' target="_blank" rel="noopener"' : '';
  return `<a class="card-icon ${variant}" href="${href}"${target} title="${label}" aria-label="${label}"><svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg></a>`;
};
const ICON_LINKS = {
  jira: [`${JIRA_BASE_URL.replace(/\/$/, '')}/jira/software/projects/MYF2/boards/${JIRA_BOARD_ID}`, 'Ouvrir le tableau Jira'],
  mep: [MEP_BASE_URL, 'Ouvrir Assistant MEP'],
  re7: [`https://dev.azure.com/${AZURE_DEVOPS_ORG}/`, 'Ouvrir Azure DevOps'],
  assistances: ['https://outils.intranet.fiteco.com/informatique/assistance-informatique/assistances', 'Ouvrir les assistances'],
  claude: ['claude://', "Ouvrir l'application Claude"],
  conges: ['https://fiteco.rhsuite.silae.fr/planning/mes-absences', 'Ouvrir mes absences (Silae)'],
  supervision: [SUPERVISION_WEB_URL, 'Ouvrir Supervision'],
};
const ICONS = {
  // Jira mark (three stacked chevrons)
  jira: svg('<path class="filled" d="M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0z"/>'),
  // Intranet mark: three sweeping curves rising to the top right
  intranet: svg('<path d="M3 21C6 13 12 7.5 21 5"/><path d="M8 21c2.5-5.5 6.5-9 13-10.5"/><path d="M13 21c1.8-3.2 4.2-5.2 8-6.2"/>', 'red'),
  // Claude mark: a hand-drawn spark with uneven rays
  claude: svg('<path d="M12 12 12 3.5M12 12l5.6-6.3M12 12l8.3-1.8M12 12l7 4.6M12 12l1.5 8.5M12 12l-5 6.6M12 12l-8.3 1.6M12 12 4.6 6.4M12 12 8.6 4"/>', 'claude'),
  // Git merge: two branches joining
  merge: svg('<circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="12" r="2.5"/><path d="M6 7.5v9M6 8c0 4 4 4 9.5 4"/>', 'dark'),
  // Azure DevOps mark
  azure: svg('<path class="filled" d="M0 8.877 2.247 5.91l8.405-3.416V.022l7.37 5.393L2.966 8.338v8.225L0 15.707zm24-4.45v14.651l-5.753 4.9-9.303-3.057v3.056l-5.978-7.416 15.057 1.798V5.415z"/>', 'azure'),
  // Checked box
  todo: svg('<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 12.5l3 3 5-6"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', 'orange'),
  // Shield with a check mark
  shield: svg('<path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>', 'red'),
  // Speech bubble (word of the day)
  bubble: svg('<path d="M4 5h16v10H9l-5 4z"/>', 'dark'),
};

// Jira status names are upper case ("PRÊT POUR MEP"): shown in sentence case, acronyms kept ("Prêt pour MEP")
const ACRONYMS = new Set(['MEP', 'RE7', 'PR']);
const sentenceCase = (text) => text.toLowerCase().replace(/^./, (c) => c.toUpperCase())
  .replace(/\p{L}[\p{L}\d]*/gu, (word) => (ACRONYMS.has(word.toUpperCase()) ? word.toUpperCase() : word));

// JSON safe inside a <script> element
const toScript = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

// The page, given the URL of each static file of public/ (versioned, see server.js)
const renderPage = (asset) => `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <title>MyDashboard</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700&family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500;600&family=Orbitron:wght@500;600;700&family=Rajdhani:wght@500;600;700&display=swap">
  <link rel="stylesheet" href="${asset('style.css')}">
  <link rel="stylesheet" href="${asset('light.css')}">
  <link rel="stylesheet" href="${asset('jarvis.css')}">
  <script>try {
    if (localStorage.getItem('mydashboard-light') === '1') document.documentElement.classList.add('light');
    if (localStorage.getItem('mydashboard-jarvis') === '1') document.documentElement.classList.add('jarvis');
  } catch { /* default theme */ }</script>
</head>
<body>
  <aside>
    <div class="sprint-brand" id="sprint-card">
      <div class="sprint-head"><span class="sprint-name" title="Sprint ${JIRA_COMPONENT}">Sprint ${JIRA_COMPONENT}</span><span class="sprint-info"></span></div>
      <div class="sprint-stats"></div>
    </div>
    <div class="card" id="docs-card">
      <div class="docs-search main-search"><div class="search-row"><label class="search-field"><input type="search" placeholder="Rechercher…" autocomplete="off" spellcheck="false" aria-label="Rechercher dans les notes Obsidian et la documentation, ou un raccourci en commençant par deux-points"></label><button type="button" class="note-add" title="Ajouter une note dans Obsidian (Alt+N)" aria-label="Ajouter une note dans Obsidian"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button></div>
        <div class="docs-results"></div><div class="docs-results shortcut-results"></div>
      </div>
    </div>
    <div class="section-label">Mes tickets</div>
    <div id="my-work"></div>
    <div id="agenda"><div class="agenda-label">Prochains rendez-vous</div></div>
  </aside>
  <main>
    <!-- Empty top bar: kept as the first row of the grid, which the saved tile layouts and the JARVIS layout count on -->
    <header class="topbar"></header>
    <div class="tiles">
${TILES.map((t) => `    <div class="card" data-tile="${t.id}">
      <div class="card-title">${sentenceCase(t.status.replace(/^\d+\.\s*/, ''))}${ICONS.jira(...ICON_LINKS.jira)}</div>
      <a class="card-main" target="_blank" rel="noopener">
        <div class="card-value">…</div>
      </a>
      <div class="card-links"></div>
    </div>`).join('\n')}
      <div class="card" id="release-card">
        <div class="card-title">MEP${ICONS.merge(...ICON_LINKS.mep)}</div>
        <div class="release-pane" data-pane="mep">
          <div class="release-project" data-project="mya"><div class="release-name">Mya</div><div class="release-list"></div></div>
          <div class="release-project" data-project="myfiteco"><div class="release-name">MyFiteco</div><div class="release-list"></div></div>
          <div class="release-project release-testauto"><span class="release-name">Test auto :</span><a class="release-tests">…</a></div>
        </div>
      </div>
      <div class="card" id="re7-card">
        <div class="card-title">RE7${ICONS.azure(...ICON_LINKS.re7)}</div>
        <div class="release-pane" data-pane="re7">
          <div class="release-project" data-project="mya"><div class="release-name">Mya</div><div class="release-list"></div></div>
          <div class="release-project" data-project="myfiteco"><div class="release-name">MyFiteco</div><div class="release-list"></div></div>
          <div class="release-project release-envs">
            <div class="release-name">Environnements de recette</div>
            ${Object.entries(RE7_ENVIRONMENTS).map(([name, envs]) => `<div class="release-env-row"><span class="release-env-project">${name} :</span>${
              envs.map(([branch, url]) => `<a class="release-env" href="${url}" target="_blank" rel="noopener" title="${url}">${branch}</a>`).join(', ')}</div>`).join('')}
          </div>
        </div>
      </div>
      <div class="card" id="assist-card">
        <div class="card-title">Assistances Mya / Intranet${ICONS.intranet(...ICON_LINKS.assistances)}</div>
        <div class="card-body">
        <div class="assist-columns">
          <div class="assist-group" data-group="waiting">
            <div class="assist-head">
              <div class="assist-label">En attente d'affectation</div>
              <div class="card-value">…</div>
            </div>
            <div class="assist-list"></div>
          </div>
          <div class="assist-group" data-group="inProgress">
            <div class="assist-head">
              <div class="assist-label">En cours de résolution</div>
              <div class="card-value">…</div>
            </div>
            <div class="assist-list"></div>
          </div>
        </div>
        </div>
      </div>
    </div>
    <div class="bottom-row">
    <div class="card" id="claude-card">
      <div class="card-title">Mon usage Claude${ICONS.claude(...ICON_LINKS.claude)}</div>
      <div class="card-body">
      <div class="usage" data-window="fiveHour">
        <div class="usage-head"><span>Session <span class="usage-reset"></span></span><span class="usage-percent">…</span></div>
        <div class="usage-bar"><div></div></div>
      </div>
      <div class="usage" data-window="week">
        <div class="usage-head"><span>Semaine <span class="usage-reset"></span></span><span class="usage-percent">…</span></div>
        <div class="usage-bar"><div></div></div>
      </div>
      <div class="usage-days" aria-label="Activité des 7 derniers jours"></div>
      <div class="usage-stats">
        <span class="usage-stat" title="Part des tokens d'entrée relus depuis le cache cette semaine (plus c'est haut, plus c'est économe)">Cache <b class="usage-cache">…</b></span>
        <span class="usage-stat" title="Estimation au tarif de l'API, pas ce qui est facturé par l'abonnement">API ≈ <b class="usage-cost">…</b></span>
      </div>
      </div>
    </div>
    <div class="card" id="conges-card">
      <div class="card-title">Mes congés${ICONS.sun(...ICON_LINKS.conges)}</div>
      <div class="card-body">
      <div class="conges-body">
        <div class="conges-info">
          <div class="card-value card-value-sm">…</div>
          <div id="conges-upcoming"></div>
        </div>
        <table class="balance">
          <thead><tr><th></th><th>Aujourd'hui</th><th id="balance-next-label">Fin du mois</th></tr></thead>
          <tbody></tbody>
        </table>
      </div>
      </div>
    </div>
    <div class="card" id="supervision-card">
      <div class="card-title">Supervision <span class="supervision-info"></span>${ICONS.shield(...ICON_LINKS.supervision)}</div>
      <div class="supervision-loading">Récupération en cours…</div>
      <div class="assist-columns supervision-columns"></div>
    </div>
    <div class="card" id="word-card">
      <div class="card-title">Mot du jour <button type="button" class="word-new" title="Afficher un autre mot">New</button>${ICONS.bubble('https://www.deepl.com/fr/translator', 'Ouvrir DeepL')}</div>
      <div class="card-body">
      <div class="word-body">
        <div><div class="word-jp"></div><div class="word-romaji"></div><div class="word-fr"></div></div>
        <div class="word-sentence"><div class="word-sentence-jp"></div><div class="word-sentence-romaji"></div></div>
        <div class="word-translation"></div>
      </div>
      </div>
    </div>
    <div class="card" id="todo-card">
      <div class="card-title">To-do <span class="todo-count"></span>${ICONS.todo()}</div>
      <form class="todo-form" autocomplete="off">
        <div class="todo-row">
          <input type="text" name="text" maxlength="300" placeholder="Nouveau rappel… (Entrée)" aria-label="Nouveau rappel, Entrée pour l'ajouter">
        </div>
        <div class="todo-levels" role="radiogroup" aria-label="Niveau d'urgence">
          <label class="todo-level" data-level="vital"><input type="radio" name="level" value="vital">Vital</label>
          <label class="todo-level" data-level="urgent"><input type="radio" name="level" value="urgent">Urgent</label>
          <label class="todo-level" data-level="modere"><input type="radio" name="level" value="modere" checked>Modéré</label>
          <label class="todo-level" data-level="chill"><input type="radio" name="level" value="chill">Chill</label>
        </div>
      </form>
      <ul class="todo-list"></ul>
    </div>
    </div>
  </main>
  <script>window.DASHBOARD_CONFIG = ${toScript({ shortcutScopes: SHORTCUT_SCOPES.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).sort() })};</script>
  <script src="${asset('live-reload.js')}"></script>
  <script src="${asset('core.js')}"></script>
  <script src="${asset('tiles.js')}"></script>
  <script src="${asset('search.js')}"></script>
  <script src="${asset('layout.js')}"></script>
  <script src="${asset('theme.js')}"></script>
  <script src="${asset('jarvis.js')}"></script></body>
</html>`;

module.exports = { renderPage };
