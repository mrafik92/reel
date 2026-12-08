-- Arabic search folding (#483): `reel_core::text::fold` now maps the alef forms أ إ آ ٱ to ا, ة to
-- ه and ى to ي. Re-fold the stored `title_norm` columns the same way so searches and title matching
-- agree with them before the next IPTV sync rewrites the catalog. (Harakat, which the old fold turned
-- into spaces, are fixed by that sync; they are rare in titles.)
UPDATE vod_movies SET title_norm =
  replace(replace(replace(replace(replace(replace(title_norm, 'أ', 'ا'), 'إ', 'ا'), 'آ', 'ا'), 'ٱ', 'ا'), 'ة', 'ه'), 'ى', 'ي')
  WHERE title_norm GLOB '*[أإآٱةى]*';
UPDATE vod_series SET title_norm =
  replace(replace(replace(replace(replace(replace(title_norm, 'أ', 'ا'), 'إ', 'ا'), 'آ', 'ا'), 'ٱ', 'ا'), 'ة', 'ه'), 'ى', 'ي')
  WHERE title_norm GLOB '*[أإآٱةى]*';
UPDATE watchlist SET title_norm =
  replace(replace(replace(replace(replace(replace(title_norm, 'أ', 'ا'), 'إ', 'ا'), 'آ', 'ا'), 'ٱ', 'ا'), 'ة', 'ه'), 'ى', 'ي')
  WHERE title_norm GLOB '*[أإآٱةى]*';
UPDATE vod_watch SET title_norm =
  replace(replace(replace(replace(replace(replace(title_norm, 'أ', 'ا'), 'إ', 'ا'), 'آ', 'ا'), 'ٱ', 'ا'), 'ة', 'ه'), 'ى', 'ي')
  WHERE title_norm GLOB '*[أإآٱةى]*';
