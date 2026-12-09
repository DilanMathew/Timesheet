// Automation rules: "when <trigger> then <action>", run on task events.
const U = require('../util');
const T = require('./tasks');
const ratings = require('./ratings');

const TRIGGERS = {
  created: 'A task is created',
  stage: 'A task moves to stage',
  state: 'A task’s status changes to',
  tag: 'A tag is added',
};

const ACTIONS = {
  set_state: 'Set the status',
  set_stage: 'Move to stage',
  assign: 'Add an assignee',
  add_tag: 'Add a tag',
  star: 'Star the task',
  deadline: 'Set the deadline',
  activity: 'Schedule an activity',
  note: 'Log a note',
  request_rating: 'Ask the customer for a rating',
};

function describe(rule, names = {}) {
  const tv = rule.trigger === 'state' ? U.STATES[rule.trigger_value]?.label
    : rule.trigger === 'tag' ? names.tags?.[rule.trigger_value] : rule.trigger_value;
  const p = rule.params || {};
  const what = {
    set_state: () => `set status to ${U.STATES[p.state]?.label || '?'}`,
    set_stage: () => `move to “${p.stage}”`,
    assign: () => `assign ${names.users?.[p.user_id] || '?'}`,
    add_tag: () => `add tag ${names.tags?.[p.tag_id] || '?'}`,
    star: () => 'star it',
    deadline: () => `set the deadline ${p.days} day${Number(p.days) === 1 ? '' : 's'} later`,
    activity: () => `schedule ${names.types?.[p.type_id] || 'an activity'} in ${p.days || 0} days${p.summary ? `: ${p.summary}` : ''}`,
    note: () => 'log a note',
    request_rating: () => 'ask the customer for a rating',
  }[rule.action];
  return `When ${TRIGGERS[rule.trigger].toLowerCase()}${tv ? ` “${tv}”` : ''}, ${what ? what() : rule.action}.`;
}

function matches(rule, task, ev) {
  if (rule.project_id && rule.project_id !== task.project_id) return false;
  if (rule.trigger !== ev.type) return false;
  if (ev.type === 'created') return true;
  if (ev.type === 'stage') return String(rule.trigger_value || '').trim().toLowerCase() === String(ev.value).trim().toLowerCase();
  if (ev.type === 'state') return rule.trigger_value === ev.value;
  if (ev.type === 'tag') return Number(rule.trigger_value) === Number(ev.value);
  return false;
}

async function act(db, rule, task, ctx) {
  const p = rule.params || {};
  const next = { ...ctx, depth: ctx.depth + 1, userId: ctx.userId };
  const uid = ctx.userId || null;
  switch (rule.action) {
    case 'set_state':
      if (U.STATES[p.state] && p.state !== 'waiting') await T.setState(db, task.id, p.state, uid, next);
      break;
    case 'set_stage': {
      const { rows: [s] } = await db.query('SELECT id FROM task_stages WHERE project_id = $1 AND lower(name) = lower($2) ORDER BY sequence LIMIT 1', [task.project_id, String(p.stage || '').trim()]);
      if (s) await T.setStage(db, task.id, s.id, uid, next);
      break;
    }
    case 'assign':
      if (U.toInt(p.user_id)) {
        await db.query('INSERT INTO task_assignees VALUES ($1, $2) ON CONFLICT DO NOTHING', [task.id, p.user_id]);
        await T.follow(db, task.id, [Number(p.user_id)]);
      }
      break;
    case 'add_tag':
      if (U.toInt(p.tag_id)) {
        const { rowCount } = await db.query('INSERT INTO task_tags VALUES ($1, $2) ON CONFLICT DO NOTHING', [task.id, p.tag_id]);
        if (rowCount) await T.emit(db, task.id, { type: 'tag', value: Number(p.tag_id) }, next);
      }
      break;
    case 'star':
      await db.query('UPDATE tasks SET priority = TRUE WHERE id = $1', [task.id]);
      break;
    case 'deadline':
      await db.query('UPDATE tasks SET deadline = $2 WHERE id = $1', [task.id, U.addDays(U.today(), Math.max(0, Number.parseInt(p.days, 10) || 0))]);
      break;
    case 'activity': {
      const { rows: [type] } = await db.query('SELECT * FROM activity_types WHERE id = $1', [U.toInt(p.type_id)]);
      if (!type) break;
      let user = U.toInt(p.user_id);
      if (!user) {
        const { rows: [a] } = await db.query('SELECT user_id FROM task_assignees WHERE task_id = $1 ORDER BY user_id LIMIT 1', [task.id]);
        const { rows: [m] } = await db.query('SELECT manager_id FROM projects WHERE id = $1', [task.project_id]);
        user = (a && a.user_id) || (m && m.manager_id) || uid;
      }
      if (!user) break;
      const days = Number.isInteger(Number(p.days)) ? Number(p.days) : type.default_days;
      await db.query('INSERT INTO activities (task_id, type_id, summary, due_date, user_id, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
        [task.id, type.id, p.summary || null, U.addDays(U.today(), days), user, uid]);
      break;
    }
    case 'note':
      if (p.text) await T.note(db, task.id, null, p.text);
      break;
    case 'request_rating':
      await ratings.request(db, task.id, uid, { auto: true });
      break;
    default:
  }
}

T.on(async (db, taskId, ev, ctx) => {
  const { rows: rules } = await db.query('SELECT * FROM automations WHERE active ORDER BY id');
  if (!rules.length) return;
  const { rows: [task] } = await db.query('SELECT id, project_id FROM tasks WHERE id = $1', [taskId]);
  if (!task) return;
  for (const rule of rules) {
    if (!matches(rule, task, ev)) continue;
    await act(db, rule, task, ctx);
    await db.query('UPDATE automations SET runs = runs + 1 WHERE id = $1', [rule.id]);
    await db.query("INSERT INTO messages (task_id, kind, body) VALUES ($1, 'note', $2)", [task.id, `Automation “${rule.name}” ran.`]);
  }
});

module.exports = { TRIGGERS, ACTIONS, describe };
