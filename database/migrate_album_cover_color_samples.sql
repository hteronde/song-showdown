USE music_bracket;

CREATE TABLE IF NOT EXISTS album_cover_color_samples (
  cover_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  colors JSON NOT NULL,
  expires_at DATETIME(6) NULL
);
