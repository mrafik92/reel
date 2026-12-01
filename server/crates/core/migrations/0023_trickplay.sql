CREATE TABLE trickplay_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);
INSERT INTO trickplay_settings (id, enabled) VALUES (1, 1);

-- Fingerprint ties the result (or a failed attempt) to the current on-disk edition.
CREATE TABLE trickplay_files (
  file_id INTEGER PRIMARY KEY REFERENCES media_files(id) ON DELETE CASCADE,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  interval_s INTEGER NOT NULL,
  frame_count INTEGER NOT NULL,
  retry_at INTEGER NOT NULL
);
