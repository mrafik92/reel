-- TMDB episode details for IPTV series (#444): names, descriptions, lengths and stills from TMDB's
-- season endpoint, kept per TMDB show so every provider listing of one series (and every login)
-- shares one fetch (reel_metadata::tmdb_episodes).
--
-- Kept apart from `vod_episodes`: the provider's series info rewrites title, overview, still and
-- runtime on every refresh, and the API picks TMDB's value or the provider's when it answers.

-- One row per TMDB season Reel asked about.
CREATE TABLE tmdb_seasons (
  tmdb_id    INTEGER NOT NULL,          -- TMDB TV id
  season_no  INTEGER NOT NULL,
  -- last answer from TMDB (including "no such season"); NULL = never answered
  fetched_at INTEGER,
  -- 1 while the season may still get episodes (an episode aired in the last 30 days, one without
  -- an air date or in the future, or TMDB had none): asked again after a day instead of 60 days
  running    INTEGER NOT NULL DEFAULT 1,
  -- last attempt, answered or failed; a failure waits 15 minutes before the next try
  tried_at   INTEGER NOT NULL,
  PRIMARY KEY (tmdb_id, season_no)
);

CREATE TABLE tmdb_episodes (
  tmdb_id    INTEGER NOT NULL,
  season_no  INTEGER NOT NULL,
  episode_no INTEGER NOT NULL,
  name       TEXT,
  overview   TEXT,
  -- TMDB image path (`/abc.jpg`), served through the TMDB image cache (`still` kind)
  still_path TEXT,
  runtime_s  INTEGER,
  PRIMARY KEY (tmdb_id, season_no, episode_no)
);
