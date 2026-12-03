// "Mes congés" tile: leave planning (Excel file) and projected balances
const { DAY_MS } = require('../lib/util');
const { CONGES_XLSX_PATH, CONGES_SHEET, CONGES_ROW, CONGES_SOLDE_DATE, CONGES_SOLDE_N1, CONGES_SOLDE_N, CONGES_SOLDE_RTT, CONGES_ACQUIS_N, CONGES_ACQUIS_RTT } = require('../config');

// Layout of the leave planning sheet: one column per day, dates on row 3 starting at column C
const CONGES_DATE_ROW = 3;
const CONGES_FIRST_COL = 3;

const cellValue = (cell) => (cell.value && typeof cell.value === 'object' && 'result' in cell.value ? cell.value.result : cell.value);

// Weekends and public holidays are filled in a darkened theme-0 grey across every row
function isOffDayFill(fill) {
  const color = fill && fill.type === 'pattern' && fill.fgColor;
  return Boolean(color && color.theme === 0 && color.tint < 0);
}

// Taken leave is filled in brown: accent 2 (orange) darkened, or the equivalent explicit RGB C65911
function isLeaveFill(fill) {
  const color = fill && fill.type === 'pattern' && fill.fgColor;
  if (!color) return false;
  return (color.theme === 5 && color.tint < 0) || /C65911$/i.test(color.argb || '');
}

// A brown cell marked "R" is an RTT day, anything else counts as paid leave (CP);
// a number below 1 (e.g. 0.5) is a half day
function leaveOf(cell) {
  const value = cellValue(cell);
  const type = String(value ?? '').trim().toUpperCase() === 'R' ? 'rtt' : 'cp';
  const amount = typeof value === 'number' && value > 0 && value < 1 ? value : 1;
  return { type, amount };
}

// Every day of my row from `from` onwards, as 'off' (weekend/holiday), 'leave' (with type/amount) or 'work'
async function readMyLeaveCalendar(from) {
  if (!CONGES_XLSX_PATH) throw new Error('CONGES_XLSX_PATH doit être défini dans le fichier .env');
  const ExcelJS = require('exceljs'); // loaded on first use: it alone takes ~0.3 s, which would delay the server start
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(CONGES_XLSX_PATH);
  const sheet = workbook.getWorksheet(CONGES_SHEET);
  if (!sheet) throw new Error(`Feuille "${CONGES_SHEET}" introuvable dans ${CONGES_XLSX_PATH}`);

  const days = [];
  for (let col = CONGES_FIRST_COL; col <= sheet.columnCount; col++) {
    const date = cellValue(sheet.getCell(CONGES_DATE_ROW, col));
    if (!(date instanceof Date) || date < from) continue;
    const cell = sheet.getCell(Number(CONGES_ROW), col);
    if (isOffDayFill(cell.fill)) days.push({ date, kind: 'off' });
    else if (isLeaveFill(cell.fill)) days.push({ date, kind: 'leave', ...leaveOf(cell) });
    else days.push({ date, kind: 'work' });
  }
  return days;
}

// Upcoming leave periods: consecutive leave days, bridging weekends and holidays
function groupLeavePeriods(days, count = 3) {
  const periods = [];
  let current = null;
  for (const { date, kind, type, amount } of days) {
    if (kind === 'off') continue; // neither breaks nor extends a period
    if (kind === 'leave') {
      if (!current) current = { start: date, end: date, days: 0, cp: 0, rtt: 0 };
      current.end = date;
      current.days += amount;
      current[type] += amount;
    } else if (current) {
      periods.push(current);
      current = null;
      if (periods.length === count) break;
    }
  }
  if (current && periods.length < count) periods.push(current);
  return periods;
}

const utcDay = (date) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());

// Replays balances day by day from the known balance date up to `until` (exclusive):
// - RTT days are taken from RTT; CP days from N-1 first, then N
// - accruals are credited on the last day of each month
// - on June 1st, N becomes N-1 and any remaining N-1 is lost; on January 1st, RTT restart from 0
function projectBalance(leaveDays, until) {
  const balance = { n1: Number(CONGES_SOLDE_N1), n: Number(CONGES_SOLDE_N), rtt: Number(CONGES_SOLDE_RTT) };
  const lost = { n1: 0, rtt: 0 };
  const leaves = new Map(leaveDays.map((d) => [utcDay(d.date), d]));

  for (let t = Date.parse(CONGES_SOLDE_DATE); t < utcDay(until); t += DAY_MS) {
    const day = new Date(t);
    if (day.getUTCMonth() === 5 && day.getUTCDate() === 1) {
      lost.n1 += balance.n1;
      balance.n1 = balance.n;
      balance.n = 0;
    }
    if (day.getUTCMonth() === 0 && day.getUTCDate() === 1) {
      lost.rtt += balance.rtt;
      balance.rtt = 0;
    }
    const leave = leaves.get(t);
    if (leave && leave.type === 'rtt') {
      balance.rtt -= leave.amount;
    } else if (leave) {
      const fromN1 = Math.min(leave.amount, Math.max(balance.n1, 0));
      balance.n1 -= fromN1;
      balance.n -= leave.amount - fromN1;
    }
    if (new Date(t + DAY_MS).getUTCDate() === 1) {
      balance.n += Number(CONGES_ACQUIS_N);
      balance.rtt += Number(CONGES_ACQUIS_RTT);
    }
  }
  const round = (x) => Math.round(x * 100) / 100;
  return { n1: round(balance.n1), n: round(balance.n), rtt: round(balance.rtt), lostN1: round(lost.n1), lostRtt: round(lost.rtt) };
}

async function getMyLeaves() {
  if (!CONGES_SOLDE_DATE) throw new Error('CONGES_SOLDE_DATE doit être défini dans le fichier .env');
  const today = new Date(utcDay(new Date()));
  const days = await readMyLeaveCalendar(new Date(Date.parse(CONGES_SOLDE_DATE)));
  const leaveDays = days.filter((d) => d.kind === 'leave');

  // Projection once the last day of the current month is over (accrual included)
  const nextMonthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1));
  return {
    periods: groupLeavePeriods(days.filter((d) => d.date >= today)),
    now: projectBalance(leaveDays, today),
    endOfMonth: { date: new Date(nextMonthStart - DAY_MS), ...projectBalance(leaveDays, nextMonthStart) },
  };
}

module.exports = { getMyLeaves };
