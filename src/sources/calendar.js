// Agenda: next meetings of the week, from the published Outlook calendar (ICS)
const { OUTLOOK_ICS_URL } = require('../config');

// node-ical is loaded on first use, to keep the server start fast
const ical = () => require('node-ical');

// ICS property values may come as { val, params } when they carry parameters
const icsText = (value) => (value && typeof value === 'object' ? value.val : value) || '';

// Outlook puts the Teams join link in the invitation body
const TEAMS_LINK = /https:\/\/teams\.microsoft\.com\/(?:l\/meetup-join|meet)\/[^\s<>"]+/;

// The agenda always shows at least this many meetings when the calendar has them
const MIN_MEETINGS = 3;

// Floor of each meeting room, keyed by the room name in lower case without accents
const ROOM_FLOORS = {
  figuier: '2ème', mimosa: '2ème', cerisier: '2ème',
  erable: '1er', tilleul: '1er',
  acacia: 'RDC', ficus: 'RDC',
};
const roomKey = (name) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Drops the town in brackets and adds the floor after each known room of a location,
// e.g. "Salle Ficus 1 (CHANGE, FR)" -> "Salle Ficus 1 · RDC"
function withFloors(location) {
  return location.replace(/\s*\([^)]*\)/g, '').replace(/\bSalles?\s+([\p{L}]+)(\s+\d+)?/giu, (room, name) => {
    const floor = ROOM_FLOORS[roomKey(name)];
    return floor ? `${room} · ${floor}` : room;
  });
}

// Remaining timed meetings of the current week (until Sunday night) from the published Outlook
// calendar, ongoing ones included. When the week has fewer than MIN_MEETINGS left, the first meetings
// of the next week fill up the list.
async function getNextMeetings() {
  if (!OUTLOOK_ICS_URL) throw new Error('OUTLOOK_ICS_URL doit être défini dans le fichier .env');
  const calendar = await ical().async.fromURL(OUTLOOK_ICS_URL);
  const now = new Date();
  const daysUntilNextMonday = ((8 - now.getDay()) % 7) || 7;
  const weekEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysUntilNextMonday);
  const to = new Date(weekEnd.getFullYear(), weekEnd.getMonth(), weekEnd.getDate() + 7);

  const meetings = [];
  for (const event of Object.values(calendar)) {
    if (event.type !== 'VEVENT' || event.status === 'CANCELLED') continue;
    for (const instance of ical().expandRecurringEvent(event, { from: now, to, expandOngoing: true })) {
      if (instance.isFullDay || instance.end <= now) continue;
      meetings.push({
        title: icsText(instance.summary),
        location: withFloors(icsText(instance.event.location)),
        teamsUrl: (icsText(instance.event.description).match(TEAMS_LINK) || [])[0] || null,
        start: instance.start,
        end: instance.end,
      });
    }
  }
  const sorted = meetings.filter((m) => m.start < to).sort((a, b) => a.start - b.start);
  const thisWeek = sorted.filter((m) => m.start < weekEnd);
  return thisWeek.length >= MIN_MEETINGS ? thisWeek : sorted.slice(0, MIN_MEETINGS);
}

module.exports = { getNextMeetings };
