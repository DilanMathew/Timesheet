// View helpers exposed to every EJS template through app.locals.
const U = require('./util');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Small stroke icons (24x24 viewBox).
const ICONS = {
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  kanban: '<rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="5" height="10" rx="1"/><rect x="17" y="4" width="4" height="13" rx="1"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  timeline: '<path d="M3 6h10M7 12h12M5 18h8"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  dots: '<circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/>',
  flag: '<path d="M4 22V4M4 4h13l-2 4 2 4H4"/>',
  subtask: '<path d="M6 3v12a3 3 0 0 0 3 3h9M14 14l4 4-4 4"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  repeat: '<path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  todo: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 12l3 3 5-6"/>',
  call: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>',
  email: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M22 6l-10 7L2 6"/>',
  meeting: '<circle cx="9" cy="7" r="4"/><path d="M2 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2M16 3.1a4 4 0 0 1 0 7.8M22 21v-2a4 4 0 0 0-3-3.9"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
  note: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  back: '<path d="M19 12H5M11 18l-6-6 6-6"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  archive: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  update: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"/>',
};

function icon(name, cls = '') {
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

function avatar(u, size = '') {
  if (!u) return '';
  return `<span class="avatar ${size}" style="background:${U.color(u.color ?? u.id)}" title="${esc(u.name)}">${esc(U.initials(u.name))}</span>`;
}

function avatars(list, max = 3) {
  const shown = (list || []).slice(0, max).map((u) => avatar(u, 'sm')).join('');
  const more = (list || []).length - max;
  return `<span class="avatars">${shown}${more > 0 ? `<span class="avatar sm more">+${more}</span>` : ''}</span>`;
}

function tagChip(t) {
  return `<span class="tag" style="--tag:${U.color(t.color)}">${esc(t.name)}</span>`;
}

// Inline formatting after escaping: **bold**, *italic*, `code`, links.
function inline(s) {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*?)\*/g, '$1<em>$2</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\bhttps?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
}

// Light markup for descriptions and messages: headings, bullet lists and
// "- [ ]" checklists. Checklist boxes carry their line number so a click can
// toggle that exact line (data-line), when `interactive` is true.
function rich(text, interactive = false) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  lines.forEach((line, i) => {
    let m;
    if ((m = /^\s*[-*] \[( |x|X)\] (.*)$/.exec(line))) {
      if (list !== 'ul class="checklist"') { close(); out.push('<ul class="checklist">'); list = 'ul class="checklist"'; }
      const done = m[1] !== ' ';
      out.push(`<li class="${done ? 'done' : ''}"><input type="checkbox" ${done ? 'checked' : ''} ${interactive ? `data-line="${i}"` : 'disabled'}> <span>${inline(m[2])}</span></li>`);
    } else if ((m = /^\s*[-*] (.*)$/.exec(line))) {
      if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = /^\s*\d+[.)] (.*)$/.exec(line))) {
      if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = /^(#{1,3}) (.*)$/.exec(line))) {
      close();
      out.push(`<h${m[1].length + 2}>${inline(m[2])}</h${m[1].length + 2}>`);
    } else if (line.trim() === '') {
      close();
    } else {
      close();
      out.push(`<p>${inline(line)}</p>`);
    }
  });
  close();
  return out.join('\n').replace(/^<ul class="checklist">/gm, '<ul class="checklist">');
}

function checklistProgress(text) {
  const all = String(text || '').match(/^\s*[-*] \[( |x|X)\] /gm) || [];
  const done = all.filter((x) => /\[(x|X)\]/.test(x)).length;
  return { done, total: all.length };
}

// Build a URL from the current query with some keys changed (null removes).
function url(base, current, changes = {}) {
  const p = new URLSearchParams();
  const merged = { ...current, ...changes };
  for (const [k, v] of Object.entries(merged)) {
    if (v === null || v === undefined || v === '') continue;
    for (const item of [].concat(v)) p.append(k, item);
  }
  const s = p.toString();
  return s ? `${base}?${s}` : base;
}

const STATE_COLORS = {
  in_progress: '#94a3b8', changes_requested: '#f97316', approved: '#16a34a', waiting: '#64748b', done: '#0d9488', cancelled: '#ef4444',
};
const STATUS_COLORS = { on_track: '#16a34a', at_risk: '#f59e0b', off_track: '#ef4444', on_hold: '#3b82f6', done: '#64748b' };

function stateIcon(state) {
  const glyph = {
    in_progress: '<circle cx="12" cy="12" r="8"/>',
    changes_requested: '<circle cx="12" cy="12" r="8"/><path d="M12 8v5M12 16h.01"/>',
    approved: '<circle cx="12" cy="12" r="8"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
    waiting: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 1.5"/>',
    done: '<circle cx="12" cy="12" r="8" fill="currentColor"/><path d="M8.5 12l2.5 2.5 4.5-5" stroke="#fff"/>',
    cancelled: '<circle cx="12" cy="12" r="8" fill="currentColor"/><path d="M9 9l6 6M15 9l-6 6" stroke="#fff"/>',
  }[state] || '';
  return `<svg class="ic state-ic" style="color:${STATE_COLORS[state]}" viewBox="0 0 24 24" aria-hidden="true">${glyph}</svg>`;
}

function timeAgo(ts) {
  const d = new Date(ts);
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function activityStatus(due) {
  if (!due) return '';
  const t = U.today();
  return due < t ? 'overdue' : due === t ? 'today' : 'planned';
}

module.exports = {
  ...U, esc, icon, avatar, avatars, tagChip, rich, inline, checklistProgress, url, stateIcon, activityStatus, timeAgo,
  STATE_COLORS, STATUS_COLORS,
};
