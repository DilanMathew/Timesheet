const crypto = require('crypto');
const { query } = require('./db');

async function loadUser(req, res, next) {
  req.user = null;
  if (req.session.userId) {
    const { rows } = await query(
      'SELECT id, name, email, role, manager_id FROM users WHERE id = $1 AND active',
      [req.session.userId],
    );
    if (rows[0]) req.user = rows[0];
    else delete req.session.userId;
  }
  res.locals.user = req.user;
  next();
}

function flash(req, res, next) {
  res.locals.flash = req.session.flash || [];
  delete req.session.flash;
  req.flash = (type, msg) => {
    (req.session.flash ||= []).push({ type, msg });
  };
  next();
}

// Synchronizer-token CSRF protection for every POST form.
function csrf(req, res, next) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  if (req.method === 'POST') {
    const sent = req.body && req.body._csrf;
    const ok = typeof sent === 'string'
      && sent.length === req.session.csrf.length
      && crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(req.session.csrf));
    if (!ok) {
      return res.status(403).render('error', {
        title: 'Form expired',
        message: 'Your session expired or the form was out of date. Go back, reload the page and try again.',
      });
    }
  }
  next();
}

function requireLogin(req, res, next) {
  if (!req.user) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.redirect('/login');
    if (!roles.includes(req.user.role)) {
      return res.status(403).render('error', { title: 'Not allowed', message: 'You do not have access to this page.' });
    }
    next();
  };
}

module.exports = { loadUser, flash, csrf, requireLogin, requireRole };
