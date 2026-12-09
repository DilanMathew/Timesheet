// Configuration: settings, project stages, tags, activity types, customers, users.
const express = require('express');
const bcrypt = require('bcryptjs');
const { query, transaction } = require('../db');
const U = require('../util');
const { requireAdmin } = require('../middleware');

const router = express.Router();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function done(req, res, to, msg, type = 'ok') {
  if (msg) req.flash(type, msg);
  res.redirect(`/config/${to}`);
}

// Customers can be managed by everyone; the rest is admin-only.
router.get('/customers', async (req, res) => {
  const { rows } = await query(`SELECT pa.*, (SELECT count(*) FROM projects p WHERE p.partner_id = pa.id) AS projects
    FROM partners pa ORDER BY pa.name`);
  res.render('config/customers', { title: 'Customers', rows, edit: U.toInt(req.query.edit) });
});

router.post('/customers', async (req, res) => {
  const f = { name: U.str(req.body.name, 200), email: U.str(req.body.email, 200), phone: U.str(req.body.phone, 50), address: U.str(req.body.address, 1000) };
  if (!f.name) return done(req, res, 'customers', 'Give the customer a name.', 'error');
  const id = U.toInt(req.body.id);
  if (id) await query('UPDATE partners SET name = $2, email = $3, phone = $4, address = $5 WHERE id = $1', [id, f.name, f.email, f.phone, f.address]);
  else await query('INSERT INTO partners (name, email, phone, address) VALUES ($1, $2, $3, $4)', [f.name, f.email, f.phone, f.address]);
  const back = U.str(req.body.back, 300);
  if (back.startsWith('/')) return res.redirect(back);
  done(req, res, 'customers', id ? 'Customer saved.' : `Customer “${f.name}” added.`);
});

router.post('/customers/:id/delete', async (req, res) => {
  await query('DELETE FROM partners WHERE id = $1', [U.toInt(req.params.id)]);
  done(req, res, 'customers', 'Customer deleted. Projects and tasks that had it now show no customer.');
});

router.use(requireAdmin);

router.get('/settings', async (req, res, next) => {
  res.locals.hasSample = await require('../services/sample').exists({ query });
  next();
}, (req, res) => {
  const host = `${req.protocol}://${req.get('host')}`;
  res.render('config/settings', {
    title: 'Settings', hasSample: res.locals.hasSample, smtp: require('../services/mail').configured(), inboundToken: Boolean(process.env.INBOUND_EMAIL_TOKEN), inboundUrl: `${host}/inbound/email?token=…`,
  });
});

router.post('/settings', async (req, res) => {
  const on = (k) => req.body[k] === 'on' || req.body[k] === '1';
  const mins = (k, d) => Math.min(240, Math.max(0, Number.parseInt(req.body[k], 10) || d));
  await query(`UPDATE settings SET app_name = $1, feat_project_stages = $2, feat_milestones = $3, feat_dependencies = $4, feat_recurring = $5,
      feat_timesheets = $6, feat_ratings = $7, feat_leaderboard = $8, timer_rounding = $9, timer_minimum = $10, email_domain = $11 WHERE id = 1`,
  [U.str(req.body.app_name, 60) || 'WorkDesk', on('feat_project_stages'), on('feat_milestones'), on('feat_dependencies'), on('feat_recurring'),
    on('feat_timesheets'), on('feat_ratings'), on('feat_leaderboard'), Math.max(1, mins('timer_rounding', 15)), mins('timer_minimum', 0),
    U.str(req.body.email_domain, 200).replace(/^@/, '').toLowerCase() || null]);
  done(req, res, 'settings', 'Settings saved.');
});

router.post('/sample/remove', async (req, res) => {
  const n = await transaction((db) => require('../services/sample').removeAll(db));
  done(req, res, 'settings', n ? 'Sample data removed. Your own projects, people and settings were not touched.' : 'There was no sample data to remove.');
});

router.get('/project-stages', async (req, res) => {
  const { rows } = await query(`SELECT s.*, (SELECT count(*) FROM projects p WHERE p.stage_id = s.id) AS projects
    FROM project_stages s ORDER BY s.sequence, s.id`);
  res.render('config/project-stages', { title: 'Project stages', rows });
});

router.post('/project-stages', async (req, res) => {
  const name = U.str(req.body.name, 100);
  if (!name) return done(req, res, 'project-stages', 'Give the stage a name.', 'error');
  const id = U.toInt(req.body.id);
  const fold = req.body.fold === 'on';
  const seq = Number.parseInt(req.body.sequence, 10);
  if (id) await query('UPDATE project_stages SET name = $2, fold = $3, sequence = COALESCE($4, sequence) WHERE id = $1', [id, name, fold, Number.isInteger(seq) ? seq : null]);
  else await query('INSERT INTO project_stages (name, fold, sequence) VALUES ($1, $2, (SELECT COALESCE(max(sequence), 0) + 1 FROM project_stages))', [name, fold]);
  done(req, res, 'project-stages', 'Stage saved.');
});

router.post('/project-stages/:id/delete', async (req, res) => {
  await query('DELETE FROM project_stages WHERE id = $1', [U.toInt(req.params.id)]);
  done(req, res, 'project-stages', 'Stage deleted.');
});

router.get('/tags', async (req, res) => {
  const { rows } = await query(`SELECT g.*, (SELECT count(*) FROM task_tags tt WHERE tt.tag_id = g.id) AS tasks FROM tags g ORDER BY g.name`);
  res.render('config/tags', { title: 'Tags', rows });
});

router.post('/tags', async (req, res) => {
  const name = U.str(req.body.name, 50);
  if (!name) return done(req, res, 'tags', 'Give the tag a name.', 'error');
  const id = U.toInt(req.body.id);
  const color = Math.min(11, Math.max(0, Number.parseInt(req.body.color, 10) || 0));
  try {
    if (id) await query('UPDATE tags SET name = $2, color = $3 WHERE id = $1', [id, name, color]);
    else await query('INSERT INTO tags (name, color) VALUES ($1, $2)', [name, color]);
  } catch (e) {
    if (e.code === '23505') return done(req, res, 'tags', `A tag called “${name}” already exists.`, 'error');
    throw e;
  }
  done(req, res, 'tags', 'Tag saved.');
});

router.post('/tags/:id/delete', async (req, res) => {
  await query('DELETE FROM tags WHERE id = $1', [U.toInt(req.params.id)]);
  done(req, res, 'tags', 'Tag deleted.');
});

router.get('/activity-types', async (req, res) => {
  const { rows } = await query(`SELECT at.*, (SELECT count(*) FROM activities a WHERE a.type_id = at.id) AS used FROM activity_types at ORDER BY at.id`);
  res.render('config/activity-types', { title: 'Activity types', rows });
});

router.post('/activity-types', async (req, res) => {
  const name = U.str(req.body.name, 60);
  if (!name) return done(req, res, 'activity-types', 'Give the type a name.', 'error');
  const id = U.toInt(req.body.id);
  const icon = ['todo', 'call', 'email', 'meeting', 'upload'].includes(req.body.icon) ? req.body.icon : 'todo';
  const days = Math.min(365, Math.max(0, Number.parseInt(req.body.default_days, 10) || 0));
  try {
    if (id) await query('UPDATE activity_types SET name = $2, icon = $3, default_days = $4 WHERE id = $1', [id, name, icon, days]);
    else await query('INSERT INTO activity_types (name, icon, default_days) VALUES ($1, $2, $3)', [name, icon, days]);
  } catch (e) {
    if (e.code === '23505') return done(req, res, 'activity-types', `“${name}” already exists.`, 'error');
    throw e;
  }
  done(req, res, 'activity-types', 'Activity type saved.');
});

router.post('/activity-types/:id/delete', async (req, res) => {
  const { rows: [r] } = await query('SELECT count(*) AS n FROM activities WHERE type_id = $1', [U.toInt(req.params.id)]);
  if (r.n > 0) return done(req, res, 'activity-types', 'This type is used by activities, so it cannot be deleted.', 'error');
  await query('DELETE FROM activity_types WHERE id = $1', [U.toInt(req.params.id)]);
  done(req, res, 'activity-types', 'Activity type deleted.');
});

router.get('/users', async (req, res) => {
  const { rows } = await query(`SELECT u.id, u.name, u.email, u.role, u.color, u.active, u.hours_target, u.is_sample,
    (SELECT count(*) FROM task_assignees ta JOIN tasks t ON t.id = ta.task_id WHERE ta.user_id = u.id AND t.state NOT IN ('done', 'cancelled')) AS open_tasks
    FROM users u ORDER BY u.active DESC, u.name`);
  res.render('config/users', { title: 'Users', rows, edit: U.toInt(req.query.edit) });
});

router.post('/users', async (req, res) => {
  const id = U.toInt(req.body.id);
  const name = U.str(req.body.name, 100);
  const email = U.str(req.body.email, 200).toLowerCase();
  const role = req.body.role === 'admin' ? 'admin' : 'user';
  const pw = String(req.body.password || '');
  const target = Math.min(744, Math.max(0, Number(req.body.hours_target) || 0)) || 160;
  if (!name || !EMAIL.test(email)) return done(req, res, 'users', 'Enter a name and a valid email address.', 'error');
  if ((!id || pw) && pw.length < 8) return done(req, res, 'users', 'The password needs at least 8 characters.', 'error');
  if (id === req.user.id && role !== 'admin') return done(req, res, 'users', 'You cannot remove your own administrator role.', 'error');
  try {
    if (id) {
      await query('UPDATE users SET name = $2, email = $3, role = $4, hours_target = $5 WHERE id = $1', [id, name, email, role, target]);
      if (pw) await query('UPDATE users SET password_hash = $2 WHERE id = $1', [id, await bcrypt.hash(pw, 10)]);
    } else {
      await query('INSERT INTO users (name, email, password_hash, role, color, hours_target) VALUES ($1, $2, $3, $4, (SELECT count(*) FROM users) % 12, $5)',
        [name, email, await bcrypt.hash(pw, 10), role, target]);
    }
  } catch (e) {
    if (e.code === '23505') return done(req, res, 'users', `Someone already uses ${email}.`, 'error');
    throw e;
  }
  done(req, res, 'users', id ? 'User saved.' : `${name} can now sign in with ${email}.`);
});

router.post('/users/:id/toggle', async (req, res) => {
  const id = U.toInt(req.params.id);
  if (id === req.user.id) return done(req, res, 'users', 'You cannot deactivate yourself.', 'error');
  await query('UPDATE users SET active = NOT active WHERE id = $1', [id]);
  done(req, res, 'users', 'User updated.');
});

// ---------- Automation rules ----------
const AUTO = require('../services/automation');

async function autoChoices() {
  const [projects, users, tags, types] = await Promise.all([
    query('SELECT id, name FROM projects WHERE active ORDER BY name'),
    query('SELECT id, name FROM users WHERE active ORDER BY name'),
    query('SELECT id, name FROM tags ORDER BY name'),
    query('SELECT id, name FROM activity_types ORDER BY id'),
  ]);
  const map = (r) => Object.fromEntries(r.rows.map((x) => [x.id, x.name]));
  return { projects: projects.rows, users: users.rows, tags: tags.rows, types: types.rows, names: { users: map(users), tags: map(tags), types: map(types) } };
}

router.get('/automations', async (req, res) => {
  const { rows } = await query('SELECT a.*, p.name AS project_name FROM automations a LEFT JOIN projects p ON p.id = a.project_id ORDER BY a.id');
  const c = await autoChoices();
  const edit = rows.find((r) => r.id === U.toInt(req.query.edit)) || null;
  res.render('config/automations', { title: 'Automation rules', rows, edit, ...c, TRIGGERS: AUTO.TRIGGERS, ACTIONS: AUTO.ACTIONS, describe: AUTO.describe });
});

router.post('/automations', async (req, res) => {
  const b = req.body;
  const name = U.str(b.name, 120);
  const trigger = AUTO.TRIGGERS[b.trigger] ? b.trigger : null;
  const action = AUTO.ACTIONS[b.action] ? b.action : null;
  const value = trigger === 'stage' ? U.str(b.trigger_stage, 100) : trigger === 'state' ? (U.STATES[b.trigger_state] ? b.trigger_state : '') : trigger === 'tag' ? String(U.toInt(b.trigger_tag) || '') : null;
  const params = {
    set_state: { state: U.STATES[b.p_state] ? b.p_state : 'done' },
    set_stage: { stage: U.str(b.p_stage, 100) },
    assign: { user_id: U.toInt(b.p_user) },
    add_tag: { tag_id: U.toInt(b.p_tag) },
    star: {},
    deadline: { days: Math.max(0, Number.parseInt(b.p_days, 10) || 0) },
    activity: { type_id: U.toInt(b.p_type), days: Math.max(0, Number.parseInt(b.p_days, 10) || 0), summary: U.str(b.p_summary, 200), user_id: U.toInt(b.p_user) },
    note: { text: U.str(b.p_text, 2000) },
    request_rating: {},
  }[action];
  let error = null;
  if (!name) error = 'Give the rule a name.';
  else if (!trigger || !action) error = 'Choose a trigger and an action.';
  else if (trigger !== 'created' && !value) error = 'Fill in which stage, status or tag starts the rule.';
  else if ((action === 'set_stage' && !params.stage) || (action === 'assign' && !params.user_id) || (action === 'add_tag' && !params.tag_id)
    || (action === 'activity' && !params.type_id) || (action === 'note' && !params.text)) error = 'Fill in the details of the action.';
  if (error) return done(req, res, `automations${U.toInt(b.id) ? `?edit=${U.toInt(b.id)}` : ''}`, error, 'error');
  const id = U.toInt(b.id);
  const vals = [name, U.toInt(b.project_id), trigger, value, action, JSON.stringify(params), b.active === '1'];
  if (id) await query('UPDATE automations SET name = $2, project_id = $3, trigger = $4, trigger_value = $5, action = $6, params = $7, active = $8 WHERE id = $1', [id, ...vals]);
  else await query('INSERT INTO automations (name, project_id, trigger, trigger_value, action, params, active) VALUES ($1, $2, $3, $4, $5, $6, $7)', vals);
  done(req, res, 'automations', 'Rule saved.');
});

router.post('/automations/:id/toggle', async (req, res) => {
  await query('UPDATE automations SET active = NOT active WHERE id = $1', [U.toInt(req.params.id)]);
  done(req, res, 'automations');
});

router.post('/automations/:id/delete', async (req, res) => {
  await query('DELETE FROM automations WHERE id = $1', [U.toInt(req.params.id)]);
  done(req, res, 'automations', 'Rule deleted.');
});

module.exports = router;
