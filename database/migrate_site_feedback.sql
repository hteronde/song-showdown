CREATE TABLE IF NOT EXISTS site_feedback (
  feedback_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  group_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  kind ENUM('complaint','suggestion') NOT NULL,
  message VARCHAR(2000) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (feedback_id),
  KEY ix_site_feedback_group (group_id, feedback_id),
  CONSTRAINT fk_site_feedback_group FOREIGN KEY (group_id) REFERENCES user_groups (group_id),
  CONSTRAINT fk_site_feedback_author FOREIGN KEY (user_id) REFERENCES users (user_id)
) ENGINE=InnoDB;
