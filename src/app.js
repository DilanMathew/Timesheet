const path = require('path');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const { pool, query } = require('./db');
const { loadUser, loadSettings, flash, csrf, requireLogin } = require('./middleware');
const helpers = require('./helpers');

function createApp() {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.set('trust proxy', 1);
  app.set('query parser', 'extended');
  Object.assign(app.locals, helpers);
  const { FILTERS, GROUPS } = require('./services/tasks');
  require('./services/automation'); // registers task-event listeners (also loads ratings)
  Object.assign(app.locals, { FILTERS, GROUPS });

  app.use(helmet({
    contentSecurityPolicy: {
      directives: { 'script-src': ["'self'"], 'img-src': ["'self'", 'data:'], 'style-src': ["'self'", "'unsafe-inline'"] },
    },
  }));
  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(session({
    store: new PgSession({ pool, createTableIfMissing: true }),
    secret: process.env.SESSION_SECRET || 'dev-only-secret-change-me',
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 1000 * 60 * 60 * 24 * 14 },
  }));
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  app.use(wrap(loadSettings));
  app.use((req, res, next) => {
    res.locals.path = req.path;
    res.locals.query = req.query;
    res.locals.title = '';
    res.locals.user = null;
    next();
  });
  app.use(flash);
  app.use(csrf);
  app.use(wrap(loadUser));

  // First run: no users yet, so send everyone to the setup page.
  app.use(wrap(async (req, res, next) => {
    if (req.path === '/setup' || /^\/(share|f|rate|inbound)\//.test(req.path)) return next();
    const { rows } = await query('SELECT EXISTS (SELECT 1 FROM users) AS any');
    if (!rows[0].any) return res.redirect('/setup');
    next();
  }));

  // Count of the signed-in user's open activities for the top bar.
  app.use(wrap(async (req, res, next) => {
    res.locals.activityCount = 0;
    res.locals.timer = null;
    if (req.user && req.method === 'GET') {
      const { rows } = await query('SELECT count(*) AS n FROM activities WHERE user_id = $1 AND done_at IS NULL', [req.user.id]);
      res.locals.activityCount = rows[0].n;
      const { rows: [tm] } = await query(`SELECT tm.*, t.name AS task_name FROM timers tm JOIN tasks t ON t.id = tm.task_id WHERE tm.user_id = $1`, [req.user.id]);
      res.locals.timer = tm || null;
    }
    next();
  }));

  app.use(require('./routes/auth'));
  app.use(require('./routes/share'));
  app.use(require('./routes/public'));
  app.get('/', (req, res) => res.redirect(req.user ? '/projects' : '/login'));
  app.use(requireLogin);
  app.use(require('./routes/projects'));
  app.use(require('./routes/tasks'));
  app.use(require('./routes/activities'));
  app.use(require('./routes/timesheets'));
  app.use('/api', require('./routes/api'));
  app.use('/config', require('./routes/config'));

  app.use((req, res) => res.status(404).render('error', { title: 'Not found', message: 'That page does not exist.' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    if (req.is('json') || req.path.startsWith('/api/')) return res.status(500).json({ error: 'Something went wrong.' });
    res.status(500).render('error', { title: 'Something went wrong', message: 'The server hit an error. Try again, and tell your administrator if it keeps happening.' });
  });
  return app;
}

module.exports = { createApp };
