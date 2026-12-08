// End-to-end test of the main flow against a real Postgres database.
// It WIPES the database it is given, so it only runs with TEST_DATABASE_URL:
//   TEST_DATABASE_URL=postgres://localhost/timesheet_test npm test
const test = require('node:test');
const assert = require('node:assert/strict');

const url = process.env.TEST_DATABASE_URL;

test('timesheet flow', { skip: !url && 'set TEST_DATABASE_URL to run' }, async (t) => {
  process.env.DATABASE_URL = url;
  const { pool, migrate, query } = require('../src/db');
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
  const { createApp } = require('../src/app');
  const server = createApp().listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { server.close(); await pool.end(); });

  function client() {
    let cookie = '';
    let csrf = '';
    async function req(method, path, form) {
      const body = form ? new URLSearchParams({ _csrf: csrf, ...form }) : undefined;
      const res = await fetch(base + path, { method, body, redirect: 'manual', headers: { cookie } });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const text = await res.text();
      const m = /name="_csrf" value="([^"]+)"/.exec(text);
      if (m) csrf = m[1];
      return { status: res.status, location: res.headers.get('location'), text };
    }
    return { get: (p) => req('GET', p), post: (p, f) => req('POST', p, f) };
  }

  const admin = client();
  let r = await admin.get('/login');
  assert.equal(r.location, '/setup');
  await admin.get('/setup');
  r = await admin.post('/setup', { name: 'Ada Admin', email: 'ada@example.com', password: 'adminpass1' });
  assert.equal(r.location, '/admin/projects');
  assert.equal((await admin.get('/setup')).location, '/login', 'setup closes after first admin');

  await admin.get('/admin/projects');
  await admin.post('/admin/clients', { name: 'Acme Ltd', email: 'ap@acme.test', address: '1 Road\nTown' });
  const clientId = (await query("SELECT id FROM clients WHERE name = 'Acme Ltd'")).rows[0].id;
  await admin.post('/admin/projects', { name: 'Website', code: 'WEB', client_id: clientId, billable: 'on', hourly_rate: '100' });
  await admin.post('/admin/projects', { name: 'Internal', hourly_rate: '' });
  const [web, internal] = (await query('SELECT id FROM projects ORDER BY id')).rows.map((x) => x.id);
  const adminId = (await query("SELECT id FROM users WHERE email = 'ada@example.com'")).rows[0].id;
  await admin.get('/admin/users/new');
  r = await admin.post('/admin/users', { name: 'Eve Employee', email: 'eve@example.com', role: 'employee', manager_id: adminId, password: 'evepass12' });
  assert.equal(r.location, '/admin/users');

  // Employee logs a week.
  const eve = client();
  await eve.get('/login');
  r = await eve.post('/login', { email: 'eve@example.com', password: 'wrong-password' });
  assert.equal(r.status, 401);
  r = await eve.post('/login', { email: 'EVE@example.com', password: 'evepass12', next: '/' });
  assert.equal(r.location, '/');
  assert.equal((await eve.get('/billing')).status, 403);

  const ws = '2026-11-02'; // a Monday
  await eve.get(`/week?date=${ws}`);
  r = await eve.post('/week', { week: ws, action: 'save', [`h[p${web}][2026-11-02]`]: '8', [`h[p${web}][2026-11-03]`]: '7:30', [`h[p${internal}][2026-11-03]`]: '1' });
  let total = (await query('SELECT sum(hours) AS h FROM time_entries')).rows[0].h;
  assert.equal(total, 16.5);
  // Over 24h in a day is refused.
  await eve.post('/week', { week: ws, action: 'save', [`h[p${web}][2026-11-04]`]: '20', [`h[p${internal}][2026-11-04]`]: '5' });
  assert.equal((await query('SELECT sum(hours) AS h FROM time_entries')).rows[0].h, 16.5);
  // Daily entry with a note.
  await eve.get('/day?date=2026-11-04');
  await eve.post('/day/entries', { date: '2026-11-04', project_id: web, hours: '2', notes: 'Fixed checkout bug' });
  // Grid edit of a single cell keeps the others.
  await eve.post('/week', { week: ws, action: 'submit', [`h[p${web}][2026-11-02]`]: '6' });
  total = (await query('SELECT sum(hours) AS h FROM time_entries')).rows[0].h;
  assert.equal(total, 16.5);
  assert.equal((await query('SELECT status FROM timesheets')).rows[0].status, 'submitted');
  // Locked after submit.
  await eve.post('/day/entries', { date: '2026-11-05', project_id: web, hours: '1' });
  assert.equal((await query('SELECT sum(hours) AS h FROM time_entries')).rows[0].h, 16.5);

  // Manager approves.
  r = await admin.get('/approvals');
  assert.match(r.text, /Eve Employee/);
  const sheetId = (await query('SELECT id FROM timesheets')).rows[0].id;
  await admin.get(`/approvals/${sheetId}`);
  await admin.post(`/approvals/${sheetId}/approve`, { note: '' });
  assert.equal((await query('SELECT status FROM timesheets')).rows[0].status, 'approved');

  // Reports + CSV.
  r = await admin.get('/reports?from=2026-11-01&to=2026-11-30&group=project');
  assert.match(r.text, /15\.5/); // Website hours
  r = await admin.get('/reports.csv?from=2026-11-01&to=2026-11-30');
  assert.match(r.text, /Fixed checkout bug/);

  // Proforma from approved billable hours.
  r = await admin.get(`/billing/new?client=${clientId}&from=2026-11-01&to=2026-11-30&group=project`);
  assert.match(r.text, /1,550\.00/);
  r = await admin.post('/billing', { client: clientId, from: '2026-11-01', to: '2026-11-30', group: 'project', issue_date: '2026-12-01', due_date: '2026-12-31' });
  assert.match(r.location, /^\/billing\/\d+$/);
  const pf = (await query('SELECT * FROM proformas')).rows[0];
  assert.equal(pf.number, 'PF-2026-0001');
  assert.equal(pf.total, 1550);
  assert.equal((await query('SELECT count(*)::int AS n FROM time_entries WHERE proforma_id = $1', [pf.id])).rows[0].n, 3);
  r = await admin.get(r.location);
  assert.match(r.text, /Proforma invoice/);
  assert.match(r.text, /Acme Ltd/);

  // No double billing.
  await admin.post('/billing', { client: clientId, from: '2026-11-01', to: '2026-11-30', group: 'project' });
  assert.equal((await query('SELECT count(*)::int AS n FROM proformas')).rows[0].n, 1);
  // Billed weeks cannot be sent back.
  await admin.post(`/approvals/${sheetId}/reject`, { note: 'redo' });
  assert.equal((await query('SELECT status FROM timesheets')).rows[0].status, 'approved');

  // Cancelling releases the hours.
  await admin.post(`/billing/${pf.id}/cancel`, {});
  assert.equal((await query('SELECT count(*)::int AS n FROM time_entries WHERE proforma_id IS NOT NULL')).rows[0].n, 0);
  await admin.post(`/billing/${pf.id}/sent`, {});
  assert.equal((await query('SELECT status FROM proformas')).rows[0].status, 'cancelled');

  // CSRF is enforced.
  const res = await fetch(`${base}/day/entries`, { method: 'POST', body: new URLSearchParams({ date: '2026-11-10' }), redirect: 'manual' });
  assert.equal(res.status, 403);
});
