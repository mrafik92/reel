-- Title artwork for the TV interface (#350): TMDB logo art, tagline and a backdrop, stored once per
-- TMDB title so the library, IPTV and Discover read the same row (reel_metadata::artwork).
--
-- Library titles get theirs during enrichment. Everything else is filled by a paced worker, and
-- only for titles something asked for (`wanted_at`): library titles, My List, IPTV Continue
-- watching, and the titles the Home feed shows. A row TMDB had no logo for is asked again after
-- 30 days while it is still wanted.
CREATE TABLE title_artwork (
  -- reel_core::identity kinds: a library `show` is a `series`
  kind          TEXT NOT NULL CHECK (kind IN ('movie','series')),
  tmdb_id       INTEGER NOT NULL,
  -- TMDB image paths (`/abc.png`), served through the TMDB image cache
  logo_path     TEXT,
  tagline       TEXT,
  backdrop_path TEXT,
  -- when TMDB was last asked; NULL = wanted, not asked yet
  fetched_at    INTEGER,
  -- when something last asked for this title's artwork
  wanted_at     INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (kind, tmdb_id)
);
CREATE INDEX idx_title_artwork_fetched ON title_artwork(fetched_at);
