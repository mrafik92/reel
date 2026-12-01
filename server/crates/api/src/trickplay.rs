//! Signed seek previews. The worker publishes complete sheets under the server's data directory.

mod worker;

use axum::{
    Json,
    extract::{Path, Query, Request, State},
    http::{HeaderValue, header},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tower::ServiceExt;
use tower_http::services::ServeFile;
use utoipa::ToSchema;

use crate::{
    AppState,
    auth::{AdminUser, SignedQuery},
    error::{ApiError, ApiResult},
};

const COLUMNS: u32 = 5;
const ROWS: u32 = 5;
const CELLS: u32 = COLUMNS * ROWS;

#[derive(Clone, Copy, sqlx::FromRow)]
struct Generation {
    file_id: i64,
    size: i64,
    mtime: i64,
    interval_s: u32,
    frame_count: u32,
}

impl Generation {
    fn directory(self) -> String {
        format!("{}-{}-{}", self.file_id, self.size, self.mtime)
    }

    fn sheets(self) -> u32 {
        self.frame_count.div_ceil(CELLS)
    }
}

const CURRENT: &str = "FROM trickplay_files t JOIN media_files f ON f.id = t.file_id
    AND f.size = t.size AND f.mtime = t.mtime WHERE t.frame_count > 0";

async fn enabled(db: &SqlitePool) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT enabled FROM trickplay_settings WHERE id = 1")
        .fetch_one(db)
        .await
}

async fn ready(st: &AppState, file_id: i64) -> ApiResult<Generation> {
    if !enabled(&st.db).await? {
        return Err(ApiError::NotFound);
    }
    sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT t.* {CURRENT} AND t.file_id = ?"
    )))
    .bind(file_id)
    .fetch_optional(&st.db)
    .await?
    .ok_or(ApiError::NotFound)
}

#[derive(Serialize, ToSchema)]
pub(crate) struct TrickplayIndex {
    interval_s: u32,
    frame_count: u32,
    columns: u32,
    rows: u32,
    /// Signed JPEG sprite URLs, in chronological order. Each sheet is row-major.
    sheets: Vec<String>,
}

#[utoipa::path(
    get, path = "/playback/{file_id}/trickplay",
    params(("file_id" = i64, Path, description = "Media file id"), SignedQuery),
    responses((status = 200, body = TrickplayIndex), (status = 404, description = "Preview unavailable"))
)]
pub(crate) async fn index(
    State(st): State<AppState>,
    Path(file_id): Path<i64>,
    Query(query): Query<SignedQuery>,
    headers: axum::http::HeaderMap,
) -> ApiResult<impl IntoResponse> {
    let (user, session) = st
        .media_caller(&headers, &query, &format!("trickplay-index:{file_id}"))
        .await?;
    st.require_file(&user, file_id).await?;
    let generation = ready(&st, file_id).await?;
    // sheet URLs end with the caller's session, like every signed URL (#128)
    let signer = st.auth.signer(user.id, session);
    let sheets = (1..=generation.sheets())
        .map(|sheet| {
            signer.url(
                &format!("/api/v1/playback/{file_id}/trickplay/{sheet}"),
                &format!("trickplay-sheet:{file_id}:{sheet}"),
                st.media_ttl(),
                0,
            )
        })
        .collect();
    Ok((
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(TrickplayIndex {
            interval_s: generation.interval_s,
            frame_count: generation.frame_count,
            columns: COLUMNS,
            rows: ROWS,
            sheets,
        }),
    ))
}

#[utoipa::path(
    get, path = "/playback/{file_id}/trickplay/{sheet}",
    params(("file_id" = i64, Path, description = "Media file id"),
           ("sheet" = u32, Path, description = "One-based sheet number"), SignedQuery),
    responses((status = 200, content_type = "image/jpeg"), (status = 404, description = "Sheet unavailable"))
)]
pub(crate) async fn sprite(
    State(st): State<AppState>,
    Path((file_id, sheet)): Path<(i64, u32)>,
    req: Request,
) -> ApiResult<Response> {
    let query = Query::<SignedQuery>::try_from_uri(req.uri())
        .map(|q| q.0)
        .unwrap_or_default();
    let user = st
        .media_user(
            req.headers(),
            &query,
            &format!("trickplay-sheet:{file_id}:{sheet}"),
        )
        .await?;
    st.require_file(&user, file_id).await?;
    let generation = ready(&st, file_id).await?;
    if !(1..=generation.sheets()).contains(&sheet) {
        return Err(ApiError::NotFound);
    }
    let path = worker::root(&st)
        .join(generation.directory())
        .join(format!("{sheet}.jpg"));
    let Ok(mut response) = ServeFile::new(path).oneshot(req).await;
    // A sheet never changes under its URL (the directory is keyed by the file's fingerprint, and
    // the signature expires): let the browser keep it while the viewer scrubs back and forth.
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    Ok(response.into_response())
}

#[derive(Serialize, Deserialize, ToSchema)]
pub(crate) struct TrickplaySettings {
    enabled: bool,
}

#[utoipa::path(
    get, path = "/admin/trickplay",
    responses((status = 200, body = TrickplaySettings))
)]
pub(crate) async fn settings(
    State(st): State<AppState>,
    _admin: AdminUser,
) -> ApiResult<Json<TrickplaySettings>> {
    Ok(Json(TrickplaySettings {
        enabled: enabled(&st.db).await?,
    }))
}

#[utoipa::path(
    patch, path = "/admin/trickplay",
    request_body = TrickplaySettings,
    responses((status = 200, body = TrickplaySettings))
)]
pub(crate) async fn update_settings(
    State(st): State<AppState>,
    AdminUser(admin): AdminUser,
    Json(settings): Json<TrickplaySettings>,
) -> ApiResult<Json<TrickplaySettings>> {
    sqlx::query("UPDATE trickplay_settings SET enabled = ? WHERE id = 1")
        .bind(settings.enabled)
        .execute(&st.db)
        .await?;
    st.audit(
        &admin.user,
        "trickplay.settings",
        None,
        serde_json::json!({ "enabled": settings.enabled }),
    )
    .await;
    Ok(Json(settings))
}
