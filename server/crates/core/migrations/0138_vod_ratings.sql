-- TMDB ratings for IPTV titles (#138). Filled in the background by `reel_api::vod_ratings`, a few
-- titles at a time, and keyed by TMDB identity so catalog refreshes never trigger a re-fetch.

-- When the background matcher last searched TMDB for a row without a provider TMDB id.
ALTER TABLE vod_movies ADD COLUMN ratings_match_checked_at INTEGER;
ALTER TABLE vod_series ADD COLUMN ratings_match_checked_at INTEGER;

CREATE TABLE vod_tmdb_ratings (
    kind         TEXT NOT NULL CHECK (kind IN ('movie', 'series')),
    tmdb_id      INTEGER NOT NULL,
    -- TMDB user score (0–10); NULL when TMDB has too few votes or no such title.
    score        REAL,
    vote_count   INTEGER,
    imdb_id      TEXT,
    -- Cast, overview, backdrop and runtime for the title page (`TmdbDetails` JSON).
    details_json TEXT,
    fetched_at   INTEGER NOT NULL,
    PRIMARY KEY (kind, tmdb_id)
);
CREATE INDEX idx_vod_tmdb_ratings_fetched ON vod_tmdb_ratings(fetched_at);
