// Fills an empty Timesheet database with realistic demo data:
// a fictional company, clients, projects, staff, six weeks of hours in every
// approval state, and two proformas.
//
//   DATABASE_URL=... npm run seed:demo        (set DEMO_PASSWORD to sign in with a password)
//
// Or set DEMO_MODE=1 on the server: it seeds on start and adds one-click
// "Explore as …" buttons to the sign-in page, with no passwords needed.
// Does nothing if the database already has clients, so it never mixes with real data.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { query, transaction } = require('./db');
const dates = require('./dates');

const PROJECTS = [
  { key: 'WEB', client: 'Acme Retail', name: 'Website redesign', rate: 120 },
  { key: 'APP', client: 'Acme Retail', name: 'Mobile app', rate: 135 },
  { key: 'DATA', client: 'Bluebird Health', name: 'Data migration', rate: 150 },
  { key: 'SUP', client: 'Harbor Logistics', name: 'Support retainer', rate: 95 },
  { key: 'INT', client: null, name: 'Internal & training', rate: null, billable: false },
];

const CLIENTS = [
  { name: 'Acme Retail', contact_name: 'Jordan Blake', email: 'accounts@acme-retail.example', address: '200 Market Street\nSpringfield, IL 62701\nUnited States', tax_id: 'US-48-1234567' },
  { name: 'Bluebird Health', contact_name: 'Dr. Amara Singh', email: 'finance@bluebird-health.example', address: '15 Harbour View\nPortland, OR 97201\nUnited States', tax_id: null },
  { name: 'Harbor Logistics', contact_name: 'Chris Morgan', email: 'ap@harbor-logistics.example', address: '9 Dockside Way\nOakland, CA 94607\nUnited States', tax_id: 'US-94-7654321' },
];

const NOTES = {
  WEB: ['Homepage layout', 'Checkout flow fixes', 'Product page templates', 'Client review call', 'Accessibility pass', 'Search filters'],
  APP: ['Login screen', 'Push notifications', 'Order history screen', 'Release build & QA', 'Crash fixes'],
  DATA: ['Mapping patient tables', 'Migration dry run', 'Data validation scripts', 'Cut-over planning', 'Fixing date formats'],
  SUP: ['Ticket queue', 'Warehouse scanner issue', 'Monthly maintenance', 'User training session', 'Incident follow-up'],
  INT: ['Team meeting', 'Training', 'Planning', 'Hiring interviews'],
};

const PEOPLE = [
  { name: 'Maya Chen', email: 'maya@example.com', role: 'manager', mix: ['WEB', 'DATA', 'INT'], day: 6 },
  { name: 'Sam Rivera', email: 'sam@example.com', role: 'employee', boss: 'maya', mix: ['WEB', 'APP', 'INT'], day: 8 },
  { name: 'Priya Nair', email: 'priya@example.com', role: 'employee', boss: 'maya', mix: ['DATA', 'WEB'], day: 8 },
  { name: 'Tom Becker', email: 'tom@example.com', role: 'employee', boss: 'maya', mix: ['SUP', 'APP'], day: 7.5 },
  { name: 'Lena Okafor', email: 'lena@example.com', role: 'employee', mix: ['APP', 'WEB', 'INT'], day: 7.5 },
];

// Deterministic pseudo-random numbers so every run gives the same demo.
let seed = 42;
function rand() {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}
const pick = (a) => a[Math.floor(rand() * a.length)];

async function seedDemo({ password, log = console.log } = {}) {
  // Without a password, demo accounts get a random one nobody knows (demo mode signs in without it).
  if (!password) password = crypto.randomBytes(24).toString('hex');
  const { rows: [{ n }] } = await query('SELECT count(*)::int AS n FROM clients');
  if (n > 0) {
    log('Demo seed skipped: the database already has clients.');
    return false;
  }
  const hash = await bcrypt.hash(password, 12);
  const today = dates.today();
  const thisWeek = dates.weekStart(today);
  const lastWeek = dates.addDays(thisWeek, -7);
  const firstWeek = dates.addDays(thisWeek, -42);

  await transaction(async (db) => {
    // Company settings (only if still the defaults).
    await db.query(
      `UPDATE settings SET company_name = 'Northwind Consulting', company_address = $1,
         company_email = 'billing@northwind.example', company_phone = '+1 555 0100',
         company_tax_id = 'US-12-3456789', bank_details = $2, currency = 'USD',
         tax_label = 'Sales tax', tax_rate = 8, payment_days = 30,
         proforma_footer = 'Thank you for your business.'
       WHERE id = 1 AND company_name = 'My Company'`,
      ['42 Elm Street, Suite 300\nAustin, TX 78701\nUnited States',
        'First Example Bank\nAccount name: Northwind Consulting\nAccount: 000123456 · Routing: 000000000'],
    );

    // Admin: use the existing one, or create a demo admin.
    let { rows: [admin] } = await db.query("SELECT id FROM users WHERE role = 'admin' AND active ORDER BY id LIMIT 1");
    if (!admin) {
      ({ rows: [admin] } = await db.query(
        "INSERT INTO users (name, email, password_hash, role) VALUES ('Alex Admin', 'admin@example.com', $1, 'admin') RETURNING id",
        [hash],
      ));
    }

    const clientIds = {};
    for (const c of CLIENTS) {
      const { rows: [r] } = await db.query(
        'INSERT INTO clients (name, contact_name, email, address, tax_id) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [c.name, c.contact_name, c.email, c.address, c.tax_id],
      );
      clientIds[c.name] = r.id;
    }
    const projectIds = {};
    for (const p of PROJECTS) {
      const { rows: [r] } = await db.query(
        'INSERT INTO projects (name, code, client_id, billable, hourly_rate) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [p.name, p.key === 'INT' ? null : p.key, p.client ? clientIds[p.client] : null, p.billable !== false, p.rate],
      );
      projectIds[p.key] = r.id;
    }

    const userIds = {};
    for (const p of PEOPLE) {
      const managerId = p.boss ? userIds[p.boss] : admin.id;
      const { rows: [r] } = await db.query(
        `INSERT INTO users (name, email, password_hash, role, manager_id) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [p.name, p.email, hash, p.role, managerId],
      );
      userIds[p.email.split('@')[0]] = r.id;
      p.id = r.id;
      p.managerId = managerId;
    }

    // Hours: every weekday from six weeks ago up to today.
    for (let d = firstWeek; d <= today; d = dates.addDays(d, 1)) {
      const dow = dates.parseISO(d).getUTCDay();
      if (dow === 0 || dow === 6) continue;
      for (const p of PEOPLE) {
        if (rand() < 0.04) continue; // the odd day off
        let left = p.day + pick([0, 0, 0.5, -0.5, 1]);
        const parts = rand() < 0.5 ? 1 : 2;
        const used = new Set();
        for (let i = 0; i < parts && left > 0; i += 1) {
          let key = pick(p.mix);
          if (used.has(key)) key = p.mix.find((k) => !used.has(k)) || key;
          used.add(key);
          const h = i === parts - 1 ? left : Math.round(left * (0.4 + rand() * 0.3) * 2) / 2;
          left -= h;
          await db.query(
            'INSERT INTO time_entries (user_id, project_id, work_date, hours, notes) VALUES ($1,$2,$3,$4,$5)',
            [p.id, projectIds[key], d, h, rand() < 0.7 ? pick(NOTES[key]) : null],
          );
        }
      }
    }

    // Approval states: older weeks approved; last week mixed; this week draft.
    for (let ws = firstWeek; ws < thisWeek; ws = dates.addDays(ws, 7)) {
      for (const p of PEOPLE) {
        let status = 'approved';
        let note = null;
        if (ws === lastWeek) {
          status = { maya: 'submitted', sam: 'submitted', priya: 'submitted', tom: 'rejected', lena: 'approved' }[p.email.split('@')[0]];
          if (status === 'rejected') note = "Friday looks high on Support — please split it between Support and the mobile app.";
        }
        const reviewed = status === 'approved' || status === 'rejected';
        await db.query(
          `INSERT INTO timesheets (user_id, week_start, status, submitted_at, reviewed_by, reviewed_at, review_note)
           VALUES ($1, $2, $3, ($4::date + 5)::timestamptz + interval '17 hours', $5,
                   CASE WHEN $6 THEN ($4::date + 8)::timestamptz + interval '10 hours' END, $7)`,
          [p.id, ws, status, ws, reviewed ? p.managerId : null, reviewed, note],
        );
      }
    }
  });

  // Proformas for last month: Acme (sent) and Harbor (draft). Bluebird is left to try yourself.
  const { createProforma } = require('./routes/billing');
  const from = dates.monthStart(dates.addDays(dates.monthStart(today), -1));
  const to = dates.addDays(dates.monthStart(today), -1);
  const { rows: [admin] } = await query("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");
  const ids = Object.fromEntries((await query('SELECT id, name FROM clients')).rows.map((r) => [r.name, r.id]));
  for (const [name, group, sent] of [['Acme Retail', 'project', true], ['Harbor Logistics', 'person', false]]) {
    try {
      const id = await transaction((db) => createProforma(db, {
        clientId: ids[name], from, to, group, issueDate: dates.monthStart(today),
        dueDate: dates.addDays(dates.monthStart(today), 30), notes: sent ? 'PO #4471' : null, userId: admin.id,
      }));
      if (sent) await query("UPDATE proformas SET status = 'sent', sent_at = now() WHERE id = $1", [id]);
    } catch (err) {
      log(`Skipped proforma for ${name}: ${err.message}`);
    }
  }
  log('Demo data added.');
  return true;
}

// Demo accounts shown on the sign-in page in demo mode.
const DEMO_ACCOUNTS = [
  { email: 'admin@example.com', label: 'Admin', who: 'Alex', does: 'billing, proformas, reports, people & projects' },
  { email: 'maya@example.com', label: 'Manager', who: 'Maya', does: 'approve or send back her team’s weeks' },
  { email: 'sam@example.com', label: 'Employee', who: 'Sam', does: 'log hours by day or week and submit' },
  { email: 'tom@example.com', label: 'Employee', who: 'Tom', does: 'a week sent back for changes' },
];

// Makes sure the demo admin exists and that demo accounts cannot be signed into with a password.
async function prepareDemoAccess() {
  const unusable = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
  await query(
    `INSERT INTO users (name, email, password_hash, role) VALUES ('Alex Admin', 'admin@example.com', $1, 'admin')
     ON CONFLICT (email) DO NOTHING`, [unusable],
  );
  const emails = ['admin@example.com', ...PEOPLE.map((p) => p.email)];
  await query('UPDATE users SET password_hash = $1 WHERE email = ANY($2)', [unusable, emails]);
}

module.exports = { seedDemo, prepareDemoAccess, DEMO_ACCOUNTS };

if (require.main === module) {
  const { migrate, pool } = require('./db');
  migrate()
    .then(() => seedDemo({ password: process.env.DEMO_PASSWORD }))
    .then(() => pool.end())
    .catch((err) => { console.error(err.message); process.exit(1); });
}
