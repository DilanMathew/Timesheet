const crypto = require('crypto');
const { query } = require('./db');

async function loadUser(req, res, next) {
  req.user = null;
  if (req.session.userId) {
    const { rows } = await query('SELECT id, name, email, role, color, hours_target FROM users WHERE id = $1 AND active', [req.session.userId]);
    if (rows[0]) req.user = rows[0];
    else delete req.session.userId;
  }
  res.locals.user = req.user;
  next();
}

async function loadSettings(req, res, next) {
  const { rows } = await query('SELECT * FROM settings WHERE id = 1');
  req.settings = rows[0];
  res.locals.settings = rows[0];
  next();
}

function flash(req, res, next) {
  res.locals.flash = req.session.flash || [];
  delete req.session.flash;
  req.flash = (type, msg) => { (req.session.flash ||= []).push({ type, msg }); };
  next();
}

// Synchronizer token for forms; JSON calls send it in the X-CSRF-Token header.
function csrf(req, res, next) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  // Inbound email webhooks authenticate with their own token instead.
  if (req.method !== 'GET' && req.method !== 'HEAD' && !req.path.startsWith('/inbound/')) {
    const sent = (req.body && req.body._csrf) || req.get('x-csrf-token');
    const ok = typeof sent === 'string' && sent.length === req.session.csrf.length
      && crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(req.session.csrf));
    if (!ok) {
      if (req.is('json')) return res.status(403).json({ error: 'Session expired. Reload the page.' });
      return res.status(403).render('error', { title: 'Form expired', message: 'Your session expired or the form was out of date. Go back, reload the page and try again.' });
    }
  }
  next();
}

function requireLogin(req, res, next) {
  if (!req.user) {
    if (req.is('json')) return res.status(401).json({ error: 'Signed out' });
    return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) return res.redirect('/login');
  if (req.user.role !== 'admin') return res.status(403).render('error', { title: 'Not allowed', message: 'Only administrators can open this page.' });
  next();
}

module.exports = { loadUser, loadSettings, flash, csrf, requireLogin, requireAdmin };
