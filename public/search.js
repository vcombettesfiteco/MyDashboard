// Searches (Obsidian notes and documentation, Jira tickets with Alt+J), the new note form (also Alt+N), the shortcuts (":" in the search field)
// and its details modal

// Keyboard, from anywhere: Alt+N opens the new note form (unless it is already open), Alt+J the Jira ticket search
document.addEventListener('keydown', (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.code === 'KeyN') {
    e.preventDefault();
    if (!document.querySelector('.note-form')) openNoteForm();
  } else if (e.code === 'KeyJ') {
    e.preventDefault();
    openJiraSearch();
  }
});

// List search: debounced queries, arrows to move, Enter to open the selected (or first) result.
// sources: one endpoint, or [{ url, label }] queried together and listed one after the other under their label;
// each endpoint returns [{ title, space, url, snippet? }]. A source in error shows its error, the others still show.
// skip(value): values left to another handler on the same field (no search, no keys handled).
function setupListSearch(box, sources, skip = () => false) {
  const groups = typeof sources === 'string' ? [{ url: sources }] : sources;
  const input = box.querySelector('input');
  const results = box.querySelector('.docs-results');
  let timer;
  let controller;
  let active = -1;

  function setActive(index) {
    const items = results.querySelectorAll('.docs-result');
    if (!items.length) return;
    active = (index + items.length) % items.length;
    items.forEach((item, i) => item.classList.toggle('active', i === active));
    items[active].scrollIntoView({ block: 'nearest' });
  }

  async function search(query) {
    controller?.abort();
    const current = new AbortController();
    controller = current;
    try {
      const answers = await Promise.allSettled(groups.map(async ({ url }) => {
        const res = await fetch(url + '?q=' + encodeURIComponent(query), { signal: current.signal });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        return data;
      }));
      if (current.signal.aborted) return; // a newer search runs
      results.replaceChildren();
      results.scrollTop = 0;
      active = -1;
      const found = answers.some((a) => a.status === 'fulfilled' && a.value.length);
      if (!found && answers.every((a) => a.status === 'fulfilled')) results.append(el('div', 'docs-empty', 'Aucun résultat'));
      answers.forEach((answer, i) => {
        if (answer.status === 'rejected') {
          results.append(el('div', 'card-error', (groups[i].label ? groups[i].label + ' : ' : '') + answer.reason.message));
          return;
        }
        if (!answer.value.length) return;
        if (groups[i].label) results.append(el('div', 'docs-group', groups[i].label));
        renderRows(answer.value);
      });
    } catch (err) {
      if (err.name === 'AbortError') return;
      results.replaceChildren(el('div', 'card-error', err.message));
    }
  }

  function renderRows(data) {
    for (const r of data) {
      // Title, then where it comes from (documentation space, note folder) in small, and the matching text if any
      const item = el('a', 'docs-result');
      item.append(el('span', 'docs-label', r.title));
      if (r.space) item.append(el('span', 'docs-space', r.space));
      if (r.snippet) item.append(el('div', 'docs-snippet', r.snippet));
      item.href = r.url;
      // Web pages in a new tab; app links (obsidian://) open the app and leave the dashboard as it is
      if (/^https?:/.test(r.url)) {
        item.target = '_blank';
        item.rel = 'noopener';
      }
      item.title = r.title + (r.space ? ' — ' + r.space : '');
      results.append(item);
    }
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const query = input.value.trim();
    if (query.length < 2 || skip(input.value)) {
      controller?.abort();
      results.replaceChildren();
      return;
    }
    timer = setTimeout(() => search(query), 250);
  });
  input.addEventListener('keydown', (e) => {
    if (skip(input.value)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(active + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      // Open the selected result, or the first one
      const items = results.querySelectorAll('.docs-result');
      (items[active] || items[0])?.click();
    } else if (e.key === 'Escape') {
      clearSearch();
    }
  });

  function clearSearch() {
    clearTimeout(timer);
    controller?.abort();
    input.value = '';
    results.replaceChildren();
    active = -1;
  }

  // Once a result is opened (click, middle click or Enter), the search starts over.
  // Cleared on the next tick so that the link is still in the page when the browser follows it.
  const clearAfterOpen = (e) => {
    if (e.target.closest('.docs-result') && (e.type === 'click' || e.button === 1)) setTimeout(clearSearch);
  };
  results.addEventListener('click', clearAfterOpen);
  results.addEventListener('auxclick', clearAfterOpen);

  // The drop-down list closes on a click outside the search (field and list), and opens again when the search field gets the focus back
  document.addEventListener('mousedown', (e) => {
    if (!box.contains(e.target)) results.hidden = true;
  });
  input.addEventListener('focus', () => { results.hidden = false; });
  input.addEventListener('input', () => { results.hidden = false; });
}
// One "Rechercher" field for the Obsidian notes and the documentation; starting with ":" switches it to the shortcuts
setupListSearch(document.querySelector('#docs-card .main-search'), [
  { url: '/api/notes-search', label: 'Notes' },
  { url: '/api/docs-search', label: 'Documentation' },
], (value) => value.startsWith(':'));

// Jira ticket search (Alt+J): every ticket, by number ("123" or "MYF2-123"), title or content. A window built once
// and shown again on each Alt+J (a search left without opening a ticket is still there); a ticket opens in a new tab.
let jiraSearch = null;
function openJiraSearch() {
  if (!jiraSearch) {
    const overlay = el('div', 'person-modal jira-search-modal');
    const dialog = el('div', 'person-dialog');
    const head = el('div', 'person-head');
    const close = el('button', 'person-close', '×');
    close.type = 'button';
    close.title = 'Fermer (Échap)';
    head.append(el('div', 'person-name', 'Rechercher un ticket Jira'), close);
    const box = el('div', 'docs-search jira-search');
    box.innerHTML = '<label class="search-field"><input type="search" placeholder="Numéro, titre ou contenu du ticket…" autocomplete="off"'
      + ' spellcheck="false" aria-label="Rechercher un ticket Jira (numéro, titre ou contenu)"></label><div class="docs-results"></div>';
    const body = el('div', 'person-body');
    body.append(box);
    dialog.append(head, body);
    overlay.append(dialog);
    overlay.hidden = true;
    document.body.append(overlay);
    setupListSearch(box, '/api/jira-search');
    const hide = () => { overlay.hidden = true; };
    close.addEventListener('click', hide);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) hide(); });
    // Escape closes the window (the search itself is kept for the next time)
    overlay.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      hide();
    }, true);
    // Once a ticket is opened, the window closes
    box.querySelector('.docs-results').addEventListener('click', (e) => { if (e.target.closest('.docs-result')) hide(); });
    jiraSearch = { overlay, input: box.querySelector('input'), results: box.querySelector('.docs-results') };
  }
  document.querySelector('.person-modal:not(.jira-search-modal)')?.remove();
  jiraSearch.overlay.hidden = false;
  jiraSearch.results.hidden = false;
  jiraSearch.input.focus();
  jiraSearch.input.select();
}

// "+" next to the notes search (also Alt+N and the "note:" shortcut): form for a new Obsidian note (category picked
// from the vault's folders or typed as a new one, title, Markdown content), or for adding content at the end of an
// existing one. Saved in the vault, then it can be opened in Obsidian. prefill: { category, title } to fill in.
document.querySelector('#docs-card .note-add').addEventListener('click', () => openNoteForm());
function openNoteForm(prefill = {}) {
  document.querySelector('.person-modal')?.remove();
  const overlay = el('div', 'person-modal');
  const dialog = el('div', 'person-dialog');
  const head = el('div', 'person-head');
  const close = el('button', 'person-close', '×');
  close.type = 'button';
  close.title = 'Fermer';
  head.append(el('div', 'person-name', 'Nouvelle note Obsidian'), close);
  const body = el('div', 'person-body');
  const form = el('form', 'note-form');
  form.innerHTML =
    '<label>Catégorie <input name="category" list="note-categories" required autocomplete="off" placeholder="Choisir ou saisir une nouvelle catégorie">'
    + '<small>Une catégorie qui n\'existe pas encore est créée. Sous-dossier : Parent/Enfant.</small></label>'
    + '<datalist id="note-categories"></datalist>'
    + '<label>Titre <input name="title" list="note-titles" required autocomplete="off" placeholder="Choisir une note existante ou saisir un nouveau titre">'
    + '<small class="note-mode"></small></label>'
    + '<datalist id="note-titles"></datalist>'
    + '<label>Contenu <textarea name="content" placeholder="Texte de la note (Markdown)"></textarea></label>'
    + '<div class="note-form-actions"><span class="hint"><kbd>Ctrl</kbd> + <kbd>Entrée</kbd> pour enregistrer</span>'
    + '<button type="button" class="btn" data-cancel>Annuler</button><button type="submit" class="btn btn-primary">Créer la note</button></div>';
  body.append(form);
  dialog.append(head, body);
  overlay.append(dialog);
  document.body.append(overlay);

  const remove = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') remove(); };
  document.addEventListener('keydown', onKey);
  close.addEventListener('click', remove);
  form.querySelector('[data-cancel]').addEventListener('click', remove);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) remove(); });
  form.querySelector('textarea').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit();
  });
  form.elements.category.value = prefill.category || '';
  form.elements.title.value = prefill.title || '';
  // Focus on the first field left to fill
  (prefill.category ? (prefill.title ? form.elements.content : form.elements.title) : form.elements.category).focus();

  // Existing categories, offered in the field's list
  fetch('/api/notes-folders').then((r) => r.json()).then((folders) => {
    if (!Array.isArray(folders)) return;
    const list = form.querySelector('#note-categories');
    for (const f of folders) list.append(Object.assign(document.createElement('option'), { value: f }));
  }).catch(() => {});

  // Existing notes: the title list offers the notes of the chosen category. A title matching one of them (case
  // ignored, like Windows file names) switches the form to adding the content at the end of that note.
  let notes = [];
  let existing = null;
  const key = (s) => s.trim().toLowerCase();
  const folderKey = () => form.elements.category.value.split('/').map((s) => s.trim()).filter(Boolean).join('/').toLowerCase();
  const submitButton = form.querySelector('[type="submit"]');
  const mode = form.querySelector('.note-mode');
  function refreshTitles() {
    const list = form.querySelector('#note-titles');
    list.replaceChildren(...notes.filter((n) => n.folder.toLowerCase() === folderKey())
      .map((n) => Object.assign(document.createElement('option'), { value: n.title })));
    refreshMode();
  }
  function refreshMode() {
    const title = key(form.elements.title.value);
    existing = title ? notes.find((n) => n.folder.toLowerCase() === folderKey() && n.title.toLowerCase() === title) || null : null;
    mode.textContent = !title ? '' : existing ? '✎ Note existante : le contenu sera ajouté à la fin' : '✚ Nouvelle note';
    mode.classList.toggle('append', !!existing);
    submitButton.textContent = existing ? 'Ajouter à la note' : 'Créer la note';
    form.elements.content.placeholder = existing ? 'Texte à ajouter à la fin de la note (Markdown)' : 'Texte de la note (Markdown)';
  }
  form.elements.category.addEventListener('input', refreshTitles);
  form.elements.title.addEventListener('input', refreshMode);
  fetch('/api/notes-list').then((r) => r.json()).then((list) => {
    if (Array.isArray(list)) notes = list;
    refreshTitles();
  }).catch(() => {});

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    form.querySelector('.card-error')?.remove();
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const res = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MyDashboard': '1' },
        body: JSON.stringify({
          category: form.elements.category.value,
          // An existing note keeps its own spelling
          title: existing ? existing.title : form.elements.title.value,
          content: form.elements.content.value,
          append: !!existing,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      const done = el('div', 'note-done');
      const msg = el('div', '');
      msg.append(el('b', '', data.appended ? 'Contenu ajouté' : 'Note créée'), ' : ' + data.path);
      const actions = el('div', 'note-form-actions');
      const open = el('a', 'btn btn-primary', 'Ouvrir dans Obsidian');
      open.href = data.url;
      open.addEventListener('click', () => setTimeout(remove));
      const ok = el('button', 'btn', 'Fermer');
      ok.type = 'button';
      ok.addEventListener('click', remove);
      actions.append(ok, open);
      done.append(msg, actions);
      body.replaceChildren(done);
      open.focus();
    } catch (err) {
      submit.disabled = false;
      form.querySelector('.note-form-actions').before(el('div', 'card-error', err.message));
    }
  });
}

// Shortcuts, in the "Rechercher" field once it starts with ":": ":keyword:text", where the keyword (from SHORTCUT_SCOPES) picks the scope of the proposal.
// Typing the start of a keyword suggests the matching scopes; after the colon, the scope's actions are suggested
// (filtered by the text typed) and picking one opens its URL. Actions are listed per scope in SHORTCUT_ACTIONS.
(function setupShortcuts() {
  const SHORTCUT_SCOPES = window.DASHBOARD_CONFIG.shortcutScopes;
  // Hidden scopes: they work when typed but are never proposed ("jarvis:" switches the JARVIS mode, "white:" the white mode)
  const HIDDEN_SCOPES = ['jarvis', 'white'];
  // Scopes acting right away once typed (":jarvis:", ":white:" hidden, ":help" listed): no proposals, the field is emptied.
  // Commands are typed without the closing colon (":help"), and listed that way.
  const COMMANDS = ['help'];
  const scopeLabel = (s) => (COMMANDS.includes(s) ? s : s + ':');
  const INSTANT_ACTIONS = { jarvis: () => window.toggleJarvis?.(), white: () => window.toggleLightTheme?.(), help: () => openKeysHelp() };
  const VISIBLE_SCOPES = SHORTCUT_SCOPES.filter((s) => !HIDDEN_SCOPES.includes(s));
  // One-sentence description of each scope, shown in the list of shortcuts (empty field)
  const SCOPE_DESCRIPTIONS = {
    ut: 'Recherche un utilisateur par nom ou prénom et ouvre sa fiche (AD, Dia, Mongo).',
    soc: 'Recherche une société par son tenant et ouvre sa fiche.',
    site: 'Recherche un site par code ou nom et ouvre sa fiche.',
    to: 'Ouvrir un lien externe.',
    start: 'Lance un projet en local dans Windows Terminal.',
    open: 'Ouvre un dossier local dans l\'explorateur.',
    note: 'Ajoute une note Obsidian, ou du contenu à une note existante (aussi Alt+N).',
    help: 'Liste des touches raccourci du dashboard.',
  };
  const SHORTCUT_ACTIONS = {
    to: [
      { name: 'fx', label: 'FX Validator', url: 'https://fx-validator.td.groupe-fiteco.local/' },
      { name: 'html', label: 'Éditeur HTML', url: 'https://studio.dotim.dev/editeur-html' },
      { name: 'miro', label: 'Tableau Miro', url: 'https://miro.com/app/board/uXjVKHK_RMI=/' },
      { name: 'pipeline myf', label: 'Pipelines MyFiteco', url: 'https://dev.azure.com/myfiteco/Myfiteco/_build' },
      { name: 'pipeline mya', label: 'Pipelines MYA', url: 'https://dev.azure.com/myfiteco/Mya/_build' },
      { name: 'supervision-PA', label: 'Supervision DevOps', url: 'https://supervision-devops.td.groupe-fiteco.local/dashboards/f/ffuviqcg2q5fke/?orgId=1' },
    ],
    // Actions without url: the server opens the project's Windows Terminal layout (START_LAYOUTS),
    // and the app's local page (page) opens in a new tab once it answers
    start: [
      { name: 'mya', label: 'Mya-API, Mya-Web et MyFiteco-API dans Windows Terminal', start: 'mya', page: 'http://localhost:5174/' },
      { name: 'myf', label: 'MyFiteco-Web et MyFiteco-API dans Windows Terminal', start: 'myf', page: 'http://localhost:5173/' },
      { name: 'mysi', label: 'MySI (Azurite et npm run dev) dans Windows Terminal', start: 'mysi', page: 'http://localhost:5175/' },
    ],
    // Actions without url: the server opens the folder in the file explorer (OPEN_FOLDERS)
    open: [
      { name: 'mya', label: 'C:\\Fiteco\\Mya', open: 'mya' },
      { name: 'myf', label: 'C:\\Fiteco\\MyFiteco', open: 'myf' },
      { name: 'mysi', label: 'C:\\Fiteco\\MySI', open: 'mysi' },
      { name: 'lib', label: 'C:\\Fiteco\\Lib', open: 'lib' },
      { name: 'autres', label: 'C:\\Fiteco\\Autres', open: 'autres' },
      { name: 'intranet', label: 'C:\\wamp\\www', open: 'intranet' },
    ],
  };
  // The field is shared with the notes and documentation search: the shortcuts handle it only while it starts with ":",
  // and list their proposals in their own drop-down list
  const box = document.querySelector('#docs-card .main-search');
  const input = box.querySelector('input');
  const results = box.querySelector('.shortcut-results');
  const PREFIX = ':';
  const isShortcut = () => input.value.startsWith(PREFIX);
  const typeScope = (s) => { input.value = PREFIX + scopeLabel(s); input.focus(); render(); };
  let active = -1;
  // Notes of the vault for "note:", loaded on first use and refreshed each time the field gets the focus
  let noteEntries = null;
  input.addEventListener('focus', () => { noteEntries = null; });

  function setActive(index) {
    const items = results.querySelectorAll('.docs-result');
    if (!items.length) return;
    active = (index + items.length) % items.length;
    items.forEach((item, i) => item.classList.toggle('active', i === active));
    items[active].scrollIntoView({ block: 'nearest' });
  }

  function option(label, onPick) {
    const item = el('a', 'docs-result');
    item.append(el('span', 'docs-label', label));
    item.href = '#';
    item.title = label;
    if (onPick) item.addEventListener('click', (e) => { e.preventDefault(); onPick(); });
    return item;
  }

  function render() {
    const shortcut = isShortcut();
    box.classList.toggle('shortcut-mode', shortcut);
    const value = shortcut ? input.value.slice(PREFIX.length).trimStart() : '';
    // A people search waiting or running would refill the list once it is done
    clearTimeout(lookupTimer);
    lookupController?.abort();
    results.replaceChildren();
    active = -1;
    if (!shortcut) return;
    if (!value) {
      // Empty field: the list of shortcuts, only while the field has the focus (not once an option is picked)
      if (document.activeElement === input) showHelp();
      return;
    }
    // A command typed in full (":help") acts right away
    const command = COMMANDS.find((c) => c === value.trim().toLowerCase());
    if (command) return runInstant(command);
    const match = value.match(/^([^:\s]+):\s*(.*)$/);
    if (!match) {
      // No colon yet: suggest the scopes starting with what was typed
      const scopes = VISIBLE_SCOPES.filter((s) => s.startsWith(value.toLowerCase()));
      if (!scopes.length) results.append(el('div', 'docs-empty', 'Aucun scope (' + VISIBLE_SCOPES.join(', ') + ')'));
      for (const s of scopes) {
        results.append(option(scopeLabel(s), () => typeScope(s)));
      }
      return;
    }
    const scope = match[1].toLowerCase();
    const text = match[2].trim();
    if (!SHORTCUT_SCOPES.includes(scope)) {
      results.append(el('div', 'docs-empty', 'Scope inconnu : ' + scope));
      return;
    }
    // Instant scopes ("jarvis:", "white:"): act right away and empty the field
    if (INSTANT_ACTIONS[scope]) return runInstant(scope);
    // "ut:": people whose last or first name starts with the words typed, picking one opens their details
    if (scope === 'ut') {
      searchLookup(text, {
        url: '/api/people?q=',
        minLength: 2,
        hint: 'Tape au moins 2 lettres du nom ou du prénom',
        none: 'Personne trouvée',
        option: (p) => [p.nom + ' ' + p.prenom, p.code + ' · ' + p.site, p.active,
          () => openDetails(p.nom + ' ' + p.prenom, p.code, '/api/person?code=' + encodeURIComponent(p.code))],
      });
      return;
    }
    // "site:": sites whose code or name contains the text typed, picking one opens their details
    if (scope === 'site') {
      searchLookup(text, {
        url: '/api/sites?q=',
        minLength: 1,
        hint: 'Tape une partie du nom du site',
        none: 'Aucun site',
        option: (s) => [s.name, s.site + (s.region ? ' · ' + s.region : ''), true,
          () => openDetails(s.name, s.site, '/api/site?id=' + encodeURIComponent(s.id))],
      });
      return;
    }
    // "soc:": companies whose tenant is the number typed, picking one opens their details
    if (scope === 'soc') {
      searchLookup(text, {
        url: '/api/companies?q=',
        minLength: 1,
        hint: 'Tape un tenant',
        none: 'Aucune société',
        option: (c) => [c.name, 'DIA ' + (c.idDia || '—') + ' · ' + c.site + ' / ' + c.tenant, c.active,
          () => openDetails(c.name, c.site + ' / ' + c.tenant, '/api/company?id=' + encodeURIComponent(c.id))],
      });
      return;
    }
    // "note:": a new note titled with the text typed, then the existing notes whose name or folder contains every
    // word typed (adding content to them); picking one opens the note form filled in
    if (scope === 'note') {
      const pick = (label, sub, prefill) => {
        const item = option(label, () => { clear(); results.hidden = true; openNoteForm(prefill); });
        if (sub) item.append(el('span', 'docs-space', sub));
        results.append(item);
      };
      pick('note: ✚ Nouvelle note' + (text ? ' « ' + text + ' »' : ''), '', { title: text });
      if (!text) return;
      const words = text.toLowerCase().split(/\s+/).filter(Boolean);
      const currentValue = input.value;
      (noteEntries ||= fetch('/api/notes-list').then((r) => r.json()).catch(() => [])).then((list) => {
        if (input.value !== currentValue || !Array.isArray(list)) return; // typed further meanwhile
        list.filter((n) => words.every((w) => (n.folder + ' ' + n.title).toLowerCase().includes(w)))
          .slice(0, 15)
          .forEach((n) => pick('note: ✎ Ajouter à « ' + n.title + ' »', n.folder, { category: n.folder, title: n.title }));
      });
      return;
    }
    // Known scope: suggest its actions whose name starts with the text typed after the colon
    const actions = SHORTCUT_ACTIONS[scope] || [];
    if (!actions.length) {
      results.append(el('div', 'docs-empty', 'Aucune action pour « ' + scope + ' »'));
      return;
    }
    // Word by word: "pipelin my" matches "pipeline myf" and "pipeline mya"
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const matching = actions.filter((a) => {
      const nameWords = a.name.toLowerCase().split(' ');
      return words.every((w, i) => nameWords[i]?.startsWith(w));
    }).sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
    if (!matching.length) results.append(el('div', 'docs-empty', 'Aucune action « ' + text + ' » dans « ' + scope + ' »'));
    for (const a of matching) {
      if (a.start || a.open) {
        // Asks the server to open the terminal layout or the folder; an error (not defined, missing) shows in the list
        const endpoint = a.start ? '/api/start?name=' + encodeURIComponent(a.start) : '/api/open?name=' + encodeURIComponent(a.open);
        const item = option(scope + ': ' + a.name, async () => {
          // The app's page (a.page) is opened in a new tab right away, while the click still allows a new tab,
          // and is loaded once its dev server answers
          const tab = a.page ? window.open('', '_blank') : null;
          if (tab) {
            tab.document.title = 'Démarrage…';
            tab.document.body.textContent = 'Démarrage de ' + a.page + '…';
          }
          try {
            const res = await fetch(endpoint, { method: 'POST', headers: { 'X-MyDashboard': '1' } });
            if (!res.ok) throw new Error((await res.json()).error);
            clear();
            if (tab) waitThenOpen(tab, a.page);
          } catch (err) {
            tab?.close();
            results.replaceChildren(el('div', 'card-error', err.message));
          }
        });
        item.append(el('span', 'docs-space', a.label));
        results.append(item);
        continue;
      }
      const item = option(scope + ': ' + a.name);
      item.title = a.label;
      // A real link, so that it also opens with a middle click; the field is cleared once it is opened
      item.href = a.url;
      item.target = '_blank';
      item.rel = 'noopener';
      item.addEventListener('click', () => setTimeout(clear));
      item.addEventListener('auxclick', (e) => { if (e.button === 1) setTimeout(clear); });
      results.append(item);
    }
  }

  // Loads url in tab once its dev server answers (checked every second, for up to 2 minutes): a no-cors request
  // only fails while nothing listens on the port. After 2 minutes the page is loaded anyway.
  async function waitThenOpen(tab, url) {
    for (let i = 0; i < 120 && !tab.closed; i++) {
      try {
        await fetch(url, { mode: 'no-cors', cache: 'no-store' });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    if (!tab.closed) tab.location.href = url;
  }

  // Server-side lookup ("ut:" people, "soc:" companies), debounced; an older request still running is cancelled.
  // config.option(row) gives [label, detail in small, active, onPick]; inactive rows are greyed out.
  let lookupTimer;
  let lookupController;
  function searchLookup(text, config) {
    if (text.length < config.minLength) {
      results.append(el('div', 'docs-empty', config.hint));
      return;
    }
    results.append(el('div', 'docs-empty', 'Recherche…'));
    lookupTimer = setTimeout(async () => {
      lookupController = new AbortController();
      try {
        const res = await fetch(config.url + encodeURIComponent(text), { signal: lookupController.signal });
        const rows = await res.json();
        if (!res.ok) throw new Error(rows.error);
        results.replaceChildren();
        active = -1;
        if (!rows.length) results.append(el('div', 'docs-empty', config.none + ' pour « ' + text + ' »'));
        for (const row of rows) {
          const [label, detail, isActive, onPick] = config.option(row);
          const item = option(label, () => { clear(); onPick(); });
          item.append(el('span', 'docs-space', detail + (isActive ? '' : ' · annulé')));
          if (!isActive) item.classList.add('inactive');
          results.append(item);
        }
      } catch (err) {
        if (err.name !== 'AbortError') results.replaceChildren(el('div', 'card-error', err.message));
      }
    }, 250);
  }

  function clear() {
    input.value = '';
    render();
  }

  // Instant scope or command: the field is emptied and left, then the action runs
  function runInstant(name) {
    input.value = '';
    input.blur();
    box.classList.remove('shortcut-mode');
    results.hidden = true;
    INSTANT_ACTIONS[name]();
  }

  // Field holding only ":": every scope with a one-sentence description beside it; picking one types it in the field
  function showHelp() {
    clearTimeout(lookupTimer);
    lookupController?.abort();
    results.replaceChildren();
    results.hidden = false;
    active = -1;
    for (const s of VISIBLE_SCOPES) {
      const item = option(scopeLabel(s), () => typeScope(s));
      const desc = SCOPE_DESCRIPTIONS[s];
      if (desc) {
        item.append(el('span', 'docs-space', desc));
        item.title += ' — ' + desc;
      }
      results.append(item);
    }
  }

  input.addEventListener('input', () => { results.hidden = false; render(); });
  input.addEventListener('focus', () => {
    results.hidden = false;
    if (input.value.trim() === PREFIX) showHelp();
  });
  input.addEventListener('keydown', (e) => {
    if (!isShortcut()) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(active + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      const items = results.querySelectorAll('.docs-result');
      (items[active] || items[0])?.click();
    } else if (e.key === 'Escape') {
      input.value = '';
      render();
    }
  });
  document.addEventListener('mousedown', (e) => {
    if (!box.contains(e.target)) results.hidden = true;
  });
})();

// Details modal of the "ut:" (person: AD, Dia, Mongo tabs) and "soc:" (company) shortcuts: the data loaded from
// url is a list of tabs, each a list of sections (label/value table, or list whose items may be in bold)
function openDetails(title, subtitle, url) {
  document.querySelector('.person-modal')?.remove();
  const overlay = el('div', 'person-modal');
  const dialog = el('div', 'person-dialog');
  const head = el('div', 'person-head');
  head.append(el('div', 'person-name', title), el('span', 'docs-space', subtitle));
  const close = el('button', 'person-close', '×');
  close.title = 'Fermer (Échap)';
  head.append(close);
  const tabs = el('div', 'person-tabs');
  const body = el('div', 'person-body', 'Chargement…');
  dialog.append(head, tabs, body);
  overlay.append(dialog);
  document.body.append(overlay);

  const onKey = (e) => { if (e.key === 'Escape') remove(); };
  function remove() {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  }
  close.addEventListener('click', remove);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) remove(); });
  document.addEventListener('keydown', onKey);

  function showTab(tab, button) {
    tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === button));
    body.replaceChildren();
    if (tab.error) return body.append(el('div', 'card-error', tab.error));
    if (!tab.sections.length) return body.append(el('div', 'docs-empty', tab.empty || 'Aucune information'));
    for (const s of tab.sections) {
      if (s.title) body.append(el('div', 'person-section', s.title));
      // A plain list (groups, sites, companies) or a label/value table
      if (s.items) {
        const list = el('ul', 'person-list');
        for (const item of s.items) {
          if (typeof item === 'string') {
            list.append(el('li', '', item));
            continue;
          }
          const li = el('li', item.bold ? 'bold' : '');
          if (item.open) {
            // Opens another details modal in place of this one (a client company from the "Mongo" tab)
            const link = el('a', 'person-link', item.text);
            link.href = '#';
            link.addEventListener('click', (e) => {
              e.preventDefault();
              remove();
              openDetails(item.open.title, item.open.subtitle, item.open.url);
            });
            li.append(link);
          } else {
            li.textContent = item.text;
          }
          list.append(li);
        }
        body.append(list);
        continue;
      }
      const table = el('table', 'person-table');
      for (const [label, value] of s.rows) {
        const row = el('tr', '');
        row.append(el('th', '', label), el('td', value === '—' ? 'empty' : '', value));
        table.append(row);
      }
      body.append(table);
    }
  }

  fetch(url)
    .then(async (res) => {
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      for (const tab of data.tabs) {
        const button = el('button', tab.error ? 'ko' : '', tab.name);
        button.addEventListener('click', () => showTab(tab, button));
        tabs.append(button);
      }
      tabs.hidden = data.tabs.length < 2; // a single tab needs no tab bar
      tabs.querySelector('button').click();
    })
    .catch((err) => body.replaceChildren(el('div', 'card-error', err.message)));
}

// Keys of the dashboard (":help"): a window listing them, closed by Escape, the cross or a click outside
const KEYS_HELP = [
  ['Recherche', [
    [[':'], 'En début de recherche : mode raccourci (:ut:, :to:, :start:…)'],
    [['↑', '↓'], 'Parcourir les résultats'],
    [['Entrée'], 'Ouvrir le résultat sélectionné (ou le premier)'],
    [['Échap'], 'Vider la recherche'],
  ]],
  ['Fenêtres', [
    [['Alt', 'N'], 'Nouvelle note Obsidian'],
    [['Ctrl', 'Entrée'], 'Enregistrer la note'],
    [['Alt', 'J'], 'Rechercher un ticket Jira'],
    [['Échap'], 'Fermer la fenêtre ouverte'],
  ]],
  ['Page', [
    [['F5'], 'Recharger la page (données mises à jour à 8h, 10h30, 14h et 16h)'],
  ]],
  ['Modes', [
    [['Ctrl', 'Shift', 'Espace'], 'Mode JARVIS'],
    [['Ctrl', 'Shift', 'L'], 'Mode blanc / sombre'],
  ]],
  ['Tuiles', [
    [['Glisser le titre'], 'Déplacer une tuile'],
    [['Shift', 'Glisser un bord'], 'Redimensionner une tuile'],
    [['Shift', 'Double-clic sur un bord'], 'Taille par défaut'],
  ]],
  ['To-do', [
    [['Double-clic'], 'Modifier un rappel'],
    [['Entrée'], 'Valider la modification'],
    [['Échap'], 'Annuler la modification'],
  ]],
];
function openKeysHelp() {
  document.querySelector('.keys-help-modal')?.remove();
  const overlay = el('div', 'person-modal keys-help-modal');
  const dialog = el('div', 'person-dialog');
  const head = el('div', 'person-head');
  const close = el('button', 'person-close', '×');
  close.type = 'button';
  close.title = 'Fermer (Échap)';
  head.append(el('div', 'person-name', 'Touches raccourci'), close);
  const body = el('div', 'person-body');
  // One grid for every section, so that the descriptions line up from one section to the next
  const list = el('div', 'keys-help');
  for (const [title, rows] of KEYS_HELP) {
    list.append(el('div', 'person-section', title));
    for (const [keys, label] of rows) {
      const combo = el('span', 'keys-combo');
      keys.forEach((k, i) => {
        if (i) combo.append(el('span', 'keys-plus', '+'));
        combo.append(el('kbd', '', k));
      });
      list.append(combo, el('span', 'keys-label', label));
    }
  }
  body.append(list);
  dialog.append(head, body);
  overlay.append(dialog);
  document.body.append(overlay);
  const remove = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') remove(); };
  document.addEventListener('keydown', onKey);
  close.addEventListener('click', remove);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) remove(); });
  // Focus on the window itself, not on the close button: opened by Enter ("help" picked in the list), the same key
  // would otherwise press the button and close the window right away
  dialog.tabIndex = -1;
  dialog.focus();
}
