const express = require('express');
const { query, transaction } = require('../db');
const { requireRole } = require('../middleware');
const dates = require('../dates');
const {
  toInt, str, round2, parseMoney, toCSV,
} = require('../util');

const router = express.Router();
router.use('/billing', requireRole('admin'));

async function getSettings(db = { query }) {
  const { rows } = await db.query('SELECT * FROM settings WHERE id = 1');
  return rows[0];
}

// Approved, billable, not-yet-invoiced hours for a client in a period.
async function unbilledEntries(db, clientId, from, to, forUpdate = false) {
  const { rows } = await db.query(
    `SELECT e.id, e.hours, e.work_date, e.user_id, u.name AS person, p.id AS project_id,
            p.name AS project_name, p.code, p.hourly_rate
     FROM time_entries e
     JOIN projects p ON p.id = e.project_id
     JOIN users u ON u.id = e.user_id
     JOIN timesheets t ON t.user_id = e.user_id AND t.week_start = date_trunc('week', e.work_date)::date
     WHERE p.client_id = $1 AND p.billable AND t.status = 'approved'
       AND e.proforma_id IS NULL AND e.work_date BETWEEN $2 AND $3
     ORDER BY p.name, u.name, e.work_date
     ${forUpdate ? 'FOR UPDATE OF e' : ''}`,
    [clientId, from, to],
  );
  return rows;
}

function buildLines(entries, groupBy, from, to) {
  const map = new Map();
  for (const e of entries) {
    const key = groupBy === 'person' ? `${e.project_id}|${e.user_id}` : `${e.project_id}`;
    if (!map.has(key)) {
      const project = e.project_name + (e.code ? ` (${e.code})` : '');
      map.set(key, {
        description: groupBy === 'person' ? `${project} — ${e.person}` : project,
        hours: 0,
        rate: e.hourly_rate,
      });
    }
    map.get(key).hours += e.hours;
  }
  const period = dates.formatRange(from, to);
  return [...map.values()].map((l) => ({
    ...l,
    description: `${l.description}\nProfessional services, ${period}`,
    hours: round2(l.hours),
    amount: l.rate === null ? null : round2(l.hours * l.rate),
  }));
}

async function pendingHours(clientId, from, to) {
  const { rows } = await query(
    `SELECT COALESCE(sum(e.hours), 0) AS hours FROM time_entries e
     JOIN projects p ON p.id = e.project_id
     LEFT JOIN timesheets t ON t.user_id = e.user_id AND t.week_start = date_trunc('week', e.work_date)::date
     WHERE p.client_id = $1 AND p.billable AND COALESCE(t.status, 'draft') <> 'approved'
       AND e.work_date BETWEEN $2 AND $3`,
    [clientId, from, to],
  );
  return rows[0].hours;
}

router.get('/billing', async (req, res) => {
  const [proformas, clients] = await Promise.all([
    query(
      `SELECT f.*, c.name AS client_name FROM proformas f JOIN clients c ON c.id = f.client_id
       ORDER BY f.created_at DESC LIMIT 200`,
    ),
    query('SELECT id, name FROM clients WHERE active ORDER BY name'),
  ]);
  const t = dates.today();
  const lastMonth = dates.addDays(dates.monthStart(t), -1);
  res.render('billing', {
    title: 'Billing', proformas: proformas.rows, clients: clients.rows,
    defaultFrom: dates.monthStart(lastMonth), defaultTo: lastMonth,
  });
});

function readNewForm(src) {
  return {
    client: toInt(src.client),
    from: dates.isValid(src.from) ? src.from : null,
    to: dates.isValid(src.to) ? src.to : null,
    group: src.group === 'person' ? 'person' : 'project',
  };
}

router.get('/billing/new', async (req, res) => {
  const form = readNewForm(req.query);
  if (!form.client || !form.from || !form.to || form.from > form.to) {
    req.flash('error', 'Choose a client and a valid date range.');
    return res.redirect('/billing');
  }
  const { rows: [client] } = await query('SELECT * FROM clients WHERE id = $1', [form.client]);
  if (!client) return res.redirect('/billing');
  const settings = await getSettings();
  const entries = await unbilledEntries({ query }, form.client, form.from, form.to);
  const lines = buildLines(entries, form.group, form.from, form.to);
  const missingRate = lines.some((l) => l.amount === null);
  const subtotal = round2(lines.reduce((a, l) => a + (l.amount || 0), 0));
  const tax = round2(subtotal * settings.tax_rate / 100);
  res.render('billing_new', {
    title: 'New proforma', form, client, settings, lines, missingRate, subtotal, tax, total: round2(subtotal + tax),
    pending: await pendingHours(form.client, form.from, form.to),
    issueDate: dates.today(), dueDate: dates.addDays(dates.today(), settings.payment_days),
  });
});

// Creates a proforma from approved, unbilled hours inside an open transaction. Returns its id.
async function createProforma(db, o) {
  const settings = (await db.query('SELECT * FROM settings WHERE id = 1 FOR UPDATE')).rows[0];
  const { rows: [client] } = await db.query('SELECT * FROM clients WHERE id = $1', [o.clientId]);
  if (!client) throw new UserError('Client not found.');
  const entries = await unbilledEntries(db, o.clientId, o.from, o.to, true);
  if (!entries.length) throw new UserError('There are no approved, unbilled hours for this client and period.');
  const lines = buildLines(entries, o.group, o.from, o.to);
  if (lines.some((l) => l.amount === null)) throw new UserError('Set an hourly rate on every project before creating the proforma.');

  const subtotal = round2(lines.reduce((a, l) => a + l.amount, 0));
  const tax = round2(subtotal * settings.tax_rate / 100);
  const number = `${settings.proforma_prefix}-${o.issueDate.slice(0, 4)}-${String(settings.next_number).padStart(4, '0')}`;
  await db.query('UPDATE settings SET next_number = next_number + 1 WHERE id = 1');

  const company = {
    name: settings.company_name, address: settings.company_address, email: settings.company_email,
    phone: settings.company_phone, tax_id: settings.company_tax_id, bank_details: settings.bank_details,
    footer: settings.proforma_footer,
  };
  const clientSnap = {
    name: client.name, contact_name: client.contact_name, email: client.email,
    address: client.address, tax_id: client.tax_id,
  };
  const { rows: [pf] } = await db.query(
    `INSERT INTO proformas (number, client_id, period_from, period_to, issue_date, due_date, currency,
       tax_label, tax_rate, subtotal, tax, total, notes, client_snapshot, company_snapshot, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
    [number, client.id, o.from, o.to, o.issueDate, o.dueDate, settings.currency, settings.tax_label,
      settings.tax_rate, subtotal, tax, round2(subtotal + tax), o.notes, clientSnap, company, o.userId],
  );
  for (const [i, l] of lines.entries()) {
    await db.query(
      'INSERT INTO proforma_lines (proforma_id, position, description, hours, rate, amount) VALUES ($1,$2,$3,$4,$5,$6)',
      [pf.id, i + 1, l.description, l.hours, l.rate, l.amount],
    );
  }
  await db.query('UPDATE time_entries SET proforma_id = $1 WHERE id = ANY($2)', [pf.id, entries.map((e) => e.id)]);
  return pf.id;
}

router.post('/billing', async (req, res) => {
  const form = readNewForm(req.body);
  const issueDate = dates.isValid(req.body.issue_date) ? req.body.issue_date : dates.today();
  const dueDate = dates.isValid(req.body.due_date) ? req.body.due_date : issueDate;
  const notes = str(req.body.notes, 2000) || null;
  const back = `/billing/new?${new URLSearchParams({ client: form.client, from: form.from, to: form.to, group: form.group })}`;
  if (!form.client || !form.from || !form.to || form.from > form.to) return res.redirect('/billing');

  let id;
  try {
    id = await transaction((db) => createProforma(db, {
      clientId: form.client, from: form.from, to: form.to, group: form.group, issueDate, dueDate, notes, userId: req.user.id,
    }));
  } catch (err) {
    if (!(err instanceof UserError)) throw err;
    req.flash('error', err.message);
    return res.redirect(back);
  }
  req.flash('success', 'Proforma created. Review it, then print or save it as PDF and send it to your customer.');
  res.redirect(`/billing/${id}`);
});

async function loadProforma(id) {
  const { rows: [pf] } = await query('SELECT * FROM proformas WHERE id = $1', [toInt(id)]);
  if (!pf) return null;
  const { rows: lines } = await query('SELECT * FROM proforma_lines WHERE proforma_id = $1 ORDER BY position', [pf.id]);
  return { pf, lines };
}

router.get('/billing/:id', async (req, res) => {
  const data = await loadProforma(req.params.id);
  if (!data) return res.status(404).render('error', { title: 'Not found', message: 'Proforma not found.' });
  res.render('proforma', { title: `Proforma ${data.pf.number}`, ...data, print: req.query.print === '1' });
});

router.get('/billing/:id/hours.csv', async (req, res) => {
  const data = await loadProforma(req.params.id);
  if (!data) return res.status(404).send('Not found');
  const { rows } = await query(
    `SELECT e.work_date, u.name AS person, p.name AS project, p.code, e.hours, e.notes
     FROM time_entries e JOIN users u ON u.id = e.user_id JOIN projects p ON p.id = e.project_id
     WHERE e.proforma_id = $1 ORDER BY e.work_date, u.name, p.name`, [data.pf.id],
  );
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${data.pf.number}-hours.csv"`);
  res.send(`﻿${toCSV(['Date', 'Person', 'Project', 'Project code', 'Hours', 'Notes'],
    rows.map((r) => [r.work_date, r.person, r.project, r.code, r.hours, r.notes]))}`);
});

router.post('/billing/:id/sent', async (req, res) => {
  const { rowCount } = await query(
    "UPDATE proformas SET status = 'sent', sent_at = now() WHERE id = $1 AND status = 'draft'", [toInt(req.params.id)],
  );
  if (rowCount) req.flash('success', 'Marked as sent to the customer.');
  res.redirect(`/billing/${toInt(req.params.id)}`);
});

router.post('/billing/:id/cancel', async (req, res) => {
  const id = toInt(req.params.id);
  await transaction(async (db) => {
    const { rowCount } = await db.query(
      "UPDATE proformas SET status = 'cancelled', cancelled_at = now() WHERE id = $1 AND status <> 'cancelled'", [id],
    );
    if (rowCount) await db.query('UPDATE time_entries SET proforma_id = NULL WHERE proforma_id = $1', [id]);
  });
  req.flash('success', 'Proforma cancelled. Its hours can be billed again.');
  res.redirect(`/billing/${id}`);
});

router.get('/billing-settings', requireRole('admin'), async (req, res) => {
  res.render('billing_settings', { title: 'Company & billing settings', s: await getSettings() });
});

router.post('/billing-settings', requireRole('admin'), async (req, res) => {
  const b = req.body;
  const taxRate = parseMoney(b.tax_rate);
  const currency = str(b.currency, 3).toUpperCase();
  const days = Number.parseInt(b.payment_days, 10);
  const next = Number.parseInt(b.next_number, 10);
  const errors = [];
  if (!str(b.company_name, 200)) errors.push('Company name is required.');
  if (!/^[A-Z]{3}$/.test(currency)) errors.push('Currency must be a 3-letter code such as USD, EUR, GBP or INR.');
  if (taxRate === null || Number.isNaN(taxRate) || taxRate > 100) errors.push('Tax rate must be a percentage between 0 and 100.');
  if (!Number.isInteger(days) || days < 0 || days > 365) errors.push('Payment terms must be 0–365 days.');
  if (!Number.isInteger(next) || next < 1) errors.push('Next number must be 1 or more.');
  if (!/^[A-Za-z0-9-]{1,10}$/.test(str(b.proforma_prefix, 10))) errors.push('Number prefix may only use letters, digits and dashes.');
  if (errors.length) {
    errors.forEach((e) => req.flash('error', e));
    return res.redirect('/billing-settings');
  }
  await query(
    `UPDATE settings SET company_name=$1, company_address=$2, company_email=$3, company_phone=$4,
       company_tax_id=$5, bank_details=$6, currency=$7, tax_label=$8, tax_rate=$9, payment_days=$10,
       proforma_prefix=$11, proforma_footer=$12, next_number=$13 WHERE id = 1`,
    [str(b.company_name, 200), str(b.company_address) || null, str(b.company_email, 200) || null,
      str(b.company_phone, 50) || null, str(b.company_tax_id, 100) || null, str(b.bank_details) || null,
      currency, str(b.tax_label, 30) || 'Tax', taxRate, days, str(b.proforma_prefix, 10),
      str(b.proforma_footer) || null, next],
  );
  req.flash('success', 'Settings saved.');
  res.redirect('/billing-settings');
});

class UserError extends Error {}

router.createProforma = createProforma;
router.UserError = UserError;
module.exports = router;
