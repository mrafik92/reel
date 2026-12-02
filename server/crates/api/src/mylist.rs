//! My List (#139): one per-user list for library, IPTV and requestable titles.
//!
//! Entries are stored by the provider-independent title identity ([`reel_core::identity`]), not
//! by a library or provider row id. Each read resolves an entry to whatever currently has the
//! title: a visible library movie/show (by remembered item or TMDB id), a visible IPTV row
//! (enabled source, not missing, not a #297 duplicate; by identity), or neither. So the list
//! survives library rescans and IPTV provider changes, and an entry whose title is gone stays
//! listed without a playable source.

use std::collections::HashMap;

use axum::{
    Json,
    extract::{Query, State},
    http::StatusCode,
};
use reel_core::identity::{TitleId, TitleKind, match_sql};
use reel_requests::MediaType;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use utoipa::{IntoParams, ToSchema};

use crate::{
    AppState,
    auth::{AuthUser, vis_json},
    dto::ItemSummary,
    error::{ApiError, ApiResult, ErrorBody},
    requests::tmdb_image,
    routes::{summaries, summary_from, summary_select},
    vod::{VodCard, vod_cards_by_id},
};

/// Entries returned by `GET /my-list` (newest first).
const MAX_ENTRIES: i64 = 500;

/// A title to add, remove or look up: a library movie/show (`item_id`), an IPTV movie/series
/// (`type` + `vod_id`), or a TMDB title (`type` + `tmdb_id`, with `title`/`year` when known).
#[derive(Debug, Default, Clone, Serialize, Deserialize, ToSchema, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct MyListRef {
    /// `movie` | `series`. Required with `vod_id` or `tmdb_id`.
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vod_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tmdb_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub year: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct MyListEntry {
    pub id: i64,
    /// `movie` | `series`
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tmdb_id: Option<i64>,
    /// TMDB poster, for an entry with no library or IPTV source.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub poster_url: Option<String>,
    pub added_at: i64,
    /// The title in a library you can see.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub library: Option<ItemSummary>,
    /// The title in the current IPTV catalog.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vod: Option<VodCard>,
    /// IPTV series: the provider lists episodes you haven't seen on its page yet.
    pub new_episodes: bool,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct MyListStatus {
    pub in_list: bool,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct MyListQuery {
    /// `movie` | `series`; omit for both.
    #[serde(rename = "type")]
    pub kind: Option<String>,
}

fn parse_kind(s: Option<&str>) -> ApiResult<TitleKind> {
    s.and_then(TitleKind::parse).ok_or_else(|| {
        ApiError::BadRequest("`type` must be movie or series for this reference".into())
    })
}

fn vod_table(kind: TitleKind) -> &'static str {
    match kind {
        TitleKind::Movie => "vod_movies",
        TitleKind::Series => "vod_series",
    }
}

/// What a reference points at, plus where it was found.
struct Resolved {
    id: TitleId,
    title: String,
    item_id: Option<i64>,
    vod_id: Option<i64>,
    poster_path: Option<String>,
}

/// `lookup`: ask TMDB for the title, year and poster of a TMDB-only reference (adding only;
/// matching an existing entry needs just the TMDB id).
async fn resolve(st: &AppState, u: &AuthUser, r: &MyListRef, lookup: bool) -> ApiResult<Resolved> {
    if let Some(item) = r.item_id {
        let row = sqlx::query(
            "SELECT kind, title, year, tmdb_id, library_id FROM media_items WHERE id = ?",
        )
        .bind(item)
        .fetch_optional(&st.db)
        .await?
        .ok_or(ApiError::NotFound)?;
        st.require_library(&u.user, row.get("library_id")).await?;
        let kind = match row.get::<String, _>("kind").as_str() {
            "movie" => TitleKind::Movie,
            "show" => TitleKind::Series,
            _ => {
                return Err(ApiError::BadRequest(
                    "only movies and shows go on My List".into(),
                ));
            }
        };
        let title: String = row.get("title");
        return Ok(Resolved {
            id: TitleId::new(kind, row.get("tmdb_id"), &title, row.get("year")),
            title,
            item_id: Some(item),
            vod_id: None,
            poster_path: None,
        });
    }
    let kind = parse_kind(r.kind.as_deref())?;
    if let Some(vod) = r.vod_id {
        let row = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT title, year, tmdb_id FROM {} WHERE id = ? AND missing = 0",
            vod_table(kind)
        )))
        .bind(vod)
        .fetch_optional(&st.db)
        .await?
        .ok_or(ApiError::NotFound)?;
        let title: String = row.get("title");
        return Ok(Resolved {
            id: TitleId::new(kind, row.get("tmdb_id"), &title, row.get("year")),
            title,
            item_id: None,
            vod_id: Some(vod),
            poster_path: None,
        });
    }
    let Some(tmdb) = r.tmdb_id.filter(|t| *t > 0) else {
        return Err(ApiError::BadRequest(
            "give item_id, vod_id or tmdb_id".into(),
        ));
    };
    // Title, year and poster from TMDB when it is configured; the caller's otherwise.
    let media = match kind {
        TitleKind::Movie => MediaType::Movie,
        TitleKind::Series => MediaType::Tv,
    };
    let card = match lookup {
        true => st
            .requests
            .discovery()
            .detail(media, tmdb)
            .await
            .ok()
            .map(|d| d.card),
        false => None,
    };
    let title = card
        .as_ref()
        .map(|c| c.title.clone())
        .or_else(|| r.title.clone())
        .unwrap_or_default();
    if lookup && title.trim().is_empty() {
        return Err(ApiError::BadRequest(
            "title is required for this TMDB id".into(),
        ));
    }
    let year = card.as_ref().and_then(|c| c.year.map(i64::from)).or(r.year);
    Ok(Resolved {
        id: TitleId::new(kind, Some(tmdb), &title, year),
        title,
        item_id: None,
        vod_id: None,
        poster_path: card.and_then(|c| c.poster_path),
    })
}

/// Ids of the user's entries for the same title as `id`.
async fn matching(st: &AppState, uid: i64, id: &TitleId) -> ApiResult<Vec<i64>> {
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT l.id FROM watchlist l, \
           (SELECT ?2 AS tmdb_id, ?3 AS title_norm, ?4 AS year) r \
         WHERE l.user_id = ?1 AND l.kind = ?5 AND {}",
        match_sql("l", "r")
    )))
    .bind(uid)
    .bind(id.tmdb_id)
    .bind(&id.title_norm)
    .bind(id.year)
    .bind(id.kind.as_str())
    .fetch_all(&st.db)
    .await?)
}

async fn episode_count(st: &AppState, series: i64) -> ApiResult<i64> {
    Ok(
        sqlx::query_scalar("SELECT count(*) FROM vod_episodes WHERE series_pk = ?")
            .bind(series)
            .fetch_one(&st.db)
            .await?,
    )
}

/// The user's list, each entry resolved to the sources that have the title now.
async fn load(
    st: &AppState,
    u: &AuthUser,
    kind: Option<TitleKind>,
    only: Option<i64>,
) -> ApiResult<Vec<MyListEntry>> {
    let vis = vis_json(&st.visible(&u.user).await?);
    // The remembered row while it still matches, else the oldest matching one. (The bundled
    // SQLite doesn't resolve outer columns in a subquery's ORDER BY, hence two lookups.)
    let vod_pick = |table: &str| {
        let live = format!(
            "SELECT m.id FROM {table} m JOIN iptv_sources src ON src.id = m.source_id \
             WHERE src.enabled = 1 AND m.missing = 0 AND m.duplicate = 0 AND {}",
            match_sql("m", "l")
        );
        format!("COALESCE(({live} AND m.id = l.vod_id), ({live} ORDER BY m.id LIMIT 1))")
    };
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT l.id, l.kind, l.tmdb_id, l.title, l.year, l.poster_path, l.vod_id, \
           l.episodes_seen, l.seen_at, l.added_at, \
           CASE l.kind WHEN 'movie' THEN {} ELSE {} END AS vod_now, \
           COALESCE((SELECT i.id FROM media_items i WHERE i.id = l.item_id {lib_ok}), \
             (SELECT i.id FROM media_items i WHERE l.tmdb_id > 0 AND i.tmdb_id = l.tmdb_id {lib_ok} \
              ORDER BY i.id LIMIT 1)) AS lib_now \
         FROM watchlist l WHERE l.user_id = ?2 AND (?3 IS NULL OR l.kind = ?3) \
           AND (?4 IS NULL OR l.id = ?4) \
         ORDER BY l.added_at DESC, l.id DESC LIMIT ?5",
        vod_pick("vod_movies"),
        vod_pick("vod_series"),
        lib_ok = "AND i.kind = CASE l.kind WHEN 'movie' THEN 'movie' ELSE 'show' END \
            AND (?1 IS NULL OR i.library_id IN (SELECT value FROM json_each(?1)))",
    )))
    .bind(&vis)
    .bind(u.id())
    .bind(kind.map(TitleKind::as_str))
    .bind(only)
    .bind(MAX_ENTRIES)
    .fetch_all(&st.db)
    .await?;

    let sg = st.signer(u);
    // library summaries, one query
    let lib_ids: Vec<i64> = rows.iter().filter_map(|r| r.get("lib_now")).collect();
    let mut library: HashMap<i64, ItemSummary> = HashMap::new();
    if !lib_ids.is_empty() {
        let lrows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "{}{} WHERE i.id IN (SELECT value FROM json_each(?))",
            summary_select(u.id()),
            summary_from(u.id())
        )))
        .bind(serde_json::to_string(&lib_ids).unwrap_or_default())
        .fetch_all(&st.db)
        .await?;
        library = summaries(st, &lrows, &sg)
            .await?
            .into_iter()
            .map(|s| (s.id, s))
            .collect();
    }
    // IPTV cards, one query per kind
    let mut vod: HashMap<(String, i64), VodCard> = HashMap::new();
    for k in [TitleKind::Movie, TitleKind::Series] {
        let ids: Vec<i64> = rows
            .iter()
            .filter(|r| r.get::<String, _>("kind") == k.as_str())
            .filter_map(|r| r.get("vod_now"))
            .collect();
        for (id, card) in vod_cards_by_id(st, u, k.as_str(), &ids).await? {
            vod.insert((k.as_str().to_string(), id), card);
        }
    }

    let mut out = Vec::with_capacity(rows.len());
    for r in &rows {
        let id: i64 = r.get("id");
        let kind: String = r.get("kind");
        let vod_now: Option<i64> = r.get("vod_now");
        let vod_was: Option<i64> = r.get("vod_id");
        let mut new_episodes = false;
        if let Some(v) = vod_now {
            if vod_was != Some(v) {
                // Re-attached to another IPTV row (new provider or re-import): remember it, and
                // count its episodes as seen so the move itself doesn't flag new episodes.
                let seen = if kind == "series" {
                    Some(episode_count(st, v).await?).filter(|n| *n > 0)
                } else {
                    None
                };
                sqlx::query(
                    "UPDATE watchlist SET vod_id = ?, episodes_seen = ?, seen_at = unixepoch() \
                     WHERE id = ?",
                )
                .bind(v)
                .bind(seen)
                .bind(id)
                .execute(&st.db)
                .await?;
            } else if kind == "series" {
                new_episodes = has_new_episodes(
                    st,
                    v,
                    r.get("episodes_seen"),
                    r.get::<Option<i64>, _>("seen_at"),
                )
                .await?;
            }
        }
        let lib_now: Option<i64> = r.get("lib_now");
        let card = vod_now.and_then(|v| vod.remove(&(kind.clone(), v)));
        let summary = lib_now.and_then(|i| library.get(&i).cloned());
        let poster_path: Option<String> = r.get("poster_path");
        out.push(MyListEntry {
            id,
            kind,
            title: r.get("title"),
            year: r.get("year"),
            tmdb_id: r.get("tmdb_id"),
            poster_url: (card.is_none() && summary.is_none())
                .then(|| tmdb_image(&sg, "poster", &poster_path, 342))
                .flatten(),
            added_at: r.get("added_at"),
            library: summary,
            vod: card,
            new_episodes,
        });
    }
    Ok(out)
}

/// More episodes listed than when the user last opened the series, or the provider changed the
/// series after that (Xtream bumps `last_modified` when it adds episodes).
async fn has_new_episodes(
    st: &AppState,
    series: i64,
    seen: Option<i64>,
    seen_at: Option<i64>,
) -> ApiResult<bool> {
    let (count, modified): (i64, Option<i64>) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM vod_episodes WHERE series_pk = s.id), s.added_at \
         FROM vod_series s WHERE s.id = ?",
    )
    .bind(series)
    .fetch_one(&st.db)
    .await?;
    let more = seen.is_some_and(|n| count > n);
    let changed = matches!((modified, seen_at), (Some(m), Some(s)) if m > s);
    Ok(more || changed)
}

/// Opening an IPTV series page counts as seeing its episodes (clears "new episodes").
pub(crate) async fn mark_series_seen(st: &AppState, uid: i64, series: i64) -> ApiResult<()> {
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE watchlist SET vod_id = ?2, seen_at = unixepoch(), \
           episodes_seen = NULLIF((SELECT count(*) FROM vod_episodes WHERE series_pk = ?2), 0) \
         WHERE user_id = ?1 AND kind = 'series' AND id IN \
           (SELECT l.id FROM watchlist l JOIN vod_series r ON r.id = ?2 \
            WHERE l.user_id = ?1 AND l.kind = 'series' AND {})",
        match_sql("l", "r")
    )))
    .bind(uid)
    .bind(series)
    .execute(&st.db)
    .await?;
    Ok(())
}

/// Your list: library, IPTV and requestable titles, newest first.
#[utoipa::path(get, path = "/my-list", params(MyListQuery),
    responses((status = 200, body = Vec<MyListEntry>), (status = 400, body = ErrorBody)))]
pub async fn my_list(
    State(st): State<AppState>,
    u: AuthUser,
    Query(q): Query<MyListQuery>,
) -> ApiResult<Json<Vec<MyListEntry>>> {
    let kind = q.kind.as_deref().map(|k| parse_kind(Some(k))).transpose()?;
    Ok(Json(load(&st, &u, kind, None).await?))
}

/// Add a title to your list (no-op when it is already there). Returns the entry.
#[utoipa::path(post, path = "/my-list", request_body = MyListRef,
    responses((status = 200, body = MyListEntry), (status = 400, body = ErrorBody), (status = 404, body = ErrorBody)))]
pub async fn add_to_my_list(
    State(st): State<AppState>,
    u: AuthUser,
    Json(r): Json<MyListRef>,
) -> ApiResult<Json<MyListEntry>> {
    let res = resolve(&st, &u, &r, true).await?;
    let entry = match matching(&st, u.id(), &res.id).await?.first() {
        Some(&id) => {
            sqlx::query(
                "UPDATE watchlist SET item_id = COALESCE(?, item_id), \
                 tmdb_id = COALESCE(tmdb_id, ?) WHERE id = ?",
            )
            .bind(res.item_id)
            .bind(res.id.tmdb_id)
            .bind(id)
            .execute(&st.db)
            .await?;
            id
        }
        None => {
            let seen = match (res.id.kind, res.vod_id) {
                (TitleKind::Series, Some(v)) => Some(episode_count(&st, v).await?),
                _ => None,
            }
            .filter(|n| *n > 0);
            sqlx::query_scalar(
                "INSERT INTO watchlist (user_id, kind, tmdb_id, title, title_norm, year, \
                   poster_path, item_id, vod_id, episodes_seen, seen_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch()) RETURNING id",
            )
            .bind(u.id())
            .bind(res.id.kind.as_str())
            .bind(res.id.tmdb_id)
            .bind(&res.title)
            .bind(&res.id.title_norm)
            .bind(res.id.year)
            .bind(&res.poster_path)
            .bind(res.item_id)
            .bind(res.vod_id)
            .bind(seen)
            .fetch_one(&st.db)
            .await?
        }
    };
    st.feed.invalidate(u.id());
    load(&st, &u, None, Some(entry))
        .await?
        .pop()
        .map(Json)
        .ok_or(ApiError::NotFound)
}

/// Remove a title from your list, wherever it was added from.
#[utoipa::path(delete, path = "/my-list", params(MyListRef),
    responses((status = 204, description = "Removed (or wasn't listed)"), (status = 400, body = ErrorBody), (status = 404, body = ErrorBody)))]
pub async fn remove_from_my_list(
    State(st): State<AppState>,
    u: AuthUser,
    Query(r): Query<MyListRef>,
) -> ApiResult<StatusCode> {
    let res = resolve(&st, &u, &r, false).await?;
    let ids = matching(&st, u.id(), &res.id).await?;
    sqlx::query(
        "DELETE FROM watchlist WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))",
    )
    .bind(u.id())
    .bind(serde_json::to_string(&ids).unwrap_or_default())
    .execute(&st.db)
    .await?;
    st.feed.invalidate(u.id());
    Ok(StatusCode::NO_CONTENT)
}

/// Whether a title is on your list.
#[utoipa::path(get, path = "/my-list/status", params(MyListRef),
    responses((status = 200, body = MyListStatus), (status = 400, body = ErrorBody), (status = 404, body = ErrorBody)))]
pub async fn my_list_status(
    State(st): State<AppState>,
    u: AuthUser,
    Query(r): Query<MyListRef>,
) -> ApiResult<Json<MyListStatus>> {
    let res = resolve(&st, &u, &r, false).await?;
    Ok(Json(MyListStatus {
        in_list: !matching(&st, u.id(), &res.id).await?.is_empty(),
    }))
}
