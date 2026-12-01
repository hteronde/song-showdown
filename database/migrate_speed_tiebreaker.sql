ALTER TABLE brackets
  MODIFY COLUMN tiebreaker_option ENUM('random', 'seed', 'seed_low', 'admin_pick', 'speed') NOT NULL DEFAULT 'admin_pick';

ALTER TABLE matchups
  MODIFY COLUMN decided_tiebreaker ENUM('random', 'seed', 'seed_low', 'admin_pick', 'speed') NULL;

ALTER TABLE votes
  MODIFY COLUMN submitted_at DATETIME(6) NULL,
  ADD COLUMN admin_recorded BOOLEAN NOT NULL DEFAULT FALSE AFTER submitted_at;
