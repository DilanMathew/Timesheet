// Public endpoints: the per-project web form, inbound email and rating links.
const express = require('express');
const crypto = require('crypto');
const { query, transaction } = require('../db');
const U = require('../util');
const T = require('../services/tasks');
const ratings = require('../services/ratings');

const router = express.Router();
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

async function findOrCreatePartner(db, email, name) {
  const e = String(email || '').trim().toLowerCase();
  if (!EMAIL.test(e)) return null;
  const { rows: [p] } = await db.query('SELECT id FROM partners WHERE lower(email) = $1 ORDER BY id LIMIT 1', [e]);
  if (p) return p.id;
  const { rows: [n] } = await db.query('INSERT INTO partners (name, email) VALUES ($1, $2) RETURNING id', [U.str(name, 200) || e, e]);
  return n.id;
}

// Create a task from outside (form or email) in the project's first open stage.
async function createExternalTask(db, project, { name, description, partnerId, from, via }) {
  const { rows: [stage] } = await db.query('SELECT id FROM task_stages WHERE project_id = $1 ORDER BY fold, sequence, id LIMIT 1', [project.id]);
  const { rows: [t] } = await db.query(`INSERT INTO tasks (project_id, stage_id, partner_id, name, description, sequence)
    VALUES ($1, $2, $3, $4, $5, (SELECT COALESCE(min(sequence), 1) - 1 FROM tasks WHERE project_id = $1)) RETURNING id`,
  [project.id, stage ? stage.id : null, partnerId || project.partner_id, U.str(name, 300) || '(no subject)', U.str(description, 50000)]);
  await db.query("INSERT INTO messages (task_id, author_email, kind, body) VALUES ($1, $2, 'message', $3)",
    [t.id, from, `${via}${description ? `\n\n${U.str(description, 50000)}` : ''}`]);
  if (project.manager_id) await T.follow(db, t.id, [project.manager_id]);
  await T.emit(db, t.id, { type: 'created' }, { userId: null });
  return t.id;
}

// ---------- Web form ----------
async function formProject(token) {
  if (!/^[a-f0-9]{32}$/.test(token)) return null;
  const { rows: [p] } = await query('SELECT * FROM projects WHERE form_token = $1 AND active', [token]);
  return p || null;
}

router.get('/f/:token', async (req, res) => {
  const project = await formProject(req.params.token);
  if (!project) return res.status(404).render('error', { title: 'Form not found', message: 'This form is no longer available.' });
  res.render('public/form', { title: `Contact ${req.settings.app_name}`, project, form: {}, error: null, done: null });
});

router.post('/f/:token', async (req, res) => {
  const project = await formProject(req.params.token);
  if (!project) return res.status(404).render('error', { title: 'Form not found', message: 'This form is no longer available.' });
  const form = { name: U.str(req.body.name, 200), email: U.str(req.body.email, 200), subject: U.str(req.body.subject, 300), description: U.str(req.body.description, 20000) };
  // Bots fill the hidden "website" field; pretend all went well.
  if (req.body.website) return res.render('public/form', { title: 'Thank you', project, form: {}, error: null, done: 0 });
  let error = null;
  if (!form.name) error = 'Please enter your name.';
  else if (!EMAIL.test(form.email)) error = 'Please enter a valid email address so we can reply.';
  else if (!form.subject) error = 'Please give your request a short title.';
  if (error) return res.status(400).render('public/form', { title: `Contact ${req.settings.app_name}`, project, form, error, done: null });
  const id = await transaction(async (db) => {
    const partnerId = await findOrCreatePartner(db, form.email, form.name);
    return createExternalTask(db, project, { name: form.subject, description: form.description, partnerId, from: `${form.name} <${form.email}>`, via: '**Submitted through the web form.**' });
  });
  res.render('public/form', { title: 'Thank you', project, form: {}, error: null, done: id });
});

// ---------- Inbound email ----------
// POST /inbound/email?token=INBOUND_EMAIL_TOKEN with JSON or form fields from
// an email provider (Postmark, Mailgun, SendGrid, Cloudflare...). The local part
// of the recipient picks the project by its email alias; "[#123]" in the
// subject adds the email to task 123 instead of creating a task.
function pick(body, ...names) {
  for (const n of names) if (body[n] !== undefined && body[n] !== null && String(body[n]).trim() !== '') return String(body[n]);
  return '';
}
function parseAddress(s) {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(s || '');
  return m ? { name: m[1].trim(), email: m[2].trim().toLowerCase() } : { name: '', email: String(s || '').trim().toLowerCase() };
}

router.post('/inbound/email', async (req, res) => {
  const expected = process.env.INBOUND_EMAIL_TOKEN;
  const got = String(req.query.token || req.get('x-inbound-token') || '');
  if (!expected || got.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
    return res.status(401).json({ error: 'Bad or missing token.' });
  }
  const b = req.body || {};
  const from = parseAddress(pick(b, 'from', 'From', 'sender'));
  if (pick(b, 'FromName') && !from.name) from.name = pick(b, 'FromName');
  const toRaw = pick(b, 'to', 'To', 'recipient', 'OriginalRecipient');
  const recipients = toRaw.split(',').map((x) => parseAddress(x).email);
  const subject = pick(b, 'subject', 'Subject');
  const text = pick(b, 'stripped-text', 'StrippedTextReply', 'text', 'TextBody', 'body-plain', 'plain');
  if (!from.email || !recipients.length) return res.status(400).json({ error: 'Need from and to.' });
  const fromLabel = from.name ? `${from.name} <${from.email}>` : from.email;

  const ref = /\[#(\d+)\]/.exec(subject);
  if (ref) {
    const { rows: [t] } = await query('SELECT id FROM tasks WHERE id = $1', [Number(ref[1])]);
    if (t) {
      await query("INSERT INTO messages (task_id, author_email, kind, body) VALUES ($1, $2, 'message', $3)", [t.id, fromLabel, U.str(text, 50000) || '(empty email)']);
      return res.json({ ok: true, task: t.id, action: 'appended' });
    }
  }
  const aliases = recipients.map((r) => r.split('@')[0]).filter(Boolean);
  const { rows: [project] } = await query('SELECT * FROM projects WHERE active AND lower(email_alias) = ANY($1) LIMIT 1', [aliases]);
  if (!project) return res.status(404).json({ error: `No project uses the alias ${aliases.join(', ')}.` });
  const id = await transaction(async (db) => {
    const partnerId = await findOrCreatePartner(db, from.email, from.name);
    return createExternalTask(db, project, { name: subject.replace(/^(re|fwd?):\s*/i, ''), description: text, partnerId, from: fromLabel, via: `**Email from ${fromLabel}:** ${subject}` });
  });
  res.json({ ok: true, task: id, action: 'created' });
});

// ---------- Ratings ----------
async function loadRating(token) {
  if (!/^[a-f0-9]{32}$/.test(token)) return null;
  const { rows: [r] } = await query(`SELECT r.*, t.name AS task_name, p.name AS project_name FROM ratings r JOIN tasks t ON t.id = r.task_id
    JOIN projects p ON p.id = t.project_id WHERE r.token = $1`, [token]);
  return r || null;
}

router.get('/rate/:token', async (req, res) => {
  const r = await loadRating(req.params.token);
  if (!r) return res.status(404).render('error', { title: 'Link not valid', message: 'This rating link is not valid.' });
  const pre = [1, 3, 5].includes(Number(req.query.r)) ? Number(req.query.r) : r.rating;
  res.render('public/rate', { title: 'Your rating', r, pre, FACES: ratings.FACES, thanks: false });
});

router.post('/rate/:token', async (req, res) => {
  const r = await loadRating(req.params.token);
  if (!r) return res.status(404).render('error', { title: 'Link not valid', message: 'This rating link is not valid.' });
  const value = Number(req.body.rating);
  if (![1, 3, 5].includes(value)) return res.status(400).render('public/rate', { title: 'Your rating', r, pre: null, FACES: ratings.FACES, thanks: false });
  await transaction((db) => ratings.submit(db, r.token, value, U.str(req.body.feedback, 5000)));
  res.render('public/rate', { title: 'Thank you', r, pre: value, FACES: ratings.FACES, thanks: true });
});

module.exports = router;
