// Tile layout (move and resize, kept in this browser) and the scheduled page reloads

// Tile layout, kept in this browser:
// - drag a tile by its title and drop it on another one to swap their places (sizes are kept), or anywhere else
//   (an empty spot, or a tile it cannot swap with: the tiles it covers then move aside);
// - resize a tile like a window, from any of its edges or corners, while Shift is held: it snaps to the grid cells
//   and the tiles it covers move to the nearest free places (rows are added at the bottom when needed, empty rows
//   are removed); a double-click on an edge brings the tile back to its default size.
(function setupTileLayout() {
  const main = document.querySelector('main');
  const cards = [...main.querySelectorAll('.card')];
  const keyOf = (c) => c.dataset.tile || c.id;
  const STORAGE_KEY = 'tile-layout';
  const MAX_ROWS = 8;

  // Grid tracks, as [start, end] in px from the content box of main
  function tracks() {
    const cs = getComputedStyle(main);
    const list = (template, gap) => {
      let pos = 0;
      return template.split(' ').map((size) => { const t = [pos, pos + parseFloat(size)]; pos = t[1] + gap; return t; });
    };
    return { cols: list(cs.gridTemplateColumns, parseFloat(cs.columnGap)), rows: list(cs.gridTemplateRows, parseFloat(cs.rowGap)) };
  }

  // Grid area of every tile ("row / row-end|col / col-end"), read from the layout the stylesheet gives.
  // Offsets ignore the slide-in transforms, unlike bounding rectangles.
  function measure() {
    const { cols, rows } = tracks();
    const span = (list, from, to) => {
      const start = list.findIndex(([a]) => Math.abs(a - from) < 3);
      const end = list.findIndex(([, b]) => Math.abs(b - to) < 3);
      return start < 0 || end < start ? null : (start + 1) + ' / ' + (end + 2);
    };
    const areas = {};
    for (const c of cards) {
      const x = c.offsetLeft - main.offsetLeft;
      const y = c.offsetTop - main.offsetTop;
      const col = span(cols, x, x + c.offsetWidth);
      const row = span(rows, y, y + c.offsetHeight);
      if (!col || !row) return null;
      areas[keyOf(c)] = row + '|' + col;
    }
    return areas;
  }

  const defaults = measure();
  if (!defaults) return;

  // Areas as numbers: rows r0..r1 and columns c0..c1, ends excluded (grid line numbers)
  const parse = (area) => {
    const [rows, cols] = area.split('|').map((part) => part.split(' / ').map(Number));
    return { r0: rows[0], r1: rows[1], c0: cols[0], c1: cols[1] };
  };
  const format = (a) => a.r0 + ' / ' + a.r1 + '|' + a.c0 + ' / ' + a.c1;
  const width = (a) => a.c1 - a.c0;
  const height = (a) => a.r1 - a.r0;
  const overlaps = (a, b) => a.r0 < b.r1 && b.r0 < a.r1 && a.c0 < b.c1 && b.c0 < a.c1;
  const contains = (outer, a) => a.r0 >= outer.r0 && a.r1 <= outer.r1 && a.c0 >= outer.c0 && a.c1 <= outer.c1;
  const columnCount = Math.max(...Object.values(defaults).map((area) => parse(area).c1)) - 1;
  // The rows above the tiles (the top bar) are left out
  const minRow = Math.min(...Object.values(defaults).map((area) => parse(area).r0));
  const rowsEnd = (areas) => Math.max(...Object.values(areas).map((area) => parse(area).r1));

  const current = () => Object.fromEntries(cards.map((c) => [keyOf(c), c.style.gridRow + '|' + c.style.gridColumn]));
  const isDefault = (areas) => cards.every((c) => areas[keyOf(c)] === defaults[keyOf(c)]);
  function apply(areas) {
    cards.forEach((c) => {
      const [row, col] = areas[keyOf(c)].split('|');
      c.style.gridRow = row;
      c.style.gridColumn = col;
    });
    // As many rows as the tiles use, sharing the height of the page
    main.style.gridTemplateRows = 'auto '.repeat(minRow - 1) + 'repeat(' + (rowsEnd(areas) - minRow) + ', minmax(0, 1fr))';
  }

  // A saved layout is used only if every tile is in it, inside the grid, and no two tiles overlap
  // (the tiles or the grid may have changed since it was saved)
  const validLayout = (areas) => {
    if (!cards.every((c) => typeof areas[keyOf(c)] === 'string')) return false;
    const list = cards.map((c) => parse(areas[keyOf(c)]));
    return list.every((a, i) => [a.r0, a.r1, a.c0, a.c1].every(Number.isInteger)
      && a.c0 >= 1 && a.c1 > a.c0 && a.c1 - 1 <= columnCount && a.r0 >= minRow && a.r1 > a.r0 && a.r1 - minRow <= MAX_ROWS
      && list.every((b, j) => j <= i || !overlaps(a, b)));
  };

  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch { /* none */ }
  apply(saved && validLayout(saved) ? saved : defaults);

  function save() {
    const areas = current();
    try {
      if (isDefault(areas)) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, JSON.stringify(areas));
    } catch { /* not kept */ }
  }

  // Moves and resizes tiles, sliding each one from where it was (FLIP)
  function moveTo(areas) {
    const before = new Map(cards.map((c) => [c, c.getBoundingClientRect()]));
    apply(areas);
    for (const c of cards) {
      const from = before.get(c);
      const to = c.getBoundingClientRect();
      if (Math.abs(from.left - to.left) < 1 && Math.abs(from.top - to.top) < 1 && Math.abs(from.width - to.width) < 1 && Math.abs(from.height - to.height) < 1) continue;
      c.animate([{ transformOrigin: '0 0', transform: 'translate(' + (from.left - to.left) + 'px, ' + (from.top - to.top) + 'px) scale(' + (from.width / to.width) + ', ' + (from.height / to.height) + ')' },
        { transformOrigin: '0 0', transform: 'none' }], { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    }
    save();
  }

  // Removes the rows no tile uses, moving the tiles below up
  function compact(areas) {
    const list = Object.entries(areas).map(([k, a]) => [k, parse(a)]);
    const end = () => Math.max(...list.map(([, a]) => a.r1));
    for (let r = minRow; r < end();) {
      if (list.some(([, a]) => a.r0 <= r && r < a.r1)) { r++; continue; }
      for (const [, a] of list) if (a.r0 > r) { a.r0--; a.r1--; }
    }
    return Object.fromEntries(list.map(([k, a]) => [k, format(a)]));
  }

  // New areas with one tile at a given area: the tiles it covers move to the free places nearest to where they were
  // (below the others if none is free). Null when that would need too many rows.
  function place(areas, key, area) {
    const result = { ...areas, [key]: format(area) };
    const fixed = [area];
    const displaced = [];
    for (const c of cards) {
      const k = keyOf(c);
      if (k === key) continue;
      const a = parse(result[k]);
      if (overlaps(a, area)) displaced.push([k, a]);
      else fixed.push(a);
    }
    displaced.sort(([, a], [, b]) => a.r0 - b.r0 || a.c0 - b.c0);
    for (const [k, a] of displaced) {
      const w = width(a);
      const h = height(a);
      const end = Math.max(...fixed.map((f) => f.r1));
      let best = null;
      let bestScore = Infinity;
      for (let r = minRow; r <= end; r++) {
        for (let c = 1; c + w - 1 <= columnCount; c++) {
          const spot = { r0: r, r1: r + h, c0: c, c1: c + w };
          if (fixed.some((f) => overlaps(f, spot))) continue;
          const score = Math.abs(r - a.r0) * 2 + Math.abs(c - a.c0);
          if (score < bestScore) { best = spot; bestScore = score; }
        }
      }
      fixed.push(best);
      result[k] = format(best);
    }
    const compacted = compact(result);
    return rowsEnd(compacted) - minRow <= MAX_ROWS ? compacted : null;
  }

  // New areas when a tile is dropped on another one, or null if they cannot swap. Tiles keep their size:
  // - same size: the two tiles swap;
  // - a wide (or tall) tile dropped on smaller ones takes the place they fill together (the target and its neighbours
  //   on that row, or in that column), and they move, side by side (or stacked) and in the same order, into the
  //   place it leaves;
  // - a small tile dropped on a bigger one: the same, seen from the bigger one (it moves where the small one was).
  function plan(drag, target) {
    const areas = current();
    const A = parse(areas[keyOf(drag)]);
    const B = parse(areas[keyOf(target)]);
    if (width(A) === width(B) && height(A) === height(B)) {
      [areas[keyOf(drag)], areas[keyOf(target)]] = [areas[keyOf(target)], areas[keyOf(drag)]];
      return areas;
    }
    // lo / hi: the direction the tiles are lined up in; from / to: the other direction
    const axis = height(A) === height(B) ? { lo: 'c0', hi: 'c1', from: 'r0', to: 'r1', min: 1, max: columnCount + 1 }
      : width(A) === width(B) ? { lo: 'r0', hi: 'r1', from: 'c0', to: 'c1', min: minRow, max: rowsEnd(areas) } : null;
    if (!axis) return null;
    const length = (a) => a[axis.hi] - a[axis.lo];
    const depth = (a) => a[axis.to] - a[axis.from];
    if (length(A) < length(B)) return plan(target, drag);
    const n = length(A);
    const others = cards.filter((c) => c !== drag).map((c) => ({ card: c, area: parse(areas[keyOf(c)]) }));
    // Try the places of the dragged tile's size that cover the target, starting with the one aligned on its first edge
    for (let first = B[axis.lo]; first > B[axis.lo] - n; first--) {
      const region = { ...A, [axis.lo]: first, [axis.hi]: first + n, [axis.from]: B[axis.from], [axis.to]: B[axis.from] + depth(A) };
      if (region[axis.lo] < axis.min || region[axis.hi] > axis.max) continue;
      const moved = others.filter((o) => overlaps(o.area, region));
      // Every tile there must lie wholly inside, and be as deep as the dragged tile so that they fit in its place
      if (!moved.every((o) => contains(region, o.area) && depth(o.area) === depth(A))) continue;
      // The place left free: the dragged tile's area, minus the part the region takes back (same line, shifted)
      let free = A;
      if (overlaps(A, region)) free = A[axis.lo] < region[axis.lo] ? { ...A, [axis.hi]: region[axis.lo] } : { ...A, [axis.lo]: region[axis.hi] };
      if (moved.reduce((total, o) => total + length(o.area), 0) !== length(free)) continue;
      let next = free[axis.lo];
      for (const o of moved.sort((a, b) => a.area[axis.lo] - b.area[axis.lo])) {
        areas[keyOf(o.card)] = format({ ...free, [axis.lo]: next, [axis.hi]: next + length(o.area) });
        next += length(o.area);
      }
      areas[keyOf(drag)] = format(region);
      return areas;
    }
    return null;
  }

  // Grid cell under a point of the page (row and column line numbers); gaps count for the nearest track
  function cellAt(x, y) {
    const box = main.getBoundingClientRect();
    const cs = getComputedStyle(main);
    const { cols, rows } = tracks();
    const index = (list, p) => {
      let i = 0;
      while (i < list.length - 1 && p > (list[i][1] + list[i + 1][0]) / 2) i++;
      return i + 1;
    };
    return {
      c: index(cols, x - box.left - parseFloat(cs.borderLeftWidth) - parseFloat(cs.paddingLeft)),
      r: Math.max(minRow, index(rows, y - box.top - parseFloat(cs.borderTopWidth) - parseFloat(cs.paddingTop))),
    };
  }

  // Outline of where a tile will go while it is moved or resized (red when it cannot go there)
  const ghost = el('div', 'layout-ghost');
  ghost.hidden = true;
  main.append(ghost);
  function showGhost(area, ok) {
    const [row, col] = format(area).split('|');
    ghost.style.gridRow = row;
    ghost.style.gridColumn = col;
    ghost.classList.toggle('ko', !ok);
    ghost.hidden = false;
  }

  // ---------- Resizing ----------
  // Edge of a tile under the pointer: a band along its left, right and bottom borders, mostly in the gap outside it
  // (so that the scroll bars inside the tiles stay usable): 'e', 'w', 's', 'se' or 'sw'; null when none.
  function edgeAt(x, y) {
    for (const card of cards) {
      const r = card.getBoundingClientRect();
      const inRows = y >= r.top - 6 && y <= r.bottom + 7;
      const inColumns = x >= r.left - 6 && x <= r.right + 7;
      const right = inRows && x >= r.right - 3 && x <= r.right + 7;
      const left = inRows && x >= r.left - 6 && x <= r.left + 3;
      const bottom = inColumns && y >= r.bottom - 3 && y <= r.bottom + 7;
      const top = inColumns && y >= r.top - 6 && y <= r.top + 3;
      if (right || left || bottom || top) return { card, edge: (bottom ? 's' : top ? 'n' : '') + (right ? 'e' : left ? 'w' : '') };
    }
    return null;
  }
  const outline = el('div', 'resize-outline');
  outline.hidden = true;
  document.body.append(outline);
  let hover = null;
  function setHover(next) {
    if (hover?.card === next?.card && hover?.edge === next?.edge) return;
    hover = next;
    outline.hidden = !hover;
    if (!hover) {
      delete document.documentElement.dataset.resize;
      return;
    }
    document.documentElement.dataset.resize = hover.edge;
    const r = hover.card.getBoundingClientRect();
    const color = (side) => (hover.edge.includes(side) ? 'var(--accent)' : 'transparent');
    Object.assign(outline.style, {
      top: r.top + 'px', left: r.left + 'px', width: r.width + 'px', height: r.height + 'px',
      borderRightColor: color('e'), borderLeftColor: color('w'), borderBottomColor: color('s'), borderTopColor: color('n'),
    });
  }

  let resizing = null;
  function resizedArea(e) {
    const { start, edge } = resizing;
    const cell = cellAt(e.clientX, e.clientY);
    return {
      ...start,
      c0: edge.includes('w') ? Math.max(1, Math.min(start.c1 - 1, cell.c)) : start.c0,
      c1: edge.includes('e') ? Math.min(columnCount + 1, Math.max(start.c0 + 1, cell.c + 1)) : start.c1,
      r0: edge.includes('n') ? Math.max(minRow, Math.min(start.r1 - 1, cell.r)) : start.r0,
      r1: edge.includes('s') ? Math.min(minRow + MAX_ROWS, Math.max(start.r0 + 1, cell.r + 1)) : start.r1,
    };
  }
  document.addEventListener('pointermove', (e) => {
    if (resizing) {
      const area = resizedArea(e);
      resizing.result = format(area) === format(resizing.start) ? null : place(current(), keyOf(resizing.card), area);
      showGhost(area, !!resizing.result || format(area) === format(resizing.start));
      return;
    }
    pointer = { x: e.clientX, y: e.clientY };
    if (dragged || e.buttons) return;
    // Edges only react while Shift is held, so that they never get in the way of normal use
    setHover(e.shiftKey ? edgeAt(e.clientX, e.clientY) : null);
  });
  // Pressing or releasing Shift without moving the pointer shows or hides the edge under it right away
  let pointer = null;
  const onShift = (e) => {
    if (e.key !== 'Shift' || resizing || dragged || !pointer) return;
    setHover(e.type === 'keydown' ? edgeAt(pointer.x, pointer.y) : null);
  };
  document.addEventListener('keydown', onShift);
  document.addEventListener('keyup', onShift);
  window.addEventListener('blur', () => { if (!resizing) setHover(null); });
  document.addEventListener('pointerdown', (e) => {
    if (!hover || e.button !== 0 || !e.shiftKey) return;
    // Taken before the tile sees it: no drag, no text selection
    e.preventDefault();
    e.stopPropagation();
    resizing = { card: hover.card, edge: hover.edge, start: parse(current()[keyOf(hover.card)]), result: null };
    resizing.card.classList.add('resizing');
    outline.hidden = true;
    showGhost(resizing.start, true);
  }, true);
  function endResize() {
    if (!resizing) return;
    resizing.card.classList.remove('resizing');
    ghost.hidden = true;
    if (resizing.result) moveTo(resizing.result);
    resizing = null;
    setHover(null);
  }
  document.addEventListener('pointerup', endResize);
  document.addEventListener('pointercancel', () => { if (resizing) resizing.result = null; endResize(); });
  // Double-click on an edge: default size again, keeping the top left corner (moved left if it no longer fits)
  document.addEventListener('dblclick', (e) => {
    const target = e.shiftKey && edgeAt(e.clientX, e.clientY);
    if (!target) return;
    e.preventDefault();
    const key = keyOf(target.card);
    const now = parse(current()[key]);
    const size = parse(defaults[key]);
    const c0 = Math.min(now.c0, columnCount + 1 - width(size));
    const result = place(current(), key, { r0: now.r0, r1: now.r0 + height(size), c0, c1: c0 + width(size) });
    if (result) moveTo(result);
  }, true);

  // ---------- Moving ----------
  // Only the title starts a drag, so that links, lists and text keep working inside the tiles
  let dragged = null;
  let dropAreas = null;
  main.addEventListener('pointerdown', (e) => {
    const card = e.target.closest('.card');
    if (!card || !cards.includes(card)) return;
    card.draggable = !!e.target.closest('.card-title') && !e.target.closest('a, button, input');
  });
  main.addEventListener('dragstart', (e) => {
    const card = e.target.closest?.('.card');
    if (!card || e.target !== card || !card.draggable) return;
    dragged = card;
    setHover(null);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', keyOf(card));
    // Next frame, so that the drag image is taken from the tile before it fades
    requestAnimationFrame(() => { if (dragged === card) card.classList.add('dragging'); });
  });
  main.addEventListener('dragover', (e) => {
    if (!dragged) return;
    const card = e.target.closest?.('.card');
    const target = card && card !== dragged && cards.includes(card) ? card : null;
    // On a tile it can swap with: highlight that tile
    dropAreas = target && plan(dragged, target);
    if (dropAreas) {
      ghost.hidden = true;
    } else {
      // Anywhere else: the dragged tile goes to the cell under the pointer, the tiles there move aside
      const size = parse(current()[keyOf(dragged)]);
      const cell = cellAt(e.clientX, e.clientY);
      const c0 = Math.max(1, Math.min(cell.c, columnCount + 1 - width(size)));
      const area = { r0: cell.r, r1: cell.r + height(size), c0, c1: c0 + width(size) };
      dropAreas = format(area) === format(size) ? null : place(current(), keyOf(dragged), area);
      showGhost(area, !!dropAreas);
    }
    cards.forEach((c) => c.classList.toggle('drop-target', !!dropAreas && c === target));
    if (!dropAreas) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  });
  main.addEventListener('dragleave', (e) => {
    if (!main.contains(e.relatedTarget)) {
      ghost.hidden = true;
      cards.forEach((c) => c.classList.remove('drop-target'));
    }
  });
  main.addEventListener('drop', (e) => {
    if (!dragged || !dropAreas) return;
    e.preventDefault();
    moveTo(dropAreas);
  });
  main.addEventListener('dragend', () => {
    cards.forEach((c) => c.classList.remove('dragging', 'drop-target'));
    ghost.hidden = true;
    if (dragged) dragged.draggable = false;
    dragged = null;
    dropAreas = null;
  });
})();

// Reload the whole page a few minutes after each time the server refreshes the tiles' data (8:00, 10:30, 14:00,
// 16:00, see src/cache.js), to show the new values. Checked every 30 s against the latest time slot passed since the
// page loaded, so a slot missed while the PC slept triggers on wake-up.
const RELOAD_TIMES = [[8, 3], [10, 33], [14, 3], [16, 3]];
const loadedAt = Date.now();
setInterval(() => {
  const now = new Date();
  const passed = RELOAD_TIMES.flatMap(([h, m]) => [0, 1].map((daysAgo) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, h, m).getTime()))
    .filter((t) => t <= now.getTime());
  if (Math.max(...passed) > loadedAt) location.reload();
}, 30 * 1000);
