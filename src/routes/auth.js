const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { requireLogin } = require('../middleware');
const { str } = require('../util');
const { DEMO_ACCOUNTS } = require('../seed-demo');

const demoMode = () => process.env.DEMO_MODE === '1';

const router = express.Router();
router.use((req, res, next) => {
  res.locals.demoAccounts = demoMode() ? DEMO_ACCOUNTS : [];
  next();
});

// Simple in-memory login throttle: 10 failures per IP+email per 15 minutes.
const failures = new Map();
const WINDOW = 15 * 60 * 1000;
function throttled(key) {
  const f = failures.get(key);
  return f && f.count >= 10 && Date.now() - f.first < WINDOW;
}
function recordFailure(key) {
  const f = failures.get(key);
  if (!f || Date.now() - f.first > WINDOW) failures.set(key, { count: 1, first: Date.now() });
  else f.count += 1;
}

function safeNext(n) {
  return typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/';
}

async function userCount() {
  const { rows } = await query('SELECT count(*)::int AS n FROM users');
  return rows[0].n;
}

function logIn(req, userId) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.userId = userId;
      req.session.save((e) => (e ? reject(e) : resolve()));
    });
  });
}

router.get('/', requireLogin, (req, res) => res.redirect('/week'));

router.get('/login', async (req, res) => {
  if (req.user) return res.redirect('/');
  if ((await userCount()) === 0) return res.redirect('/setup');
  res.render('login', { title: 'Sign in', email: '', next: safeNext(req.query.next), error: null });
});

// Demo mode only: sign in as one of the sample accounts with one click.
router.post('/demo-login', async (req, res) => {
  const account = demoMode() && DEMO_ACCOUNTS.find((a) => a.email === req.body.email);
  if (!account) return res.redirect('/login');
  const { rows } = await query('SELECT id FROM users WHERE email = $1 AND active', [account.email]);
  if (!rows[0]) return res.redirect('/login');
  await logIn(req, rows[0].id);
  res.redirect(account.label === 'Admin' ? '/billing' : account.label === 'Manager' ? '/approvals' : '/week');
});

router.post('/login', async (req, res) => {
  const email = str(req.body.email, 200).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const next = safeNext(req.body.next);
  const key = `${req.ip}|${email}`;
  const fail = (error) => res.status(401).render('login', { title: 'Sign in', email, next, error });

  if (throttled(key)) return fail('Too many attempts. Wait 15 minutes and try again.');
  const { rows } = await query('SELECT id, password_hash FROM users WHERE email = $1 AND active', [email]);
  const ok = rows[0] && (await bcrypt.compare(password, rows[0].password_hash));
  if (!ok) {
    recordFailure(key);
    return fail('Email or password is incorrect.');
  }
  failures.delete(key);
  await logIn(req, rows[0].id);
  res.redirect(next);
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

// First-run: create the first admin account. Disabled once any user exists.
router.get('/setup', async (req, res) => {
  if ((await userCount()) > 0) return res.redirect('/login');
  res.render('setup', { title: 'Set up', error: null, values: {}, needsToken: !!process.env.SETUP_TOKEN });
});

router.post('/setup', async (req, res) => {
  if ((await userCount()) > 0) return res.redirect('/login');
  const values = { name: str(req.body.name, 200), email: str(req.body.email, 200).toLowerCase() };
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const render = (error) => res.status(400).render('setup', { title: 'Set up', error, values, needsToken: !!process.env.SETUP_TOKEN });

  if (process.env.SETUP_TOKEN && req.body.token !== process.env.SETUP_TOKEN) return render('Setup token is incorrect.');
  if (!values.name || !/^\S+@\S+\.\S+$/.test(values.email)) return render('Enter your name and a valid email.');
  if (password.length < 8) return render('Password must be at least 8 characters.');

  const hash = await bcrypt.hash(password, 12);
  const { rows } = await query(
    `INSERT INTO users (name, email, password_hash, role)
     SELECT $1, $2, $3, 'admin' WHERE NOT EXISTS (SELECT 1 FROM users)
     RETURNING id`,
    [values.name, values.email, hash],
  );
  if (!rows[0]) return res.redirect('/login');
  await logIn(req, rows[0].id);
  req.flash('success', 'Welcome! Next: add your clients and projects, then your team.');
  res.redirect('/admin/projects');
});

router.get('/account', requireLogin, (req, res) => {
  res.render('account', { title: 'My account' });
});

router.post('/account/password', requireLogin, async (req, res) => {
  const { current, password, confirm } = req.body;
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (typeof current !== 'string' || !(await bcrypt.compare(current, rows[0].password_hash))) {
    req.flash('error', 'Current password is incorrect.');
  } else if (typeof password !== 'string' || password.length < 8) {
    req.flash('error', 'New password must be at least 8 characters.');
  } else if (password !== confirm) {
    req.flash('error', 'New passwords do not match.');
  } else {
    await query('UPDATE users SET password_hash = $1 WHERE id = $2', [await bcrypt.hash(password, 12), req.user.id]);
    req.flash('success', 'Password changed.');
  }
  res.redirect('/account');
});

module.exports = router;
