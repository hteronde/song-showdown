export async function saveAutomaticEmailSetting(connection, bracketId, disabled) {
  if (disabled === undefined) return;
  if (typeof disabled !== 'boolean') throw Object.assign(new Error('Choose whether to disable automatic emails.'), {status:400});
  await connection.execute(`UPDATE brackets SET
    automatic_emails_enabled_at=CASE WHEN automatic_emails_disabled=TRUE AND ?=FALSE THEN NOW(6) ELSE automatic_emails_enabled_at END,
    automatic_emails_disabled=? WHERE bracket_id=?`, [disabled, disabled, bracketId]);
}

export function validateVotingReminderHours(hours, sessionDurationMinutes) {
  if (hours == null) return;
  if (!Number.isInteger(hours) || hours < 1 || hours > 65535) {
    throw Object.assign(new Error('Enter a positive whole number of hours for the voting reminder, or leave it blank.'), {status:400});
  }
  if (Number.isInteger(sessionDurationMinutes) && sessionDurationMinutes > 0 && hours * 60 > sessionDurationMinutes) {
    const maximum = Math.floor(sessionDurationMinutes / 60);
    const message = maximum === 0 ? 'Leave the voting reminder blank for sessions shorter than an hour.'
      : `Enter a voting reminder between 1 and ${maximum} hours, or leave it blank.`;
    throw Object.assign(new Error(message), {status:400});
  }
}

export async function saveVotingReminderSetting(connection, bracketId, hours) {
  if (hours === undefined) return;
  await connection.execute('UPDATE brackets SET voting_reminder_hours=? WHERE bracket_id=?', [hours, bracketId]);
}
