// JSON endpoints behind drag and drop and the small in-place controls.
const express = require('express');
const { query, transaction } = require('../db');
const U = require('../util');
const T = require('../services/tasks');

const router = express.Router();
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

router.post('/tasks/:id/move', async (req, res) => {
  const id = U.toInt(req.params.id);
  const stageId = U.toInt(req.body.stage_id);
  const order = U.toIds(req.body.order);
  const result = await transaction(async (db) => {
    const { rows: [t] } = await db.query('SELECT t.*, s.name AS stage_name FROM tasks t LEFT JOIN task_stages s ON s.id = t.stage_id WHERE t.id = $1 FOR UPDATE OF t', [id]);
    if (!t) return null;
    const { rows: [stage] } = await db.query('SELECT * FROM task_stages WHERE id = $1 AND project_id = $2', [stageId, t.project_id]);
    if (!stage) return null;
    if (t.stage_id !== stage.id) {
      await db.query('UPDATE tasks SET stage_id = $2, updated_at = now() WHERE id = $1', [id, stage.id]);
      await T.track(db, id, req.user.id, [{ field: 'Stage', old: t.stage_name || '', new: stage.name }]);
    }
    for (const [i, tid] of order.entries()) {
      await db.query('UPDATE tasks SET sequence = $3 WHERE id = $1 AND project_id = $2', [tid, t.project_id, i + 1]);
    }
    return true;
  });
  if (!result) return bad(res, 'That task or stage no longer exists. Reload the page.', 404);
  res.json({ ok: true });
});

router.post('/tasks/:id/state', async (req, res) => {
  const state = req.body.state;
  if (!U.STATES[state] || state === 'waiting') return bad(res, 'Unknown status.');
  const t = await transaction((db) => T.setState(db, U.toInt(req.params.id), state, req.user.id));
  if (!t) return bad(res, 'Task not found.', 404);
  const task = await T.getTask(t.id, req.settings);
  res.json({ ok: true, state: task.state, display_state: task.display_state });
});

router.post('/tasks/:id/priority', async (req, res) => {
  const { rows } = await query('UPDATE tasks SET priority = $2 WHERE id = $1 RETURNING priority', [U.toInt(req.params.id), Boolean(req.body.priority)]);
  if (!rows[0]) return bad(res, 'Task not found.', 404);
  res.json({ ok: true, priority: rows[0].priority });
});

router.post('/tasks/:id/deadline', async (req, res) => {
  const d = req.body.deadline;
  if (d !== null && !U.isDate(d)) return bad(res, 'Not a date.');
  const { rows: [t] } = await query('SELECT deadline FROM tasks WHERE id = $1', [U.toInt(req.params.id)]);
  if (!t) return bad(res, 'Task not found.', 404);
  await transaction(async (db) => {
    await db.query('UPDATE tasks SET deadline = $2, updated_at = now() WHERE id = $1', [U.toInt(req.params.id), d]);
    await T.track(db, U.toInt(req.params.id), req.user.id, [{ field: 'Deadline', old: U.fmtDate(t.deadline), new: U.fmtDate(d) }]);
  });
  res.json({ ok: true });
});

// Tick or untick one "- [ ]" line of a task description.
router.post('/tasks/:id/checklist', async (req, res) => {
  const id = U.toInt(req.params.id);
  const line = Number.parseInt(req.body.line, 10);
  const { rows: [t] } = await query('SELECT description FROM tasks WHERE id = $1', [id]);
  if (!t) return bad(res, 'Task not found.', 404);
  const lines = String(t.description || '').split(/\r?\n/);
  if (!Number.isInteger(line) || !/^\s*[-*] \[( |x|X)\] /.test(lines[line] || '')) return bad(res, 'The description changed. Reload the page.', 409);
  lines[line] = lines[line].replace(/\[( |x|X)\]/, req.body.checked ? '[x]' : '[ ]');
  await query('UPDATE tasks SET description = $2, updated_at = now() WHERE id = $1', [id, lines.join('\n')]);
  res.json({ ok: true });
});

router.post('/projects/:id/favorite', async (req, res) => {
  const id = U.toInt(req.params.id);
  const { rowCount } = await query('DELETE FROM project_favorites WHERE project_id = $1 AND user_id = $2', [id, req.user.id]);
  if (!rowCount) await query('INSERT INTO project_favorites VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, req.user.id]);
  res.json({ ok: true, favorite: !rowCount });
});

router.post('/projects/:id/move', async (req, res) => {
  const stage = U.toInt(req.body.stage_id);
  const { rows } = await query('SELECT 1 FROM project_stages WHERE id = $1', [stage]);
  if (!rows.length) return bad(res, 'That stage no longer exists.', 404);
  await query('UPDATE projects SET stage_id = $2 WHERE id = $1', [U.toInt(req.params.id), stage]);
  for (const [i, pid] of U.toIds(req.body.order).entries()) await query('UPDATE projects SET sequence = $2 WHERE id = $1', [pid, i + 1]);
  res.json({ ok: true });
});

router.post('/projects/:id/status', async (req, res) => {
  const status = U.PROJECT_STATUS[req.body.status] ? req.body.status : null;
  await query('UPDATE projects SET status = $2 WHERE id = $1', [U.toInt(req.params.id), status]);
  res.json({ ok: true, status });
});

// Task stages, edited from the board.
router.post('/projects/:id/stages', async (req, res) => {
  const id = U.toInt(req.params.id);
  const name = U.str(req.body.name, 100);
  if (!name) return bad(res, 'Give the stage a name.');
  const { rows: [p] } = await query('SELECT id FROM projects WHERE id = $1', [id]);
  if (!p) return bad(res, 'Project not found.', 404);
  const { rows: [s] } = await query(`INSERT INTO task_stages (project_id, name, sequence)
    VALUES ($1, $2, (SELECT COALESCE(max(sequence), 0) + 1 FROM task_stages WHERE project_id = $1)) RETURNING *`, [id, name]);
  res.json({ ok: true, stage: s });
});

router.post('/projects/:id/stages/order', async (req, res) => {
  const id = U.toInt(req.params.id);
  for (const [i, sid] of U.toIds(req.body.order).entries()) {
    await query('UPDATE task_stages SET sequence = $3 WHERE id = $1 AND project_id = $2', [sid, id, i + 1]);
  }
  res.json({ ok: true });
});

router.post('/stages/:id', async (req, res) => {
  const id = U.toInt(req.params.id);
  const name = req.body.name === undefined ? null : U.str(req.body.name, 100);
  if (name === '') return bad(res, 'A stage needs a name.');
  const fold = typeof req.body.fold === 'boolean' ? req.body.fold : null;
  const { rows } = await query('UPDATE task_stages SET name = COALESCE($2, name), fold = COALESCE($3, fold) WHERE id = $1 RETURNING *', [id, name, fold]);
  if (!rows[0]) return bad(res, 'Stage not found.', 404);
  res.json({ ok: true, stage: rows[0] });
});

router.post('/stages/:id/delete', async (req, res) => {
  const id = U.toInt(req.params.id);
  const { rows: [n] } = await query('SELECT count(*) AS n FROM tasks WHERE stage_id = $1', [id]);
  if (n.n > 0) return bad(res, `This stage still holds ${n.n} task${n.n === 1 ? '' : 's'}. Move them to another stage first.`, 409);
  await query('DELETE FROM task_stages WHERE id = $1', [id]);
  res.json({ ok: true });
});

module.exports = router;
