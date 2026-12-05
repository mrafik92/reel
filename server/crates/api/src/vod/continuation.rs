//! Continue watching and recent history from the imported VOD catalog.

use axum::{
    Json,
    extract::{Query, State},
};
use serde::{Deserialize, Serialize};
use sqlx::{Row, sqlite::SqliteRow};
use utoipa::{IntoParams, ToSchema};

use super::{LANE_ITEMS, VodCard, card_from_row, parse_kind};
use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiResult, ErrorBody},
};

#[derive(Debug, Serialize, ToSchema)]
pub struct VodContinueEntry {
    pub card: VodCard,
    /// Movie or episode to open in the player.
    pub play_id: i64,
    pub season_no: Option<i64>,
    pub episode_no: Option<i64>,
    /// Absolute position in seconds (zero for a completed item or a new episode).
    pub position_s: f64,
}

/// History whose title no enabled source has now (provider replaced or title removed, #140).
/// It re-attaches by itself when a source lists the title again.
#[derive(Debug, Serialize, ToSchema)]
pub struct VodUnavailableEntry {
    /// `movie` | `series`
    pub kind: String,
    pub title: String,
    pub year: Option<i64>,
    /// The episode last watched (series).
    pub season_no: Option<i64>,
    pub episode_no: Option<i64>,
    pub played: bool,
    pub last_played_at: Option<i64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct VodContinuation {
    pub continue_watching: Vec<VodContinueEntry>,
    pub recently_watched: Vec<VodContinueEntry>,
    /// Newest first, one per title.
    pub unavailable: Vec<VodUnavailableEntry>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct ContinuationQuery {
    /// Omit for both movies and series.
    #[serde(rename = "type")]
    pub kind: Option<String>,
}

/// Resume points, next episodes and completed items from the imported IPTV catalog.
#[utoipa::path(get, path = "/vod/continue-watching", params(ContinuationQuery),
    responses((status = 200, body = VodContinuation), (status = 400, body = ErrorBody)))]
pub async fn vod_continuation(
    State(st): State<AppState>,
    u: AuthUser,
    Query(q): Query<ContinuationQuery>,
) -> ApiResult<Json<VodContinuation>> {
    let kind = q.kind.as_deref().map(|s| parse_kind(Some(s))).transpose()?;
    let rows = continuation_rows(&st, u.id(), kind).await?;
    let sg = st.signer(&u);
    let mut result = VodContinuation {
        continue_watching: Vec::new(),
        recently_watched: Vec::new(),
        unavailable: unavailable(&st, u.id(), kind).await?,
    };
    for row in rows {
        let (entry, recent) = entry_from_row(&row, &sg);
        if recent {
            result.recently_watched.push(entry);
        } else {
            result.continue_watching.push(entry);
        }
    }
    Ok(Json(result))
}

/// One row of [`continuation_rows`] as an entry, and whether it is finished (Recently watched).
pub(crate) fn entry_from_row(
    row: &SqliteRow,
    sg: &reel_auth::UrlSigner,
) -> (VodContinueEntry, bool) {
    let kind: String = row.get("kind");
    let entry = VodContinueEntry {
        card: card_from_row(&kind, row, sg),
        play_id: row.get("play_id"),
        season_no: row.get("season_no"),
        episode_no: row.get("episode_no"),
        position_s: row.get::<Option<f64>, _>("pos").unwrap_or(0.0),
    };
    (entry, row.get::<i64, _>("recent") != 0)
}

/// Continue watching then Recently watched (up to 20 each, newest first), one row per title,
/// with `last_played_at`. `kind`: `movie`, `series` or both.
pub(crate) async fn continuation_rows(
    st: &AppState,
    uid: i64,
    kind: Option<&str>,
) -> ApiResult<Vec<SqliteRow>> {
    rows_for(st, uid, kind, None).await
}

/// The episode a series' Play picks (#460): the same one Continue watching resumes, or `None`
/// before the first episode is played and after the last is watched.
pub(crate) async fn series_up_next(st: &AppState, uid: i64, series: i64) -> ApiResult<Option<i64>> {
    Ok(rows_for(st, uid, Some("series"), Some(series))
        .await?
        .first()
        .filter(|r| r.get::<i64, _>("recent") == 0)
        .map(|r| r.get("play_id")))
}

async fn rows_for(
    st: &AppState,
    uid: i64,
    kind: Option<&str>,
    series: Option<i64>,
) -> ApiResult<Vec<SqliteRow>> {
    // Use imported episodes only. This never fetches details from the provider.
    Ok(sqlx::query(
        "WITH activity AS (
            SELECT 'movie' AS kind, m.id, m.id AS play_id, NULL AS season_no, NULL AS episode_no,
                w.played, w.last_played_at
            FROM vod_watch w JOIN vod_movies m ON m.id = w.item_id
            JOIN iptv_sources src ON src.id = m.source_id
            WHERE w.user_id = ?1 AND w.kind = 'movie' AND (?2 IS NULL OR ?2 = 'movie') AND ?4 IS NULL
                AND (w.position_s > 0 OR w.played = 1)
                AND src.enabled = 1 AND m.missing = 0 AND m.duplicate = 0
            UNION ALL
            SELECT 'series', s.id, e.id, e.season_no, e.episode_no, w.played, w.last_played_at
            FROM vod_watch w JOIN vod_episodes e ON e.id = w.item_id
            JOIN vod_series s ON s.id = e.series_pk JOIN iptv_sources src ON src.id = s.source_id
            WHERE w.user_id = ?1 AND w.kind = 'episode' AND (?2 IS NULL OR ?2 = 'series')
                AND (?4 IS NULL OR s.id = ?4)
                AND (w.position_s > 0 OR w.played = 1)
                AND src.enabled = 1 AND s.missing = 0 AND s.duplicate = 0
        ), ranked AS (
            SELECT *, ROW_NUMBER() OVER (PARTITION BY kind, id
                ORDER BY last_played_at DESC, season_no DESC, episode_no DESC, play_id DESC) AS rn
            FROM activity
        ), nexts AS (
            SELECT a.kind, a.id, a.last_played_at, a.play_id AS last_id,
                CASE WHEN a.played = 0 THEN a.play_id WHEN a.kind = 'series' THEN (
                    SELECT e.id FROM vod_episodes e LEFT JOIN vod_watch w
                        ON w.user_id = ?1 AND w.kind = 'episode' AND w.item_id = e.id
                    WHERE e.series_pk = a.id AND (e.season_no, e.episode_no) > (a.season_no, a.episode_no)
                        AND COALESCE(w.played, 0) = 0
                    ORDER BY e.season_no, e.episode_no, e.id LIMIT 1
                ) END AS next_id
            FROM ranked a WHERE a.rn = 1
        ), targets AS (
            -- One entry per title: resumable or with a next episode goes to Continue watching,
            -- finished (a film, or a series with nothing left) to Recently watched.
            SELECT kind, id, last_played_at, next_id IS NULL AS recent,
                COALESCE(next_id, last_id) AS play_id
            FROM nexts
        ), limited AS (
            SELECT *, ROW_NUMBER() OVER (PARTITION BY recent
                ORDER BY last_played_at DESC, kind, play_id DESC) AS rn
            FROM targets WHERE play_id IS NOT NULL
        )
        SELECT t.kind, t.id, t.play_id, t.recent, e.season_no, e.episode_no,
            COALESCE(m.title, s.title) AS title, COALESCE(m.year, s.year) AS year,
            COALESCE(m.poster, s.poster) AS poster, COALESCE(m.rating, s.rating) AS rating,
            COALESCE(m.genres, s.genres) AS genres, COALESCE(m.tmdb_id, s.tmdb_id) AS tmdb_id,
            COALESCE(m.category_id, s.category_id) AS category_id,
            CASE WHEN t.recent = 0 THEN w.position_s END AS pos,
            CAST(COALESCE(w.duration_s, m.runtime_s, e.runtime_s) AS REAL) AS dur,
            t.recent AS played, t.last_played_at
        FROM limited t
        LEFT JOIN vod_movies m ON t.kind = 'movie' AND m.id = t.id
        LEFT JOIN vod_series s ON t.kind = 'series' AND s.id = t.id
        LEFT JOIN vod_episodes e ON t.kind = 'series' AND e.id = t.play_id
        LEFT JOIN vod_watch w ON w.user_id = ?1 AND w.item_id = t.play_id
            AND w.kind = CASE WHEN t.kind = 'movie' THEN 'movie' ELSE 'episode' END
        WHERE t.rn <= ?3 ORDER BY t.recent, t.rn",
    )
    .bind(uid)
    .bind(kind)
    .bind(LANE_ITEMS as i64)
    .bind(series)
    .fetch_all(&st.db)
    .await?)
}

/// Detached history (no enabled, present row for it), one entry per title.
async fn unavailable(
    st: &AppState,
    uid: i64,
    kind: Option<&str>,
) -> ApiResult<Vec<VodUnavailableEntry>> {
    let rows = sqlx::query(
        "SELECT w.kind, w.title, w.title_norm, w.year, w.season_no, w.episode_no, w.played, \
           w.last_played_at FROM vod_watch w \
         WHERE w.user_id = ?1 AND w.title IS NOT NULL \
           AND (?2 IS NULL OR w.kind = CASE ?2 WHEN 'movie' THEN 'movie' ELSE 'episode' END) \
           AND NOT CASE w.kind \
             WHEN 'movie' THEN EXISTS (SELECT 1 FROM vod_movies m \
               JOIN iptv_sources src ON src.id = m.source_id \
               WHERE m.id = w.item_id AND m.missing = 0 AND src.enabled = 1) \
             ELSE EXISTS (SELECT 1 FROM vod_episodes e JOIN vod_series s ON s.id = e.series_pk \
               JOIN iptv_sources src ON src.id = s.source_id \
               WHERE e.id = w.item_id AND s.missing = 0 AND src.enabled = 1) END \
         ORDER BY COALESCE(w.last_played_at, 0) DESC, w.season_no DESC, w.episode_no DESC \
         LIMIT 500",
    )
    .bind(uid)
    .bind(kind)
    .fetch_all(&st.db)
    .await?;
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for r in rows {
        let kind: String = r.get("kind");
        let year: Option<i64> = r.get("year");
        if !seen.insert((kind.clone(), r.get::<Option<String>, _>("title_norm"), year)) {
            continue;
        }
        let series = kind == "episode";
        out.push(VodUnavailableEntry {
            kind: if series { "series" } else { "movie" }.into(),
            title: r.get("title"),
            year,
            season_no: r.get("season_no"),
            episode_no: r.get("episode_no"),
            played: r.get::<i64, _>("played") != 0,
            last_played_at: r.get("last_played_at"),
        });
        if out.len() >= LANE_ITEMS {
            break;
        }
    }
    Ok(out)
}
