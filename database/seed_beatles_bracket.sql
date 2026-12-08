-- Create the completed Beatles history bracket for the Morgan group.
-- Safe to rerun: an existing bracket with this group/title/artist is reused.
USE music_bracket;

INSERT INTO brackets (
  group_id,
  created_by_user_id,
  title,
  artist,
  bracket_year,
  status
)
SELECT
  bracket_group.group_id,
  creator.user_id,
  'Group Beatles Bracket',
  'The Beatles',
  NULL,
  'complete'
FROM user_groups AS bracket_group
JOIN users AS creator
  ON creator.group_id = bracket_group.group_id
WHERE bracket_group.name = 'Morgan'
  AND creator.email = 'alex@example.com'
  AND NOT EXISTS (
    SELECT 1
    FROM brackets AS existing
    WHERE existing.group_id = bracket_group.group_id
      AND existing.title = 'Group Beatles Bracket'
      AND existing.artist = 'The Beatles'
  );

INSERT IGNORE INTO bracket_members (bracket_id, group_id, user_id)
SELECT bracket.bracket_id, bracket.group_id, bracket.created_by_user_id
FROM brackets AS bracket
WHERE bracket.title = 'Group Beatles Bracket'
  AND bracket.artist = 'The Beatles'
  AND EXISTS (
    SELECT 1
    FROM user_groups AS bracket_group
    WHERE bracket_group.group_id = bracket.group_id
      AND bracket_group.name = 'Morgan'
  );
