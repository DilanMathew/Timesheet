const express = require('express');
const { query, transaction } = require('../db');
const U = require('../util');
const T = require('../services/tasks');
const { loadProject, resolveTags } = require('./projects');
const ratings = require('../services/ratings');

const router = express.Router();
const VIEWS = ['kanban', 'list', 'calendar', 'timeline', 'analysis'];
const notFound = (res) => res.status(404).render('error', { title: 'Not found', message: 'That task does not exist.' });

function monthOf(s) {
  return /^\d{4}-\d{2}$/.test(s || '') && U.isDate(`${s}-01`) ? s : U.today().slice(0, 7);
}

async function renderTasks(req, res, project) {
  const view = VIEWS.includes(req.query.view) ? req.query.view : (project ? 'kanban' : 'list');
  // The global menu opens on "My Tasks"; any explicit choice (even none) wins.
  const explicit = 'filter' in req.query || 'q' in req.query;
  const filters = [].concat(explicit ? req.query.filter ?? [] : (project ? [] : ['my', 'open'])).filter((f) => T.FILTERS[f]);
  const q = U.str(req.query.q, 100);
  const defaultGroup = project ? 'stage' : 'project';
  const group = T.GROUPS[req.query.group] ? req.query.group : defaultGroup;
  const month = monthOf(req.query.month);
  const opts = { projectId: project?.id, filters, q, userId: req.user.id, settings: req.settings };

  const ctx = { project, view, filters, q, group, month, base: project ? `/projects/${project.id}/tasks` : '/tasks', title: project ? project.name : 'Tasks' };
  if (view === 'calendar' || view === 'timeline') {
    const first = `${month}-01`;
    const gridStart = view === 'calendar' ? U.weekStart(first) : first;
    const last = U.addDays(U.addPeriod(first, 1, 'month'), -1);
    const gridEnd = view === 'calendar' ? U.addDays(gridStart, 41) : last;
    ctx.range = { first, last, gridStart, gridEnd };
    ctx.prevMonth = U.addPeriod(first, -1, 'month').slice(0, 7);
    ctx.nextMonth = U.addPeriod(first, 1, 'month').slice(0, 7);
    opts.range = [gridStart, gridEnd];
  }
  if (view === 'calendar' || view === 'timeline') opts.topLevel = false;
  const tasks = await T.findTasks(opts);
  ctx.tasks = tasks;

  if (project) {
    const { rows } = await query('SELECT * FROM task_stages WHERE project_id = $1 ORDER BY sequence, id', [project.id]);
    ctx.stages = rows;
  }
  if (view === 'kanban') {
    if (project) {
      ctx.columns = ctx.stages.map((s) => ({ stage: s, tasks: tasks.filter((t) => t.stage_id === s.id) }));
      const loose = tasks.filter((t) => !t.stage_id);
      if (loose.length) ctx.columns.unshift({ stage: { id: 0, name: 'No stage', fold: false }, tasks: loose });
    } else {
      ctx.columns = T.groupRows(tasks, group === 'stage' ? 'project' : group).map((g) => ({ stage: { id: g.key, name: g.label, fold: false, virtual: true }, tasks: g.rows }));
    }
  } else if (view === 'list' || view === 'timeline') {
    ctx.groups = T.groupRows(tasks, view === 'timeline' && !req.query.group ? (project ? 'assignee' : 'assignee') : group);
    if (project && group === 'stage' && view === 'list') {
      const order = new Map(ctx.stages.map((s, i) => [`s${s.id}`, i]));
      ctx.groups.sort((a, b) => (order.get(a.key) ?? -1) - (order.get(b.key) ?? -1));
    }
    if (view === 'timeline' && !req.query.group) ctx.group = 'assignee';
  } else if (view === 'analysis') {
    const measure = ['hours', 'spent'].includes(req.query.measure) ? req.query.measure : 'count';
    const val = (rows) => (measure === 'count' ? rows.length : rows.reduce((s, r) => s + (measure === 'hours' ? r.allocated_hours : r.spent_hours), 0));
    const col = T.GROUPS[req.query.col] && req.query.col !== group ? req.query.col : (group === 'state' ? 'none' : 'state');
    const rowsG = T.groupRows(tasks, group);
    if (project && group === 'stage') {
      const order = new Map(ctx.stages.map((s, i) => [`s${s.id}`, i]));
      rowsG.sort((a, b) => (order.get(a.key) ?? -1) - (order.get(b.key) ?? -1));
    }
    const colKeys = new Map();
    const cells = rowsG.map((g) => {
      const sub = T.groupRows(g.rows, col);
      const m = {};
      for (const c of sub) {
        colKeys.set(c.key, c.label);
        m[c.key] = val(c.rows);
      }
      return { key: g.key, label: g.label, cells: m, total: val(g.rows) };
    });
    const allCols = T.groupRows(tasks, col).map((c) => ({ key: c.key, label: c.label }));
    ctx.pivot = { measure, col, rows: cells, cols: allCols.length ? allCols : [...colKeys].map(([key, label]) => ({ key, label })) };
    ctx.pivot.colTotals = Object.fromEntries(ctx.pivot.cols.map((c) => [c.key, cells.reduce((s, r) => s + (r.cells[c.key] || 0), 0)]));
    ctx.pivot.total = cells.reduce((s, r) => s + r.total, 0);
  }
  res.render('tasks/index', ctx);
}

router.get('/projects/:id/tasks', async (req, res) => {
  const project = await loadProject(req.params.id, req.user.id);
  if (!project) return res.status(404).render('error', { title: 'Not found', message: 'That project does not exist.' });
  await renderTasks(req, res, project);
});

router.get('/tasks', (req, res) => renderTasks(req, res, null));

async function formData(task, projectId) {
  const [projects, users, tags, partners, stages, milestones, types] = await Promise.all([
    query('SELECT id, name, partner_id FROM projects WHERE active OR id = $1 ORDER BY name', [projectId]),
    query('SELECT id, name, color FROM users WHERE active ORDER BY name'),
    query('SELECT id, name, color FROM tags ORDER BY name'),
    query('SELECT id, name FROM partners ORDER BY name'),
    query('SELECT * FROM task_stages WHERE project_id = $1 ORDER BY sequence, id', [projectId]),
    query('SELECT * FROM milestones WHERE project_id = $1 ORDER BY deadline NULLS LAST, id', [projectId]),
    query('SELECT * FROM activity_types ORDER BY id'),
  ]);
  return {
    projects: projects.rows, users: users.rows, allTags: tags.rows, partners: partners.rows, stages: stages.rows, milestones: milestones.rows, activityTypes: types.rows,
  };
}

router.get('/tasks/new', async (req, res) => {
  const projectId = U.toInt(req.query.project);
  const parentId = U.toInt(req.query.parent);
  const project = projectId && await loadProject(projectId, req.user.id);
  if (!project) {
    req.flash('error', 'Open a project first, then add the task from its board.');
    return res.redirect('/projects');
  }
  const data = await formData(null, project.id);
  const stage = data.stages.find((s) => s.id === U.toInt(req.query.stage)) || data.stages.find((s) => !s.fold) || {};
  const task = {
    id: null, name: '', project_id: project.id, project_name: project.name, stage_id: stage.id, parent_id: parentId, state: 'in_progress',
    assignees: [{ id: req.user.id, name: req.user.name, color: req.user.color }], tags: [], partner_id: project.partner_id, allocated_hours: 0, display_state: 'in_progress',
  };
  res.render('tasks/form', { title: 'New task', task, project, ...data, timesheets: [], taskRatings: [], recurrence: null, subtasks: [], deps: [], depCandidates: [], messages: [], activities: [], followers: [], isFollower: false, error: null });
});

function readTaskForm(body) {
  const f = {
    name: U.str(body.name, 300),
    project_id: U.toInt(body.project_id),
    stage_id: U.toInt(body.stage_id),
    milestone_id: U.toInt(body.milestone_id),
    partner_id: U.toInt(body.partner_id),
    parent_id: U.toInt(body.parent_id),
    assignees: U.toIds(body.assignees),
    tags: [].concat(body.tags ?? []),
    allocated_hours: U.parseHours(body.allocated_hours),
    deadline: U.isDate(body.deadline) ? body.deadline : null,
    date_start: U.isDate(body.date_start) ? body.date_start : null,
    date_end: U.isDate(body.date_end) ? body.date_end : null,
    priority: body.priority === '1' || body.priority === 'on',
    description: typeof body.description === 'string' ? body.description.slice(0, 50000) : undefined,
    state: U.STATES[body.state] && body.state !== 'waiting' ? body.state : null,
    recurring: body.recurring === '1' || body.recurring === 'on',
    rec_every: Math.min(365, Math.max(1, Number.parseInt(body.rec_every, 10) || 1)),
    rec_unit: ['day', 'week', 'month', 'year'].includes(body.rec_unit) ? body.rec_unit : 'week',
    rec_until: U.isDate(body.rec_until) ? body.rec_until : null,
  };
  let error = null;
  if (!f.name) error = 'Give the task a name.';
  else if (!f.project_id) error = 'Choose a project.';
  else if (f.allocated_hours === null) error = 'Allocated hours must be a number, like 4 or 1:30.';
  else if (f.date_start && f.date_end && f.date_end < f.date_start) error = 'The planned end is before the planned start.';
  return { f, error };
}

// Make stage and milestone fit the (possibly new) project.
async function fitToProject(db, f) {
  const { rows: stages } = await db.query('SELECT id, fold FROM task_stages WHERE project_id = $1 ORDER BY sequence, id', [f.project_id]);
  if (!stages.some((s) => s.id === f.stage_id)) f.stage_id = (stages.find((s) => !s.fold) || stages[0] || {}).id || null;
  if (f.milestone_id) {
    const { rows } = await db.query('SELECT 1 FROM milestones WHERE id = $1 AND project_id = $2', [f.milestone_id, f.project_id]);
    if (!rows.length) f.milestone_id = null;
  }
  if (f.parent_id) {
    const { rows } = await db.query('SELECT 1 FROM tasks WHERE id = $1', [f.parent_id]);
    if (!rows.length) f.parent_id = null;
  }
}

async function saveRecurrence(db, current, f, settings) {
  if (!settings.feat_recurring) return current;
  if (!f.recurring) return null;
  if (current) {
    await db.query('UPDATE task_recurrences SET every = $2, unit = $3, until = $4 WHERE id = $1', [current, f.rec_every, f.rec_unit, f.rec_until]);
    return current;
  }
  const { rows } = await db.query('INSERT INTO task_recurrences (every, unit, until) VALUES ($1, $2, $3) RETURNING id', [f.rec_every, f.rec_unit, f.rec_until]);
  return rows[0].id;
}

router.post('/tasks', async (req, res) => {
  const quick = req.body.quick === '1';
  const { f, error } = readTaskForm(req.body);
  const back = U.str(req.body.back, 500).startsWith('/') ? req.body.back : null;
  if (error) {
    req.flash('error', error);
    return res.redirect(back || (f.project_id ? `/tasks/new?project=${f.project_id}` : '/projects'));
  }
  const project = await loadProject(f.project_id, req.user.id);
  if (!project) return res.redirect('/projects');
  if (quick && !req.body.assignees_set) f.assignees = [req.user.id];
  if (quick && !f.partner_id) f.partner_id = project.partner_id;
  const id = await transaction(async (db) => {
    await fitToProject(db, f);
    const rec = await saveRecurrence(db, null, f, req.settings);
    const { rows: [t] } = await db.query(`INSERT INTO tasks (project_id, stage_id, parent_id, milestone_id, partner_id, recurrence_id, name, description,
        priority, state, deadline, date_start, date_end, allocated_hours, created_by, sequence)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
        (SELECT COALESCE(min(sequence), 1) - 1 FROM tasks WHERE project_id = $1 AND stage_id IS NOT DISTINCT FROM $2)) RETURNING id`,
    [f.project_id, f.stage_id, f.parent_id, f.milestone_id, f.partner_id, rec, f.name, f.description || '', f.priority,
      f.state && !T.CLOSED.includes(f.state) ? f.state : 'in_progress', f.deadline, f.date_start, f.date_end, f.allocated_hours, req.user.id]);
    for (const uid of f.assignees) await db.query('INSERT INTO task_assignees VALUES ($1, $2) ON CONFLICT DO NOTHING', [t.id, uid]);
    for (const gid of await resolveTags(db, f.tags)) await db.query('INSERT INTO task_tags VALUES ($1, $2) ON CONFLICT DO NOTHING', [t.id, gid]);
    await T.follow(db, t.id, [req.user.id, ...f.assignees]);
    await T.note(db, t.id, req.user.id, 'Task created.');
    await T.emit(db, t.id, { type: 'created' }, { userId: req.user.id });
    for (const { tag_id: g } of (await db.query('SELECT tag_id FROM task_tags WHERE task_id = $1', [t.id])).rows) {
      await T.emit(db, t.id, { type: 'tag', value: g }, { userId: req.user.id });
    }
    return t.id;
  });
  if (quick) return res.redirect(back || `/projects/${f.project_id}/tasks`);
  req.flash('ok', 'Task created.');
  res.redirect(`/tasks/${id}`);
});

router.get('/tasks/:id', async (req, res) => {
  const id = U.toInt(req.params.id);
  const task = id && await T.getTask(id, req.settings);
  if (!task) return notFound(res);
  const project = await loadProject(task.project_id, req.user.id);
  const [data, subtasks, deps, cands, messages, activities, followers, rec] = await Promise.all([
    formData(task, task.project_id),
    T.findTasks({ parentId: task.id, settings: req.settings, order: 't.sequence, t.id' }),
    query(`SELECT b.id, b.name, b.state, b.deadline, p.name AS project_name FROM task_dependencies d JOIN tasks b ON b.id = d.depends_on_id
      JOIN projects p ON p.id = b.project_id WHERE d.task_id = $1 ORDER BY b.id`, [task.id]),
    query(`SELECT id, name FROM tasks WHERE project_id = $1 AND id <> $2 AND state NOT IN ('done', 'cancelled')
      AND id NOT IN (SELECT depends_on_id FROM task_dependencies WHERE task_id = $2) ORDER BY name LIMIT 500`, [task.project_id, task.id]),
    query(`SELECT m.*, u.name AS author_name, u.color AS author_color FROM messages m LEFT JOIN users u ON u.id = m.author_id
      WHERE m.task_id = $1 ORDER BY m.created_at DESC, m.id DESC`, [task.id]),
    query(`SELECT a.*, at.name AS type_name, at.icon, u.name AS user_name, u.color AS user_color FROM activities a
      JOIN activity_types at ON at.id = a.type_id JOIN users u ON u.id = a.user_id WHERE a.task_id = $1 AND a.done_at IS NULL ORDER BY a.due_date, a.id`, [task.id]),
    query('SELECT u.id, u.name, u.color FROM task_followers f JOIN users u ON u.id = f.user_id WHERE f.task_id = $1 ORDER BY u.name', [task.id]),
    task.recurrence_id ? query('SELECT * FROM task_recurrences WHERE id = $1', [task.recurrence_id]) : { rows: [] },
  ]);
  const [{ rows: timesheets }, { rows: taskRatings }] = await Promise.all([
    query(`SELECT ts.*, u.name AS user_name, u.color AS user_color FROM timesheets ts JOIN users u ON u.id = ts.user_id
      WHERE ts.task_id = $1 ORDER BY ts.date DESC, ts.id DESC`, [task.id]),
    query('SELECT * FROM ratings WHERE task_id = $1 ORDER BY requested_at DESC', [task.id]),
  ]);
  const { rows: blocking } = await query(`SELECT t.id, t.name, t.state FROM task_dependencies d JOIN tasks t ON t.id = d.task_id WHERE d.depends_on_id = $1`, [task.id]);
  res.render('tasks/form', {
    title: task.name, task, project, ...data, subtasks, deps: deps.rows, depCandidates: cands.rows, blocking,
    messages: messages.rows, activities: activities.rows, followers: followers.rows, isFollower: followers.rows.some((u) => u.id === req.user.id),
    recurrence: rec.rows[0] || null, error: null, timesheets, taskRatings,
  });
});

router.post('/tasks/:id', async (req, res) => {
  const id = U.toInt(req.params.id);
  const { rows: [old] } = await query('SELECT * FROM tasks WHERE id = $1', [id]);
  if (!old) return notFound(res);
  const { f, error } = readTaskForm(req.body);
  if (error) {
    req.flash('error', error);
    return res.redirect(`/tasks/${id}`);
  }
  if (f.parent_id === id) f.parent_id = old.parent_id;
  await transaction(async (db) => {
    await fitToProject(db, f);
    const names = async (sql, ids) => (ids.length ? (await db.query(sql, [ids])).rows.map((r) => r.name).join(', ') : '');
    const label = async (table, v) => (v ? (await db.query(`SELECT name FROM ${table} WHERE id = $1`, [v])).rows[0]?.name : '');
    const oldAssignees = (await db.query('SELECT user_id FROM task_assignees WHERE task_id = $1', [id])).rows.map((r) => r.user_id);
    const changes = [
      { field: 'Name', old: old.name, new: f.name },
      { field: 'Project', old: await label('projects', old.project_id), new: await label('projects', f.project_id) },
      { field: 'Assignees', old: await names('SELECT name FROM users WHERE id = ANY($1) ORDER BY name', oldAssignees), new: await names('SELECT name FROM users WHERE id = ANY($1) ORDER BY name', f.assignees) },
      { field: 'Deadline', old: U.fmtDate(old.deadline), new: U.fmtDate(f.deadline) },
      { field: 'Milestone', old: await label('milestones', old.milestone_id), new: await label('milestones', f.milestone_id) },
      { field: 'Customer', old: await label('partners', old.partner_id), new: await label('partners', f.partner_id) },
      { field: 'Allocated time', old: U.fmtHours(old.allocated_hours), new: U.fmtHours(f.allocated_hours) },
    ];
    const rec = await saveRecurrence(db, old.recurrence_id, f, req.settings);
    const oldTags = (await db.query('SELECT tag_id FROM task_tags WHERE task_id = $1', [id])).rows.map((r) => r.tag_id);
    await db.query(`UPDATE tasks SET name = $2, project_id = $3, stage_id = CASE WHEN $3 = project_id THEN stage_id ELSE $4 END, milestone_id = $5, partner_id = $6, parent_id = $7, recurrence_id = $8,
        priority = $9, deadline = $10, date_start = $11, date_end = $12, allocated_hours = $13, description = COALESCE($14, description), updated_at = now()
      WHERE id = $1`,
    [id, f.name, f.project_id, f.stage_id, f.milestone_id, f.partner_id, f.parent_id, rec, f.priority, f.deadline, f.date_start, f.date_end,
      f.allocated_hours, f.description ?? null]);
    if (f.project_id !== old.project_id) await db.query('UPDATE tasks SET project_id = $2 WHERE parent_id = $1', [id, f.project_id]);
    await db.query('DELETE FROM task_assignees WHERE task_id = $1', [id]);
    for (const uid of f.assignees) await db.query('INSERT INTO task_assignees VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, uid]);
    await T.follow(db, id, f.assignees.filter((u) => !oldAssignees.includes(u)));
    await db.query('DELETE FROM task_tags WHERE task_id = $1', [id]);
    const newTags = await resolveTags(db, f.tags);
    for (const gid of newTags) await db.query('INSERT INTO task_tags VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, gid]);
    await T.track(db, id, req.user.id, changes);
    if (f.stage_id) await T.setStage(db, id, f.stage_id, req.user.id);
    if (f.state && f.state !== old.state) await T.setState(db, id, f.state, req.user.id);
    for (const gid of newTags.filter((g) => !oldTags.includes(g))) await T.emit(db, id, { type: 'tag', value: gid }, { userId: req.user.id });
  });
  req.flash('ok', 'Saved.');
  res.redirect(`/tasks/${id}`);
});

router.post('/tasks/:id/delete', async (req, res) => {
  const { rows: [t] } = await query('DELETE FROM tasks WHERE id = $1 RETURNING project_id, parent_id, name', [U.toInt(req.params.id)]);
  if (!t) return res.redirect('/tasks');
  req.flash('ok', `Task “${t.name}” deleted.`);
  res.redirect(t.parent_id ? `/tasks/${t.parent_id}` : `/projects/${t.project_id}/tasks`);
});

router.post('/tasks/:id/messages', async (req, res) => {
  const id = U.toInt(req.params.id);
  const body = U.str(req.body.body, 20000);
  const kind = req.body.kind === 'message' ? 'message' : 'note';
  if (body) {
    await transaction(async (db) => {
      await T.note(db, id, req.user.id, body, kind);
      if (kind === 'message') await T.follow(db, id, [req.user.id]);
    });
  }
  res.redirect(`/tasks/${id}#chatter`);
});

router.post('/tasks/:id/rating', async (req, res) => {
  const id = U.toInt(req.params.id);
  const r = await transaction((db) => ratings.request(db, id, req.user.id));
  if (r) req.flash('ok', r.sent ? 'Rating request emailed to the customer.' : 'Rating link created. Copy it from the chatter and send it to your customer.');
  res.redirect(`/tasks/${id}#chatter`);
});

router.post('/tasks/:id/follow', async (req, res) => {
  const id = U.toInt(req.params.id);
  const uid = U.toInt(req.body.user_id) || req.user.id;
  if (req.body.action === 'unfollow') await query('DELETE FROM task_followers WHERE task_id = $1 AND user_id = $2', [id, uid]);
  else await query('INSERT INTO task_followers VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, uid]);
  res.redirect(`/tasks/${id}#chatter`);
});

router.post('/tasks/:id/subtasks', async (req, res) => {
  const id = U.toInt(req.params.id);
  const name = U.str(req.body.name, 300);
  const { rows: [parent] } = await query('SELECT * FROM tasks WHERE id = $1', [id]);
  if (!parent) return notFound(res);
  if (name) {
    await transaction(async (db) => {
      const { rows: [t] } = await db.query(`INSERT INTO tasks (project_id, stage_id, parent_id, partner_id, name, created_by, sequence)
        VALUES ($1, $2, $3, $4, $5, $6, (SELECT COALESCE(max(sequence), 0) + 1 FROM tasks WHERE parent_id = $3)) RETURNING id`,
      [parent.project_id, parent.stage_id, id, parent.partner_id, name, req.user.id]);
      const uid = U.toInt(req.body.user_id);
      if (uid) await db.query('INSERT INTO task_assignees VALUES ($1, $2)', [t.id, uid]);
      await T.follow(db, t.id, [req.user.id, ...(uid ? [uid] : [])]);
      await T.note(db, id, req.user.id, `Sub-task added: ${name}`);
      await T.emit(db, t.id, { type: 'created' }, { userId: req.user.id });
    });
  }
  res.redirect(`/tasks/${id}?tab=subtasks`);
});

router.post('/tasks/:id/dependencies', async (req, res) => {
  const id = U.toInt(req.params.id);
  const other = U.toInt(req.body.depends_on_id);
  if (other && req.body.action === 'remove') {
    await query('DELETE FROM task_dependencies WHERE task_id = $1 AND depends_on_id = $2', [id, other]);
  } else if (other) {
    await transaction(async (db) => {
      if (await T.wouldCycle(db, id, other)) {
        req.flash('error', 'That would make the two tasks wait on each other, so it was not added.');
        return;
      }
      await db.query('INSERT INTO task_dependencies VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, other]);
      const { rows: [b] } = await db.query('SELECT name FROM tasks WHERE id = $1', [other]);
      await T.note(db, id, req.user.id, `Now blocked by: ${b.name}`);
    });
  }
  res.redirect(`/tasks/${id}?tab=blocked`);
});

module.exports = router;
