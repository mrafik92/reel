//! Stream debugging (#450): the live per-session snapshot behind the player's Stream info panel,
//! and debug reports saved on the server (a short code to quote in a ticket or chat).
//!
//! Reports are JSON files in `data_dir/debug-reports/` (no database row): they must survive the
//! container restarts that lose `docker logs`, and they are read by an admin and then forgotten.
//! The newest [`MAX_REPORTS`] are kept.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};

use axum::{
    Json,
    extract::{Path, Query, State},
};
use reel_playback::debug::SessionDebug;
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use crate::{
    AppState,
    auth::{AdminUser, AuthUser},
    error::{ApiError, ApiResult, ErrorBody},
};

/// Reports kept on disk (oldest deleted first).
pub const MAX_REPORTS: usize = 200;
/// Largest player half of a report (serialized JSON bytes).
pub const MAX_CLIENT_BYTES: usize = 256 * 1024;
/// Reports one user may save per rolling hour.
pub const REPORTS_PER_HOUR: usize = 20;
/// Report code alphabet: no 0/O, 1/I, 2/Z, 5/S, 8/B (read off a TV and typed elsewhere).
const CODE_ALPHABET: &[u8] = b"ACDEFGHJKLMNPQRTUVWXY34679";
const CODE_LEN: usize = 4;

#[derive(Debug, Deserialize, IntoParams)]
pub struct DebugQuery {
    /// The player's playhead (seconds), for "converted ahead"; else the last progress ping.
    pub position_s: Option<f64>,
}

/// Live debug snapshot of a playback session: pipeline, transcode speed, fallbacks, errors,
/// source colour details, server load and recent events. The session's owner or an admin;
/// ffmpeg's own error lines only for admins.
#[utoipa::path(
    get,
    path = "/playback/{session_id}/debug",
    params(("session_id" = String, Path, description = "Session id from decide"), DebugQuery),
    responses((status = 200, body = SessionDebug), (status = 404, body = ErrorBody))
)]
pub async fn session_debug(
    State(st): State<AppState>,
    u: AuthUser,
    Path(sid): Path<String>,
    Query(q): Query<DebugQuery>,
) -> ApiResult<Json<SessionDebug>> {
    let info = st.playback.session(&sid).await?;
    if info.user_id != u.id() && !u.is_admin() {
        return Err(ApiError::NotFound);
    }
    let pos = q.position_s.filter(|p| p.is_finite() && *p >= 0.0);
    Ok(Json(st.playback.debug(&sid, pos, u.is_admin()).await?))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct SaveDebugReport {
    /// The player's half: its stats, hls.js events, what the panel showed. Any JSON object, at
    /// most 256 KB.
    #[schema(value_type = Object)]
    pub client: serde_json::Value,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SavedDebugReport {
    /// Four characters (no 0/O, 1/I, 2/Z, 5/S, 8/B), e.g. `7K4Q`.
    pub code: String,
}

/// Summary of a saved report (the admin list).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DebugReportSummary {
    pub code: String,
    /// Unix milliseconds.
    pub created_at_ms: i64,
    pub user_id: i64,
    pub username: String,
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The session was still live, so the server snapshot is included.
    pub has_server: bool,
}

fn reports_dir(st: &AppState) -> PathBuf {
    st.config.data_dir.join("debug-reports")
}

fn valid_code(code: &str) -> bool {
    code.len() == CODE_LEN && code.bytes().all(|b| CODE_ALPHABET.contains(&b))
}

fn new_code() -> String {
    use rand::TryRng;
    let mut b = [0u8; CODE_LEN];
    rand::rngs::SysRng
        .try_fill_bytes(&mut b)
        .expect("OS random number generator");
    b.iter()
        .map(|b| CODE_ALPHABET[*b as usize % CODE_ALPHABET.len()] as char)
        .collect()
}

static RECENT: LazyLock<Mutex<HashMap<i64, Vec<i64>>>> = LazyLock::new(Default::default);

/// Count a report against the user's hourly allowance; false when it is used up.
fn allow(user_id: i64, now: i64) -> bool {
    let mut m = RECENT.lock().unwrap();
    let v = m.entry(user_id).or_default();
    v.retain(|t| now - *t < 3600);
    if v.len() >= REPORTS_PER_HOUR {
        return false;
    }
    v.push(now);
    true
}

/// Save a debug report: the player's half plus the server's live snapshot of the session (when it
/// still runs), as a file an admin can read later. Returns its code.
#[utoipa::path(
    post,
    path = "/playback/{session_id}/debug-report",
    params(("session_id" = String, Path, description = "Session id from decide")),
    request_body = SaveDebugReport,
    responses(
        (status = 200, body = SavedDebugReport),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 429, body = ErrorBody)
    )
)]
pub async fn save_debug_report(
    State(st): State<AppState>,
    u: AuthUser,
    Path(sid): Path<String>,
    Json(req): Json<SaveDebugReport>,
) -> ApiResult<Json<SavedDebugReport>> {
    if sid.is_empty() || sid.len() > 64 {
        return Err(ApiError::BadRequest("bad session id".into()));
    }
    if !req.client.is_object() {
        return Err(ApiError::BadRequest("client must be a JSON object".into()));
    }
    let client_bytes =
        serde_json::to_vec(&req.client).map_err(|e| ApiError::Internal(e.to_string()))?;
    if client_bytes.len() > MAX_CLIENT_BYTES {
        return Err(ApiError::BadRequest("report too large".into()));
    }
    // a live session must be the caller's; a finished one leaves only the player's half
    let (server, file_id) = match st.playback.session(&sid).await {
        Ok(info) => {
            if info.user_id != u.id() && !u.is_admin() {
                return Err(ApiError::NotFound);
            }
            // reports are read by admins: ffmpeg's own lines included
            (
                st.playback.debug(&sid, None, true).await.ok(),
                Some(info.file_id),
            )
        }
        Err(_) => (None, None),
    };
    let now_ms = reel_playback::debug::now_ms();
    let now = now_ms / 1000;
    if !allow(u.id(), now) {
        return Err(ApiError::TooManyRequests(format!(
            "at most {REPORTS_PER_HOUR} reports an hour"
        )));
    }
    let title: Option<String> = match file_id {
        Some(f) => sqlx::query_scalar(
            "SELECT i.title FROM media_files f JOIN media_items i ON i.id = f.item_id WHERE f.id = ?",
        )
        .bind(f)
        .fetch_optional(&st.db)
        .await?,
        None => None,
    };
    let dir = reports_dir(&st);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    let mut code = new_code();
    for _ in 0..20 {
        if !dir.join(format!("{code}.json")).exists() {
            break;
        }
        code = new_code();
    }
    let summary = DebugReportSummary {
        code: code.clone(),
        created_at_ms: now_ms,
        user_id: u.id(),
        username: u.user.username.clone(),
        session_id: sid.clone(),
        title,
        has_server: server.is_some(),
    };
    let report = serde_json::json!({
        "summary": summary,
        "server": server,
        "client": req.client,
    });
    let write = |name: String, body: Vec<u8>| {
        let path = dir.join(name);
        async move { tokio::fs::write(path, body).await }
    };
    write(
        format!("{code}.json"),
        serde_json::to_vec_pretty(&report).map_err(|e| ApiError::Internal(e.to_string()))?,
    )
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    write(
        format!("{code}.meta.json"),
        serde_json::to_vec(&summary).map_err(|e| ApiError::Internal(e.to_string()))?,
    )
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    tracing::info!(code = %code, session = %sid, user = u.id(), "debug report saved");
    prune(&dir).await;
    Ok(Json(SavedDebugReport { code }))
}

async fn summaries(dir: &std::path::Path) -> Vec<DebugReportSummary> {
    let mut out = Vec::new();
    let Ok(mut rd) = tokio::fs::read_dir(dir).await else {
        return out;
    };
    while let Ok(Some(e)) = rd.next_entry().await {
        let name = e.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".meta.json") {
            continue;
        }
        if let Ok(bytes) = tokio::fs::read(e.path()).await
            && let Ok(s) = serde_json::from_slice::<DebugReportSummary>(&bytes)
        {
            out.push(s);
        }
    }
    out.sort_by(|a, b| {
        b.created_at_ms
            .cmp(&a.created_at_ms)
            .then(b.code.cmp(&a.code))
    });
    out
}

/// Keep the newest [`MAX_REPORTS`].
async fn prune(dir: &std::path::Path) {
    for old in summaries(dir).await.into_iter().skip(MAX_REPORTS) {
        let _ = tokio::fs::remove_file(dir.join(format!("{}.json", old.code))).await;
        let _ = tokio::fs::remove_file(dir.join(format!("{}.meta.json", old.code))).await;
    }
}

/// Saved debug reports, newest first.
#[utoipa::path(
    get,
    path = "/admin/debug-reports",
    responses((status = 200, body = Vec<DebugReportSummary>))
)]
pub async fn admin_debug_reports(
    State(st): State<AppState>,
    _a: AdminUser,
) -> Json<Vec<DebugReportSummary>> {
    Json(summaries(&reports_dir(&st)).await)
}

/// One saved debug report (`summary`, `server` snapshot or null, `client`).
#[utoipa::path(
    get,
    path = "/admin/debug-reports/{code}",
    params(("code" = String, Path, description = "Report code, e.g. `7K4Q`")),
    responses(
        (status = 200, description = "The report", body = Object),
        (status = 404, body = ErrorBody)
    )
)]
pub async fn admin_debug_report(
    State(st): State<AppState>,
    _a: AdminUser,
    Path(code): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let code = code.to_ascii_uppercase();
    if !valid_code(&code) {
        return Err(ApiError::NotFound);
    }
    let bytes = tokio::fs::read(reports_dir(&st).join(format!("{code}.json")))
        .await
        .map_err(|_| ApiError::NotFound)?;
    Ok(Json(
        serde_json::from_slice(&bytes).map_err(|e| ApiError::Internal(e.to_string()))?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_use_the_unambiguous_alphabet() {
        for _ in 0..200 {
            let c = new_code();
            assert!(valid_code(&c), "{c}");
            assert!(!c.contains(['0', 'O', '1', 'I', '2', 'Z', '5', 'S', '8', 'B']));
        }
        assert!(!valid_code("../x"));
        assert!(!valid_code("7K2"));
        assert!(!valid_code("7K2Q5"));
    }

    #[test]
    fn hourly_allowance() {
        let user = -4242;
        for _ in 0..REPORTS_PER_HOUR {
            assert!(allow(user, 1_000));
        }
        assert!(!allow(user, 1_500));
        // an hour later the oldest are forgotten
        assert!(allow(user, 4_700));
    }
}
