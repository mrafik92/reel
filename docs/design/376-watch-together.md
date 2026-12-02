# Design: Watch together (#376)

> **Status (2026-12-02).** The owner reviewed the mockups twice (no chat, D2; casting in, D8) and on
> 2026-12-02 asked for the feature to be developed next. Nothing is built yet. The sub-issues are filed (§10).
> When a part ships, FEATURES.md and ARCHITECTURE.md describe it and this note keeps what's still open.

Epic #376 · sub-issues #384–#391.

## 1. Goals

People with accounts on this server watch the same library movie or episode at the same moment, each on
their own device (the LG TV, a laptop, a phone), with shared controls.

The owner's decisions (2026-12-02):

| # | Decision |
|---|---|
| D1 | **Everyone controls.** Anyone in the room who plays, pauses, seeks, skips the intro or credits, or moves to the next episode does it for everyone. |
| D2 | **No chat**, on any client: no text chat and no reactions. People talk on a call or in the same room. The room shows who is in it and what they did ("Sam paused"), nothing more. |
| D3 | **Library only** in version 1. No IPTV VOD and no Live TV (§9). |
| D4 | **Waiting for buffering can be switched off.** On by default; the host switches it for the room. |
| D5 | **Only accounts on this server**, over LAN and Tailscale. No guest links while Reel is private (milestone *M2 – Security gate*). |
| D6 | **The invite list shows everyone who can open the title**, online or not, with online people first. |
| D7 | **Watched and resume points stay per person.** Each member's own player reports progress as today; the room never marks anything for others. |
| D8 | **Casting is in.** A member who casts to a TV stays in the room, and the TV follows it (§5.2). Casting itself has to work first: that fix is its own ticket under the casting epic (#153), and the room's cast slice waits for it. |

Not in version 1: chat, reactions, voice or video, and rooms that outlive a server restart.

## 2. What exists today

| Piece | Today | Used for |
|---|---|---|
| Playback sessions (`playback` crate, §3.1 of ARCHITECTURE) | One session per player, from `decide` | Unchanged: every member keeps their own session |
| Progress pings | `POST /playback/{sid}/progress` every 10 s | Unchanged: each member's own resume point |
| `/events` WebSocket (`api/src/lib.rs`) | Server → client only, filtered per user; incoming messages are ignored | Carries the invite (`WatchInvite`) |
| WebSocket tickets (`api/src/ws.rs`, A38) | Single-use, 60 s, 8 sockets per user | Reused for the room socket |
| `PlayerAdapter` (`packages/ui/src/player.ts`) | `play`, `pause`, `seek`, events | Gains an optional `setRate?` |
| Skip intro / credits, Next episode | Local seeks and item changes | Become room commands |
| Colour-key legend (`lib/colorKeys.ts`) | Shows which remote colour keys do something | Blue: Room panel |

## 3. How sync works

### 3.1 One clock, many sessions

The server never shares a stream. Each member keeps **their own playback session**: their own decide,
device profile, quality, audio and subtitles. The LG TV stays on direct play while a laptop plays HLS, and
one slow link doesn't lower everyone's quality. The server only keeps the room's clock:

```
Room {
  id, code, host, file_id, item_id,
  state: Playing | Paused | Waiting { for: [member] },
  position_s, at_server_ms,          // where the title was at that server time
  rev,                               // bumped on every change
  wait_for_buffering: bool,          // D4
  members: [Member { user, device, status, last_pos, last_seen }],
}
target(now) = position_s + (now - at_server_ms) / 1000   if Playing
            = position_s                                 otherwise
```

Each command (`play`, `pause`, `seek`, `next`) sets `position_s` and `at_server_ms`, bumps `rev`, and the
server sends the new state to every member. Two commands at the same moment: the one the server processes
last wins (`rev` orders them), and a client ignores states with a `rev` lower than one it already applied.

### 3.2 Clock offset

Each client measures its offset to the server over the room socket, NTP style: it sends `ping{c}`, the server
answers `pong{c, s}`, and offset = `s − (c + rtt/2)`. The client keeps the sample with the lowest RTT out of
the last eight, takes one every 10 s, and five quickly after joining. Over Tailscale (RTT 20–80 ms) the error
is a few tens of milliseconds, well under what anyone notices.

### 3.3 Drift correction (client)

Every 500 ms while playing, the client compares its player's position with `target(now)`:

| Drift | Action |
|---|---|
| < 0.3 s | Nothing |
| 0.3–2 s | `playbackRate` 0.95 or 1.05 until the gap is under 0.1 s (about 6–40 s; pitch is preserved by default) |
| > 2 s | Seek to `target(now) + expected seek time` |

`setRate?` is optional on `PlayerAdapter`. hls.js, plain `<video>` and webOS's `<video>` have
`playbackRate`; Tizen's AVPlay doesn't offer 0.95/1.05, so it seeks only, at a 1 s threshold. The adapter
answers whether it can (`setRate` returns `false`), as `selectVariant` does.

A direct-play seek on the TV lands on a keyframe, so it can end up a second or two away; the rate step then
closes the rest. A transcoded session that has to restart ffmpeg after a far seek reports `buffering` (§3.4)
like any stall.

### 3.4 Buffering (D4)

Members report `buffering` when their player stalls and `ready` when it can play.

- **Waiting on (default).** A member who buffers for more than 1.5 s moves the room to
  `Waiting { for }` (paused at that member's position): "Waiting for Lina…". The room plays when everyone in
  `for` is ready. Anyone can press **Play without Lina** (D1); Lina then catches up by herself. After 20 s the
  room plays without her by itself, so a broken device can't hold the room.
- **Waiting off** (host). The room keeps playing; the member who buffered seeks to `target(now)` when ready.
- **After a seek** everyone buffers at once. The room waits for everyone (max 20 s), then plays from the same
  point. This applies whether waiting is on or off, so a seek doesn't leave half the room behind.

### 3.5 Other room commands

- **Skip intro / Skip credits** are seeks with a reason, so the toast says "Lina skipped the intro".
- **Next episode** (button or credits skip): the room moves to the next episode at 0 s; every member's
  player opens a new session for it. A member who has no access to it (§6) stays on a "This episode isn't
  available to you" card.
- **Speed** (0.5×–2×) is per member and off in a room: the player menu hides it.
- **Audio, subtitles and quality** stay per member.
- **Leaving the player** leaves the room. "Leave room" in the Room panel does the same without closing the
  player.

## 4. Server

### 4.1 Where the code lives

- `reel_playback::room`: the state machine (§3), with no I/O. Pure functions over `Room` and a clock, so the
  sync and buffering rules have unit tests with a fake clock.
- `api/src/watch.rs`: REST routes, the room socket and the in-memory room registry (`WatchHub` in
  `AppState`).

### 4.2 REST

| Route | Does |
|---|---|
| `POST /watch/rooms` `{file_id, invite: [user_id], wait_for_buffering}` | Creates a room; the caller is host. Returns room id, code, ticket |
| `GET /watch/rooms/{id}` | Room state, members, recent activity |
| `POST /watch/rooms/join` `{code}` or `{room_id}` | Joins after the access checks (§6) |
| `POST /watch/rooms/{id}/invite` `{user_ids}` | Any member invites more people |
| `POST /watch/rooms/{id}/kick` `{user_id}` | Host only |
| `PATCH /watch/rooms/{id}` `{wait_for_buffering}` | Host only |
| `DELETE /watch/rooms/{id}/me` | Leave |
| `GET /watch/invitable?file_id=` | Everyone who can open that title (D6): display name, online or last seen |
| `POST /watch/rooms/{id}/ticket` | Ticket for the room socket |

### 4.3 Room socket: `/watch/rooms/{id}/socket?ticket=…`

JSON messages, `t` is the type.

| Client → server | Server → client |
|---|---|
| `ping{c}` | `pong{c, s}` |
| `play`, `pause`, `seek{pos}`, `skip{pos, kind}`, `next` | `state{room}` (full state, with `rev`) |
| `status{pos, buffering, ready}` every 2 s or on change | `members{…}` (status, position, device) |
| | `activity{from, kind, pos}` for "Sam paused at 1:01:50" (a toast, and a line in the Room panel) |
| | `ended{reason}` (kicked, room closed, access lost) |

A separate socket instead of new messages on `/events`: `/events` only sends today, the room needs a
per-room access check at connect time, and a room socket that dies only affects the room. It counts against
the existing 8 sockets per user.

### 4.4 Room lifetime and limits

- Rooms live in memory. A server restart ends them; the players keep playing alone and show "The room
  ended".
- A room ends 5 min after its last member leaves. When the host leaves, the member who joined earliest
  becomes host.
- At most 8 members per room, 2 rooms per user (as host), 50 rooms per server.
- Room id: 128-bit random. Code: 6 characters from an alphabet without look-alikes (`K7Q-4MD`), valid while
  the room lives. Join attempts by code: 10 a minute per user, then 429.
- Commands: 10 a second per member, then dropped.
- Activity: the last 50 entries in memory, sent on join, deleted with the room.

### 4.5 Invites

Inviting someone sends `ServerEvent::WatchInvite { room_id, from, title, item_id, position_s, members }` on
that user's `/events`. The event is filtered per user (`event_visible`), so only the invited user sees it. An
invite expires with the room or after 30 min. A user can mute invites in Settings → Playback.

## 5. Clients

### 5.1 Sync controller

`packages/ui/src/watch/` holds a framework-free `RoomSync` built on top of a `PlayerAdapter`: socket,
offset (§3.2), drift loop (§3.3) and status reports (§3.4). The client only debounces a stall (250 ms,
so a blip of a few frames doesn't flap `status`); the server times the 1.5 s that makes the room wait,
from the first `buffering` report. It suppresses the events its
own `seek`/`play`/`pause` cause, so a correction isn't sent back to the room as a command. The player page
wraps the user's own controls: in a room they send commands and the player follows the state that comes
back (with an optimistic local change, so a pause feels instant).

### 5.2 Casting in a room (D8)

All three cast kinds already sit behind one interface, `Remote` in `lib/casting/index.ts` (play, pause, seek,
position, state). A `RemoteAdapter` wraps it so `RoomSync` drives the TV the same way it drives a local
player:

- **Room → TV.** The sender passes room commands on to the receiver.
- **TV → room.** A pause or seek made with the TV's own remote shows up as a `Remote` state change; the
  sender turns it into a room command (D1).
- **Buffering.** The receiver's `buffering` state counts as the member buffering (§3.4).
- **Sync is jump only.** Receivers have no 0.95/1.05 speed control, and they report their position about
  once a second, so the threshold is 1.5 s for Chromecast and AirPlay and 3 s for DLNA. Expect about ±1 s on
  Chromecast and AirPlay, more on DLNA TVs.
- **The sender has to stay open.** The receiver doesn't talk to the room; a phone that locks or a tab that
  sleeps leaves the TV playing on its own until the sender comes back and catches it up. DLNA is driven by the
  server (`api/src/cast.rs`), so a later step could let the room drive a DLNA TV directly.
- **Members list:** "You · casting to Living room TV".
- Reel Web on Android has no Chromecast sender (A61); DLNA works there.

A TV with the Reel app (webOS, Tizen) should join the room itself instead: tighter sync and no sender to keep
awake.

### 5.3 Screens

The mockups in [`376-watch-together/`](376-watch-together/) are the reference. They are made by
`376-watch-together/mockup/build.ts` and `shoot.sh`.

**Start a room (desktop).** A **Watch together** button on the title page next to Play (and in the
player's menu) opens a sheet: who to invite (online first), the room code with *Copy link*, the
waiting switch, and *Start*. Starting opens the player.

![Start a room](376-watch-together/desktop-start.jpg)

**Player in a room (desktop).** A room pill top right shows the members with a status dot (green in sync,
yellow buffering, grey paused, orange catching up). **Room** in the control row opens a panel over the
picture, like the Audio & subtitles panel: the room code, members with their device, status and position, the
host, *Invite someone*, the waiting switch (host only; others see it greyed), recent activity and
*Leave room*. Other members' positions are small dots over the scrubber. Actions show as a toast at the top
("Lina skipped the intro") for 3 s.

![Player with the Room panel](376-watch-together/desktop-player.jpg)

**Waiting.** The picture dims; the card shows who is buffering and how far, with *Play without Lina*.

![Waiting for a member](376-watch-together/desktop-waiting.jpg)

**TV: invite.** An invite shows as a card over whatever screen is open, focus on *Join*. Back or *Not now*
dismisses it. Home also gets a *Join with code* entry in the account menu for codes typed with the remote.

![TV invite](376-watch-together/tv-invite.jpg)

**TV: player.** Toasts as on desktop. **Blue** (or **Room** in the control row) opens the Room panel:
members, *Invite someone*, the waiting switch and *Leave room*, without the activity list. The colour-key
legend shows Blue.

![TV player with the Room panel](376-watch-together/tv-player.jpg)

**Phone.** Upright: the picture on top, the room code to copy, then the Room panel's content under it. On its
side: the picture full screen, toasts, and the room pill opens the panel over the picture.

![Phone](376-watch-together/phone-room.jpg)

Production CSS keeps to Chromium 68 (A7): no flex `gap` or `inset` as in the mockup CSS.

## 6. Access and security

- **Who can join:** a signed-in user who has access to the library holding the room's file. The check runs on
  join, on every socket connect, and again when the room moves to the next episode. Losing access (or the
  account being disabled or the session revoked) ends that member's socket (`ended{access}`), like `/events`.
- **Limits:** each member's own session counts against their own stream and transcode limits; a refusal shows
  by name in that member's player ("Reel is busy converting other videos, try again shortly") and the room
  carries on.
- **What others see:** the invite list shows display names of everyone who can open that title (D6), and
  whether they're online (have an `/events` socket) or when they were last seen. Members see each other's
  device names (the session's device name) and positions. Nothing more about other users.
- **Audit:** room created, joined, kicked and ended go to the audit log.
- No public exposure (D5): a room link is `https://<server>/watch/K7Q-4MD`, which opens the sign-in page for
  anyone not signed in.

## 7. Cost on the server

Sync costs almost nothing: a few small messages per member per second. The real cost is sessions. Four
browsers on a file they can direct play cost nothing; four that each need a transcode of a HEVC 4K file
need four transcodes, and the N100 runs three. Decide prefers direct play and remux, and A6's rungs
are per session. Two members on the same file and the same rung could share one ffmpeg, but that is a
later optimisation, not version 1.

## 8. Testing

- Unit tests for the state machine (`reel_playback::room`): commands, `rev` ordering, buffering and the 20 s
  timeout, host hand-over, waiting off.
- API tests: access checks on join and on next episode, kick, limits and rate limits, ticket reuse.
- Client: `RoomSync` with a fake adapter and clock (drift steps, seek suppression, offset maths).
- Playwright: two browser contexts on one room in mock mode (play/pause/seek mirror, toasts, waiting card),
  desktop and 1920×1080 TV mode with the arrow keys.
- On the real setup: the LG TV and a laptop over Tailscale for a whole film, measuring drift every minute
  (target < 0.5 s), plus a phone.

## 9. Why not IPTV and Live TV

- **IPTV VOD:** the provider allows one connection, and on the same title the newest session wins (A26).
  Two members would keep cutting each other off. Sharing one provider read between sessions would need a
  server-side tee, which is a separate project.
- **Live TV:** browsers on the same channel already share one packager (A10) and play within a few seconds
  of each other. Tight sync, and TVs in direct mode (A20), would need more work. A later ticket.

## 10. Plan

| Wave | Ticket | Slice |
|---|---|---|
| 1 | #384 | Room state machine in `reel_playback::room`, with tests |
| 1 | #385 | `PlayerAdapter.setRate?` in the hls.js, webOS and Tizen adapters |
| 2 | #386 | API: REST, room socket, invite event, limits, audit, OpenAPI and SDK |
| 2 | #387 | `RoomSync` client controller, with a mock room for mock mode |
| 3 | #388 | Web UI: start sheet, room pill and Room panel, toasts, waiting card, phone layout |
| 3 | #389 | TV UI: invite card, Join with code, Room panel on Blue |
| 4 | #390 | Casting in a room (§5.2), after casting itself works again (#153) |
| 5 | #391 | Real-setup check (LG TV + laptop over Tailscale + phone + one cast), docs to 🧪 → ✅ |

The server tickets (#384, then #386) and the client core (#385, then #387) run side by side: the socket
protocol in §4.3 is the contract between them. The UI tickets start when both are on `main`.

## 11. Open questions

None. The owner answered the first round on 2026-12-02 (D6, D7, D8, and D2 revised to no chat).
