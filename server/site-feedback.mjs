const fail = (status, message) => Object.assign(new Error(message), { status });
const pageSize = 30;
const validSnapshot = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/.test(value);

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

export async function listSiteFeedback(pool, userId, before, archived = false, snapshotAt = null) {
  if (before !== null && (!/^\d+$/.test(before) || !Number.isSafeInteger(Number(before)) || Number(before) < 1)) {
    throw fail(400, 'Choose a valid feedback cursor.');
  }
  if (snapshotAt !== null && !validSnapshot(snapshotAt)) throw fail(400, 'Choose a valid archive snapshot.');
  const cursor = before === null ? '' : 'AND f.feedback_id < ?';
  const snapshot = archived && snapshotAt !== null ? 'AND f.archived_at <= ?' : '';
  const [rows] = await pool.execute(
    `SELECT f.feedback_id AS feedbackId, f.kind, f.message, f.created_at AS createdAt,
            author.display_name AS authorName,
            DATE_FORMAT(NOW(6), '%Y-%m-%d %H:%i:%s.%f') AS snapshotAt
     FROM users reviewer
     JOIN site_feedback f ON f.group_id=reviewer.group_id
     JOIN users author ON author.user_id=f.user_id
     WHERE reviewer.user_id=? AND reviewer.user_role='super'
       AND f.archived_at IS ${archived ? 'NOT NULL' : 'NULL'} ${cursor} ${snapshot}
     ORDER BY f.feedback_id DESC LIMIT ${pageSize + 1}`,
    [userId, ...(before === null ? [] : [Number(before)]), ...(snapshot ? [snapshotAt] : [])]);
  return { feedback: rows.slice(0, pageSize).map(({ snapshotAt, ...entry }) => entry),
    hasMore: rows.length > pageSize, snapshotAt: rows[0]?.snapshotAt ?? null };
}

export async function updateSiteFeedback(pool, userId, input, archived) {
  const ids = input?.ids;
  const through = input?.through;
  const archivedThrough = archived && through !== undefined;
  const snapshotAt = input?.snapshotAt;
  const validId = id => Number.isSafeInteger(id) && id > 0;
  if (!Array.isArray(ids) || ids.length > 1000 || !ids.every(validId) ||
      (through === undefined ? !ids.length : !validId(through)) ||
      (archivedThrough && !validSnapshot(snapshotAt))) {
    throw fail(400, 'Choose valid feedback submissions.');
  }

  const unique = [...new Set(ids)];
  const bindings = unique.map(() => '?').join(',');
  const selection = through === undefined ? `f.feedback_id IN (${bindings})`
    : `f.feedback_id <= ?${unique.length ? ` AND f.feedback_id NOT IN (${bindings})` : ''}`;
  const reviewers = 'JOIN users reviewer ON reviewer.group_id=f.group_id';
  const action = archived ? `DELETE f FROM site_feedback f ${reviewers}`
    : `UPDATE site_feedback f ${reviewers} SET f.archived_at=NOW(6)`;
  const [result] = await pool.execute(
    `${action}
     WHERE reviewer.user_id=? AND reviewer.user_role='super'
       AND f.archived_at IS ${archived ? 'NOT NULL' : 'NULL'} AND ${selection}
       ${archivedThrough ? 'AND f.archived_at <= ?' : ''}`,
    [userId, ...(through === undefined ? [] : [through]), ...unique, ...(archivedThrough ? [snapshotAt] : [])]);
  return { affected: result.affectedRows };
}

export async function deleteSiteFeedback(pool, userId, feedbackId) {
  if (!Number.isSafeInteger(feedbackId) || feedbackId < 1) throw fail(404, 'Feedback not found.');
  const result = await updateSiteFeedback(pool, userId, { ids: [feedbackId] }, true);
  if (!result.affected) throw fail(404, 'Feedback not found.');
  return { deleted: true };
}
