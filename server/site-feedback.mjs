const fail = (status, message) => Object.assign(new Error(message), { status });
const pageSize = 30;

export async function submitSiteFeedback(pool, userId, input) {
  const kind = input?.kind;
  const message = typeof input?.message === 'string' ? input.message.trim() : '';
  if (!['complaint', 'suggestion'].includes(kind)) throw fail(400, 'Choose Complaint or Suggestion.');
  if (!message || message.length > 2000) throw fail(400, 'Enter feedback of up to 2,000 characters.');
  const [result] = await pool.execute(
    `INSERT INTO site_feedback (group_id, user_id, kind, message)
     SELECT group_id, user_id, ?, ? FROM users WHERE user_id=? AND group_id IS NOT NULL`,
    [kind, message, userId]);
  if (!result.affectedRows) throw fail(403, 'Join a group before sending feedback.');
  return { submitted: true };
}

export async function listSiteFeedback(pool, userId, before) {
  if (before !== null && (!/^\d+$/.test(before) || !Number.isSafeInteger(Number(before)) || Number(before) < 1)) {
    throw fail(400, 'Choose a valid feedback cursor.');
  }
  const cursor = before === null ? '' : 'AND f.feedback_id < ?';
  const [rows] = await pool.execute(
    `SELECT f.feedback_id AS feedbackId, f.kind, f.message, f.created_at AS createdAt,
            author.display_name AS authorName
     FROM users reviewer
     JOIN site_feedback f ON f.group_id=reviewer.group_id
     JOIN users author ON author.user_id=f.user_id
     WHERE reviewer.user_id=? AND reviewer.user_role='super' ${cursor}
     ORDER BY f.feedback_id DESC LIMIT ${pageSize + 1}`,
    before === null ? [userId] : [userId, Number(before)]);
  return { feedback: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
}

export async function deleteSiteFeedback(pool, userId, feedbackId) {
  if (!Number.isSafeInteger(feedbackId) || feedbackId < 1) throw fail(404, 'Feedback not found.');
  const [result] = await pool.execute(
    `DELETE f FROM site_feedback f
     JOIN users reviewer ON reviewer.group_id=f.group_id
     WHERE f.feedback_id=? AND reviewer.user_id=? AND reviewer.user_role='super'`, [feedbackId, userId]);
  if (!result.affectedRows) throw fail(404, 'Feedback not found.');
  return { deleted: true };
}
