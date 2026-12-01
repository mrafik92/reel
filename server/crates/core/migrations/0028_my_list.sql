-- My List (#139): one list per user for library, IPTV and requestable titles.
--
-- Entries are keyed by the provider-independent title identity (reel_core::identity): kind,
-- TMDB id when known, else the folded title + year. `item_id` and `vod_id` only remember where
-- the title was last found, so an entry survives a library rescan or an IPTV provider change
-- and re-attaches to whichever source has the title now.
--
-- The old table required a library item or a TMDB id and had no kind (TMDB movie and TV ids
-- overlap). Nothing wrote to it before this migration; library rows are carried over anyway.
CREATE TABLE watchlist_v2 (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('movie','series')),
  tmdb_id       INTEGER,
  title         TEXT NOT NULL,
  title_norm    TEXT NOT NULL,
  year          INTEGER,
  -- TMDB poster path, for titles that are only requestable (no library or IPTV row)
  poster_path   TEXT,
  -- last library movie/show it matched
  item_id       INTEGER REFERENCES media_items(id) ON DELETE SET NULL,
  -- last IPTV row it matched (vod_movies.id or vod_series.id, by kind); no FK, may be stale
  vod_id        INTEGER,
  -- IPTV series: episodes the user has seen listed, and when (for "new episodes")
  episodes_seen INTEGER,
  seen_at       INTEGER,
  added_at      INTEGER NOT NULL DEFAULT (unixepoch())
);

INSERT INTO watchlist_v2 (id, user_id, kind, tmdb_id, title, title_norm, year, item_id, added_at)
SELECT w.id, w.user_id, CASE WHEN i.kind = 'show' THEN 'series' ELSE 'movie' END,
       COALESCE(w.tmdb_id, i.tmdb_id), i.title, lower(i.title), i.year, w.item_id, w.added_at
FROM watchlist w JOIN media_items i ON i.id = w.item_id
WHERE i.kind IN ('movie', 'show');

DROP TABLE watchlist;
ALTER TABLE watchlist_v2 RENAME TO watchlist;
CREATE INDEX idx_watchlist_user ON watchlist(user_id, kind, added_at);
CREATE INDEX idx_watchlist_tmdb ON watchlist(tmdb_id);
CREATE INDEX idx_watchlist_norm ON watchlist(title_norm);
