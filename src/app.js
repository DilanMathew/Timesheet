const path = require('path');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const { pool } = require('./db');
const { loadUser, flash, csrf } = require('./middleware');
const dates = require('./dates');
const util = require('./util');

function createApp() {
  const isProd = process.env.NODE_ENV === 'production';
  const secret = process.env.SESSION_SECRET || (isProd ? null : 'dev-only-secret');
  if (!secret) throw new Error('SESSION_SECRET must be set in production.');

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(helmet({
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: isProd ? [] : null } },
  }));
  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: isProd ? '1h' : 0 }));
  app.use(express.urlencoded({ extended: true, limit: '500kb', parameterLimit: 5000 }));
  app.get('/healthz', (req, res) => res.send('ok'));

  app.use(session({
    store: new PgSession({ pool, createTableIfMissing: true }),
    name: 'ts.sid',
    secret,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', secure: isProd, maxAge: 1000 * 60 * 60 * 12 },
  }));

  app.locals.demoMode = process.env.DEMO_MODE === '1';
  app.locals.dates = dates;
  app.locals.fmtHours = util.fmtHours;
  app.locals.fmtMoney = util.fmtMoney;
  app.locals.projectLabel = util.projectLabel;

  app.use((req, res, next) => {
    res.locals.path = req.path;
    next();
  });
  app.use(loadUser);
  app.use(flash);
  app.use(csrf);

  app.use(require('./routes/auth'));
  app.use(require('./routes/time'));
  app.use(require('./routes/approvals'));
  app.use(require('./routes/reports'));
  app.use(require('./routes/billing'));
  app.use(require('./routes/admin'));

  app.use((req, res) => {
    res.status(404).render('error', { title: 'Not found', message: 'That page does not exist.' });
  });
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).render('error', { title: 'Something went wrong', message: 'An unexpected error occurred. Please try again.' });
  });
  return app;
}

module.exports = { createApp };
