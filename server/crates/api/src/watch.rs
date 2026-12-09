//! Watch together (#376, #386): the rooms API, the room socket, invites, limits and audit.
//!
//! Every member keeps their own playback session (their own `decide`); a room only keeps the
//! shared clock. The rules live in the pure state machine `reel_playback::room` (A121); this
//! module adds the registry (`WatchHub`, in memory: a restart ends every room), ids and codes,
//! access checks, rate limits, the socket and the fan-out (A122).
//!
//! Room socket (`/watch/rooms/{id}/socket?ticket=…`, JSON text frames, `t` is the type):
//! client → server `ping{c}`, `play`, `pause`, `seek{pos}`, `skip{pos,kind}`, `next`,
//! `play_without`, `status{pos,buffering,ready}`, `leave`; server → client `hello`, `pong{c,s}`,
//! `state{room}`, `members{members}`, `activity{entry}`, `ended{reason}`
//! ([`RoomClientMessage`], [`RoomServerMessage`]; design doc §4.3).

use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use axum::{
    Json,
    extract::{
        Path, Query, State, WebSocketUpgrade,
        ws::{CloseFrame, Message, WebSocket},
    },
    http::StatusCode,
    response::Response,
};
use reel_auth::User;
use reel_core::ServerEvent;
use reel_playback::room::{
    Activity, Change, Command, MemberId, MemberView, NewMember, NewRoom, PlayState, Room,
    RoomError, RoomView, SkipKind,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::broadcast;
use utoipa::{IntoParams, ToSchema};

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult, ErrorBody},
};

/// Rooms on the server at once.
pub const MAX_ROOMS: usize = 50;
/// Rooms with people in them one user may host at once. Empty rooms don't count, and creating a
/// room ends the host's own empty rooms (#418, A136).
pub const MAX_ROOMS_PER_HOST: usize = 2;
/// Join attempts by code per user per minute.
pub const CODE_JOINS_PER_MINUTE: usize = 10;
/// Messages per member per second; the rest are dropped.
pub const MESSAGES_PER_SECOND: usize = 10;
/// Reactions per member in any [`REACTION_WINDOW`]; the rest are dropped (#524).
pub const REACTIONS_PER_WINDOW: usize = 5;
pub const REACTION_WINDOW: Duration = Duration::from_secs(2);
/// An invite is good for this long (or until the room ends).
pub const INVITE_TTL_MS: i64 = 30 * 60_000;
/// People invited in one call.
const MAX_INVITES_PER_CALL: usize = 20;
/// How often a room's timers run.
const TICK: Duration = Duration::from_millis(250);
/// `members` messages are sent at most this often.
const MEMBERS_EVERY_MS: i64 = 1_000;
/// The largest frame a client may send.
const MAX_FRAME: usize = 4 * 1024;
/// Room codes: no look-alikes (no I, L, O, 0, 1).
const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LEN: usize = 6;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

fn random_bytes<const N: usize>() -> [u8; N] {
    use rand::TryRng;
    let mut b = [0u8; N];
    rand::rngs::SysRng
        .try_fill_bytes(&mut b)
        .expect("OS random number generator");
    b
}

/// 128-bit random room id (hex).
fn new_room_id() -> String {
    random_bytes::<16>()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn new_member_id() -> MemberId {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    URL_SAFE_NO_PAD.encode(random_bytes::<9>())
}

fn new_code() -> String {
    use rand::RngExt;
    let mut rng = rand::rand_core::UnwrapErr(rand::rngs::SysRng);
    (0..CODE_LEN)
        .map(|_| CODE_ALPHABET[rng.random_range(0..CODE_ALPHABET.len())] as char)
        .collect()
}

/// `k7q-4md` → `K7Q4MD`.
fn normalize_code(code: &str) -> String {
    code.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

// ───────────────────────── socket messages ─────────────────────────

/// Why the room ended for a member.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum EndReason {
    /// The host removed this member.
    Kicked,
    /// The room closed: everyone left, or the people who dropped off didn't come back within
    /// 5 minutes.
    Closed,
    /// The member lost access to the title, their account was disabled or their session revoked.
    Access,
    /// The server is restarting; rooms live in memory.
    Restart,
}

/// Messages a client sends on the room socket.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum RoomClientMessage {
    /// Clock offset probe; `c` is the client's clock in ms, echoed in `pong`.
    Ping {
        c: f64,
    },
    Play,
    Pause,
    Seek {
        pos: f64,
    },
    Skip {
        pos: f64,
        kind: SkipKind,
    },
    /// The room moves to the next episode.
    Next,
    /// Ends a wait; the waited-for members catch up by themselves.
    PlayWithout,
    /// Every 2 s or on change.
    Status {
        pos: f64,
        buffering: bool,
        ready: bool,
    },
    /// This connection leaves on purpose (Leave room, or closing the player) before it closes the
    /// socket. A socket that closes without it counts as dropped: the room waits 5 minutes for it.
    Leave,
    /// An emoji for everyone in the room, the sender included (#524). Not stored.
    React {
        e: Reaction,
    },
}

/// The emoji a member can send (#524). An unknown one makes the frame invalid, so it is ignored.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum Reaction {
    Heart,
    Laugh,
    ThumbsUp,
    Fire,
    Party,
    Wow,
    Shock,
    Sad,
    Angry,
}

/// Messages the server sends on the room socket.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum RoomServerMessage {
    /// Once after connecting.
    Hello {
        you: String,
        room: RoomView,
        members: Vec<MemberView>,
        activity: Vec<Activity>,
    },
    Pong {
        c: f64,
        /// Server clock in ms.
        s: i64,
    },
    /// On every change of the room (compare `rev`).
    State {
        room: RoomView,
    },
    /// Members' status, position or device changed (at most about once a second).
    Members {
        members: Vec<MemberView>,
    },
    Activity {
        entry: Activity,
    },
    /// A member's reaction (#524), to everyone in the room, the sender included.
    Reaction {
        /// The sender's member id.
        from: String,
        name: String,
        e: Reaction,
    },
    /// The room ended for this member; the socket closes after it.
    Ended {
        reason: EndReason,
    },
}

impl RoomServerMessage {
    fn text(&self) -> Arc<str> {
        serde_json::to_string(self).unwrap_or_default().into()
    }
}

/// What a room sends to its members' sockets.
#[derive(Debug, Clone)]
enum Out {
    /// A frame for everyone.
    All(Arc<str>),
    /// These members' sockets end (`None`: everyone's), with `ended{reason}` first when given.
    End {
        members: Option<Vec<MemberId>>,
        reason: Option<EndReason>,
    },
}

// ───────────────────────── registry ─────────────────────────

/// Rooms in memory, the code-join limiter.
#[derive(Default)]
pub struct WatchHub {
    rooms: Mutex<HashMap<String, Arc<RoomCell>>>,
    code_joins: Mutex<HashMap<i64, VecDeque<Instant>>>,
}

pub struct RoomCell {
    live: Mutex<Live>,
    tx: broadcast::Sender<Out>,
}

struct Live {
    room: Room,
    /// Shown in invites ("Dark · S1:E2 · Lies").
    title: String,
    /// Users who joined through the API: they may get socket tickets.
    admitted: HashSet<i64>,
    /// Invited users and when their invite expires (server ms).
    invites: HashMap<i64, i64>,
    members_dirty: bool,
    members_sent_ms: i64,
    ended: bool,
}

impl RoomCell {
    fn lock(&self) -> MutexGuard<'_, Live> {
        self.live.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Sends what `change` changed. Called with the room locked, so frames go out in `rev` order.
    fn publish(&self, live: &mut Live, change: Change, now: i64) {
        if change.state {
            let _ = self.tx.send(Out::All(
                RoomServerMessage::State {
                    room: live.room.view(),
                }
                .text(),
            ));
        }
        for entry in change.activity {
            let _ = self
                .tx
                .send(Out::All(RoomServerMessage::Activity { entry }.text()));
        }
        if change.members {
            live.members_dirty = true;
        }
        self.flush_members(live, now);
    }

    fn flush_members(&self, live: &mut Live, now: i64) {
        if live.members_dirty && now - live.members_sent_ms >= MEMBERS_EVERY_MS {
            live.members_dirty = false;
            live.members_sent_ms = now;
            let _ = self.tx.send(Out::All(
                RoomServerMessage::Members {
                    members: live.room.members_view(now),
                }
                .text(),
            ));
        }
    }

    fn end(&self, members: Option<Vec<MemberId>>, reason: Option<EndReason>) {
        let _ = self.tx.send(Out::End { members, reason });
    }
}

impl WatchHub {
    fn room(&self, id: &str) -> Option<Arc<RoomCell>> {
        self.rooms
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
    }

    fn by_code(&self, code: &str) -> Option<Arc<RoomCell>> {
        let rooms = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        rooms
            .values()
            .find(|c| c.lock().room.code() == code)
            .cloned()
    }

    /// Records a join attempt by code; `false` past the per-minute limit.
    fn code_join_allowed(&self, user: i64) -> bool {
        let mut m = self.code_joins.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        m.retain(|_, q| {
            while q
                .front()
                .is_some_and(|t| now.duration_since(*t) >= Duration::from_secs(60))
            {
                q.pop_front();
            }
            !q.is_empty()
        });
        let q = m.entry(user).or_default();
        if q.len() >= CODE_JOINS_PER_MINUTE {
            return false;
        }
        q.push_back(now);
        true
    }

    /// Rooms open now.
    pub fn room_count(&self) -> usize {
        self.rooms.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// Server shutdown: every member hears `ended{restart}`.
    pub fn shutdown(&self) {
        let rooms: Vec<Arc<RoomCell>> = self
            .rooms
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .drain()
            .map(|(_, c)| c)
            .collect();
        for cell in rooms {
            cell.lock().ended = true;
            cell.end(None, Some(EndReason::Restart));
        }
    }

    fn remove(&self, id: &str) {
        self.rooms
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id);
    }
}

/// The 429 when the host already has [`MAX_ROOMS_PER_HOST`] rooms with people in them: what to do.
fn too_many_rooms_text() -> String {
    format!(
        "You're already hosting {MAX_ROOMS_PER_HOST} watch-together rooms with people in them. \
         Leave or end one of them on the Rooms page (My Reel, then Watch together), then start \
         this one."
    )
}

fn room_err(e: RoomError) -> ApiError {
    match e {
        RoomError::Full => ApiError::Status(StatusCode::CONFLICT, "the room is full".into()),
        RoomError::NotHost => ApiError::Forbidden("only the host can do that".into()),
        RoomError::KickSelf => ApiError::BadRequest("the host can't remove themselves".into()),
        RoomError::Kicked => ApiError::Forbidden("you were removed from this room".into()),
        RoomError::NoSuchUser | RoomError::NotMember => ApiError::NotFound,
        RoomError::BadPosition => ApiError::BadRequest("position must be a number".into()),
        RoomError::DuplicateMember => ApiError::Internal("member id clash".into()),
    }
}

// ───────────────────────── library lookups ─────────────────────────

/// The display title of an item: a film's title, or "Show · S1:E2 · Episode".
async fn title_of(st: &AppState, item_id: i64) -> String {
    type Row = (String, String, Option<i64>, Option<i64>, Option<String>);
    let row: Option<Row> = sqlx::query_as(
        "SELECT i.kind, i.title, i.season_no, i.episode_no, sh.title FROM media_items i \
         LEFT JOIN media_items se ON se.id = i.parent_id \
         LEFT JOIN media_items sh ON sh.id = se.parent_id WHERE i.id = ?",
    )
    .bind(item_id)
    .fetch_optional(&st.db)
    .await
    .ok()
    .flatten();
    match row {
        Some((kind, title, Some(s), Some(e), Some(show))) if kind == "episode" => {
            format!("{show} · S{s}:E{e} · {title}")
        }
        Some((_, title, ..)) => title,
        None => String::new(),
    }
}

/// The item a room plays for `file_id`: the file's own item, or `item_id` when the file is linked
/// to it (an episode of a multi-episode file, as in decide).
async fn room_item(
    st: &AppState,
    user: &User,
    file_id: i64,
    item_id: Option<i64>,
) -> ApiResult<i64> {
    let primary = st.require_file(user, file_id).await?;
    match item_id {
        None => Ok(primary),
        Some(i) if i == primary => Ok(i),
        Some(i) => {
            let linked: Option<i64> = sqlx::query_scalar(
                "SELECT 1 FROM media_file_links WHERE file_id = ? AND item_id = ?",
            )
            .bind(file_id)
            .bind(i)
            .fetch_optional(&st.db)
            .await?;
            linked
                .map(|_| i)
                .ok_or_else(|| ApiError::BadRequest("item_id is not part of this file".into()))
        }
    }
}

/// The episode after `item_id` (same show, next by season and episode) with a file: `(item, file,
/// start_s)`. `start_s` is the episode's start in a multi-episode file, else 0.
async fn next_episode(st: &AppState, item_id: i64) -> ApiResult<Option<(i64, i64, f64)>> {
    let next: Option<i64> = sqlx::query_scalar(
        "SELECT e.id FROM media_items cur \
         JOIN media_items cs ON cs.id = cur.parent_id \
         JOIN media_items s ON s.parent_id = cs.parent_id AND s.kind = 'season' \
         JOIN media_items e ON e.parent_id = s.id AND e.kind = 'episode' \
         WHERE cur.id = ?1 AND cur.kind = 'episode' \
           AND (COALESCE(s.season_no, e.season_no, 0), COALESCE(e.episode_no, 0)) > \
               (COALESCE(cs.season_no, cur.season_no, 0), COALESCE(cur.episode_no, 0)) \
           AND (EXISTS (SELECT 1 FROM media_files f WHERE f.item_id = e.id) \
                OR EXISTS (SELECT 1 FROM media_file_links l WHERE l.item_id = e.id)) \
         ORDER BY COALESCE(s.season_no, e.season_no, 0), COALESCE(e.episode_no, 0), e.id LIMIT 1",
    )
    .bind(item_id)
    .fetch_optional(&st.db)
    .await?;
    let Some(next) = next else { return Ok(None) };
    let own: Option<i64> =
        sqlx::query_scalar("SELECT id FROM media_files WHERE item_id = ? ORDER BY id LIMIT 1")
            .bind(next)
            .fetch_optional(&st.db)
            .await?;
    if let Some(file) = own {
        return Ok(Some((next, file, 0.0)));
    }
    let Some(file): Option<i64> = sqlx::query_scalar(
        "SELECT file_id FROM media_file_links WHERE item_id = ? ORDER BY file_id LIMIT 1",
    )
    .bind(next)
    .fetch_optional(&st.db)
    .await?
    else {
        return Ok(None);
    };
    let start = crate::episode_segments::ensure(st, file)
        .await?
        .into_iter()
        .find(|s| s.item_id == next)
        .map(|s| s.start_s)
        .unwrap_or(0.0);
    Ok(Some((next, file, start)))
}

/// Does this (freshly loaded) user still have the account, the session and the title?
async fn still_allowed(st: &AppState, user_id: i64, session_id: i64, file_id: i64) -> bool {
    if !st.auth.session_valid(session_id, user_id).await {
        return false;
    }
    match st.auth.get_user(user_id).await {
        Ok(Some(u)) if !u.disabled => st.require_file(&u, file_id).await.is_ok(),
        _ => false,
    }
}

async fn device_name(st: &AppState, user_id: i64, session_id: i64) -> String {
    st.auth
        .list_sessions(user_id)
        .await
        .ok()
        .and_then(|v| v.into_iter().find(|s| s.id == session_id))
        .and_then(|s| s.device_name.or(s.client))
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.chars().take(60).collect())
        .unwrap_or_else(|| "Device".into())
}

// ───────────────────────── DTOs ─────────────────────────

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateRoom {
    /// A library file (no IPTV VOD, no Live TV).
    pub file_id: i64,
    /// The episode, for a multi-episode file (default: the file's own item).
    #[serde(default)]
    pub item_id: Option<i64>,
    /// Where the room starts, in seconds (default 0).
    #[serde(default)]
    pub position_s: Option<f64>,
    /// Users to invite.
    #[serde(default)]
    pub invite: Vec<i64>,
    /// Pause the room while a member buffers (default on).
    #[serde(default)]
    pub wait_for_buffering: Option<bool>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct JoinRoom {
    /// The room code (`K7Q-4MD`; case and dashes don't matter).
    #[serde(default)]
    pub code: Option<String>,
    /// The room id, from an invite.
    #[serde(default)]
    pub room_id: Option<String>,
}

/// A room with its members and recent activity.
#[derive(Debug, Serialize, ToSchema)]
pub struct RoomInfo {
    pub room: RoomView,
    pub members: Vec<MemberView>,
    pub activity: Vec<Activity>,
    /// What the room plays ("Dark · S1:E2 · Lies").
    pub title: String,
}

/// Created or joined: the room and a ticket for its socket.
#[derive(Debug, Serialize, ToSchema)]
pub struct RoomJoined {
    pub room: RoomView,
    pub members: Vec<MemberView>,
    pub activity: Vec<Activity>,
    pub title: String,
    /// Open `/watch/rooms/{id}/socket?ticket=…` with it within `expires_in_s`; valid once.
    pub ticket: String,
    pub expires_in_s: u64,
    /// Users who were invited (on create).
    pub invited: Vec<i64>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct InviteBody {
    pub user_ids: Vec<i64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct Invited {
    /// Users who were invited (others were skipped: unknown, no access to the title, or removed by
    /// the host).
    pub invited: Vec<i64>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct KickBody {
    pub user_id: i64,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PatchRoom {
    pub wait_for_buffering: bool,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct InvitableQuery {
    pub file_id: i64,
}

/// Someone who can open the title.
#[derive(Debug, Serialize, ToSchema)]
pub struct InvitablePerson {
    pub user_id: i64,
    pub name: String,
    /// Has a Reel socket open now.
    pub online: bool,
    /// Last activity of any of their sessions (unix seconds).
    pub last_seen: Option<i64>,
}

/// How you relate to a room in `GET /watch/rooms`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RoomRelation {
    /// You host it now.
    Host,
    /// You joined it (by code, invite or as its creator before the host passed on).
    Member,
    /// You hold an invite that hasn't expired and haven't joined.
    Invited,
}

/// Someone in a room, as the Rooms page shows them (one entry per person, not per device).
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RoomPerson {
    pub user_id: i64,
    pub name: String,
    /// Connected to the room now; `false`: dropped off and may come back within 5 minutes.
    pub online: bool,
}

/// A room you host, joined or are invited to (`GET /watch/rooms`).
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RoomSummary {
    pub id: String,
    /// What it plays ("Dark · S1:E2 · Lies").
    pub title: String,
    pub file_id: i64,
    pub item_id: i64,
    /// Only for people already admitted (host and members); `null` for an invitation.
    pub code: Option<String>,
    pub host_name: String,
    pub relation: RoomRelation,
    pub state: PlayState,
    /// Where the title is now, in seconds.
    pub position_s: f64,
    /// People in the room, then people who dropped off and may come back.
    pub members: Vec<RoomPerson>,
    /// Server ms since nobody is connected; `null` while someone is.
    pub empty_since_ms: Option<i64>,
    /// When your invitation expires (server ms), for `invited`.
    pub invite_expires_at_ms: Option<i64>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct SocketQuery {
    /// Single-use ticket from `POST /watch/rooms/{id}/ticket` (or from create / join).
    pub ticket: Option<String>,
}

fn info(live: &Live, now: i64) -> RoomInfo {
    RoomInfo {
        room: live.room.view(),
        members: live.room.members_view(now),
        activity: live.room.activity(),
        title: live.title.clone(),
    }
}

fn issue_ticket(st: &AppState, u: &AuthUser) -> ApiResult<String> {
    st.ws.issue(u.id(), u.session_id).ok_or_else(|| {
        ApiError::TooManyRequests("too many unused WebSocket tickets; retry shortly".into())
    })
}

fn joined(live: &Live, ticket: String, invited: Vec<i64>, now: i64) -> RoomJoined {
    let i = info(live, now);
    RoomJoined {
        room: i.room,
        members: i.members,
        activity: i.activity,
        title: i.title,
        ticket,
        expires_in_s: crate::ws::TICKET_TTL.as_secs(),
        invited,
    }
}

/// The room, if `u` joined it (404 otherwise: a room id alone reveals nothing).
fn admitted_room(st: &AppState, id: &str, user: i64) -> ApiResult<Arc<RoomCell>> {
    let cell = st.watch.room(id).ok_or(ApiError::NotFound)?;
    let ok = {
        let l = cell.lock();
        !l.ended && l.admitted.contains(&user)
    };
    ok.then_some(cell).ok_or(ApiError::NotFound)
}

async fn audit_room(
    st: &AppState,
    actor: &User,
    action: &str,
    room: &str,
    detail: serde_json::Value,
) {
    st.audit(actor, action, Some(room.to_string()), detail)
        .await;
}

/// Invites `user_ids` (D6: anyone who can open the title). Skips the inviter, unknown or
/// disabled accounts, people without access, and people the host removed (unless the host
/// invites them). Muted users are invited without an event.
async fn invite_users(
    st: &AppState,
    cell: &RoomCell,
    by: &User,
    user_ids: &[i64],
) -> ApiResult<Vec<i64>> {
    if user_ids.len() > MAX_INVITES_PER_CALL {
        return Err(ApiError::BadRequest(format!(
            "at most {MAX_INVITES_PER_CALL} people at once"
        )));
    }
    let file_id = cell.lock().room.file_id();
    let mut ok = Vec::new();
    for &uid in user_ids {
        if uid == by.id || ok.contains(&uid) {
            continue;
        }
        let Some(target) = st.auth.get_user(uid).await?.filter(|u| !u.disabled) else {
            continue;
        };
        if st.require_file(&target, file_id).await.is_err() {
            continue;
        }
        let muted = crate::prefs::load(st, uid).await.mute_watch_invites;
        let now = now_ms();
        let event = {
            let mut l = cell.lock();
            if l.ended {
                break;
            }
            if l.room.was_kicked(uid) {
                if l.room.host_user() != by.id {
                    continue;
                }
                l.room.allow(uid);
            }
            let expires = now + INVITE_TTL_MS;
            l.invites.insert(uid, expires);
            ServerEvent::WatchInvite {
                user_id: uid,
                room_id: l.room.id().to_string(),
                from: by.username.clone(),
                title: l.title.clone(),
                item_id: l.room.item_id(),
                position_s: l.room.target(now),
                members: l.room.members_view(now).into_iter().map(|m| m.name).fold(
                    Vec::new(),
                    |mut v, n| {
                        if !v.contains(&n) {
                            v.push(n);
                        }
                        v
                    },
                ),
                expires_at_ms: expires,
            }
        };
        if !muted {
            let _ = st.events.send(event);
        }
        ok.push(uid);
    }
    Ok(ok)
}

// ───────────────────────── REST ─────────────────────────

/// Start a room on a library title; the caller is host. Returns the room and a socket ticket.
#[utoipa::path(
    post,
    path = "/watch/rooms",
    request_body = CreateRoom,
    responses(
        (status = 200, body = RoomJoined),
        (status = 400, body = ErrorBody),
        (status = 404, description = "No such file, or not visible to you", body = ErrorBody),
        (status = 429, description = "Too many rooms (2 with people in them per host, 50 per server)", body = ErrorBody)
    )
)]
pub async fn create_room(
    State(st): State<AppState>,
    u: AuthUser,
    Json(req): Json<CreateRoom>,
) -> ApiResult<Json<RoomJoined>> {
    let item_id = room_item(&st, &u.user, req.file_id, req.item_id).await?;
    let start_s = req.position_s.unwrap_or(0.0);
    if !start_s.is_finite() || start_s < 0.0 {
        return Err(ApiError::BadRequest("position_s must be ≥ 0".into()));
    }
    let title = title_of(&st, item_id).await;
    let ticket = issue_ticket(&st, &u)?;
    let now = now_ms();
    let mut replaced = Vec::new();
    let made = 'made: {
        let mut rooms = st.watch.rooms.lock().unwrap_or_else(|e| e.into_inner());
        // The host's own empty rooms end first: they never block a new one (#418, A136).
        rooms.retain(|_, c| {
            let mut l = c.lock();
            if l.ended || l.room.host_user() != u.id() || l.room.member_count() > 0 {
                return true;
            }
            l.ended = true;
            replaced.push((l.room.id().to_string(), c.clone()));
            false
        });
        let hosting = rooms
            .values()
            .filter(|c| {
                let l = c.lock();
                l.room.host_user() == u.id() && l.room.member_count() > 0
            })
            .count();
        if hosting >= MAX_ROOMS_PER_HOST {
            break 'made Err(ApiError::TooManyRequests(too_many_rooms_text()));
        }
        if rooms.len() >= MAX_ROOMS {
            break 'made Err(ApiError::TooManyRequests(
                "too many watch-together rooms on this server; try again later".into(),
            ));
        }
        let code = loop {
            let c = new_code();
            if !rooms.values().any(|r| r.lock().room.code() == c) {
                break c;
            }
        };
        let id = new_room_id();
        let room = Room::new(
            NewRoom {
                id: id.clone(),
                code,
                host_user: u.id(),
                file_id: req.file_id,
                item_id,
                start_s,
                wait_for_buffering: req.wait_for_buffering.unwrap_or(true),
            },
            now,
        );
        let (tx, _) = broadcast::channel(256);
        let cell = Arc::new(RoomCell {
            live: Mutex::new(Live {
                room,
                title,
                admitted: HashSet::from([u.id()]),
                invites: HashMap::new(),
                members_dirty: false,
                members_sent_ms: 0,
                ended: false,
            }),
            tx,
        });
        rooms.insert(id, cell.clone());
        Ok(cell)
    };
    for (old, c) in replaced {
        c.end(None, Some(EndReason::Closed));
        audit_room(
            &st,
            &u.user,
            "watch_room_end",
            &old,
            json!({ "host_user_id": u.id(), "why": "replaced" }),
        )
        .await;
    }
    let cell = made?;
    let id = cell.lock().room.id().to_string();
    tokio::spawn(run_room(st.clone(), cell.clone()));
    audit_room(
        &st,
        &u.user,
        "watch_room_create",
        &id,
        json!({ "file_id": req.file_id, "item_id": item_id }),
    )
    .await;
    let invited = invite_users(&st, &cell, &u.user, &req.invite).await?;
    let out = joined(&cell.lock(), ticket, invited, now_ms());
    Ok(Json(out))
}

/// A room you joined: its state, members and recent activity.
#[utoipa::path(
    get,
    path = "/watch/rooms/{id}",
    params(("id" = String, Path)),
    responses((status = 200, body = RoomInfo), (status = 404, body = ErrorBody))
)]
pub async fn get_room(
    State(st): State<AppState>,
    u: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<RoomInfo>> {
    let cell = admitted_room(&st, &id, u.id())?;
    let file_id = cell.lock().room.file_id();
    st.require_file(&u.user, file_id).await?;
    Ok(Json(info(&cell.lock(), now_ms())))
}

/// Join a room by its code, or by its id from an invite (30 minutes). Checks that you can open the
/// title. Code attempts: 10 a minute per user.
#[utoipa::path(
    post,
    path = "/watch/rooms/join",
    request_body = JoinRoom,
    responses(
        (status = 200, body = RoomJoined),
        (status = 400, body = ErrorBody),
        (status = 403, description = "The host removed you", body = ErrorBody),
        (status = 404, description = "No such room, no invite, or no access to its title", body = ErrorBody),
        (status = 409, description = "The room is full (8)", body = ErrorBody),
        (status = 429, description = "Too many code attempts", body = ErrorBody)
    )
)]
pub async fn join_room(
    State(st): State<AppState>,
    u: AuthUser,
    Json(req): Json<JoinRoom>,
) -> ApiResult<Json<RoomJoined>> {
    let cell = match (req.code.as_deref(), req.room_id.as_deref()) {
        (Some(code), _) => {
            if !st.watch.code_join_allowed(u.id()) {
                return Err(ApiError::TooManyRequests(
                    "too many attempts; wait a minute".into(),
                ));
            }
            let code = normalize_code(code);
            if code.len() != CODE_LEN {
                return Err(ApiError::NotFound);
            }
            st.watch.by_code(&code).ok_or(ApiError::NotFound)?
        }
        (None, Some(id)) => {
            let cell = st.watch.room(id).ok_or(ApiError::NotFound)?;
            let now = now_ms();
            let ok = {
                let l = cell.lock();
                l.admitted.contains(&u.id()) || l.invites.get(&u.id()).is_some_and(|e| *e > now)
            };
            if !ok {
                return Err(ApiError::NotFound);
            }
            cell
        }
        (None, None) => return Err(ApiError::BadRequest("code or room_id required".into())),
    };
    let file_id = cell.lock().room.file_id();
    st.require_file(&u.user, file_id).await?;
    let ticket = issue_ticket(&st, &u)?;
    let (first, room_id) = {
        let mut l = cell.lock();
        if l.ended {
            return Err(ApiError::NotFound);
        }
        if l.room.was_kicked(u.id()) {
            return Err(room_err(RoomError::Kicked));
        }
        if l.room.member_count() >= reel_playback::room::MAX_MEMBERS {
            return Err(room_err(RoomError::Full));
        }
        l.invites.remove(&u.id());
        // their player connects next: an empty room waits for them (A136)
        l.room.expect(u.id(), now_ms());
        (l.admitted.insert(u.id()), l.room.id().to_string())
    };
    if first {
        audit_room(
            &st,
            &u.user,
            "watch_room_join",
            &room_id,
            serde_json::Value::Null,
        )
        .await;
    }
    let out = joined(&cell.lock(), ticket, Vec::new(), now_ms());
    Ok(Json(out))
}

/// Invite more people (any member). Only people who can open the title are invited; each gets a
/// `watch_invite` event on their own `/events` (unless they muted invites).
#[utoipa::path(
    post,
    path = "/watch/rooms/{id}/invite",
    params(("id" = String, Path)),
    request_body = InviteBody,
    responses((status = 200, body = Invited), (status = 404, body = ErrorBody))
)]
pub async fn invite(
    State(st): State<AppState>,
    u: AuthUser,
    Path(id): Path<String>,
    Json(req): Json<InviteBody>,
) -> ApiResult<Json<Invited>> {
    let cell = admitted_room(&st, &id, u.id())?;
    let file_id = cell.lock().room.file_id();
    st.require_file(&u.user, file_id).await?;
    let invited = invite_users(&st, &cell, &u.user, &req.user_ids).await?;
    Ok(Json(Invited { invited }))
}

/// Remove someone from the room (host only). They can't join again unless the host invites them.
#[utoipa::path(
    post,
    path = "/watch/rooms/{id}/kick",
    params(("id" = String, Path)),
    request_body = KickBody,
    responses(
        (status = 204),
        (status = 400, body = ErrorBody),
        (status = 403, body = ErrorBody),
        (status = 404, body = ErrorBody)
    )
)]
pub async fn kick(
    State(st): State<AppState>,
    u: AuthUser,
    Path(id): Path<String>,
    Json(req): Json<KickBody>,
) -> ApiResult<StatusCode> {
    let cell = admitted_room(&st, &id, u.id())?;
    {
        let mut l = cell.lock();
        let present = l.admitted.contains(&req.user_id) || l.room.user_ids().contains(&req.user_id);
        if l.room.host_user() != u.id() {
            return Err(room_err(RoomError::NotHost));
        }
        if !present {
            return Err(ApiError::NotFound);
        }
        let now = now_ms();
        let (ids, change) = l
            .room
            .kick_user(u.id(), req.user_id, now)
            .map_err(room_err)?;
        l.admitted.remove(&req.user_id);
        l.invites.remove(&req.user_id);
        cell.publish(&mut l, change, now);
        cell.end(Some(ids), Some(EndReason::Kicked));
    }
    audit_room(
        &st,
        &u.user,
        "watch_room_kick",
        &id,
        json!({ "user_id": req.user_id }),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

/// Switch waiting for buffering (host only).
#[utoipa::path(
    patch,
    path = "/watch/rooms/{id}",
    params(("id" = String, Path)),
    request_body = PatchRoom,
    responses((status = 200, body = RoomView), (status = 403, body = ErrorBody), (status = 404, body = ErrorBody))
)]
pub async fn patch_room(
    State(st): State<AppState>,
    u: AuthUser,
    Path(id): Path<String>,
    Json(req): Json<PatchRoom>,
) -> ApiResult<Json<RoomView>> {
    let cell = admitted_room(&st, &id, u.id())?;
    let mut l = cell.lock();
    let now = now_ms();
    let change = l
        .room
        .set_wait_for_buffering(u.id(), req.wait_for_buffering, now)
        .map_err(room_err)?;
    cell.publish(&mut l, change, now);
    Ok(Json(l.room.view()))
}

/// Leave the room on every device (the player keeps playing alone). A room everyone left ends at
/// once.
#[utoipa::path(
    delete,
    path = "/watch/rooms/{id}/me",
    params(("id" = String, Path)),
    responses((status = 204), (status = 404, body = ErrorBody))
)]
pub async fn leave_room(
    State(st): State<AppState>,
    u: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let cell = admitted_room(&st, &id, u.id())?;
    {
        let mut l = cell.lock();
        let now = now_ms();
        let (mine, change) = l.room.leave_user(u.id(), now);
        cell.publish(&mut l, change, now);
        l.admitted.remove(&u.id());
        cell.end(Some(mine), None);
    }
    // everyone left on purpose: the room ends now, not in 5 minutes (A136)
    end_if_expired(&st, &cell).await;
    Ok(StatusCode::NO_CONTENT)
}

/// End the room for everyone (host only): every member hears `ended{closed}` and keeps playing
/// alone. Audited as `watch_room_end`.
#[utoipa::path(
    delete,
    path = "/watch/rooms/{id}",
    params(("id" = String, Path)),
    responses(
        (status = 204),
        (status = 403, description = "Only the host can end the room", body = ErrorBody),
        (status = 404, body = ErrorBody)
    )
)]
pub async fn end_room(
    State(st): State<AppState>,
    u: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let cell = admitted_room(&st, &id, u.id())?;
    let mut not_host = false;
    let closed = close_room(&st, &cell, |l, _| {
        not_host = l.room.host_user() != u.id();
        !not_host
    });
    if not_host {
        return Err(ApiError::Forbidden("only the host can end the room".into()));
    }
    let Some((id, host)) = closed else {
        return Err(ApiError::NotFound);
    };
    audit_room(
        &st,
        &u.user,
        "watch_room_end",
        &id,
        json!({ "host_user_id": host, "why": "ended_by_host" }),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

/// The rooms you host, joined or hold a live invite to, hosted first, then joined, then
/// invitations. Nothing about any other room. A room whose title you can no longer open is left
/// out.
#[utoipa::path(
    get,
    path = "/watch/rooms",
    responses((status = 200, body = [RoomSummary]))
)]
pub async fn list_rooms(
    State(st): State<AppState>,
    u: AuthUser,
) -> ApiResult<Json<Vec<RoomSummary>>> {
    let me = u.id();
    let cells: Vec<Arc<RoomCell>> = st
        .watch
        .rooms
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .values()
        .cloned()
        .collect();
    let now = now_ms();
    // (summary without names, host account, people: (user, connected name or None, online))
    let mut found = Vec::new();
    for cell in cells {
        let l = cell.lock();
        if l.ended {
            continue;
        }
        let relation = if l.admitted.contains(&me) {
            if l.room.host_user() == me {
                RoomRelation::Host
            } else {
                RoomRelation::Member
            }
        } else if l.invites.get(&me).is_some_and(|e| *e > now) {
            RoomRelation::Invited
        } else {
            continue;
        };
        let views = l.room.members_view(now);
        let mut people: Vec<(i64, Option<String>, bool)> = Vec::new();
        for m in &views {
            if !people.iter().any(|p| p.0 == m.user_id) {
                people.push((m.user_id, Some(m.name.clone()), true));
            }
        }
        for uid in l.room.away_users(now) {
            people.push((uid, None, false));
        }
        found.push((
            RoomSummary {
                id: l.room.id().to_string(),
                title: l.title.clone(),
                file_id: l.room.file_id(),
                item_id: l.room.item_id(),
                code: (relation != RoomRelation::Invited).then(|| l.room.code().to_string()),
                host_name: String::new(),
                relation,
                state: l.room.state(),
                position_s: l.room.target(now),
                members: Vec::new(),
                empty_since_ms: l.room.empty_since(),
                invite_expires_at_ms: (relation == RoomRelation::Invited)
                    .then(|| l.invites.get(&me).copied())
                    .flatten(),
            },
            l.room.host_user(),
            people,
        ));
    }
    let mut names: HashMap<i64, String> = HashMap::new();
    let mut out = Vec::new();
    for (mut s, host, people) in found {
        // a title you can't open any more: the room isn't yours to see
        if st.require_file(&u.user, s.file_id).await.is_err() {
            continue;
        }
        for (uid, name, online) in people {
            let name = match name {
                Some(n) => n,
                None => name_of(&st, &mut names, uid).await,
            };
            s.members.push(RoomPerson {
                user_id: uid,
                name,
                online,
            });
        }
        s.host_name = name_of(&st, &mut names, host).await;
        out.push(s);
    }
    out.sort_by(|a, b| {
        let rank = |r: RoomRelation| match r {
            RoomRelation::Host => 0,
            RoomRelation::Member => 1,
            RoomRelation::Invited => 2,
        };
        rank(a.relation)
            .cmp(&rank(b.relation))
            .then_with(|| a.title.cmp(&b.title))
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(Json(out))
}

/// A display name, looked up once per request.
async fn name_of(st: &AppState, cache: &mut HashMap<i64, String>, user: i64) -> String {
    if let Some(n) = cache.get(&user) {
        return n.clone();
    }
    let n = st
        .auth
        .get_user(user)
        .await
        .ok()
        .flatten()
        .map(|u| u.username)
        .unwrap_or_default();
    cache.insert(user, n.clone());
    n
}

/// A single-use, 60-second ticket for the room socket (counts like an `/events` ticket).
#[utoipa::path(
    post,
    path = "/watch/rooms/{id}/ticket",
    params(("id" = String, Path)),
    responses((status = 200, body = crate::ws::WsTicket), (status = 404, body = ErrorBody), (status = 429, body = ErrorBody))
)]
pub async fn room_ticket(
    State(st): State<AppState>,
    u: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<crate::ws::WsTicket>> {
    let cell = admitted_room(&st, &id, u.id())?;
    let file_id = cell.lock().room.file_id();
    st.require_file(&u.user, file_id).await?;
    Ok(Json(crate::ws::WsTicket {
        ticket: issue_ticket(&st, &u)?,
        expires_in_s: crate::ws::TICKET_TTL.as_secs(),
    }))
}

/// Everyone who can open this title (D6), online people first: display name, online now (a Reel
/// socket open), last seen. The same access rule as opening the title, so accounts with All
/// libraries are listed (#419). You must be able to open it yourself.
#[utoipa::path(
    get,
    path = "/watch/invitable",
    params(InvitableQuery),
    responses((status = 200, body = [InvitablePerson]), (status = 404, body = ErrorBody))
)]
pub async fn invitable(
    State(st): State<AppState>,
    u: AuthUser,
    Query(q): Query<InvitableQuery>,
) -> ApiResult<Json<Vec<InvitablePerson>>> {
    let item = st.require_file(&u.user, q.file_id).await?;
    let library: i64 = sqlx::query_scalar("SELECT library_id FROM media_items WHERE id = ?")
        .bind(item)
        .fetch_one(&st.db)
        .await?;
    // the same rule as opening the title (`require_file` → `sees_library`), All libraries
    // included (#419): no copy of the access SQL here
    let people = st.auth.users_seeing_library(library).await?;
    let seen: HashMap<i64, i64> = sqlx::query_as::<_, (i64, i64)>(
        "SELECT user_id, MAX(last_seen) FROM sessions_auth GROUP BY user_id",
    )
    .fetch_all(&st.db)
    .await?
    .into_iter()
    .collect();
    let mut out: Vec<InvitablePerson> = people
        .into_iter()
        .filter(|p| p.id != u.id())
        .map(|p| InvitablePerson {
            online: st.ws.open_sockets(p.id) > 0,
            last_seen: seen.get(&p.id).copied(),
            user_id: p.id,
            name: p.username,
        })
        .collect();
    // online first, then by name
    out.sort_by(|a, b| {
        b.online
            .cmp(&a.online)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(Json(out))
}

// ───────────────────────── the room socket ─────────────────────────

/// The room socket: JSON text frames, `t` is the type ([`RoomClientMessage`] in,
/// [`RoomServerMessage`] out). Authenticate with `?ticket=` from `POST /watch/rooms/{id}/ticket`;
/// the session token is never accepted in the URL. Counts against the 8 sockets per user. Closed
/// with `ended{access}` when the session is revoked, the account disabled or access to the title
/// lost.
#[utoipa::path(
    get,
    path = "/watch/rooms/{id}/socket",
    params(("id" = String, Path), SocketQuery),
    responses(
        (status = 101, description = "WebSocket upgrade; frames are JSON RoomClientMessage / RoomServerMessage"),
        (status = 401, body = ErrorBody),
        (status = 403, description = "The host removed you", body = ErrorBody),
        (status = 404, description = "No such room, not joined, or no access to its title", body = ErrorBody),
        (status = 409, description = "The room is full", body = ErrorBody),
        (status = 429, description = "Too many open sockets", body = ErrorBody)
    )
)]
pub async fn room_socket(
    ws: WebSocketUpgrade,
    State(st): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<SocketQuery>,
) -> ApiResult<Response> {
    let unauthorized = || ApiError::Unauthorized("authentication required".into());
    let (uid, sid) = st
        .ws
        .redeem(q.ticket.as_deref().ok_or_else(unauthorized)?)
        .ok_or_else(unauthorized)?;
    let user = st
        .auth
        .get_user(uid)
        .await?
        .filter(|u| !u.disabled)
        .ok_or_else(unauthorized)?;
    if !st.auth.session_valid(sid, uid).await {
        return Err(unauthorized());
    }
    let cell = admitted_room(&st, &id, uid)?;
    let file_id = cell.lock().room.file_id();
    st.require_file(&user, file_id).await?;
    {
        let l = cell.lock();
        if l.room.was_kicked(uid) {
            return Err(room_err(RoomError::Kicked));
        }
        if l.room.member_count() >= reel_playback::room::MAX_MEMBERS {
            return Err(room_err(RoomError::Full));
        }
    }
    let slot = st.ws.acquire(uid).ok_or_else(|| {
        ApiError::TooManyRequests("too many open sockets for this account".into())
    })?;
    let device = device_name(&st, uid, sid).await;
    Ok(ws
        .max_message_size(MAX_FRAME)
        .on_upgrade(move |socket| async move {
            run_member(socket, st, cell, user, sid, device).await;
            drop(slot);
        }))
}

/// A per-member budget: `limit` messages in any `window`.
struct Budget {
    limit: usize,
    window: Duration,
    sent: VecDeque<Instant>,
}

impl Budget {
    fn new(limit: usize, window: Duration) -> Self {
        Self {
            limit,
            window,
            sent: VecDeque::new(),
        }
    }

    /// [`MESSAGES_PER_SECOND`] in any second.
    fn messages() -> Self {
        Self::new(MESSAGES_PER_SECOND, Duration::from_secs(1))
    }

    /// [`REACTIONS_PER_WINDOW`] in any [`REACTION_WINDOW`] (#524).
    fn reactions() -> Self {
        Self::new(REACTIONS_PER_WINDOW, REACTION_WINDOW)
    }

    fn take(&mut self) -> bool {
        let now = Instant::now();
        while self
            .sent
            .front()
            .is_some_and(|t| now.duration_since(*t) >= self.window)
        {
            self.sent.pop_front();
        }
        if self.sent.len() >= self.limit {
            return false;
        }
        self.sent.push_back(now);
        true
    }
}

async fn send_text(socket: &mut WebSocket, text: &str) -> bool {
    socket.send(Message::text(text)).await.is_ok()
}

async fn send_ended(socket: &mut WebSocket, reason: Option<EndReason>) {
    if let Some(reason) = reason {
        let _ = send_text(socket, &RoomServerMessage::Ended { reason }.text()).await;
    }
    let _ = socket
        .send(Message::Close(Some(CloseFrame {
            code: 1000,
            reason: "".into(),
        })))
        .await;
}

async fn run_member(
    mut socket: WebSocket,
    st: AppState,
    cell: Arc<RoomCell>,
    user: User,
    session_id: i64,
    device: String,
) {
    let me = new_member_id();
    let now = now_ms();
    // join and subscribe under one lock: the hello and the first frames after it line up
    let joined = {
        let mut l = cell.lock();
        if l.ended || !l.admitted.contains(&user.id) {
            Err(None)
        } else {
            match l.room.join(
                NewMember {
                    id: me.clone(),
                    user_id: user.id,
                    name: user.username.clone(),
                    device,
                },
                now,
            ) {
                Ok(change) => {
                    cell.publish(&mut l, change, now);
                    let rx = cell.tx.subscribe();
                    let hello = RoomServerMessage::Hello {
                        you: me.clone(),
                        room: l.room.view(),
                        members: l.room.members_view(now),
                        activity: l.room.activity(),
                    };
                    Ok((rx, hello.text()))
                }
                Err(RoomError::Kicked) => Err(Some(EndReason::Kicked)),
                Err(_) => Err(None),
            }
        }
    };
    let (mut rx, hello) = match joined {
        Ok(j) => j,
        Err(reason) => {
            send_ended(&mut socket, reason).await;
            return;
        }
    };
    if !send_text(&mut socket, &hello).await {
        dropped(&cell, &me);
        return;
    }
    let mut budget = Budget::messages();
    let mut reactions = Budget::reactions();
    let mut alive_tick =
        tokio::time::interval(Duration::from_secs(st.config.ws_recheck_secs.max(1)));
    alive_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    alive_tick.tick().await;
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
                let file_id = cell.lock().room.file_id();
                if !still_allowed(&st, user.id, session_id, file_id).await {
                    left(&cell, &me);
                    send_ended(&mut socket, Some(EndReason::Access)).await;
                    end_if_expired(&st, &cell).await;
                    return;
                }
            }
            out = rx.recv() => match out {
                Ok(Out::All(text)) => {
                    if !send_text(&mut socket, &text).await {
                        break;
                    }
                }
                Ok(Out::End { members, reason }) => {
                    if members.as_ref().is_none_or(|m| m.contains(&me)) {
                        // removed by whoever sent it (kick, leave, next, close)
                        send_ended(&mut socket, reason).await;
                        return;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    // a slow socket missed frames: send the whole state again
                    let (state, members) = {
                        let l = cell.lock();
                        let now = now_ms();
                        (
                            RoomServerMessage::State { room: l.room.view() }.text(),
                            RoomServerMessage::Members { members: l.room.members_view(now) }.text(),
                        )
                    };
                    if !send_text(&mut socket, &state).await || !send_text(&mut socket, &members).await {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Closed) => {
                    send_ended(&mut socket, Some(EndReason::Closed)).await;
                    return;
                }
            },
            msg = socket.recv() => match msg {
                Some(Ok(Message::Text(text))) => {
                    let Ok(msg) = serde_json::from_str::<RoomClientMessage>(text.as_str()) else {
                        continue;
                    };
                    // leaving is never dropped by the budget
                    if msg == RoomClientMessage::Leave {
                        left(&cell, &me);
                        send_ended(&mut socket, None).await;
                        end_if_expired(&st, &cell).await;
                        return;
                    }
                    if !budget.take() {
                        continue;
                    }
                    if let RoomClientMessage::React { e } = msg {
                        if reactions.take() {
                            react(&cell, &me, e);
                        }
                        continue;
                    }
                    if let Some(reply) = handle(&st, &cell, &user, &me, msg).await
                        && !send_text(&mut socket, &reply).await
                    {
                        break;
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
        }
    }
    // closed without `leave` (a reload, a closed tab, the network, a TV asleep): the room waits
    dropped(&cell, &me);
}

/// `react`: the emoji goes to every member, the sender included, under the sender's name (#524).
/// It isn't stored or added to the activity list.
fn react(cell: &RoomCell, me: &str, e: Reaction) {
    let l = cell.lock();
    let Some(name) = l.room.member_name(me) else {
        return;
    };
    let _ = cell.tx.send(Out::All(
        RoomServerMessage::Reaction {
            from: me.to_string(),
            name,
            e,
        }
        .text(),
    ));
}

/// This connection left on purpose (`leave`, lost access).
fn left(cell: &RoomCell, me: &str) {
    part(cell, me, Room::leave);
}

/// This connection went away without leaving: an empty room waits for it (A136).
fn dropped(cell: &RoomCell, me: &str) {
    part(cell, me, Room::drop_member);
}

fn part(cell: &RoomCell, me: &str, how: fn(&mut Room, &str, i64) -> Change) {
    let mut l = cell.lock();
    if !l.room.is_member(me) {
        return;
    }
    let now = now_ms();
    let change = how(&mut l.room, me, now);
    cell.publish(&mut l, change, now);
}

/// One message from a member; returns a frame for that member only (`pong`).
async fn handle(
    st: &AppState,
    cell: &RoomCell,
    user: &User,
    me: &str,
    msg: RoomClientMessage,
) -> Option<Arc<str>> {
    let cmd = match msg {
        RoomClientMessage::Ping { c } => {
            return Some(RoomServerMessage::Pong { c, s: now_ms() }.text());
        }
        RoomClientMessage::Status {
            pos,
            buffering,
            ready,
        } => {
            let mut l = cell.lock();
            let now = now_ms();
            if let Ok(change) = l.room.status(me, pos, buffering, ready, now) {
                // positions move with every report
                l.members_dirty = true;
                cell.publish(&mut l, change, now);
            }
            return None;
        }
        RoomClientMessage::Next => {
            next(st, cell, user, me).await;
            return None;
        }
        // handled by the socket loop
        RoomClientMessage::Leave | RoomClientMessage::React { .. } => return None,
        RoomClientMessage::Play => Command::Play,
        RoomClientMessage::Pause => Command::Pause,
        RoomClientMessage::PlayWithout => Command::PlayWithout,
        RoomClientMessage::Seek { pos } => Command::Seek { pos },
        RoomClientMessage::Skip { pos, kind } => Command::Skip { pos, kind },
    };
    let mut l = cell.lock();
    let now = now_ms();
    if let Ok(change) = l.room.command(me, cmd, now) {
        cell.publish(&mut l, change, now);
    }
    None
}

/// `next`: the room moves to the next episode. The sender must be able to open it; members who
/// can't are removed with `ended{access}` (§6).
async fn next(st: &AppState, cell: &RoomCell, user: &User, me: &str) {
    let item = cell.lock().room.item_id();
    let Ok(Some((next_item, file, start))) = next_episode(st, item).await else {
        return;
    };
    if st.require_file(user, file).await.is_err() {
        return;
    }
    let title = title_of(st, next_item).await;
    // who may follow: checked outside the lock, applied under it
    let users = cell.lock().room.user_ids();
    let mut lost = Vec::new();
    for uid in users {
        let ok = match st.auth.get_user(uid).await {
            Ok(Some(u)) if !u.disabled => st.require_file(&u, file).await.is_ok(),
            _ => false,
        };
        if !ok {
            lost.push(uid);
        }
    }
    let mut l = cell.lock();
    // two members pressed Next at once: the room moves one episode, not two
    if l.room.item_id() != item || l.ended {
        return;
    }
    let now = now_ms();
    let Ok(change) = l.room.next(me, file, next_item, start, now) else {
        return;
    };
    l.title = title;
    cell.publish(&mut l, change, now);
    let mut gone: Vec<MemberId> = Vec::new();
    for u in &lost {
        let (ids, change) = l.room.leave_user(*u, now);
        cell.publish(&mut l, change, now);
        gone.extend(ids);
        l.admitted.remove(u);
        l.invites.remove(u);
    }
    if !gone.is_empty() {
        cell.end(Some(gone), Some(EndReason::Access));
    }
}

/// Ends the room for everyone with `ended{closed}` and takes it out of the registry, when
/// `when(live, now)` holds under the room's lock. Returns `(room id, host account)`, or `None` when
/// it didn't hold or the room had already ended.
fn close_room(
    st: &AppState,
    cell: &RoomCell,
    when: impl FnOnce(&Live, i64) -> bool,
) -> Option<(String, i64)> {
    let now = now_ms();
    let ended = {
        let mut l = cell.lock();
        if l.ended || !when(&l, now) {
            return None;
        }
        l.ended = true;
        (l.room.id().to_string(), l.room.host_user())
    };
    // the registry's lock is taken after the room's is released (create locks registry → room)
    st.watch.remove(&ended.0);
    cell.end(None, Some(EndReason::Closed));
    Some(ended)
}

/// Ends the room when nobody is in it and nobody is expected back ([`Room::expired`]): at once
/// after everyone left on purpose, 5 minutes after the last drop otherwise (#418, A136). Every
/// socket still open hears `ended{closed}`; audited as `watch_room_end`. `true` when it ended.
async fn end_if_expired(st: &AppState, cell: &RoomCell) -> bool {
    let Some((id, host)) = close_room(st, cell, |l, now| l.room.expired(now)) else {
        return false;
    };
    st.auth
        .audit(
            None,
            None,
            "watch_room_end",
            Some(&id),
            json!({ "host_user_id": host, "why": "empty" }),
            None,
        )
        .await;
    true
}

/// A room's timers: buffering and wait deadlines, throttled `members` messages, and the end once
/// it is empty and nobody is expected back.
async fn run_room(st: AppState, cell: Arc<RoomCell>) {
    let mut tick = tokio::time::interval(TICK);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        let now = now_ms();
        {
            let mut l = cell.lock();
            if l.ended {
                return;
            }
            let change = l.room.tick(now);
            cell.publish(&mut l, change, now);
        }
        if end_if_expired(&st, &cell).await {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_and_ids() {
        for _ in 0..100 {
            let c = new_code();
            assert_eq!(c.len(), CODE_LEN);
            assert!(c.bytes().all(|b| CODE_ALPHABET.contains(&b)));
            assert!(!c.contains(['I', 'L', 'O', '0', '1']));
        }
        assert_eq!(new_room_id().len(), 32);
        assert_ne!(new_room_id(), new_room_id());
        assert_eq!(normalize_code(" k7q-4md "), "K7Q4MD");
    }

    #[test]
    fn socket_messages_match_the_contract() {
        let m: RoomClientMessage = serde_json::from_str(r#"{"t":"play_without"}"#).unwrap();
        assert_eq!(m, RoomClientMessage::PlayWithout);
        let m: RoomClientMessage =
            serde_json::from_str(r#"{"t":"skip","pos":95.5,"kind":"intro"}"#).unwrap();
        assert_eq!(
            m,
            RoomClientMessage::Skip {
                pos: 95.5,
                kind: SkipKind::Intro
            }
        );
        let m: RoomClientMessage =
            serde_json::from_str(r#"{"t":"status","pos":1.0,"buffering":true,"ready":false}"#)
                .unwrap();
        assert!(matches!(
            m,
            RoomClientMessage::Status {
                buffering: true,
                ..
            }
        ));
        let m: RoomClientMessage = serde_json::from_str(r#"{"t":"leave"}"#).unwrap();
        assert_eq!(m, RoomClientMessage::Leave);
        let m: RoomClientMessage = serde_json::from_str(r#"{"t":"ping","c":12345}"#).unwrap();
        assert_eq!(m, RoomClientMessage::Ping { c: 12345.0 });
        assert_eq!(
            &*RoomServerMessage::Pong { c: 1.5, s: 7 }.text(),
            r#"{"t":"pong","c":1.5,"s":7}"#
        );
        assert_eq!(
            &*RoomServerMessage::Ended {
                reason: EndReason::Kicked
            }
            .text(),
            r#"{"t":"ended","reason":"kicked"}"#
        );
    }

    #[test]
    fn the_message_budget_drops_past_ten_a_second() {
        let mut b = Budget::messages();
        assert!((0..MESSAGES_PER_SECOND).all(|_| b.take()));
        assert!(!b.take());
    }

    #[test]
    fn the_reaction_budget_drops_past_five_in_two_seconds() {
        let mut b = Budget::reactions();
        assert!((0..REACTIONS_PER_WINDOW).all(|_| b.take()));
        assert!(!b.take());
        // the window slides
        b.sent.iter_mut().for_each(|t| *t -= REACTION_WINDOW);
        assert!(b.take());
    }

    #[test]
    fn reaction_frames_match_the_contract() {
        let m: RoomClientMessage =
            serde_json::from_str(r#"{"t":"react","e":"thumbs_up"}"#).unwrap();
        assert_eq!(
            m,
            RoomClientMessage::React {
                e: Reaction::ThumbsUp
            }
        );
        // an emoji outside the set is not a valid frame
        assert!(serde_json::from_str::<RoomClientMessage>(r#"{"t":"react","e":"poop"}"#).is_err());
        assert_eq!(
            &*RoomServerMessage::Reaction {
                from: "m1".into(),
                name: "Sam".into(),
                e: Reaction::Fire
            }
            .text(),
            r#"{"t":"reaction","from":"m1","name":"Sam","e":"fire"}"#
        );
    }
}
