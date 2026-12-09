const express = require('express');
const { query, transaction } = require('../db');
const U = require('../util');
const TS = require('../services/timesheets');

const router = express.Router();
const back = (req, fallback) => (U.str(req.body.back, 500).startsWith('/') ? req.body.back : fallback);

router.use('/timesheets', (req, res, next) => {
  if (!req.settings.feat_timesheets) return res.status(404).render('error', { title: 'Timesheets are off', message: 'An administrator can turn timesheets on under Configuration › Settings.' });
  next();
});

// ---------- Timer ----------
router.post('/timer/start', async (req, res) => {
  const taskId = U.toInt(req.body.task_id);
  const { rows: [task] } = await query('SELECT t.id, p.allow_timesheets FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = $1', [taskId]);
  if (!task || !task.allow_timesheets) {
    req.flash('error', 'Timesheets are turned off for this project.');
    return res.redirect(back(req, '/projects'));
  }
  const stopped = await transaction(async (db) => {
    const prev = await TS.stopTimer(db, req.user.id, req.settings);
    await db.query('INSERT INTO timers (user_id, task_id, description) VALUES ($1, $2, $3)', [req.user.id, taskId, U.str(req.body.description, 1000) || null]);
    return prev;
  });
  if (stopped) req.flash('ok', `Previous timer stopped: ${U.fmtHours(stopped.hours)} on “${stopped.task_name}”.`);
  res.redirect(back(req, `/tasks/${taskId}`));
});

router.post('/timer/stop', async (req, res) => {
  const e = await transaction((db) => TS.stopTimer(db, req.user.id, req.settings, req.body.description));
  if (e) req.flash('ok', `${U.fmtHours(e.hours)} recorded on “${e.task_name}”.`);
  res.redirect(back(req, e ? `/tasks/${e.task_id}?tab=timesheets` : '/timesheets'));
});

router.post('/timer/discard', async (req, res) => {
  await query('DELETE FROM timers WHERE user_id = $1', [req.user.id]);
  req.flash('ok', 'Timer discarded. No time was recorded.');
  res.redirect(back(req, '/timesheets'));
});

// ---------- Weekly grid ----------
async function viewableUser(req) {
  const wanted = U.toInt(req.query.user || (req.body && req.body.user));
  if (!wanted || wanted === req.user.id || !(await TS.canValidate({ query }, req.user))) return req.user;
  const { rows: [u] } = await query('SELECT id, name, color, hours_target FROM users WHERE id = $1', [wanted]);
  return u || req.user;
}

router.get('/timesheets', async (req, res) => {
  const start = U.weekStart(U.isDate(req.query.week) ? req.query.week : U.today());
  const days = [...Array(7)].map((_, i) => U.addDays(start, i));
  const who = await viewableUser(req);
  const { rows: entries } = await query(`SELECT ts.*, p.name AS project_name, t.name AS task_name FROM timesheets ts
    JOIN projects p ON p.id = ts.project_id LEFT JOIN tasks t ON t.id = ts.task_id
    WHERE ts.user_id = $1 AND ts.date BETWEEN $2 AND $3 ORDER BY p.name, t.name NULLS FIRST`, [who.id, days[0], days[6]]);
  const rows = new Map();
  const key = (p, t) => `${p}|${t || 0}`;
  const ensure = (k, projectName, taskName, projectId, taskId) => {
    if (!rows.has(k)) rows.set(k, { key: k, project_id: projectId, task_id: taskId, project_name: projectName, task_name: taskName, cells: {}, locked: {}, total: 0 });
    return rows.get(k);
  };
  for (const e of entries) {
    const r = ensure(key(e.project_id, e.task_id), e.project_name, e.task_name, e.project_id, e.task_id);
    r.cells[e.date] = (r.cells[e.date] || 0) + e.hours;
    if (e.validated) r.locked[e.date] = true;
    r.total += e.hours;
  }
  // Lines added with "Add a line" but not filled in yet.
  for (const x of [].concat(req.query.extra || [])) {
    const m = /^(\d+)\|(\d+)$/.exec(String(x));
    if (!m || rows.has(x)) continue;
    const { rows: [info] } = await query(`SELECT p.name AS project_name, t.name AS task_name FROM projects p LEFT JOIN tasks t ON t.id = $2 AND t.project_id = p.id
      WHERE p.id = $1`, [m[1], Number(m[2]) || null]);
    if (info) ensure(x, info.project_name, Number(m[2]) ? info.task_name : null, Number(m[1]), Number(m[2]) || null);
  }
  // Previous week's lines, to copy forward.
  const { rows: lastWeek } = await query(`SELECT DISTINCT project_id, task_id FROM timesheets WHERE user_id = $1 AND date BETWEEN $2 AND $3`,
    [who.id, U.addDays(start, -7), U.addDays(start, -1)]);
  const { rows: choices } = await query(`SELECT p.id AS project_id, p.name AS project_name, t.id AS task_id, t.name AS task_name FROM projects p
    LEFT JOIN tasks t ON t.project_id = p.id AND t.state NOT IN ('done', 'cancelled')
    WHERE p.active AND p.allow_timesheets ORDER BY p.name, (t.id IS NOT NULL), t.name`);
  const dayTotals = Object.fromEntries(days.map((d) => [d, [...rows.values()].reduce((s, r) => s + (r.cells[d] || 0), 0)]));
  const canPick = await TS.canValidate({ query }, req.user);
  const users = canPick ? (await query('SELECT id, name FROM users WHERE active ORDER BY name')).rows : [];
  res.render('timesheets/grid', {
    title: 'My Timesheets', days, start, rows: [...rows.values()], dayTotals, choices, who, users, lastWeek: lastWeek.length,
    weekTotal: Object.values(dayTotals).reduce((a, b) => a + b, 0), weekTarget: Math.round((Number(who.hours_target || 160) / 52 * 12) * 100) / 100,
  });
});

router.post('/timesheets/grid', async (req, res) => {
  const who = await viewableUser(req);
  const start = U.weekStart(U.isDate(req.body.week) ? req.body.week : U.today());
  const base = `/timesheets?week=${start}${who.id !== req.user.id ? `&user=${who.id}` : ''}`;
  const errors = [];
  await transaction(async (db) => {
    for (const [name, raw] of Object.entries(req.body)) {
      const m = /^h\|(\d+)\|(\d+)\|(\d{4}-\d{2}-\d{2})$/.exec(name);
      if (!m || !U.isDate(m[3])) continue;
      const [projectId, taskId, date] = [Number(m[1]), Number(m[2]) || null, m[3]];
      const value = U.parseHours(raw);
      if (value === null || value > 24) { errors.push(`“${raw}” on ${U.fmtDate(date)} is not a valid number of hours.`); continue; }
      const { rows: cur } = await db.query('SELECT * FROM timesheets WHERE user_id = $1 AND project_id = $2 AND task_id IS NOT DISTINCT FROM $3 AND date = $4 ORDER BY id',
        [who.id, projectId, taskId, date]);
      const validated = cur.filter((e) => e.validated).reduce((s, e) => s + e.hours, 0);
      const open = cur.filter((e) => !e.validated);
      const now = validated + open.reduce((s, e) => s + e.hours, 0);
      if (Math.abs(now - value) < 0.005) continue;
      if (validated && req.user.role !== 'admin') { errors.push(`${U.fmtDate(date)} is already validated and cannot change.`); continue; }
      const want = Math.round((value - validated) * 100) / 100;
      if (want < 0) { errors.push(`${U.fmtDate(date)}: ${U.fmtHours(validated)} is already validated.`); continue; }
      if (open.length === 1 && want > 0) {
        await db.query('UPDATE timesheets SET hours = $2 WHERE id = $1', [open[0].id, want]);
      } else {
        const desc = open.map((e) => e.description).filter(Boolean).join('; ') || null;
        await db.query('DELETE FROM timesheets WHERE id = ANY($1)', [open.map((e) => e.id)]);
        if (want > 0) {
          const { rows: [ok] } = await db.query('SELECT 1 FROM projects WHERE id = $1 AND allow_timesheets', [projectId]);
          if (!ok) { errors.push('That project does not accept timesheets.'); continue; }
          await db.query('INSERT INTO timesheets (user_id, project_id, task_id, date, hours, description) VALUES ($1, $2, $3, $4, $5, $6)',
            [who.id, projectId, taskId, date, want, desc]);
        }
      }
    }
  });
  if (errors.length) errors.slice(0, 3).forEach((e) => req.flash('error', e));
  // Typed hours are saved first, so adding a line never loses them.
  let extra = [].concat(req.body.extra || []).map(String);
  if (req.body.add_line) extra.push(String(req.body.add_line));
  if (req.body.copy_last) {
    const { rows } = await query('SELECT DISTINCT project_id, task_id FROM timesheets WHERE user_id = $1 AND date BETWEEN $2 AND $3',
      [who.id, U.addDays(start, -7), U.addDays(start, -1)]);
    extra = extra.concat(rows.map((r) => `${r.project_id}|${r.task_id || 0}`));
  }
  if (req.body.add_line || req.body.copy_last) return res.redirect(`${base}&${extra.map((x) => `extra=${encodeURIComponent(x)}`).join('&')}`);
  if (!errors.length) req.flash('ok', 'Timesheet saved.');
  res.redirect(base);
});

// ---------- List, report and CSV ----------
function period(q) {
  const t = U.today();
  const p = ['week', 'last_week', 'month', 'last_month', 'year', 'custom', 'all'].includes(q.period) ? q.period : 'month';
  if (p === 'week') return { p, from: U.weekStart(t), to: U.addDays(U.weekStart(t), 6) };
  if (p === 'last_week') return { p, from: U.addDays(U.weekStart(t), -7), to: U.addDays(U.weekStart(t), -1) };
  if (p === 'month') return { p, from: U.monthStart(t), to: U.addDays(U.addPeriod(U.monthStart(t), 1, 'month'), -1) };
  if (p === 'last_month') { const f = U.addPeriod(U.monthStart(t), -1, 'month'); return { p, from: f, to: U.addDays(U.monthStart(t), -1) }; }
  if (p === 'year') return { p, from: `${t.slice(0, 4)}-01-01`, to: `${t.slice(0, 4)}-12-31` };
  if (p === 'custom') return { p, from: U.isDate(q.from) ? q.from : U.monthStart(t), to: U.isDate(q.to) ? q.to : t };
  return { p, from: '1900-01-01', to: '2999-12-31' };
}

const GROUPS = { user: 'Employee', project: 'Project', task: 'Task', date: 'Date', week: 'Week', none: 'No grouping' };

router.get('/timesheets/list', async (req, res) => {
  const manager = await TS.canValidate({ query }, req.user);
  const per = period(req.query);
  const state = ['all', 'to_validate', 'validated'].includes(req.query.state) ? req.query.state : 'all';
  const group = GROUPS[req.query.group] ? req.query.group : (manager ? 'user' : 'project');
  const params = [per.from, per.to];
  const where = ['ts.date BETWEEN $1 AND $2'];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (!manager || req.query.mine === '1') add('ts.user_id = ?', req.user.id);
  else if (U.toInt(req.query.user)) add('ts.user_id = ?', U.toInt(req.query.user));
  if (U.toInt(req.query.project)) add('ts.project_id = ?', U.toInt(req.query.project));
  if (U.toInt(req.query.task)) add('ts.task_id = ?', U.toInt(req.query.task));
  if (state === 'to_validate') where.push('NOT ts.validated');
  if (state === 'validated') where.push('ts.validated');
  const q = U.str(req.query.q, 100);
  if (q) { const n = `$${params.length + 1}`; add(`(ts.description ILIKE ? OR t.name ILIKE ${n} OR p.name ILIKE ${n})`, `%${q}%`); }
  const { rows } = await query(`SELECT ts.*, u.name AS user_name, u.color AS user_color, p.name AS project_name, t.name AS task_name, pa.name AS partner_name
    FROM timesheets ts JOIN users u ON u.id = ts.user_id JOIN projects p ON p.id = ts.project_id
    LEFT JOIN tasks t ON t.id = ts.task_id LEFT JOIN partners pa ON pa.id = p.partner_id
    WHERE ${where.join(' AND ')} ORDER BY ts.date DESC, ts.id DESC`, params);

  if (req.query.format === 'csv') {
    const cell = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // keep spreadsheet formulas from running
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [['Date', 'Employee', 'Project', 'Customer', 'Task', 'Description', 'Hours', 'Validated'].join(',')];
    for (const r of rows) lines.push([r.date, r.user_name, r.project_name, r.partner_name, r.task_name, r.description, r.hours.toFixed(2), r.validated ? 'yes' : 'no'].map(cell).join(','));
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="timesheets-${per.from}-${per.to}.csv"`.replace('1900-01-01-2999-12-31', 'all'));
    return res.send(`﻿${lines.join('\r\n')}\r\n`);
  }

  const groups = new Map();
  for (const r of rows) {
    const k = group === 'user' ? r.user_name : group === 'project' ? r.project_name : group === 'task' ? `${r.project_name} › ${r.task_name || '(no task)'}`
      : group === 'date' ? r.date : group === 'week' ? U.weekStart(r.date) : 'All';
    if (!groups.has(k)) groups.set(k, { label: group === 'date' ? U.fmtDate(k) : group === 'week' ? `Week of ${U.fmtDate(k)}` : k, rows: [], hours: 0 });
    const g = groups.get(k);
    g.rows.push(r);
    g.hours += r.hours;
  }
  const list = [...groups.values()];
  if (group === 'user' || group === 'project' || group === 'task') list.sort((a, b) => b.hours - a.hours);
  const [users, projects] = await Promise.all([
    manager ? query('SELECT id, name FROM users ORDER BY name') : { rows: [] },
    query('SELECT id, name FROM projects WHERE active ORDER BY name'),
  ]);
  res.render('timesheets/list', {
    title: 'Timesheets', groups: list, group, GROUPS_TS: GROUPS, per, state, manager, q,
    total: rows.reduce((s, r) => s + r.hours, 0), count: rows.length, users: users.rows, projects: projects.rows,
  });
});

// ---------- Single entries ----------
router.post('/timesheets', async (req, res) => {
  const taskId = U.toInt(req.body.task_id);
  let projectId = U.toInt(req.body.project_id);
  if (taskId) {
    const { rows: [t] } = await query('SELECT project_id FROM tasks WHERE id = $1', [taskId]);
    projectId = t && t.project_id;
  }
  const hours = U.parseHours(req.body.hours);
  const date = U.isDate(req.body.date) ? req.body.date : U.today();
  let userId = req.user.id;
  if (U.toInt(req.body.user_id) && U.toInt(req.body.user_id) !== req.user.id && await TS.canValidate({ query }, req.user, projectId)) userId = U.toInt(req.body.user_id);
  const { rows: [p] } = await query('SELECT allow_timesheets FROM projects WHERE id = $1', [projectId]);
  if (!p) req.flash('error', 'Choose a project or task.');
  else if (!p.allow_timesheets) req.flash('error', 'Timesheets are turned off for this project.');
  else if (!hours || hours > 24) req.flash('error', 'Enter the time spent, between 00:01 and 24:00 (for example 1:30 or 1.5).');
  else {
    await query('INSERT INTO timesheets (user_id, project_id, task_id, date, hours, description) VALUES ($1, $2, $3, $4, $5, $6)',
      [userId, projectId, taskId, date, hours, U.str(req.body.description, 1000) || null]);
    req.flash('ok', `${U.fmtHours(hours)} recorded.`);
  }
  res.redirect(back(req, taskId ? `/tasks/${taskId}?tab=timesheets` : '/timesheets/list'));
});

async function loadEntry(req, res) {
  const { rows: [e] } = await query(`SELECT ts.*, u.name AS user_name, p.name AS project_name, t.name AS task_name FROM timesheets ts
    JOIN users u ON u.id = ts.user_id JOIN projects p ON p.id = ts.project_id LEFT JOIN tasks t ON t.id = ts.task_id WHERE ts.id = $1`, [U.toInt(req.params.id)]);
  if (!e) { res.status(404).render('error', { title: 'Not found', message: 'That timesheet entry does not exist.' }); return null; }
  if (!TS.canEdit(req.user, e)) {
    res.status(403).render('error', { title: 'Not allowed', message: e.validated ? 'This entry is validated. Only an administrator can change it.' : 'You can only change your own entries.' });
    return null;
  }
  return e;
}

router.get('/timesheets/:id/edit', async (req, res) => {
  const e = await loadEntry(req, res);
  if (!e) return;
  const { rows: tasks } = await query("SELECT id, name FROM tasks WHERE project_id = $1 AND (state NOT IN ('done', 'cancelled') OR id = $2) ORDER BY name", [e.project_id, e.task_id]);
  res.render('timesheets/edit', { title: 'Edit time', e, tasks, back: U.str(req.query.back, 500).startsWith('/') ? req.query.back : '/timesheets/list' });
});

router.post('/timesheets/:id', async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next();
  const e = await loadEntry(req, res);
  if (!e) return;
  const hours = U.parseHours(req.body.hours);
  if (hours === null || hours > 24) {
    req.flash('error', 'Enter the time spent, up to 24:00.');
    return res.redirect(`/timesheets/${e.id}/edit`);
  }
  let taskId = U.toInt(req.body.task_id);
  if (taskId) {
    const { rows } = await query('SELECT 1 FROM tasks WHERE id = $1 AND project_id = $2', [taskId, e.project_id]);
    if (!rows.length) taskId = null;
  }
  await query('UPDATE timesheets SET date = $2, hours = $3, description = $4, task_id = $5 WHERE id = $1',
    [e.id, U.isDate(req.body.date) ? req.body.date : e.date, hours, U.str(req.body.description, 1000) || null, taskId]);
  req.flash('ok', 'Entry saved.');
  res.redirect(back(req, '/timesheets/list'));
});

router.post('/timesheets/:id/delete', async (req, res) => {
  const e = await loadEntry(req, res);
  if (!e) return;
  await query('DELETE FROM timesheets WHERE id = $1', [e.id]);
  req.flash('ok', 'Entry deleted.');
  res.redirect(back(req, '/timesheets/list'));
});

// ---------- Validation ----------
router.get('/timesheets/validate', async (req, res) => {
  if (!(await TS.canValidate({ query }, req.user))) return res.status(403).render('error', { title: 'Not allowed', message: 'Only administrators and project managers validate timesheets.' });
  const upto = U.isDate(req.query.upto) ? req.query.upto : U.addDays(U.weekStart(U.today()), -1);
  const params = [upto];
  let scope = '';
  if (req.user.role !== 'admin') { params.push(req.user.id); scope = 'AND p.manager_id = $2'; }
  const { rows } = await query(`SELECT ts.*, u.name AS user_name, u.color AS user_color, p.name AS project_name, t.name AS task_name
    FROM timesheets ts JOIN users u ON u.id = ts.user_id JOIN projects p ON p.id = ts.project_id LEFT JOIN tasks t ON t.id = ts.task_id
    WHERE NOT ts.validated AND ts.date <= $1 ${scope} ORDER BY u.name, ts.date, ts.id`, params);
  const byUser = new Map();
  for (const r of rows) {
    if (!byUser.has(r.user_id)) byUser.set(r.user_id, { name: r.user_name, color: r.user_color, id: r.user_id, rows: [], hours: 0 });
    const g = byUser.get(r.user_id);
    g.rows.push(r);
    g.hours += r.hours;
  }
  res.render('timesheets/validate', { title: 'Validate timesheets', groups: [...byUser.values()], upto, total: rows.reduce((s, r) => s + r.hours, 0) });
});

router.post('/timesheets/validate', async (req, res) => {
  const ids = U.toIds(req.body.ids);
  let n = 0;
  if (ids.length) {
    const scope = req.user.role === 'admin' ? '' : 'AND project_id IN (SELECT id FROM projects WHERE manager_id = $3)';
    const params = req.user.role === 'admin' ? [ids, req.user.id] : [ids, req.user.id, req.user.id];
    const r = await query(`UPDATE timesheets SET validated = TRUE, validated_by = $2, validated_at = now() WHERE id = ANY($1) AND NOT validated ${scope}`, params);
    n = r.rowCount;
  }
  req.flash('ok', n ? `${n} entr${n === 1 ? 'y' : 'ies'} validated. They are now locked.` : 'Nothing was selected.');
  res.redirect(back(req, '/timesheets/validate'));
});

router.post('/timesheets/:id/unvalidate', async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).render('error', { title: 'Not allowed', message: 'Only administrators can reopen validated time.' });
  await query('UPDATE timesheets SET validated = FALSE, validated_by = NULL, validated_at = NULL WHERE id = $1', [U.toInt(req.params.id)]);
  req.flash('ok', 'Entry reopened.');
  res.redirect(back(req, '/timesheets/list'));
});

// ---------- Leaderboard ----------
router.get('/timesheets/leaderboard', async (req, res) => {
  if (!req.settings.feat_leaderboard) return res.redirect('/timesheets');
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') && U.isDate(`${req.query.month}-01`) ? req.query.month : U.today().slice(0, 7);
  const from = `${month}-01`;
  const to = U.addDays(U.addPeriod(from, 1, 'month'), -1);
  const { rows } = await query(`SELECT u.id, u.name, u.color, u.hours_target,
      COALESCE(sum(ts.hours), 0) AS hours, COALESCE(sum(ts.hours) FILTER (WHERE ts.validated), 0) AS validated,
      count(DISTINCT ts.date) AS days, count(DISTINCT ts.task_id) AS tasks
    FROM users u LEFT JOIN timesheets ts ON ts.user_id = u.id AND ts.date BETWEEN $1 AND $2
    WHERE u.active GROUP BY u.id ORDER BY u.name`, [from, to]);
  for (const r of rows) r.pct = r.hours_target > 0 ? Math.round((r.hours / r.hours_target) * 100) : 0;
  rows.sort((a, b) => b.pct - a.pct || b.hours - a.hours);
  rows.forEach((r, i) => { r.rank = i + 1; });
  res.render('timesheets/leaderboard', {
    title: 'Leaderboard', rows, month, from, to,
    prev: U.addPeriod(from, -1, 'month').slice(0, 7), next: U.addPeriod(from, 1, 'month').slice(0, 7),
    me: rows.find((r) => r.id === req.user.id), total: rows.reduce((s, r) => s + r.hours, 0),
  });
});

module.exports = router;
