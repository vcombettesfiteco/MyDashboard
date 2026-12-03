// White mode of the normal theme (light.css): toggled by Ctrl+Shift+L or by typing ":white:" in the search field
// (window.toggleLightTheme), and remembered in this browser. html.light is set before the page renders (see src/page.js).
// The switch cross-fades the page when the browser supports View Transitions.
(function setupLightTheme() {
  const KEY = 'mydashboard-light';
  const root = document.documentElement;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function toggle() {
    const on = !root.classList.contains('light');
    try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* not kept */ }
    const apply = () => root.classList.toggle('light', on);
    if (document.startViewTransition && !reduceMotion && !root.classList.contains('jarvis')) {
      root.classList.add('theme-vt');
      document.startViewTransition(apply).finished.finally(() => root.classList.remove('theme-vt'));
    } else {
      apply();
    }
  }

  window.toggleLightTheme = toggle;
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === 'KeyL') {
      e.preventDefault();
      toggle();
    }
  });
})();
