const express = require('express');
const { query, transaction } = require('../db');
const U = require('../util');
const T = require('../services/tasks');

const router = express.Router();

router.get('/activities', async (req, res) => {
  const who = req.query.who === 'all' && req.user.role === 'admin' ? 'all' : 'me';
  const { rows } = await query(`SELECT a.*, at.name AS type_name, at.icon, t.name AS task_name, t.project_id, p.name AS project_name,
      u.name AS user_name, u.color AS user_color
    FROM activities a JOIN activity_types at ON at.id = a.type_id JOIN tasks t ON t.id = a.task_id
    JOIN projects p ON p.id = t.project_id JOIN users u ON u.id = a.user_id
    WHERE a.done_at IS NULL ${who === 'me' ? 'AND a.user_id = $1' : 'AND $1::int IS NOT NULL'} ORDER BY a.due_date, a.id`, [req.user.id]);
  const today = U.today();
  const groups = [
    { key: 'overdue', label: 'Overdue', rows: rows.filter((a) => a.due_date < today) },
    { key: 'today', label: 'Today', rows: rows.filter((a) => a.due_date === today) },
    { key: 'planned', label: 'Planned', rows: rows.filter((a) => a.due_date > today) },
  ];
  res.render('activities', { title: 'Activities', groups, who, total: rows.length });
});

router.post('/tasks/:id/activities', async (req, res) => {
  const id = U.toInt(req.params.id);
  const typeId = U.toInt(req.body.type_id);
  const { rows: [type] } = await query('SELECT * FROM activity_types WHERE id = $1', [typeId]);
  const userId = U.toInt(req.body.user_id) || req.user.id;
  const due = U.isDate(req.body.due_date) ? req.body.due_date : (type ? U.addDays(U.today(), type.default_days) : null);
  if (!type || !due) {
    req.flash('error', 'Pick an activity type and a due date.');
    return res.redirect(`/tasks/${id}#chatter`);
  }
  await transaction(async (db) => {
    await db.query('INSERT INTO activities (task_id, type_id, summary, note, due_date, user_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [id, type.id, U.str(req.body.summary, 300), U.str(req.body.note, 5000), due, userId, req.user.id]);
    await T.follow(db, id, [userId]);
  });
  req.flash('ok', `${type.name} scheduled for ${U.fmtDate(due)}.`);
  res.redirect(`/tasks/${id}#chatter`);
});

router.post('/activities/:id', async (req, res) => {
  const { rows: [a] } = await query(`SELECT a.*, at.name AS type_name FROM activities a JOIN activity_types at ON at.id = a.type_id
    WHERE a.id = $1 AND a.done_at IS NULL`, [U.toInt(req.params.id)]);
  const back = U.str(req.body.back, 300).startsWith('/') ? req.body.back : (a ? `/tasks/${a.task_id}#chatter` : '/activities');
  if (!a) return res.redirect(back);
  if (req.body.action === 'cancel') {
    await query('DELETE FROM activities WHERE id = $1', [a.id]);
  } else {
    await transaction(async (db) => {
      await db.query('UPDATE activities SET done_at = now() WHERE id = $1', [a.id]);
      const feedback = U.str(req.body.feedback, 5000);
      const body = [`**${a.type_name} done**${a.summary ? `: ${a.summary}` : ''}`, a.note, feedback && `Feedback: ${feedback}`].filter(Boolean).join('\n');
      await T.note(db, a.task_id, req.user.id, body, 'activity');
    });
  }
  res.redirect(back);
});

module.exports = router;
