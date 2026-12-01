-- "Report a problem" on library movies and episodes (#144).
-- The unused `issues` table from 0001 had no route or code; this replaces it with what the
-- report flow needs: the reason, the outcome, and the link to the replacement download.
DROP TABLE IF EXISTS issues;

CREATE TABLE item_reports (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- NULL once the library item is gone; `item_title` keeps the report readable.
  item_id          INTEGER REFERENCES media_items(id) ON DELETE SET NULL,
  item_title       TEXT NOT NULL,
  item_kind        TEXT NOT NULL CHECK (item_kind IN ('movie','episode')),
  reason           TEXT NOT NULL CHECK (reason IN ('wrong_file','wrong_match','broken','subtitles','other')),
  message          TEXT,
  language         TEXT,
  status           TEXT NOT NULL DEFAULT 'open'
                   CHECK (status IN ('open','replacing','resolved','dismissed','failed')),
  outcome          TEXT,
  -- The replacement download, tracked as a request (no FK: requests is rebuilt by migrations).
  request_id       INTEGER,
  -- Highest media_files.id on the item when its file was replaced: a newer file resolves the report.
  replaced_file_id INTEGER,
  handled_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at       INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at       INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX idx_item_reports_item ON item_reports(item_id, status);
CREATE INDEX idx_item_reports_user ON item_reports(user_id, created_at);
CREATE INDEX idx_item_reports_status ON item_reports(status);
