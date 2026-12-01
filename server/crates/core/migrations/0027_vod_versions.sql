-- One title, several catalog entries (#137): cuts, qualities and languages of the same film or show
-- are grouped into one card with a version picker. Grouping is a view over the provider's rows,
-- recomputed by `reel_iptv::grouping::refresh` after every catalog refresh, source change, server
-- start and TMDB match; the rows themselves are never merged.

-- The provider's name as sent (language prefix and tags included), for the version label.
ALTER TABLE vod_movies ADD COLUMN name_raw TEXT;
ALTER TABLE vod_series ADD COLUMN name_raw TEXT;
-- `tmdb:<id>`, `t:<normalized title>:<year>` or `id:<row id>`; NULL until the first refresh.
ALTER TABLE vod_movies ADD COLUMN group_key TEXT;
ALTER TABLE vod_series ADD COLUMN group_key TEXT;
-- 0 = the version a card shows (best quality first); others follow.
ALTER TABLE vod_movies ADD COLUMN group_rank INTEGER NOT NULL DEFAULT 0;
ALTER TABLE vod_series ADD COLUMN group_rank INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_vod_movies_group ON vod_movies(group_key, group_rank);
CREATE INDEX idx_vod_series_group ON vod_series(group_key, group_rank);

-- The version a user last played, per title.
CREATE TABLE vod_version_choice (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind      TEXT NOT NULL CHECK (kind IN ('movie', 'series')),
  group_key TEXT NOT NULL,
  item_id   INTEGER NOT NULL,
  chosen_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, group_key)
);
