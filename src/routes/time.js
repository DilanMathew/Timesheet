const express = require('express');
const { query, transaction } = require('../db');
const { requireLogin } = require('../middleware');
const dates = require('../dates');
const {
  parseHours, round2, toInt, str, getSheet, isLocked, activeProjects,
} = require('../util');

const router = express.Router();
router.use(['/day', '/week'], requireLogin);

function pickDate(s) {
  return dates.isValid(s) ? s : dates.today();
}

async function dayTotals(userId, from, to, db = { query }) {
  const { rows } = await db.query(
    `SELECT work_date, sum(hours) AS hours FROM time_entries
     WHERE user_id = $1 AND work_date BETWEEN $2 AND $3 GROUP BY work_date`,
    [userId, from, to],
  );
  return Object.fromEntries(rows.map((r) => [r.work_date, r.hours]));
}

async function lockedMessage(req, res, date) {
  req.flash('error', 'This week has been submitted or approved and can no longer be changed.');
  res.redirect(`/day?date=${date}`);
}

// ---------- Daily view ----------

router.get('/day', async (req, res) => {
  const date = pickDate(req.query.date);
  const ws = dates.weekStart(date);
  const [sheet, projects, totals, entries] = await Promise.all([
    getSheet(req.user.id, ws),
    activeProjects(),
    dayTotals(req.user.id, ws, dates.addDays(ws, 6)),
    query(
      `SELECT e.*, p.name AS project_name, p.code, c.name AS client_name
       FROM time_entries e JOIN projects p ON p.id = e.project_id
       LEFT JOIN clients c ON c.id = p.client_id
       WHERE e.user_id = $1 AND e.work_date = $2 ORDER BY e.created_at`,
      [req.user.id, date],
    ).then((r) => r.rows),
  ]);
  res.render('day', {
    title: dates.format(date, { weekday: 'long', day: 'numeric', month: 'long' }),
    date, ws, days: dates.weekDays(ws), totals, sheet, locked: isLocked(sheet), projects, entries,
    editId: toInt(req.query.edit),
  });
});

async function validateEntry(req, body, userId, excludeId) {
  const date = body.date;
  if (!dates.isValid(date)) return { error: 'Invalid date.' };
  const projectId = toInt(body.project_id);
  const { rows } = await query('SELECT id FROM projects WHERE id = $1 AND active', [projectId]);
  if (!rows[0]) return { error: 'Choose a project.' };
  const hours = parseHours(body.hours);
  if (hours === null || hours <= 0) return { error: 'Enter hours between 0 and 24, e.g. 7.5 or 7:30.' };
  const { rows: t } = await query(
    'SELECT COALESCE(sum(hours), 0) AS h FROM time_entries WHERE user_id = $1 AND work_date = $2 AND id <> $3',
    [userId, date, excludeId || 0],
  );
  if (t[0].h + hours > 24) return { error: 'A day cannot have more than 24 hours.' };
  return { date, projectId, hours, notes: str(body.notes, 1000) || null };
}

router.post('/day/entries', async (req, res) => {
  const v = await validateEntry(req, req.body, req.user.id);
  const back = `/day?date=${pickDate(req.body.date)}`;
  if (v.error) { req.flash('error', v.error); return res.redirect(back); }
  if (isLocked(await getSheet(req.user.id, dates.weekStart(v.date)))) return lockedMessage(req, res, v.date);
  await query(
    'INSERT INTO time_entries (user_id, project_id, work_date, hours, notes) VALUES ($1, $2, $3, $4, $5)',
    [req.user.id, v.projectId, v.date, v.hours, v.notes],
  );
  res.redirect(back);
});

async function ownEntry(req) {
  const { rows } = await query('SELECT * FROM time_entries WHERE id = $1 AND user_id = $2', [toInt(req.params.id), req.user.id]);
  return rows[0];
}

router.post('/day/entries/:id', async (req, res) => {
  const entry = await ownEntry(req);
  if (!entry) return res.redirect('/day');
  if (isLocked(await getSheet(req.user.id, dates.weekStart(entry.work_date)))) return lockedMessage(req, res, entry.work_date);
  const v = await validateEntry(req, { ...req.body, date: entry.work_date }, req.user.id, entry.id);
  if (v.error) { req.flash('error', v.error); return res.redirect(`/day?date=${entry.work_date}&edit=${entry.id}`); }
  await query(
    'UPDATE time_entries SET project_id = $1, hours = $2, notes = $3, updated_at = now() WHERE id = $4',
    [v.projectId, v.hours, v.notes, entry.id],
  );
  res.redirect(`/day?date=${entry.work_date}`);
});

router.post('/day/entries/:id/delete', async (req, res) => {
  const entry = await ownEntry(req);
  if (!entry) return res.redirect('/day');
  if (isLocked(await getSheet(req.user.id, dates.weekStart(entry.work_date)))) return lockedMessage(req, res, entry.work_date);
  await query('DELETE FROM time_entries WHERE id = $1', [entry.id]);
  res.redirect(`/day?date=${entry.work_date}`);
});

// ---------- Weekly grid ----------

// Rows = projects with hours this week, plus any added via ?add=, plus last week's projects if ?copy=1.
async function weekGrid(userId, ws, extraProjectIds = []) {
  const days = dates.weekDays(ws);
  const { rows } = await query(
    `SELECT project_id, work_date, sum(hours) AS hours, count(*)::int AS n,
            string_agg(notes, '; ' ORDER BY created_at) FILTER (WHERE notes IS NOT NULL) AS notes
     FROM time_entries WHERE user_id = $1 AND work_date BETWEEN $2 AND $3
     GROUP BY project_id, work_date`,
    [userId, ws, days[6]],
  );
  const cells = {};
  for (const r of rows) (cells[r.project_id] ||= {})[r.work_date] = r;
  const ids = [...new Set([...Object.keys(cells).map(Number), ...extraProjectIds])];
  let projects = [];
  if (ids.length) {
    ({ rows: projects } = await query(
      `SELECT p.id, p.name, p.code, p.active, c.name AS client_name
       FROM projects p LEFT JOIN clients c ON c.id = p.client_id
       WHERE p.id = ANY($1) ORDER BY c.name NULLS FIRST, p.name`,
      [ids],
    ));
  }
  return { days, cells, projects };
}

router.get('/week', async (req, res) => {
  const ws = dates.weekStart(pickDate(req.query.date));
  let add = [].concat(req.query.add || []).map(toInt).filter(Boolean);
  if (req.query.copy) {
    const { rows } = await query(
      'SELECT DISTINCT e.project_id FROM time_entries e JOIN projects p ON p.id = e.project_id WHERE e.user_id = $1 AND e.work_date BETWEEN $2 AND $3 AND p.active',
      [req.user.id, dates.addDays(ws, -7), dates.addDays(ws, -1)],
    );
    add = add.concat(rows.map((r) => r.project_id));
  }
  const [grid, sheet, projects] = await Promise.all([
    weekGrid(req.user.id, ws, add),
    getSheet(req.user.id, ws),
    activeProjects(),
  ]);
  res.render('week', {
    title: `Week of ${dates.format(ws, { day: 'numeric', month: 'long', year: 'numeric' })}`,
    ws, ...grid, sheet, locked: isLocked(sheet), allProjects: projects, today: dates.today(),
  });
});

router.post('/week', async (req, res) => {
  const ws = dates.isValid(req.body.week) ? dates.weekStart(req.body.week) : null;
  if (!ws) return res.redirect('/week');
  const back = `/week?date=${ws}`;
  const days = dates.weekDays(ws);
  const input = req.body.h && typeof req.body.h === 'object' ? req.body.h : {};

  try {
    await transaction(async (db) => {
      // Lock the week row so a concurrent submit cannot slip in.
      await db.query(
        `INSERT INTO timesheets (user_id, week_start) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [req.user.id, ws],
      );
      const { rows: [sheet] } = await db.query(
        'SELECT * FROM timesheets WHERE user_id = $1 AND week_start = $2 FOR UPDATE', [req.user.id, ws],
      );
      if (isLocked(sheet)) throw new UserError('This week has been submitted or approved and can no longer be changed.');

      const { rows: existing } = await db.query(
        `SELECT project_id, work_date, sum(hours) AS hours, count(*)::int AS n
         FROM time_entries WHERE user_id = $1 AND work_date BETWEEN $2 AND $3 GROUP BY project_id, work_date`,
        [req.user.id, ws, days[6]],
      );
      const current = {};
      for (const r of existing) current[`${r.project_id}|${r.work_date}`] = r;

      // Parse the submitted grid.
      const wanted = { ...Object.fromEntries(existing.map((r) => [`${r.project_id}|${r.work_date}`, r.hours])) };
      for (const [pidRaw, row] of Object.entries(input)) {
        const pid = toInt(String(pidRaw).replace(/^p/, ""));
        if (!pid || !row || typeof row !== 'object') continue;
        for (const d of days) {
          if (!(d in row)) continue;
          const h = parseHours(row[d]);
          if (h === null) throw new UserError(`"${String(row[d]).slice(0, 10)}" is not a valid number of hours.`);
          wanted[`${pid}|${d}`] = h;
        }
      }
      const perDay = {};
      for (const [k, h] of Object.entries(wanted)) {
        const d = k.split('|')[1];
        perDay[d] = round2((perDay[d] || 0) + h);
        if (perDay[d] > 24) throw new UserError(`${dates.format(d)} has more than 24 hours.`);
      }

      // New projects must be active.
      const newPids = [...new Set(Object.entries(wanted)
        .filter(([k, h]) => h > 0 && !current[k]).map(([k]) => Number(k.split('|')[0])))];
      if (newPids.length) {
        const { rows } = await db.query('SELECT id FROM projects WHERE id = ANY($1) AND active', [newPids]);
        if (rows.length !== newPids.length) throw new UserError('One of the projects is no longer active.');
      }

      for (const [k, h] of Object.entries(wanted)) {
        const [pid, d] = [Number(k.split('|')[0]), k.split('|')[1]];
        const cur = current[k];
        if (cur && round2(cur.hours) === h) continue;
        if (!cur) {
          if (h > 0) {
            await db.query(
              'INSERT INTO time_entries (user_id, project_id, work_date, hours) VALUES ($1, $2, $3, $4)',
              [req.user.id, pid, d, h],
            );
          }
        } else if (h === 0) {
          await db.query('DELETE FROM time_entries WHERE user_id = $1 AND project_id = $2 AND work_date = $3', [req.user.id, pid, d]);
        } else if (cur.n === 1) {
          await db.query(
            'UPDATE time_entries SET hours = $4, updated_at = now() WHERE user_id = $1 AND project_id = $2 AND work_date = $3',
            [req.user.id, pid, d, h],
          );
        } else {
          // Several entries collapse into one, keeping their notes.
          const { rows: removed } = await db.query(
            `DELETE FROM time_entries WHERE user_id = $1 AND project_id = $2 AND work_date = $3
             RETURNING notes`, [req.user.id, pid, d],
          );
          const notes = removed.map((x) => x.notes).filter(Boolean).join('; ') || null;
          await db.query(
            'INSERT INTO time_entries (user_id, project_id, work_date, hours, notes) VALUES ($1, $2, $3, $4, $5)',
            [req.user.id, pid, d, h, notes],
          );
        }
      }

      if (req.body.action === 'submit') {
        const total = Object.values(perDay).reduce((a, b) => a + b, 0);
        if (total <= 0) throw new UserError('Add some hours before submitting the week.');
        await db.query(
          `UPDATE timesheets SET status = 'submitted', submitted_at = now(), reviewed_by = NULL, reviewed_at = NULL
           WHERE id = $1`, [sheet.id],
        );
      }
    });
  } catch (err) {
    if (!(err instanceof UserError)) throw err;
    req.flash('error', err.message);
    return res.redirect(back);
  }
  req.flash('success', req.body.action === 'submit' ? 'Week submitted for approval.' : 'Saved.');
  res.redirect(back);
});

router.post('/week/recall', async (req, res) => {
  const ws = dates.isValid(req.body.week) ? dates.weekStart(req.body.week) : dates.weekStart(dates.today());
  const { rowCount } = await query(
    `UPDATE timesheets SET status = 'draft', submitted_at = NULL
     WHERE user_id = $1 AND week_start = $2 AND status = 'submitted'`,
    [req.user.id, ws],
  );
  req.flash(rowCount ? 'success' : 'error', rowCount ? 'Submission withdrawn. You can edit the week again.' : 'Only a submitted (not yet approved) week can be withdrawn.');
  res.redirect(`/week?date=${ws}`);
});

class UserError extends Error {}

module.exports = router;
