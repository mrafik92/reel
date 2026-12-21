//! Shows whose episodes missed their details (#548).
//!
//! A scan queues a show for enrichment once, when it creates new episodes. When that lookup is
//! lost (TMDB unreachable, a restart while the show is queued), nothing else asks again and the
//! episodes keep their "Episode 5" titles and no picture. Enrichment records its last complete
//! lookup in `media_items.details_checked_at`; [`due_shows`] compares it with the episodes.

use sqlx::SqlitePool;

use crate::Result;

/// Shows TMDB answered for, but without a picture for every episode, are asked again after this
/// many days: TMDB gets pictures late, and some files use season numbers it doesn't have.
pub const RECHECK_DAYS: i64 = 7;

/// Shows with a pictureless episode that was added after the last complete lookup, or whose last
/// lookup is older than [`RECHECK_DAYS`].
pub async fn due_shows(pool: &SqlitePool) -> Result<Vec<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT DISTINCT sh.id FROM media_items e
         JOIN media_items p ON p.id = e.parent_id
         JOIN media_items sh ON sh.id = CASE p.kind WHEN 'season' THEN p.parent_id ELSE p.id END
         WHERE e.kind = 'episode' AND e.poster IS NULL AND sh.kind = 'show'
           AND (sh.details_checked_at IS NULL OR sh.details_checked_at <= e.added_at
                OR sh.details_checked_at < unixepoch() - ? * 86400)
         ORDER BY sh.id",
    )
    .bind(RECHECK_DAYS)
    .fetch_all(pool)
    .await?)
}

/// Record a complete lookup that began at `started` (unix seconds). The start counts, so episodes
/// added while it ran are due again.
pub(crate) async fn record(pool: &SqlitePool, show_id: i64, started: i64) -> Result<()> {
    sqlx::query("UPDATE media_items SET details_checked_at = ? WHERE id = ?")
        .bind(started)
        .bind(show_id)
        .execute(pool)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Enricher, TmdbClient};
    use serde_json::json;
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{method, path},
    };

    async fn db() -> SqlitePool {
        let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
        for q in [
            "INSERT INTO libraries (id, name, kind) VALUES (1, 'L', 'shows')",
            "INSERT INTO media_items (id, library_id, kind, title, tmdb_id, added_at)
             VALUES (1, 1, 'show', 'Kingdom', 42, 1000)",
            "INSERT INTO media_items (id, library_id, kind, parent_id, title, season_no, added_at)
             VALUES (2, 1, 'season', 1, 'Season 2', 2, 1000)",
        ] {
            sqlx::query(q).execute(&db).await.unwrap();
        }
        db
    }

    async fn episode(db: &SqlitePool, id: i64, no: i64, poster: Option<&str>, age_s: i64) {
        sqlx::query(
            "INSERT INTO media_items (id, library_id, kind, parent_id, title, season_no, episode_no, poster, added_at)
             VALUES (?, 1, 'episode', 2, 'Episode', 2, ?, ?, unixepoch() - ?)",
        )
        .bind(id)
        .bind(no)
        .bind(poster)
        .bind(age_s)
        .execute(db)
        .await
        .unwrap();
    }

    async fn checked(db: &SqlitePool, age_s: i64) {
        sqlx::query("UPDATE media_items SET details_checked_at = unixepoch() - ? WHERE id = 1")
            .bind(age_s)
            .execute(db)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn due_after_a_missed_lookup_or_a_week() {
        let db = db().await;
        episode(&db, 3, 1, Some("/still.jpg"), 3600).await;
        assert!(due_shows(&db).await.unwrap().is_empty(), "has its picture");

        episode(&db, 4, 2, None, 3600).await;
        episode(&db, 5, 3, None, 3600).await;
        assert_eq!(due_shows(&db).await.unwrap(), [1], "never looked up");

        checked(&db, 7200).await;
        assert_eq!(due_shows(&db).await.unwrap(), [1], "added since the lookup");

        checked(&db, 60).await;
        assert!(due_shows(&db).await.unwrap().is_empty(), "TMDB has none");

        checked(&db, (RECHECK_DAYS + 1) * 86400).await;
        assert_eq!(due_shows(&db).await.unwrap(), [1], "a week later");
    }

    #[tokio::test]
    async fn failed_lookups_stay_due_and_a_complete_one_does_not() {
        let db = db().await;
        episode(&db, 3, 1, None, 60).await;
        episode(&db, 4, 40, None, 60).await; // TMDB doesn't know this one
        let s = MockServer::start().await;
        let e = Enricher::new(TmdbClient::with_base_url("k", s.uri()));
        // Lowest priority: whatever isn't mocked yet is a TMDB failure, not a 404.
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(400))
            .with_priority(250)
            .mount(&s)
            .await;

        assert!(e.enrich(&db, 1).await.is_err());
        assert_eq!(due_shows(&db).await.unwrap(), [1], "TMDB unreachable");

        Mock::given(method("GET"))
            .and(path("/tv/42"))
            .respond_with(ResponseTemplate::new(200).set_body_json(
                json!({"id": 42, "name": "Kingdom", "seasons": [{"season_number": 2}]}),
            ))
            .mount(&s)
            .await;
        e.enrich(&db, 1).await.unwrap();
        assert_eq!(due_shows(&db).await.unwrap(), [1], "the season failed");

        Mock::given(method("GET"))
            .and(path("/tv/42/season/2"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "season_number": 2, "name": "Season 2",
                "episodes": [{"episode_number": 1, "name": "New Era", "still_path": "/s.jpg"}]
            })))
            .mount(&s)
            .await;
        e.enrich(&db, 1).await.unwrap();
        assert!(due_shows(&db).await.unwrap().is_empty());
        let got: (String, Option<String>) =
            sqlx::query_as("SELECT title, poster FROM media_items WHERE id = 3")
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(got, ("New Era".into(), Some("/s.jpg".into())));
    }

    #[tokio::test]
    async fn a_show_gone_from_tmdb_waits_a_week() {
        let db = db().await;
        episode(&db, 3, 1, None, 60).await;
        let s = MockServer::start().await; // answers 404 to everything
        let e = Enricher::new(TmdbClient::with_base_url("k", s.uri()));
        assert!(e.enrich(&db, 1).await.is_err());
        assert!(due_shows(&db).await.unwrap().is_empty());
    }
}
