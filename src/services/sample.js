// Sample data: four projects for three customers, a small sample team, four
// weeks of timesheets, activities, ratings and automation rules. Everything is
// marked is_sample so removeAll() takes it out again. Sample team members get
// a random password nobody knows, so they cannot sign in.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const U = require('../util');
const T = require('./tasks');

const TEAM = [
  ['Priya Shah', 'priya.shah', 2], ['Marco Rossi', 'marco.rossi', 6], ['Aisha Bello', 'aisha.bello', 8], ['Tom Becker', 'tom.becker', 3],
];
const CUSTOMERS = [
  ['Northwind Traders', 'office@northwind.example.com', '+1 555 0100', '12 Harbour Road, Seattle'],
  ['Globex Corporation', 'web@globex.example.com', '+1 555 0142', '400 Market Street, Springfield'],
  ['Bluebird Café', 'hello@bluebird.example.com', '+1 555 0177', '8 Elm Street, Portland'],
];
const TAGS = [['Design', 7], ['Electrical', 3], ['Furniture', 4], ['Urgent', 1], ['Bug', 1], ['Feature', 6], ['Content', 9], ['Billing', 5], ['Question', 10]];

async function exists(db) {
  const { rows } = await db.query('SELECT 1 FROM projects WHERE is_sample LIMIT 1');
  return rows.length > 0;
}

async function loadAll(db, admin) {
  if (await exists(db)) return null;
  const d = (n) => U.addDays(U.today(), n);
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

  // People: index 0 is the person loading the data.
  const people = [admin.id];
  for (const [name, handle, color] of TEAM) {
    const email = `${handle}@sample.invalid`;
    const { rows: [u] } = await db.query(`INSERT INTO users (name, email, password_hash, role, color, is_sample, hours_target)
      VALUES ($1, $2, $3, 'user', $4, TRUE, $5) ON CONFLICT (email) DO UPDATE SET active = TRUE RETURNING id`,
    [name, email, await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 8), color, [160, 140, 160, 120][people.length - 1]]);
    people.push(u.id);
  }
  const customers = [];
  for (const [name, email, phone, address] of CUSTOMERS) {
    const { rows: [c] } = await db.query('INSERT INTO partners (name, email, phone, address, is_sample) VALUES ($1, $2, $3, $4, TRUE) RETURNING id', [name, email, phone, address]);
    customers.push(c.id);
  }
  const tags = {};
  for (const [name, color] of TAGS) {
    const { rows: [old] } = await db.query('SELECT id FROM tags WHERE lower(name) = lower($1)', [name]);
    tags[name] = old ? old.id : (await db.query('INSERT INTO tags (name, color, is_sample) VALUES ($1, $2, TRUE) RETURNING id', [name, color])).rows[0].id;
  }
  const pstages = (await db.query('SELECT id, name FROM project_stages ORDER BY sequence, id')).rows;
  const pstage = (i) => (pstages[Math.min(i, pstages.length - 1)] || {}).id || null;
  const types = Object.fromEntries((await db.query('SELECT id, name FROM activity_types')).rows.map((r) => [r.name, r.id]));
  const allTasks = [];

  async function project(o) {
    const { rows: [p] } = await db.query(`INSERT INTO projects (name, partner_id, manager_id, stage_id, date_start, date_end, allocated_hours, description, status,
        color, task_label, ratings_enabled, form_token, is_sample, sequence)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, TRUE, $14) RETURNING id`,
    [o.name, o.customer ?? null, people[o.manager], pstage(o.pstage), d(o.start), d(o.end), o.hours, o.description, o.status, o.color,
      o.label || 'Tasks', Boolean(o.ratings), o.webform ? crypto.randomBytes(16).toString('hex') : null, o.seq]);
    const stages = {};
    for (const [i, s] of o.stages.entries()) {
      const [name, fold, rating] = [].concat(s);
      stages[name] = (await db.query('INSERT INTO task_stages (project_id, name, sequence, fold, rating_request) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [p.id, name, i + 1, Boolean(fold), Boolean(rating)])).rows[0].id;
    }
    const ms = {};
    for (const [name, days, reached] of o.milestones || []) {
      ms[name] = (await db.query('INSERT INTO milestones (project_id, name, deadline, reached, reached_at) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [p.id, name, d(days), Boolean(reached), reached ? new Date() : null])).rows[0].id;
    }
    if (o.fav) await db.query('INSERT INTO project_favorites VALUES ($1, $2) ON CONFLICT DO NOTHING', [p.id, admin.id]);
    const tasks = {};
    for (const [i, t] of o.tasks.entries()) {
      const closed = ['done', 'cancelled'].includes(t.state);
      const { rows: [row] } = await db.query(`INSERT INTO tasks (project_id, stage_id, parent_id, milestone_id, partner_id, name, description, priority, state,
          deadline, date_start, date_end, allocated_hours, created_by, sequence, closed_at, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, now() - make_interval(days => $17)) RETURNING id`,
      [p.id, stages[t.stage], t.parent ? tasks[t.parent] : null, t.ms ? ms[t.ms] : null, t.customer ?? o.customer ?? null, t.name, t.desc || '',
        Boolean(t.star), t.state || 'in_progress', t.due == null ? null : d(t.due), t.from == null ? null : d(t.from), t.to == null ? null : d(t.to),
        t.hours || 0, people[o.manager], i, closed ? new Date() : null, t.age ?? 20]);
      tasks[t.key || t.name] = row.id;
      const who = t.who || [];
      for (const w of who) await db.query('INSERT INTO task_assignees VALUES ($1, $2) ON CONFLICT DO NOTHING', [row.id, people[w]]);
      for (const g of t.tags || []) await db.query('INSERT INTO task_tags VALUES ($1, $2) ON CONFLICT DO NOTHING', [row.id, tags[g]]);
      await T.follow(db, row.id, [people[o.manager], ...who.map((w) => people[w])]);
      await db.query("INSERT INTO messages (task_id, author_id, kind, body, created_at) VALUES ($1, $2, 'note', 'Task created.', now() - make_interval(days => $3))",
        [row.id, people[o.manager], t.age ?? 20]);
      if (t.email) {
        await db.query("INSERT INTO messages (task_id, author_email, kind, body, created_at) VALUES ($1, $2, 'message', $3, now() - make_interval(days => $4))",
          [row.id, t.email[0], t.email[1], t.age ?? 20]);
      }
      allTasks.push({ id: row.id, project: p.id, who: who.length ? who : [o.manager], state: t.state || 'in_progress', hours: t.hours || 0, name: t.name });
    }
    for (const [a, b] of o.deps || []) await db.query('INSERT INTO task_dependencies VALUES ($1, $2)', [tasks[a], tasks[b]]);
    for (const [days, status, progress, name, text] of o.updates || []) {
      await db.query('INSERT INTO project_updates (project_id, author_id, name, status, progress, description, date) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [p.id, people[o.manager], name, status, progress, text, d(days)]);
    }
    return { id: p.id, stages, tasks };
  }

  // 1. Office renovation: a fit-out with milestones and dependencies.
  const office = await project({
    name: 'Office Renovation', customer: customers[0], manager: 0, pstage: 1, start: -21, end: 40, hours: 160, status: 'on_track', color: 6, fav: true, seq: 1, ratings: true,
    description: 'Refit of the Northwind second floor: open-plan area, two meeting rooms and new lighting.',
    stages: ['Backlog', 'To Do', 'In Progress', 'Review', ['Done', false, true], ['Cancelled', true]],
    milestones: [['Design approved', 3], ['Works complete', 35]],
    tasks: [
      { key: 'brief', stage: 'Done', name: 'Collect the client brief', state: 'done', due: -15, from: -21, to: -15, hours: 6, who: [0], ms: 'Design approved', age: 21 },
      { key: 'survey', stage: 'Done', name: 'Site survey and measurements', state: 'done', due: -12, from: -14, to: -12, hours: 8, who: [2], ms: 'Design approved', tags: ['Design'] },
      { key: 'layout', stage: 'Review', name: 'Draft the floor layout', state: 'changes_requested', due: 2, from: -10, to: 2, hours: 16, who: [0, 2], tags: ['Design'], star: true, ms: 'Design approved',
        desc: '## Layout\nThree options for the open-plan area.\n\n- [x] Measure the space\n- [x] Option A: hot desks\n- [ ] Option B: team pods\n- [ ] Option C: mixed' },
      { key: 'palette', stage: 'Review', name: 'Choose colours and finishes', state: 'approved', due: 4, from: -4, to: 4, hours: 8, who: [2], tags: ['Design'], ms: 'Design approved' },
      { key: 'wiring', stage: 'In Progress', name: 'Rewire the meeting rooms', due: -1, from: -3, to: 9, hours: 32, who: [3], tags: ['Electrical', 'Urgent'], star: true, ms: 'Works complete',
        desc: 'Coordinate with the building manager before switching off power.' },
      { key: 'w1', parent: 'wiring', stage: 'In Progress', name: 'Room A sockets', state: 'done', hours: 8, who: [3] },
      { key: 'w2', parent: 'wiring', stage: 'In Progress', name: 'Room B sockets', hours: 8, who: [3] },
      { key: 'w3', parent: 'wiring', stage: 'In Progress', name: 'Test and certify', hours: 6, who: [3] },
      { key: 'desks', stage: 'To Do', name: 'Order desks and chairs', due: 8, from: 5, to: 12, hours: 4, who: [0], tags: ['Furniture'], ms: 'Works complete' },
      { key: 'install', stage: 'To Do', name: 'Install furniture', due: 22, from: 15, to: 22, hours: 24, who: [3, 4], tags: ['Furniture'], ms: 'Works complete' },
      { key: 'lights', stage: 'Backlog', name: 'Replace ceiling lights', from: 10, to: 16, due: 16, hours: 12, who: [3], tags: ['Electrical'] },
      { key: 'signs', stage: 'Backlog', name: 'Wayfinding signage', hours: 6, tags: ['Design'] },
      { key: 'clean', stage: 'Backlog', name: 'Weekly site clean-up', due: 3, hours: 2, who: [4] },
      { key: 'lobby', stage: 'Cancelled', name: 'Repaint the lobby', state: 'cancelled', hours: 10 },
    ],
    deps: [['install', 'desks'], ['palette', 'layout']],
    updates: [[-8, 'on_track', 20, 'Week 1 update', 'Brief signed off and the site surveyed.\n\n## Next steps\n- Layout options\n- Electrical plan'],
      [-1, 'on_track', 40, 'Week 2 update', 'Design is in review. Electrical work started on time.']],
  });

  // 2. Website redesign: a software-style board.
  const web = await project({
    name: 'Website Redesign', customer: customers[1], manager: 1, pstage: 1, start: -28, end: 30, hours: 240, status: 'at_risk', color: 7, fav: true, seq: 2, webform: true, ratings: true,
    description: 'New website for Globex: fresh design, faster pages and a new content system.',
    stages: ['Backlog', 'Design', 'Development', 'Testing', ['Done', false, true]],
    milestones: [['Designs signed off', -6, true], ['Beta launch', 12], ['Go live', 28]],
    tasks: [
      { key: 'wire', stage: 'Done', name: 'Wireframes for key pages', state: 'done', due: -18, from: -26, to: -18, hours: 20, who: [2], tags: ['Design'], ms: 'Designs signed off' },
      { key: 'mock', stage: 'Done', name: 'Visual design mock-ups', state: 'done', due: -8, from: -18, to: -8, hours: 30, who: [2], tags: ['Design'], ms: 'Designs signed off' },
      { key: 'cms', stage: 'Development', name: 'Set up the content system', due: 3, from: -7, to: 3, hours: 24, who: [1], tags: ['Feature'], ms: 'Beta launch' },
      { key: 'home', stage: 'Development', name: 'Build the home page', due: 5, from: -4, to: 5, hours: 20, who: [1, 0], tags: ['Feature'], star: true, ms: 'Beta launch',
        desc: '- [x] Hero section\n- [x] Product grid\n- [ ] News feed\n- [ ] Footer and legal links' },
      { key: 'blog', stage: 'Design', name: 'Blog page design', state: 'approved', due: 6, from: 0, to: 6, hours: 10, who: [2], tags: ['Design'] },
      { key: 'copy', stage: 'Design', name: 'Rewrite the About us copy', state: 'changes_requested', due: 1, hours: 6, who: [0], tags: ['Content'] },
      { key: 'speed', stage: 'Testing', name: 'Page speed below 2 seconds', due: 9, hours: 12, who: [1], tags: ['Feature'], ms: 'Beta launch' },
      { key: 'menu', stage: 'Testing', name: 'Mobile menu does not close', due: -2, hours: 3, who: [1], tags: ['Bug', 'Urgent'], star: true, age: 4 },
      { key: 'forms', stage: 'Backlog', name: 'Contact form with spam protection', hours: 8, tags: ['Feature'], ms: 'Go live' },
      { key: 'seo', stage: 'Backlog', name: 'Redirects from old pages', hours: 6, who: [1], tags: ['Content'], ms: 'Go live' },
      { key: 'launch', stage: 'Backlog', name: 'Launch checklist', due: 27, hours: 4, who: [1], ms: 'Go live',
        desc: '- [ ] DNS switch\n- [ ] SSL certificate\n- [ ] Analytics\n- [ ] Announce to customers' },
    ],
    deps: [['home', 'cms'], ['launch', 'speed']],
    updates: [[-3, 'at_risk', 45, 'Sprint 3 review', 'The content system took longer than planned. Beta launch may slip by a few days.\n\n## Next steps\n- Finish the home page\n- Fix the mobile menu']],
  });

  // 3. Customer support: tickets from email and the web form, with ratings.
  const support = await project({
    name: 'Customer Support', customer: customers[2], manager: 4, pstage: 1, start: -60, end: 200, hours: 0, status: 'on_track', color: 4, seq: 3, label: 'Tickets', webform: true, ratings: true,
    description: 'Support requests from Bluebird Café staff, by email and through the web form.',
    stages: ['New', 'In Progress', 'Waiting on customer', ['Solved', false, true], ['Closed', true]],
    tasks: [
      { stage: 'New', name: 'Card reader shows an error', hours: 1, tags: ['Urgent'], star: true, age: 0, email: ['Lena Park <lena@bluebird.example.com>', '**Email:** Card reader shows an error\n\nSince this morning the card reader at till 2 says "connection lost".'] },
      { stage: 'New', name: 'How do I export last month’s sales?', hours: 0.5, tags: ['Question'], age: 1, email: ['Sam Ortiz <sam@bluebird.example.com>', '**Submitted through the web form.**\n\nI need the sales for November as a spreadsheet for our accountant.'] },
      { stage: 'In Progress', name: 'Menu prices not updating', due: 1, hours: 2, who: [4], tags: ['Bug'], age: 3 },
      { stage: 'In Progress', name: 'Add a new staff account', due: 0, hours: 0.5, who: [0], tags: ['Question'], age: 2 },
      { stage: 'Waiting on customer', name: 'Invoice address is wrong', hours: 1, who: [4], tags: ['Billing'], age: 6 },
      { stage: 'Solved', name: 'Printer prints blank receipts', state: 'done', hours: 1.5, who: [4], tags: ['Bug'], age: 9 },
      { stage: 'Solved', name: 'Reset the manager password', state: 'done', hours: 0.25, who: [0], tags: ['Question'], age: 12 },
      { stage: 'Solved', name: 'Wi-Fi drops in the evening', state: 'done', hours: 3, who: [3], age: 15 },
      { stage: 'Solved', name: 'Double charge on a card payment', state: 'done', hours: 2, who: [4], tags: ['Billing', 'Urgent'], age: 18 },
      { stage: 'Closed', name: 'Opening hours on the website', state: 'done', hours: 0.5, who: [2], tags: ['Content'], age: 25 },
    ],
  });

  // 4. Internal project, no customer.
  const app = await project({
    name: 'Mobile App Launch', manager: 1, pstage: 0, start: 0, end: 75, hours: 320, status: null, color: 9, seq: 4,
    description: 'Internal project: an ordering app for our customers. Planning phase.',
    stages: ['Ideas', 'Planned', 'In Progress', 'Done'],
    milestones: [['Prototype', 30], ['App store release', 70]],
    tasks: [
      { stage: 'Planned', name: 'Market research', due: 10, from: 1, to: 10, hours: 16, who: [0], ms: 'Prototype' },
      { stage: 'Planned', name: 'Pick a development framework', due: 14, from: 8, to: 14, hours: 8, who: [1], ms: 'Prototype' },
      { stage: 'In Progress', name: 'Weekly planning meeting', due: 2, hours: 1, who: [0, 1, 2], age: 7 },
      { stage: 'Ideas', name: 'Loyalty points in the app', hours: 0, tags: ['Feature'] },
      { stage: 'Ideas', name: 'Push notifications for offers', hours: 0, tags: ['Feature'] },
    ],
  });
  const weekly = (await db.query("SELECT id FROM tasks WHERE project_id = $1 AND name = 'Weekly planning meeting'", [app.id])).rows[0].id;
  const { rows: [rec] } = await db.query("INSERT INTO task_recurrences (every, unit) VALUES (1, 'week') RETURNING id");
  await db.query('UPDATE tasks SET recurrence_id = $1 WHERE id = $2', [rec.id, weekly]);

  // Timesheets: weekdays of the last four weeks, about 6-8 hours a day each.
  const lastMonday = U.addDays(U.weekStart(U.today()), 0);
  for (const [pi, uid] of people.entries()) {
    const mine = allTasks.filter((t) => t.who.includes(pi) && t.state !== 'cancelled');
    const pool = mine.length ? mine : allTasks.filter((t) => t.state !== 'cancelled');
    for (let n = -27; n <= 0; n += 1) {
      const date = d(n);
      const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
      if (wd === 0 || wd === 6) continue;
      if (pi > 0 && rnd() < 0.08) continue; // a day off now and then
      let left = n === 0 ? 2 + Math.round(rnd() * 3) : 6 + Math.round(rnd() * 4) / 2;
      while (left > 0) {
        const t = pool[Math.floor(rnd() * pool.length)];
        const h = Math.min(left, [1, 1.5, 2, 2.5, 3, 4][Math.floor(rnd() * 6)]);
        const old = date < lastMonday;
        await db.query(`INSERT INTO timesheets (user_id, project_id, task_id, date, hours, description, validated, validated_by, validated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [uid, t.project, t.id, date, h, ['Work on', 'Review of', 'Call about', 'Follow-up on', 'Progress on'][Math.floor(rnd() * 5)] + ` ${t.name.toLowerCase()}`,
          old && date < U.addDays(lastMonday, -7), old && date < U.addDays(lastMonday, -7) ? admin.id : null, old && date < U.addDays(lastMonday, -7) ? new Date() : null]);
        left -= h;
      }
    }
  }

  // Activities for the person loading the data and the team.
  const act = async (taskId, type, summary, days, who) => db.query('INSERT INTO activities (task_id, type_id, summary, due_date, user_id, created_by) VALUES ($1, $2, $3, $4, $5, $5)',
    [taskId, types[type], summary, d(days), people[who]]);
  await act(office.tasks.layout, 'Meeting', 'Walk the client through the layout options', 1, 0);
  await act(office.tasks.wiring, 'Call', 'Call the building manager about the power cut', -1, 0);
  await act(office.tasks.desks, 'Email', 'Ask three suppliers for quotes', 0, 0);
  await act(web.tasks.copy, 'To-Do', 'Send the new text to Globex for approval', 2, 0);
  await act(web.tasks.menu, 'To-Do', 'Reproduce on an iPhone', 0, 1);
  await act(web.tasks.home, 'Meeting', 'Demo to the Globex marketing team', 4, 0);
  const firstTicket = (await db.query("SELECT id FROM tasks WHERE project_id = $1 AND name = 'Card reader shows an error'", [support.id])).rows[0].id;
  await act(firstTicket, 'Call', 'Call Lena back', 0, 0);

  // Ratings on solved tickets and done tasks.
  const solved = (await db.query("SELECT t.id, t.partner_id FROM tasks t WHERE t.project_id = $1 AND t.state = 'done' ORDER BY t.id", [support.id])).rows;
  const answers = [[5, 'Fixed within the hour, thank you!'], [5, null], [3, 'Took two days, but it works now.'], [5, 'Very helpful on the phone.'], [1, 'Had to ask three times.']];
  for (const [i, t] of solved.entries()) {
    const [rating, feedback] = answers[i % answers.length];
    await db.query(`INSERT INTO ratings (task_id, partner_id, token, rating, feedback, requested_by, requested_at, rated_at)
      VALUES ($1, $2, $3, $4, $5, $6, now() - interval '3 days', now() - interval '2 days')`, [t.id, t.partner_id, crypto.randomBytes(16).toString('hex'), rating, feedback, admin.id]);
    await db.query("INSERT INTO messages (task_id, author_email, kind, body, created_at) VALUES ($1, 'Bluebird Café', 'message', $2, now() - interval '2 days')",
      [t.id, `**Customer rating: ${{ 5: '😊 Satisfied', 3: '😐 Okay', 1: '😞 Dissatisfied' }[rating]}**${feedback ? `\n${feedback}` : ''}`]);
  }
  await db.query(`INSERT INTO ratings (task_id, partner_id, token, rating, feedback, requested_by, rated_at)
    VALUES ($1, $2, $3, 5, 'Very clear brief, thank you!', $4, now()), ($5, $6, $7, 5, 'Love the new designs.', $4, now())`,
  [office.tasks.brief, customers[0], crypto.randomBytes(16).toString('hex'), admin.id, web.tasks.mock, customers[1], crypto.randomBytes(16).toString('hex')]);

  // Chatter on a few tasks.
  const msg = (taskId, who, body, kind = 'message', ago = 1) => db.query('INSERT INTO messages (task_id, author_id, kind, body, created_at) VALUES ($1, $2, $3, $4, now() - make_interval(hours => $5))',
    [taskId, people[who], kind, body, ago]);
  await msg(office.tasks.layout, 2, 'Client asked for more meeting space in option A.', 'message', 30);
  await db.query("INSERT INTO messages (task_id, author_id, kind, tracking, created_at) VALUES ($1, $2, 'tracking', $3, now() - interval '29 hours')",
    [office.tasks.layout, people[0], JSON.stringify([{ field: 'Status', old: 'In Progress', new: 'Changes Requested' }])]);
  await msg(web.tasks.menu, 1, 'Only happens on Safari. Looking into it.', 'note', 5);
  await msg(web.tasks.home, 0, 'Globex loved the hero section. They want the news feed **before** the beta.', 'message', 20);
  await msg(office.tasks.wiring, 3, 'Power cut is booked for Thursday 7am.', 'note', 26);

  // Automation rules for the sample projects.
  await db.query(`INSERT INTO automations (name, project_id, trigger, trigger_value, action, params, is_sample, runs) VALUES
    ('Sample: close tasks moved to Done', $1, 'stage', 'Done', 'set_state', '{"state":"done"}', TRUE, 4),
    ('Sample: urgent bugs get starred', $2, 'tag', $3, 'star', '{}', TRUE, 1),
    ('Sample: new tickets get a call', $4, 'created', NULL, 'activity', $5, TRUE, 2)`,
  [office.id, web.id, String(tags.Urgent), support.id, JSON.stringify({ type_id: types.Call, days: 0, summary: 'Call the customer back', user_id: null })]);
  return office.id;
}

async function removeAll(db) {
  await db.query('DELETE FROM automations WHERE is_sample');
  const { rowCount } = await db.query('DELETE FROM projects WHERE is_sample');
  await db.query('DELETE FROM partners WHERE is_sample');
  await db.query('DELETE FROM users WHERE is_sample');
  await db.query('DELETE FROM tags WHERE is_sample AND NOT EXISTS (SELECT 1 FROM task_tags tt WHERE tt.tag_id = tags.id) AND NOT EXISTS (SELECT 1 FROM project_tags pt WHERE pt.tag_id = tags.id)');
  await db.query('DELETE FROM task_recurrences r WHERE NOT EXISTS (SELECT 1 FROM tasks t WHERE t.recurrence_id = r.id)');
  return rowCount;
}

module.exports = { loadAll, removeAll, exists };
