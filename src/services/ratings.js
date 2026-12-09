// Customer ratings: a request creates a private link the customer opens to
// pick a face (5 satisfied, 3 okay, 1 dissatisfied) and leave feedback.
const crypto = require('crypto');
const T = require('./tasks');
const mail = require('./mail');

const FACES = { 5: { label: 'Satisfied', emoji: '😊', cls: 'good' }, 3: { label: 'Okay', emoji: '😐', cls: 'okay' }, 1: { label: 'Dissatisfied', emoji: '😞', cls: 'bad' } };

async function request(db, taskId, userId, { auto = false } = {}) {
  const { rows: [t] } = await db.query(`SELECT t.id, t.name, t.partner_id, pa.name AS partner_name, pa.email, p.name AS project_name, s.app_name
    FROM tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN partners pa ON pa.id = t.partner_id CROSS JOIN settings s WHERE t.id = $1`, [taskId]);
  if (!t) return null;
  // One open request per task is enough.
  const { rows: [open] } = await db.query('SELECT token FROM ratings WHERE task_id = $1 AND rating IS NULL', [taskId]);
  const token = open ? open.token : crypto.randomBytes(16).toString('hex');
  if (!open) {
    await db.query('INSERT INTO ratings (task_id, partner_id, token, requested_by) VALUES ($1, $2, $3, $4)', [taskId, t.partner_id, token, userId || null]);
  }
  const link = `${mail.baseUrl()}/rate/${token}`;
  let sent = false;
  try {
    sent = await mail.send({
      to: t.email,
      subject: `How did we do? ${t.name}`,
      text: `Hello ${t.partner_name || ''},\n\nWe finished “${t.name}” (${t.project_name}). How satisfied are you?\n\n${link}\n\nThank you,\n${t.app_name}`,
      html: `<p>Hello ${esc(t.partner_name || '')},</p><p>We finished <strong>${esc(t.name)}</strong> (${esc(t.project_name)}). How satisfied are you?</p>
        <p>${[5, 3, 1].map((v) => `<a href="${link}?r=${v}" style="font-size:32px;text-decoration:none;margin-right:12px">${FACES[v].emoji}</a>`).join('')}</p><p>Thank you,<br>${esc(t.app_name)}</p>`,
    });
  } catch (e) {
    console.error('Rating email failed:', e.message);
  }
  const who = t.partner_name ? `${t.partner_name}${t.email ? ` <${t.email}>` : ''}` : 'the customer';
  await T.note(db, taskId, userId || null, `${auto ? 'Rating requested automatically' : 'Rating requested'} from ${who}. ${sent ? 'Email sent.' : 'Send them this link:'}\n${link}`);
  return { token, link, sent };
}

async function submit(db, token, rating, feedback) {
  const { rows: [r] } = await db.query('SELECT * FROM ratings WHERE token = $1', [token]);
  if (!r || !FACES[rating]) return null;
  await db.query('UPDATE ratings SET rating = $2, feedback = $3, rated_at = now() WHERE id = $1', [r.id, rating, feedback || null]);
  const { rows: [p] } = await db.query('SELECT name, email FROM partners WHERE id = $1', [r.partner_id]);
  await db.query("INSERT INTO messages (task_id, author_id, author_email, kind, body) VALUES ($1, NULL, $2, 'message', $3)",
    [r.task_id, p ? (p.name || p.email) : 'Customer', `**Customer rating: ${FACES[rating].emoji} ${FACES[rating].label}**${feedback ? `\n${feedback}` : ''}`]);
  return r;
}

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// Ask automatically when a task enters a stage marked "ask for a rating".
T.on(async (db, taskId, ev, ctx) => {
  if (ev.type !== 'stage') return;
  const { rows: [x] } = await db.query(`SELECT s.rating_request, p.ratings_enabled, st.feat_ratings FROM task_stages s JOIN projects p ON p.id = s.project_id
    CROSS JOIN settings st WHERE s.id = $1`, [ev.stageId]);
  if (x && x.rating_request && x.ratings_enabled && x.feat_ratings) await request(db, taskId, ctx.userId, { auto: true });
});

module.exports = { FACES, request, submit };
