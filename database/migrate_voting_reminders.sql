ALTER TABLE brackets
  ADD COLUMN voting_reminder_hours SMALLINT UNSIGNED NULL AFTER automatic_emails_disabled;

ALTER TABLE session_email_deliveries
  MODIFY COLUMN event_type ENUM('start','end','winner','reminder') NOT NULL;
