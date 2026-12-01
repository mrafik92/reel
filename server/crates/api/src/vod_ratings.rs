//! TMDB ratings for IPTV titles (#138).
//!
//! A background worker fills `vod_tmdb_ratings` a few titles at a time, with a pause between
//! TMDB calls. Rows are keyed by TMDB identity (kind + id), so a catalog refresh, a second login
//! or a duplicate entry never causes another fetch; a row is refreshed after [`REFRESH_SECS`].
//! Titles the provider sent without a TMDB id are matched with
//! [`reel_metadata::vod_match::match_title`] and the id is written back to the catalog row
//! (ingest keeps it with `COALESCE`). Browse reads only SQLite. A title page reads the cache and,
//! on a miss, waits at most [`DETAIL_WAIT`] for one lookup.
//!
//! IMDb, Rotten Tomatoes and Metacritic come from the existing `/reviews` endpoint (OMDb,
//! cached in `omdb_cache`), which the title page calls once per title viewed.

use std::time::Duration;

use reel_metadata::{
    Error, TmdbClient,
    tmdb::{CastMember, Credits},
    vod_match::match_title,
};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

/// Titles per worker pass, for each kind and each queue (known ids, title searches).
const BATCH_SIZE: i64 = 12;
/// Refresh a cached score, or retry an unmatched title, after this long.
pub const REFRESH_SECS: i64 = 30 * 86_400;
/// Pause between two TMDB calls of the worker.
const SPACING: Duration = Duration::from_secs(1);
/// How long a title page waits for a lookup it has no cached row for.
pub const DETAIL_WAIT: Duration = Duration::from_secs(3);
/// A TMDB score with fewer votes than this is noise (a single 10/10), so it isn't shown.
pub const MIN_VOTES: i64 = 10;

pub fn spawn(db: SqlitePool, tmdb: TmdbClient) {
    tokio::spawn(async move {
        loop {
            let delay = match backfill_batch(&db, &tmdb, SPACING).await {
                Ok(0) => 600,
                Ok(_) => 5,
                Err(e) => {
                    tracing::debug!(error = %e, "IPTV TMDB ratings backfill will retry");
                    60
                }
            };
            tokio::time::sleep(Duration::from_secs(delay)).await;
        }
    });
}

const TABLES: [(&str, &str); 2] = [("movie", "vod_movies"), ("series", "vod_series")];

/// One worker pass. Returns how many rows it handled (0 = nothing left to do).
pub(crate) async fn backfill_batch(
    db: &SqlitePool,
    tmdb: &TmdbClient,
    spacing: Duration,
) -> anyhow::Result<usize> {
    let mut worked = 0;
    let mut matched = false;
    for (kind, table) in TABLES {
        // Titles that have a TMDB id but no fresh cached score, one lookup per identity.
        let ids: Vec<i64> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT m.tmdb_id FROM {table} m
             LEFT JOIN vod_tmdb_ratings r ON r.kind = ? AND r.tmdb_id = m.tmdb_id
             WHERE m.missing = 0 AND m.duplicate = 0 AND m.tmdb_id IS NOT NULL
               AND (r.fetched_at IS NULL OR r.fetched_at < unixepoch() - ?)
             GROUP BY m.tmdb_id ORDER BY COALESCE(MAX(r.fetched_at), 0), MIN(m.id) LIMIT ?"
        )))
        .bind(kind)
        .bind(REFRESH_SECS)
        .bind(BATCH_SIZE)
        .fetch_all(db)
        .await?;
        for id in ids {
            cache_tmdb(db, tmdb, kind, id).await?;
            worked += 1;
            tokio::time::sleep(spacing).await;
        }

        // Titles without a TMDB id: search once per refresh period. The movie genre backfill
        // runs the same search for genre-less movies, so skip the ones it already tried.
        let genre_tried = if kind == "movie" {
            "AND NOT (COALESCE(genres, '') = '' AND genre_checked_at > unixepoch() - ?2)"
        } else {
            ""
        };
        let rows: Vec<(i64, String, Option<i32>)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT id, title, year FROM {table}
             WHERE missing = 0 AND duplicate = 0 AND tmdb_id IS NULL
               AND (ratings_match_checked_at IS NULL OR ratings_match_checked_at < unixepoch() - ?2)
               {genre_tried}
             ORDER BY COALESCE(ratings_match_checked_at, 0), id LIMIT ?1"
        )))
        .bind(BATCH_SIZE)
        .bind(REFRESH_SECS)
        .fetch_all(db)
        .await?;
        for (id, title, year) in rows {
            let found = match match_title(tmdb, kind == "series", &title, year).await {
                Ok(found) => found,
                // TMDB refuses this query (bad characters, too long): don't retry it every pass.
                Err(Error::Status(s)) if (400..500).contains(&s) && s != 429 => None,
                Err(e) => return Err(e.into()),
            };
            // A refresh may have renamed the row meanwhile; then it's picked again next pass.
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "UPDATE {table} SET tmdb_id = COALESCE(tmdb_id, ?), ratings_match_checked_at = unixepoch()
                 WHERE id = ? AND title = ? AND year IS ?"
            )))
            .bind(found)
            .bind(id)
            .bind(&title)
            .bind(year)
            .execute(db)
            .await?;
            matched |= found.is_some();
            worked += 1;
            tokio::time::sleep(spacing).await;
        }
    }
    if matched {
        // A new TMDB id can join this row to a title group (#137).
        reel_iptv::grouping::refresh(db).await?;
    }
    Ok(worked)
}

/// What a title page needs from TMDB, cached next to the score.
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct TmdbDetails {
    pub cast: Vec<CastMember>,
    pub overview: Option<String>,
    pub backdrop: Option<String>,
    pub runtime_s: Option<i64>,
}

impl TmdbDetails {
    fn new(
        credits: Option<Credits>,
        overview: Option<String>,
        backdrop: Option<String>,
        runtime_min: Option<i64>,
    ) -> Self {
        let mut cast = credits.map(|c| c.cast).unwrap_or_default();
        cast.sort_by_key(|member| member.order);
        cast.truncate(20);
        Self {
            cast,
            overview: overview.filter(|text| !text.trim().is_empty()),
            backdrop,
            runtime_s: runtime_min
                .filter(|minutes| *minutes > 0)
                .and_then(|minutes| minutes.checked_mul(60)),
        }
    }
}

/// The score worth showing: within 0–10 and backed by enough votes.
fn shown_score(score: Option<f64>, votes: Option<i64>) -> Option<f64> {
    score.filter(|s| *s > 0.0 && *s <= 10.0 && votes.unwrap_or(0) >= MIN_VOTES)
}

/// Fetch one title from TMDB and store its score, IMDb id and page details.
pub(crate) async fn cache_tmdb(
    db: &SqlitePool,
    tmdb: &TmdbClient,
    kind: &str,
    id: i64,
) -> anyhow::Result<()> {
    let response = if kind == "series" {
        tmdb.tv_cached(id).await.map(|tv| {
            (
                tv.vote_average,
                tv.vote_count,
                tv.external_ids.and_then(|ids| ids.imdb_id),
                TmdbDetails::new(tv.credits, tv.overview, tv.backdrop_path, None),
            )
        })
    } else {
        tmdb.movie_cached(id).await.map(|movie| {
            (
                movie.vote_average,
                movie.vote_count,
                movie.imdb_id,
                TmdbDetails::new(
                    movie.credits,
                    movie.overview,
                    movie.backdrop_path,
                    movie.runtime,
                ),
            )
        })
    };
    let (score, votes, imdb_id, details) = match response {
        Ok((score, votes, imdb_id, details)) => (
            shown_score(score, votes),
            votes,
            imdb_id,
            Some(serde_json::to_string(&details)?),
        ),
        // The provider's id points nowhere: remember that until the next refresh.
        Err(Error::Status(404)) => (None, None, None, None),
        Err(error) => return Err(error.into()),
    };
    let imdb_id = imdb_id.filter(|id| {
        id.strip_prefix("tt")
            .is_some_and(|s| !s.is_empty() && s.bytes().all(|d| d.is_ascii_digit()))
    });
    sqlx::query(
        "INSERT INTO vod_tmdb_ratings (kind, tmdb_id, score, vote_count, imdb_id, details_json, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, unixepoch())
         ON CONFLICT (kind, tmdb_id) DO UPDATE SET
           score = excluded.score, vote_count = excluded.vote_count, imdb_id = excluded.imdb_id,
           details_json = excluded.details_json, fetched_at = excluded.fetched_at",
    )
    .bind(kind)
    .bind(id)
    .bind(score)
    .bind(votes)
    .bind(imdb_id)
    .bind(details)
    .execute(db)
    .await?;
    Ok(())
}

/// The cached score and page details of one title; `None` when it was never looked up.
pub(crate) async fn cached(
    db: &SqlitePool,
    kind: &str,
    tmdb_id: i64,
) -> sqlx::Result<Option<(Option<f64>, Option<TmdbDetails>)>> {
    let row: Option<(Option<f64>, Option<String>)> = sqlx::query_as(
        "SELECT score, details_json FROM vod_tmdb_ratings WHERE kind = ? AND tmdb_id = ?",
    )
    .bind(kind)
    .bind(tmdb_id)
    .fetch_optional(db)
    .await?;
    Ok(row.map(|(score, details)| {
        (
            score,
            details.and_then(|json| serde_json::from_str(&json).ok()),
        )
    }))
}

/// For a title page: the cached row, or one lookup that may take up to [`DETAIL_WAIT`]. A
/// lookup that runs longer finishes in the background and is used on the next visit.
pub(crate) async fn for_detail(
    db: &SqlitePool,
    tmdb: Option<&TmdbClient>,
    kind: &'static str,
    tmdb_id: i64,
) -> sqlx::Result<Option<(Option<f64>, Option<TmdbDetails>)>> {
    if let Some(hit) = cached(db, kind, tmdb_id).await? {
        return Ok(Some(hit));
    }
    let Some(tmdb) = tmdb.cloned() else {
        return Ok(None);
    };
    let pool = db.clone();
    let lookup = tokio::spawn(async move {
        if let Err(e) = cache_tmdb(&pool, &tmdb, kind, tmdb_id).await {
            tracing::debug!(error = %e, tmdb_id, "IPTV TMDB lookup failed");
        }
    });
    if tokio::time::timeout(DETAIL_WAIT, lookup).await.is_err() {
        return Ok(None);
    }
    cached(db, kind, tmdb_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{method, path},
    };

    async fn db() -> SqlitePool {
        let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
        sqlx::query("INSERT INTO iptv_sources (id, name, kind, url) VALUES (1, 'Panel', 'xtream', 'http://example.test')")
            .execute(&db).await.unwrap();
        db
    }

    async fn movie(
        db: &SqlitePool,
        stream: i64,
        title: &str,
        year: Option<i32>,
        tmdb: Option<i64>,
    ) {
        sqlx::query(
            "INSERT INTO vod_movies (source_id, stream_id, title, title_norm, year, tmdb_id, genres)
             VALUES (1, ?, ?, ?, ?, ?, 'Drama')",
        )
        .bind(stream)
        .bind(title)
        .bind(reel_core::text::fold(title))
        .bind(year)
        .bind(tmdb)
        .execute(db)
        .await
        .unwrap();
    }

    #[test]
    fn hides_scores_without_enough_votes() {
        assert_eq!(shown_score(Some(7.8), Some(1200)), Some(7.8));
        assert_eq!(shown_score(Some(10.0), Some(2)), None);
        assert_eq!(shown_score(Some(0.0), Some(500)), None);
        assert_eq!(shown_score(Some(7.0), None), None);
    }

    #[tokio::test]
    async fn caches_each_identity_once_and_matches_titles_without_an_id() {
        let db = db().await;
        // Two catalog rows (e.g. two qualities) share one TMDB id: one lookup.
        movie(&db, 1, "Dune Part Two 4K", Some(2024), Some(693134)).await;
        movie(&db, 2, "Dune: Part Two", Some(2024), Some(693134)).await;
        // No provider id: matched by title + year, then rated.
        movie(&db, 3, "The Thing", Some(1982), None).await;
        // No unambiguous match: checked once, left without an id.
        movie(&db, 4, "Nowhere Film", None, None).await;

        let server = MockServer::start().await;
        Mock::given(method("GET")).and(path("/movie/693134"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "id": 693134, "title": "Dune: Part Two", "vote_average": 8.2, "vote_count": 6000,
                "imdb_id": "tt15239678", "overview": "Paul joins the Fremen.", "runtime": 167,
                "credits": {"cast": [{"id": 1, "name": "Timothée Chalamet", "character": "Paul", "order": 0}]}
            }))).expect(1).mount(&server).await;
        Mock::given(method("GET")).and(path("/search/movie"))
            .and(wiremock::matchers::query_param("query", "The Thing"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "total_pages": 1, "results": [{"id": 1091, "title": "The Thing", "release_date": "1982-06-25"}]
            }))).expect(1).mount(&server).await;
        Mock::given(method("GET"))
            .and(path("/search/movie"))
            .and(wiremock::matchers::query_param("query", "Nowhere Film"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"total_pages": 0, "results": []})),
            )
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("GET")).and(path("/movie/1091"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "id": 1091, "title": "The Thing", "vote_average": 7.9, "vote_count": 3, "imdb_id": "tt0084787"
            }))).expect(1).mount(&server).await;
        let tmdb = TmdbClient::with_base_url("test", server.uri());

        // Pass 1: one Dune lookup, two searches. Pass 2: The Thing is rated. Pass 3: idle.
        assert_eq!(backfill_batch(&db, &tmdb, Duration::ZERO).await.unwrap(), 3);
        assert_eq!(backfill_batch(&db, &tmdb, Duration::ZERO).await.unwrap(), 1);
        assert_eq!(backfill_batch(&db, &tmdb, Duration::ZERO).await.unwrap(), 0);

        let (score, details) = cached(&db, "movie", 693134).await.unwrap().unwrap();
        assert_eq!(score, Some(8.2));
        let details = details.unwrap();
        assert_eq!(details.runtime_s, Some(167 * 60));
        assert_eq!(details.cast[0].name, "Timothée Chalamet");
        // Three votes is too few to show.
        assert_eq!(cached(&db, "movie", 1091).await.unwrap().unwrap().0, None);
        let ids: Vec<Option<i64>> =
            sqlx::query_scalar("SELECT tmdb_id FROM vod_movies ORDER BY stream_id")
                .fetch_all(&db)
                .await
                .unwrap();
        assert_eq!(ids, [Some(693134), Some(693134), Some(1091), None]);
    }

    #[tokio::test]
    async fn remembers_dead_ids_and_skips_titles_the_genre_backfill_tried() {
        let db = db().await;
        movie(&db, 1, "Gone", Some(2001), Some(5)).await;
        sqlx::query("INSERT INTO vod_movies (source_id, stream_id, title, title_norm, genre_checked_at) VALUES (1, 2, 'Tried', 'tried', unixepoch())")
            .execute(&db).await.unwrap();
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/movie/5"))
            .respond_with(ResponseTemplate::new(404))
            .expect(1)
            .mount(&server)
            .await;
        let tmdb = TmdbClient::with_base_url("test", server.uri());
        assert_eq!(backfill_batch(&db, &tmdb, Duration::ZERO).await.unwrap(), 1);
        assert_eq!(backfill_batch(&db, &tmdb, Duration::ZERO).await.unwrap(), 0);
        let (score, details) = cached(&db, "movie", 5).await.unwrap().unwrap();
        assert!(score.is_none() && details.is_none());
    }

    #[tokio::test]
    async fn detail_lookup_fills_the_cache_on_a_miss() {
        let db = db().await;
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/tv/1399"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "id": 1399, "name": "Game of Thrones", "vote_average": 8.5, "vote_count": 25000,
                "external_ids": {"imdb_id": "tt0944947"}
            })))
            .expect(1)
            .mount(&server)
            .await;
        let tmdb = TmdbClient::with_base_url("test", server.uri());
        assert!(
            for_detail(&db, None, "series", 1399)
                .await
                .unwrap()
                .is_none()
        );
        let (score, _) = for_detail(&db, Some(&tmdb), "series", 1399)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(score, Some(8.5));
        // Served from SQLite now (the mock expects exactly one call).
        assert!(
            for_detail(&db, Some(&tmdb), "series", 1399)
                .await
                .unwrap()
                .is_some()
        );
        let imdb: Option<String> = sqlx::query_scalar("SELECT imdb_id FROM vod_tmdb_ratings")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(imdb.as_deref(), Some("tt0944947"));
    }
}
