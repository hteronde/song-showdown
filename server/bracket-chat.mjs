const fail = (status, message) => Object.assign(new Error(message), { status });
const unavailable = () => fail(404, 'Bracket chat is unavailable to your account.');
const pageSize = 50;

const participantJoin = `FROM brackets b
  JOIN bracket_members bm ON bm.bracket_id = b.bracket_id AND bm.group_id = b.group_id
  JOIN users viewer ON viewer.user_id = bm.user_id AND viewer.group_id = b.group_id`;
const participantFilter = `b.bracket_id = ? AND viewer.user_id = ? AND b.status <> 'draft'
  AND bm.invitation_status = 'accepted' AND (bm.non_finale_participant OR bm.finale_participant)`;

const readJoin = `LEFT JOIN bracket_chat_reads rs ON rs.bracket_id = b.bracket_id AND rs.user_id = viewer.user_id`;
const readFields = `COALESCE(rs.last_read_message_id, 0) AS lastReadMessageId,
  (SELECT COUNT(*) FROM bracket_chat_messages unread
    WHERE unread.bracket_id = b.bracket_id AND unread.user_id <> viewer.user_id
      AND unread.message_id > COALESCE(rs.last_read_message_id, 0)) AS unreadCount,
  (SELECT MAX(latest.message_id) FROM bracket_chat_messages latest
    WHERE latest.bracket_id = b.bracket_id) AS latestMessageId`;

function readState(row) {
  return {
    lastReadMessageId: Number(row.lastReadMessageId),
    latestMessageId: Number(row.latestMessageId ?? 0),
    unreadCount: Number(row.unreadCount)
  };
}

async function withBracketParticipant(pool, userId, bracketId, operation) {
  if (!Number.isSafeInteger(bracketId) || bracketId < 1) throw unavailable();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [brackets] = await connection.execute(
      `SELECT b.bracket_id ${participantJoin} WHERE ${participantFilter} FOR UPDATE`,
      [bracketId, userId]);
    if (!brackets.length) throw unavailable();
    const result = await operation(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function getBracketChatUnread(pool, userId, bracketId) {
  if (!Number.isSafeInteger(bracketId) || bracketId < 1) throw unavailable();
  const [[row]] = await pool.execute(
    `SELECT ${readFields} ${participantJoin} ${readJoin} WHERE ${participantFilter}`,
    [bracketId, userId]);
  if (!row) throw unavailable();
  return readState(row);
}

export async function getBracketChat(pool, userId, bracketId, params) {
  if (!Number.isSafeInteger(bracketId) || bracketId < 1) throw unavailable();
  if (params.get('unread') === '1') return getBracketChatUnread(pool, userId, bracketId);
  const before = params.get('before');
  const after = params.get('after');
  const cursor = before ?? after;
  if ((before !== null && after !== null) ||
      (cursor !== null && (!/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor)) || Number(cursor) < 1))) {
    throw fail(400, 'Choose a valid message cursor.');
  }

  const comparison = after !== null ? 'AND m.message_id > ?' : before !== null ? 'AND m.message_id < ?' : '';
  const direction = after !== null ? 'ASC' : 'DESC';
  const [rows] = await pool.execute(
    `SELECT m.message_id AS messageId, m.body, m.created_at AS createdAt,
            author.display_name AS authorName, m.user_id = viewer.user_id AS isOwn, ${readFields}
     ${participantJoin}
     ${readJoin}
     LEFT JOIN bracket_chat_messages m ON m.bracket_id = b.bracket_id ${comparison}
     LEFT JOIN users author ON author.user_id = m.user_id
     WHERE ${participantFilter}
     ORDER BY m.message_id ${direction} LIMIT ${pageSize + 1}`,
    cursor === null ? [bracketId, userId] : [Number(cursor), bracketId, userId]);
  if (!rows.length) throw unavailable();

  const messages = rows.slice(0, pageSize).filter(row => row.messageId !== null)
    .map(({ messageId, body, createdAt, authorName, isOwn }) => ({
      messageId: Number(messageId), body, createdAt, authorName, isOwn: Boolean(isOwn)
    }));
  if (after === null) messages.reverse();
  return { messages, hasMore: rows.length > pageSize, ...readState(rows[0]) };
}

export async function postBracketChatMessage(pool, userId, bracketId, input) {
  if (!Number.isSafeInteger(bracketId) || bracketId < 1) throw unavailable();
  const body = typeof input?.body === 'string' ? input.body.trim() : '';
  const clientMessageId = input?.clientMessageId;
  if (!body || body.length > 2000) throw fail(400, 'Enter a message of up to 2,000 characters.');
  if (typeof clientMessageId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clientMessageId)) {
    throw fail(400, 'Choose a valid message ID.');
  }

  // The bracket lock keeps message IDs in commit order for polling.
  return withBracketParticipant(pool, userId, bracketId, async connection => {
    const [result] = await connection.execute(
      `INSERT INTO bracket_chat_messages (bracket_id, user_id, client_message_id, body)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE message_id = LAST_INSERT_ID(message_id)`,
      [bracketId, userId, clientMessageId, body]);
    return { messageId: Number(result.insertId) };
  });
}

export async function markBracketChatRead(pool, userId, bracketId, input) {
  const messageId = input?.messageId;
  if (!Number.isSafeInteger(messageId) || messageId < 1) throw fail(400, 'Choose a valid message ID.');

  return withBracketParticipant(pool, userId, bracketId, async connection => {
    const [[message]] = await connection.execute(
      'SELECT message_id FROM bracket_chat_messages WHERE bracket_id = ? AND message_id = ?', [bracketId, messageId]);
    if (!message) throw fail(404, 'That message is unavailable.');
    await connection.execute(
      `INSERT INTO bracket_chat_reads (bracket_id, user_id, last_read_message_id)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE last_read_message_id = GREATEST(last_read_message_id, ?)`,
      [bracketId, userId, messageId, messageId]);
    const [[row]] = await connection.execute(
      `SELECT ${readFields} ${participantJoin} ${readJoin} WHERE ${participantFilter}`,
      [bracketId, userId]);
    return readState(row);
  });
}

// The stream carries change signals only. Each data request rechecks bracket access.
export function createBracketChatEvents() {
  const listeners = new Map();
  return {
    subscribe(bracketId, response, origin) {
      const subscribers = listeners.get(bracketId) ?? new Set();
      subscribers.add(response);
      listeners.set(bracketId, subscribers);
      const heartbeat = setInterval(() => response.write(': keepalive\n\n'), 15_000);
      // Reconnect periodically so a long-lived tab has to reauthorize.
      const expires = setTimeout(() => response.end(), 60_000);
      response.once('close', () => {
        clearInterval(heartbeat);
        clearTimeout(expires);
        subscribers.delete(response);
        if (subscribers.size === 0) listeners.delete(bracketId);
      });
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Credentials': 'true',
        'Vary': 'Origin'
      });
      response.write(': connected\n\n');
    },
    publish(bracketId) {
      for (const response of listeners.get(bracketId) ?? []) {
        if (!response.write('event: chat-change\ndata: {}\n\n')) response.end();
      }
    }
  };
}
