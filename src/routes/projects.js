const express = require('express');
const crypto = require('crypto');
const { query, transaction } = require('../db');
const U = require('../util');
const sample = require('../services/sample');

const router = express.Router();

const PROJECT_SELECT = `
SELECT p.*, pa.name AS partner_name, ps.name AS stage_name,
  CASE WHEN mu.id IS NULL THEN NULL ELSE json_build_object('id', mu.id, 'name', mu.name, 'color', mu.color) END AS manager,
  COALESCE((SELECT json_agg(json_build_object('id', g.id, 'name', g.name, 'color', g.color) ORDER BY g.name)
     FROM project_tags pt JOIN tags g ON g.id = pt.tag_id WHERE pt.project_id = p.id), '[]') AS tags,
  EXISTS (SELECT 1 FROM project_favorites f WHERE f.project_id = p.id AND f.user_id = $1) AS favorite,
  (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.state NOT IN ('done', 'cancelled')) AS open_tasks,
  (SELECT count(*) FROM tasks t WHERE t.project_id = p.id) AS total_tasks,
  (SELECT COALESCE(sum(t.allocated_hours), 0) FROM tasks t WHERE t.project_id = p.id AND t.parent_id IS NULL) AS task_hours,
  (SELECT json_build_object('name', m.name, 'deadline', m.deadline) FROM milestones m
     WHERE m.project_id = p.id AND NOT m.reached ORDER BY m.deadline NULLS LAST, m.id LIMIT 1) AS next_milestone,
  (SELECT COALESCE(sum(ts.hours), 0) FROM timesheets ts WHERE ts.project_id = p.id) AS spent_hours,
  (SELECT count(*) FROM ratings r JOIN tasks t ON t.id = r.task_id WHERE t.project_id = p.id AND r.rating IS NOT NULL) AS rating_count,
  (SELECT count(*) FROM ratings r JOIN tasks t ON t.id = r.task_id WHERE t.project_id = p.id AND r.rating = 5) AS rating_happy,
  (SELECT row_to_json(x) FROM (SELECT pu.progress, pu.date FROM project_updates pu WHERE pu.project_id = p.id
     ORDER BY pu.date DESC, pu.id DESC LIMIT 1) x) AS last_update
FROM projects p
LEFT JOIN partners pa ON pa.id = p.partner_id
LEFT JOIN project_stages ps ON ps.id = p.stage_id
LEFT JOIN users mu ON mu.id = p.manager_id`;

async function loadProject(id, userId) {
  if (!U.toInt(id)) return null;
  const { rows } = await query(`${PROJECT_SELECT} WHERE p.id = $2`, [userId, id]);
  return rows[0] || null;
}

async function formChoices() {
  const [partners, users, tags, stages] = await Promise.all([
    query('SELECT id, name FROM partners ORDER BY name'),
    query('SELECT id, name, color FROM users WHERE active ORDER BY name'),
    query('SELECT id, name, color FROM tags ORDER BY name'),
    query('SELECT id, name FROM project_stages ORDER BY sequence, id'),
  ]);
  return { partners: partners.rows, users: users.rows, tags: tags.rows, projectStages: stages.rows };
}

// Tag ids from a picker; "new:Name" entries create the tag.
async function resolveTags(db, values) {
  const ids = [];
  for (const v of [].concat(values ?? [])) {
    const s = String(v);
    if (s.startsWith('new:')) {
      const name = s.slice(4).trim().slice(0, 50);
      if (!name) continue;
      const { rows } = await db.query(`INSERT INTO tags (name, color) VALUES ($1, (SELECT count(*) FROM tags) % 12)
        ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [name]);
      ids.push(rows[0].id);
    } else if (U.toInt(s)) ids.push(U.toInt(s));
  }
  return [...new Set(ids)];
}

function readProjectForm(body) {
  const f = {
    name: U.str(body.name, 200),
    partner_id: U.toInt(body.partner_id),
    manager_id: U.toInt(body.manager_id),
    stage_id: U.toInt(body.stage_id),
    date_start: U.isDate(body.date_start) ? body.date_start : null,
    date_end: U.isDate(body.date_end) ? body.date_end : null,
    allocated_hours: U.parseHours(body.allocated_hours),
    description: U.str(body.description, 20000),
    task_label: U.str(body.task_label, 40) || 'Tasks',
    color: Math.min(11, Math.max(0, Number.parseInt(body.color, 10) || 0)),
    tags: [].concat(body.tags ?? []),
    allow_timesheets: body.allow_timesheets === '1',
    ratings_enabled: body.ratings_enabled === '1',
    email_alias: U.str(body.email_alias, 60).toLowerCase() || null,
  };
  let error = null;
  if (!f.name) error = 'Give the project a name.';
  else if (f.allocated_hours === null) error = 'Allocated hours must be a number, like 40 or 7:30.';
  else if (f.date_start && f.date_end && f.date_end < f.date_start) error = 'The end date is before the start date.';
  else if (f.email_alias && !/^[a-z0-9][a-z0-9._-]*$/.test(f.email_alias)) error = 'The email alias can only use letters, numbers, dots, dashes and underscores.';
  return { f, error };
}

async function aliasTaken(alias, id) {
  if (!alias) return false;
  const { rows } = await query('SELECT 1 FROM projects WHERE lower(email_alias) = $1 AND id IS DISTINCT FROM $2', [alias, id || null]);
  return rows.length > 0;
}

router.get('/projects', async (req, res) => {
  const view = req.query.view === 'list' ? 'list' : 'kanban';
  const filter = ['my', 'favorites', 'archived', 'followed'].includes(req.query.filter) ? req.query.filter : '';
  const q = U.str(req.query.q, 100);
  const params = [req.user.id];
  const where = [filter === 'archived' ? 'NOT p.active' : 'p.active'];
  if (filter === 'my') where.push('p.manager_id = $1');
  if (filter === 'favorites') where.push('EXISTS (SELECT 1 FROM project_favorites f WHERE f.project_id = p.id AND f.user_id = $1)');
  if (filter === 'followed') where.push(`EXISTS (SELECT 1 FROM tasks t JOIN task_followers x ON x.task_id = t.id WHERE t.project_id = p.id AND x.user_id = $1)`);
  if (q) { params.push(`%${q}%`); where.push(`(p.name ILIKE $2 OR pa.name ILIKE $2 OR mu.name ILIKE $2)`); }
  const { rows: projects } = await query(`${PROJECT_SELECT} WHERE ${where.join(' AND ')}
    ORDER BY (SELECT 1 FROM project_favorites f WHERE f.project_id = p.id AND f.user_id = $1) NULLS LAST, p.sequence, p.name`, params);
  const { rows: stages } = await query('SELECT * FROM project_stages ORDER BY sequence, id');
  res.render('projects/index', { title: 'Projects', projects, stages, view, filter, q });
});

router.post('/projects/sample', async (req, res) => {
  const id = await transaction((db) => sample.loadAll(db, req.user));
  if (!id) { req.flash('error', 'Sample data is already loaded.'); return res.redirect('/projects'); }
  req.flash('ok', 'Sample data loaded: 4 projects, a sample team and a month of timesheets. Remove it any time in Configuration › Settings.');
  res.redirect('/projects');
});

router.get('/projects/new', async (req, res) => {
  const choices = await formChoices();
  res.render('projects/form', {
    title: 'New project', project: { manager_id: req.user.id, task_label: 'Tasks', tags: [], color: 0, stage_id: U.toInt(req.query.stage), allow_timesheets: true }, ...choices, error: null,
  });
});

router.post('/projects', async (req, res) => {
  const { f, error: e1 } = readProjectForm(req.body);
  const error = e1 || (await aliasTaken(f.email_alias) ? `Another project already uses the alias “${f.email_alias}”.` : null);
  if (error) return res.status(400).render('projects/form', { title: 'New project', project: { ...f, tags: [] }, ...(await formChoices()), error });
  const id = await transaction(async (db) => {
    let stageId = f.stage_id;
    if (!stageId) {
      const { rows } = await db.query('SELECT id FROM project_stages ORDER BY sequence, id LIMIT 1');
      stageId = rows[0] ? rows[0].id : null;
    }
    const { rows: [p] } = await db.query(`INSERT INTO projects (name, partner_id, manager_id, stage_id, date_start, date_end, allocated_hours,
        description, task_label, color, allow_timesheets, ratings_enabled, email_alias, sequence)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, (SELECT COALESCE(max(sequence), 0) + 1 FROM projects)) RETURNING id`,
    [f.name, f.partner_id, f.manager_id, stageId, f.date_start, f.date_end, f.allocated_hours, f.description, f.task_label, f.color,
      f.allow_timesheets, f.ratings_enabled, f.email_alias]);
    for (const tid of await resolveTags(db, f.tags)) await db.query('INSERT INTO project_tags VALUES ($1, $2) ON CONFLICT DO NOTHING', [p.id, tid]);
    const defaults = [['To Do', false], ['In Progress', false], ['Done', false], ['Cancelled', true]];
    for (const [i, [name, fold]] of defaults.entries()) {
      await db.query('INSERT INTO task_stages (project_id, name, sequence, fold) VALUES ($1, $2, $3, $4)', [p.id, name, i + 1, fold]);
    }
    await db.query('INSERT INTO project_favorites VALUES ($1, $2) ON CONFLICT DO NOTHING', [p.id, req.user.id]);
    return p.id;
  });
  req.flash('ok', 'Project created with four starter stages. Rename or add stages right on the board.');
  res.redirect(`/projects/${id}/tasks`);
});

router.get('/projects/:id', (req, res) => res.redirect(`/projects/${U.toInt(req.params.id) || 0}/tasks`));

router.get('/projects/:id/edit', async (req, res) => {
  const project = await loadProject(req.params.id, req.user.id);
  if (!project) return res.status(404).render('error', { title: 'Not found', message: 'That project does not exist.' });
  project.tags = project.tags.map((t) => t.id);
  res.render('projects/form', { title: `Edit ${project.name}`, project, ...(await formChoices()), error: null });
});

router.post('/projects/:id', async (req, res) => {
  const project = await loadProject(req.params.id, req.user.id);
  if (!project) return res.status(404).render('error', { title: 'Not found', message: 'That project does not exist.' });
  const { f, error: e1 } = readProjectForm(req.body);
  const error = e1 || (await aliasTaken(f.email_alias, project.id) ? `Another project already uses the alias “${f.email_alias}”.` : null);
  if (error) return res.status(400).render('projects/form', { title: `Edit ${project.name}`, project: { ...project, ...f, tags: [] }, ...(await formChoices()), error });
  await transaction(async (db) => {
    await db.query(`UPDATE projects SET name = $2, partner_id = $3, manager_id = $4, stage_id = COALESCE($5, stage_id), date_start = $6, date_end = $7,
      allocated_hours = $8, description = $9, task_label = $10, color = $11, allow_timesheets = $12, ratings_enabled = $13, email_alias = $14 WHERE id = $1`,
    [project.id, f.name, f.partner_id, f.manager_id, f.stage_id, f.date_start, f.date_end, f.allocated_hours, f.description, f.task_label, f.color,
      f.allow_timesheets, f.ratings_enabled, f.email_alias]);
    await db.query('DELETE FROM project_tags WHERE project_id = $1', [project.id]);
    for (const tid of await resolveTags(db, f.tags)) await db.query('INSERT INTO project_tags VALUES ($1, $2) ON CONFLICT DO NOTHING', [project.id, tid]);
  });
  req.flash('ok', 'Project saved.');
  res.redirect(U.str(req.body.back, 300).startsWith('/') ? req.body.back : '/projects');
});

router.post('/projects/:id/archive', async (req, res) => {
  const { rows } = await query('UPDATE projects SET active = NOT active WHERE id = $1 RETURNING active, name', [U.toInt(req.params.id)]);
  if (rows[0]) req.flash('ok', rows[0].active ? `“${rows[0].name}” restored.` : `“${rows[0].name}” archived. Find it under the Archived filter.`);
  res.redirect('/projects');
});

router.post('/projects/:id/delete', async (req, res) => {
  const project = await loadProject(req.params.id, req.user.id);
  if (!project) return res.redirect('/projects');
  if (req.user.role !== 'admin' && project.manager_id !== req.user.id) {
    req.flash('error', 'Only the project manager or an administrator can delete a project.');
    return res.redirect('/projects');
  }
  await query('DELETE FROM projects WHERE id = $1', [project.id]);
  req.flash('ok', `“${project.name}” and its tasks were deleted.`);
  res.redirect('/projects');
});

router.post('/projects/:id/share', async (req, res) => {
  const id = U.toInt(req.params.id);
  const token = req.body.revoke ? null : crypto.randomBytes(16).toString('hex');
  await query('UPDATE projects SET share_token = $2 WHERE id = $1', [id, token]);
  req.flash('ok', token ? 'Share link created. Anyone with the link can view this project, read-only.' : 'Share link turned off.');
  res.redirect(`/projects/${id}/updates`);
});

router.post('/projects/:id/webform', async (req, res) => {
  const id = U.toInt(req.params.id);
  const token = req.body.revoke ? null : crypto.randomBytes(16).toString('hex');
  await query('UPDATE projects SET form_token = $2 WHERE id = $1', [id, token]);
  req.flash('ok', token ? 'Web form created. Anyone with the link can submit a request, which becomes a task.' : 'Web form turned off.');
  res.redirect(`/projects/${id}/updates#intake`);
});

router.get('/projects/:id/ratings', async (req, res) => {
  const project = await loadProject(req.params.id, req.user.id);
  if (!project) return res.status(404).render('error', { title: 'Not found', message: 'That project does not exist.' });
  const { rows } = await query(`SELECT r.*, t.name AS task_name, pa.name AS partner_name FROM ratings r JOIN tasks t ON t.id = r.task_id
    LEFT JOIN partners pa ON pa.id = r.partner_id WHERE t.project_id = $1 ORDER BY COALESCE(r.rated_at, r.requested_at) DESC`, [project.id]);
  const rated = rows.filter((r) => r.rating);
  const share = (v) => (rated.length ? Math.round((rated.filter((r) => r.rating === v).length / rated.length) * 100) : 0);
  res.render('projects/ratings', { title: `${project.name} · Ratings`, project, rows, rated, pct: { 5: share(5), 3: share(3), 1: share(1) } });
});

// Project updates (status reports) and milestones.
router.get('/projects/:id/updates', async (req, res) => {
  const project = await loadProject(req.params.id, req.user.id);
  if (!project) return res.status(404).render('error', { title: 'Not found', message: 'That project does not exist.' });
  const [updates, milestones, counts] = await Promise.all([
    query(`SELECT pu.*, u.name AS author_name, u.color AS author_color FROM project_updates pu LEFT JOIN users u ON u.id = pu.author_id
      WHERE pu.project_id = $1 ORDER BY pu.date DESC, pu.id DESC`, [project.id]),
    query(`SELECT m.*, (SELECT count(*) FROM tasks t WHERE t.milestone_id = m.id) AS tasks,
      (SELECT count(*) FROM tasks t WHERE t.milestone_id = m.id AND t.state IN ('done', 'cancelled')) AS closed
      FROM milestones m WHERE m.project_id = $1 ORDER BY m.deadline NULLS LAST, m.id`, [project.id]),
    query(`SELECT state, count(*) AS n, COALESCE(sum(allocated_hours), 0) AS hours FROM tasks WHERE project_id = $1 GROUP BY state`, [project.id]),
  ]);
  const byState = Object.fromEntries(counts.rows.map((r) => [r.state, r]));
  const total = counts.rows.reduce((s, r) => s + r.n, 0);
  const closed = (byState.done?.n || 0) + (byState.cancelled?.n || 0);
  const host = `${req.protocol}://${req.get('host')}`;
  const shareUrl = project.share_token ? `${host}/share/${project.share_token}` : null;
  const formUrl = project.form_token ? `${host}/f/${project.form_token}` : null;
  res.render('projects/updates', {
    title: `${project.name} · Updates`, project, updates: updates.rows, milestones: milestones.rows, byState, total, closed, shareUrl,
    suggested: total ? Math.round((closed / total) * 100) : 0, formUrl,
    emailAddress: project.email_alias ? `${project.email_alias}@${req.settings.email_domain || 'your-mail-domain'}` : null,
  });
});

router.post('/projects/:id/updates', async (req, res) => {
  const id = U.toInt(req.params.id);
  const name = U.str(req.body.name, 200);
  const status = U.PROJECT_STATUS[req.body.status] ? req.body.status : null;
  const progress = Math.min(100, Math.max(0, Number.parseInt(req.body.progress, 10) || 0));
  if (!name || !status) {
    req.flash('error', 'An update needs a title and a status.');
    return res.redirect(`/projects/${id}/updates`);
  }
  await transaction(async (db) => {
    await db.query('INSERT INTO project_updates (project_id, author_id, name, status, progress, description) VALUES ($1, $2, $3, $4, $5, $6)',
      [id, req.user.id, name, status, progress, U.str(req.body.description, 20000)]);
    await db.query('UPDATE projects SET status = $2 WHERE id = $1', [id, status]);
  });
  req.flash('ok', 'Update posted. The project status now shows on its card.');
  res.redirect(`/projects/${id}/updates`);
});

router.post('/projects/:id/updates/:uid/delete', async (req, res) => {
  await query('DELETE FROM project_updates WHERE id = $1 AND project_id = $2', [U.toInt(req.params.uid), U.toInt(req.params.id)]);
  res.redirect(`/projects/${U.toInt(req.params.id)}/updates`);
});

router.post('/projects/:id/milestones', async (req, res) => {
  const id = U.toInt(req.params.id);
  const name = U.str(req.body.name, 200);
  if (name) {
    await query('INSERT INTO milestones (project_id, name, deadline) VALUES ($1, $2, $3)', [id, name, U.isDate(req.body.deadline) ? req.body.deadline : null]);
  } else req.flash('error', 'Give the milestone a name.');
  res.redirect(U.str(req.body.back, 300).startsWith('/') ? req.body.back : `/projects/${id}/updates`);
});

router.post('/milestones/:mid', async (req, res) => {
  const { rows: [m] } = await query('SELECT * FROM milestones WHERE id = $1', [U.toInt(req.params.mid)]);
  if (!m) return res.redirect('/projects');
  if (req.body.action === 'delete') await query('DELETE FROM milestones WHERE id = $1', [m.id]);
  else if (req.body.action === 'toggle') await query('UPDATE milestones SET reached = NOT reached, reached_at = CASE WHEN reached THEN NULL ELSE now() END WHERE id = $1', [m.id]);
  else {
    const name = U.str(req.body.name, 200);
    if (name) await query('UPDATE milestones SET name = $2, deadline = $3 WHERE id = $1', [m.id, name, U.isDate(req.body.deadline) ? req.body.deadline : null]);
  }
  res.redirect(`/projects/${m.project_id}/updates`);
});

module.exports = router;
module.exports.loadProject = loadProject;
module.exports.resolveTags = resolveTags;
