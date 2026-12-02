//! TMDB episode details for IPTV series (#444): name, description, length and still per
//! episode, from TMDB's season endpoint (`/tv/{id}/season/{n}`).
//!
//! Kept per TMDB show and season (`tmdb_seasons`, `tmdb_episodes`), not on the provider's rows:
//! every listing of a series that shares a TMDB id (Shōgun has four) and every login share one
//! fetch, and the provider's series-info refresh, which rewrites `vod_episodes`, never touches
//! them. The API chooses per episode between TMDB's value and the provider's.
//!
//! Nothing walks the catalog: a series page asks [`refresh`] for the seasons it shows. A season
//! is asked again after a day while it is running and after 60 days once it has ended
//! ([`due`]); a failed request waits 15 minutes. The page waits for the answer at most the time
//! it is given; a fetch that takes longer finishes in the background for the next visit.

use std::{
    collections::{HashMap, HashSet},
    sync::{LazyLock, Mutex},
    time::Duration,
};

use sqlx::SqlitePool;

use crate::{Error, Result, TmdbClient, artwork::is_tmdb_path, tmdb::SeasonDetails};

/// A running season is asked again after this long (new episodes, new stills).
pub const RUNNING_REFRESH_SECS: i64 = 86_400;
/// An ended season is asked again after this long (late stills and names).
pub const ENDED_REFRESH_SECS: i64 = 60 * 86_400;
/// After a failed request (TMDB down, rate-limited past its retries), wait this long.
pub const RETRY_SECS: i64 = 15 * 60;
/// A season whose last episode aired within this many days still counts as running.
pub const RUNNING_WINDOW_DAYS: i64 = 30;
/// Seasons fetched at once by one [`refresh`] (the client's own gate allows 8 for all of Reel).
const PARALLEL: usize = 3;

/// TMDB's details of one episode. Empty strings are stored as `None`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TmdbEpisode {
    pub name: Option<String>,
    pub overview: Option<String>,
    pub still_path: Option<String>,
    pub runtime_s: Option<i64>,
}

/// Whether a season should be asked again: never answered, or answered longer ago than its
/// refresh age, and the last attempt isn't a failure younger than [`RETRY_SECS`].
pub fn due(fetched_at: Option<i64>, running: bool, tried_at: i64, now: i64) -> bool {
    let failed_last = fetched_at.is_none_or(|f| tried_at > f);
    if failed_last && now - tried_at < RETRY_SECS {
        return false;
    }
    match fetched_at {
        None => true,
        Some(f) => {
            let age = if running {
                RUNNING_REFRESH_SECS
            } else {
                ENDED_REFRESH_SECS
            };
            now - f >= age
        }
    }
}

/// `YYYY-MM-DD` of a Unix time (UTC).
pub fn date_of(unix: i64) -> String {
    // Howard Hinnant's civil_from_days
    let z = unix.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// A season may still get episodes: TMDB lists none, or one has no air date, or the latest
/// aired on or after `cutoff` (`YYYY-MM-DD`, [`RUNNING_WINDOW_DAYS`] ago).
pub fn is_running(s: &SeasonDetails, cutoff: &str) -> bool {
    s.episodes.is_empty()
        || s.episodes.iter().any(|e| {
            e.air_date
                .as_deref()
                .map(str::trim)
                .is_none_or(|d| d.is_empty() || d >= cutoff)
        })
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn nonempty(s: &Option<String>) -> Option<String> {
    s.as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Record TMDB's answer for one season: `None` when TMDB has no such season. Values a later
/// answer lacks never clear stored ones.
pub async fn store(
    pool: &SqlitePool,
    tmdb_id: i64,
    season_no: i64,
    season: Option<&SeasonDetails>,
    at: i64,
) -> Result<()> {
    let running = season.is_none_or(|s| is_running(s, &date_of(at - RUNNING_WINDOW_DAYS * 86_400)));
    let mut tx = pool.begin().await?;
    sqlx::query(
        "INSERT INTO tmdb_seasons (tmdb_id, season_no, fetched_at, running, tried_at)
         VALUES (?1, ?2, ?3, ?4, ?3)
         ON CONFLICT (tmdb_id, season_no) DO UPDATE SET
           fetched_at = excluded.fetched_at, running = excluded.running, tried_at = excluded.tried_at",
    )
    .bind(tmdb_id)
    .bind(season_no)
    .bind(at)
    .bind(running)
    .execute(&mut *tx)
    .await?;
    for e in season.map(|s| s.episodes.as_slice()).unwrap_or_default() {
        if e.episode_number <= 0 {
            continue;
        }
        sqlx::query(
            "INSERT INTO tmdb_episodes (tmdb_id, season_no, episode_no, name, overview, still_path, runtime_s)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (tmdb_id, season_no, episode_no) DO UPDATE SET
               name = COALESCE(excluded.name, name),
               overview = COALESCE(excluded.overview, overview),
               still_path = COALESCE(excluded.still_path, still_path),
               runtime_s = COALESCE(excluded.runtime_s, runtime_s)",
        )
        .bind(tmdb_id)
        .bind(season_no)
        .bind(e.episode_number)
        .bind(nonempty(&e.name))
        .bind(nonempty(&e.overview))
        .bind(e.still_path.as_deref().filter(|p| is_tmdb_path(p)))
        .bind(e.runtime.filter(|m| *m > 0).map(|m| m * 60))
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Remember a failed attempt, so the next one waits [`RETRY_SECS`].
async fn record_failure(pool: &SqlitePool, tmdb_id: i64, season_no: i64, at: i64) -> Result<()> {
    sqlx::query(
        "INSERT INTO tmdb_seasons (tmdb_id, season_no, tried_at) VALUES (?, ?, ?)
         ON CONFLICT (tmdb_id, season_no) DO UPDATE SET tried_at = excluded.tried_at",
    )
    .bind(tmdb_id)
    .bind(season_no)
    .bind(at)
    .execute(pool)
    .await?;
    Ok(())
}

/// Ask TMDB for one season and store the answer (or the failure).
pub async fn fetch_season(
    pool: &SqlitePool,
    tmdb: &TmdbClient,
    tmdb_id: i64,
    season_no: i64,
) -> Result<()> {
    match tmdb.season(tmdb_id, season_no).await {
        Ok(s) => store(pool, tmdb_id, season_no, Some(&s), now()).await,
        // TMDB has no such season (or show): a valid answer, asked again like a running season
        Err(Error::Status(404)) => store(pool, tmdb_id, season_no, None, now()).await,
        Err(e) => {
            record_failure(pool, tmdb_id, season_no, now()).await?;
            Err(e)
        }
    }
}

/// Of these seasons, the ones [`due`] for a request.
pub async fn due_seasons(pool: &SqlitePool, tmdb_id: i64, seasons: &[i64]) -> Result<Vec<i64>> {
    let known: Vec<(i64, Option<i64>, bool, i64)> = sqlx::query_as(
        "SELECT season_no, fetched_at, running, tried_at FROM tmdb_seasons WHERE tmdb_id = ?",
    )
    .bind(tmdb_id)
    .fetch_all(pool)
    .await?;
    let now = now();
    let mut out: Vec<i64> = seasons
        .iter()
        .copied()
        .filter(|s| *s >= 0)
        .filter(|s| match known.iter().find(|k| k.0 == *s) {
            Some(&(_, fetched, running, tried)) => due(fetched, running, tried, now),
            None => true,
        })
        .collect();
    out.sort_unstable();
    out.dedup();
    Ok(out)
}

/// Seasons some request is fetching right now, so two opens of one page don't ask twice.
static IN_FLIGHT: LazyLock<Mutex<HashSet<(i64, i64)>>> = LazyLock::new(Mutex::default);

struct Claim(Vec<(i64, i64)>);

impl Claim {
    fn take(tmdb_id: i64, seasons: Vec<i64>) -> Self {
        let mut set = IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
        Self(
            seasons
                .into_iter()
                .map(|s| (tmdb_id, s))
                .filter(|k| set.insert(*k))
                .collect(),
        )
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        let mut set = IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
        for k in &self.0 {
            set.remove(k);
        }
    }
}

/// Bring these seasons of a TMDB show up to date, waiting at most `wait`. The requests run in a
/// task of their own: one that takes longer is stored when it finishes, for the next visit.
/// Without a TMDB client this does nothing; failures are logged, never returned.
pub async fn refresh(
    pool: &SqlitePool,
    tmdb: Option<&TmdbClient>,
    tmdb_id: i64,
    seasons: &[i64],
    wait: Duration,
) -> Result<()> {
    let Some(tmdb) = tmdb.cloned() else {
        return Ok(());
    };
    if tmdb_id <= 0 {
        return Ok(());
    }
    let due = due_seasons(pool, tmdb_id, seasons).await?;
    let claim = Claim::take(tmdb_id, due);
    if claim.0.is_empty() {
        return Ok(());
    }
    let pool = pool.clone();
    let task = tokio::spawn(async move {
        let claim = claim;
        let gate = std::sync::Arc::new(tokio::sync::Semaphore::new(PARALLEL));
        let mut set = tokio::task::JoinSet::new();
        for &(id, season) in &claim.0 {
            let (pool, tmdb, gate) = (pool.clone(), tmdb.clone(), gate.clone());
            set.spawn(async move {
                let _permit = gate.acquire().await.expect("semaphore open");
                if let Err(e) = fetch_season(&pool, &tmdb, id, season).await {
                    tracing::debug!(error = %e, tmdb_id = id, season, "TMDB season lookup failed");
                }
            });
        }
        while set.join_next().await.is_some() {}
        drop(claim);
    });
    let _ = tokio::time::timeout(wait, task).await;
    Ok(())
}

/// season, episode, name, overview, still path, runtime
type EpisodeRow = (
    i64,
    i64,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<i64>,
);

/// Everything stored for a TMDB show, by (season, episode).
pub async fn load(pool: &SqlitePool, tmdb_id: i64) -> Result<HashMap<(i64, i64), TmdbEpisode>> {
    let rows: Vec<EpisodeRow> = sqlx::query_as(
        "SELECT season_no, episode_no, name, overview, still_path, runtime_s
             FROM tmdb_episodes WHERE tmdb_id = ?",
    )
    .bind(tmdb_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(s, e, name, overview, still_path, runtime_s)| {
            (
                (s, e),
                TmdbEpisode {
                    name,
                    overview,
                    still_path,
                    runtime_s,
                },
            )
        })
        .collect())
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
        reel_core::db::connect_url("sqlite::memory:").await.unwrap()
    }

    #[test]
    fn dates() {
        assert_eq!(date_of(0), "1970-01-01");
        assert_eq!(date_of(1_709_000_000), "2024-02-27");
        assert_eq!(date_of(951_782_400), "2000-02-29");
    }

    #[test]
    fn refresh_ages() {
        let now = 10_000_000;
        // never asked
        assert!(due(None, true, 0, now));
        // answered: a day for a running season, 60 days for an ended one
        assert!(!due(Some(now - 3600), true, now - 3600, now));
        assert!(due(Some(now - 86_400), true, now - 86_400, now));
        assert!(!due(Some(now - 86_400), false, now - 86_400, now));
        assert!(due(Some(now - 61 * 86_400), false, now - 61 * 86_400, now));
        // failed a minute ago: wait; failed 20 minutes ago: try again
        assert!(!due(None, true, now - 60, now));
        assert!(due(None, true, now - 1200, now));
        assert!(!due(Some(now - 90 * 86_400), false, now - 60, now));
    }

    fn season(eps: serde_json::Value) -> SeasonDetails {
        serde_json::from_value(json!({"season_number": 1, "episodes": eps})).unwrap()
    }

    #[test]
    fn running_seasons() {
        let cutoff = "2026-11-03";
        assert!(is_running(&season(json!([])), cutoff));
        assert!(!is_running(
            &season(json!([{"episode_number": 1, "air_date": "2024-02-27"}])),
            cutoff
        ));
        assert!(is_running(
            &season(json!([
                {"episode_number": 1, "air_date": "2026-10-01"},
                {"episode_number": 2, "air_date": "2026-11-20"}
            ])),
            cutoff
        ));
        assert!(is_running(
            &season(
                json!([{"episode_number": 1, "air_date": "2026-10-01"}, {"episode_number": 2}])
            ),
            cutoff
        ));
    }

    #[tokio::test]
    async fn stores_once_and_keeps_values_a_later_answer_lacks() {
        let db = db().await;
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/tv/126308/season/1"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "season_number": 1,
                "episodes": [
                    {"episode_number": 1, "name": "Anjin", "overview": "A ship.", "air_date": "2024-02-27",
                     "still_path": "/anjin.jpg", "runtime": 70},
                    {"episode_number": 2, "name": " ", "still_path": "../bad.jpg", "air_date": "2024-02-27"}
                ]
            })))
            .expect(1)
            .mount(&s)
            .await;
        Mock::given(method("GET"))
            .and(path("/tv/126308/season/9"))
            .respond_with(ResponseTemplate::new(404))
            .expect(1)
            .mount(&s)
            .await;
        let tmdb = TmdbClient::with_base_url("k", s.uri());

        refresh(&db, Some(&tmdb), 126308, &[1, 9, 1], Duration::from_secs(5))
            .await
            .unwrap();
        // answered: nothing is due, so no second request
        assert!(due_seasons(&db, 126308, &[1, 9]).await.unwrap().is_empty());
        refresh(&db, Some(&tmdb), 126308, &[1, 9], Duration::from_secs(5))
            .await
            .unwrap();

        let eps = load(&db, 126308).await.unwrap();
        assert_eq!(
            eps.get(&(1, 1)),
            Some(&TmdbEpisode {
                name: Some("Anjin".into()),
                overview: Some("A ship.".into()),
                still_path: Some("/anjin.jpg".into()),
                runtime_s: Some(4200),
            })
        );
        assert_eq!(eps.get(&(1, 2)), Some(&TmdbEpisode::default()));
        assert_eq!(eps.len(), 2);

        // a later answer without the still keeps it
        let later = season(json!([{"episode_number": 1, "name": "Anjin"}]));
        store(&db, 126308, 1, Some(&later), now()).await.unwrap();
        assert_eq!(
            load(&db, 126308).await.unwrap()[&(1, 1)]
                .still_path
                .as_deref(),
            Some("/anjin.jpg")
        );
    }

    #[tokio::test]
    async fn tmdb_down_waits_before_asking_again() {
        let db = db().await;
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/tv/5/season/1"))
            .respond_with(ResponseTemplate::new(500))
            .expect(1)
            .mount(&s)
            .await;
        let tmdb = TmdbClient::with_base_url("k", s.uri());
        refresh(&db, Some(&tmdb), 5, &[1], Duration::from_secs(5))
            .await
            .unwrap();
        assert!(load(&db, 5).await.unwrap().is_empty());
        // the failure is remembered: the next open doesn't ask
        assert!(due_seasons(&db, 5, &[1]).await.unwrap().is_empty());
        refresh(&db, Some(&tmdb), 5, &[1], Duration::from_secs(5))
            .await
            .unwrap();
        // no key: nothing happens
        refresh(&db, None, 6, &[1], Duration::from_secs(5))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_slow_answer_is_kept_for_the_next_visit() {
        let db = db().await;
        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/tv/7/season/1"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_delay(Duration::from_millis(400))
                    .set_body_json(json!({"season_number": 1, "episodes": [
                        {"episode_number": 1, "name": "Late"}
                    ]})),
            )
            .expect(1)
            .mount(&s)
            .await;
        let tmdb = TmdbClient::with_base_url("k", s.uri());
        let started = std::time::Instant::now();
        refresh(&db, Some(&tmdb), 7, &[1], Duration::from_millis(50))
            .await
            .unwrap();
        assert!(started.elapsed() < Duration::from_millis(350));
        assert!(load(&db, 7).await.unwrap().is_empty());
        // a second open meanwhile doesn't ask again: the season is in flight
        refresh(&db, Some(&tmdb), 7, &[1], Duration::from_millis(1))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert_eq!(
            load(&db, 7).await.unwrap()[&(1, 1)].name.as_deref(),
            Some("Late")
        );
    }
}
