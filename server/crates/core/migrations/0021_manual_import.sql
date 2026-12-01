-- Rebuild the status CHECK constraint while retaining requests and their download history.
CREATE TABLE requests_new (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_type         TEXT NOT NULL CHECK (media_type IN ('movie','tv')),
  tmdb_id            INTEGER NOT NULL,
  seasons_json       TEXT,
  status             TEXT NOT NULL DEFAULT 'requested' CHECK (status IN
    ('requested','approved','searching','not_found','queued','downloading','stalled','importing','import_blocked','available','failed','declined')),
  arr_kind           TEXT CHECK (arr_kind IN ('sonarr','radarr')),
  arr_id             INTEGER REFERENCES arr_servers(id) ON DELETE SET NULL,
  quality_profile_id INTEGER,
  root_folder        TEXT,
  approved_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at         INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at         INTEGER NOT NULL DEFAULT (unixepoch()),
  note               TEXT,
  arr_item_id        INTEGER,
  title              TEXT,
  poster             TEXT
);
INSERT INTO requests_new SELECT * FROM requests;
-- Preserve the request id high-water mark, including deleted requests.
UPDATE sqlite_sequence SET seq = MAX(seq, (SELECT seq FROM sqlite_sequence WHERE name = 'requests'))
WHERE name = 'requests_new';
INSERT INTO sqlite_sequence (name, seq)
SELECT 'requests_new', seq FROM sqlite_sequence WHERE name = 'requests'
AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'requests_new');

CREATE TEMP TABLE saved_request_downloads AS SELECT * FROM request_downloads;
DROP TABLE request_downloads;
DROP TABLE requests;
ALTER TABLE requests_new RENAME TO requests;

CREATE INDEX idx_requests_user_id ON requests(user_id);
CREATE INDEX idx_requests_tmdb_id ON requests(tmdb_id);
CREATE INDEX idx_requests_status ON requests(status);

CREATE INDEX idx_requests_arr_item ON requests(arr_kind, arr_item_id);

CREATE TABLE request_downloads (
  request_id    INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  arr_queue_id  INTEGER,
  download_id   TEXT,
  state         TEXT,
  release_title TEXT,
  size          INTEGER,
  last_progress REAL,
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (request_id, download_id)
);

INSERT INTO request_downloads SELECT * FROM saved_request_downloads;
DROP TABLE saved_request_downloads;
