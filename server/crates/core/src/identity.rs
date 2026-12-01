//! Provider-independent title identity (#139, #140).
//!
//! A user's place in the catalog (My List, IPTV watch progress, played state) must outlive the
//! row it was recorded on: an IPTV provider can be replaced, re-imported or renumber its stream
//! ids, and a library title can be rescanned. So per-user state also stores *what* the title is:
//!
//! - **kind**: `movie` or `series` (a library `show` is a `series`);
//! - **TMDB id**, when known (from the provider, or the library's metadata);
//! - **folded title** ([`crate::text::fold`] of the cleaned title) and **year**, as the fallback.
//!
//! Two records are the same title when they have the same kind and
//!
//! - both have a TMDB id and the ids are equal, or
//! - at least one has no TMDB id, the folded titles are equal and non-empty, and the years are
//!   equal or at least one is unknown.
//!
//! TMDB ids never match by title: two titled "Dune" with different TMDB ids stay apart, and so do
//! remakes with different years. An episode is its series' identity plus season and episode
//! number. [`TitleId::matches`] and [`match_sql`] implement the same rule, so it can run in
//! Rust or inside a query.

use serde::{Deserialize, Serialize};

use crate::text::fold;

/// Movie or series, the two kinds of title a list or history entry can point at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TitleKind {
    Movie,
    Series,
}

impl TitleKind {
    pub fn as_str(self) -> &'static str {
        match self {
            TitleKind::Movie => "movie",
            TitleKind::Series => "series",
        }
    }

    /// From an API or table value: `movie`, or `series` / `show` / `tv`.
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "movie" | "movies" => Some(TitleKind::Movie),
            "series" | "show" | "tv" => Some(TitleKind::Series),
            _ => None,
        }
    }
}

/// The identity of one title, independent of any provider's or library's row ids.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TitleId {
    pub kind: TitleKind,
    pub tmdb_id: Option<i64>,
    /// [`fold`]ed title.
    pub title_norm: String,
    pub year: Option<i64>,
}

impl TitleId {
    /// `title` is the display title (folded here); a non-positive TMDB id counts as unknown.
    pub fn new(kind: TitleKind, tmdb_id: Option<i64>, title: &str, year: Option<i64>) -> Self {
        Self {
            kind,
            tmdb_id: tmdb_id.filter(|t| *t > 0),
            title_norm: fold(title),
            year,
        }
    }

    pub fn matches(&self, other: &TitleId) -> bool {
        if self.kind != other.kind {
            return false;
        }
        match (self.tmdb_id, other.tmdb_id) {
            (Some(a), Some(b)) => a == b,
            _ => {
                !self.title_norm.is_empty()
                    && self.title_norm == other.title_norm
                    && match (self.year, other.year) {
                        (Some(a), Some(b)) => a == b,
                        _ => true,
                    }
            }
        }
    }
}

/// SQL condition that is true when the rows aliased `a` and `b` are the same title by the rule
/// above. Both need `tmdb_id`, `title_norm` and `year` columns; the caller makes sure the kinds
/// agree (they usually live in a per-kind table). The leading `OR` lets SQLite use the
/// `tmdb_id` and `title_norm` indexes.
pub fn match_sql(a: &str, b: &str) -> String {
    format!(
        "(({a}.tmdb_id = {b}.tmdb_id OR {a}.title_norm = {b}.title_norm) AND \
         CASE WHEN {a}.tmdb_id > 0 AND {b}.tmdb_id > 0 THEN {a}.tmdb_id = {b}.tmdb_id \
         ELSE {a}.title_norm <> '' AND {a}.title_norm = {b}.title_norm \
           AND ({a}.year IS NULL OR {b}.year IS NULL OR {a}.year = {b}.year) END)"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use TitleKind::*;

    fn id(kind: TitleKind, tmdb: Option<i64>, title: &str, year: Option<i64>) -> TitleId {
        TitleId::new(kind, tmdb, title, year)
    }

    fn cases() -> Vec<(TitleId, TitleId, bool)> {
        vec![
            // same TMDB id, different provider spelling
            (
                id(Movie, Some(603), "The Matrix", Some(1999)),
                id(Movie, Some(603), "Matrix, The", None),
                true,
            ),
            // different TMDB ids never match by title
            (
                id(Movie, Some(438631), "Dune", Some(2021)),
                id(Movie, Some(841), "Dune", Some(2021)),
                false,
            ),
            // one side without TMDB: folded title + year
            (
                id(Movie, Some(603), "The Matrix", Some(1999)),
                id(Movie, None, "the matrix", Some(1999)),
                true,
            ),
            (
                id(Movie, None, "Amélie", None),
                id(Movie, None, "Amelie", Some(2001)),
                true,
            ),
            // remake: same title, other year
            (
                id(Movie, None, "Dune", Some(1984)),
                id(Movie, None, "Dune", Some(2021)),
                false,
            ),
            // kinds never mix
            (
                id(Movie, Some(1399), "X", None),
                id(Series, Some(1399), "X", None),
                false,
            ),
            // nothing to match on
            (
                id(Series, None, "", None),
                id(Series, None, "", None),
                false,
            ),
            // zero TMDB id counts as unknown
            (
                id(Series, Some(0), "Dark", Some(2017)),
                id(Series, None, "Dark", Some(2017)),
                true,
            ),
        ]
    }

    #[test]
    fn matches_follows_the_rule() {
        for (a, b, want) in cases() {
            assert_eq!(a.matches(&b), want, "{a:?} vs {b:?}");
            assert_eq!(b.matches(&a), want, "symmetric: {b:?} vs {a:?}");
        }
    }

    #[tokio::test]
    async fn sql_agrees_with_rust() {
        let db = crate::db::connect_url("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TEMP TABLE t (tmdb_id INTEGER, title_norm TEXT, year INTEGER)")
            .execute(&db)
            .await
            .unwrap();
        for (a, b, want) in cases() {
            if a.kind != b.kind {
                continue;
            }
            let got: bool = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "SELECT COALESCE((SELECT {} FROM (SELECT ?1 AS tmdb_id, ?2 AS title_norm, ?3 AS year) a, \
                 (SELECT ?4 AS tmdb_id, ?5 AS title_norm, ?6 AS year) b), 0)",
                match_sql("a", "b")
            )))
            .bind(a.tmdb_id)
            .bind(&a.title_norm)
            .bind(a.year)
            .bind(b.tmdb_id)
            .bind(&b.title_norm)
            .bind(b.year)
            .fetch_one(&db)
            .await
            .unwrap();
            assert_eq!(got, want, "{a:?} vs {b:?}");
        }
    }
}
