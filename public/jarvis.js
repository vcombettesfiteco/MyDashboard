// JARVIS mode (jarvis.css): a cyan HUD theme with the tiles laid around the core of JARVIS.
// Toggled by Ctrl+Shift+Space or by typing ":jarvis:" in the search field (window.toggleJarvis), and remembered in this
// browser. html.jarvis (the theme) is set before the page renders (src/page.js); html.jarvis-layout (the tiles around
// the core) is set here, after layout.js has read the normal grid. Also: the days of the month along the top edge, and
// a play button in the left panel restarting JARVIS on the taskbar (POST /api/jarvis-restart).
(function setupJarvis() {
  const KEY = 'mydashboard-jarvis';
  const root = document.documentElement;
  const main = document.querySelector('main');
  const tiles = main.querySelector('.tiles') || main;
  const aside = document.querySelector('aside');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  // ---------- The core ----------

  const SECONDS_R = 150;
  const SECONDS_LENGTH = 2 * Math.PI * SECONDS_R;
  const IRIS_R = 58;

  // Rings from the outside in: radius, width, dash pattern, turn time (s), reverse, opacity
  const RINGS = [
    [196, 1, '2 6', 90, false, 0.45],
    [184, 3, '60 14 8 14', 55, true, 0.7],
    [170, 1, '', 0, false, 0.35],
    [162, 6, '1 7', 70, false, 0.5],
    [136, 2, '180 40 30 40', 26, true, 0.8],
    [124, 1, '4 4', 120, false, 0.4],
  ];

  function fibres() {
    let d = '';
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      const inner = 20 + (i % 3) * 3;
      const outer = IRIS_R - 4 - (i % 4) * 4;
      d += `M${(Math.cos(a) * inner).toFixed(1)} ${(Math.sin(a) * inner).toFixed(1)}L${(Math.cos(a) * outer).toFixed(1)} ${(Math.sin(a) * outer).toFixed(1)}`;
    }
    return d;
  }

  function buildCore() {
    const core = document.createElement('div');
    core.className = 'jarvis-core';
    core.setAttribute('aria-hidden', 'true');
    const rings = RINGS.map(([r, w, dash, t, rev, op]) =>
      `<circle class="${t ? 'spin' + (rev ? ' rev' : '') : ''}" style="--t:${t}s" r="${r}" stroke-width="${w}"${dash ? ` stroke-dasharray="${dash}"` : ''} opacity="${op}"/>`).join('');
    core.innerHTML = `<svg viewBox="-200 -200 400 400" preserveAspectRatio="xMidYMid meet">
      <defs>
        <radialGradient id="jarvis-iris-fill">
          <stop offset="0" stop-color="#00131c"/><stop offset="0.45" stop-color="#00a6c2"/><stop offset="0.8" stop-color="#00e5ff"/><stop offset="1" stop-color="#004a5c"/>
        </radialGradient>
        <clipPath id="jarvis-iris-clip"><circle r="${IRIS_R}"/></clipPath>
      </defs>
      ${rings}
      <circle class="seconds" r="${SECONDS_R}" transform="rotate(-90)" stroke-dasharray="0 ${SECONDS_LENGTH.toFixed(1)}"/>
      <g class="spin" style="--t:3.2s"><path class="arc" stroke-width="3" d="M0 -112A112 112 0 0 1 97 -56"/></g>
      <g class="spin rev" style="--t:5s"><path class="arc" stroke-width="2" d="M0 112A112 112 0 0 1 -97 56"/></g>
      <circle class="disc" r="100"/>
      <g class="iris">
        <circle class="iris-fill" r="${IRIS_R}"/>
        <path class="fibres" d="${fibres()}"/>
        <circle class="iris-edge" r="${IRIS_R}"/>
        <circle class="pupil" r="17"/>
        <circle class="glint" cx="-16" cy="-18" r="5"/>
        <g clip-path="url(#jarvis-iris-clip)"><g class="lid">
          <rect class="lid-skin" x="-70" y="-200" width="140" height="140"/>
          <path class="lid-edge" d="M-70 -60Q0 -50 70 -60"/>
        </g></g>
      </g>
    </svg>`;
    return core;
  }

  let core = null;
  let timer = null;

  // The ring around the disc fills with the seconds of the current minute
  function updateSeconds() {
    const ring = core?.querySelector('.seconds');
    if (!ring) return;
    const filled = (new Date().getSeconds() / 60) * SECONDS_LENGTH;
    ring.setAttribute('stroke-dasharray', `${filled.toFixed(1)} ${SECONDS_LENGTH.toFixed(1)}`);
  }

  // The eyelid closes over the whole iris and opens again (open/closed positions: see .lid in jarvis.css)
  const LID_OPEN = 'translateY(-10px)';
  const LID_CLOSED = 'translateY(122px)';
  function blink() {
    const lid = core?.querySelector('.lid');
    if (!lid || reduceMotion) return;
    lid.animate([{ transform: LID_OPEN }, { transform: LID_CLOSED, offset: 0.45 }, { transform: LID_CLOSED, offset: 0.55 },
      { transform: LID_OPEN }], { duration: 260, easing: 'ease-in-out' });
  }

  // The iris slides a little towards the pointer
  function followPointer(e) {
    const iris = core?.querySelector('.iris');
    if (!iris) return;
    const box = core.getBoundingClientRect();
    const dx = e.clientX - (box.left + box.width / 2);
    const dy = e.clientY - (box.top + box.height / 2);
    const dist = Math.hypot(dx, dy) || 1;
    const reach = Math.min(18, dist / 25);
    iris.style.transform = `translate(${((dx / dist) * reach).toFixed(1)}px, ${((dy / dist) * reach).toFixed(1)}px)`;
  }

  function startCore() {
    if (!core) core = buildCore();
    if (!core.isConnected) tiles.append(core);
    updateSeconds();
    clearInterval(timer);
    timer = setInterval(() => {
      updateSeconds();
      if (Math.random() < 0.02) blink(); // now and then
    }, 1000);
  }

  function stopCore() {
    clearInterval(timer);
    timer = null;
    core?.remove();
  }

  document.addEventListener('pointermove', (e) => { if (root.classList.contains('jarvis-layout')) followPointer(e); }, { passive: true });
  document.addEventListener('click', () => { if (root.classList.contains('jarvis-layout')) blink(); });

  // ---------- Days of the month along the top edge ----------

  let days = null;
  function buildDays() {
    days?.remove();
    days = document.createElement('div');
    days.className = 'jarvis-days';
    days.setAttribute('aria-hidden', 'true');
    const now = new Date();
    const count = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    for (let d = 1; d <= count; d++) {
      const span = document.createElement('span');
      span.textContent = String(d).padStart(2, '0');
      if (d < now.getDate()) span.className = 'past';
      else if (d === now.getDate()) span.className = 'today';
      days.append(span);
    }
    document.body.append(days);
  }
  // A new day lights the next one
  let shownDay = new Date().getDate();
  setInterval(() => {
    if (new Date().getDate() === shownDay) return;
    shownDay = new Date().getDate();
    if (days) buildDays();
  }, 60 * 1000);

  // ---------- Play button: restarts JARVIS on the taskbar ----------

  function buildRestartButton() {
    if (!aside || aside.querySelector('.jarvis-restart')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'jarvis-restart';
    button.title = 'Relancer JARVIS (icône de la barre des tâches)';
    button.setAttribute('aria-label', 'Relancer JARVIS');
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"/></svg>';
    button.addEventListener('click', async () => {
      if (button.classList.contains('busy')) return;
      button.classList.remove('done', 'failed');
      button.classList.add('busy');
      try {
        const res = await fetch('/api/jarvis-restart', { method: 'POST', headers: { 'X-MyDashboard': '1' } });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Relance impossible');
        button.classList.add('done');
        button.title = 'JARVIS relancé';
      } catch (err) {
        button.classList.add('failed');
        button.title = err.message;
      } finally {
        button.classList.remove('busy');
        setTimeout(() => {
          button.classList.remove('done', 'failed');
          button.title = 'Relancer JARVIS (icône de la barre des tâches)';
        }, 4000);
      }
    });
    aside.prepend(button);
  }

  // ---------- Switching ----------

  function applyLayout(on) {
    root.classList.toggle('jarvis-layout', on);
    if (on) {
      startCore();
      buildDays();
    } else {
      stopCore();
      days?.remove();
      days = null;
    }
  }

  // Centre of the core's area (rows 3-4, columns 2-4 of main), where the reveal circle starts
  function coreCentre() {
    if (core?.isConnected && root.classList.contains('jarvis-layout')) {
      const box = core.getBoundingClientRect();
      return [box.left + box.width / 2, box.top + box.height / 2];
    }
    const box = main.getBoundingClientRect();
    return [box.left + box.width / 2, box.top + box.height * 0.62];
  }

  // Each tile gets its own transition name (and a small delay, in grid order), so that it glides to its new place
  function nameTiles(on) {
    const cards = [...main.querySelectorAll('.card')];
    cards.forEach((card, i) => {
      card.style.viewTransitionName = on ? `jarvis-tile-${i}` : '';
    });
    if (core) core.style.viewTransitionName = on ? 'jarvis-core' : '';
    let style = document.getElementById('jarvis-vt-delays');
    if (!on) { style?.remove(); return; }
    if (!style) {
      style = document.createElement('style');
      style.id = 'jarvis-vt-delays';
      document.head.append(style);
    }
    style.textContent = cards.map((_, i) => `::view-transition-group(jarvis-tile-${i}) { animation-delay: ${i * 25}ms; }`).join('\n');
  }

  function toggle() {
    const on = !root.classList.contains('jarvis');
    try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* not kept */ }
    const apply = () => {
      root.classList.toggle('jarvis', on);
      applyLayout(on);
    };
    if (!document.startViewTransition || reduceMotion) {
      apply();
      return;
    }
    const [x, y] = coreCentre();
    root.style.setProperty('--jarvis-x', `${x}px`);
    root.style.setProperty('--jarvis-y', `${y}px`);
    root.classList.add(on ? 'jarvis-vt-on' : 'jarvis-vt-off');
    nameTiles(true);
    const vt = document.startViewTransition(() => {
      apply();
      if (on && core) core.style.viewTransitionName = 'jarvis-core';
    });
    vt.finished.finally(() => {
      root.classList.remove('jarvis-vt-on', 'jarvis-vt-off');
      nameTiles(false);
    });
  }

  window.toggleJarvis = toggle;
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === 'Space') {
      e.preventDefault();
      toggle();
    }
  });

  buildRestartButton();
  if (root.classList.contains('jarvis')) applyLayout(true);
})();
