// Task queries, change tracking, state changes and recurrence.
const { query } = require('../db');
const U = require('../util');

const CLOSED = ['done', 'cancelled'];

const SELECT = `
SELECT t.id, t.name, t.project_id, p.name AS project_name, t.stage_id, s.name AS stage_name,
  t.parent_id, pt.name AS parent_name, t.milestone_id, m.name AS milestone_name, m.reached AS milestone_reached,
  t.partner_id, pa.name AS partner_name, t.priority, t.state, t.sequence, t.deadline, t.date_start, t.date_end,
  t.allocated_hours, t.recurrence_id, t.description, t.created_at, t.updated_at, t.closed_at,
  COALESCE((SELECT json_agg(json_build_object('id', u.id, 'name', u.name, 'color', u.color) ORDER BY u.name)
     FROM task_assignees ta JOIN users u ON u.id = ta.user_id WHERE ta.task_id = t.id), '[]') AS assignees,
  COALESCE((SELECT json_agg(json_build_object('id', g.id, 'name', g.name, 'color', g.color) ORDER BY g.name)
     FROM task_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.task_id = t.id), '[]') AS tags,
  (SELECT count(*) FROM tasks c WHERE c.parent_id = t.id) AS sub_total,
  (SELECT count(*) FROM tasks c WHERE c.parent_id = t.id AND c.state IN ('done', 'cancelled')) AS sub_closed,
  EXISTS (SELECT 1 FROM task_dependencies d JOIN tasks b ON b.id = d.depends_on_id
     WHERE d.task_id = t.id AND b.state NOT IN ('done', 'cancelled')) AS blocked,
  (SELECT min(a.due_date) FROM activities a WHERE a.task_id = t.id AND a.done_at IS NULL) AS next_activity,
  (SELECT count(*) FROM activities a WHERE a.task_id = t.id AND a.done_at IS NULL) AS activity_count,
  (SELECT COALESCE(sum(ts.hours), 0) FROM timesheets ts WHERE ts.task_id = t.id) AS spent_hours,
  (SELECT r.rating FROM ratings r WHERE r.task_id = t.id AND r.rating IS NOT NULL ORDER BY r.rated_at DESC LIMIT 1) AS last_rating,
  p.allow_timesheets
FROM tasks t
JOIN projects p ON p.id = t.project_id
LEFT JOIN task_stages s ON s.id = t.stage_id
LEFT JOIN tasks pt ON pt.id = t.parent_id
LEFT JOIN milestones m ON m.id = t.milestone_id
LEFT JOIN partners pa ON pa.id = t.partner_id`;

const FILTERS = {
  my: { label: 'My Tasks', sql: (a) => `EXISTS (SELECT 1 FROM task_assignees x WHERE x.task_id = t.id AND x.user_id = ${a('user')})` },
  unassigned: { label: 'Unassigned', sql: () => 'NOT EXISTS (SELECT 1 FROM task_assignees x WHERE x.task_id = t.id)' },
  followed: { label: 'Followed', sql: (a) => `EXISTS (SELECT 1 FROM task_followers x WHERE x.task_id = t.id AND x.user_id = ${a('user')})` },
  starred: { label: 'Starred', sql: () => 't.priority' },
  open: { label: 'Open', sql: () => "t.state NOT IN ('done', 'cancelled')" },
  closed: { label: 'Closed', sql: () => "t.state IN ('done', 'cancelled')" },
  overdue: { label: 'Late', sql: (a) => `t.deadline < ${a('today')} AND t.state NOT IN ('done', 'cancelled')` },
  blocked: { label: 'Blocked', sql: () => `EXISTS (SELECT 1 FROM task_dependencies d JOIN tasks b ON b.id = d.depends_on_id
     WHERE d.task_id = t.id AND b.state NOT IN ('done', 'cancelled'))` },
  activities: { label: 'My Activities', sql: (a) => `EXISTS (SELECT 1 FROM activities x WHERE x.task_id = t.id AND x.done_at IS NULL AND x.user_id = ${a('user')})` },
  subtasks: { label: 'Show sub-tasks', sql: null },
};

const GROUPS = {
  stage: 'Stage', project: 'Project', assignee: 'Assignee', state: 'Status', milestone: 'Milestone',
  partner: 'Customer', tag: 'Tag', deadline: 'Deadline (month)', none: 'No grouping',
};

function decorate(row, settings) {
  row.closed = CLOSED.includes(row.state);
  row.display_state = !row.closed && row.blocked && (!settings || settings.feat_dependencies) ? 'waiting' : row.state;
  row.late = !row.closed && row.deadline && row.deadline < U.today();
  return row;
}

// Find tasks. opts: projectId, filters (array of FILTERS keys), q, userId,
// ids, parentId, settings, order.
async function findTasks(opts = {}) {
  const params = [];
  const named = {};
  const arg = (v) => { params.push(v); return `$${params.length}`; };
  const a = (name) => (named[name] ||= arg(name === 'user' ? opts.userId : U.today()));
  const where = ['p.active'];
  const filters = [].concat(opts.filters || []).filter((f) => FILTERS[f]);
  if (opts.projectId) where.push(`t.project_id = ${arg(opts.projectId)}`);
  if (opts.ids) where.push(`t.id = ANY(${arg(opts.ids)})`);
  if (opts.parentId) where.push(`t.parent_id = ${arg(opts.parentId)}`);
  else if (!opts.ids && !filters.includes('subtasks') && opts.topLevel !== false) where.push('t.parent_id IS NULL');
  for (const f of filters) if (FILTERS[f].sql) where.push(FILTERS[f].sql(a));
  if (opts.q) {
    const q = arg(`%${opts.q}%`);
    where.push(`(t.name ILIKE ${q} OR p.name ILIKE ${q}
      OR EXISTS (SELECT 1 FROM task_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.task_id = t.id AND g.name ILIKE ${q})
      OR EXISTS (SELECT 1 FROM task_assignees ta JOIN users u ON u.id = ta.user_id WHERE ta.task_id = t.id AND u.name ILIKE ${q}))`);
  }
  if (opts.range) {
    const [from, to] = [arg(opts.range[0]), arg(opts.range[1])];
    where.push(`(COALESCE(t.date_start, t.deadline) <= ${to} AND COALESCE(t.date_end, t.deadline, t.date_start) >= ${from})`);
  }
  const order = opts.order || 't.priority DESC, t.sequence, t.id';
  const { rows } = await query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY ${order}`, params);
  return rows.map((r) => decorate(r, opts.settings));
}

async function getTask(id, settings) {
  const rows = await findTasks({ ids: [id], settings });
  return rows[0] || null;
}

// Group rows for list, timeline and analysis views. Returns [{key, label, rows}].
function groupRows(rows, by) {
  if (!by || by === 'none') return [{ key: 'all', label: 'All', rows }];
  const map = new Map();
  const add = (key, label, row) => {
    if (!map.has(key)) map.set(key, { key, label, rows: [] });
    map.get(key).rows.push(row);
  };
  for (const r of rows) {
    if (by === 'stage') add(`s${r.stage_id}`, r.stage_name || 'No stage', r);
    else if (by === 'project') add(`p${r.project_id}`, r.project_name, r);
    else if (by === 'state') add(r.display_state, U.STATES[r.display_state].label, r);
    else if (by === 'milestone') add(`m${r.milestone_id}`, r.milestone_name || 'No milestone', r);
    else if (by === 'partner') add(`c${r.partner_id}`, r.partner_name || 'No customer', r);
    else if (by === 'deadline') add(r.deadline ? r.deadline.slice(0, 7) : 'none', r.deadline ? U.fmtDate(`${r.deadline.slice(0, 7)}-01`, { month: 'long', year: 'numeric' }) : 'No deadline', r);
    else if (by === 'assignee') {
      if (!r.assignees.length) add('u0', 'Unassigned', r);
      for (const u of r.assignees) add(`u${u.id}`, u.name, r);
    } else if (by === 'tag') {
      if (!r.tags.length) add('g0', 'No tag', r);
      for (const g of r.tags) add(`g${g.id}`, g.name, r);
    }
  }
  const groups = [...map.values()];
  if (by === 'deadline') groups.sort((x, y) => (x.key === 'none') - (y.key === 'none') || x.key.localeCompare(y.key));
  else if (by === 'state') groups.sort((x, y) => Object.keys(U.STATES).indexOf(x.key) - Object.keys(U.STATES).indexOf(y.key));
  else if (by !== 'stage') groups.sort((x, y) => x.label.localeCompare(y.label));
  return groups;
}

// Task events (created, stage, state, tag) for automation rules and ratings.
// A listener gets (db, taskId, event, ctx); ctx.depth stops rules triggering
// each other in a loop.
const listeners = [];
function on(fn) { listeners.push(fn); }
async function emit(db, taskId, event, ctx = {}) {
  const c = { depth: 0, ...ctx };
  if (c.depth > 3) return;
  for (const fn of listeners) await fn(db, taskId, event, c);
}

async function track(db, taskId, authorId, changes) {
  const list = changes.filter((c) => String(c.old ?? '') !== String(c.new ?? ''));
  if (!list.length) return;
  await db.query("INSERT INTO messages (task_id, author_id, kind, tracking) VALUES ($1, $2, 'tracking', $3)", [taskId, authorId, JSON.stringify(list)]);
}

async function note(db, taskId, authorId, body, kind = 'note') {
  await db.query('INSERT INTO messages (task_id, author_id, kind, body) VALUES ($1, $2, $3, $4)', [taskId, authorId, kind, body]);
}

async function follow(db, taskId, userIds) {
  for (const uid of userIds) {
    await db.query('INSERT INTO task_followers (task_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [taskId, uid]);
  }
}

// Change a task's state; keeps closed_at in step and spawns the next
// occurrence of a recurring task when it is marked done.
async function setState(db, taskId, state, userId, ctx = {}) {
  const { rows } = await db.query('SELECT * FROM tasks WHERE id = $1 FOR UPDATE', [taskId]);
  const t = rows[0];
  if (!t || t.state === state) return t;
  await db.query(`UPDATE tasks SET state = $2, updated_at = now(),
    closed_at = CASE WHEN $2 IN ('done', 'cancelled') THEN COALESCE(closed_at, now()) ELSE NULL END WHERE id = $1`, [taskId, state]);
  await track(db, taskId, userId, [{ field: 'Status', old: U.STATES[t.state].label, new: U.STATES[state].label }]);
  if (state === 'done') await spawnNext(db, { ...t, state }, userId);
  await emit(db, taskId, { type: 'state', value: state }, { userId, ...ctx });
  return { ...t, state };
}

async function spawnNext(db, t, userId) {
  if (!t.recurrence_id || t.next_spawned) return null;
  const { rows: [rec] } = await db.query('SELECT * FROM task_recurrences WHERE id = $1', [t.recurrence_id]);
  const { rows: [st] } = await db.query('SELECT feat_recurring FROM settings WHERE id = 1');
  if (!rec || !st.feat_recurring) return null;
  const shift = (d) => (d ? U.addPeriod(d, rec.every, rec.unit) : null);
  const base = t.deadline || t.date_start || U.today();
  const nextBase = shift(base);
  if (rec.until && nextBase > rec.until) return null;
  const { rows: [first] } = await db.query('SELECT id FROM task_stages WHERE project_id = $1 ORDER BY fold, sequence, id LIMIT 1', [t.project_id]);
  const { rows: [n] } = await db.query(`INSERT INTO tasks (project_id, stage_id, parent_id, milestone_id, partner_id, recurrence_id, name, description,
      priority, deadline, date_start, date_end, allocated_hours, created_by)
    VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, FALSE, $8, $9, $10, $11, $12) RETURNING id`,
  [t.project_id, first ? first.id : t.stage_id, t.parent_id, t.partner_id, t.recurrence_id, t.name,
    String(t.description || '').replace(/^(\s*[-*]) \[[xX]\]/gm, '$1 [ ]'),
    shift(t.deadline), shift(t.date_start), shift(t.date_end), t.allocated_hours, userId]);
  await db.query('INSERT INTO task_assignees (task_id, user_id) SELECT $1, user_id FROM task_assignees WHERE task_id = $2', [n.id, t.id]);
  await db.query('INSERT INTO task_tags (task_id, tag_id) SELECT $1, tag_id FROM task_tags WHERE task_id = $2', [n.id, t.id]);
  await db.query('INSERT INTO task_followers (task_id, user_id) SELECT $1, user_id FROM task_followers WHERE task_id = $2', [n.id, t.id]);
  await db.query('UPDATE tasks SET next_spawned = TRUE WHERE id = $1', [t.id]);
  await note(db, n.id, userId, `Created by recurrence from task #${t.id}.`);
  await note(db, t.id, userId, `Next occurrence created: task #${n.id}.`);
  return n.id;
}

// Move a task to a stage, track it and fire the stage event.
async function setStage(db, taskId, stageId, userId, ctx = {}) {
  const { rows: [t] } = await db.query('SELECT t.stage_id, s.name FROM tasks t LEFT JOIN task_stages s ON s.id = t.stage_id WHERE t.id = $1', [taskId]);
  const { rows: [stage] } = await db.query('SELECT * FROM task_stages WHERE id = $1', [stageId]);
  if (!t || !stage || t.stage_id === stage.id) return false;
  await db.query('UPDATE tasks SET stage_id = $2, updated_at = now() WHERE id = $1', [taskId, stage.id]);
  await track(db, taskId, userId, [{ field: 'Stage', old: t.name || '', new: stage.name }]);
  await emit(db, taskId, { type: 'stage', value: stage.name, stageId: stage.id }, { userId, ...ctx });
  return true;
}

// Would making `taskId` depend on `dependsOn` create a cycle?
async function wouldCycle(db, taskId, dependsOn) {
  const { rows } = await db.query(`WITH RECURSIVE chain(id) AS (
      SELECT depends_on_id FROM task_dependencies WHERE task_id = $1
      UNION SELECT d.depends_on_id FROM task_dependencies d JOIN chain c ON d.task_id = c.id)
    SELECT 1 FROM chain WHERE id = $2 LIMIT 1`, [dependsOn, taskId]);
  return rows.length > 0 || taskId === dependsOn;
}

module.exports = {
  CLOSED, FILTERS, GROUPS, findTasks, getTask, groupRows, track, note, follow, setState, setStage, spawnNext, wouldCycle, decorate, on, emit,
};
