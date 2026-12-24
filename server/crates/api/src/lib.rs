//! API: axum routes, OpenAPI, WebSocket; backs the `reel-server` binary.

pub mod allowed_emails;
pub mod auth;
mod browse;
pub mod cast;
mod debug_reports;
pub mod device_link;
mod discover_lanes;
pub mod dto;
pub mod enrich;
pub mod error;
mod extras;
pub mod feed;
mod iptv;
pub mod mfa;
pub mod mylist;
pub mod netutil;
pub mod oidc;

/// Test hook for the profile sanitizer.
#[doc(hidden)]
pub fn sanitize_profile_for_tests(
    u: &reel_auth::User,
    p: reel_playback::DeviceProfile,
) -> reel_playback::DeviceProfile {
    prefs::sanitize_profile(u, p)
}
mod episode_segments;
mod playback;
pub mod prefs;
pub mod remote_images;
pub mod reports;
mod requests;
mod routes;
mod skip_audio;
mod skip_markers;
mod stream;
mod trickplay;
pub mod vod;
pub mod vod_genres;
pub mod vod_ratings;
pub mod watch;
mod watched;
pub mod ws;

use std::{collections::HashSet, path::PathBuf, sync::Arc, time::Duration};

use axum::{
    Json, Router,
    extract::{
        Query, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, HeaderValue, Method, header},
    response::Response,
};
use reel_auth::{AuthOptions, AuthService, User};
use reel_core::ServerEvent;
use reel_metadata::ImageCache;
use reel_playback::{HwAccelStatus, SessionConfig, SessionManager};
use reel_requests::RequestsService;
use reel_scanner::{LibraryWatcher, MetadataProvider, Scanner};
use serde::Serialize;
use sqlx::SqlitePool;
use tokio::sync::broadcast;
use tower_http::{
    compression::{
        CompressionLayer,
        predicate::{Predicate, SizeAbove},
    },
    cors::{AllowOrigin, CorsLayer},
    limit::RequestBodyLimitLayer,
    services::{ServeDir, ServeFile},
    set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};
use utoipa::{OpenApi, ToSchema};
use utoipa_axum::{router::OpenApiRouter, routes};

fn mib(n: u64) -> u64 {
    n.saturating_mul(1024 * 1024)
}

/// Shared application state.
#[derive(Clone)]
pub struct AppState {
    pub db: SqlitePool,
    pub config: Arc<reel_core::Config>,
    pub events: broadcast::Sender<ServerEvent>,
    pub scanner: Scanner,
    pub images: ImageCache,
    /// Disk cache of IPTV logos and VOD images (third-party URLs).
    pub remote_images: Arc<remote_images::RemoteImages>,
    pub playback: Arc<SessionManager>,
    pub hwaccel: Arc<HwAccelStatus>,
    pub requests: RequestsService,
    pub auth: AuthService,
    pub iptv: Arc<reel_iptv::IptvService>,
    /// Running VOD playbacks (provider URLs stay server-side).
    pub vod: Arc<vod::VodRuntime>,
    /// DLNA renderers and running casts.
    pub cast: Arc<cast::CastRuntime>,
    /// WebSocket tickets and per-user socket slots.
    pub ws: Arc<ws::WsHub>,
    /// Watch together rooms (in memory, #386).
    pub watch: Arc<watch::WatchHub>,
    /// Provider sign-ins in progress and cached provider metadata (#149).
    pub oidc: Arc<oidc::OidcRuntime>,
    /// TMDB client (set by [`AppState::with_tmdb`]).
    pub tmdb: Option<reel_metadata::TmdbClient>,
    /// Home feed: the merged catalog and per-user feed plans (#175).
    pub feed: Arc<feed::FeedCache>,
    pub omdb: Option<reel_requests::reviews::OmdbClient>,
    pub trakt: Option<reel_requests::reviews::TraktClient>,
    watcher: Arc<tokio::sync::Mutex<Option<LibraryWatcher>>>,
    delayed_scans: Arc<tokio::sync::Mutex<HashSet<PathBuf>>>,
}

impl AppState {
    pub fn new(db: SqlitePool, config: reel_core::Config) -> Self {
        let (events, _) = broadcast::channel(256);
        let images = ImageCache::new(&config.data_dir).with_budget(
            mib(config.image_cache_max_mb),
            reel_metadata::images::CACHE_MAX_FILES,
        );
        let remote_images = Arc::new(remote_images::RemoteImages::new(
            &config.data_dir.join("iptv"),
            mib(config.iptv_image_cache_max_mb),
        ));
        let hw = HwAccelStatus::software();
        let playback = new_playback(&config, hw.selected.clone());
        let requests = RequestsService::new(db.clone(), None, events.clone());
        let key = match config.signing_secret.as_deref().filter(|s| s.len() >= 16) {
            Some(s) => s.as_bytes().to_vec(),
            None => reel_auth::load_or_create_signing_key(&config.data_dir.join("signing.key")),
        };
        let auth = AuthService::new(
            db.clone(),
            AuthOptions {
                session_ttl: Duration::from_secs(
                    u64::from(config.session_ttl_days.max(1)) * 86_400,
                ),
                public_url: config.public_url.clone(),
                ..Default::default()
            },
            key,
        );
        let iptv = reel_iptv::IptvService::new(
            db.clone(),
            config.data_dir.clone(),
            reel_iptv::IptvConfig {
                hub: reel_iptv::HubConfig {
                    grace: Duration::from_secs(config.iptv_grace_secs),
                    stall_after: Duration::from_secs(config.iptv_stall_secs.max(1)),
                    ffmpeg_path: config
                        .ffmpeg_path
                        .clone()
                        .unwrap_or_else(|| "ffmpeg".into()),
                    ..Default::default()
                },
                epg_days_forward: config.iptv_epg_days.max(1),
                warm_favorites: config.iptv_warm_favorites,
                allow_private_fetch: config.allow_private_fetch,
                allow_private_logo_fetch: config.allow_private_logo_fetch,
                ..Default::default()
            },
        );
        // live TV transcodes count against the same limits as playback ones (#13)
        iptv.live.link_playback(playback.clone());
        Self {
            vod: Arc::default(),
            cast: Arc::default(),
            ws: Arc::default(),
            watch: Arc::default(),
            oidc: Arc::default(),
            feed: Arc::default(),
            tmdb: None,
            omdb: config
                .omdb_api_key
                .as_deref()
                .filter(|k| !k.trim().is_empty())
                .map(|k| reel_requests::reviews::OmdbClient::new(k.trim())),
            trakt: config
                .trakt_client_id
                .as_deref()
                .filter(|k| !k.trim().is_empty())
                .map(|k| reel_requests::reviews::TraktClient::new(k.trim())),
            iptv,
            auth,
            requests,
            playback,
            hwaccel: Arc::new(hw),
            db,
            scanner: Scanner::new()
                .with_events(events.clone())
                .with_rename_window(Duration::from_secs(20)),
            images,
            remote_images,
            config: Arc::new(config),
            events,
            watcher: Arc::default(),
            delayed_scans: Arc::default(),
        }
    }

    /// Replace the auth options (session lifetime, rate-limit thresholds), keeping the signing key.
    pub fn with_auth_options(mut self, mut opts: AuthOptions) -> Self {
        opts.public_url = opts.public_url.or_else(|| self.config.public_url.clone());
        self.auth = AuthService::new(self.db.clone(), opts, self.auth.signing_key().to_vec());
        self
    }

    /// Enable TMDB discovery/requests metadata (rebuilds the requests service; call before
    /// `spawn_tracker`).
    pub fn with_tmdb(mut self, tmdb: reel_metadata::TmdbClient) -> Self {
        let requests =
            RequestsService::new(self.db.clone(), Some(tmdb.clone()), self.events.clone());
        self.tmdb = Some(tmdb);
        self.with_requests(requests)
    }

    /// Override the OMDb / Trakt clients (tests; normally built from the config).
    pub fn with_review_sources(
        mut self,
        omdb: Option<reel_requests::reviews::OmdbClient>,
        trakt: Option<reel_requests::reviews::TraktClient>,
    ) -> Self {
        self.omdb = omdb;
        self.trakt = trakt;
        self
    }

    /// Use a pre-built requests service (custom tracker options, tests).
    pub fn with_requests(mut self, requests: RequestsService) -> Self {
        self.requests = requests;
        self
    }

    /// Use detected hardware acceleration (rebuilds the session manager).
    pub fn with_hwaccel(mut self, hw: HwAccelStatus) -> Self {
        self.playback = new_playback(&self.config, hw.selected.clone());
        self.iptv.live.link_playback(self.playback.clone());
        // IPTV transcodes (non-H.264 sources, e.g. MPEG-2 SD) use the same hardware encoder.
        self.iptv.live.set_hwaccel(hw.selected.clone());
        self.hwaccel = Arc::new(hw);
        self
    }

    /// Stop a playback session and drop its DB row. False if unknown.
    pub async fn end_session(&self, id: &str) -> bool {
        let removed = self.playback.remove(id).await;
        self.vod.forget(id);
        self.iptv.live.vod_release_session(id);
        let _ = sqlx::query("DELETE FROM playback_sessions WHERE session_key = ?")
            .bind(id)
            .execute(&self.db)
            .await;
        removed
    }

    /// Use `m` as the scanner's metadata hook.
    pub fn with_metadata(mut self, m: Arc<dyn MetadataProvider>) -> Self {
        self.scanner = self.scanner.with_metadata(m);
        self
    }

    pub fn spawn_skip_detection(&self) {
        skip_markers::spawn(self.clone());
    }

    /// Scan a library on a background task (scans are serialized by the scanner).
    pub fn spawn_scan(&self, library_id: i64) {
        let (scanner, db) = (self.scanner.clone(), self.db.clone());
        tokio::spawn(async move {
            match scanner.scan_library(&db, library_id).await {
                Ok(s) => tracing::info!(library_id, ?s, "scan finished"),
                Err(e) => tracing::warn!(library_id, "scan failed: {e}"),
            }
        });
    }

    /// Revisit an imported file while subtitle managers complete their work.
    pub async fn schedule_import_scans(&self, path: PathBuf) {
        let mut pending = self.delayed_scans.lock().await;
        if !pending.insert(path.clone()) {
            return;
        }
        let (scanner, db, pending) = (
            self.scanner.clone(),
            self.db.clone(),
            self.delayed_scans.clone(),
        );
        tokio::spawn(async move {
            for delay in [120, 480, 1200] {
                tokio::time::sleep(Duration::from_secs(delay)).await;
                if let Err(e) = scanner.reconcile_path(&db, &path).await {
                    tracing::warn!(path = %path.display(), "delayed import scan failed: {e}");
                }
            }
            pending.lock().await.remove(&path);
        });
    }

    /// Prune audit history and periodically reconcile changes the library watcher misses.
    pub fn spawn_library_reconciliation(&self) {
        let (scanner, db, auth) = (self.scanner.clone(), self.db.clone(), self.auth.clone());
        let retention_days = self.config.audit_retention_days;
        tokio::spawn(async move {
            loop {
                if let Err(e) = auth.prune_audit(retention_days).await {
                    tracing::warn!("audit log pruning failed: {e}");
                }
                tokio::time::sleep(Duration::from_secs(6 * 60 * 60)).await;
                match sqlx::query_scalar::<_, i64>("SELECT id FROM libraries ORDER BY id")
                    .fetch_all(&db)
                    .await
                {
                    Ok(ids) => {
                        for id in ids {
                            if let Err(e) = scanner.reconcile_library(&db, id).await {
                                tracing::warn!(library_id = id, "periodic scan failed: {e}");
                            }
                        }
                    }
                    Err(e) => tracing::warn!("cannot list libraries for periodic scan: {e}"),
                }
            }
        });
    }

    /// (Re)start the filesystem watcher over all library paths.
    pub async fn restart_watcher(&self) {
        let mut guard = self.watcher.lock().await;
        *guard = None;
        match LibraryWatcher::start(
            self.scanner.clone(),
            self.db.clone(),
            Duration::from_secs(2),
        )
        .await
        {
            Ok(w) => *guard = Some(w),
            Err(e) => tracing::warn!("cannot start library watcher: {e}"),
        }
    }

    /// Validate + insert a library, kick off a scan, restart the watcher.
    /// Errors are user-facing validation messages.
    pub async fn create_library(
        &self,
        name: &str,
        kind: dto::LibraryKind,
        paths: &[impl AsRef<std::path::Path>],
    ) -> Result<i64, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("name must not be empty".into());
        }
        if paths.is_empty() {
            return Err("at least one path is required".into());
        }
        let mut resolved: Vec<String> = Vec::new();
        for p in paths {
            let p = p.as_ref();
            let c = std::fs::canonicalize(p)
                .ok()
                .filter(|c| c.is_dir())
                .ok_or_else(|| format!("path is not a directory: {}", p.display()))?;
            resolved.push(c.to_string_lossy().into_owned());
        }
        let json = serde_json::to_string(&resolved).map_err(|e| e.to_string())?;
        let id = sqlx::query("INSERT INTO libraries (name, kind, paths_json) VALUES (?, ?, ?)")
            .bind(name)
            .bind(kind.as_str())
            .bind(json)
            .execute(&self.db)
            .await
            .map_err(|e| e.to_string())?
            .last_insert_rowid();
        self.spawn_scan(id);
        self.restart_watcher().await;
        Ok(id)
    }
}

/// Session manager wired to the upstream proxy: ffmpeg/ffprobe fetch provider URLs only through
/// a loopback endpoint backed by the SSRF-guarded HTTP client.
fn new_playback(config: &reel_core::Config, hw: reel_playback::HwAccel) -> Arc<SessionManager> {
    let m = SessionManager::new(session_config(config), hw);
    let allow = config.allow_private_fetch;
    m.media()
        .set_upstream(reel_playback::upstream::UpstreamProxy::new(
            reel_iptv::net::client(allow),
            Arc::new(move |u: &str| reel_iptv::net::check_url(u, allow).map_err(|e| e.to_string())),
        ));
    m
}

fn session_config(config: &reel_core::Config) -> SessionConfig {
    let mut c = SessionConfig::new(config.data_dir.clone());
    if let Some(p) = &config.ffmpeg_path {
        c.ffmpeg_path = p.clone();
    }
    c.max_global_transcodes = config.max_transcodes;
    c.max_user_transcodes = config.max_user_transcodes;
    c.max_cpu_transcodes = config.max_cpu_transcodes;
    // room for remuxes and subtitle extraction next to a full set of transcodes (#551)
    c.max_ffmpeg_processes =
        reel_playback::media::DEFAULT_MAX_FFMPEG_PROCESSES.max(config.max_transcodes + 3);
    c.variant_idle_timeout = std::time::Duration::from_secs(config.abr_variant_idle_secs.max(5));
    c
}

/// Create `[[libraries]]` from config that don't exist yet (by name).
pub async fn bootstrap_libraries(state: &AppState) {
    for l in &state.config.libraries {
        let exists: Result<Option<i64>, _> =
            sqlx::query_scalar("SELECT id FROM libraries WHERE name = ?")
                .bind(&l.name)
                .fetch_optional(&state.db)
                .await;
        if !matches!(exists, Ok(None)) {
            continue;
        }
        let Some(kind) = dto::LibraryKind::parse(&l.kind) else {
            tracing::warn!(library = %l.name, "invalid kind '{}'", l.kind);
            continue;
        };
        if let Err(e) = state.create_library(&l.name, kind, &l.paths).await {
            tracing::warn!(library = %l.name, "bootstrap failed: {e}");
        }
    }
}

#[derive(OpenApi)]
#[openapi(
    info(title = "Reel API", version = env!("CARGO_PKG_VERSION")),
    modifiers(&SecurityAddon),
    security(("bearer" = [])),
    paths(playback::doc_stream_master, playback::doc_stream_file),
    components(schemas(
        ServerEvent,
        reel_core::RequestState,
        error::ErrorBody,
        watch::RoomClientMessage,
        watch::RoomServerMessage
    ))
)]
struct ApiDoc;

/// Registers the `bearer` security scheme.
struct SecurityAddon;

impl utoipa::Modify for SecurityAddon {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        use utoipa::openapi::security::{HttpAuthScheme, HttpBuilder, SecurityScheme};
        let c = openapi.components.get_or_insert_with(Default::default);
        c.add_security_scheme(
            "bearer",
            SecurityScheme::Http(
                HttpBuilder::new()
                    .scheme(HttpAuthScheme::Bearer)
                    .description(Some(
                        "Opaque session token from /auth/login. Media endpoints (direct, stream, \
                         subs, images) also accept a signed URL (`exp`, `u`, `sig` query).",
                    ))
                    .build(),
            ),
        );
    }
}

/// Health response.
#[derive(Serialize, ToSchema)]
pub struct Health {
    pub status: String,
    /// Server version (signed-in callers only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// Git commit the server was built from (short SHA), when known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git_sha: Option<String>,
    /// Build timestamp (UTC, RFC 3339), when known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub build_date: Option<String>,
}

/// Build metadata set by the image (`REEL_GIT_SHA`, `REEL_BUILD_DATE` env vars in the runtime
/// layer, so a new commit doesn't invalidate the cached Rust build).
fn build_info(var: &str) -> Option<String> {
    std::env::var(var)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

/// Liveness check. Anyone gets `{status}`; signed-in callers also see version, git SHA and build
/// date (so an unauthenticated scanner learns nothing about the build).
#[utoipa::path(get, path = "/health", security(()), responses((status = 200, body = Health)))]
pub async fn health(State(st): State<AppState>, headers: HeaderMap) -> Json<Health> {
    let signed_in = match auth::bearer(&headers) {
        Some(t) => st.auth.authenticate(t).await.is_ok(),
        None => false,
    };
    if !signed_in {
        return Json(Health {
            status: "ok".into(),
            version: None,
            git_sha: None,
            build_date: None,
        });
    }
    Json(Health {
        status: "ok".into(),
        version: Some(env!("CARGO_PKG_VERSION").into()),
        git_sha: build_info("REEL_GIT_SHA").map(|s| s.chars().take(12).collect()),
        build_date: build_info("REEL_BUILD_DATE"),
    })
}

#[derive(serde::Deserialize, utoipa::IntoParams)]
pub struct EventsQuery {
    /// Single-use ticket from `POST /auth/ws-ticket` (preferred; browsers cannot set headers on
    /// WebSocket upgrades).
    pub ticket: Option<String>,
}

/// WebSocket stream of [`ServerEvent`]s as JSON text frames. Authenticate with `?ticket=` (from
/// `POST /auth/ws-ticket`) or `Authorization: Bearer`. The session token is never accepted in the
/// URL (`?token=` was removed in #28: URLs end up in proxy and edge logs). The socket is
/// closed when the session is revoked or the user disabled; at most 8 sockets per user. `request_progress` is delivered to the requester (and
/// admins); `scan_progress` to admins only.
#[utoipa::path(
    get,
    path = "/events",
    params(EventsQuery),
    responses(
        (status = 101, description = "WebSocket upgrade; frames are JSON ServerEvent"),
        (status = 401, body = error::ErrorBody),
        (status = 429, description = "Too many open sockets", body = error::ErrorBody)
    )
)]
pub async fn events(
    ws: WebSocketUpgrade,
    State(st): State<AppState>,
    auth::Peer(peer): auth::Peer,
    headers: HeaderMap,
    Query(q): Query<EventsQuery>,
) -> Result<Response, error::ApiError> {
    let unauthorized = || error::ApiError::Unauthorized("authentication required".into());
    let (mut user, session_id) = if let Some(t) = q.ticket.as_deref() {
        let (uid, sid) = st.ws.redeem(t).ok_or_else(unauthorized)?;
        let user = st
            .auth
            .get_user(uid)
            .await?
            .filter(|u| !u.disabled)
            .ok_or_else(unauthorized)?;
        if !st.auth.session_valid(sid, uid).await {
            return Err(unauthorized());
        }
        (user, sid)
    } else {
        let token = auth::bearer(&headers).ok_or_else(unauthorized)?;
        let (user, s) = st.auth.authenticate(token).await?;
        (user, s.id)
    };
    // judged where the socket connects: a ticket issued on the LAN carries no powers elsewhere
    st.grant_admin_powers(&mut user, peer, &headers).await?;
    let slot = st.ws.acquire(user.id).ok_or_else(|| {
        error::ApiError::TooManyRequests("too many open event streams for this account".into())
    })?;
    let rx = st.events.subscribe();
    Ok(ws.on_upgrade(move |socket| async move {
        forward_events(socket, rx, st, user, session_id).await;
        drop(slot);
    }))
}

/// May `user` see `ev`?
async fn event_visible(
    st: &AppState,
    user: &User,
    owners: &mut std::collections::HashMap<i64, Option<i64>>,
    ev: &ServerEvent,
) -> bool {
    // an invite is for the invited user only, admins included
    if let ServerEvent::WatchInvite { user_id, .. } = ev {
        return *user_id == user.id;
    }
    if user.is_admin() {
        return true;
    }
    match ev {
        ServerEvent::WatchInvite { .. } => false,
        ServerEvent::ScanProgress { .. } => false,
        ServerEvent::RequestProgress { request_id, .. } => {
            let owner = match owners.get(request_id) {
                Some(o) => *o,
                None => {
                    let o: Option<i64> =
                        sqlx::query_scalar("SELECT user_id FROM requests WHERE id = ?")
                            .bind(request_id)
                            .fetch_optional(&st.db)
                            .await
                            .ok()
                            .flatten();
                    owners.insert(*request_id, o);
                    o
                }
            };
            owner == Some(user.id)
        }
    }
}

async fn forward_events(
    mut socket: WebSocket,
    mut rx: broadcast::Receiver<ServerEvent>,
    st: AppState,
    user: User,
    session_id: i64,
) {
    let mut owners = std::collections::HashMap::new();
    // Download activity of all Arr queues is pushed as `{"type":"downloads","items":[…]}`: every
    // 2 s while something is active, otherwise only a cheap check every 10 s. The snapshot is
    // cached by the service, so any number of sockets cost the Arrs one poll per 2 s.
    let mut dl_tick = tokio::time::interval(Duration::from_secs(2));
    dl_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let (mut dl_active, mut dl_idle, mut dl_last) = (false, 0u32, String::from("[]"));
    // revoked / disabled accounts lose their socket within half a minute
    let mut alive_tick =
        tokio::time::interval(Duration::from_secs(st.config.ws_recheck_secs.max(1)));
    alive_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    alive_tick.tick().await;
    // #81: an idle socket sent nothing for minutes, so proxies, NAT and Tailscale paths could drop
    // it silently and neither side noticed. A WebSocket ping (`ws_ping_secs`, 25 s) keeps the path
    // warm, and a failed send ends the loop so the slot is freed; browsers answer pings themselves.
    let mut ping_tick = tokio::time::interval(Duration::from_secs(st.config.ws_ping_secs.max(1)));
    ping_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    ping_tick.tick().await;
    loop {
        tokio::select! {
            _ = ping_tick.tick() => {
                if socket.send(Message::Ping(Default::default())).await.is_err() {
                    break;
                }
            }
            _ = alive_tick.tick() => {
                if !st.auth.session_valid(session_id, user.id).await {
                    let _ = socket.send(Message::Close(None)).await;
                    return;
                }
            }
            _ = dl_tick.tick() => {
                if !dl_active {
                    dl_idle += 1;
                    if dl_idle % 5 != 1 {
                        continue;
                    }
                }
                let Ok(items) = st.requests.downloads().await else { continue };
                let dtos = extras::downloads_for(&st, &user, session_id, &items).await;
                dl_active = !dtos.is_empty();
                let Ok(items_json) = serde_json::to_string(&dtos) else { continue };
                if items_json != dl_last {
                    let text = format!("{{\"type\":\"downloads\",\"items\":{items_json}}}");
                    dl_last = items_json;
                    if socket.send(Message::text(text)).await.is_err() {
                        break;
                    }
                }
            },
            ev = rx.recv() => match ev {
                Ok(ev) => {
                    if !event_visible(&st, &user, &mut owners, &ev).await {
                        continue;
                    }
                    let Ok(text) = serde_json::to_string(&ev) else { continue };
                    if socket.send(Message::text(text)).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            },
            msg = socket.recv() => match msg {
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
        }
    }
}

fn api_router() -> OpenApiRouter<AppState> {
    OpenApiRouter::with_openapi(ApiDoc::openapi())
        .routes(routes!(health))
        .routes(routes!(events))
        .routes(routes!(watch::create_room, watch::list_rooms))
        .routes(routes!(watch::get_room, watch::patch_room, watch::end_room))
        .routes(routes!(watch::join_room))
        .routes(routes!(watch::invite))
        .routes(routes!(watch::kick))
        .routes(routes!(watch::leave_room))
        .routes(routes!(watch::room_ticket))
        .routes(routes!(watch::room_socket))
        .routes(routes!(watch::invitable))
        .routes(routes!(auth::setup_status, auth::setup))
        .routes(routes!(auth::login))
        .routes(routes!(auth::logout))
        .routes(routes!(auth::me))
        .routes(routes!(auth::my_sessions))
        .routes(routes!(auth::revoke_my_session))
        .routes(routes!(auth::change_password))
        .routes(routes!(device_link::device_start))
        .routes(routes!(device_link::device_poll))
        .routes(routes!(device_link::link_lookup))
        .routes(routes!(device_link::link_approve))
        .routes(routes!(device_link::link_deny))
        .routes(routes!(oidc::public_providers))
        .routes(routes!(oidc::login_options))
        .routes(routes!(oidc::start))
        .routes(routes!(oidc::callback))
        .routes(routes!(oidc::exchange))
        .routes(routes!(oidc::my_identities))
        .routes(routes!(oidc::link_start))
        .routes(routes!(oidc::link_complete))
        .routes(routes!(oidc::unlink))
        .routes(routes!(oidc::admin_list, oidc::admin_create))
        .routes(routes!(oidc::admin_patch, oidc::admin_delete))
        .routes(routes!(mfa::login_mfa))
        .routes(routes!(mfa::login_mfa_passkey))
        .routes(routes!(mfa::login_passkey))
        .routes(routes!(mfa::security))
        .routes(routes!(mfa::totp_start))
        .routes(routes!(mfa::totp_confirm))
        .routes(routes!(mfa::totp_remove))
        .routes(routes!(mfa::new_recovery_codes))
        .routes(routes!(mfa::passkey_start))
        .routes(routes!(mfa::passkey_finish))
        .routes(routes!(mfa::passkey_rename))
        .routes(routes!(mfa::passkey_remove))
        .routes(routes!(mfa::admin_reset_second_factor))
        .routes(routes!(auth::invite_info))
        .routes(routes!(auth::accept_invite))
        .routes(routes!(auth::list_users, auth::create_user))
        .routes(routes!(auth::get_user, auth::patch_user, auth::delete_user))
        .routes(routes!(auth::revoke_user_sessions))
        .routes(routes!(auth::list_invites, auth::create_invite))
        .routes(routes!(auth::delete_invite))
        .routes(routes!(allowed_emails::list, allowed_emails::create))
        .routes(routes!(allowed_emails::patch, allowed_emails::remove))
        .routes(routes!(auth::audit_log))
        .routes(routes!(iptv::list_channels))
        .routes(routes!(iptv::list_groups))
        .routes(routes!(iptv::epg_grid))
        .routes(routes!(iptv::now_next))
        .routes(routes!(iptv::tune))
        .routes(routes!(iptv::add_favorite, iptv::remove_favorite))
        .routes(routes!(iptv::stop_session))
        .routes(routes!(iptv::keepalive_session))
        .routes(routes!(iptv::live_file))
        .routes(routes!(iptv::channel_logo))
        .routes(routes!(iptv::list_sources, iptv::create_source))
        .routes(routes!(iptv::test_new_source))
        .routes(routes!(
            iptv::get_source,
            iptv::update_source,
            iptv::delete_source
        ))
        .routes(routes!(iptv::refresh_source))
        .routes(routes!(iptv::refresh_source_epg))
        .routes(routes!(iptv::test_source))
        .routes(routes!(iptv::admin_channels))
        .routes(routes!(iptv::patch_channel))
        .routes(routes!(iptv::set_aliases))
        .routes(routes!(iptv::hub_status))
        .routes(routes!(iptv::admin_live_sessions))
        .routes(routes!(routes::list_libraries, routes::create_library))
        .routes(routes!(routes::scan_library))
        .routes(routes!(routes::library_items))
        .routes(routes!(routes::library_continue_watching))
        .routes(routes!(routes::get_item))
        .routes(routes!(routes::item_children))
        .routes(routes!(reports::item_reports, reports::create_report))
        .routes(routes!(reports::list_reports))
        .routes(routes!(reports::replace_report))
        .routes(routes!(reports::close_report))
        .routes(routes!(reports::fix_match))
        .routes(routes!(routes::home))
        .routes(routes!(feed::home_feed))
        .routes(routes!(feed::categories::categories))
        .routes(routes!(feed::categories::category_rows))
        .routes(routes!(feed::similar::similar_titles))
        .routes(routes!(routes::search))
        .routes(routes!(routes::image))
        .routes(routes!(routes::direct))
        .routes(routes!(
            skip_markers::get_settings,
            skip_markers::put_settings
        ))
        .routes(routes!(skip_markers::put_marker))
        .routes(routes!(episode_segments::put_episode_starts))
        .routes(routes!(playback::decide_playback))
        .routes(routes!(
            playback::playback_progress,
            playback::stop_playback
        ))
        .routes(routes!(playback::subtitle_vtt))
        .routes(routes!(playback::admin_sessions))
        .routes(routes!(playback::admin_kill_session))
        .routes(routes!(playback::admin_hwaccel))
        .routes(routes!(debug_reports::session_debug))
        .routes(routes!(debug_reports::save_debug_report))
        .routes(routes!(debug_reports::admin_debug_reports))
        .routes(routes!(debug_reports::admin_debug_report))
        .routes(routes!(trickplay::settings, trickplay::update_settings))
        .routes(routes!(trickplay::index))
        .routes(routes!(trickplay::sprite))
        .routes(routes!(playback::mark_played, playback::mark_unplayed))
        .routes(routes!(routes::image_tmdb))
        .routes(routes!(requests::discover_search))
        .routes(routes!(discover_lanes::discover_lanes))
        .routes(routes!(requests::discover_list))
        .routes(routes!(requests::discover_detail))
        .routes(routes!(requests::list_requests, requests::create_request))
        .routes(routes!(requests::active_requests))
        .routes(routes!(requests::approve_request))
        .routes(routes!(requests::decline_request))
        .routes(routes!(requests::retry_request))
        .routes(routes!(browse::list_genres))
        .routes(routes!(browse::browse_lanes))
        .routes(routes!(browse::pick))
        .routes(routes!(browse::search_all))
        .routes(routes!(vod::vod_categories))
        .routes(routes!(vod::vod_genres))
        .routes(routes!(vod::vod_movies))
        .routes(routes!(vod::vod_series))
        .routes(routes!(vod::vod_movie))
        .routes(routes!(vod::vod_series_detail))
        .routes(routes!(vod::vod_lanes))
        .routes(routes!(vod::continuation::vod_continuation))
        .routes(routes!(
            vod::watched::vod_mark_played,
            vod::watched::vod_mark_unplayed
        ))
        .routes(routes!(
            mylist::my_list,
            mylist::add_to_my_list,
            mylist::remove_from_my_list
        ))
        .routes(routes!(mylist::my_list_status))
        .routes(routes!(vod::vod_play))
        .routes(routes!(vod::vod_direct))
        .routes(routes!(vod::vod_subs))
        .routes(routes!(prefs::get_preferences, prefs::put_preferences))
        .routes(routes!(prefs::cast_url))
        .routes(routes!(ws::ws_ticket))
        .routes(routes!(cast::list_devices))
        .routes(routes!(cast::add_device))
        .routes(routes!(cast::play_on_device))
        .routes(routes!(cast::dlna_media))
        .routes(routes!(cast::get_session))
        .routes(routes!(cast::control))
        .routes(routes!(cast::set_volume))
        .routes(routes!(vod::vod_image_route))
        .routes(routes!(extras::get_person))
        .routes(routes!(extras::get_reviews))
        .routes(routes!(extras::list_downloads))
        .routes(routes!(requests::arr_webhook))
        .routes(routes!(
            requests::list_arr_servers,
            requests::create_arr_server
        ))
        .routes(routes!(
            requests::update_arr_server,
            requests::delete_arr_server
        ))
        .routes(routes!(requests::arr_profiles))
        .routes(routes!(
            requests::list_download_clients,
            requests::create_download_client
        ))
        .routes(routes!(requests::delete_download_client))
        .routes(routes!(
            requests::list_notifications,
            requests::create_notification
        ))
        .routes(routes!(requests::delete_notification))
        .routes(routes!(requests::test_notification))
}

/// The OpenAPI document (paths prefixed with `/api/v1`).
pub fn openapi() -> utoipa::openapi::OpenApi {
    let (_, mut api) = OpenApiRouter::<AppState>::with_openapi(ApiDoc::openapi())
        .nest("/api/v1", api_router())
        .split_for_parts();
    describe_responses(&mut api);
    api
}

/// OpenAPI 3.1 requires a `description` on every response, but utoipa 6 leaves it out when a
/// route doesn't give one (#499). Use the status's reason phrase ("OK", "Not Found") instead.
fn describe_responses(api: &mut utoipa::openapi::OpenApi) {
    use utoipa::openapi::RefOr;
    for item in api.paths.paths.values_mut() {
        let ops = [
            &mut item.get,
            &mut item.put,
            &mut item.post,
            &mut item.delete,
            &mut item.options,
            &mut item.head,
            &mut item.patch,
            &mut item.trace,
            &mut item.query,
        ];
        let ops = ops
            .into_iter()
            .flatten()
            .chain(item.additional_operations.values_mut());
        for op in ops {
            for (status, response) in op.responses.responses.iter_mut() {
                if let RefOr::T(r) = response
                    && r.description.is_empty()
                {
                    r.description = status
                        .parse::<u16>()
                        .ok()
                        .and_then(|s| axum::http::StatusCode::from_u16(s).ok())
                        .and_then(|s| s.canonical_reason())
                        .unwrap_or("Response")
                        .to_string();
                }
            }
        }
    }
}

/// Build the full application router.
pub fn app(state: AppState) -> Router {
    let (router, mut api) = OpenApiRouter::<AppState>::with_openapi(ApiDoc::openapi())
        .nest("/api/v1", api_router())
        .split_for_parts();
    describe_responses(&mut api);
    let spec = Arc::new(api);
    // TODO(auth): signed URLs for stream/direct/subs.
    let stream = reel_playback::router::stream_router(state.playback.clone()).layer(
        axum::middleware::from_fn_with_state(state.clone(), stream::stream_guard),
    );
    let cors = cors_layer(&state.config.cors_origins);
    let body_limit = state.config.max_body_bytes.max(1024);
    let router = match state.config.web_dir.clone() {
        Some(dir) => {
            let index: PathBuf = dir.join("index.html");
            let web = axum::Router::new()
                // Hashed bundles: a missing one is a real 404, not index.html with a 200, so a page
                // left open across a deploy fails cleanly and reloads (#347).
                .nest_service("/assets", ServeDir::new(dir.join("assets")))
                .fallback_service(ServeDir::new(dir).fallback(ServeFile::new(index)))
                .layer(axum::middleware::from_fn(web_cache_headers))
                .layer(axum::middleware::from_fn(api_not_found));
            router.fallback_service(web)
        }
        None => router,
    };
    router
        .route(
            "/api/v1/openapi.json",
            // the API description is for signed-in users only
            axum::routing::get(move |_u: auth::AuthUser| {
                let spec = spec.clone();
                async move { Json(spec) }
            }),
        )
        .with_state(state)
        .nest("/api/v1", stream)
        // spans carry the path only: query strings hold signatures, tokens and tickets
        .layer(
            TraceLayer::new_for_http().make_span_with(|req: &axum::http::Request<_>| {
                tracing::info_span!("request", method = %req.method(), path = %log_path(req.uri().path()))
            }),
        )
        .layer(playlist_compression())
        .layer(RequestBodyLimitLayer::new(body_limit))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ))
        .layer(tower::util::option_layer(cors))
        .layer(axum::middleware::from_fn(media_cors))
}

/// The request path as logged: path segments that are secrets themselves (an invite code) are
/// masked, because the default filter logs every request at debug (#128).
pub fn log_path(path: &str) -> std::borrow::Cow<'_, str> {
    const SECRET_AFTER: &[&str] = &["/auth/invite/"];
    for prefix in SECRET_AFTER {
        if let Some(i) = path.find(prefix) {
            let start = i + prefix.len();
            let end = path[start..].find('/').map_or(path.len(), |j| start + j);
            if end > start {
                return format!("{}***{}", &path[..start], &path[end..]).into();
            }
        }
    }
    path.into()
}

/// gzip/br for HLS playlists only (#112): a VOD media playlist has one line per 4 s segment
/// (175–260 KB for a film) and compresses ~30–60×, and hls.js must fetch all of it before the
/// first segment. Scoped by the response `Content-Type`, so it covers every playlist route
/// (session master/media, live, upstream proxy) while segments, direct play and other media bodies
/// (already compressed, often ranged) pass through untouched with their `Content-Length` and
/// `Accept-Ranges`.
///
/// A JSON response opts in with the [`CompressJson`] extension: the Home feed (#175) is ~4× smaller
/// gzipped and has a 60 KB budget for TVs on Wi-Fi.
fn playlist_compression() -> CompressionLayer<impl Predicate> {
    CompressionLayer::new()
        .no_deflate()
        .no_zstd()
        .compress_when(SizeAbove::default().and(is_playlist_response))
}

/// Response extension: compress this JSON body like a playlist (see [`playlist_compression`]).
#[derive(Debug, Clone, Copy)]
pub(crate) struct CompressJson;

fn is_playlist_response(
    _: axum::http::StatusCode,
    _: axum::http::Version,
    h: &HeaderMap,
    ext: &axum::http::Extensions,
) -> bool {
    if ext.get::<CompressJson>().is_some() {
        return true;
    }
    h.get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| {
            let ct = ct.to_ascii_lowercase();
            // application/vnd.apple.mpegurl, application/x-mpegurl, audio/mpegurl
            ct.contains("mpegurl")
        })
        .unwrap_or(false)
}

/// Signed media routes answer cross-origin requests from anywhere (Chromecast receivers, hls.js on
/// another origin): the URL's signature is the authorization, nothing ambient is exposed.
fn is_media_path(p: &str) -> bool {
    let p = p.strip_prefix("/api/v1").unwrap_or(p);
    [
        "/stream/",
        "/direct/",
        "/subs/",
        "/vod/direct/",
        "/vod/subs/",
        "/vod/images/",
        "/iptv/live/",
        "/iptv/logo/",
        "/images/",
    ]
    .iter()
    .any(|pre| p.starts_with(pre))
}

async fn media_cors(req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let media = is_media_path(req.uri().path());
    if media && req.method() == Method::OPTIONS {
        return Response::builder()
            .status(axum::http::StatusCode::NO_CONTENT)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
            .header(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                "Range, Content-Type, Accept",
            )
            .header(header::ACCESS_CONTROL_MAX_AGE, "86400")
            .body(axum::body::Body::empty())
            .unwrap_or_default();
    }
    let mut res = next.run(req).await;
    if media
        && !res
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN)
    {
        let h = res.headers_mut();
        h.insert(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
        );
        h.insert(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            HeaderValue::from_static("Content-Range, Accept-Ranges, Content-Length, Content-Type"),
        );
    }
    res
}

/// An unknown `/api/...` path is a JSON 404, not the web app's `index.html` with a 200 (#128):
/// clients and scanners shouldn't mistake a missing endpoint for a working one.
async fn api_not_found(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let p = req.uri().path();
    if p == "/api" || p.starts_with("/api/") {
        return axum::response::IntoResponse::into_response(error::ApiError::NotFound);
    }
    next.run(req).await
}

/// Same-origin by default; with `cors_origins` set, those origins may call the API.
/// Cache policy for the bundled web client: Vite's hashed `/assets/*` are immutable; everything else
/// (index.html and the SPA fallback for deep links) must be revalidated so a deploy is picked up
/// immediately instead of a stale index.html pointing at assets that no longer exist.
async fn web_cache_headers(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let immutable = req.uri().path().starts_with("/assets/");
    let mut res = next.run(req).await;
    if res.status().is_success() && !res.headers().contains_key(header::CACHE_CONTROL) {
        let v = if immutable {
            "public, max-age=31536000, immutable"
        } else {
            "no-cache"
        };
        res.headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static(v));
    }
    res
}

fn cors_layer(origins: &[String]) -> Option<CorsLayer> {
    let list: Vec<HeaderValue> = origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o.trim_end_matches('/')).ok())
        .collect();
    (!list.is_empty()).then(|| {
        CorsLayer::new()
            .allow_origin(AllowOrigin::list(list))
            .allow_methods([
                Method::GET,
                Method::POST,
                Method::PUT,
                Method::PATCH,
                Method::DELETE,
            ])
            .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::RANGE])
            .expose_headers([
                header::CONTENT_RANGE,
                header::ACCEPT_RANGES,
                header::RETRY_AFTER,
            ])
            .max_age(Duration::from_secs(600))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[test]
    fn every_response_in_the_openapi_document_has_a_description() {
        // OpenAPI 3.1 requires it; utoipa 6 leaves it out when a route gives none (#499).
        let doc = serde_json::to_value(openapi()).unwrap();
        let mut checked = 0;
        for (path, item) in doc["paths"].as_object().unwrap() {
            for (method, op) in item.as_object().unwrap() {
                let Some(responses) = op.get("responses").and_then(|r| r.as_object()) else {
                    continue;
                };
                for (status, r) in responses {
                    let d = r["description"].as_str().unwrap_or("");
                    assert!(!d.is_empty(), "{method} {path} {status} has no description");
                    checked += 1;
                }
            }
        }
        assert!(checked > 100, "only {checked} responses checked");
    }

    #[test]
    fn logged_paths_hide_invite_codes() {
        assert_eq!(
            log_path("/api/v1/auth/invite/S3cr3tC0de"),
            "/api/v1/auth/invite/***"
        );
        assert_eq!(
            log_path("/api/v1/auth/invite/S3cr3tC0de/accept"),
            "/api/v1/auth/invite/***/accept"
        );
        assert_eq!(log_path("/api/v1/items/12"), "/api/v1/items/12");
        assert_eq!(log_path("/api/v1/admin/invites"), "/api/v1/admin/invites");
    }

    #[tokio::test]
    async fn health_ok() {
        let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
        let dir = std::env::temp_dir().join(format!("reel-health-{}", std::process::id()));
        let cfg = reel_core::Config {
            data_dir: dir.clone(),
            ..Default::default()
        };
        let app = app(AppState::new(db, cfg));
        let res = app
            .oneshot(Request::get("/api/v1/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), 200);
        let body = res.into_body().collect().await.unwrap().to_bytes();
        let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v["status"], "ok");
        // anonymous callers learn nothing about the build
        assert!(v.get("version").is_none());
        assert!(v.get("git_sha").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn unknown_api_paths_are_404_not_the_web_app() {
        let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
        let dir = std::env::temp_dir().join(format!("reel-spa-{}", std::process::id()));
        let web = dir.join("web");
        std::fs::create_dir_all(&web).unwrap();
        std::fs::write(web.join("index.html"), "<!doctype html>reel").unwrap();
        std::fs::create_dir_all(web.join("assets")).unwrap();
        std::fs::write(web.join("assets/index-new.js"), "export{}").unwrap();
        let cfg = reel_core::Config {
            data_dir: dir.clone(),
            web_dir: Some(web),
            ..Default::default()
        };
        let app = app(AppState::new(db, cfg));
        let call = |uri: &'static str| {
            let app = app.clone();
            async move {
                let res = app
                    .oneshot(Request::get(uri).body(Body::empty()).unwrap())
                    .await
                    .unwrap();
                let status = res.status();
                let body = res.into_body().collect().await.unwrap().to_bytes();
                (status, String::from_utf8_lossy(&body).into_owned())
            }
        };
        for uri in ["/api/v1/no-such-endpoint", "/api/v2/items", "/api"] {
            let (s, body) = call(uri).await;
            assert_eq!(s, 404, "{uri}");
            assert!(body.contains("\"error\""), "{uri}: {body}");
        }
        // deep links of the web app still get index.html
        for uri in ["/", "/movies/12", "/apiary"] {
            let (s, body) = call(uri).await;
            assert_eq!(s, 200, "{uri}");
            assert!(body.contains("reel"), "{uri}: {body}");
        }
        // a current bundle is served; one from an older build is a 404, not index.html (#347)
        let (s, body) = call("/assets/index-new.js").await;
        assert_eq!((s.as_u16(), body.as_str()), (200, "export{}"));
        let (s, body) = call("/assets/VodMovie-old.js").await;
        assert_eq!(s, 404);
        assert!(!body.contains("reel"), "{body}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn arr_error_pages_stay_in_the_log() {
        let e: error::ApiError = reel_requests::Error::Remote {
            status: 500,
            body: "System.Exception at /opt/radarr/Radarr.dll, ApiKey=abc".into(),
        }
        .into();
        match e {
            error::ApiError::Status(code, msg) => {
                assert_eq!(code, 502);
                assert!(msg.contains("HTTP 500"), "{msg}");
                assert!(
                    !msg.contains("radarr/Radarr.dll") && !msg.contains("ApiKey"),
                    "{msg}"
                );
            }
            _ => panic!("unexpected mapping"),
        }
    }

    #[test]
    fn only_playlist_content_types_are_compressed() {
        let check = |ct: &str| {
            let mut h = HeaderMap::new();
            h.insert(header::CONTENT_TYPE, HeaderValue::from_str(ct).unwrap());
            is_playlist_response(
                axum::http::StatusCode::OK,
                axum::http::Version::HTTP_11,
                &h,
                &axum::http::Extensions::new(),
            )
        };
        for ct in [
            "application/vnd.apple.mpegurl",
            "application/x-mpegURL",
            "audio/mpegurl",
            "application/vnd.apple.mpegurl; charset=utf-8",
        ] {
            assert!(check(ct), "{ct}");
        }
        for ct in [
            "video/mp4",
            "video/mp2t",
            "video/x-matroska",
            "text/vtt",
            "application/json",
            "image/jpeg",
        ] {
            assert!(!check(ct), "{ct}");
        }
        assert!(!is_playlist_response(
            axum::http::StatusCode::OK,
            axum::http::Version::HTTP_11,
            &HeaderMap::new(),
            &axum::http::Extensions::new(),
        ));
    }
}
