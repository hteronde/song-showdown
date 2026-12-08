CREATE TABLE IF NOT EXISTS bracket_chat_messages (
  message_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  bracket_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  client_message_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  body VARCHAR(2000) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (message_id),
  KEY ix_bracket_chat_timeline (bracket_id, message_id),
  UNIQUE KEY uq_bracket_chat_request (bracket_id, user_id, client_message_id),
  CONSTRAINT fk_bracket_chat_bracket FOREIGN KEY (bracket_id) REFERENCES brackets (bracket_id) ON DELETE CASCADE,
  CONSTRAINT fk_bracket_chat_author FOREIGN KEY (user_id) REFERENCES users (user_id)
) ENGINE=InnoDB;
