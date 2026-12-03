// Local estimate of Claude Code plan usage, read from the session logs Claude Code writes
// under ~/.claude/projects (one JSON line per message, assistant lines carry token usage).
// Plan limits are not published: the percentages rely on limits calibrated against
// the real figures shown in the Claude app (see CLAUDE_LIMIT_* in .env).
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
const HOUR_MS = 60 * 60 * 1000;
const FIVE_HOURS_MS = 5 * HOUR_MS;
const WEEK_MS = 7 * 24 * HOUR_MS;

// Relative cost of each token kind (input = 1), close to API pricing ratios
const WEIGHTS = { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 };

function weightedTokens(usage) {
  return (usage.input_tokens || 0) * WEIGHTS.input
    + (usage.cache_creation_input_tokens || 0) * WEIGHTS.cacheWrite
    + (usage.cache_read_input_tokens || 0) * WEIGHTS.cacheRead
    + (usage.output_tokens || 0) * WEIGHTS.output;
}

// API list prices in $ per million tokens (input, output, cache read). Cache writes cost 1.25x input for the
// 5-minute cache and 2x for the 1-hour cache. Used only for an API-equivalent estimate: the plan is not billed this way.
const PRICES = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
};

function costOf(model, usage) {
  const price = PRICES[model] || PRICES['claude-opus-5-5'];
  const write = usage.cache_creation || {};
  const write1h = write.ephemeral_1h_input_tokens || 0;
  const write5m = write.ephemeral_5m_input_tokens ?? Math.max(0, (usage.cache_creation_input_tokens || 0) - write1h);
  return ((usage.input_tokens || 0) * price.input
    + write5m * price.input * 1.25
    + write1h * price.input * 2
    + (usage.cache_read_input_tokens || 0) * price.cacheRead
    + (usage.output_tokens || 0) * price.output) / 1e6;
}

function listLogFiles(dir, since) {
  const files = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listLogFiles(full, since));
    else if (entry.name.endsWith('.jsonl') && fs.statSync(full).mtimeMs >= since) files.push(full);
  }
  return files;
}

// Assistant messages since `since`, deduplicated (a streamed message is logged once per content block)
async function readMessages(since) {
  const messages = new Map();
  for (const file of listLogFiles(PROJECTS_DIR, since)) {
    const lines = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.includes('"usage"')) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      const usage = entry.message && entry.message.usage;
      const time = Date.parse(entry.timestamp);
      if (entry.type !== 'assistant' || !usage || !(time >= since)) continue;
      // Synthetic messages (local errors, interruptions) cost nothing
      if (entry.message.model === '<synthetic>') continue;
      const id = entry.message.id || entry.requestId || entry.uuid;
      messages.set(id, {
        time,
        weight: weightedTokens(usage),
        cost: costOf(entry.message.model, usage),
        input: (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0),
        cacheRead: usage.cache_read_input_tokens || 0,
      });
    }
  }
  return [...messages.values()].sort((a, b) => a.time - b.time);
}

// 5-hour windows start with the first message sent after the previous window has ended
function currentFiveHourWindow(messages, now) {
  let start = null;
  for (const { time } of messages) {
    if (start === null || time >= start + FIVE_HOURS_MS) start = time;
  }
  return start !== null && now < start + FIVE_HOURS_MS ? start : null;
}

async function getClaudeUsage({ weeklyResetAnchor, limit5h, limitWeek, now = Date.now() }) {
  const anchor = Date.parse(weeklyResetAnchor);
  if (Number.isNaN(anchor)) throw new Error('CLAUDE_WEEKLY_RESET doit être une date ISO valide dans le fichier .env');
  // Weekly windows repeat every 7 days from the known reset date
  const weekEnd = anchor + Math.ceil((now - anchor) / WEEK_MS) * WEEK_MS;
  const weekStart = weekEnd - WEEK_MS;

  // The last 7 calendar days (local time), today included
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - 6 + i);
    return d.getTime();
  });

  const messages = await readMessages(Math.min(weekStart, now - FIVE_HOURS_MS, days[0]));
  const fiveHourStart = currentFiveHourWindow(messages, now);
  const between = (from, to = now) => messages.filter((m) => m.time >= from && m.time <= to);
  const total = (list, key) => list.reduce((t, m) => t + m[key], 0);
  const sum = (from) => total(between(from), 'weight');

  const used5h = fiveHourStart === null ? 0 : sum(fiveHourStart);
  const usedWeek = sum(weekStart);
  const percent = (used, limit) => (limit > 0 ? Math.round((used / limit) * 100) : null);
  const week = between(weekStart);
  const prompt = total(week, 'input') + total(week, 'cacheRead');
  return {
    // Weighted tokens per day, oldest first
    daily: days.map((start, i) => ({
      date: new Date(start),
      used: Math.round(total(between(start, (days[i + 1] || now + 1) - 1), 'weight')),
    })),
    // Share of prompt tokens read from the cache this week
    cacheRate: prompt ? Math.round((total(week, 'cacheRead') / prompt) * 100) : null,
    // API-equivalent cost, in dollars
    cost: { today: total(between(today.getTime()), 'cost'), week: total(week, 'cost') },
    fiveHour: {
      used: Math.round(used5h),
      percent: percent(used5h, limit5h),
      resetsAt: fiveHourStart === null ? null : new Date(fiveHourStart + FIVE_HOURS_MS),
    },
    week: { used: Math.round(usedWeek), percent: percent(usedWeek, limitWeek), resetsAt: new Date(weekEnd) },
  };
}

module.exports = { getClaudeUsage };
