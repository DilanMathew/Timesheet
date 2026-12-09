// Small shared helpers: dates as 'YYYY-MM-DD' strings, parsing and display.

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function parseISO(s) {
  if (typeof s !== 'string' || !ISO.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : d;
}
const isDate = (s) => parseISO(s) !== null;
const toISO = (d) => d.toISOString().slice(0, 10);

function today() {
  const n = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
}

function addDays(s, n) {
  const d = parseISO(s);
  d.setUTCDate(d.getUTCDate() + n);
  return toISO(d);
}

function addPeriod(s, every, unit) {
  if (unit === 'day') return addDays(s, every);
  if (unit === 'week') return addDays(s, every * 7);
  const d = parseISO(s);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + (unit === 'year' ? 12 * every : every));
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return toISO(d);
}

const daysBetween = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 86400000);
const weekStart = (s) => addDays(s, -((parseISO(s).getUTCDay() + 6) % 7));
const monthStart = (s) => `${s.slice(0, 7)}-01`;

function fmtDate(s, opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
  const d = parseISO(s);
  return d ? d.toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' }) : '';
}

// "Today", "Tomorrow", "In 3 days", "Yesterday", "5 days ago".
function relDay(s) {
  if (!s) return '';
  const n = daysBetween(today(), s);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  return n > 0 ? `In ${n} days` : `${-n} days ago`;
}

function fmtHours(h) {
  const n = Number(h) || 0;
  const sign = n < 0 ? '-' : '';
  const m = Math.round(Math.abs(n) * 60);
  return `${sign}${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// "7.5", "7,5", "7:30" -> 7.5; '' -> 0; invalid -> null.
function parseHours(v) {
  const s = String(v ?? '').trim().replace(',', '.');
  if (s === '') return 0;
  const m = /^(\d{1,4}):([0-5]\d)$/.exec(s);
  const h = m ? Number(m[1]) + Number(m[2]) / 60 : (/^\d{0,4}(\.\d+)?$/.test(s) ? Number(s) : NaN);
  return Number.isFinite(h) && h >= 0 && h <= 100000 ? Math.round(h * 100) / 100 : null;
}

function toInt(v) {
  const n = Number.parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const toIds = (v) => [...new Set([].concat(v ?? []).flatMap((x) => String(x).split(',')).map(toInt).filter(Boolean))];

function str(v, max = 5000) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

const PALETTE = ['#64748b', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0d9488', '#0284c7', '#4f46e5', '#9333ea', '#db2777', '#57534e', '#0891b2'];
const color = (i) => PALETTE[Math.abs(Number(i) || 0) % PALETTE.length];

const STATES = {
  in_progress: { label: 'In Progress', closed: false },
  changes_requested: { label: 'Changes Requested', closed: false },
  approved: { label: 'Approved', closed: false },
  waiting: { label: 'Waiting', closed: false },
  done: { label: 'Done', closed: true },
  cancelled: { label: 'Cancelled', closed: true },
};

const PROJECT_STATUS = {
  on_track: 'On Track', at_risk: 'At Risk', off_track: 'Off Track', on_hold: 'On Hold', done: 'Done',
};

module.exports = {
  parseISO, isDate, today, addDays, addPeriod, daysBetween, weekStart, monthStart, fmtDate, relDay,
  fmtHours, parseHours, toInt, toIds, str, initials, color, PALETTE, STATES, PROJECT_STATUS,
};
