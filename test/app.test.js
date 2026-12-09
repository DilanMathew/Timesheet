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
  const r = await admin.post('/projects', [['name', 'Website'], ['partner_id', String(cust.id)], ['allocated_hours', '40'], ['tags', 'new:Web'], ['task_label', 'Tickets']]);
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

test('sample project loads without creating users', async () => {
  const before = (await q('SELECT count(*)::int AS n FROM users'))[0].n;
  await admin.get('/projects');
  const r = await admin.post('/projects/sample', {});
  assert.match(r.location, /\/projects\/\d+\/tasks/);
  assert.equal((await q('SELECT count(*)::int AS n FROM users'))[0].n, before);
  assert.equal((await admin.get(r.location)).status, 200);
});

test('members cannot delete projects they do not manage; admins can', async () => {
  await member.get('/projects');
  await member.post(`/projects/${pid}/delete`, {});
  assert.equal((await q('SELECT count(*)::int AS n FROM projects WHERE id = $1', [pid]))[0].n, 1);
  await admin.get('/projects');
  await admin.post(`/projects/${pid}/delete`, {});
  assert.equal((await q('SELECT count(*)::int AS n FROM projects WHERE id = $1', [pid]))[0].n, 0);
});
