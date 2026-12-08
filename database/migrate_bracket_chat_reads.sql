CREATE TABLE IF NOT EXISTS bracket_chat_reads (
  bracket_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  last_read_message_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (bracket_id, user_id),
  CONSTRAINT fk_bracket_chat_reads_bracket FOREIGN KEY (bracket_id) REFERENCES brackets (bracket_id) ON DELETE CASCADE,
  CONSTRAINT fk_bracket_chat_reads_user FOREIGN KEY (user_id) REFERENCES users (user_id)
) ENGINE=InnoDB;
