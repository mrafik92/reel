//! "Report a problem" on library movies and episodes (#144).
//!
//! Anyone who can see a title can report it. Reasons that need a new file (wrong file, broken)
//! are replaced through Radarr/Sonarr right away when an admin reports them, and only after an
//! admin approves them otherwise. Every destructive Arr step is written to the audit log. While
//! a replacement runs, the scanner keeps the library item (and its watch state) even though its
//! file is gone, so the new file lands on the same item.

use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use reel_auth::User;
use reel_requests::{
    MediaType,
    notify::{Notification, NotifyKind},
    replace::{ReplaceOutcome, ReplaceTarget},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::Row;
use utoipa::{IntoParams, ToSchema};

use crate::{
    AppState,
    auth::{AdminUser, AuthUser},
    error::{ApiError, ApiResult, ErrorBody},
};

/// Reports one non-admin may file per rolling 24 hours.
pub const REPORTS_PER_DAY: i64 = 10;
const MESSAGE_MAX: usize = 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReportReason {
    /// The file is a different movie or episode.
    WrongFile,
    /// The file is right, but the title, poster or details are of another TMDB entry.
    WrongMatch,
    /// Won't play, corrupt, or bad quality (cam, wrong language, audio out of sync).
    Broken,
    /// Subtitles missing or wrong (for `language`).
    Subtitles,
    /// Anything else (free text).
    Other,
}

impl ReportReason {
    fn as_str(self) -> &'static str {
        match self {
            Self::WrongFile => "wrong_file",
            Self::WrongMatch => "wrong_match",
            Self::Broken => "broken",
            Self::Subtitles => "subtitles",
            Self::Other => "other",
        }
    }
    fn parse(s: &str) -> Self {
        match s {
            "wrong_file" => Self::WrongFile,
            "wrong_match" => Self::WrongMatch,
            "broken" => Self::Broken,
            "subtitles" => Self::Subtitles,
            _ => Self::Other,
        }
    }
    fn label(self) -> &'static str {
        match self {
            Self::WrongFile => "Wrong file",
            Self::WrongMatch => "Wrong title or details",
            Self::Broken => "Broken or bad quality",
            Self::Subtitles => "Subtitles missing or wrong",
            Self::Other => "Other problem",
        }
    }
    /// Fixed by replacing the file through the Arr.
    pub fn needs_new_file(self) -> bool {
        matches!(self, Self::WrongFile | Self::Broken)
    }
}

/// `open` waits for an admin; `replacing` has a new download under way; `failed` means the Arr
/// steps or the new search failed (the outcome says which).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReportStatus {
    Open,
    Replacing,
    Resolved,
    Dismissed,
    Failed,
}

impl ReportStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Replacing => "replacing",
            Self::Resolved => "resolved",
            Self::Dismissed => "dismissed",
            Self::Failed => "failed",
        }
    }
    fn parse(s: &str) -> Self {
        match s {
            "replacing" => Self::Replacing,
            "resolved" => Self::Resolved,
            "dismissed" => Self::Dismissed,
            "failed" => Self::Failed,
            _ => Self::Open,
        }
    }
}

/// Statuses that still need something (dedup, the title page, the scanner's hold).
const ACTIVE: &str = "'open','replacing','failed'";

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CreateReport {
    pub reason: ReportReason,
    /// What's wrong, in the reporter's words (required for `other`).
    #[serde(default)]
    pub message: Option<String>,
    /// Subtitle language the report is about (`subtitles`), e.g. `en` or `English`.
    #[serde(default)]
    pub language: Option<String>,
}

/// A problem report.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ReportDto {
    pub id: i64,
    /// `None` once the library item is gone.
    pub item_id: Option<i64>,
    pub item_title: String,
    /// `movie` | `episode`
    pub item_kind: String,
    pub reason: ReportReason,
    pub message: Option<String>,
    pub language: Option<String>,
    pub status: ReportStatus,
    /// What Reel did, or why it couldn't.
    pub outcome: Option<String>,
    /// The replacement download (a request, shown in Requests and Downloads).
    pub request_id: Option<i64>,
    pub user_id: i64,
    pub username: Option<String>,
    /// Filed by the caller.
    pub mine: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ReportCreated {
    pub report: ReportDto,
    /// The title already had an open report for this reason; nothing new was filed.
    pub duplicate: bool,
}

#[derive(Debug, Clone, Deserialize, IntoParams)]
pub struct ReportsQuery {
    /// `open` | `replacing` | `resolved` | `dismissed` | `failed`; omitted = all.
    pub status: Option<String>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CloseReport {
    /// `resolved` or `dismissed`.
    pub status: ReportStatus,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct FixMatch {
    /// The right TMDB id for the movie, or for the show an episode belongs to.
    pub tmdb_id: i64,
}

const REPORT_SELECT: &str = "SELECT r.id, r.item_id, r.item_title, r.item_kind, r.reason, r.message, \
     r.language, r.status, r.outcome, r.request_id, r.user_id, u.username, r.created_at, r.updated_at \
     FROM item_reports r LEFT JOIN users u ON u.id = r.user_id";

fn report_dto(row: &sqlx::sqlite::SqliteRow, viewer: &User) -> ReportDto {
    let user_id: i64 = row.get("user_id");
    let mine = user_id == viewer.id;
    let full = mine || viewer.is_admin();
    ReportDto {
        id: row.get("id"),
        item_id: row.get("item_id"),
        item_title: row.get("item_title"),
        item_kind: row.get("item_kind"),
        reason: ReportReason::parse(row.get::<String, _>("reason").as_str()),
        // Other people's words and names stay with them and the admins.
        message: if full { row.get("message") } else { None },
        language: row.get("language"),
        status: ReportStatus::parse(row.get::<String, _>("status").as_str()),
        outcome: row.get("outcome"),
        request_id: row.get("request_id"),
        user_id: if full { user_id } else { 0 },
        username: if full { row.get("username") } else { None },
        mine,
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

async fn load_report(st: &AppState, id: i64, viewer: &User) -> ApiResult<ReportDto> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "{REPORT_SELECT} WHERE r.id = ?"
    )))
    .bind(id)
    .fetch_optional(&st.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(report_dto(&row, viewer))
}

/// The reported item and what the Arr needs to find it.
struct Reported {
    id: i64,
    library_id: i64,
    kind: String,
    /// "Movie (2024)" or "Show · S01E02 · Title".
    display: String,
    target: Option<ReplaceTarget>,
    /// The movie or show row that carries the TMDB match.
    root_id: i64,
}

async fn reported_item(st: &AppState, id: i64) -> ApiResult<Reported> {
    let row = sqlx::query(
        "SELECT i.id, i.library_id, i.kind, i.title, i.year, i.tmdb_id, i.season_no, i.episode_no, \
           COALESCE(se.season_no, i.season_no) AS season, \
           COALESCE(sh.id, se.id) AS show_id, sh.title AS show_title, sh.tmdb_id AS show_tmdb \
         FROM media_items i \
         LEFT JOIN media_items se ON se.id = i.parent_id \
         LEFT JOIN media_items sh ON sh.id = CASE WHEN se.kind = 'season' THEN se.parent_id ELSE se.id END \
         WHERE i.id = ?",
    )
    .bind(id)
    .fetch_optional(&st.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    let kind: String = row.get("kind");
    let title: String = row.get("title");
    match kind.as_str() {
        "movie" => {
            let year: Option<i64> = row.get("year");
            let tmdb: Option<i64> = row.get("tmdb_id");
            Ok(Reported {
                id,
                library_id: row.get("library_id"),
                display: match year {
                    Some(y) => format!("{title} ({y})"),
                    None => title,
                },
                target: tmdb.map(|t| ReplaceTarget {
                    media_type: MediaType::Movie,
                    tmdb_id: t,
                    season: None,
                    episode: None,
                }),
                root_id: id,
                kind,
            })
        }
        "episode" => {
            let season: Option<i64> = row.get("season");
            let episode: Option<i64> = row.get("episode_no");
            let show: Option<String> = row.get("show_title");
            let show_tmdb: Option<i64> = row.get("show_tmdb");
            let code = match (season, episode) {
                (Some(s), Some(e)) => format!("S{s:02}E{e:02}"),
                _ => "Episode".into(),
            };
            Ok(Reported {
                id,
                library_id: row.get("library_id"),
                display: format!("{} · {code} · {title}", show.unwrap_or_default()),
                target: match (show_tmdb, season, episode) {
                    (Some(t), Some(s), Some(e)) => Some(ReplaceTarget {
                        media_type: MediaType::Tv,
                        tmdb_id: t,
                        season: Some(s),
                        episode: Some(e),
                    }),
                    _ => None,
                },
                root_id: row.get::<Option<i64>, _>("show_id").unwrap_or(id),
                kind,
            })
        }
        _ => Err(ApiError::BadRequest(
            "report a movie or an episode, not a whole show or season".into(),
        )),
    }
}

fn clean(s: Option<String>, max: usize) -> Option<String> {
    s.map(|s| s.trim().chars().take(max).collect::<String>())
        .filter(|s| !s.is_empty())
}

/// Report a problem with a movie or episode.
///
/// Admin reports of a wrong or broken file replace it at once (blocklist the release in
/// Radarr/Sonarr, delete the file, search again); other users' reports wait for an admin.
/// A second report for the same title and reason while one is open returns the open one.
#[utoipa::path(
    post,
    path = "/items/{id}/reports",
    params(("id" = i64, Path, description = "Movie or episode id")),
    request_body = CreateReport,
    responses(
        (status = 201, description = "Filed", body = ReportCreated),
        (status = 200, description = "Already reported", body = ReportCreated),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 429, description = "Too many reports today", body = ErrorBody)
    )
)]
pub async fn create_report(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(id): Path<i64>,
    Json(b): Json<CreateReport>,
) -> ApiResult<(StatusCode, Json<ReportCreated>)> {
    let item = reported_item(&st, id).await?;
    st.require_library(&auth.user, item.library_id).await?;
    let message = clean(b.message, MESSAGE_MAX);
    let language = clean(b.language, 40);
    if b.reason == ReportReason::Other && message.is_none() {
        return Err(ApiError::BadRequest("say what's wrong".into()));
    }

    // One open report per title and reason.
    let open: Option<i64> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT id FROM item_reports WHERE item_id = ? AND reason = ? AND status IN ({ACTIVE}) \
         ORDER BY id DESC LIMIT 1"
    )))
    .bind(id)
    .bind(b.reason.as_str())
    .fetch_optional(&st.db)
    .await?;
    if let Some(existing) = open {
        return Ok((
            StatusCode::OK,
            Json(ReportCreated {
                report: load_report(&st, existing, &auth.user).await?,
                duplicate: true,
            }),
        ));
    }
    if !auth.user.has_admin_role() {
        let (today,): (i64,) = sqlx::query_as(
            "SELECT count(*) FROM item_reports WHERE user_id = ? AND created_at > unixepoch() - 86400",
        )
        .bind(auth.user.id)
        .fetch_one(&st.db)
        .await?;
        if today >= REPORTS_PER_DAY {
            return Err(ApiError::TooManyRequests(format!(
                "you can report {REPORTS_PER_DAY} problems a day; try again tomorrow"
            )));
        }
    }

    let report_id: i64 = sqlx::query_scalar(
        "INSERT INTO item_reports (user_id, item_id, item_title, item_kind, reason, message, language) \
         VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(auth.user.id)
    .bind(id)
    .bind(&item.display)
    .bind(&item.kind)
    .bind(b.reason.as_str())
    .bind(&message)
    .bind(&language)
    .fetch_one(&st.db)
    .await?;
    st.audit(
        &auth.user,
        "report_create",
        Some(report_id.to_string()),
        json!({"item_id": id, "reason": b.reason.as_str()}),
    )
    .await;

    let auto = auth.is_admin() && b.reason.needs_new_file();
    if auto {
        replace(&st, report_id, &item, &auth.user).await?;
    } else {
        // Subtitle reports go to the admin too: Reel has no subtitle tool (Bazarr) to call.
        notify_admins(
            &st,
            &item,
            b.reason,
            message.as_deref(),
            language.as_deref(),
            &auth.user,
        );
    }
    Ok((
        StatusCode::CREATED,
        Json(ReportCreated {
            report: load_report(&st, report_id, &auth.user).await?,
            duplicate: false,
        }),
    ))
}

fn notify_admins(
    st: &AppState,
    item: &Reported,
    reason: ReportReason,
    message: Option<&str>,
    language: Option<&str>,
    by: &User,
) {
    let mut text = reason.label().to_string();
    if let Some(l) = language {
        text.push_str(&format!(" ({l})"));
    }
    if let Some(m) = message {
        text.push_str(&format!(": {m}"));
    }
    let n = Notification {
        event: NotifyKind::Issue,
        request_id: None,
        title: item.display.clone(),
        media_type: Some(item.kind.clone()),
        tmdb_id: item.target.as_ref().map(|t| t.tmdb_id),
        user: Some(by.username.clone()),
        message: Some(text),
    };
    let notifier = st.requests.notifier().clone();
    tokio::spawn(async move {
        if let Err(e) = notifier.send_all(&n).await {
            tracing::warn!("report notification failed: {e}");
        }
    });
}

/// Blocklist + delete + search, then track the new download as a request.
async fn replace(st: &AppState, report_id: i64, item: &Reported, actor: &User) -> ApiResult<()> {
    let Some(target) = item.target.clone() else {
        let msg =
            "This title has no TMDB match, so Radarr/Sonarr can't find it. Fix the match first.";
        set_outcome(st, report_id, ReportStatus::Failed, msg, actor, None, None).await?;
        return Err(ApiError::Status(StatusCode::CONFLICT, msg.into()));
    };
    let replaced_file: i64 =
        sqlx::query_scalar("SELECT COALESCE(MAX(id), 0) FROM media_files WHERE item_id = ?")
            .bind(item.id)
            .fetch_one(&st.db)
            .await?;
    let mut out = ReplaceOutcome::default();
    let res = st.requests.replace_file(&target, &mut out).await;
    audit_steps(st, actor, report_id, item, &out).await;
    if let Err(e) = res {
        let msg = format!(
            "{} failed: {e}",
            if out.server_name.is_empty() {
                "The Arr".into()
            } else {
                out.server_name.clone()
            }
        );
        let done = (out.blocklisted || !out.deleted_files.is_empty())
            .then(|| format!(" Done before that: {}", out.summary()));
        let msg = format!("{msg}.{}", done.unwrap_or_default());
        set_outcome(
            st,
            report_id,
            ReportStatus::Failed,
            &msg,
            actor,
            None,
            Some(replaced_file),
        )
        .await?;
        return Err(ApiError::BadGateway(msg));
    }
    // The reporter follows the new download in their own Requests.
    let reporter: i64 = sqlx::query_scalar("SELECT user_id FROM item_reports WHERE id = ?")
        .bind(report_id)
        .fetch_one(&st.db)
        .await?;
    let req = st
        .requests
        .track_replacement(
            reporter,
            &target,
            &out,
            &format!("Replacing (report #{report_id})"),
        )
        .await?;
    set_outcome(
        st,
        report_id,
        ReportStatus::Replacing,
        &out.summary(),
        actor,
        Some(req.id),
        Some(replaced_file),
    )
    .await
}

async fn audit_steps(
    st: &AppState,
    actor: &User,
    report_id: i64,
    item: &Reported,
    out: &ReplaceOutcome,
) {
    let target = Some(item.id.to_string());
    let base = json!({"report_id": report_id, "title": item.display, "arr": out.server_name});
    let with = |extra: serde_json::Value| {
        let mut v = base.clone();
        if let (Some(o), Some(e)) = (v.as_object_mut(), extra.as_object()) {
            o.extend(e.clone());
        }
        v
    };
    if out.blocklisted {
        st.audit(actor, "arr_blocklist", target.clone(), with(json!({})))
            .await;
    }
    if !out.deleted_files.is_empty() {
        st.audit(
            actor,
            "arr_file_delete",
            target.clone(),
            with(json!({"arr_file_ids": out.deleted_files})),
        )
        .await;
    }
    if out.searched {
        st.audit(
            actor,
            "arr_search",
            target,
            with(json!({"episode_ids": out.searched_episodes})),
        )
        .await;
    }
}

#[allow(clippy::too_many_arguments)]
async fn set_outcome(
    st: &AppState,
    id: i64,
    status: ReportStatus,
    outcome: &str,
    by: &User,
    request_id: Option<i64>,
    replaced_file: Option<i64>,
) -> ApiResult<()> {
    sqlx::query(
        "UPDATE item_reports SET status = ?, outcome = ?, handled_by = ?, \
           request_id = COALESCE(?, request_id), replaced_file_id = COALESCE(?, replaced_file_id), \
           updated_at = unixepoch() WHERE id = ?",
    )
    .bind(status.as_str())
    .bind(outcome)
    .bind(by.id)
    .bind(request_id)
    .bind(replaced_file)
    .bind(id)
    .execute(&st.db)
    .await?;
    Ok(())
}

/// Move replacements forward: a new file on the item resolves the report; a replacement
/// request that ended without a download marks it failed. Cheap; runs after webhooks and on reads.
pub async fn settle_reports(db: &sqlx::SqlitePool) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE item_reports SET status = 'resolved', updated_at = unixepoch(), \
           outcome = COALESCE(outcome || ' ', '') || 'The new file is in the library.' \
         WHERE status IN ('replacing','failed') AND replaced_file_id IS NOT NULL AND item_id IS NOT NULL \
           AND EXISTS (SELECT 1 FROM media_files f WHERE f.item_id = item_reports.item_id \
                       AND f.id > item_reports.replaced_file_id)",
    )
    .execute(db)
    .await?;
    sqlx::query(
        "UPDATE item_reports SET status = 'failed', updated_at = unixepoch(), \
           outcome = COALESCE(outcome || ' ', '') || 'The new search found nothing; retry it from Requests.' \
         WHERE status = 'replacing' AND request_id IN \
           (SELECT id FROM requests WHERE status IN ('not_found','failed','declined'))",
    )
    .execute(db)
    .await?;
    Ok(())
}

/// Open and in-progress reports on one title (for its page).
#[utoipa::path(
    get,
    path = "/items/{id}/reports",
    params(("id" = i64, Path, description = "Movie or episode id")),
    responses((status = 200, body = Vec<ReportDto>), (status = 404, body = ErrorBody))
)]
pub async fn item_reports(
    State(st): State<AppState>,
    auth: AuthUser,
    Path(id): Path<i64>,
) -> ApiResult<Json<Vec<ReportDto>>> {
    let lib: i64 = sqlx::query_scalar("SELECT library_id FROM media_items WHERE id = ?")
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    st.require_library(&auth.user, lib).await?;
    settle_reports(&st.db).await?;
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "{REPORT_SELECT} WHERE r.item_id = ? AND r.status IN ({ACTIVE}) ORDER BY r.id DESC"
    )))
    .bind(id)
    .fetch_all(&st.db)
    .await?;
    Ok(Json(
        rows.iter().map(|r| report_dto(r, &auth.user)).collect(),
    ))
}

/// All reports, newest first (admin).
#[utoipa::path(
    get,
    path = "/admin/reports",
    params(ReportsQuery),
    responses((status = 200, body = Vec<ReportDto>), (status = 403, body = ErrorBody))
)]
pub async fn list_reports(
    State(st): State<AppState>,
    AdminUser(a): AdminUser,
    Query(q): Query<ReportsQuery>,
) -> ApiResult<Json<Vec<ReportDto>>> {
    settle_reports(&st.db).await?;
    let rows = match q.status.as_deref().filter(|s| !s.is_empty()) {
        Some(s) => {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "{REPORT_SELECT} WHERE r.status = ? ORDER BY r.id DESC LIMIT 500"
            )))
            .bind(ReportStatus::parse(s).as_str())
            .fetch_all(&st.db)
            .await?
        }
        None => {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "{REPORT_SELECT} ORDER BY r.id DESC LIMIT 500"
            )))
            .fetch_all(&st.db)
            .await?
        }
    };
    Ok(Json(rows.iter().map(|r| report_dto(r, &a.user)).collect()))
}

/// Approve a wrong-file or broken report: blocklist the release, delete the file, search again.
#[utoipa::path(
    post,
    path = "/admin/reports/{id}/replace",
    params(("id" = i64, Path, description = "Report id")),
    responses(
        (status = 200, body = ReportDto),
        (status = 404, body = ErrorBody),
        (status = 409, description = "Not open, the item is gone, or it has no TMDB match", body = ErrorBody),
        (status = 502, description = "Radarr/Sonarr failed (recorded on the report)", body = ErrorBody)
    )
)]
pub async fn replace_report(
    State(st): State<AppState>,
    AdminUser(a): AdminUser,
    Path(id): Path<i64>,
) -> ApiResult<Json<ReportDto>> {
    let r = load_report(&st, id, &a.user).await?;
    if !matches!(r.status, ReportStatus::Open | ReportStatus::Failed) {
        return Err(ApiError::Status(
            StatusCode::CONFLICT,
            "this report is already handled".into(),
        ));
    }
    let item_id = r.item_id.ok_or_else(|| {
        ApiError::Status(
            StatusCode::CONFLICT,
            "the title is no longer in the library".into(),
        )
    })?;
    let item = reported_item(&st, item_id).await?;
    st.audit(
        &a.user,
        "report_approve",
        Some(id.to_string()),
        json!({"item_id": item_id}),
    )
    .await;
    replace(&st, id, &item, &a.user).await?;
    Ok(Json(load_report(&st, id, &a.user).await?))
}

/// Close a report as resolved (fixed by hand) or dismissed (nothing to do).
#[utoipa::path(
    post,
    path = "/admin/reports/{id}/close",
    params(("id" = i64, Path, description = "Report id")),
    request_body = CloseReport,
    responses((status = 200, body = ReportDto), (status = 400, body = ErrorBody), (status = 404, body = ErrorBody))
)]
pub async fn close_report(
    State(st): State<AppState>,
    AdminUser(a): AdminUser,
    Path(id): Path<i64>,
    Json(b): Json<CloseReport>,
) -> ApiResult<Json<ReportDto>> {
    if !matches!(b.status, ReportStatus::Resolved | ReportStatus::Dismissed) {
        return Err(ApiError::BadRequest(
            "close as resolved or dismissed".into(),
        ));
    }
    let r = load_report(&st, id, &a.user).await?;
    let note = clean(b.note, MESSAGE_MAX);
    let outcome = match (&r.outcome, &note) {
        (Some(o), Some(n)) => format!("{o} {n}"),
        (None, Some(n)) => n.clone(),
        (Some(o), None) => o.clone(),
        (None, None) => match b.status {
            ReportStatus::Resolved => "Fixed by an admin.".into(),
            _ => "Dismissed by an admin.".into(),
        },
    };
    set_outcome(&st, id, b.status, &outcome, &a.user, None, None).await?;
    st.audit(
        &a.user,
        if b.status == ReportStatus::Resolved {
            "report_resolve"
        } else {
            "report_dismiss"
        },
        Some(id.to_string()),
        json!({"item_id": r.item_id}),
    )
    .await;
    Ok(Json(load_report(&st, id, &a.user).await?))
}

/// Fix match: point a movie (or an episode's show) at the right TMDB entry and refresh its
/// metadata. No file is touched. Open "wrong title or details" reports on it are resolved.
#[utoipa::path(
    post,
    path = "/admin/items/{id}/match",
    params(("id" = i64, Path, description = "Movie, show or episode id")),
    request_body = FixMatch,
    responses((status = 204, description = "Matched"), (status = 400, body = ErrorBody), (status = 404, body = ErrorBody))
)]
pub async fn fix_match(
    State(st): State<AppState>,
    AdminUser(a): AdminUser,
    Path(id): Path<i64>,
    Json(b): Json<FixMatch>,
) -> ApiResult<StatusCode> {
    if b.tmdb_id <= 0 {
        return Err(ApiError::BadRequest("tmdb_id must be positive".into()));
    }
    let kind: String = sqlx::query_scalar("SELECT kind FROM media_items WHERE id = ?")
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    let root = match kind.as_str() {
        "show" => id,
        "season" => {
            sqlx::query_scalar("SELECT parent_id FROM media_items WHERE id = ?")
                .bind(id)
                .fetch_one(&st.db)
                .await?
        }
        _ => reported_item(&st, id).await?.root_id,
    };
    let old: Option<i64> = sqlx::query_scalar("SELECT tmdb_id FROM media_items WHERE id = ?")
        .bind(root)
        .fetch_one(&st.db)
        .await?;
    sqlx::query("UPDATE media_items SET tmdb_id = ?, updated_at = unixepoch() WHERE id = ?")
        .bind(b.tmdb_id)
        .bind(root)
        .execute(&st.db)
        .await?;
    st.audit(
        &a.user,
        "item_fix_match",
        Some(root.to_string()),
        json!({"from_tmdb_id": old, "to_tmdb_id": b.tmdb_id}),
    )
    .await;
    if let Some(m) = st.scanner.metadata()
        && let Err(e) = m.enrich(root).await
    {
        tracing::warn!(item = root, "metadata refresh after fix match failed: {e}");
    }
    sqlx::query(
        "UPDATE item_reports SET status = 'resolved', handled_by = ?2, updated_at = unixepoch(), \
           outcome = ?3 \
         WHERE reason = 'wrong_match' AND status = 'open' AND item_id IN \
           (SELECT id FROM media_items WHERE id = ?1 OR parent_id = ?1 \
              OR parent_id IN (SELECT id FROM media_items WHERE parent_id = ?1))",
    )
    .bind(root)
    .bind(a.user.id)
    .bind(format!(
        "Matched to TMDB {} by {}.",
        b.tmdb_id, a.user.username
    ))
    .execute(&st.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
