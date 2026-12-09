const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { str } = require('../util');

const router = express.Router();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function hasUsers() {
  const { rows } = await query('SELECT EXISTS (SELECT 1 FROM users) AS any');
  return rows[0].any;
}

function safeNext(n) {
  return typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/projects';
}

router.get('/setup', async (req, res) => {
  if (await hasUsers()) return res.redirect('/login');
  res.render('setup', { title: 'Set up', needToken: Boolean(process.env.SETUP_TOKEN), form: {}, error: null });
});

router.post('/setup', async (req, res) => {
  if (await hasUsers()) return res.redirect('/login');
  const form = { name: str(req.body.name, 100), email: str(req.body.email, 200).toLowerCase(), company: str(req.body.company, 100) };
  const password = String(req.body.password || '');
  const token = String(req.body.token || '');
  let error = null;
  const expected = process.env.SETUP_TOKEN;
  if (expected && (token.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected)))) error = 'The setup token is not right.';
  else if (!form.name) error = 'Enter your name.';
  else if (!EMAIL.test(form.email)) error = 'Enter a valid email address.';
  else if (password.length < 8) error = 'The password needs at least 8 characters.';
  if (error) return res.status(400).render('setup', { title: 'Set up', needToken: Boolean(expected), form, error });
  const hash = await bcrypt.hash(password, 10);
  const { rows } = await query("INSERT INTO users (name, email, password_hash, role, color) VALUES ($1, $2, $3, 'admin', 5) RETURNING id", [form.name, form.email, hash]);
  if (form.company) await query('UPDATE settings SET app_name = $1 WHERE id = 1', [form.company]);
  req.session.regenerate((err) => {
    if (err) throw err;
    req.session.userId = rows[0].id;
    req.session.flash = [{ type: 'ok', msg: 'Welcome! You are the administrator. Add your team under Configuration › Users.' }];
    res.redirect('/projects');
  });
});

router.get('/login', (req, res) => {
  if (req.user) return res.redirect(safeNext(req.query.next));
  res.render('login', { title: 'Sign in', email: '', next: safeNext(req.query.next), error: null });
});

router.post('/login', async (req, res) => {
  const email = str(req.body.email, 200).toLowerCase();
  const next = safeNext(req.body.next);
  const { rows } = await query('SELECT id, password_hash FROM users WHERE email = $1 AND active', [email]);
  const ok = rows[0] && await bcrypt.compare(String(req.body.password || ''), rows[0].password_hash);
  if (!ok) return res.status(401).render('login', { title: 'Sign in', email, next, error: 'Wrong email or password.' });
  req.session.regenerate((err) => {
    if (err) throw err;
    req.session.userId = rows[0].id;
    res.redirect(next);
  });
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

router.get('/account', (req, res) => {
  if (!req.user) return res.redirect('/login');
  res.render('account', { title: 'My account', error: null });
});

router.post('/account', async (req, res) => {
  if (!req.user) return res.redirect('/login');
  const name = str(req.body.name, 100);
  const current = String(req.body.current || '');
  const pw = String(req.body.password || '');
  if (!name) return res.status(400).render('account', { title: 'My account', error: 'Enter your name.' });
  await query('UPDATE users SET name = $1 WHERE id = $2', [name, req.user.id]);
  if (pw) {
    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!await bcrypt.compare(current, rows[0].password_hash)) return res.status(400).render('account', { title: 'My account', error: 'Your current password is not right.' });
    if (pw.length < 8) return res.status(400).render('account', { title: 'My account', error: 'The new password needs at least 8 characters.' });
    await query('UPDATE users SET password_hash = $1 WHERE id = $2', [await bcrypt.hash(pw, 10), req.user.id]);
  }
  req.flash('ok', 'Saved.');
  res.redirect('/account');
});

module.exports = router;
