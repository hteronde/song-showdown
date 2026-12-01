ALTER TABLE matchups
  ADD COLUMN tiebreaker_override ENUM('random', 'seed', 'seed_low', 'speed', 'admin_vote', 'song') NULL
  AFTER admin_tiebreaker_entry_id;
