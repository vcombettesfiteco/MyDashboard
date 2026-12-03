// Data sources cache, "stale-while-revalidate": a tile always gets the last known value right away; when it is stale,
// a refresh starts in the background (concurrent requests share it) and the next load shows it. Only the very first
// load of a source waits. A failed refresh keeps the last value (a source never seen fails as usual).
// A value is stale after its TTL, or for the tiles (SCHEDULED) once a refresh time of REFRESH_TIMES has passed since
// it was loaded: opening the page or pressing F5 never calls the sources again in between.
// The values are saved to a file outside the project, so that a restart shows the dashboard at once.
const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(require('os').tmpdir(), 'mydashboard-cache.json');
const cache = new Map(); // key -> { at, value, hasValue, loading, waitFresh }
for (const [key, saved] of Object.entries((() => {
  try {
    return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  } catch {
    return {};
  }
})())) cache.set(key, { at: saved.at, value: saved.value, hasValue: true });

let cacheSaveTimer;
function saveCacheSoon() {
  clearTimeout(cacheSaveTimer);
  cacheSaveTimer = setTimeout(() => {
    // Searches are not worth keeping
    const entries = [...cache].filter(([key, e]) => e.hasValue && !key.startsWith('docs:'));
    fs.promises.writeFile(CACHE_FILE, JSON.stringify(Object.fromEntries(entries.map(([key, e]) => [key, { at: e.at, value: e.value }]))))
      .catch((err) => console.error('Cache non enregistré :', err.message));
  }, 2000);
}

// Times of day (local) when the tiles' data is refreshed
const REFRESH_TIMES = [[8, 0], [10, 30], [14, 0], [16, 0]];
const SCHEDULED = 'scheduled';

// Latest refresh time passed (today or yesterday), and the next one to come, as timestamps
function refreshSlots(now = new Date()) {
  const slots = [-1, 0, 1].flatMap((day) => REFRESH_TIMES.map(([h, m]) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, h, m).getTime())).sort((a, b) => a - b);
  return { last: Math.max(...slots.filter((t) => t <= now.getTime())), next: Math.min(...slots.filter((t) => t > now.getTime())) };
}

const isStale = (entry, ttl) => !entry.at || (ttl === SCHEDULED ? entry.at < refreshSlots().last : Date.now() - entry.at >= ttl);

// ttl: a duration in ms, or SCHEDULED
function cached(key, ttl, load) {
  let entry = cache.get(key);
  if (!entry) cache.set(key, (entry = {}));
  if (isStale(entry, ttl) && !entry.loading) {
    entry.loading = Promise.resolve()
      .then(load)
      .then((value) => {
        Object.assign(entry, { value, hasValue: true, at: Date.now() });
        saveCacheSoon();
        return value;
      })
      .finally(() => { entry.loading = null; });
    entry.loading.catch((err) => { if (entry.hasValue) console.error(`Rafraîchissement de ${key} :`, err.message); });
  }
  if (entry.hasValue) return Promise.resolve(entry.value);
  return entry.loading || Promise.resolve(entry.value);
}

// Runs task at every refresh time (and again on wake-up when the PC slept through one)
function atRefreshTimes(task) {
  let next = refreshSlots().next;
  setInterval(() => {
    if (Date.now() < next) return;
    next = refreshSlots().next;
    task();
  }, 30 * 1000);
}

// A value computed elsewhere (e.g. the Supervision checks, which run in the background), kept with the others
function remember(key, value) {
  cache.set(key, { at: Date.now(), value, hasValue: true });
  saveCacheSoon();
}
const recall = (key) => cache.get(key)?.value;

module.exports = { cached, SCHEDULED, REFRESH_TIMES, refreshSlots, atRefreshTimes, remember, recall };
