const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { requireRole } = require('../middleware');
const { toInt, str, parseMoney } = require('../util');

const router = express.Router();
router.use('/admin', requireRole('admin'));

const ROLES = ['employee', 'manager', 'admin'];
const isEmail = (s) => /^\S+@\S+\.\S+$/.test(s);

// ---------- Users ----------

async function managers(excludeId) {
  const { rows } = await query(
    "SELECT id, name FROM users WHERE active AND role IN ('manager', 'admin') AND id <> $1 ORDER BY name",
    [excludeId || 0],
  );
  return rows;
}

router.get('/admin/users', async (req, res) => {
  const { rows } = await query(
    `SELECT u.*, m.name AS manager_name FROM users u LEFT JOIN users m ON m.id = u.manager_id
     ORDER BY u.active DESC, u.name`,
  );
  res.render('admin_users', { title: 'People', users: rows });
});

router.get('/admin/users/new', async (req, res) => {
  res.render('admin_user_form', {
    title: 'Add person', u: { role: 'employee', active: true }, managers: await managers(), ROLES, errors: [],
  });
});

router.get('/admin/users/:id', async (req, res) => {
  const { rows } = await query('SELECT * FROM users WHERE id = $1', [toInt(req.params.id)]);
  if (!rows[0]) return res.redirect('/admin/users');
  res.render('admin_user_form', {
    title: `Edit ${rows[0].name}`, u: rows[0], managers: await managers(rows[0].id), ROLES, errors: [],
  });
});

async function saveUser(req, res, id) {
  const b = req.body;
  const u = {
    id,
    name: str(b.name, 200),
    email: str(b.email, 200).toLowerCase(),
    role: ROLES.includes(b.role) ? b.role : 'employee',
    manager_id: toInt(b.manager_id),
    active: id ? b.active === 'on' : true,
  };
  const password = typeof b.password === 'string' ? b.password : '';
  const errors = [];
  if (!u.name) errors.push('Name is required.');
  if (!isEmail(u.email)) errors.push('Enter a valid email.');
  if (!id && password.length < 8) errors.push('Set a starting password of at least 8 characters.');
  if (id && password && password.length < 8) errors.push('New password must be at least 8 characters.');
  if (id && id === req.user.id && (u.role !== 'admin' || !u.active)) errors.push('You cannot remove your own admin access or deactivate yourself.');
  if (u.manager_id && u.manager_id === id) errors.push('A person cannot be their own manager.');
  const dupe = await query('SELECT 1 FROM users WHERE email = $1 AND id <> $2', [u.email, id || 0]);
  if (dupe.rows[0]) errors.push('Another person already uses that email.');
  if (errors.length) {
    return res.status(400).render('admin_user_form', {
      title: id ? 'Edit person' : 'Add person', u, managers: await managers(id), ROLES, errors,
    });
  }
  const hash = password ? await bcrypt.hash(password, 12) : null;
  if (id) {
    await query(
      `UPDATE users SET name=$1, email=$2, role=$3, manager_id=$4, active=$5,
         password_hash = COALESCE($6, password_hash) WHERE id = $7`,
      [u.name, u.email, u.role, u.manager_id, u.active, hash, id],
    );
  } else {
    await query(
      'INSERT INTO users (name, email, role, manager_id, password_hash) VALUES ($1,$2,$3,$4,$5)',
      [u.name, u.email, u.role, u.manager_id, hash],
    );
  }
  req.flash('success', `${u.name} saved.`);
  res.redirect('/admin/users');
}

router.post('/admin/users', (req, res) => saveUser(req, res, null));
router.post('/admin/users/:id', (req, res) => saveUser(req, res, toInt(req.params.id)));

// ---------- Clients & projects ----------

router.get('/admin/projects', async (req, res) => {
  const [clients, projects] = await Promise.all([
    query('SELECT * FROM clients ORDER BY active DESC, name'),
    query(
      `SELECT p.*, c.name AS client_name,
         (SELECT COALESCE(sum(hours), 0) FROM time_entries e WHERE e.project_id = p.id) AS hours
       FROM projects p LEFT JOIN clients c ON c.id = p.client_id
       ORDER BY p.active DESC, c.name NULLS FIRST, p.name`,
    ),
  ]);
  res.render('admin_projects', { title: 'Clients & projects', clients: clients.rows, projects: projects.rows });
});

function readClient(b, existing) {
  return {
    name: str(b.name, 200),
    contact_name: str(b.contact_name, 200) || null,
    email: str(b.email, 200) || null,
    address: str(b.address) || null,
    tax_id: str(b.tax_id, 100) || null,
    active: existing ? b.active === 'on' : true,
  };
}

async function clientErrors(c, id) {
  const errors = [];
  if (!c.name) errors.push('Client name is required.');
  if (c.email && !isEmail(c.email)) errors.push('Client email is not valid.');
  const dupe = await query('SELECT 1 FROM clients WHERE lower(name) = lower($1) AND id <> $2', [c.name, id || 0]);
  if (dupe.rows[0]) errors.push('A client with that name already exists.');
  return errors;
}

router.post('/admin/clients', async (req, res) => {
  const c = readClient(req.body, false);
  const errors = await clientErrors(c);
  if (errors.length) errors.forEach((e) => req.flash('error', e));
  else {
    await query('INSERT INTO clients (name, contact_name, email, address, tax_id) VALUES ($1,$2,$3,$4,$5)',
      [c.name, c.contact_name, c.email, c.address, c.tax_id]);
    req.flash('success', `Client ${c.name} added.`);
  }
  res.redirect('/admin/projects');
});

router.get('/admin/clients/:id', async (req, res) => {
  const { rows } = await query('SELECT * FROM clients WHERE id = $1', [toInt(req.params.id)]);
  if (!rows[0]) return res.redirect('/admin/projects');
  res.render('admin_client_form', { title: `Edit ${rows[0].name}`, c: rows[0], errors: [] });
});

router.post('/admin/clients/:id', async (req, res) => {
  const id = toInt(req.params.id);
  const c = { id, ...readClient(req.body, true) };
  const errors = await clientErrors(c, id);
  if (errors.length) return res.status(400).render('admin_client_form', { title: 'Edit client', c, errors });
  await query(
    'UPDATE clients SET name=$1, contact_name=$2, email=$3, address=$4, tax_id=$5, active=$6 WHERE id=$7',
    [c.name, c.contact_name, c.email, c.address, c.tax_id, c.active, id],
  );
  req.flash('success', `${c.name} saved.`);
  res.redirect('/admin/projects');
});

function readProject(b, existing) {
  const rate = parseMoney(b.hourly_rate);
  return {
    name: str(b.name, 200),
    code: str(b.code, 50) || null,
    client_id: toInt(b.client_id),
    billable: b.billable === 'on',
    hourly_rate: rate,
    active: existing ? b.active === 'on' : true,
  };
}

function projectErrors(p) {
  const errors = [];
  if (!p.name) errors.push('Project name is required.');
  if (Number.isNaN(p.hourly_rate)) errors.push('Hourly rate must be a number like 85 or 85.50.');
  return errors;
}

router.post('/admin/projects', async (req, res) => {
  const p = readProject(req.body, false);
  const errors = projectErrors(p);
  if (errors.length) errors.forEach((e) => req.flash('error', e));
  else {
    await query('INSERT INTO projects (name, code, client_id, billable, hourly_rate) VALUES ($1,$2,$3,$4,$5)',
      [p.name, p.code, p.client_id, p.billable, p.hourly_rate]);
    req.flash('success', `Project ${p.name} added.`);
  }
  res.redirect('/admin/projects');
});

router.get('/admin/projects/:id', async (req, res) => {
  const [{ rows }, clients] = await Promise.all([
    query('SELECT * FROM projects WHERE id = $1', [toInt(req.params.id)]),
    query('SELECT id, name FROM clients ORDER BY name'),
  ]);
  if (!rows[0]) return res.redirect('/admin/projects');
  res.render('admin_project_form', { title: `Edit ${rows[0].name}`, p: rows[0], clients: clients.rows, errors: [] });
});

router.post('/admin/projects/:id', async (req, res) => {
  const id = toInt(req.params.id);
  const p = { id, ...readProject(req.body, true) };
  const errors = projectErrors(p);
  if (errors.length) {
    const clients = await query('SELECT id, name FROM clients ORDER BY name');
    return res.status(400).render('admin_project_form', { title: 'Edit project', p, clients: clients.rows, errors });
  }
  await query(
    'UPDATE projects SET name=$1, code=$2, client_id=$3, billable=$4, hourly_rate=$5, active=$6 WHERE id=$7',
    [p.name, p.code, p.client_id, p.billable, p.hourly_rate, p.active, id],
  );
  req.flash('success', `${p.name} saved.`);
  res.redirect('/admin/projects');
});

module.exports = router;
