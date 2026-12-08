const express = require('express');
const { query } = require('../db');
const { requireRole } = require('../middleware');
const dates = require('../dates');
const { toInt, str, canReview } = require('../util');

const router = express.Router();
router.use('/approvals', requireRole('manager', 'admin'));

// Who this reviewer is responsible for.
function teamClause(user, alias = 'u') {
  return user.role === 'admin'
    ? { sql: `${alias}.id <> $1`, params: [user.id] }
    : { sql: `${alias}.manager_id = $1`, params: [user.id] };
}

const sheetTotal = `(SELECT COALESCE(sum(hours), 0) FROM time_entries e
  WHERE e.user_id = t.user_id AND e.work_date BETWEEN t.week_start AND t.week_start + 6)`;

router.get('/approvals', async (req, res) => {
  const team = teamClause(req.user);
  const lastWeek = dates.addDays(dates.weekStart(dates.today()), -7);
  const [pending, recent, missing] = await Promise.all([
    query(
      `SELECT t.*, u.name, u.email, ${sheetTotal} AS total FROM timesheets t JOIN users u ON u.id = t.user_id
       WHERE t.status = 'submitted' AND ${team.sql} ORDER BY t.week_start, u.name`, team.params,
    ),
    query(
      `SELECT t.*, u.name, r.name AS reviewer, ${sheetTotal} AS total FROM timesheets t
       JOIN users u ON u.id = t.user_id LEFT JOIN users r ON r.id = t.reviewed_by
       WHERE t.status IN ('approved', 'rejected') AND ${team.sql}
       ORDER BY t.reviewed_at DESC NULLS LAST LIMIT 20`, team.params,
    ),
    query(
      `SELECT u.id, u.name, COALESCE(t.status, 'draft') AS status FROM users u
       LEFT JOIN timesheets t ON t.user_id = u.id AND t.week_start = $2
       WHERE u.active AND ${team.sql} AND COALESCE(t.status, 'draft') IN ('draft', 'rejected')
       ORDER BY u.name`, [...team.params, lastWeek],
    ),
  ]);
  res.render('approvals', {
    title: 'Approvals', pending: pending.rows, recent: recent.rows, missing: missing.rows, lastWeek,
  });
});

async function loadSheet(req, res) {
  const { rows } = await query(
    `SELECT t.*, u.name, u.email, u.manager_id, r.name AS reviewer
     FROM timesheets t JOIN users u ON u.id = t.user_id LEFT JOIN users r ON r.id = t.reviewed_by
     WHERE t.id = $1`, [toInt(req.params.id)],
  );
  const sheet = rows[0];
  if (!sheet || !canReview(req.user, { id: sheet.user_id, manager_id: sheet.manager_id })) {
    res.status(404).render('error', { title: 'Not found', message: 'Timesheet not found.' });
    return null;
  }
  return sheet;
}

router.get('/approvals/:id', async (req, res) => {
  const sheet = await loadSheet(req, res);
  if (!sheet) return;
  const days = dates.weekDays(sheet.week_start);
  const { rows: entries } = await query(
    `SELECT e.*, p.name AS project_name, p.code, c.name AS client_name
     FROM time_entries e JOIN projects p ON p.id = e.project_id LEFT JOIN clients c ON c.id = p.client_id
     WHERE e.user_id = $1 AND e.work_date BETWEEN $2 AND $3
     ORDER BY c.name NULLS FIRST, p.name, e.work_date, e.created_at`,
    [sheet.user_id, days[0], days[6]],
  );
  const rows = new Map();
  for (const e of entries) {
    if (!rows.has(e.project_id)) rows.set(e.project_id, { project: e, cells: {}, total: 0 });
    const r = rows.get(e.project_id);
    r.cells[e.work_date] = (r.cells[e.work_date] || 0) + e.hours;
    r.total += e.hours;
  }
  res.render('approval_detail', {
    title: `${sheet.name} · week of ${dates.format(sheet.week_start, { day: 'numeric', month: 'short' })}`,
    sheet, days, rows: [...rows.values()], entries,
  });
});

router.post('/approvals/:id/approve', async (req, res) => {
  const sheet = await loadSheet(req, res);
  if (!sheet) return;
  const { rowCount } = await query(
    `UPDATE timesheets SET status = 'approved', reviewed_by = $2, reviewed_at = now(), review_note = $3
     WHERE id = $1 AND status = 'submitted'`, [sheet.id, req.user.id, str(req.body.note, 1000) || null],
  );
  req.flash(rowCount ? 'success' : 'error', rowCount ? `Approved ${sheet.name}'s week.` : 'Only submitted timesheets can be approved.');
  res.redirect(rowCount ? '/approvals' : `/approvals/${sheet.id}`);
});

router.post('/approvals/:id/reject', async (req, res) => {
  const sheet = await loadSheet(req, res);
  if (!sheet) return;
  const note = str(req.body.note, 1000);
  if (!note) {
    req.flash('error', 'Add a note explaining what needs to change.');
    return res.redirect(`/approvals/${sheet.id}`);
  }
  const { rows: billed } = await query(
    `SELECT count(*)::int AS n FROM time_entries
     WHERE user_id = $1 AND work_date BETWEEN $2 AND $2::date + 6 AND proforma_id IS NOT NULL`,
    [sheet.user_id, sheet.week_start],
  );
  if (billed[0].n) {
    req.flash('error', 'Hours from this week are already on a proforma. Cancel that proforma first.');
    return res.redirect(`/approvals/${sheet.id}`);
  }
  const { rowCount } = await query(
    `UPDATE timesheets SET status = 'rejected', reviewed_by = $2, reviewed_at = now(), review_note = $3
     WHERE id = $1 AND status IN ('submitted', 'approved')`, [sheet.id, req.user.id, note],
  );
  req.flash(rowCount ? 'success' : 'error', rowCount ? `Sent ${sheet.name}'s week back for changes.` : 'This timesheet cannot be sent back.');
  res.redirect('/approvals');
});

module.exports = router;
