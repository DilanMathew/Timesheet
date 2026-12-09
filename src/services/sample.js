// Optional sample project, so a new install has something to click through.
// It creates no user accounts: everything is assigned to the person loading it.
const U = require('../util');
const T = require('./tasks');

async function load(db, user) {
  const d = (n) => U.addDays(U.today(), n);
  const { rows: [partner] } = await db.query("INSERT INTO partners (name, email, phone) VALUES ('Sample Customer Ltd', 'contact@example.com', '+1 555 0100') RETURNING id");
  const { rows: [stage] } = await db.query('SELECT id FROM project_stages ORDER BY sequence, id LIMIT 1');
  const { rows: [p] } = await db.query(`INSERT INTO projects (name, partner_id, manager_id, stage_id, date_start, date_end, allocated_hours, description, status, color, sequence)
    VALUES ('Sample: Office Renovation', $1, $2, $3, $4, $5, 120, 'A sample project to try the boards, views and chatter. Delete it whenever you like.', 'on_track', 6, 0) RETURNING id`,
  [partner.id, user.id, stage ? stage.id : null, d(-14), d(45)]);
  await db.query('INSERT INTO project_favorites VALUES ($1, $2)', [p.id, user.id]);

  const stages = {};
  for (const [i, [name, fold]] of [['Backlog', false], ['To Do', false], ['In Progress', false], ['Review', false], ['Done', false], ['Cancelled', true]].entries()) {
    const { rows: [s] } = await db.query('INSERT INTO task_stages (project_id, name, sequence, fold) VALUES ($1, $2, $3, $4) RETURNING id', [p.id, name, i + 1, fold]);
    stages[name] = s.id;
  }
  const tags = {};
  for (const [i, name] of ['Design', 'Electrical', 'Furniture', 'Urgent'].entries()) {
    const { rows: [g] } = await db.query(`INSERT INTO tags (name, color) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [name, [7, 3, 4, 1][i]]);
    tags[name] = g.id;
  }
  const ms = {};
  for (const [name, days] of [['Design approved', 5], ['Works complete', 35]]) {
    const { rows: [m] } = await db.query('INSERT INTO milestones (project_id, name, deadline) VALUES ($1, $2, $3) RETURNING id', [p.id, name, d(days)]);
    ms[name] = m.id;
  }

  const tasks = {};
  const add = async (key, o) => {
    const { rows: [t] } = await db.query(`INSERT INTO tasks (project_id, stage_id, parent_id, milestone_id, partner_id, name, description, priority, state,
        deadline, date_start, date_end, allocated_hours, created_by, sequence, closed_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, CASE WHEN $9 IN ('done', 'cancelled') THEN now() END) RETURNING id`,
    [p.id, stages[o.stage], o.parent ? tasks[o.parent] : null, o.milestone ? ms[o.milestone] : null, partner.id, o.name, o.description || '',
      Boolean(o.star), o.state || 'in_progress', o.deadline ?? null, o.start ?? null, o.end ?? null, o.hours || 0, user.id, o.seq || 0]);
    tasks[key] = t.id;
    if (o.mine !== false) await db.query('INSERT INTO task_assignees VALUES ($1, $2)', [t.id, user.id]);
    for (const g of o.tags || []) await db.query('INSERT INTO task_tags VALUES ($1, $2)', [t.id, tags[g]]);
    await T.follow(db, t.id, [user.id]);
    await T.note(db, t.id, user.id, 'Task created.');
    return t.id;
  };

  await add('brief', { stage: 'Done', name: 'Collect the client brief', state: 'done', deadline: d(-10), start: d(-14), end: d(-10), hours: 4, milestone: 'Design approved' });
  await add('layout', {
    stage: 'Review', name: 'Draft the floor layout', state: 'changes_requested', deadline: d(2), start: d(-8), end: d(2), hours: 12, tags: ['Design'], star: true, milestone: 'Design approved',
    description: '## Layout\nThree options for the open-plan area.\n\n- [x] Measure the space\n- [x] Option A: hot desks\n- [ ] Option B: team pods\n- [ ] Option C: mixed',
  });
  await add('palette', { stage: 'Review', name: 'Choose colours and finishes', state: 'approved', deadline: d(4), start: d(-3), end: d(4), hours: 6, tags: ['Design'], milestone: 'Design approved' });
  await add('wiring', {
    stage: 'In Progress', name: 'Rewire the meeting rooms', deadline: d(-1), start: d(-2), end: d(9), hours: 24, tags: ['Electrical', 'Urgent'], star: true, milestone: 'Works complete',
    description: 'Coordinate with the building manager before switching off power.',
  });
  await add('wiring1', { stage: 'In Progress', parent: 'wiring', name: 'Room A sockets', state: 'done', hours: 6 });
  await add('wiring2', { stage: 'In Progress', parent: 'wiring', name: 'Room B sockets', hours: 6 });
  await add('wiring3', { stage: 'In Progress', parent: 'wiring', name: 'Test and certify', hours: 4 });
  await add('desks', { stage: 'To Do', name: 'Order desks and chairs', deadline: d(8), start: d(5), end: d(12), hours: 3, tags: ['Furniture'], milestone: 'Works complete' });
  await add('install', { stage: 'To Do', name: 'Install furniture', deadline: d(20), start: d(15), end: d(22), hours: 16, tags: ['Furniture'], milestone: 'Works complete' });
  await add('lights', { stage: 'Backlog', name: 'Replace ceiling lights', start: d(10), end: d(16), deadline: d(16), hours: 10, tags: ['Electrical'], mine: false });
  await add('signage', { stage: 'Backlog', name: 'Wayfinding signage', hours: 5, tags: ['Design'], mine: false });
  await add('cleanup', { stage: 'Backlog', name: 'Weekly site clean-up', deadline: d(3), hours: 2 });
  await add('old', { stage: 'Cancelled', name: 'Repaint the lobby', state: 'cancelled', hours: 8 });

  await db.query('INSERT INTO task_dependencies VALUES ($1, $2), ($3, $4)', [tasks.install, tasks.desks, tasks.palette, tasks.layout]);
  const { rows: [rec] } = await db.query("INSERT INTO task_recurrences (every, unit) VALUES (1, 'week') RETURNING id");
  await db.query('UPDATE tasks SET recurrence_id = $1 WHERE id = $2', [rec.id, tasks.cleanup]);

  const types = Object.fromEntries((await db.query('SELECT id, name FROM activity_types')).rows.map((r) => [r.name, r.id]));
  const act = (task, type, summary, days) => db.query('INSERT INTO activities (task_id, type_id, summary, due_date, user_id, created_by) VALUES ($1, $2, $3, $4, $5, $5)',
    [tasks[task], types[type], summary, d(days), user.id]);
  await act('layout', 'Meeting', 'Walk the client through the layout options', 1);
  await act('wiring', 'Call', 'Call the building manager about the power cut', -1);
  await act('desks', 'Email', 'Ask for three quotes', 0);
  await act('install', 'To-Do', 'Book the installers', 6);

  await T.note(db, tasks.layout, user.id, 'Client asked for more meeting space in option A.', 'message');
  await T.track(db, tasks.layout, user.id, [{ field: 'Status', old: 'In Progress', new: 'Changes Requested' }]);
  // Stage 2: time logged over the last two weeks, a rating and a rule.
  await db.query('UPDATE projects SET ratings_enabled = TRUE WHERE id = $1', [p.id]);
  await db.query('UPDATE task_stages SET rating_request = TRUE WHERE id = $1', [stages.Done]);
  const log = [['brief', -13, 2.5, 'Kick-off meeting with the client'], ['brief', -12, 1.5, 'Wrote up the brief'],
    ['layout', -8, 3, 'Measured the space'], ['layout', -7, 4, 'Option A drawings'], ['layout', -6, 2.5, 'Option B drawings'],
    ['palette', -3, 2, 'Sample boards'], ['wiring', -2, 6, 'Room A sockets'], ['wiring', -1, 5.5, 'Room B first fix'],
    ['desks', -1, 1, 'Supplier calls'], ['layout', 0, 1.5, 'Client feedback']];
  for (const [task, day, hours, desc] of log) {
    const date = d(day);
    const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
    await db.query('INSERT INTO timesheets (user_id, project_id, task_id, date, hours, description, validated, validated_by, validated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [user.id, p.id, tasks[task], wd === 0 ? d(day - 2) : wd === 6 ? d(day - 1) : date, hours, desc, day < -7, day < -7 ? user.id : null, day < -7 ? new Date() : null]);
  }
  await db.query(`INSERT INTO ratings (task_id, partner_id, token, rating, feedback, requested_by, rated_at)
    VALUES ($1, $2, md5(random()::text), 5, 'Very clear brief, thank you!', $3, now())`, [tasks.brief, partner.id, user.id]);
  await db.query(`INSERT INTO automations (name, project_id, trigger, trigger_value, action, params)
    VALUES ('Sample: close tasks moved to Done', $1, 'stage', 'Done', 'set_state', '{"state":"done"}')`, [p.id]);

  await db.query(`INSERT INTO project_updates (project_id, author_id, name, status, progress, description, date)
    VALUES ($1, $2, 'Week 2 update', 'on_track', 35, 'Design is in review. Electrical work started on time.', $3)`, [p.id, user.id, d(-1)]);
  return p.id;
}

module.exports = { load };
