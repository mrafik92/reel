//! Watch together (#376): the room state machine.
//!
//! Every member of a room keeps their own playback session (their own decide, quality, audio and
//! subtitles). The server only keeps the room's clock: `position_s` at `at_server_ms`, playing,
//! paused or waiting, and a `rev` bumped on every change (design doc §3, ARCHITECTURE A121).
//!
//! This module is pure: no I/O, no timers and no system clock. Every function that depends on time
//! takes `now_ms` (server milliseconds), so the sync and buffering rules are tested with a fake
//! clock. The API (`api/src/watch.rs`) owns the sockets, the registry, ids and codes, access
//! checks and rate limits, and calls [`Room::tick`] a few times a second.
//!
//! Rules (design doc §3.4, §4.4):
//! - `play`, `pause`, `seek`, `skip` and `next` set the position and time, bump `rev` and yield an
//!   [`Activity`] entry. The last command processed wins.
//! - A member who reports buffering for more than [`BUFFERING_THRESHOLD_MS`] while the room plays
//!   moves the room to `waiting` (when `wait_for_buffering` is on). The room plays again when every
//!   member it waits for is ready, when anyone sends `play_without`, or after [`WAIT_TIMEOUT_MS`].
//! - After a seek (or skip) while playing, and after `next`, the room waits for every member
//!   (at most [`WAIT_TIMEOUT_MS`]) whether waiting is on or off.
//! - At most [`MAX_MEMBERS`] members (connections) and the last [`ACTIVITY_CAP`] activity entries.
//! - Lifetime (#418, ARCHITECTURE A136): a room nobody is connected to ends at once when everyone
//!   left on purpose ([`Room::leave`], [`Room::leave_user`]). It waits [`EMPTY_TTL_MS`] only for
//!   people who may still come back: someone whose connection dropped ([`Room::drop_member`]), and
//!   someone admitted who hasn't connected yet (the host of a new room, [`Room::expect`]).

use std::collections::{HashMap, HashSet, VecDeque};

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// Members (connections) per room.
pub const MAX_MEMBERS: usize = 8;
/// Activity entries kept per room.
pub const ACTIVITY_CAP: usize = 50;
/// Buffering longer than this makes the room wait (when waiting is on).
pub const BUFFERING_THRESHOLD_MS: i64 = 1_500;
/// A wait never lasts longer than this.
pub const WAIT_TIMEOUT_MS: i64 = 20_000;
/// How long an empty room waits for someone who may come back: a member whose connection dropped
/// (network, reload, a TV asleep), or someone admitted who hasn't connected yet. A room everyone
/// left on purpose ends at once.
pub const EMPTY_TTL_MS: i64 = 5 * 60_000;
/// Beyond this drift from the room's target a member is `catching_up`.
pub const DRIFT_S: f64 = 2.0;
/// A waited-for member counts as ready only when it reports a position this close to the room's
/// (a stale "ready" sent before the member saw the seek doesn't end the wait). Wider than
/// [`DRIFT_S`] because a direct-play seek lands on a keyframe.
pub const READY_TOLERANCE_S: f64 = 3.0;

/// A member is one connection; a user on two devices is two members. The API assigns the id.
pub type MemberId = String;
// The wire structs below spell member ids as `String`: utoipa would otherwise emit a `String` schema
// for the alias.

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PlayState {
    Playing,
    Paused,
    Waiting,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum MemberStatus {
    InSync,
    Buffering,
    Paused,
    CatchingUp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SkipKind {
    Intro,
    Credits,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActivityKind {
    Play,
    Pause,
    Seek,
    SkipIntro,
    SkipCredits,
    Next,
    PlayWithout,
    Join,
    Leave,
    Kick,
}

/// One line of the room's activity ("Sam paused at 1:01:50"). For `join`, `leave` and `kick`,
/// `from` / `name` are the member who joined, left or was removed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Activity {
    pub from: String,
    pub name: String,
    pub kind: ActivityKind,
    /// Seconds into the title where it happened (the new position for a seek or skip).
    pub pos: f64,
    /// Server milliseconds.
    pub at_ms: i64,
}

/// The room as sent to clients (`state{room}`). Target position: `position_s + (server_now −
/// at_server_ms) / 1000` while `playing`, else `position_s`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct RoomView {
    pub id: String,
    pub code: String,
    /// Member id of the host (empty only while nobody is connected).
    pub host: String,
    pub file_id: i64,
    pub item_id: i64,
    pub state: PlayState,
    /// Members the room is waiting for (empty unless `waiting`).
    pub waiting_for: Vec<String>,
    pub position_s: f64,
    pub at_server_ms: i64,
    pub rev: u64,
    pub wait_for_buffering: bool,
}

/// One member as sent to clients (`members{…}`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct MemberView {
    pub id: String,
    pub user_id: i64,
    pub name: String,
    /// The device name of the member's session.
    pub device: String,
    pub host: bool,
    pub status: MemberStatus,
    /// The member's position now, in seconds.
    pub pos: f64,
}

/// A command from a member (`next` is [`Room::next`]: the API resolves the next episode).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Command {
    Play,
    Pause,
    Seek { pos: f64 },
    Skip { pos: f64, kind: SkipKind },
    PlayWithout,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum RoomError {
    #[error("the room is full")]
    Full,
    #[error("not a member of this room")]
    NotMember,
    #[error("only the host can do that")]
    NotHost,
    #[error("the host can't remove themselves")]
    KickSelf,
    #[error("that person isn't in this room")]
    NoSuchUser,
    #[error("you were removed from this room")]
    Kicked,
    #[error("member id already in use")]
    DuplicateMember,
    #[error("position must be a finite number of seconds")]
    BadPosition,
}

/// What a call changed, so the API knows what to send: `state{room}` when `state`, `members{…}`
/// when `members`, and one `activity` message per entry.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Change {
    pub state: bool,
    pub members: bool,
    pub activity: Vec<Activity>,
}

impl Change {
    pub fn is_empty(&self) -> bool {
        !self.state && !self.members && self.activity.is_empty()
    }
}

/// A room being created.
#[derive(Debug, Clone)]
pub struct NewRoom {
    pub id: String,
    pub code: String,
    pub host_user: i64,
    pub file_id: i64,
    pub item_id: i64,
    /// Where the room starts (the host's position), in seconds.
    pub start_s: f64,
    pub wait_for_buffering: bool,
}

/// A member joining (one socket connection).
#[derive(Debug, Clone)]
pub struct NewMember {
    pub id: MemberId,
    pub user_id: i64,
    pub name: String,
    pub device: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WaitReason {
    /// A member buffered: ends early when waiting is switched off.
    Buffering,
    /// After a seek or `next`: applies whether waiting is on or off.
    Sync,
}

#[derive(Debug, Clone, PartialEq)]
enum Phase {
    Playing,
    Paused,
    Waiting {
        waiting_for: Vec<MemberId>,
        since_ms: i64,
        reason: WaitReason,
    },
}

#[derive(Debug, Clone)]
struct Member {
    id: MemberId,
    user_id: i64,
    name: String,
    device: String,
    /// Last reported position and when it arrived.
    pos: f64,
    pos_at_ms: i64,
    buffering: bool,
    ready: bool,
    /// Since when the member reports buffering (server time).
    buffering_since: Option<i64>,
    /// Buffering doesn't make the room wait for this member until it reports ready: it just
    /// joined, or the room stopped waiting for it (timeout, `play_without`).
    excused: bool,
    last_seen_ms: i64,
}

impl Member {
    fn is_ready(&self) -> bool {
        self.ready && !self.buffering
    }
}

/// One room. Members are kept in join order (the earliest joiner is first).
#[derive(Debug, Clone)]
pub struct Room {
    id: String,
    code: String,
    file_id: i64,
    item_id: i64,
    phase: Phase,
    position_s: f64,
    at_server_ms: i64,
    rev: u64,
    wait_for_buffering: bool,
    /// The host's account. The host member is this user's earliest connection.
    host_user: i64,
    members: Vec<Member>,
    activity: VecDeque<Activity>,
    /// Users the host removed: they can't join again unless the host invites them.
    kicked: HashSet<i64>,
    /// Set while nobody is connected (from creation until the first join).
    empty_since: Option<i64>,
    /// People who may still come back, and since when: dropped without leaving, or admitted and
    /// not connected yet. Leaving on purpose (or being removed) takes a person off.
    away: HashMap<i64, i64>,
}

impl Room {
    /// A new, paused room with nobody connected yet; the host account becomes host when it
    /// connects.
    pub fn new(new: NewRoom, now_ms: i64) -> Self {
        Self {
            id: new.id,
            code: new.code,
            file_id: new.file_id,
            item_id: new.item_id,
            phase: Phase::Paused,
            position_s: clean_pos(new.start_s).unwrap_or(0.0),
            at_server_ms: now_ms,
            rev: 1,
            wait_for_buffering: new.wait_for_buffering,
            host_user: new.host_user,
            members: Vec::new(),
            activity: VecDeque::new(),
            kicked: HashSet::new(),
            empty_since: Some(now_ms),
            // the host is on the way: the room waits for them like for a dropped member
            away: HashMap::from([(new.host_user, now_ms)]),
        }
    }

    pub fn id(&self) -> &str {
        &self.id
    }
    pub fn code(&self) -> &str {
        &self.code
    }
    pub fn file_id(&self) -> i64 {
        self.file_id
    }
    pub fn item_id(&self) -> i64 {
        self.item_id
    }
    pub fn rev(&self) -> u64 {
        self.rev
    }
    pub fn host_user(&self) -> i64 {
        self.host_user
    }
    pub fn wait_for_buffering(&self) -> bool {
        self.wait_for_buffering
    }
    pub fn state(&self) -> PlayState {
        match self.phase {
            Phase::Playing => PlayState::Playing,
            Phase::Paused => PlayState::Paused,
            Phase::Waiting { .. } => PlayState::Waiting,
        }
    }
    pub fn member_count(&self) -> usize {
        self.members.len()
    }
    pub fn is_member(&self, id: &str) -> bool {
        self.members.iter().any(|m| m.id == id)
    }
    /// Member ids in join order.
    pub fn member_ids(&self) -> Vec<MemberId> {
        self.members.iter().map(|m| m.id.clone()).collect()
    }
    /// A member's name (reactions, #524).
    pub fn member_name(&self, id: &str) -> Option<String> {
        self.member(id).map(|m| m.name.clone())
    }
    /// The account behind a member.
    pub fn member_user(&self, id: &str) -> Option<i64> {
        self.member(id).map(|m| m.user_id)
    }
    /// Distinct accounts connected, in join order.
    pub fn user_ids(&self) -> Vec<i64> {
        let mut out = Vec::new();
        for m in &self.members {
            if !out.contains(&m.user_id) {
                out.push(m.user_id);
            }
        }
        out
    }
    pub fn was_kicked(&self, user_id: i64) -> bool {
        self.kicked.contains(&user_id)
    }
    /// The host lets a removed user back in (by inviting them again).
    pub fn allow(&mut self, user_id: i64) {
        self.kicked.remove(&user_id);
    }

    /// Where the title is now: moves with the clock only while playing.
    pub fn target(&self, now_ms: i64) -> f64 {
        match self.phase {
            Phase::Playing => self.position_s + (now_ms - self.at_server_ms).max(0) as f64 / 1000.0,
            _ => self.position_s,
        }
    }

    /// The host's member id: the earliest connection of the host's account.
    pub fn host_member(&self) -> Option<&str> {
        self.members
            .iter()
            .find(|m| m.user_id == self.host_user)
            .map(|m| m.id.as_str())
    }

    pub fn view(&self) -> RoomView {
        RoomView {
            id: self.id.clone(),
            code: self.code.clone(),
            host: self.host_member().unwrap_or_default().to_string(),
            file_id: self.file_id,
            item_id: self.item_id,
            state: self.state(),
            waiting_for: match &self.phase {
                Phase::Waiting { waiting_for, .. } => waiting_for.clone(),
                _ => Vec::new(),
            },
            position_s: self.position_s,
            at_server_ms: self.at_server_ms,
            rev: self.rev,
            wait_for_buffering: self.wait_for_buffering,
        }
    }

    pub fn members_view(&self, now_ms: i64) -> Vec<MemberView> {
        let host = self.host_member().map(str::to_string);
        self.members
            .iter()
            .map(|m| MemberView {
                id: m.id.clone(),
                user_id: m.user_id,
                name: m.name.clone(),
                device: m.device.clone(),
                host: host.as_deref() == Some(m.id.as_str()),
                status: self.status_of(m, now_ms),
                pos: self.pos_of(m, now_ms),
            })
            .collect()
    }

    /// The recent activity, oldest first.
    pub fn activity(&self) -> Vec<Activity> {
        self.activity.iter().cloned().collect()
    }

    /// The room ends: nobody is connected, and nobody who may come back dropped off (or was
    /// admitted) in the last [`EMPTY_TTL_MS`]. Right away when everyone left on purpose.
    pub fn expired(&self, now_ms: i64) -> bool {
        self.members.is_empty() && self.away.values().all(|&t| now_ms - t >= EMPTY_TTL_MS)
    }

    /// When the last member left (or the room was created, before anyone joined).
    pub fn empty_since(&self) -> Option<i64> {
        self.empty_since
    }

    /// People not connected who may still come back (dropped off, or admitted and not connected
    /// yet within [`EMPTY_TTL_MS`]), in user-id order.
    pub fn away_users(&self, now_ms: i64) -> Vec<i64> {
        let mut out: Vec<i64> = self
            .away
            .iter()
            .filter(|&(u, &t)| {
                now_ms - t < EMPTY_TTL_MS && !self.members.iter().any(|m| m.user_id == *u)
            })
            .map(|(u, _)| *u)
            .collect();
        out.sort_unstable();
        out
    }

    /// Someone admitted by the API who will connect shortly (joined by code or invite): an empty
    /// room waits for them like for a dropped member.
    pub fn expect(&mut self, user_id: i64, now_ms: i64) {
        if !self.members.iter().any(|m| m.user_id == user_id) {
            self.away.insert(user_id, now_ms);
        }
    }

    /// A member's last report (the API uses it to tell when a socket went quiet).
    pub fn last_seen(&self, id: &str) -> Option<i64> {
        self.member(id).map(|m| m.last_seen_ms)
    }

    // ---- membership ----

    pub fn join(&mut self, new: NewMember, now_ms: i64) -> Result<Change, RoomError> {
        if self.kicked.contains(&new.user_id) {
            return Err(RoomError::Kicked);
        }
        if self.is_member(&new.id) {
            return Err(RoomError::DuplicateMember);
        }
        if self.members.len() >= MAX_MEMBERS {
            return Err(RoomError::Full);
        }
        let mut change = self.tick(now_ms);
        let host_before = self.host_member().map(str::to_string);
        // the host's account always holds the host while anyone is connected
        if host_before.is_none() {
            self.host_user = new.user_id;
        }
        let entry = self.log(&new.id, &new.name, ActivityKind::Join, now_ms);
        self.members.push(Member {
            id: new.id,
            user_id: new.user_id,
            name: new.name,
            device: new.device,
            pos: self.target(now_ms),
            pos_at_ms: now_ms,
            buffering: false,
            ready: false,
            buffering_since: None,
            excused: true,
            last_seen_ms: now_ms,
        });
        self.away.remove(&new.user_id);
        self.empty_since = None;
        if self.host_member().map(str::to_string) != host_before {
            self.bump();
            change.state = true;
        }
        change.members = true;
        change.activity.push(entry);
        Ok(change)
    }

    /// A member left on purpose (Leave room, or closed the player). The person isn't expected
    /// back, so a room everyone left this way ends at once ([`Room::expired`]).
    pub fn leave(&mut self, id: &str, now_ms: i64) -> Change {
        self.part(id, now_ms, false)
    }

    /// A member's connection dropped without a leave (network, reload, a TV asleep): an empty
    /// room waits [`EMPTY_TTL_MS`] for them to come back.
    pub fn drop_member(&mut self, id: &str, now_ms: i64) -> Change {
        self.part(id, now_ms, true)
    }

    /// Every connection of `user_id` leaves on purpose (leave on every device, lost access).
    /// Returns the member ids that left.
    pub fn leave_user(&mut self, user_id: i64, now_ms: i64) -> (Vec<MemberId>, Change) {
        let ids: Vec<MemberId> = self
            .members
            .iter()
            .filter(|m| m.user_id == user_id)
            .map(|m| m.id.clone())
            .collect();
        let mut change = self.tick(now_ms);
        for id in &ids {
            change.merge(self.part(id, now_ms, false));
        }
        self.away.remove(&user_id);
        (ids, change)
    }

    fn part(&mut self, id: &str, now_ms: i64, may_return: bool) -> Change {
        let mut change = self.tick(now_ms);
        let Some(m) = self.remove(id, now_ms, &mut change) else {
            return change;
        };
        if may_return {
            self.away.insert(m.user_id, now_ms);
        } else {
            self.away.remove(&m.user_id);
        }
        change
            .activity
            .push(self.log(&m.id, &m.name, ActivityKind::Leave, now_ms));
        change
    }

    /// The host removes every connection of `target_user`; they can't join again unless the host
    /// invites them. Returns the removed member ids (empty when the user wasn't connected).
    pub fn kick_user(
        &mut self,
        by_user: i64,
        target_user: i64,
        now_ms: i64,
    ) -> Result<(Vec<MemberId>, Change), RoomError> {
        if by_user != self.host_user {
            return Err(RoomError::NotHost);
        }
        if target_user == by_user {
            return Err(RoomError::KickSelf);
        }
        let mut change = self.tick(now_ms);
        self.kicked.insert(target_user);
        self.away.remove(&target_user);
        let ids: Vec<MemberId> = self
            .members
            .iter()
            .filter(|m| m.user_id == target_user)
            .map(|m| m.id.clone())
            .collect();
        for id in &ids {
            if let Some(m) = self.remove(id, now_ms, &mut change) {
                change
                    .activity
                    .push(self.log(&m.id, &m.name, ActivityKind::Kick, now_ms));
            }
        }
        Ok((ids, change))
    }

    /// The host switches waiting for buffering (D4). Switching it off ends a buffering wait (not a
    /// wait after a seek).
    pub fn set_wait_for_buffering(
        &mut self,
        by_user: i64,
        on: bool,
        now_ms: i64,
    ) -> Result<Change, RoomError> {
        if by_user != self.host_user {
            return Err(RoomError::NotHost);
        }
        let mut change = self.tick(now_ms);
        if self.wait_for_buffering == on {
            return Ok(change);
        }
        self.wait_for_buffering = on;
        if !on
            && let Phase::Waiting {
                reason: WaitReason::Buffering,
                ..
            } = self.phase
        {
            self.end_wait(now_ms);
        }
        self.bump();
        change.state = true;
        change.members = true;
        Ok(change)
    }

    // ---- commands ----

    pub fn command(&mut self, by: &str, cmd: Command, now_ms: i64) -> Result<Change, RoomError> {
        let (by_id, by_name) = {
            let m = self.member(by).ok_or(RoomError::NotMember)?;
            (m.id.clone(), m.name.clone())
        };
        if matches!(cmd, Command::Seek { pos } | Command::Skip { pos, .. } if !pos.is_finite()) {
            return Err(RoomError::BadPosition);
        }
        let mut change = self.tick(now_ms);
        let kind = match cmd {
            Command::Play => match self.phase {
                Phase::Playing => return Ok(change),
                Phase::Paused => {
                    self.start_playing(now_ms);
                    ActivityKind::Play
                }
                // play during a wait is "play without": the waited-for catch up by themselves
                Phase::Waiting { .. } => {
                    self.end_wait(now_ms);
                    ActivityKind::Play
                }
            },
            Command::PlayWithout => match self.phase {
                Phase::Waiting { .. } => {
                    self.end_wait(now_ms);
                    ActivityKind::PlayWithout
                }
                _ => return Ok(change),
            },
            Command::Pause => match self.phase {
                Phase::Paused => return Ok(change),
                _ => {
                    self.position_s = self.target(now_ms);
                    self.at_server_ms = now_ms;
                    self.phase = Phase::Paused;
                    ActivityKind::Pause
                }
            },
            Command::Seek { pos } => {
                self.seek_to(pos.max(0.0), now_ms);
                ActivityKind::Seek
            }
            Command::Skip { pos, kind } => {
                self.seek_to(pos.max(0.0), now_ms);
                match kind {
                    SkipKind::Intro => ActivityKind::SkipIntro,
                    SkipKind::Credits => ActivityKind::SkipCredits,
                }
            }
        };
        self.bump();
        change.state = true;
        change.members = true;
        let pos = self.position_s;
        change
            .activity
            .push(self.log_at(&by_id, &by_name, kind, pos, now_ms));
        Ok(change)
    }

    /// The room moves to another title (the next episode, resolved and access-checked by the
    /// API) at `start_s` (0, or the episode's start in a multi-episode file), and it waits for
    /// every member to open it, then plays.
    pub fn next(
        &mut self,
        by: &str,
        file_id: i64,
        item_id: i64,
        start_s: f64,
        now_ms: i64,
    ) -> Result<Change, RoomError> {
        let start_s = clean_pos(start_s).ok_or(RoomError::BadPosition)?;
        let (by_id, by_name) = {
            let m = self.member(by).ok_or(RoomError::NotMember)?;
            (m.id.clone(), m.name.clone())
        };
        let mut change = self.tick(now_ms);
        self.file_id = file_id;
        self.item_id = item_id;
        self.position_s = start_s;
        self.at_server_ms = now_ms;
        self.wait_for_everyone(now_ms);
        self.bump();
        change.state = true;
        change.members = true;
        change
            .activity
            .push(self.log_at(&by_id, &by_name, ActivityKind::Next, start_s, now_ms));
        Ok(change)
    }

    /// A member's report: its player's position, whether it is stalled, and whether it can play.
    pub fn status(
        &mut self,
        id: &str,
        pos: f64,
        buffering: bool,
        ready: bool,
        now_ms: i64,
    ) -> Result<Change, RoomError> {
        let pos = clean_pos(pos).ok_or(RoomError::BadPosition)?;
        let member = self
            .members
            .iter()
            .position(|m| m.id == id)
            .ok_or(RoomError::NotMember)?;
        let mut change = self.tick(now_ms);
        let room_pos = self.position_s;
        let m = &mut self.members[member];
        let before = (m.buffering, m.ready);
        m.pos = pos;
        m.pos_at_ms = now_ms;
        m.last_seen_ms = now_ms;
        m.ready = ready;
        if buffering && !m.buffering {
            m.buffering_since = Some(now_ms);
        } else if !buffering {
            m.buffering_since = None;
        }
        m.buffering = buffering;
        let is_ready = m.is_ready();
        if is_ready {
            m.excused = false;
        }
        if before != (m.buffering, m.ready) {
            change.members = true;
        }
        // a waited-for member is done once it is ready at the room's position
        if is_ready
            && (pos - room_pos).abs() <= READY_TOLERANCE_S
            && let Phase::Waiting { waiting_for, .. } = &mut self.phase
            && let Some(i) = waiting_for.iter().position(|w| w == id)
        {
            waiting_for.remove(i);
            if waiting_for.is_empty() {
                self.start_playing(now_ms);
            }
            self.bump();
            change.state = true;
            change.members = true;
        }
        // a member stalled past the threshold right now (no need to wait for the next tick)
        let more = self.tick(now_ms);
        change.merge(more);
        Ok(change)
    }

    /// Applies the timers: a buffering member past [`BUFFERING_THRESHOLD_MS`] starts a wait, and a
    /// wait past [`WAIT_TIMEOUT_MS`] ends. Call it a few times a second; every other call runs it
    /// first too.
    pub fn tick(&mut self, now_ms: i64) -> Change {
        let mut change = Change::default();
        match &self.phase {
            Phase::Waiting { since_ms, .. } if now_ms - since_ms >= WAIT_TIMEOUT_MS => {
                self.end_wait(now_ms);
                self.bump();
                change.state = true;
                change.members = true;
            }
            Phase::Playing if self.wait_for_buffering => {
                let target = self.target(now_ms);
                let stalled: Vec<(MemberId, f64)> = self
                    .members
                    .iter()
                    .filter(|m| {
                        !m.excused
                            && m.buffering_since
                                .is_some_and(|s| now_ms - s >= BUFFERING_THRESHOLD_MS)
                    })
                    .map(|m| (m.id.clone(), m.pos))
                    .collect();
                if !stalled.is_empty() {
                    // pause where the stalled member is, unless it was far off anyway
                    let at = stalled
                        .iter()
                        .map(|(_, pos)| {
                            if (pos - target).abs() <= DRIFT_S {
                                *pos
                            } else {
                                target
                            }
                        })
                        .fold(target, f64::min);
                    let waiting_for = stalled.into_iter().map(|(id, _)| id).collect();
                    self.position_s = at;
                    self.at_server_ms = now_ms;
                    self.phase = Phase::Waiting {
                        waiting_for,
                        since_ms: now_ms,
                        reason: WaitReason::Buffering,
                    };
                    self.bump();
                    change.state = true;
                    change.members = true;
                }
            }
            _ => {}
        }
        change
    }

    // ---- internals ----

    fn member(&self, id: &str) -> Option<&Member> {
        self.members.iter().find(|m| m.id == id)
    }

    fn bump(&mut self) {
        self.rev += 1;
    }

    fn seek_to(&mut self, pos: f64, now_ms: i64) {
        self.position_s = pos;
        self.at_server_ms = now_ms;
        match self.phase {
            // paused stays paused: everyone seeks and waits for "play"
            Phase::Paused => {}
            // everyone buffers at once: wait for all of them, then play from the same point
            Phase::Playing | Phase::Waiting { .. } => self.wait_for_everyone(now_ms),
        }
    }

    fn wait_for_everyone(&mut self, now_ms: i64) {
        for m in &mut self.members {
            // a report sent before the member saw the change must not count as ready
            m.ready = false;
            m.buffering_since = None;
        }
        self.phase = Phase::Waiting {
            waiting_for: self.members.iter().map(|m| m.id.clone()).collect(),
            since_ms: now_ms,
            reason: WaitReason::Sync,
        };
        if self.members.is_empty() {
            self.start_playing(now_ms);
        }
    }

    /// Ends a wait and plays from where it waited; members still not ready are excused and catch
    /// up by themselves.
    fn end_wait(&mut self, now_ms: i64) {
        if let Phase::Waiting { waiting_for, .. } = &self.phase {
            let left = waiting_for.clone();
            for m in self.members.iter_mut().filter(|m| left.contains(&m.id)) {
                if !m.is_ready() {
                    m.excused = true;
                }
            }
        }
        self.start_playing(now_ms);
    }

    fn start_playing(&mut self, now_ms: i64) {
        self.at_server_ms = now_ms;
        self.phase = Phase::Playing;
        // a member stalled since before gets the full threshold again
        for m in &mut self.members {
            if m.buffering {
                m.buffering_since = Some(now_ms);
            }
        }
    }

    fn remove(&mut self, id: &str, now_ms: i64, change: &mut Change) -> Option<Member> {
        let i = self.members.iter().position(|m| m.id == id)?;
        let host_before = self.host_member().map(str::to_string);
        let m = self.members.remove(i);
        change.members = true;
        // nobody of the host's account left: the earliest joiner becomes host
        if self.host_member().is_none()
            && let Some(first) = self.members.first()
        {
            self.host_user = first.user_id;
        }
        if self.host_member().map(str::to_string) != host_before {
            self.bump();
            change.state = true;
        }
        if let Phase::Waiting { waiting_for, .. } = &mut self.phase
            && let Some(w) = waiting_for.iter().position(|w| w == id)
        {
            waiting_for.remove(w);
            if waiting_for.is_empty() {
                self.start_playing(now_ms);
            }
            if !change.state {
                self.bump();
                change.state = true;
            }
        }
        if self.members.is_empty() {
            self.empty_since = Some(now_ms);
        }
        Some(m)
    }

    fn log(&mut self, from: &str, name: &str, kind: ActivityKind, now_ms: i64) -> Activity {
        let pos = self.target(now_ms);
        self.log_at(from, name, kind, pos, now_ms)
    }

    fn log_at(
        &mut self,
        from: &str,
        name: &str,
        kind: ActivityKind,
        pos: f64,
        now_ms: i64,
    ) -> Activity {
        let entry = Activity {
            from: from.to_string(),
            name: name.to_string(),
            kind,
            pos,
            at_ms: now_ms,
        };
        if self.activity.len() >= ACTIVITY_CAP {
            self.activity.pop_front();
        }
        self.activity.push_back(entry.clone());
        entry
    }

    fn pos_of(&self, m: &Member, now_ms: i64) -> f64 {
        if matches!(self.phase, Phase::Playing) && m.is_ready() {
            m.pos + (now_ms - m.pos_at_ms).max(0) as f64 / 1000.0
        } else {
            m.pos
        }
    }

    fn status_of(&self, m: &Member, now_ms: i64) -> MemberStatus {
        if !m.is_ready() {
            MemberStatus::Buffering
        } else if (self.pos_of(m, now_ms) - self.target(now_ms)).abs() > DRIFT_S {
            MemberStatus::CatchingUp
        } else if matches!(self.phase, Phase::Playing) {
            MemberStatus::InSync
        } else {
            MemberStatus::Paused
        }
    }
}

impl Change {
    fn merge(&mut self, other: Change) {
        self.state |= other.state;
        self.members |= other.members;
        self.activity.extend(other.activity);
    }
}

fn clean_pos(pos: f64) -> Option<f64> {
    pos.is_finite().then_some(pos.max(0.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_000_000;

    fn room_with(wait_for_buffering: bool) -> Room {
        Room::new(
            NewRoom {
                id: "r1".into(),
                code: "K7Q4MD".into(),
                host_user: 1,
                file_id: 10,
                item_id: 20,
                start_s: 0.0,
                wait_for_buffering,
            },
            T0,
        )
    }

    fn room() -> Room {
        room_with(true)
    }

    fn member(id: &str, user: i64) -> NewMember {
        NewMember {
            id: id.into(),
            user_id: user,
            name: format!("user{user}"),
            device: "TV".into(),
        }
    }

    /// Host `a` (user 1) and `b` (user 2), both ready at 0 s, room paused.
    fn two() -> Room {
        let mut r = room();
        r.join(member("a", 1), T0).unwrap();
        r.join(member("b", 2), T0).unwrap();
        r.status("a", 0.0, false, true, T0).unwrap();
        r.status("b", 0.0, false, true, T0).unwrap();
        r
    }

    fn kinds(c: &Change) -> Vec<ActivityKind> {
        c.activity.iter().map(|a| a.kind).collect()
    }

    #[test]
    fn play_pause_seek_set_the_clock_and_bump_rev() {
        let mut r = two();
        let rev = r.rev();
        let c = r.command("a", Command::Play, T0 + 1_000).unwrap();
        assert!(c.state);
        assert_eq!(kinds(&c), [ActivityKind::Play]);
        assert_eq!(r.state(), PlayState::Playing);
        assert_eq!(r.rev(), rev + 1);
        assert_eq!(r.view().at_server_ms, T0 + 1_000);
        // the target moves with the clock while playing …
        assert_eq!(r.target(T0 + 11_000), 10.0);
        let c = r.command("b", Command::Pause, T0 + 11_000).unwrap();
        assert_eq!(c.activity[0].pos, 10.0);
        assert_eq!(c.activity[0].from, "b");
        assert_eq!(c.activity[0].name, "user2");
        assert_eq!(r.rev(), rev + 2);
        // … and stands still while paused
        assert_eq!(r.target(T0 + 99_000), 10.0);
        // a paused seek stays paused
        let c = r
            .command("a", Command::Seek { pos: 60.0 }, T0 + 12_000)
            .unwrap();
        assert_eq!(kinds(&c), [ActivityKind::Seek]);
        assert_eq!(r.state(), PlayState::Paused);
        assert_eq!(r.target(T0 + 50_000), 60.0);
        assert_eq!(r.rev(), rev + 3);
    }

    #[test]
    fn repeated_commands_are_no_ops_without_a_rev() {
        let mut r = two();
        let rev = r.rev();
        assert!(r.command("a", Command::Pause, T0).unwrap().is_empty());
        assert!(r.command("a", Command::PlayWithout, T0).unwrap().is_empty());
        r.command("a", Command::Play, T0).unwrap();
        assert!(r.command("b", Command::Play, T0 + 5).unwrap().is_empty());
        assert_eq!(r.rev(), rev + 1);
    }

    #[test]
    fn the_last_command_wins_and_rev_orders_them() {
        let mut r = two();
        r.command("a", Command::Play, T0).unwrap();
        let mut revs = vec![r.rev()];
        // two members at the same instant: the one processed last wins
        r.command("a", Command::Pause, T0 + 5_000).unwrap();
        revs.push(r.rev());
        r.command("b", Command::Play, T0 + 5_000).unwrap();
        revs.push(r.rev());
        assert!(revs.windows(2).all(|w| w[0] < w[1]));
        assert_eq!(r.state(), PlayState::Playing);
        assert_eq!(r.target(T0 + 6_000), 6.0);
    }

    #[test]
    fn bad_positions_and_strangers_are_refused() {
        let mut r = two();
        let rev = r.rev();
        assert_eq!(
            r.command("a", Command::Seek { pos: f64::NAN }, T0),
            Err(RoomError::BadPosition)
        );
        assert_eq!(
            r.command("zz", Command::Play, T0),
            Err(RoomError::NotMember)
        );
        assert_eq!(
            r.status("zz", 1.0, false, true, T0),
            Err(RoomError::NotMember)
        );
        assert_eq!(r.rev(), rev);
        // negative seeks clamp to the start
        r.command("a", Command::Seek { pos: -5.0 }, T0).unwrap();
        assert_eq!(r.target(T0), 0.0);
    }

    #[test]
    fn rejected_messages_do_not_advance_the_room_timers() {
        let mut r = two();
        r.command("a", Command::Play, T0).unwrap();
        r.status("b", 0.0, true, false, T0).unwrap();
        let rev = r.rev();
        let after_threshold = T0 + BUFFERING_THRESHOLD_MS;
        assert_eq!(
            r.command("a", Command::Seek { pos: f64::NAN }, after_threshold),
            Err(RoomError::BadPosition)
        );
        assert_eq!(
            r.status("stranger", 0.0, false, true, after_threshold),
            Err(RoomError::NotMember)
        );
        assert_eq!(r.rev(), rev);
        assert!(r.tick(after_threshold).state);
    }

    #[test]
    fn skip_is_a_seek_with_a_reason() {
        let mut r = two();
        let c = r
            .command(
                "b",
                Command::Skip {
                    pos: 95.0,
                    kind: SkipKind::Intro,
                },
                T0,
            )
            .unwrap();
        assert_eq!(kinds(&c), [ActivityKind::SkipIntro]);
        assert_eq!(c.activity[0].pos, 95.0);
        let c = r
            .command(
                "b",
                Command::Skip {
                    pos: 2500.0,
                    kind: SkipKind::Credits,
                },
                T0,
            )
            .unwrap();
        assert_eq!(kinds(&c), [ActivityKind::SkipCredits]);
        assert_eq!(r.target(T0), 2500.0);
    }

    #[test]
    fn member_status_follows_their_reports_and_the_target() {
        let mut r = two();
        r.command("a", Command::Play, T0).unwrap();
        // a: 0.2 s behind, b: 5 s behind
        r.status("a", 9.8, false, true, T0 + 10_000).unwrap();
        r.status("b", 5.0, false, true, T0 + 10_000).unwrap();
        let v = r.members_view(T0 + 11_000);
        assert_eq!(v[0].status, MemberStatus::InSync);
        assert!(v[0].host && !v[1].host);
        assert!((v[0].pos - 10.8).abs() < 1e-9, "extrapolated while playing");
        assert_eq!(v[1].status, MemberStatus::CatchingUp);
        r.status("b", 10.0, true, true, T0 + 11_000).unwrap();
        assert_eq!(
            r.members_view(T0 + 11_000)[1].status,
            MemberStatus::Buffering
        );
        r.command("a", Command::Pause, T0 + 11_000).unwrap();
        r.status("a", 11.0, false, true, T0 + 11_000).unwrap();
        assert_eq!(r.members_view(T0 + 12_000)[0].status, MemberStatus::Paused);
    }

    #[test]
    fn buffering_past_the_threshold_makes_the_room_wait_until_ready() {
        let mut r = two();
        r.command("a", Command::Play, T0).unwrap();
        r.status("b", 30.0, true, true, T0 + 30_000).unwrap();
        // 1.4 s: still playing
        assert!(r.tick(T0 + 31_400).is_empty());
        assert_eq!(r.state(), PlayState::Playing);
        // 1.5 s: waiting, paused at b's position
        let rev = r.rev();
        let c = r.tick(T0 + 31_500);
        assert!(c.state);
        assert_eq!(r.state(), PlayState::Waiting);
        assert_eq!(r.view().waiting_for, ["b"]);
        assert_eq!(r.target(T0 + 35_000), 30.0);
        assert_eq!(r.rev(), rev + 1);
        // a reports ready meanwhile: nothing changes
        r.status("a", 30.0, false, true, T0 + 32_000).unwrap();
        assert_eq!(r.state(), PlayState::Waiting);
        // b is ready: the room plays from where it waited
        let c = r.status("b", 30.0, false, true, T0 + 34_000).unwrap();
        assert!(c.state);
        assert_eq!(r.state(), PlayState::Playing);
        assert_eq!(r.target(T0 + 35_000), 31.0);
    }

    #[test]
    fn a_report_that_already_crossed_the_threshold_waits_at_once() {
        let mut r = two();
        r.command("a", Command::Play, T0).unwrap();
        r.status("b", 10.0, true, true, T0 + 10_000).unwrap();
        // the next report 2 s later starts the wait without a tick in between
        r.status("b", 10.0, true, true, T0 + 12_000).unwrap();
        assert_eq!(r.state(), PlayState::Waiting);
    }

    #[test]
    fn a_wait_ends_by_itself_after_20_s_and_the_member_is_excused() {
        let mut r = two();
        r.command("a", Command::Play, T0).unwrap();
        r.status("b", 10.0, true, true, T0 + 10_000).unwrap();
        r.tick(T0 + 11_500);
        assert_eq!(r.state(), PlayState::Waiting);
        assert!(r.tick(T0 + 31_499).is_empty());
        let c = r.tick(T0 + 31_500);
        assert!(c.state);
        assert_eq!(r.state(), PlayState::Playing);
        assert_eq!(r.target(T0 + 31_500), 10.0);
        // b still buffers but no longer holds the room …
        r.status("b", 10.0, true, true, T0 + 34_000).unwrap();
        r.tick(T0 + 40_000);
        assert_eq!(r.state(), PlayState::Playing);
        // … until it was ready once
        r.status("b", 18.0, false, true, T0 + 41_000).unwrap();
        r.status("b", 19.0, true, true, T0 + 42_000).unwrap();
        r.tick(T0 + 43_500);
        assert_eq!(r.state(), PlayState::Waiting);
    }

    #[test]
    fn anyone_can_play_without_the_waited_for_member() {
        let mut r = two();
        r.command("a", Command::Play, T0).unwrap();
        r.status("b", 10.0, true, true, T0 + 10_000).unwrap();
        r.tick(T0 + 12_000);
        let c = r.command("a", Command::PlayWithout, T0 + 13_000).unwrap();
        assert_eq!(kinds(&c), [ActivityKind::PlayWithout]);
        assert_eq!(r.state(), PlayState::Playing);
        assert_eq!(r.target(T0 + 14_000), 11.0);
        // b is excused while it keeps buffering
        r.tick(T0 + 20_000);
        assert_eq!(r.state(), PlayState::Playing);
    }

    #[test]
    fn with_waiting_off_the_room_keeps_playing() {
        let mut r = room_with(false);
        r.join(member("a", 1), T0).unwrap();
        r.join(member("b", 2), T0).unwrap();
        r.status("b", 0.0, false, true, T0).unwrap();
        r.command("a", Command::Play, T0).unwrap();
        r.status("b", 5.0, true, true, T0 + 5_000).unwrap();
        r.tick(T0 + 10_000);
        assert_eq!(r.state(), PlayState::Playing);
        assert_eq!(
            r.members_view(T0 + 10_000)[1].status,
            MemberStatus::Buffering
        );
    }

    #[test]
    fn switching_waiting_off_ends_a_buffering_wait_and_only_the_host_can() {
        let mut r = two();
        r.command("a", Command::Play, T0).unwrap();
        r.status("b", 10.0, true, true, T0 + 10_000).unwrap();
        r.tick(T0 + 12_000);
        assert_eq!(r.state(), PlayState::Waiting);
        assert_eq!(
            r.set_wait_for_buffering(2, false, T0 + 12_500),
            Err(RoomError::NotHost)
        );
        let c = r.set_wait_for_buffering(1, false, T0 + 13_000).unwrap();
        assert!(c.state);
        assert!(!r.view().wait_for_buffering);
        assert_eq!(r.state(), PlayState::Playing);
    }

    #[test]
    fn after_a_seek_the_room_waits_for_everyone_even_with_waiting_off() {
        for wait in [true, false] {
            let mut r = room_with(wait);
            r.join(member("a", 1), T0).unwrap();
            r.join(member("b", 2), T0).unwrap();
            r.status("a", 0.0, false, true, T0).unwrap();
            r.status("b", 0.0, false, true, T0).unwrap();
            r.command("a", Command::Play, T0).unwrap();
            r.command("b", Command::Seek { pos: 600.0 }, T0 + 10_000)
                .unwrap();
            assert_eq!(r.state(), PlayState::Waiting);
            assert_eq!(r.view().waiting_for, ["a", "b"]);
            // a stale "ready" from before the seek (far from 600 s) doesn't count
            r.status("a", 10.2, false, true, T0 + 10_050).unwrap();
            assert_eq!(r.view().waiting_for, ["a", "b"]);
            r.status("a", 600.0, true, false, T0 + 10_300).unwrap();
            r.status("a", 600.0, false, true, T0 + 11_000).unwrap();
            assert_eq!(r.view().waiting_for, ["b"]);
            // a keyframe away is close enough
            r.status("b", 598.5, false, true, T0 + 12_000).unwrap();
            assert_eq!(r.state(), PlayState::Playing, "wait={wait}");
            assert_eq!(r.target(T0 + 13_000), 601.0);
        }
    }

    #[test]
    fn a_seek_wait_also_ends_after_20_s() {
        let mut r = two();
        r.command("a", Command::Play, T0).unwrap();
        r.command("a", Command::Seek { pos: 100.0 }, T0 + 1_000)
            .unwrap();
        r.tick(T0 + 20_999);
        assert_eq!(r.state(), PlayState::Waiting);
        r.tick(T0 + 21_000);
        assert_eq!(r.state(), PlayState::Playing);
        assert_eq!(r.target(T0 + 22_000), 101.0);
    }

    #[test]
    fn next_moves_everyone_to_the_new_title_at_zero_and_waits() {
        let mut r = two();
        r.command("a", Command::Play, T0).unwrap();
        let c = r.next("b", 11, 21, 0.0, T0 + 2_000_000).unwrap();
        assert_eq!(kinds(&c), [ActivityKind::Next]);
        let v = r.view();
        assert_eq!((v.file_id, v.item_id, v.position_s), (11, 21, 0.0));
        assert_eq!(v.state, PlayState::Waiting);
        r.status("a", 0.0, false, true, T0 + 2_003_000).unwrap();
        r.status("b", 0.4, false, true, T0 + 2_004_000).unwrap();
        assert_eq!(r.state(), PlayState::Playing);
        assert_eq!(r.target(T0 + 2_005_000), 1.0);
    }

    #[test]
    fn a_waited_for_member_leaving_ends_the_wait() {
        let mut r = two();
        r.command("a", Command::Play, T0).unwrap();
        r.status("b", 10.0, true, true, T0 + 10_000).unwrap();
        r.tick(T0 + 12_000);
        let c = r.leave("b", T0 + 13_000);
        assert!(c.state);
        assert_eq!(kinds(&c), [ActivityKind::Leave]);
        assert_eq!(r.state(), PlayState::Playing);
    }

    #[test]
    fn the_host_passes_to_the_earliest_joiner() {
        let mut r = room();
        r.join(member("a", 1), T0).unwrap();
        r.join(member("b", 2), T0 + 1).unwrap();
        r.join(member("c", 3), T0 + 2).unwrap();
        r.join(member("a2", 1), T0 + 3).unwrap();
        assert_eq!(r.view().host, "a");
        // the host's account still has a device in the room: it keeps the host
        let rev = r.rev();
        let c = r.leave("a", T0 + 10);
        assert!(c.state);
        assert_eq!(r.view().host, "a2");
        assert_eq!(r.rev(), rev + 1);
        // now nobody of user 1 is left: b joined earliest
        r.leave("a2", T0 + 11);
        assert_eq!(r.view().host, "b");
        assert_eq!(r.host_user(), 2);
        assert!(r.members_view(T0)[0].host);
        // the old host coming back is a member like any other
        r.join(member("a3", 1), T0 + 12).unwrap();
        assert_eq!(r.view().host, "b");
    }

    #[test]
    fn the_creator_is_host_on_connect_and_an_empty_room_hands_over_on_join() {
        let mut r = room();
        assert_eq!(r.view().host, "");
        let rev = r.rev();
        let c = r.join(member("a", 1), T0).unwrap();
        assert!(c.state);
        assert_eq!(r.view().host, "a");
        assert!(r.rev() > rev);
        // the creator left and someone else is first back in
        r.leave("a", T0 + 1);
        r.join(member("b", 2), T0 + 2).unwrap();
        assert_eq!(r.view().host, "b");
    }

    #[test]
    fn kick_is_for_the_host_and_keeps_the_user_out() {
        let mut r = two();
        r.join(member("b2", 2), T0).unwrap();
        assert_eq!(r.kick_user(2, 1, T0), Err(RoomError::NotHost));
        assert_eq!(r.kick_user(1, 1, T0), Err(RoomError::KickSelf));
        let (ids, c) = r.kick_user(1, 2, T0 + 5).unwrap();
        assert_eq!(ids, ["b", "b2"]);
        assert_eq!(kinds(&c), [ActivityKind::Kick, ActivityKind::Kick]);
        assert_eq!(r.member_ids(), ["a"]);
        assert_eq!(r.join(member("b3", 2), T0 + 6), Err(RoomError::Kicked));
        // the host invites them again
        r.allow(2);
        r.join(member("b3", 2), T0 + 7).unwrap();
    }

    #[test]
    fn at_most_eight_members() {
        let mut r = room();
        for i in 0..MAX_MEMBERS {
            r.join(member(&format!("m{i}"), i as i64 + 1), T0).unwrap();
        }
        assert_eq!(r.join(member("x", 99), T0), Err(RoomError::Full));
        assert_eq!(r.join(member("m0", 1), T0), Err(RoomError::DuplicateMember));
        r.leave("m3", T0);
        r.join(member("x", 99), T0).unwrap();
    }

    #[test]
    fn activity_keeps_the_last_50() {
        let mut r = two();
        for i in 0..60 {
            r.command("a", Command::Seek { pos: i as f64 }, T0 + i)
                .unwrap();
        }
        let a = r.activity();
        assert_eq!(a.len(), ACTIVITY_CAP);
        assert_eq!(a.first().unwrap().pos, 10.0);
        assert_eq!(a.last().unwrap().pos, 59.0);
    }

    #[test]
    fn a_room_waits_5_minutes_for_a_member_who_dropped() {
        let mut r = room();
        // nobody ever joined: the host is on the way
        assert!(!r.expired(T0 + EMPTY_TTL_MS - 1));
        assert!(r.expired(T0 + EMPTY_TTL_MS));
        r.join(member("a", 1), T0 + 1_000).unwrap();
        assert!(!r.expired(T0 + 10 * EMPTY_TTL_MS));
        // the connection dropped (network, reload, TV asleep): not on purpose
        r.drop_member("a", T0 + 2_000);
        assert_eq!(r.empty_since(), Some(T0 + 2_000));
        assert!(!r.expired(T0 + 2_000 + EMPTY_TTL_MS - 1));
        assert!(r.expired(T0 + 2_000 + EMPTY_TTL_MS));
        // coming back in time keeps it
        r.join(member("a2", 1), T0 + 3_000).unwrap();
        assert_eq!(r.empty_since(), None);
        assert!(!r.expired(T0 + 3_000 + EMPTY_TTL_MS));
    }

    #[test]
    fn a_room_everyone_left_on_purpose_ends_at_once() {
        let mut r = two();
        r.leave("b", T0 + 1_000);
        assert!(!r.expired(T0 + 1_000));
        r.leave("a", T0 + 2_000);
        assert!(r.expired(T0 + 2_000));
        // leaving on every device at once does the same
        let mut r = two();
        r.join(member("a2", 1), T0).unwrap();
        r.leave("b", T0 + 1_000);
        let (ids, c) = r.leave_user(1, T0 + 2_000);
        assert_eq!(ids, ["a", "a2"]);
        assert_eq!(kinds(&c), [ActivityKind::Leave, ActivityKind::Leave]);
        assert!(r.expired(T0 + 2_000));
    }

    #[test]
    fn a_room_waits_for_a_dropped_member_after_the_others_left_on_purpose() {
        let mut r = two();
        // b's TV went to sleep, then a left on purpose: the room waits for b
        r.drop_member("b", T0 + 1_000);
        r.leave("a", T0 + 2_000);
        assert!(!r.expired(T0 + 2_000));
        assert!(!r.expired(T0 + 1_000 + EMPTY_TTL_MS - 1));
        assert!(r.expired(T0 + 1_000 + EMPTY_TTL_MS));
        // a drop long ago doesn't hold a room the rest left later
        let mut r = two();
        r.drop_member("b", T0);
        r.leave("a", T0 + 2 * EMPTY_TTL_MS);
        assert!(r.expired(T0 + 2 * EMPTY_TTL_MS));
        // a dropped person who then leaves (on another device) isn't waited for
        let mut r = two();
        r.drop_member("b", T0 + 1_000);
        r.leave_user(2, T0 + 1_500);
        r.leave("a", T0 + 2_000);
        assert!(r.expired(T0 + 2_000));
    }

    #[test]
    fn away_users_are_the_people_who_may_come_back() {
        let mut r = two();
        assert!(r.away_users(T0).is_empty());
        r.drop_member("b", T0 + 1_000);
        assert_eq!(r.away_users(T0 + 1_000), [2]);
        assert!(r.away_users(T0 + 1_000 + EMPTY_TTL_MS).is_empty());
        r.join(member("b2", 2), T0 + 2_000).unwrap();
        assert!(r.away_users(T0 + 2_000).is_empty());
        r.expect(3, T0 + 3_000);
        r.leave("a", T0 + 3_000);
        assert_eq!(r.away_users(T0 + 3_000), [3]);
    }

    #[test]
    fn a_room_waits_for_someone_admitted_who_has_not_connected_yet() {
        let mut r = two();
        r.leave("b", T0 + 1_000);
        // c joined by code; their player is opening
        r.expect(3, T0 + 1_500);
        r.leave("a", T0 + 2_000);
        assert!(!r.expired(T0 + 2_000));
        assert!(r.expired(T0 + 1_500 + EMPTY_TTL_MS));
        // a removed person isn't waited for
        let mut r = two();
        r.expect(3, T0);
        r.join(member("c", 3), T0).unwrap();
        r.drop_member("c", T0 + 500);
        r.kick_user(1, 3, T0 + 1_000).unwrap();
        r.leave_user(1, T0 + 2_000);
        r.leave("b", T0 + 2_000);
        assert!(r.expired(T0 + 2_000));
        // expecting someone who is connected changes nothing
        let mut r = two();
        r.expect(2, T0);
        r.leave("b", T0 + 1);
        r.leave("a", T0 + 2);
        assert!(r.expired(T0 + 2));
    }

    #[test]
    fn a_joiner_loading_the_title_does_not_hold_the_room() {
        let mut r = two();
        r.command("a", Command::Play, T0).unwrap();
        r.join(member("c", 3), T0 + 5_000).unwrap();
        r.status("c", 0.0, true, false, T0 + 5_100).unwrap();
        r.tick(T0 + 9_000);
        assert_eq!(r.state(), PlayState::Playing);
        assert_eq!(
            r.members_view(T0 + 9_000)[2].status,
            MemberStatus::Buffering
        );
    }

    #[test]
    fn views_serialize_to_the_socket_contract() {
        let r = two();
        let v = serde_json::to_value(r.view()).unwrap();
        assert_eq!(v["state"], "paused");
        assert_eq!(v["host"], "a");
        assert!(v["waiting_for"].as_array().unwrap().is_empty());
        for k in [
            "id",
            "code",
            "file_id",
            "item_id",
            "position_s",
            "at_server_ms",
            "rev",
            "wait_for_buffering",
        ] {
            assert!(v.get(k).is_some(), "{k}");
        }
        let m = serde_json::to_value(&r.members_view(T0)[0]).unwrap();
        assert_eq!(m["status"], "paused");
        assert_eq!(m["host"], true);
        let a = serde_json::to_value(&r.activity()[0]).unwrap();
        assert_eq!(a["kind"], "join");
        assert_eq!(
            serde_json::to_value(ActivityKind::SkipCredits).unwrap(),
            "skip_credits"
        );
        assert_eq!(
            serde_json::to_value(MemberStatus::CatchingUp).unwrap(),
            "catching_up"
        );
    }
}
