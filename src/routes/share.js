// Read-only project view for customers, opened with the project's share link.
const express = require('express');
const { query } = require('../db');
const { findTasks } = require('../services/tasks');

const router = express.Router();

router.get('/share/:token', async (req, res) => {
  if (!/^[a-f0-9]{32}$/.test(req.params.token)) return res.status(404).render('error', { title: 'Not found', message: 'This link is not valid.' });
  const { rows: [project] } = await query(`SELECT p.*, pa.name AS partner_name FROM projects p LEFT JOIN partners pa ON pa.id = p.partner_id
    WHERE p.share_token = $1 AND p.active`, [req.params.token]);
  if (!project) return res.status(404).render('error', { title: 'Not found', message: 'This link is no longer shared.' });
  const { rows: stages } = await query('SELECT * FROM task_stages WHERE project_id = $1 ORDER BY sequence, id', [project.id]);
  const tasks = await findTasks({ projectId: project.id, settings: req.settings });
  const { rows: milestones } = await query('SELECT * FROM milestones WHERE project_id = $1 ORDER BY deadline NULLS LAST, id', [project.id]);
  res.render('share', { title: project.name, project, stages, tasks, milestones });
});

module.exports = router;
