const express = require('express');
const { query } = require('../db');
const { requireLogin } = require('../middleware');
const dates = require('../dates');
const { toInt, visibleUserIds, toCSV, round2 } = require('../util');

const router = express.Router();
router.use(['/reports', '/reports.csv'], requireLogin);

const GROUPS = {
  user: { label: 'Person', cols: ['u.name'], heads: ['Person'] },
  project: { label: 'Project', cols: ["COALESCE(c.name || ' · ', '') || p.name"], heads: ['Project'] },
  client: { label: 'Client', cols: ["COALESCE(c.name, '(No client)')"], heads: ['Client'] },
  user_project: { label: 'Person + project', cols: ['u.name', "COALESCE(c.name || ' · ', '') || p.name"], heads: ['Person', 'Project'] },
  date: { label: 'Day', cols: ['e.work_date::text'], heads: ['Date'] },
};

const STATUS = {
  all: { label: 'All hours', sql: 'TRUE' },
  submitted: { label: 'Submitted or approved', sql: "COALESCE(t.status, 'draft') IN ('submitted', 'approved')" },
  approved: { label: 'Approved only', sql: "t.status = 'approved'" },
};

async function buildFilter(req) {
  const q = req.query;
  const today = dates.today();
  const f = {
    from: dates.isValid(q.from) ? q.from : dates.monthStart(today),
    to: dates.isValid(q.to) ? q.to : dates.monthEnd(today),
    user: toInt(q.user),
    project: toInt(q.project),
    client: toInt(q.client),
    status: STATUS[q.status] ? q.status : 'all',
    group: GROUPS[q.group] ? q.group : 'user_project',
  };
  const where = ['e.work_date BETWEEN $1 AND $2', STATUS[f.status].sql];
  const params = [f.from, f.to];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  const scope = await visibleUserIds(req.user);
  if (scope) add('e.user_id = ANY(?)', scope);
  if (f.user) add('e.user_id = ?', f.user);
  if (f.project) add('e.project_id = ?', f.project);
  if (f.client) add('p.client_id = ?', f.client);
  return { f, where: where.join(' AND '), params, scope };
}

const FROM = `FROM time_entries e
  JOIN users u ON u.id = e.user_id
  JOIN projects p ON p.id = e.project_id
  LEFT JOIN clients c ON c.id = p.client_id
  LEFT JOIN timesheets t ON t.user_id = e.user_id AND t.week_start = date_trunc('week', e.work_date)::date`;

router.get('/reports', async (req, res) => {
  const { f, where, params, scope } = await buildFilter(req);
  const g = GROUPS[f.group];
  const cols = g.cols.map((c, i) => `${c} AS l${i}`).join(', ');
  const groupBy = g.cols.map((_, i) => i + 1).join(', ');
  const [summary, users, projects, clients] = await Promise.all([
    query(
      `SELECT ${cols}, sum(e.hours) AS hours, sum(e.hours) FILTER (WHERE p.billable) AS billable
       ${FROM} WHERE ${where} GROUP BY ${groupBy} ORDER BY ${groupBy}`, params,
    ),
    query(scope ? 'SELECT id, name FROM users WHERE id = ANY($1) ORDER BY name' : 'SELECT id, name FROM users ORDER BY name', scope ? [scope] : []),
    query(`SELECT p.id, p.name, p.code, c.name AS client_name FROM projects p LEFT JOIN clients c ON c.id = p.client_id ORDER BY c.name NULLS FIRST, p.name`),
    query('SELECT id, name FROM clients ORDER BY name'),
  ]);
  const rows = summary.rows.map((r) => ({ labels: g.cols.map((_, i) => r[`l${i}`]), hours: r.hours, billable: r.billable || 0 }));
  const total = round2(rows.reduce((a, r) => a + r.hours, 0));
  const billable = round2(rows.reduce((a, r) => a + r.billable, 0));
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  res.render('reports', {
    title: 'Reports', f, g, rows, total, billable, qs, GROUPS, STATUS,
    users: users.rows, projects: projects.rows, clients: clients.rows,
  });
});

router.get('/reports.csv', async (req, res) => {
  const { f, where, params } = await buildFilter(req);
  const { rows } = await query(
    `SELECT e.work_date, u.name AS person, u.email, c.name AS client, p.name AS project, p.code,
            e.hours, p.billable, COALESCE(t.status, 'draft') AS status, e.notes
     ${FROM} WHERE ${where} ORDER BY e.work_date, u.name, c.name, p.name`, params,
  );
  const csv = toCSV(
    ['Date', 'Person', 'Email', 'Client', 'Project', 'Project code', 'Hours', 'Billable', 'Timesheet status', 'Notes'],
    rows.map((r) => [r.work_date, r.person, r.email, r.client, r.project, r.code, r.hours, r.billable ? 'yes' : 'no', r.status, r.notes]),
  );
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="timesheet-${f.from}-to-${f.to}.csv"`);
  res.send(`﻿${csv}`);
});

module.exports = router;
