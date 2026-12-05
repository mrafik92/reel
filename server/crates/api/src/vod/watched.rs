//! Mark IPTV movies, series and episodes watched or unwatched (#460), like the library's
//! `/items/{id}/played`. The other versions of the same title (#137) follow, as progress does.

use axum::{
    extract::{Path, State},
    http::StatusCode,
};

use super::{now, one_card};
use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult, ErrorBody},
};

/// `vod_watch.kind` and the ids a mark touches: the item and its other versions.
async fn targets(
    st: &AppState,
    u: &AuthUser,
    kind: &str,
    id: i64,
) -> ApiResult<(&'static str, Vec<i64>)> {
    match kind {
        "movies" => {
            one_card(st, u, "movie", id).await?;
            let ids = sqlx::query_scalar(
                "SELECT ?1 UNION SELECT o.id FROM vod_movies m JOIN vod_movies o \
                   ON o.group_key = m.group_key AND o.missing = 0 AND o.duplicate = 0 \
                 WHERE m.id = ?1",
            )
            .bind(id)
            .fetch_all(&st.db)
            .await?;
            Ok(("movie", ids))
        }
        "episodes" => {
            let series: i64 = sqlx::query_scalar("SELECT series_pk FROM vod_episodes WHERE id = ?")
                .bind(id)
                .fetch_optional(&st.db)
                .await?
                .ok_or(ApiError::NotFound)?;
            one_card(st, u, "series", series).await?;
            let ids = sqlx::query_scalar(
                "SELECT ?1 UNION SELECT oe.id FROM vod_episodes e JOIN vod_series s ON s.id = e.series_pk \
                 JOIN vod_series os ON os.group_key = s.group_key AND os.id != s.id \
                   AND os.missing = 0 AND os.duplicate = 0 \
                 JOIN vod_episodes oe ON oe.series_pk = os.id AND oe.season_no = e.season_no \
                   AND oe.episode_no = e.episode_no \
                 WHERE e.id = ?1",
            )
            .bind(id)
            .fetch_all(&st.db)
            .await?;
            Ok(("episode", ids))
        }
        "series" => {
            one_card(st, u, "series", id).await?;
            // The episode list loads lazily; the whole series needs it.
            if let Err(e) = st.iptv.ingest.ensure_series_info(id).await {
                tracing::debug!(
                    "vod info for series {id} unavailable: {}",
                    reel_iptv::net::redact_text(&e.to_string())
                );
            }
            let ids = sqlx::query_scalar(
                "SELECT e.id FROM vod_episodes e WHERE e.series_pk = ?1 UNION \
                 SELECT oe.id FROM vod_episodes e JOIN vod_series s ON s.id = e.series_pk \
                 JOIN vod_series os ON os.group_key = s.group_key AND os.id != s.id \
                   AND os.missing = 0 AND os.duplicate = 0 \
                 JOIN vod_episodes oe ON oe.series_pk = os.id AND oe.season_no = e.season_no \
                   AND oe.episode_no = e.episode_no \
                 WHERE e.series_pk = ?1",
            )
            .bind(id)
            .fetch_all(&st.db)
            .await?;
            Ok(("episode", ids))
        }
        o => Err(ApiError::BadRequest(format!(
            "unknown kind '{o}' (movies | series | episodes)"
        ))),
    }
}

/// Mark an IPTV movie, episode or whole series watched (with the title's other versions).
#[utoipa::path(
    post,
    path = "/vod/{kind}/{id}/played",
    params(
        ("kind" = String, Path, description = "`movies`, `series` or `episodes`"),
        ("id" = i64, Path, description = "VOD movie, series or episode id")
    ),
    responses(
        (status = 204, description = "Marked watched"),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody)
    )
)]
pub async fn vod_mark_played(
    State(st): State<AppState>,
    u: AuthUser,
    Path((kind, id)): Path<(String, i64)>,
) -> ApiResult<StatusCode> {
    let (wkind, ids) = targets(&st, &u, &kind, id).await?;
    let ts = now();
    let mut tx = st.db.begin_with("BEGIN IMMEDIATE").await?;
    for i in &ids {
        sqlx::query(
            "INSERT INTO vod_watch (user_id, kind, item_id, position_s, played, last_played_at) \
             VALUES (?1, ?2, ?3, 0, 1, ?4) \
             ON CONFLICT(user_id, kind, item_id) DO UPDATE SET position_s = 0, played = 1, \
               last_played_at = ?4",
        )
        .bind(u.id())
        .bind(wkind)
        .bind(i)
        .bind(ts)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    // Remember what was watched, so it survives a provider change (#140).
    for i in ids {
        reel_iptv::portable::stamp_watch(&st.db, u.id(), wkind, i).await?;
    }
    st.feed.invalidate(u.id());
    Ok(StatusCode::NO_CONTENT)
}

/// Mark an IPTV movie, episode or whole series unwatched and forget its progress.
#[utoipa::path(
    delete,
    path = "/vod/{kind}/{id}/played",
    params(
        ("kind" = String, Path, description = "`movies`, `series` or `episodes`"),
        ("id" = i64, Path, description = "VOD movie, series or episode id")
    ),
    responses(
        (status = 204, description = "Marked unwatched"),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody)
    )
)]
pub async fn vod_mark_unplayed(
    State(st): State<AppState>,
    u: AuthUser,
    Path((kind, id)): Path<(String, i64)>,
) -> ApiResult<StatusCode> {
    let (wkind, ids) = targets(&st, &u, &kind, id).await?;
    let mut tx = st.db.begin_with("BEGIN IMMEDIATE").await?;
    for i in ids {
        sqlx::query("DELETE FROM vod_watch WHERE user_id = ? AND kind = ? AND item_id = ?")
            .bind(u.id())
            .bind(wkind)
            .bind(i)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    st.feed.invalidate(u.id());
    Ok(StatusCode::NO_CONTENT)
}
