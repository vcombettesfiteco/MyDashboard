// Live reload: reload the page when the server restarts with a new boot id.
// Kept in its own script so an error in the page code can't break it.
// Only the visible tab stays connected: Chrome allows 6 connections per host, and every new
// tab shows the dashboard, so idle tabs would otherwise block the server for the next ones.
let bootId;
let events = null;
function connectLiveReload() {
  if (events || document.hidden) return;
  events = new EventSource('/events');
  events.addEventListener('boot', (e) => {
    if (bootId && bootId !== e.data) location.reload();
    bootId = e.data;
  });
}
// A tab left in the background for a while reloads when shown again, so its data is fresh
const STALE_AFTER_MS = 15 * 60 * 1000;
let hiddenSince = null;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenSince = Date.now();
    events?.close();
    events = null;
  } else if (hiddenSince && Date.now() - hiddenSince > STALE_AFTER_MS) {
    location.reload();
  } else {
    connectLiveReload();
  }
});
connectLiveReload();
