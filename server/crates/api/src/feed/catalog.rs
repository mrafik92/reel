//! The merged title catalog behind the Home feed (#175).
//!
//! Every library movie / show and every listed IPTV title (enabled source, not missing, not a
//! #297 duplicate, the card version of a #137 group) becomes **one** entry per title, matched with
//! the provider-independent identity of A105 ([`TitleId::matches`]). Library copies of the same
//! title in several libraries merge too. The snapshot is shared by every user: per-user
//! visibility (libraries, VOD access) is applied when a feed is built, from the copies an entry
//! keeps. It holds only what ranking needs; display fields (synopsis, artwork URLs, progress) are
//! read for the few titles a feed page shows.

use std::collections::HashMap;

use reel_core::{
    identity::{TitleId, TitleKind},
    text::fold,
};
use sqlx::{Row, SqlitePool};

use crate::browse::RUNTIME_EXPR;

/// One library copy of a title.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct LibCopy {
    pub item_id: i64,
    pub library_id: i64,
}

#[derive(Debug, Clone)]
pub(crate) struct CatTitle {
    pub kind: TitleKind,
    pub tmdb_id: Option<i64>,
    /// Display title: the library's when the library has it.
    pub title: String,
    title_norm: String,
    pub year: Option<i64>,
    /// Library copies, oldest item first.
    pub lib: Vec<LibCopy>,
    /// The IPTV row (`vod_movies.id` / `vod_series.id`) a card shows.
    pub vod: Option<i64>,
    /// Indexes into [`Catalog::genres`], library genres first.
    pub genres: Vec<u16>,
    /// 0–10: the library's TMDB score, else the cached TMDB score of the IPTV row, else the
    /// provider's.
    pub rating: Option<f64>,
    /// `rating` is TMDB's (library metadata, or the IPTV ratings cache), not the provider's.
    pub rating_tmdb: bool,
    /// TMDB vote count, when known (IPTV ratings cache).
    pub votes: Option<i64>,
    /// Movies only.
    pub runtime_s: Option<i64>,
    /// When the title reached Reel: the library's date when it is in a library.
    pub added_at: i64,
    pub poster: bool,
    /// A backdrop that can fill the billboard (#436): the library copy's image or a TMDB backdrop
    /// (the IPTV copy's TMDB details, or `title_artwork`). The provider's pictures don't count:
    /// they are often a few hundred pixels wide, too small for a 1776 px card.
    pub wide_backdrop: bool,
}

impl CatTitle {
    fn id(&self) -> TitleId {
        TitleId {
            kind: self.kind,
            tmdb_id: self.tmdb_id,
            title_norm: self.title_norm.clone(),
            year: self.year,
        }
    }
}

#[derive(Default)]
pub(crate) struct Catalog {
    pub titles: Vec<CatTitle>,
    /// Canonical genre names.
    pub genres: Vec<String>,
    by_item: HashMap<i64, u32>,
    by_vod: HashMap<(TitleKind, i64), u32>,
    by_tmdb: HashMap<(TitleKind, i64), Vec<u32>>,
    by_norm: HashMap<(TitleKind, String), Vec<u32>>,
    genre_ids: HashMap<String, u16>,
}

impl Catalog {
    /// The title a library movie or show belongs to.
    pub fn by_item(&self, item_id: i64) -> Option<u32> {
        self.by_item.get(&item_id).copied()
    }

    /// The title an IPTV movie / series row belongs to (any version of its #137 group).
    pub fn by_vod(&self, kind: TitleKind, id: i64) -> Option<u32> {
        self.by_vod.get(&(kind, id)).copied()
    }

    /// The title with this identity (A105 rule).
    pub fn find(&self, id: &TitleId) -> Option<u32> {
        let by_tmdb = id
            .tmdb_id
            .and_then(|t| self.by_tmdb.get(&(id.kind, t)))
            .into_iter()
            .flatten();
        let by_norm = self
            .by_norm
            .get(&(id.kind, id.title_norm.clone()))
            .into_iter()
            .flatten();
        by_tmdb
            .chain(by_norm)
            .copied()
            .find(|&i| self.titles[i as usize].id().matches(id))
    }

    /// The title with this TMDB id (TMDB recommendations, trending).
    pub fn by_tmdb(&self, kind: TitleKind, tmdb_id: i64) -> Option<u32> {
        self.by_tmdb
            .get(&(kind, tmdb_id))
            .and_then(|v| v.first().copied())
    }

    pub fn genre_name(&self, g: u16) -> &str {
        &self.genres[g as usize]
    }

    fn genre(&mut self, name: &str) -> u16 {
        let key = fold(name);
        if let Some(&g) = self.genre_ids.get(&key) {
            return g;
        }
        let g = self.genres.len() as u16;
        self.genres.push(name.to_string());
        self.genre_ids.insert(key, g);
        g
    }

    fn add_genres(&mut self, idx: u32, raw: &str) {
        for name in canonical_genres(raw) {
            let g = self.genre(&name);
            let t = &mut self.titles[idx as usize];
            if !t.genres.contains(&g) {
                t.genres.push(g);
            }
        }
    }

    fn index(&mut self, idx: u32) {
        let t = &self.titles[idx as usize];
        let (kind, tmdb, norm) = (t.kind, t.tmdb_id, t.title_norm.clone());
        if let Some(tmdb) = tmdb {
            let v = self.by_tmdb.entry((kind, tmdb)).or_default();
            if !v.contains(&idx) {
                v.push(idx);
            }
        }
        if !norm.is_empty() {
            let v = self.by_norm.entry((kind, norm)).or_default();
            if !v.contains(&idx) {
                v.push(idx);
            }
        }
    }

    fn push(&mut self, t: CatTitle) -> u32 {
        let idx = self.titles.len() as u32;
        self.titles.push(t);
        self.index(idx);
        idx
    }

    /// Read the whole catalog. A few queries; no per-title lookups.
    pub async fn load(db: &SqlitePool) -> sqlx::Result<Catalog> {
        let mut cat = Catalog::default();

        // ── library movies and shows ──
        let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT i.id, i.library_id, i.kind, i.title, i.year, i.tmdb_id, i.rating, \
               CASE WHEN i.kind = 'movie' THEN CAST({RUNTIME_EXPR} AS INTEGER) END AS runtime, \
               i.added_at, i.poster IS NOT NULL AS has_poster, i.backdrop IS NOT NULL AS has_backdrop \
             FROM media_items i WHERE i.kind IN ('movie', 'show') ORDER BY i.id"
        )))
        .fetch_all(db)
        .await?;
        for r in &rows {
            let kind = if r.get::<String, _>("kind") == "show" {
                TitleKind::Series
            } else {
                TitleKind::Movie
            };
            let title: String = r.get("title");
            let id = TitleId::new(kind, r.get("tmdb_id"), &title, r.get("year"));
            let copy = LibCopy {
                item_id: r.get("id"),
                library_id: r.get("library_id"),
            };
            let rating = r.get::<Option<f64>, _>("rating").filter(|x| *x > 0.0);
            let runtime = r.get::<Option<i64>, _>("runtime").filter(|x| *x > 0);
            let (poster, wide_backdrop): (bool, bool) =
                (r.get("has_poster"), r.get("has_backdrop"));
            let idx = match cat.find(&id) {
                Some(idx) => {
                    let t = &mut cat.titles[idx as usize];
                    t.lib.push(copy);
                    t.tmdb_id = t.tmdb_id.or(id.tmdb_id);
                    t.year = t.year.or(id.year);
                    if t.rating.is_none() && rating.is_some() {
                        (t.rating, t.rating_tmdb) = (rating, true);
                    }
                    t.runtime_s = t.runtime_s.or(runtime);
                    t.poster |= poster;
                    t.wide_backdrop |= wide_backdrop;
                    cat.index(idx);
                    idx
                }
                None => cat.push(CatTitle {
                    kind,
                    tmdb_id: id.tmdb_id,
                    title,
                    title_norm: id.title_norm,
                    year: id.year,
                    lib: vec![copy],
                    vod: None,
                    genres: vec![],
                    rating,
                    rating_tmdb: rating.is_some(),
                    votes: None,
                    runtime_s: runtime,
                    added_at: r.get("added_at"),
                    poster,
                    wide_backdrop,
                }),
            };
            cat.by_item.insert(copy.item_id, idx);
        }
        let genres: Vec<(i64, String)> = sqlx::query_as(
            "SELECT ig.item_id, g.name FROM item_genres ig JOIN genres g ON g.id = ig.genre_id \
             JOIN media_items i ON i.id = ig.item_id WHERE i.kind IN ('movie', 'show') \
             ORDER BY ig.item_id, g.id",
        )
        .fetch_all(db)
        .await?;
        for (item, name) in genres {
            if let Some(idx) = cat.by_item(item) {
                cat.add_genres(idx, &name);
            }
        }

        // ── IPTV: the card version of each title on an enabled source ──
        for kind in [TitleKind::Movie, TitleKind::Series] {
            let (table, runtime) = match kind {
                TitleKind::Movie => (
                    "vod_movies",
                    "COALESCE(m.runtime_s, json_extract(r.details_json, '$.runtime_s'))",
                ),
                TitleKind::Series => ("vod_series", "NULL"),
            };
            let from = format!(
                "FROM {table} m JOIN iptv_sources src ON src.id = m.source_id AND src.enabled = 1 \
                 LEFT JOIN vod_tmdb_ratings r ON r.kind = '{k}' AND r.tmdb_id = m.tmdb_id \
                 WHERE m.missing = 0 AND m.duplicate = 0",
                k = kind.as_str()
            );
            let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
                "SELECT m.id, m.title, m.title_norm, m.year, m.tmdb_id, m.genres, m.group_key, \
                   COALESCE(r.score, NULLIF(m.rating, 0)) AS rating, r.score IS NOT NULL AS tmdb_score, \
                   r.vote_count, \
                   CAST({runtime} AS INTEGER) AS runtime, COALESCE(m.added_at, 0) AS added_at, \
                   m.poster IS NOT NULL AS has_poster, \
                   NULLIF(trim(json_extract(r.details_json, '$.backdrop')), '') IS NOT NULL \
                     AS has_backdrop \
                 {from} AND m.group_rank = 0 ORDER BY m.id"
            )))
            .fetch_all(db)
            .await?;
            let mut by_group: HashMap<String, u32> = HashMap::new();
            for r in &rows {
                let vod: i64 = r.get("id");
                let id = TitleId {
                    kind,
                    tmdb_id: r.get::<Option<i64>, _>("tmdb_id").filter(|t| *t > 0),
                    title_norm: r.get("title_norm"),
                    year: r.get("year"),
                };
                let rating = r.get::<Option<f64>, _>("rating").filter(|x| *x > 0.0);
                let tmdb_score: bool = r.get("tmdb_score");
                let (poster, wide_backdrop): (bool, bool) =
                    (r.get("has_poster"), r.get("has_backdrop"));
                let idx = match cat.find(&id) {
                    Some(idx) => {
                        let t = &mut cat.titles[idx as usize];
                        // A second IPTV title matching the same entry (one group with a TMDB id,
                        // one without) folds into it too: a title shows once.
                        if t.vod.is_none() {
                            t.vod = Some(vod);
                            t.tmdb_id = t.tmdb_id.or(id.tmdb_id);
                            t.year = t.year.or(id.year);
                            if t.rating.is_none() && rating.is_some() {
                                (t.rating, t.rating_tmdb) = (rating, tmdb_score);
                            }
                            t.votes = r.get("vote_count");
                            t.runtime_s = t.runtime_s.or(r.get("runtime"));
                            t.poster |= poster;
                            t.wide_backdrop |= wide_backdrop;
                            if t.lib.is_empty() {
                                t.added_at = r.get("added_at");
                            }
                            cat.index(idx);
                        }
                        idx
                    }
                    None => cat.push(CatTitle {
                        kind,
                        tmdb_id: id.tmdb_id,
                        title: r.get("title"),
                        title_norm: id.title_norm,
                        year: id.year,
                        lib: vec![],
                        vod: Some(vod),
                        genres: vec![],
                        rating,
                        rating_tmdb: tmdb_score && rating.is_some(),
                        votes: r.get("vote_count"),
                        runtime_s: r.get::<Option<i64>, _>("runtime").filter(|x| *x > 0),
                        added_at: r.get("added_at"),
                        poster,
                        wide_backdrop,
                    }),
                };
                cat.by_vod.insert((kind, vod), idx);
                if let Some(g) = r.get::<Option<String>, _>("group_key") {
                    by_group.insert(g, idx);
                }
                if let Some(g) = r.get::<Option<String>, _>("genres") {
                    cat.add_genres(idx, &g);
                }
            }
            // The other versions of each group: progress recorded on them maps to the title.
            let others: Vec<(i64, String)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
                "SELECT m.id, m.group_key {from} AND m.group_rank > 0 AND m.group_key IS NOT NULL"
            )))
            .fetch_all(db)
            .await?;
            for (vod, group) in others {
                if let Some(&idx) = by_group.get(&group) {
                    cat.by_vod.insert((kind, vod), idx);
                }
            }
        }

        // ── TMDB backdrops from title artwork (#350): a title whose only backdrop is there can be
        // featured too (#429). Not part of the fingerprint: the artwork worker writes every
        // second, so a new backdrop shows after the next rebuild (at most `CATALOG_MAX_AGE`).
        let arts: Vec<(String, i64)> = sqlx::query_as(
            "SELECT kind, tmdb_id FROM title_artwork \
             WHERE backdrop_path IS NOT NULL AND trim(backdrop_path) <> ''",
        )
        .fetch_all(db)
        .await?;
        for (kind, tmdb_id) in arts {
            let Some(kind) = TitleKind::parse(&kind) else {
                continue;
            };
            for &idx in cat.by_tmdb.get(&(kind, tmdb_id)).into_iter().flatten() {
                cat.titles[idx as usize].wide_backdrop = true;
            }
        }
        Ok(cat)
    }
}

/// A cheap summary of what the catalog was built from; a change means rebuild.
pub(crate) async fn fingerprint(db: &SqlitePool) -> sqlx::Result<String> {
    let (a, b, c, d, e): (i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM media_items WHERE kind IN ('movie', 'show')), \
           (SELECT COALESCE(max(updated_at), 0) FROM media_items), \
           (SELECT count(*) FROM item_genres), \
           (SELECT COALESCE(sum(id * 31 + enabled * 7 + COALESCE(last_vod_at, 0)), 0) FROM iptv_sources), \
           (SELECT COALESCE(max(fetched_at), 0) * 1000003 + count(*) FROM vod_tmdb_ratings)",
    )
    .fetch_one(db)
    .await?;
    Ok(format!("{a}:{b}:{c}:{d}:{e}"))
}

/// Canonical genre names in a library or provider genre value. Library genres come from TMDB
/// ("Science Fiction", "Sci-Fi & Fantasy" for TV); provider genres are free text, often a comma
/// or slash list in any case. Names that mean the same are merged ("Sci-Fi" = "Science
/// Fiction"), TMDB's TV pairs are split, and everything else keeps its own name, title-cased so
/// "drama" and "Drama" are one genre.
pub(crate) fn canonical_genres(raw: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |s: &str| {
        if !s.is_empty() && !out.iter().any(|o| o == s) {
            out.push(s.to_string());
        }
    };
    for part in raw.split([',', '/', '|', ';']) {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        match alias(part) {
            Some(names) => names.iter().for_each(|n| add(n)),
            None if part.contains('&') => {
                for p in part.split('&').map(str::trim) {
                    match alias(p) {
                        Some(names) => names.iter().for_each(|n| add(n)),
                        None => add(&title_case(p)),
                    }
                }
            }
            None => add(&title_case(part)),
        }
    }
    out
}

fn alias(name: &str) -> Option<&'static [&'static str]> {
    let key = fold(name);
    Some(match key.as_str() {
        "sci fi" | "scifi" | "sci fi film" | "science fiction" | "sf" => &["Science Fiction"],
        "sci fi fantasy" | "sci fi and fantasy" => &["Science Fiction", "Fantasy"],
        "action adventure" | "action and adventure" => &["Action", "Adventure"],
        "war politics" | "war and politics" => &["War"],
        "action" | "action film" | "action movies" => &["Action"],
        "adventure" | "adventures" => &["Adventure"],
        "animation" | "animated" | "cartoon" | "cartoons" => &["Animation"],
        "comedy" | "comedies" => &["Comedy"],
        "crime" | "crime film" => &["Crime"],
        "documentary" | "documentaries" | "docu" => &["Documentary"],
        "drama" | "dramas" => &["Drama"],
        "family" => &["Family"],
        "fantasy" => &["Fantasy"],
        "history" | "historical" => &["History"],
        "horror" => &["Horror"],
        "kids" | "children" | "kid" => &["Kids"],
        "music" | "musical" | "musicals" => &["Music"],
        "mystery" | "mysteries" => &["Mystery"],
        "romance" | "romantic" => &["Romance"],
        "thriller" | "thrillers" | "suspense" => &["Thriller"],
        "war" => &["War"],
        "western" | "westerns" => &["Western"],
        "tv movie" => &["TV Movie"],
        "reality" | "reality tv" => &["Reality"],
        "soap" => &["Soap"],
        "talk" => &["Talk"],
        "news" => &["News"],
        _ => return None,
    })
}

fn title_case(s: &str) -> String {
    s.split_whitespace()
        .map(|w| {
            let mut c = w.chars();
            match c.next() {
                Some(f) => f
                    .to_uppercase()
                    .chain(c.flat_map(char::to_lowercase))
                    .collect(),
                None => String::new(),
            }
        })
        .collect::<Vec<String>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn genre_names_merge() {
        assert_eq!(canonical_genres("Sci-Fi"), ["Science Fiction"]);
        assert_eq!(canonical_genres("Science Fiction"), ["Science Fiction"]);
        assert_eq!(
            canonical_genres("Sci-Fi & Fantasy"),
            ["Science Fiction", "Fantasy"]
        );
        assert_eq!(
            canonical_genres("Action & Adventure, drama"),
            ["Action", "Adventure", "Drama"]
        );
        assert_eq!(
            canonical_genres("comedies / Romantic"),
            ["Comedy", "Romance"]
        );
        assert_eq!(canonical_genres("film NOIR"), ["Film Noir"]);
        assert_eq!(canonical_genres("Drama, Drama,, "), ["Drama"]);
        assert!(canonical_genres(" , ").is_empty());
    }

    async fn db() -> SqlitePool {
        let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            "INSERT INTO libraries (id, name, kind) VALUES (1, 'A', 'movies'), (2, 'B', 'movies'),
                (3, 'S', 'shows');
             INSERT INTO media_items (id, library_id, kind, title, year, tmdb_id, rating) VALUES
                (1, 1, 'movie', 'The Matrix', 1999, 603, 8.2),
                (2, 2, 'movie', 'The Matrix', 1999, 603, NULL),
                (3, 1, 'movie', 'Dune', 1984, NULL, NULL),
                (4, 3, 'show', 'Dark', 2017, 70523, NULL);
             INSERT INTO genres (id, name) VALUES (1, 'Science Fiction'), (2, 'Sci-Fi & Fantasy');
             INSERT INTO item_genres VALUES (1, 1), (4, 2);
             INSERT INTO iptv_sources (id, name, kind, url, enabled) VALUES
                (1, 'P', 'xtream', 'https://p.invalid', 1), (2, 'Off', 'xtream', 'https://o.invalid', 0);
             INSERT INTO vod_movies (id, source_id, stream_id, title, title_norm, year, tmdb_id, genres,
                group_key, group_rank) VALUES
                (10, 1, 1, 'The Matrix', 'the matrix', 1999, 603, 'Sci-Fi', 'tmdb:603', 0),
                (11, 1, 2, 'The Matrix 4K', 'the matrix', 1999, 603, NULL, 'tmdb:603', 1),
                (12, 1, 3, 'Matrix', 'the matrix', 1999, NULL, NULL, 't:the matrix:1999', 0),
                (13, 1, 4, 'Dune', 'dune', 2021, 438631, 'Science Fiction', 'tmdb:438631', 0),
                (14, 2, 5, 'Hidden', 'hidden', 2000, NULL, NULL, NULL, 0);
             INSERT INTO vod_series (id, source_id, series_id, title, title_norm, year, tmdb_id)
                VALUES (20, 1, 1, 'Dark', 'dark', 2017, 70523);",
        )
        .execute(&db)
        .await
        .unwrap();
        db
    }

    #[tokio::test]
    async fn one_entry_per_title() {
        let cat = Catalog::load(&db().await).await.unwrap();
        let matrix = cat.by_item(1).unwrap();
        assert_eq!(cat.by_item(2), Some(matrix), "two library copies merge");
        assert_eq!(cat.by_vod(TitleKind::Movie, 10), Some(matrix));
        assert_eq!(
            cat.by_vod(TitleKind::Movie, 11),
            Some(matrix),
            "other version"
        );
        assert_eq!(
            cat.by_vod(TitleKind::Movie, 12),
            Some(matrix),
            "IPTV row without TMDB id folds in by title + year"
        );
        let t = &cat.titles[matrix as usize];
        assert_eq!(t.lib.len(), 2);
        assert_eq!(t.vod, Some(10));
        assert_eq!(t.rating, Some(8.2));
        assert_eq!(cat.genre_name(t.genres[0]), "Science Fiction");
        assert_eq!(t.genres.len(), 1, "Sci-Fi = Science Fiction");
        // remakes stay apart
        assert_ne!(cat.by_item(3), cat.by_vod(TitleKind::Movie, 13));
        // kinds never mix; series merge by TMDB id
        let dark = cat.by_item(4).unwrap();
        assert_eq!(cat.by_vod(TitleKind::Series, 20), Some(dark));
        let names: Vec<&str> = cat.titles[dark as usize]
            .genres
            .iter()
            .map(|g| cat.genre_name(*g))
            .collect();
        assert_eq!(names, ["Science Fiction", "Fantasy"]);
        // disabled source
        assert_eq!(cat.by_vod(TitleKind::Movie, 14), None);
        assert_eq!(cat.titles.len(), 4);
    }
}
