-- Run these statements in order on the existing application database.
-- The in-place renames preserve IDs and update foreign key column references.
RENAME TABLE families TO user_groups;

ALTER TABLE user_groups RENAME COLUMN family_id TO group_id;
ALTER TABLE users
  RENAME COLUMN family_id TO group_id,
  RENAME COLUMN family_joined_at TO group_joined_at;
ALTER TABLE brackets RENAME COLUMN family_id TO group_id;
ALTER TABLE bracket_members RENAME COLUMN family_id TO group_id;

-- Update the legacy title created by seed_beatles_bracket.sql.
UPDATE brackets
SET title = 'Group Beatles Bracket'
WHERE title = 'Family Beatles Bracket' AND artist = 'The Beatles';
