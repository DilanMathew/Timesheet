// All dates are handled as 'YYYY-MM-DD' strings; arithmetic is done in UTC
// so it never shifts across a time zone boundary. Weeks start on Monday.

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function toISO(d) {
  return d.toISOString().slice(0, 10);
}

function parseISO(s) {
  if (typeof s !== 'string' || !ISO.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || toISO(d) !== s) return null;
  return d;
}

function isValid(s) {
  return parseISO(s) !== null;
}

// Today in the server's local time zone (set TZ to your company's zone).
function today() {
  const n = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`;
}

function addDays(s, n) {
  const d = parseISO(s);
  d.setUTCDate(d.getUTCDate() + n);
  return toISO(d);
}

function weekStart(s) {
  const d = parseISO(s);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  return addDays(s, -dow);
}

function weekDays(start) {
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

function monthStart(s) {
  return `${s.slice(0, 7)}-01`;
}

function monthEnd(s) {
  const d = parseISO(monthStart(s));
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return toISO(d);
}

function format(s, opts = { weekday: 'short', day: 'numeric', month: 'short' }) {
  const d = parseISO(s);
  if (!d) return s;
  return d.toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' });
}

function formatLong(s) {
  return format(s, { day: 'numeric', month: 'long', year: 'numeric' });
}

function formatRange(a, b) {
  return `${format(a, { day: 'numeric', month: 'short' })} – ${format(b, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

module.exports = {
  toISO, parseISO, isValid, today, addDays, weekStart, weekDays,
  monthStart, monthEnd, format, formatLong, formatRange,
};
