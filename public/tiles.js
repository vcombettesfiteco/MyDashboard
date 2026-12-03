// Data of the tiles: each tile loads its own data from /api/... and refreshes it on its own schedule

async function loadTile(card) {
  const value = card.querySelector('.card-value');
  try {
    const res = await fetch('/api/tiles/' + card.dataset.tile);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    value.innerHTML = data.count + ' <span class="card-sub" title="Affectés à moi">' + data.myCount + ' à moi</span>';
    const main = card.querySelector('.card-main');
    main.href = data.jiraUrl;
    // The Jira badge opens the same filtered search as the count, instead of the whole board
    const icon = card.querySelector('.card-title .card-icon');
    if (icon) {
      icon.href = data.jiraUrl;
      icon.title = icon.ariaLabel = 'Ouvrir ces tickets dans Jira';
    }
    main.title = data.issues.map((i) => i.key + ' - ' + i.summary).join('\n');
    const links = card.querySelector('.card-links');
    // One heading per epic theme, in order of first appearance; tickets without an epic come last
    const byEpic = new Map();
    for (const issue of data.links) {
      const epic = issue.epic || 'Sans epic';
      if (!byEpic.has(epic)) byEpic.set(epic, []);
      byEpic.get(epic).push(issue);
    }
    const ordered = [...byEpic].sort(([a], [b]) => (a === 'Sans epic') - (b === 'Sans epic')).flatMap(([epic, list]) => {
      const heading = el('div', 'card-link-epic', epic);
      heading.title = epic + ' (' + list.length + ')';
      return [heading, ...list];
    });
    for (const issue of ordered) {
      if (issue instanceof Node) {
        links.append(issue);
        continue;
      }
      // Colored tiles: red tickets need attention, the others are muted; mine are in bold, red ones included
      const link = el('a', 'card-link' + (data.colored ? ' tone-' + (issue.tone || 'muted') + (issue.mine ? ' mine' : '') : ''), issue.key + ' - ' + issue.summary);
      link.href = issue.url;
      link.target = '_blank';
      link.rel = 'noopener';
      const reason = [issue.tone === 'red' && issue.redReason, issue.mine && 'Assigné à moi'].filter(Boolean).join(', ');
      link.title = link.textContent + (data.colored && reason ? ' (' + reason + ')' : '');
      links.append(link);
    }
  } catch (err) {
    value.textContent = '-';
    card.insertAdjacentHTML('beforeend', '<div class="card-error"></div>');
    card.querySelector('.card-error').textContent = err.message;
  }
}
document.querySelectorAll('[data-tile]').forEach(loadTile);

async function loadMyWork() {
  const container = document.getElementById('my-work');
  try {
    const res = await fetch('/api/my-work');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    if (!data.length) {
      container.append(el('div', 'notes-empty', 'Aucun ticket en cours'));
      return;
    }
    for (const issue of data) {
      const note = el('a', 'note');
      note.href = issue.url;
      note.target = '_blank';
      note.rel = 'noopener';
      const head = el('div', 'note-head');
      const key = el('span', 'note-key', issue.key);
      if (issue.inDevelopment) key.append(copyButton(issue.key + ' : ' + issue.summary));
      head.append(key, el('span', '', issue.status));
      // Title always visible, the excerpt slides open on hover
      const body = el('div', 'note-body');
      const inner = el('div', '');
      if (issue.excerpt) inner.append(el('div', 'note-excerpt', issue.excerpt));
      body.append(inner);
      note.append(head, el('div', 'note-title', issue.summary), body);
      container.append(note);
    }
  } catch (err) {
    container.append(el('div', 'card-error', err.message));
  }
}
loadMyWork();

function formatMeetingTime(startIso, endIso) {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const time = (d) => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const dayDiff = Math.round((new Date(start).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  const day = dayDiff === 0 ? "Aujourd'hui"
    : dayDiff === 1 ? 'Demain'
    : start.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  const label = start <= new Date() ? 'En cours' : day.charAt(0).toUpperCase() + day.slice(1);
  return label + ' · ' + time(start) + ' – ' + time(end);
}

async function loadAgenda() {
  const container = document.getElementById('agenda');
  try {
    const res = await fetch('/api/agenda');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    if (!data.length) {
      container.append(el('div', 'notes-empty', 'Aucun rendez-vous à venir'));
      return;
    }
    const list = el('div', 'meetings');
    container.append(list);
    for (const meeting of data) {
      const item = el(meeting.teamsUrl ? 'a' : 'div', 'meeting');
      if (meeting.teamsUrl) {
        // msteams: protocol opens the desktop app directly instead of a browser tab
        item.href = meeting.teamsUrl.replace(/^https:\/\/teams\.microsoft\.com/, 'msteams:');
        item.title = 'Rejoindre la réunion dans Teams';
      }
      item.append(el('div', 'meeting-when', formatMeetingTime(meeting.start, meeting.end)), el('div', 'meeting-title', meeting.title));
      if (meeting.location) item.append(el('div', 'meeting-where', meeting.location));
      list.append(item);
    }
    // Only the next three meetings are visible, the rest of the week is reached by scrolling
    if (list.children.length > 3) {
      const fourth = list.children[3];
      list.style.maxHeight = (fourth.offsetTop - list.firstElementChild.offsetTop - 10) + 'px';
      list.classList.add('scrollable');
    }
  } catch (err) {
    container.append(el('div', 'card-error', err.message));
  }
  fitAgenda();
}
loadAgenda();

// When an unrolled scroll leaves too little room in the sidebar, the latest meetings disappear one by one,
// and come back as it rolls up again. Runs on every size change of the scrolls, so it follows the animation.
function fitAgenda() {
  const aside = document.querySelector('aside');
  const meetings = [...document.querySelectorAll('#agenda .meeting')];
  meetings.forEach((m) => { m.hidden = false; });
  for (const m of meetings.reverse()) {
    if (aside.scrollHeight <= aside.clientHeight) break;
    m.hidden = true;
  }
}
new ResizeObserver(fitAgenda).observe(document.getElementById('my-work'));
document.getElementById('my-work').addEventListener('transitionend', fitAgenda);
window.addEventListener('resize', fitAgenda);

// Leave dates come from Excel as UTC midnight: format them in UTC to keep the right day
function formatLeave(period) {
  const fmt = (iso, opts) => new Date(iso).toLocaleDateString('fr-FR', { timeZone: 'UTC', ...opts });
  const range = period.start === period.end
    ? fmt(period.start, { weekday: 'short', day: 'numeric', month: 'short' })
    : fmt(period.start, { day: 'numeric', month: 'short' }) + ' → ' + fmt(period.end, { day: 'numeric', month: 'short' });
  const n = (x) => x.toLocaleString('fr-FR');
  const detail = [period.cp && n(period.cp) + ' CP', period.rtt && n(period.rtt) + ' RTT'].filter(Boolean).join(' + ');
  return { range, days: n(period.days) + (period.days > 1 ? ' jours' : ' jour') + ' · ' + detail };
}

async function loadLeaves() {
  const card = document.getElementById('conges-card');
  const value = card.querySelector('.card-value');
  try {
    const res = await fetch('/api/conges');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    const upcoming = document.getElementById('conges-upcoming');
    if (!data.periods.length) {
      value.textContent = 'Aucun congé prévu';
    } else {
      const [next, ...later] = data.periods.map(formatLeave);
      value.textContent = next.range;
      upcoming.append(el('div', 'card-sub', next.days));
      for (const period of later) upcoming.append(el('div', 'card-next', 'Puis ' + period.range + ' (' + period.days + ')'));
    }

    const nextDate = new Date(data.endOfMonth.date);
    document.getElementById('balance-next-label').textContent =
      'Fin ' + nextDate.toLocaleDateString('fr-FR', { timeZone: 'UTC', month: 'short' });
    const num = (x) => {
      const cell = el('td', x < 0 ? 'negative' : '', x.toLocaleString('fr-FR', { maximumFractionDigits: 2 }));
      return cell;
    };
    const rows = [
      ['CP N-1', 'à poser avant le 31 mai', 'n1'],
      ['CP N', 'acquis chaque fin de mois', 'n'],
      ['RTT', 'à poser avant le 31 déc.', 'rtt'],
    ];
    const tbody = card.querySelector('.balance tbody');
    for (const [label, hint, key] of rows) {
      const tr = document.createElement('tr');
      const head = el('td', '', label);
      head.append(el('small', '', hint));
      tr.title = label + ' : ' + hint;
      tr.append(head, num(data.now[key]), num(data.endOfMonth[key]));
      tbody.append(tr);
    }
  } catch (err) {
    value.textContent = '-';
    card.append(el('div', 'card-error', err.message));
  }
}
loadLeaves();

function assistanceItem(a) {
  const item = el(a.url ? 'a' : 'div', a.late ? 'assist-item late' : 'assist-item');
  if (a.url) {
    item.href = a.url;
    item.target = '_blank';
    item.rel = 'noopener';
  }
  // Only the number is shown; details stay available on hover
  const date = new Date(a.date).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  item.textContent = a.id;
  item.title = [a.subtype, date, a.excerpt].join('\n');
  return item;
}

async function loadAssistances() {
  const card = document.getElementById('assist-card');
  try {
    const res = await fetch('/api/assistances');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    for (const group of card.querySelectorAll('.assist-group')) {
      const items = data[group.dataset.group];
      const value = group.querySelector('.card-value');
      value.textContent = items.length;
      const list = group.querySelector('.assist-list');
      items.forEach((a) => list.append(assistanceItem(a)));
    }
  } catch (err) {
    card.append(el('div', 'card-error', err.message));
  }
}
loadAssistances();

// Current sprint as a note: one section per group, listing each ticket's title and a quick summary
async function loadSprint() {
  const card = document.getElementById('sprint-card');
  try {
    const res = await fetch('/api/sprint');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    // The note is also built as plain text, for the copy button next to the tile title: only the group titles,
    // each followed by its epic themes and their tickets' titles (no sprint name, count or ticket number). It is also copied
    // as HTML (group title in red, epic theme sub-titles, bulleted lists) so that it keeps that layout when pasted
    // into PowerPoint or Word.
    const lines = [];
    const html = [];
    // Copied titles lose their prefixes: tags in brackets ("[REVUE] ", "[MUI-23] ") and numbering ("22 — ", "8. ")
    const cleanTitle = (s) => s.replace(/^(\s*\[[^\]]*\])+\s*/, '').replace(/^\d+\s*[.—–-]\s*/, '');
    const COPY_STYLES = {
      group: 'color:#FF0000;font-size:18pt',
      theme: 'color:#000000;font-size:16pt',
      item: 'color:#000000;font-size:14pt;font-weight:normal',
    };
    const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    if (data.sprint) {
      const end = new Date(data.sprint.endDate).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
      card.querySelector('.sprint-name').textContent = data.sprint.name;
      card.querySelector('.sprint-info').textContent = 'fin le ' + end;
    }
    // One pill per group with its ticket count; hovering it shows the group's tickets by epic
    const stats = card.querySelector('.sprint-stats');
    for (const group of data.groups) {
      const stat = el('span', 'sprint-stat');
      stat.tabIndex = 0;
      stat.append(el('i', ''), group.label + ' ', el('b', '', String(group.issues.length)));
      const pop = el('div', 'sprint-pop');
      const section = el('div', 'sprint-section');
      pop.append(section);
      stat.append(pop);
      // The list is fixed (it spreads out of the sidebar): placed under the pill each time it opens
      const place = () => {
        const r = stat.getBoundingClientRect();
        pop.style.left = (r.left - 1) + 'px';
        pop.style.top = r.bottom + 'px';
      };
      stat.addEventListener('mouseenter', place);
      stat.addEventListener('focusin', place);
      stats.append(stat);
      section.append(el('div', 'sprint-section-title', group.label + ' (' + group.issues.length + ') :'));
      lines.push(group.label);
      // Group title in red, 18 pt; then one bold 16 pt sub-title per epic theme, each with its bulleted list in
      // 14 pt. Every element has its own color and size: PowerPoint otherwise carries the title's onto what follows.
      html.push('<p style="' + COPY_STYLES.group + '"><b><span style="' + COPY_STYLES.group + '">' + escapeHtml(group.label) + '</span></b></p>');
      if (!group.issues.length) section.append(el('div', 'sprint-none', 'Aucun ticket'));
      // Sub-sections per epic theme, in order of first appearance; tickets without an epic come last
      const byTheme = new Map();
      for (const issue of group.issues) {
        if (!byTheme.has(issue.theme)) byTheme.set(issue.theme, []);
        byTheme.get(issue.theme).push(issue);
      }
      const themes = [...byTheme].sort(([a], [b]) => (a === 'Sans epic' ? 1 : 0) - (b === 'Sans epic' ? 1 : 0));
      for (const [theme, issues] of themes) {
        const sub = el('div', 'sprint-epic');
        sub.append(el('div', 'sprint-epic-title', theme));
        lines.push(theme);
        const htmlItems = [];
        const list = el('ul', '');
        for (const issue of issues) {
          // "KEY - ticket title": the ticket number in bold links to Jira
          const link = el('a', '', issue.key);
          link.href = issue.url;
          link.target = '_blank';
          link.rel = 'noopener';
          link.title = [issue.status, issue.epic && issue.epic.name].filter(Boolean).join(' · ');
          const item = el('li', '');
          item.append(link, ' - ', el('span', 'sprint-brief', issue.summary));
          list.append(item);
          lines.push('- ' + cleanTitle(issue.summary));
          htmlItems.push('<li style="' + COPY_STYLES.item + '"><span style="' + COPY_STYLES.item + '">' + escapeHtml(cleanTitle(issue.summary)) + '</span></li>');
        }
        sub.append(list);
        section.append(sub);
        html.push('<p style="' + COPY_STYLES.theme + '"><b><span style="' + COPY_STYLES.theme + '">' + escapeHtml(theme) + '</span></b></p>'
          + '<ul style="' + COPY_STYLES.item + '">' + htmlItems.join('') + '</ul>');
      }
      lines.push('');
      html.push('<p style="' + COPY_STYLES.item + '">&nbsp;</p>');
    }
    html.pop(); // no blank paragraph after the last group
    card.querySelector('.sprint-info').after(copyButton(lines.join('\n').trim(), 'Copier le contenu de la note', html.join('')));
  } catch (err) {
    card.append(el('div', 'card-error', err.message));
  }
}
loadSprint();

// Supervision tile: the integrity checks first, then the Supervision dashboard indicators. Each part fills its own
// container (display: contents, so that all blocks share the tile's grid) and does not wait for the other.
const supervisionColumns = document.querySelector('#supervision-card .supervision-columns');
const supervisionBlocs = el('div', 'supervision-part');
const supervisionIndicators = el('div', 'supervision-part');
supervisionColumns.append(supervisionBlocs, supervisionIndicators);
// "Récupération en cours…" stays until both parts are loaded and no integrity check is running
const supervisionPending = { blocs: true, indicators: true };
function setSupervisionPending(part, pending) {
  supervisionPending[part] = pending;
  document.querySelector('#supervision-card .supervision-loading').hidden = !supervisionPending.blocs && !supervisionPending.indicators;
}

// Copy button: text summary of what is in red, dashboard indicators first, then the integrity checks.
// One title line per indicator or block, then one "❌" line per problem.
const supervisionLatest = { blocs: [], indicators: [] };
function supervisionSummary() {
  const lines = [];
  for (const i of supervisionLatest.indicators) {
    if (i.error) lines.push(i.title, '⚠️ Lecture impossible : ' + i.error);
    else if (!i.ok) lines.push(i.title, '❌ ' + (i.summary || i.detail || i.value).replace(/\n/g, ' '));
  }
  for (const b of supervisionLatest.blocs) {
    if (b.error) lines.push(b.title, '⚠️ ' + b.error);
    else if (b.failed.length) lines.push(b.title, ...b.failed.map((r) => '❌ ' + (r.count === 'ERREUR' ? 'Erreur sur ' + r.name : r.count + ' ' + r.name)));
  }
  return lines.length ? lines.join('\n') : '✅ Supervision : aucune anomalie';
}
document.querySelector('#supervision-card .supervision-info').after(copyButton(supervisionSummary, 'Copier le résumé de la supervision'));

// Integrity checks: validated count per block and the requests in red in the tooltip.
// The server checks in the background at the refresh times (8:00, 10:30, 14:00, 16:00); the tile asks for the latest
// result every 5 minutes (the server's last check, no new one).
async function loadSupervision() {
  const info = document.querySelector('#supervision-card .supervision-info');
  try {
    const res = await fetch('/api/supervision');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    const time = new Date(data.checkedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    info.textContent = '· vérifié à ' + time;
    // A check is running (at a refresh time): ask again soon to show its result once done
    setSupervisionPending('blocs', !!data.refreshing);
    if (data.refreshing) setTimeout(loadSupervision, 15 * 1000);
    supervisionBlocs.replaceChildren();
    supervisionLatest.blocs = data.blocs;
    for (const bloc of data.blocs) {
      // Validated count only; the red requests are listed in the tooltip
      const group = el('div', 'assist-group');
      group.append(el('div', 'assist-label', bloc.title));
      if (bloc.error) {
        group.append(el('div', 'card-error', bloc.error));
      } else {
        group.append(el('div', 'card-value ' + (bloc.failed.length ? 'ko' : 'ok'), (bloc.total - bloc.failed.length) + '/' + bloc.total));
        group.title = (bloc.description || bloc.title)
          + (bloc.failed.length ? '\n\nEn rouge :\n' + bloc.failed.map((r) => '- ' + r.name + ' : ' + r.count).join('\n') : '');
      }
      supervisionBlocs.append(group);
    }
  } catch (err) {
    supervisionBlocs.replaceChildren(el('div', 'card-error', err.message));
    setSupervisionPending('blocs', false);
  }
}
loadSupervision();
setInterval(loadSupervision, 5 * 60 * 1000);

// Supervision dashboard indicators in red (HealthChecks, Coala, PM2...): value only, details in the tooltip
async function loadSupervisionIndicators() {
  try {
    const res = await fetch('/api/supervision-indicators');
    const indicators = await res.json();
    if (!res.ok) throw new Error(indicators.error);
    supervisionIndicators.replaceChildren();
    supervisionLatest.indicators = indicators;
    // Only the indicators in red (or that could not be read) are shown
    for (const indicator of indicators.filter((i) => i.error || !i.ok)) {
      const group = el('div', 'assist-group');
      group.append(el('div', 'assist-label', indicator.title));
      if (indicator.error) {
        group.append(el('div', 'card-error', indicator.error));
      } else {
        group.append(el('div', 'card-value ' + (indicator.ok ? 'ok' : 'ko'), indicator.value));
        group.title = indicator.detail || indicator.title;
      }
      supervisionIndicators.append(group);
    }
  } catch (err) {
    supervisionIndicators.replaceChildren(el('div', 'card-error', err.message));
  }
  setSupervisionPending('indicators', false);
}
loadSupervisionIndicators();
setInterval(loadSupervisionIndicators, 5 * 60 * 1000);

// To-do reminders, stored by the server; the level badge cycles through the levels, the box marks the reminder done (removes it)
(function setupTodos() {
  const card = document.getElementById('todo-card');
  const form = card.querySelector('.todo-form');
  const list = card.querySelector('.todo-list');
  const LEVELS = ['vital', 'urgent', 'modere', 'chill'];
  const LABELS = { vital: 'Vital', urgent: 'Urgent', modere: 'Modéré', chill: 'Chill' };
  const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>';

  // One group per urgency level, from vital to chill (oldest first in each). A reminder changes level by being dragged
  // onto another group: while dragging, the empty groups show up as drop zones.
  function render(todos) {
    card.querySelector('.todo-count').textContent = todos.length ? '· ' + todos.length : '';
    if (!todos.length) {
      list.replaceChildren(el('li', 'todo-empty', 'Rien à faire, tranquille 🌴'));
      return;
    }
    const nodes = [];
    for (const level of LEVELS) {
      const group = todos.filter((t) => t.level === level).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const head = el('li', 'todo-group' + (group.length ? '' : ' empty'));
      head.dataset.level = level;
      head.append(el('span', 'todo-group-name', LABELS[level]), el('span', 'todo-group-count', group.length ? String(group.length) : 'Déposer ici'));
      nodes.push(head, ...group.map(todoItem));
    }
    list.replaceChildren(...nodes);
  }

  function todoItem(todo) {
    const item = el('li', 'todo-item');
    item.dataset.level = todo.level;
    item.dataset.id = todo.id;
    item.draggable = true;
    item.title = 'Glisser vers une autre catégorie pour changer l\'urgence';
    const check = el('button', 'todo-check');
    check.type = 'button';
    check.title = 'Fait (supprime le rappel)';
    check.setAttribute('aria-label', 'Marquer comme fait : ' + todo.text);
    check.innerHTML = CHECK;
    check.addEventListener('click', () => {
      item.classList.add('done');
      setTimeout(() => send({ action: 'delete', id: todo.id }), 220);
    });
    const text = el('span', 'todo-text', todo.text);
    text.title = 'Ajouté le ' + new Date(todo.createdAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
      + ' · double-clic pour modifier';
    text.addEventListener('dblclick', () => startEdit(item, text, todo));
    const pen = el('button', 'todo-edit', '✎');
    pen.type = 'button';
    pen.title = 'Modifier le rappel';
    pen.setAttribute('aria-label', 'Modifier le rappel : ' + todo.text);
    pen.addEventListener('click', () => startEdit(item, text, todo));
    item.append(check, text, pen);
    return item;
  }

  // Drag and drop between the groups
  let draggedTodo = null;
  const levelUnder = (e) => e.target.closest?.('.todo-group, .todo-item')?.dataset.level;
  const clearDrop = () => list.querySelectorAll('.drop-level').forEach((n) => n.classList.remove('drop-level'));
  list.addEventListener('dragstart', (e) => {
    const item = e.target.closest?.('.todo-item');
    if (!item || item.classList.contains('editing')) return;
    draggedTodo = item;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', item.dataset.id);
    requestAnimationFrame(() => {
      if (draggedTodo !== item) return;
      item.classList.add('dragging');
      list.classList.add('dragging');
    });
  });
  list.addEventListener('dragover', (e) => {
    const level = draggedTodo && levelUnder(e);
    if (!level) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    clearDrop();
    list.querySelector('.todo-group[data-level="' + level + '"]')?.classList.add('drop-level');
  });
  list.addEventListener('drop', (e) => {
    const level = draggedTodo && levelUnder(e);
    if (!level) return;
    e.preventDefault();
    e.stopPropagation();
    if (level !== draggedTodo.dataset.level) send({ action: 'level', id: draggedTodo.dataset.id, level });
  });
  list.addEventListener('dragend', () => {
    draggedTodo?.classList.remove('dragging');
    list.classList.remove('dragging');
    clearDrop();
    draggedTodo = null;
  });

  // Edits the text in place: Enter (or leaving the field) saves, Escape cancels
  function startEdit(item, text, todo) {
    if (item.classList.contains('editing')) return;
    item.classList.add('editing');
    item.draggable = false; // text can be selected with the mouse while editing
    const input = el('textarea', 'todo-input');
    input.value = todo.text;
    input.maxLength = 300;
    input.rows = 1;
    text.replaceWith(input);
    const fit = () => { input.style.height = 'auto'; input.style.height = input.scrollHeight + 'px'; };
    fit();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const value = input.value.trim();
      if (save && value && value !== todo.text) send({ action: 'edit', id: todo.id, text: value });
      else {
        input.replaceWith(text);
        item.classList.remove('editing');
        item.draggable = true;
      }
    };
    input.addEventListener('input', fit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    });
    input.addEventListener('blur', () => finish(true));
  }

  function showError(message) {
    list.prepend(el('li', 'card-error', message));
  }

  async function send(body) {
    try {
      const res = await fetch('/api/todos', {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', 'X-MyDashboard': '1' },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      render(data);
      return true;
    } catch (err) {
      showError(err.message);
      return false;
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = form.elements.text;
    if (!input.value.trim()) return input.focus();
    if (await send({ action: 'add', text: input.value, level: form.elements.level.value })) {
      input.value = '';
      input.focus();
    }
  });
  send();
})();

// Japanese word of the day: the list (loaded from the server) is gone through in turn, one word per calendar day.
// The "New" button picks another word at random; that pick is kept (in this browser) until the end of the day.
(async function setupWordOfTheDay() {
  const card = document.getElementById('word-card');
  let words;
  try {
    const res = await fetch('/api/japanese-words');
    words = await res.json();
    if (!res.ok) throw new Error(words.error);
  } catch (err) {
    card.querySelector('.word-body').replaceChildren(el('div', 'card-error', err.message));
    return;
  }
  const STORAGE_KEY = 'word-of-the-day';
  const now = new Date();
  const today = now.toDateString();
  const dayNumber = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000);

  // A sentence with the word between [ ]: plain text with the word in bold
  function withBoldWord(container, text) {
    container.replaceChildren();
    for (const [i, part] of text.split(/\[|\]/).entries()) {
      container.append(i % 2 ? el('strong', '', part) : document.createTextNode(part));
    }
  }

  function show(index) {
    const word = words[index];
    card.querySelector('.word-jp').textContent = word.jp;
    card.querySelector('.word-romaji').textContent = word.romaji;
    card.querySelector('.word-fr').textContent = word.fr + ' · ' + word.en;
    withBoldWord(card.querySelector('.word-sentence-jp'), word.sentence);
    withBoldWord(card.querySelector('.word-sentence-romaji'), word.sentenceRomaji);
    card.querySelector('.word-translation').replaceChildren(
      el('div', '', word.translation), el('div', 'word-translation-en', word.translationEn));
  }

  // The saved pick is the word itself, so that it survives changes to the list
  let index = dayNumber % words.length;
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    const savedIndex = saved && saved.day === today ? words.findIndex((w) => w.jp === saved.jp) : -1;
    if (savedIndex >= 0) index = savedIndex;
  } catch { /* storage unavailable: the day's word */ }
  show(index);

  card.querySelector('.word-new').addEventListener('click', () => {
    let next;
    do { next = Math.floor(Math.random() * words.length); } while (next === index && words.length > 1);
    index = next;
    show(index);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ day: today, jp: words[index].jp })); } catch { /* not kept */ }
  });
})();


async function loadReleases() {
  const card = document.getElementById('release-card');
  try {
    const res = await fetch('/api/releases');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    // Latest automated test run below the projects: scenarios OK / total, red when any is KO
    const tests = card.querySelector('.release-tests');
    const t = data.testAuto;
    if (t.error) {
      tests.textContent = 'erreur';
      tests.title = t.error;
    } else {
      const [day, time] = t.date.split('-');
      tests.textContent = (t.total - t.ko) + '/' + t.total;
      tests.className = 'release-tests ' + (t.ko ? 'ko' : 'ok');
      tests.title = 'Dernier passage le ' + day.split('/').reverse().join('/') + ' à ' + time.slice(0, 5)
        + (t.ko ? ' — ' + t.ko + ' scénario' + (t.ko > 1 ? 's' : '') + ' KO' : '');
      if (t.url) {
        tests.href = t.url;
        tests.target = '_blank';
        tests.rel = 'noopener';
      }
    }
    renderRe7(document.querySelector('#re7-card [data-pane="re7"]'), data.re7);
    for (const section of card.querySelectorAll('[data-pane="mep"] [data-project]')) {
      const list = section.querySelector('.release-list');
      const branches = data[section.dataset.project];
      if (!branches.length) {
        list.append(el('div', 'release-empty', 'Aucune branche suivie'));
        continue;
      }
      for (const b of branches) {
        const item = el('a', 'release-item');
        item.href = b.url;
        item.target = '_blank';
        item.rel = 'noopener';
        item.title = b.label + ' — ' + b.detail;
        item.append(el('span', 'release-branch', b.branch + ' :'),
          el('span', 'release-state ' + (b.ready ? 'ready' : 'not-ready'), b.ready ? '✓' : '✗'));
        list.append(item);
      }
    }
  } catch (err) {
    card.append(el('div', 'card-error', err.message));
  }
}
loadReleases();

// RE7 tab: "API :" / "WEB :" then one dot per recent run, most recent on the left: green passed, red not passed
// (failed, partially succeeded, canceled), blue running. Each dot links to its run (details in its tooltip).
const RUN_RESULTS = { succeeded: 'Réussi', failed: 'Échoué', partiallySucceeded: 'Partiellement réussi', canceled: 'Annulé' };
const link = (node, url) => Object.assign(node, { href: url, target: '_blank', rel: 'noopener' });
function renderRe7(pane, re7) {
  if (re7.error) {
    // The pipelines are replaced by the error, the environment links stay
    pane.querySelectorAll('[data-project]').forEach((p) => p.remove());
    pane.prepend(el('div', 'card-error', re7.error));
    return;
  }
  for (const section of pane.querySelectorAll('[data-project]')) {
    const list = section.querySelector('.release-list');
    const pipelines = re7[section.dataset.project];
    if (!pipelines.length) list.append(el('div', 'release-empty', 'Aucun pipeline suivi'));
    for (const p of pipelines) {
      const dots = el('span', 'run-dots');
      if (!p.runs.length) dots.append(el('span', 'release-empty', 'Aucune exécution'));
      for (const r of p.runs) {
        const running = r.status !== 'completed';
        const dot = link(el('a', 'run-dot ' + (running ? 'running' : r.result === 'succeeded' ? 'ok' : 'ko')), r.url);
        const d = new Date(r.date);
        dot.title = (running ? 'En cours' : RUN_RESULTS[r.result] || r.result) + ' — ' + r.branch + ' · n° ' + r.number + ' · '
          + d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) + ' '
          + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
        dots.append(dot);
      }
      const name = link(el('a', 'release-branch', p.label + ' :'), p.url);
      name.title = 'Ouvrir le pipeline';
      const item = el('div', 'release-item');
      item.append(name, dots);
      list.append(item);
    }
  }
}

function formatReset(iso) {
  if (!iso) return '';
  const reset = new Date(iso);
  const minutes = Math.max(0, Math.round((reset - Date.now()) / 60000));
  const inText = minutes < 60 ? minutes + ' min'
    : minutes < 24 * 60 ? Math.floor(minutes / 60) + ' h ' + String(minutes % 60).padStart(2, '0')
    : Math.floor(minutes / 1440) + ' j ' + Math.floor((minutes % 1440) / 60) + ' h';
  return '(' + inText + ')';
}

// Local estimate, refreshed every 5 minutes (logs grow while working with Claude)
async function loadClaudeUsage() {
  const card = document.getElementById('claude-card');
  card.querySelector('.card-error')?.remove();
  try {
    const res = await fetch('/api/claude-usage');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    for (const block of card.querySelectorAll('.usage')) {
      const usage = data[block.dataset.window];
      const percent = usage.percent;
      block.querySelector('.usage-percent').textContent = percent === null ? '?' : '~' + percent + ' %';
      const bar = block.querySelector('.usage-bar');
      bar.classList.toggle('warn', percent >= 70 && percent < 90);
      bar.classList.toggle('danger', percent >= 90);
      bar.firstElementChild.style.width = Math.min(percent || 0, 100) + '%';
      const reset = block.querySelector('.usage-reset');
      reset.textContent = formatReset(usage.resetsAt);
      reset.parentElement.title = usage.resetsAt ? 'Temps restant avant la remise à zéro' : 'Aucune session en cours';
    }
    // Activity of the last 7 days: one bar per day, height relative to the busiest day, today highlighted
    const days = card.querySelector('.usage-days');
    days.replaceChildren();
    const max = Math.max(1, ...data.daily.map((d) => d.used));
    data.daily.forEach((d, i) => {
      const date = new Date(d.date);
      const day = el('div', 'usage-day' + (i === data.daily.length - 1 ? ' today' : ''));
      const bar = el('div', 'usage-day-bar');
      bar.style.height = Math.max(d.used ? 6 : 2, Math.round((d.used / max) * 100)) + '%';
      day.append(el('div', 'usage-day-track'), el('span', 'usage-day-label', date.toLocaleDateString('fr-FR', { weekday: 'narrow' })));
      day.firstChild.append(bar);
      day.title = date.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'short' }) + ' : '
        + (d.used / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' M tokens pondérés';
      days.append(day);
    });
    card.querySelector('.usage-cache').textContent = data.cacheRate === null ? '-' : data.cacheRate + ' %';
    const dollars = (x) => x.toLocaleString('fr-FR', { style: 'currency', currency: 'USD', maximumFractionDigits: x < 100 ? 2 : 0 });
    const cost = card.querySelector('.usage-cost');
    cost.textContent = dollars(data.cost.week).replace(/\s?\$US/, ' $') + ' / sem.';
    cost.parentElement.title = 'Estimation au tarif de l\'API, pas ce qui est facturé par l\'abonnement\nAujourd\'hui : '
      + dollars(data.cost.today) + '\nSemaine en cours : ' + dollars(data.cost.week);
  } catch (err) {
    card.append(el('div', 'card-error', err.message));
  }
}
loadClaudeUsage();
setInterval(loadClaudeUsage, 5 * 60 * 1000);
