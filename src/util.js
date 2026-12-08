const { query } = require('./db');

// Accepts "7.5", "7,5", "7:30" or "" (zero). Returns hours rounded to 0.01, or null if invalid.
function parseHours(input) {
  const s = String(input ?? '').trim().replace(',', '.');
  if (s === '') return 0;
  let h;
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(s);
  if (m) h = Number(m[1]) + Number(m[2]) / 60;
  else if (/^\d{0,2}(\.\d+)?$/.test(s)) h = Number(s);
  else return null;
  if (!Number.isFinite(h) || h < 0 || h > 24) return null;
  return Math.round(h * 100) / 100;
}

function parseMoney(input) {
  const s = String(input ?? '').trim().replace(',', '.');
  if (s === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Number(s);
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function fmtHours(h) {
  const n = Number(h) || 0;
  return n.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
}

function fmtMoney(n, currency) {
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(n);
  } catch {
    return `${currency} ${Number(n).toFixed(2)}`;
  }
}

function toInt(v) {
  const n = Number.parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function str(v, max = 2000) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

// The week's approval status for one user ('draft' if never submitted).
async function getSheet(userId, weekStart, db = { query }) {
  const { rows } = await db.query(
    'SELECT * FROM timesheets WHERE user_id = $1 AND week_start = $2',
    [userId, weekStart],
  );
  return rows[0] || { status: 'draft', user_id: userId, week_start: weekStart };
}

function isLocked(sheet) {
  return sheet.status === 'submitted' || sheet.status === 'approved';
}

async function activeProjects() {
  const { rows } = await query(`
    SELECT p.id, p.name, p.code, c.name AS client_name
    FROM projects p LEFT JOIN clients c ON c.id = p.client_id
    WHERE p.active
    ORDER BY c.name NULLS FIRST, p.name`);
  return rows;
}

function projectLabel(p) {
  return [p.client_name, p.name || p.project_name].filter(Boolean).join(' · ') + (p.code ? ` (${p.code})` : '');
}

// Ids of the users whose hours this user may see in reports.
async function visibleUserIds(user) {
  if (user.role === 'admin') return null; // everyone
  if (user.role === 'manager') {
    const { rows } = await query('SELECT id FROM users WHERE manager_id = $1', [user.id]);
    return [user.id, ...rows.map((r) => r.id)];
  }
  return [user.id];
}

function canReview(reviewer, sheetUser) {
  if (reviewer.id === sheetUser.id) return false;
  if (reviewer.role === 'admin') return true;
  return reviewer.role === 'manager' && sheetUser.manager_id === reviewer.id;
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCSV(header, rows) {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

module.exports = {
  parseHours, parseMoney, round2, fmtHours, fmtMoney, toInt, str, getSheet, isLocked,
  activeProjects, projectLabel, visibleUserIds, canReview, toCSV,
};
