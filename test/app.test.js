// End-to-end test over HTTP against a throwaway database.
// Run with: TEST_DATABASE_URL=postgres://.../empty_db npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  test('end-to-end (skipped: set TEST_DATABASE_URL to an empty, throwaway database)', { skip: true }, () => {});
  return;
}
process.env.DATABASE_URL = url;
process.env.INBOUND_EMAIL_TOKEN = 'test-inbound-token';
const { pool, migrate } = require('../src/db');
const { createApp } = require('../src/app');

let server;
let base;

class Client {
  constructor() { this.cookie = ''; this.csrf = ''; }
  async req(method, path, { form, json, follow = false } = {}) {
    const headers = { cookie: this.cookie };
    let body;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams({ _csrf: this.csrf, ...form }).toString(); }
    if (form && Array.isArray(form)) body = new URLSearchParams([['_csrf', this.csrf], ...form]).toString();
    if (json) { headers['content-type'] = 'application/json'; headers['x-csrf-token'] = this.csrf; body = JSON.stringify(json); }
    const res = await fetch(base + path, { method, headers, body, redirect: follow ? 'follow' : 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await res.text();
    const m = /data-csrf="([a-f0-9]+)"/.exec(text);
    if (m) this.csrf = m[1];
    return { status: res.status, location: res.headers.get('location'), text, json: () => JSON.parse(text) };
  }
  get(p) { return this.req('GET', p); }
  post(p, form) { return this.req('POST', p, { form }); }
  api(p, json = {}) { return this.req('POST', p, { json }); }
}

const q = async (sql, params) => (await pool.query(sql, params)).rows;

before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
  server = createApp().listen(0);
  base = `http://localhost:${server.address().port}`;
});
after(async () => { server.close(); await pool.end(); });

const admin = new Client();
const member = new Client();

test('first run: setup creates the admin, then setup closes', async () => {
  assert.equal((await admin.get('/projects')).location, '/setup');
  await admin.get('/setup');
  const bad = await admin.post('/setup', { name: 'Ann', email: 'ann@example.com', password: 'short' });
  assert.equal(bad.status, 400);
  const ok = await admin.post('/setup', { name: 'Ann Admin', email: 'ann@example.com', password: 'password1', company: 'Acme' });
  assert.equal(ok.location, '/projects');
  assert.equal((await q('SELECT app_name FROM settings'))[0].app_name, 'Acme');
  assert.equal((await new Client().get('/setup')).location, '/login');
});

test('forms without the CSRF token are refused', async () => {
  const c = new Client();
  c.cookie = admin.cookie;
  const res = await c.req('POST', '/projects', { form: { name: 'x' } });
  assert.equal(res.status, 403);
});

test('admin adds a user who can sign in but not open settings', async () => {
  await admin.get('/config/users');
  const r = await admin.post('/config/users', { name: 'Ben Member', email: 'ben@example.com', password: 'password2', role: 'user' });
  assert.equal(r.location, '/config/users');
  await member.get('/login');
  assert.equal((await member.post('/login', { email: 'ben@example.com', password: 'wrong' })).status, 401);
  assert.equal((await member.post('/login', { email: 'ben@example.com', password: 'password2', next: '/tasks' })).location, '/tasks');
  assert.equal((await member.get('/config/settings')).status, 403);
  assert.equal((await member.get('/config/customers')).status, 200);
});

let pid;
let stages;
test('creating a project adds starter stages and a favourite', async () => {
  await admin.get('/projects/new');
  await admin.post('/config/customers', { name: 'Globex' });
  const [cust] = await q("SELECT id FROM partners WHERE name = 'Globex'");
  await admin.get('/projects/new');
  const r = await admin.post('/projects', [['name', 'Website'], ['partner_id', String(cust.id)], ['allocated_hours', '40'], ['tags', 'new:Web'], ['task_label', 'Tickets'], ['allow_timesheets', '1']]);
  pid = Number(/projects\/(\d+)/.exec(r.location)[1]);
  stages = await q('SELECT * FROM task_stages WHERE project_id = $1 ORDER BY sequence', [pid]);
  assert.deepEqual(stages.map((s) => s.name), ['To Do', 'In Progress', 'Done', 'Cancelled']);
  const board = await admin.get(`/projects/${pid}/tasks`);
  assert.equal(board.status, 200);
  assert.match(board.text, /Website/);
  assert.equal((await q('SELECT count(*)::int AS n FROM project_tags WHERE project_id = $1', [pid]))[0].n, 1);
});

let t1;
let t2;
test('tasks: quick create, full create, move, state, tracking', async () => {
  await admin.get(`/projects/${pid}/tasks`);
  await admin.post('/tasks', { quick: '1', project_id: String(pid), stage_id: String(stages[0].id), name: 'Design home page', back: `/projects/${pid}/tasks` });
  [{ id: t1 }] = await q("SELECT id FROM tasks WHERE name = 'Design home page'");
  assert.equal((await q('SELECT count(*)::int AS n FROM task_assignees WHERE task_id = $1', [t1]))[0].n, 1, 'quick create assigns the creator');

  await admin.get(`/tasks/new?project=${pid}`);
  const users = await q('SELECT id, name FROM users ORDER BY id');
  const r = await admin.post('/tasks', [['name', 'Build home page'], ['project_id', String(pid)], ['stage_id', String(stages[0].id)],
    ['assignees', String(users[1].id)], ['deadline', '2030-01-15'], ['allocated_hours', '7:30'], ['description', '- [ ] one\n- [ ] two']]);
  t2 = Number(/tasks\/(\d+)/.exec(r.location)[1]);
  const [row] = await q('SELECT * FROM tasks WHERE id = $1', [t2]);
  assert.equal(row.allocated_hours, 7.5);
  assert.equal(row.deadline, '2030-01-15');

  await admin.get(`/projects/${pid}/tasks`);
  const mv = await admin.api(`/api/tasks/${t2}/move`, { stage_id: stages[1].id, order: [t2] });
  assert.equal(mv.status, 200);
  assert.equal((await q('SELECT stage_id FROM tasks WHERE id = $1', [t2]))[0].stage_id, stages[1].id);
  const bad = await admin.api(`/api/tasks/${t2}/move`, { stage_id: 999999, order: [] });
  assert.equal(bad.status, 404);

  const st = await admin.api(`/api/tasks/${t2}/state`, { state: 'approved' });
  assert.equal(st.json().state, 'approved');
  const tracks = await q("SELECT tracking FROM messages WHERE task_id = $1 AND kind = 'tracking' ORDER BY id", [t2]);
  assert.deepEqual(tracks.map((m) => m.tracking[0].field), ['Stage', 'Status']);

  await admin.get(`/tasks/${t2}`);
  await admin.post(`/tasks/${t2}`, [['name', 'Build the home page'], ['project_id', String(pid)], ['stage_id', String(stages[1].id)],
    ['assignees', String(users[0].id)], ['assignees', String(users[1].id)], ['deadline', '2030-01-20'], ['allocated_hours', '8'], ['state', 'approved']]);
  const [last] = await q("SELECT tracking FROM messages WHERE task_id = $1 AND kind = 'tracking' ORDER BY id DESC LIMIT 1", [t2]);
  assert.deepEqual(last.tracking.map((c) => c.field).sort(), ['Allocated time', 'Assignees', 'Deadline', 'Name']);
});

test('checklist, star, chatter, followers', async () => {
  await admin.get(`/tasks/${t2}`);
  assert.equal((await admin.api(`/api/tasks/${t2}/checklist`, { line: 1, checked: true })).status, 200);
  assert.equal((await q('SELECT description FROM tasks WHERE id = $1', [t2]))[0].description, '- [ ] one\n- [x] two');
  assert.equal((await admin.api(`/api/tasks/${t2}/checklist`, { line: 5, checked: true })).status, 409);
  assert.equal((await admin.api(`/api/tasks/${t2}/priority`, { priority: true })).json().priority, true);
  await admin.post(`/tasks/${t2}/messages`, { kind: 'message', body: 'Hello **team**' });
  await admin.post(`/tasks/${t2}/messages`, { kind: 'note', body: '<script>alert(1)</script>' });
  const page = await admin.get(`/tasks/${t2}`);
  assert.match(page.text, /Hello <strong>team<\/strong>/);
  assert.match(page.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(page.text, /<script>alert/);
});

test('activities: schedule, list, mark done with feedback', async () => {
  await admin.get(`/tasks/${t2}`);
  const [call] = await q("SELECT id FROM activity_types WHERE name = 'Call'");
  await admin.post(`/tasks/${t2}/activities`, { type_id: String(call.id), summary: 'Ring the client', due_date: '2020-01-01' });
  const list = await admin.get('/activities');
  assert.match(list.text, /Overdue/);
  assert.match(list.text, /Ring the client/);
  assert.match(list.text, /class="badge">1</);
  const [a] = await q('SELECT id FROM activities WHERE task_id = $1', [t2]);
  await admin.post(`/activities/${a.id}`, { action: 'done', feedback: 'They agreed' });
  const [m] = await q("SELECT body FROM messages WHERE task_id = $1 AND kind = 'activity'", [t2]);
  assert.match(m.body, /Call done.*Ring the client[\s\S]*They agreed/);
});

test('dependencies make a task wait and refuse cycles', async () => {
  await admin.get(`/tasks/${t2}`);
  await admin.post(`/tasks/${t2}/dependencies`, { depends_on_id: String(t1) });
  let page = await admin.get(`/tasks/${t2}`);
  assert.match(page.text, /Waiting on 1 other task/);
  await admin.post(`/tasks/${t1}/dependencies`, { depends_on_id: String(t2) });
  assert.equal((await q('SELECT count(*)::int AS n FROM task_dependencies'))[0].n, 1, 'cycle refused');
  await admin.api(`/api/tasks/${t1}/state`, { state: 'done' });
  page = await admin.get(`/tasks/${t2}`);
  assert.doesNotMatch(page.text, /Waiting on/);
});

test('sub-tasks and recurrence', async () => {
  await admin.get(`/tasks/${t2}`);
  await admin.post(`/tasks/${t2}/subtasks`, { name: 'Hero banner' });
  const subs = await q('SELECT * FROM tasks WHERE parent_id = $1', [t2]);
  assert.equal(subs.length, 1);
  const board = await admin.get(`/projects/${pid}/tasks`);
  assert.doesNotMatch(board.text, /Hero banner/, 'sub-tasks hidden on the board by default');
  assert.match((await admin.get(`/projects/${pid}/tasks?filter=subtasks`)).text, /Hero banner/);

  await admin.post(`/tasks/${t2}`, [['name', 'Build the home page'], ['project_id', String(pid)], ['stage_id', String(stages[1].id)],
    ['deadline', '2030-01-31'], ['recurring', '1'], ['rec_every', '1'], ['rec_unit', 'month']]);
  await admin.api(`/api/tasks/${t2}/state`, { state: 'done' });
  const next = await q("SELECT * FROM tasks WHERE name = 'Build the home page' AND id <> $1", [t2]);
  assert.equal(next.length, 1);
  assert.equal(next[0].deadline, '2030-02-28', 'month end is clamped');
  assert.equal(next[0].state, 'in_progress');
  assert.equal(next[0].description, '- [ ] one\n- [ ] two', 'checklist reset on the next occurrence');
  await admin.api(`/api/tasks/${t2}/state`, { state: 'in_progress' });
  await admin.api(`/api/tasks/${t2}/state`, { state: 'done' });
  assert.equal((await q("SELECT count(*)::int AS n FROM tasks WHERE name = 'Build the home page'"))[0].n, 2, 'spawned only once');
});

test('task views render with filters and grouping', async () => {
  for (const v of ['kanban', 'list', 'calendar', 'timeline', 'analysis']) {
    for (const g of ['stage', 'assignee', 'state', 'tag', 'deadline']) {
      const r = await member.get(`/projects/${pid}/tasks?view=${v}&group=${g}&month=2030-01&filter=open&q=home`);
      assert.equal(r.status, 200, `${v}/${g}`);
    }
  }
  assert.equal((await member.get('/tasks?view=analysis&measure=hours&group=project&col=assignee')).status, 200);
  const mine = await member.get('/tasks');
  assert.match(mine.text, /My Tasks/);
});

test('stages from the board: add, rename, fold, reorder, delete', async () => {
  await admin.get(`/projects/${pid}/tasks`);
  const add = (await admin.api(`/api/projects/${pid}/stages`, { name: 'QA' })).json();
  await admin.api(`/api/stages/${add.stage.id}`, { name: 'Testing', fold: true });
  const [s] = await q('SELECT * FROM task_stages WHERE id = $1', [add.stage.id]);
  assert.equal(s.name, 'Testing');
  assert.equal(s.fold, true);
  const order = [add.stage.id, ...stages.map((x) => x.id)];
  await admin.api(`/api/projects/${pid}/stages/order`, { order });
  assert.equal((await q('SELECT id FROM task_stages WHERE project_id = $1 ORDER BY sequence LIMIT 1', [pid]))[0].id, add.stage.id);
  assert.equal((await admin.api(`/api/stages/${stages[1].id}/delete`)).status, 409, 'non-empty stage kept');
  assert.equal((await admin.api(`/api/stages/${add.stage.id}/delete`)).status, 200);
});

test('project updates, milestones, status and share link', async () => {
  await admin.get(`/projects/${pid}/updates`);
  await admin.post(`/projects/${pid}/updates`, { name: 'Week 1', status: 'at_risk', progress: '40', description: 'Slow start' });
  assert.equal((await q('SELECT status FROM projects WHERE id = $1', [pid]))[0].status, 'at_risk');
  await admin.post(`/projects/${pid}/milestones`, { name: 'Launch', deadline: '2030-03-01' });
  const [m] = await q('SELECT id FROM milestones WHERE project_id = $1', [pid]);
  await admin.post(`/milestones/${m.id}`, { action: 'toggle' });
  assert.equal((await q('SELECT reached FROM milestones WHERE id = $1', [m.id]))[0].reached, true);
  await admin.post(`/projects/${pid}/share`, {});
  const [{ share_token: tok }] = await q('SELECT share_token FROM projects WHERE id = $1', [pid]);
  const pub = await new Client().get(`/share/${tok}`);
  assert.equal(pub.status, 200);
  assert.match(pub.text, /Website/);
  assert.doesNotMatch(pub.text, /alert\(1\)/, 'internal notes are not shared');
  await admin.post(`/projects/${pid}/share`, { revoke: '1' });
  assert.equal((await new Client().get(`/share/${tok}`)).status, 404);
  assert.equal((await admin.api(`/api/projects/${pid}/favorite`)).json().favorite, false);
});

test('sample data loads once, cannot sign in, and removes cleanly', async () => {
  const count = async (t) => (await q(`SELECT count(*)::int AS n FROM ${t}`))[0].n;
  const before = { users: await count('users'), projects: await count('projects'), partners: await count('partners'), automations: await count('automations'), timesheets: await count('timesheets') };
  await admin.get('/projects');
  const r = await admin.post('/projects/sample', {});
  assert.equal(r.location, '/projects');
  assert.equal(await count('projects'), before.projects + 4);
  assert.equal(await count('users'), before.users + 4);
  assert.ok(await count('timesheets') > before.timesheets + 50, 'a month of timesheets');
  assert.ok((await q('SELECT count(*)::int AS n FROM ratings WHERE rated_at IS NOT NULL'))[0].n > 0);
  for (const p of ['/projects', '/timesheets/list?period=all', '/timesheets/leaderboard', '/config/users', '/config/automations', '/activities']) {
    assert.equal((await admin.get(p)).status, 200, p);
  }
  const [ticket] = await q("SELECT id FROM projects WHERE is_sample AND ratings_enabled LIMIT 1");
  assert.equal((await admin.get(`/projects/${ticket.id}/tasks`)).status, 200);
  assert.equal((await admin.get(`/projects/${ticket.id}/ratings`)).status, 200);
  const [samp] = await q('SELECT email FROM users WHERE is_sample LIMIT 1');
  const guest = new Client();
  await guest.get('/login');
  assert.equal((await guest.post('/login', { email: samp.email, password: 'password' })).status, 401, 'sample people cannot sign in');
  // a second load does nothing
  await admin.post('/projects/sample', {});
  assert.equal(await count('projects'), before.projects + 4);
  assert.match((await admin.get('/config/settings')).text, /Remove sample data/);
  await admin.post('/config/sample/remove', {});
  for (const k of Object.keys(before)) assert.equal(await count(k), before[k], k);
  assert.match((await admin.get('/config/settings')).text, /Load sample data/);
});

// ---------- Stage 2 ----------
test('timer: start, switch tasks, stop with rounding', async () => {
  await admin.get(`/tasks/${t1}`);
  await admin.post('/timer/start', { task_id: String(t1) });
  assert.equal((await q('SELECT task_id FROM timers'))[0].task_id, t1);
  assert.match((await admin.get('/projects')).text, /timer-pill/);
  await admin.post('/timer/start', { task_id: String(t2) });
  const first = await q('SELECT * FROM timesheets WHERE task_id = $1', [t1]);
  assert.equal(first.length, 1, 'switching stops and records the previous timer');
  assert.equal(first[0].hours, 0.25, 'rounded up to the 15-minute minimum');
  await pool.query("UPDATE timers SET started_at = now() - interval '47 minutes'");
  await admin.post('/timer/stop', { description: 'Coding' });
  const [e] = await q('SELECT * FROM timesheets WHERE task_id = $1', [t2]);
  assert.equal(e.hours, 1, '47 minutes round up to 1:00');
  assert.equal(e.description, 'Coding');
  assert.equal((await q('SELECT count(*)::int AS n FROM timers'))[0].n, 0);
});

let monday;
test('weekly grid: enter, change and clear hours', async () => {
  monday = (await q("SELECT date_trunc('week', CURRENT_DATE)::date AS d"))[0].d;
  await member.get('/timesheets');
  const cell = (day, v) => [`h|${pid}|${t2}|${day}`, v];
  await member.post('/timesheets/grid', [['week', monday], cell(monday, '7:30')]);
  let rows = await q('SELECT * FROM timesheets WHERE user_id = (SELECT id FROM users WHERE email = $1)', ['ben@example.com']);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].hours, 7.5);
  await member.get('/timesheets');
  await member.post('/timesheets/grid', [['week', monday], cell(monday, '6')]);
  rows = await q('SELECT * FROM timesheets WHERE user_id = (SELECT id FROM users WHERE email = $1)', ['ben@example.com']);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].hours, 6);
  const page = await member.get(`/timesheets?week=${monday}`);
  assert.match(page.text, /value="06:00"/);
  await member.post('/timesheets/grid', [['week', monday], cell(monday, 'abc')]);
  assert.equal((await q('SELECT hours FROM timesheets WHERE id = $1', [rows[0].id]))[0].hours, 6, 'bad input is refused');
});

test('validation locks entries; members see only their own time', async () => {
  const [ben] = await q("SELECT id FROM users WHERE email = 'ben@example.com'");
  const [entry] = await q('SELECT id FROM timesheets WHERE user_id = $1', [ben.id]);
  await member.get('/timesheets/list');
  assert.equal((await member.get('/timesheets/validate')).status, 403);
  const list = await member.get('/timesheets/list?period=all');
  assert.doesNotMatch(list.text, /Coding/, 'admin entries are hidden from members');
  await admin.get('/timesheets/validate');
  const v = await admin.get(`/timesheets/validate?upto=${monday}`);
  assert.match(v.text, /Ben Member/);
  await admin.post('/timesheets/validate', [['ids', String(entry.id)]]);
  assert.equal((await q('SELECT validated FROM timesheets WHERE id = $1', [entry.id]))[0].validated, true);
  await member.get('/timesheets');
  await member.post('/timesheets/grid', [['week', monday], [`h|${pid}|${t2}|${monday}`, '9']]);
  assert.equal((await q('SELECT hours FROM timesheets WHERE id = $1', [entry.id]))[0].hours, 6, 'validated time is locked');
  assert.equal((await member.get(`/timesheets/${entry.id}/edit`)).status, 403);
});

test('timesheet list CSV export and leaderboard', async () => {
  await admin.get('/timesheets/list');
  const csv = await admin.get('/timesheets/list?period=all&format=csv');
  assert.equal(csv.status, 200);
  const lines = csv.text.trim().split(/\r\n/);
  assert.match(lines[0], /Date,Employee,Project,Customer,Task,Description,Hours,Validated/);
  assert.equal(lines.length, 1 + (await q('SELECT count(*)::int AS n FROM timesheets'))[0].n);
  const lb = await member.get('/timesheets/leaderboard');
  assert.equal(lb.status, 200);
  assert.match(lb.text, /Ben Member/);
});

test('automation rules run on stage, tag and create events', async () => {
  await admin.get('/config/automations');
  await admin.post('/config/automations', { name: 'Done closes', trigger: 'stage', trigger_stage: 'done', action: 'set_state', p_state: 'done', active: '1' });
  const [tag] = await q("SELECT id FROM tags WHERE name = 'Web'");
  const [todo] = await q("SELECT id FROM activity_types WHERE name = 'To-Do'");
  await admin.post('/config/automations', { name: 'Web gets a to-do', trigger: 'tag', trigger_tag: String(tag.id), action: 'activity', p_type: String(todo.id), p_days: '1', p_summary: 'Check the site', active: '1' });
  await admin.post('/config/automations', { name: 'Star new', project_id: String(pid), trigger: 'created', action: 'star', active: '1' });
  assert.equal((await q("SELECT count(*)::int AS n FROM automations WHERE name NOT LIKE 'Sample%'"))[0].n, 3);

  await admin.get(`/projects/${pid}/tasks`);
  await admin.post('/tasks', { quick: '1', project_id: String(pid), stage_id: String(stages[0].id), name: 'Automated one' });
  const [t] = await q("SELECT * FROM tasks WHERE name = 'Automated one'");
  assert.equal(t.priority, true, 'created rule starred it');
  const [doneStage] = await q("SELECT id FROM task_stages WHERE project_id = $1 AND name = 'Done'", [pid]);
  await admin.api(`/api/tasks/${t.id}/move`, { stage_id: doneStage.id, order: [t.id] });
  assert.equal((await q('SELECT state FROM tasks WHERE id = $1', [t.id]))[0].state, 'done', 'stage rule closed it');

  await admin.get(`/tasks/${t.id}`);
  await admin.post(`/tasks/${t.id}`, [['name', 'Automated one'], ['project_id', String(pid)], ['stage_id', String(doneStage.id)], ['tags', String(tag.id)], ['state', 'done']]);
  const acts = await q('SELECT summary FROM activities WHERE task_id = $1', [t.id]);
  assert.deepEqual(acts.map((a) => a.summary), ['Check the site']);
  const notes = await q("SELECT body FROM messages WHERE task_id = $1 AND body LIKE 'Automation%'", [t.id]);
  assert.equal(notes.length, 3);
  const [rule] = await q("SELECT id FROM automations WHERE name = 'Done closes'");
  await admin.post(`/config/automations/${rule.id}/toggle`, {});
  assert.equal((await q('SELECT active FROM automations WHERE id = $1', [rule.id]))[0].active, false);
});

test('web form creates a task and a customer; bots are ignored', async () => {
  await admin.get(`/projects/${pid}/updates`);
  await admin.post(`/projects/${pid}/webform`, {});
  const [{ form_token: tok }] = await q('SELECT form_token FROM projects WHERE id = $1', [pid]);
  const visitor = new Client();
  const page = await visitor.get(`/f/${tok}`);
  assert.equal(page.status, 200);
  assert.equal((await visitor.post(`/f/${tok}`, { name: 'Zoe', email: 'bad', subject: 'x' })).status, 400);
  await visitor.post(`/f/${tok}`, { name: 'Zoe Client', email: 'zoe@client.test', subject: 'Contact form is broken', description: 'It shows an error.' });
  const [t] = await q("SELECT * FROM tasks WHERE name = 'Contact form is broken'");
  assert.ok(t);
  const [p] = await q('SELECT name FROM partners WHERE id = $1', [t.partner_id]);
  assert.equal(p.name, 'Zoe Client');
  await visitor.post(`/f/${tok}`, { name: 'Bot', email: 'bot@spam.test', subject: 'Buy now', website: 'http://spam' });
  assert.equal((await q("SELECT count(*)::int AS n FROM tasks WHERE name = 'Buy now'"))[0].n, 0);
  await admin.post(`/projects/${pid}/webform`, { revoke: '1' });
  assert.equal((await new Client().get(`/f/${tok}`)).status, 404);
});

test('inbound email creates tasks by alias and appends replies', async () => {
  await admin.get(`/projects/${pid}/edit`);
  await admin.post(`/projects/${pid}`, [['name', 'Website'], ['email_alias', 'web'], ['allow_timesheets', '1'], ['ratings_enabled', '1']]);
  const send = (body, token = 'test-inbound-token') => fetch(`${base}/inbound/email?token=${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await send({ From: 'a@b.c', To: 'web@x.test', Subject: 'Hi' }, 'nope')).status, 401);
  const r = await send({ From: 'Max Mail <max@mail.test>', To: 'web@tasks.example.com', Subject: 'Logo is blurry', TextBody: 'See attached.' });
  const body = await r.json();
  assert.equal(body.action, 'created');
  const [t] = await q('SELECT * FROM tasks WHERE id = $1', [body.task]);
  assert.equal(t.name, 'Logo is blurry');
  assert.equal(t.project_id, pid);
  const r2 = await (await send({ from: 'max@mail.test', to: 'web@tasks.example.com', subject: `Re: Logo is blurry [#${t.id}]`, text: 'Any news?' })).json();
  assert.equal(r2.action, 'appended');
  const msgs = await q("SELECT author_email, body FROM messages WHERE task_id = $1 AND kind = 'message' ORDER BY id", [t.id]);
  assert.equal(msgs[msgs.length - 1].body, 'Any news?');
  assert.equal((await send({ From: 'a@b.c', To: 'nobody@x.test', Subject: 'Hi' })).status, 404);
});

test('ratings: requested on entering a marked stage, answered by the customer', async () => {
  const [cust] = await q("SELECT id FROM partners WHERE name = 'Globex'");
  await pool.query("UPDATE partners SET email = 'globex@example.com' WHERE id = $1", [cust.id]);
  const [review] = await q("SELECT id FROM task_stages WHERE project_id = $1 AND name = 'In Progress'", [pid]);
  await admin.get(`/projects/${pid}/tasks`);
  await admin.api(`/api/stages/${review.id}`, { rating_request: true });
  await admin.post('/tasks', { quick: '1', project_id: String(pid), stage_id: String(stages[0].id), name: 'Rate me', partner_id: String(cust.id) });
  const [t] = await q("SELECT id FROM tasks WHERE name = 'Rate me'");
  await admin.api(`/api/tasks/${t.id}/move`, { stage_id: review.id, order: [t.id] });
  const [r] = await q('SELECT * FROM ratings WHERE task_id = $1', [t.id]);
  assert.ok(r, 'rating requested automatically');
  const customer = new Client();
  assert.match((await customer.get(`/rate/${r.token}?r=5`)).text, /value="5" checked/);
  await customer.post(`/rate/${r.token}`, { rating: '1', feedback: 'Too slow' });
  const [after] = await q('SELECT rating, feedback FROM ratings WHERE id = $1', [r.id]);
  assert.deepEqual(after, { rating: 1, feedback: 'Too slow' });
  const page = await admin.get(`/projects/${pid}/ratings`);
  assert.match(page.text, /Too slow/);
  assert.equal((await new Client().get('/rate/0123456789abcdef0123456789abcdef')).status, 404);
});

test('members cannot delete projects they do not manage; admins can', async () => {
  await member.get('/projects');
  await member.post(`/projects/${pid}/delete`, {});
  assert.equal((await q('SELECT count(*)::int AS n FROM projects WHERE id = $1', [pid]))[0].n, 1);
  await admin.get('/projects');
  await admin.post(`/projects/${pid}/delete`, {});
  assert.equal((await q('SELECT count(*)::int AS n FROM projects WHERE id = $1', [pid]))[0].n, 0);
});
