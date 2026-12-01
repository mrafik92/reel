-- Keep IPTV watch history and channel favourites when the provider changes (#140).
--
-- Per-user state now also records *what* it was recorded on, so `reel_iptv::portable::reattach`
-- can move it to the same title or channel on another source (or after the provider renumbers
-- its catalog). Rows whose title or channel no source has any more are kept, not deleted.

-- VOD progress: the title identity (reel_core::identity) of the movie, or of an episode's series
-- plus its season and episode number. `item_id` has no foreign key, so these rows already
-- survive a deleted source; the identity is what lets them find the title again.
ALTER TABLE vod_watch ADD COLUMN tmdb_id INTEGER;
ALTER TABLE vod_watch ADD COLUMN title TEXT;
ALTER TABLE vod_watch ADD COLUMN title_norm TEXT;
ALTER TABLE vod_watch ADD COLUMN year INTEGER;
ALTER TABLE vod_watch ADD COLUMN season_no INTEGER;
ALTER TABLE vod_watch ADD COLUMN episode_no INTEGER;

UPDATE vod_watch SET (tmdb_id, title, title_norm, year) =
  (SELECT m.tmdb_id, m.title, m.title_norm, m.year FROM vod_movies m WHERE m.id = vod_watch.item_id)
WHERE kind = 'movie';
UPDATE vod_watch SET (tmdb_id, title, title_norm, year, season_no, episode_no) =
  (SELECT s.tmdb_id, s.title, s.title_norm, s.year, e.season_no, e.episode_no
   FROM vod_episodes e JOIN vod_series s ON s.id = e.series_pk WHERE e.id = vod_watch.item_id)
WHERE kind = 'episode';
CREATE INDEX idx_vod_watch_detached ON vod_watch(kind, title_norm);

-- Channel favourites: deleting a channel (a removed source) used to delete the favourite. It now
-- clears `channel_id` and keeps how to find the channel again: XMLTV id, tvg-id and normalised
-- name (`reel_iptv::epg::norm_name`, filled in by `reattach`).
CREATE TABLE user_channel_favorites_v2 (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id INTEGER REFERENCES channels(id) ON DELETE SET NULL,
  name       TEXT,
  name_norm  TEXT,
  epg_id     TEXT,
  tvg_id     TEXT,
  rank       INTEGER NOT NULL DEFAULT 0,
  added_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (user_id, channel_id)
);
INSERT INTO user_channel_favorites_v2 (user_id, channel_id, name, epg_id, tvg_id, rank, added_at)
SELECT f.user_id, f.channel_id, c.name, c.epg_channel_id, c.tvg_id, f.rank, f.added_at
FROM user_channel_favorites f JOIN channels c ON c.id = f.channel_id;
DROP TABLE user_channel_favorites;
ALTER TABLE user_channel_favorites_v2 RENAME TO user_channel_favorites;
CREATE INDEX idx_user_channel_favorites_channel ON user_channel_favorites(channel_id);
CREATE INDEX idx_user_channel_favorites_user ON user_channel_favorites(user_id, rank);
