// Timesheet helpers: the running timer and who may change which entries.
const U = require('../util');
const T = require('./tasks');

// Stop the user's timer and record the time. Returns the entry, or null.
async function stopTimer(db, userId, settings, description) {
  const { rows: [tm] } = await db.query('DELETE FROM timers WHERE user_id = $1 RETURNING *', [userId]);
  if (!tm) return null;
  const minutes = (Date.now() - new Date(tm.started_at).getTime()) / 60000;
  const round = Math.max(1, settings.timer_rounding || 1);
  const total = Math.max(settings.timer_minimum || 0, Math.ceil(minutes / round) * round);
  const { rows: [task] } = await db.query('SELECT id, project_id, name FROM tasks WHERE id = $1', [tm.task_id]);
  if (!task) return null;
  // Split across days only in theory; keep it simple: book it on today, max 24 h.
  const hours = Math.min(24, Math.round((total / 60) * 100) / 100);
  const { rows: [e] } = await db.query(`INSERT INTO timesheets (user_id, project_id, task_id, date, hours, description)
    VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`, [userId, task.project_id, task.id, U.today(), hours, U.str(description, 1000) || tm.description || null]);
  await T.follow(db, task.id, [userId]);
  return { ...e, task_name: task.name };
}

// Admins validate anything; project managers validate their projects' entries.
async function canValidate(db, user, projectId) {
  if (user.role === 'admin') return true;
  if (!projectId) {
    const { rows } = await db.query('SELECT 1 FROM projects WHERE manager_id = $1 LIMIT 1', [user.id]);
    return rows.length > 0;
  }
  const { rows } = await db.query('SELECT 1 FROM projects WHERE id = $1 AND manager_id = $2', [projectId, user.id]);
  return rows.length > 0;
}

// Own unvalidated entries can be changed; validated ones only by admins.
const canEdit = (user, entry) => user.role === 'admin' || (entry.user_id === user.id && !entry.validated);

module.exports = { stopTimer, canValidate, canEdit };
