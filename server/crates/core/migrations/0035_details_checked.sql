-- When enrichment last asked TMDB about a show and every season answered (#548). Shows whose
-- episodes still have no picture are asked again: at once when the lookup was missed or failed,
-- otherwise after a week (`reel_metadata::missing_details`).
ALTER TABLE media_items ADD COLUMN details_checked_at INTEGER;
