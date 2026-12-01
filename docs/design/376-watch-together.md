# Design: Watch together (#376)

> **Status (2026-12-02).** Draft with mockups, waiting for the owner's review. Nothing is built. Sub-issues
> are filed once the mockups are approved (§10).

Epic #376.

## 1. Goals

People with accounts on this server watch the same library movie or episode at the same moment, each on
their own device (the LG TV, a laptop, a phone), with shared controls and a chat.

The owner's decisions (2026-12-02):

| # | Decision |
|---|---|
| D1 | **Everyone controls.** Anyone in the room who plays, pauses, seeks, skips the intro or credits, or moves to the next episode does it for everyone. |
| D2 | **Chat is in:** emoji reactions and text chat. TVs show the chat and send reactions with the remote. Typing is for web and phone. |
| D3 | **Library only** in version 1. No IPTV VOD and no Live TV (§9). |
| D4 | **Waiting for buffering can be switched off.** On by default; the host switches it for the room. |
| D5 | **Only accounts on this server**, over LAN and Tailscale. No guest links while Reel is private (milestone *M2 – Security gate*). |

Not in version 1: casting a room to a Chromecast or AirPlay device, voice or video, rooms that outlive a
server restart, and a chat history kept after the room ends.

## 2. What exists today

| Piece | Today | Used for |
|---|---|---|
| Playback sessions (`playback` crate, §3.1 of ARCHITECTURE) | One session per player, from `decide` | Unchanged: every member keeps their own session |
| Progress pings | `POST /playback/{sid}/progress` every 10 s | Unchanged: each member's own resume point |
| `/events` WebSocket (`api/src/lib.rs`) | Server → client only, filtered per user; incoming messages are ignored | Carries the invite (`WatchInvite`) |
| WebSocket tickets (`api/src/ws.rs`, A38) | Single-use, 60 s, 8 sockets per user | Reused for the room socket |
| `PlayerAdapter` (`packages/ui/src/player.ts`) | `play`, `pause`, `seek`, events | Gains an optional `setRate?` |
| Skip intro / credits, Next episode | Local seeks and item changes | Become room commands |
| Colour-key legend (`lib/colorKeys.ts`) | Shows which remote colour keys do something | Yellow: react, Blue: chat |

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

- **Skip intro / Skip credits** are seeks with a reason, so the chat says "Lina skipped the intro".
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
- `api/src/watch.rs`: REST routes, the room socket, the in-memory room registry (`WatchHub` in `AppState`)
  and chat.

### 4.2 REST

| Route | Does |
|---|---|
| `POST /watch/rooms` `{file_id, invite: [user_id], wait_for_buffering}` | Creates a room; the caller is host. Returns room id, code, ticket |
| `GET /watch/rooms/{id}` | Room state, members, recent chat |
| `POST /watch/rooms/join` `{code}` or `{room_id}` | Joins after the access checks (§6) |
| `POST /watch/rooms/{id}/invite` `{user_ids}` | Any member invites more people |
| `POST /watch/rooms/{id}/kick` `{user_id}` | Host only |
| `PATCH /watch/rooms/{id}` `{wait_for_buffering}` | Host only |
| `DELETE /watch/rooms/{id}/me` | Leave |
| `GET /watch/invitable` | Users who could join this room's title: display name, online or last seen |
| `POST /watch/rooms/{id}/ticket` | Ticket for the room socket |

### 4.3 Room socket: `/watch/rooms/{id}/socket?ticket=…`

JSON messages, `t` is the type.

| Client → server | Server → client |
|---|---|
| `ping{c}` | `pong{c, s}` |
| `play`, `pause`, `seek{pos}`, `skip{pos, kind}`, `next` | `state{room}` (full state, with `rev`) |
| `status{pos, buffering, ready}` every 2 s or on change | `members{…}` (status, position, device) |
| `chat{text}` | `chat{id, from, text, at}` |
| `react{emoji}` | `react{from, emoji}` |
| | `toast{text}` for "Sam paused at 1:01:50" (also kept in the chat as a system line) |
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
- Commands: 10 a second per member, then dropped. Chat: 500 characters, 1 message a second with a burst of 5.
  Reactions: 3 a second.
- Chat: the last 200 messages in memory, sent on join, deleted with the room. Never written to the database
  or the log.

### 4.5 Invites

Inviting someone sends `ServerEvent::WatchInvite { room_id, from, title, item_id, position_s, members }` on
that user's `/events`. The event is filtered per user (`event_visible`), so only the invited user sees it. An
invite expires with the room or after 30 min. A user can mute invites in Settings → Playback.

## 5. Clients

### 5.1 Sync controller

`packages/ui/src/watch/` holds a framework-free `RoomSync` built on top of a `PlayerAdapter`: socket,
offset (§3.2), drift loop (§3.3), status reports and the stall timer (§3.4). It suppresses the events its
own `seek`/`play`/`pause` cause, so a correction isn't sent back to the room as a command. The player page
wraps the user's own controls: in a room they send commands and the player follows the state that comes
back (with an optimistic local change, so a pause feels instant).

### 5.2 Screens

The mockups in [`376-watch-together/`](376-watch-together/) are the reference. They are made by
`376-watch-together/mockup/build.ts` and `shoot.sh`.

**Start a room (desktop).** A **Watch together** button on the title page next to Play (and in the
player's menu) opens a sheet: who to invite (online first), the room code with *Copy link*, the
waiting switch, and *Start*. Starting opens the player.

![Start a room](376-watch-together/desktop-start.jpg)

**Player in a room (desktop).** A room pill top right shows the members with a status dot (green in sync,
yellow buffering, grey paused, orange catching up). **Room** in the control row opens the side panel:
members with their device, the host, *Invite someone*, the chat, six reactions and the message box. Other
members' positions are small dots over the scrubber. Actions show as a toast at the top ("Lina skipped the
intro") and as a system line in the chat. Reactions float up the right side of the picture with the
sender's initial.

![Player with the room panel](376-watch-together/desktop-player.jpg)

**Waiting.** The picture dims; the card shows who is buffering and how far, with *Play without Lina*.

![Waiting for a member](376-watch-together/desktop-waiting.jpg)

**TV: invite.** An invite shows as a card over whatever screen is open, focus on *Join*. Back or *Not now*
dismisses it. Home also gets a *Join with code* entry in the account menu for codes typed with the remote.

![TV invite](376-watch-together/tv-invite.jpg)

**TV: player.** The last three chat messages show bottom left and fade with the controls; new ones appear
for 8 s even when the controls are hidden. **Yellow** opens the reaction tray (left/right, OK sends, Back
closes). **Blue** opens the full Room panel (read only: members, chat). The colour-key legend shows both.

![TV player with reactions](376-watch-together/tv-player.jpg)

**Phone.** Upright: the picture on top, the room and chat under it, reactions and the message box at the
bottom. On its side: the picture full screen, the chat as fading lines as on TV, and a chat button that
opens the panel over the picture.

![Phone](376-watch-together/phone-room.jpg)

Production CSS keeps to Chromium 68 (A7): no flex `gap` or `inset` as in the mockup CSS.

## 6. Access and security

- **Who can join:** a signed-in user who has access to the library holding the room's file. The check runs on
  join, on every socket connect, and again when the room moves to the next episode. Losing access (or the
  account being disabled or the session revoked) ends that member's socket (`ended{access}`), like `/events`.
- **Limits:** each member's own session counts against their own stream and transcode limits; a refusal shows
  by name in that member's player ("Reel is busy converting other videos, try again shortly") and the room
  carries on.
- **What others see:** the invite list shows display names of users who can open that title, and whether
  they're online (have an `/events` socket). Members see each other's device names (the session's device
  name). Nothing more about other users.
- **Chat text** is shown as text, never HTML. No links are made clickable in version 1.
- **Audit:** room created, joined, kicked and ended go to the audit log. Chat does not.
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
- Playwright: two browser contexts on one room in mock mode (play/pause/seek mirror, chat, waiting card),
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

Sub-issues, filed after the mockups are approved:

| Wave | Slice |
|---|---|
| 1 | Room state machine in `reel_playback::room`, with tests |
| 1 | `PlayerAdapter.setRate?` in the hls.js, webOS and Tizen adapters |
| 2 | API: REST, room socket, invite event, limits, audit, OpenAPI and SDK |
| 2 | `RoomSync` client controller |
| 3 | Web UI: start sheet, room pill and panel, toasts, reactions, waiting card, phone layout |
| 3 | TV UI: invite card, Join with code, chat lines, Yellow/Blue keys |
| 4 | Real-setup check (LG TV + laptop over Tailscale + phone), docs to 🧪 → ✅ |

## 11. Open questions

1. Should the invite list show everyone who can open the title, or only people who are online?
2. Typing on the TV: never, or an on-screen keyboard later?
3. Should the room remember each member's resume point separately (as now), or should "watched" be marked
   for everyone in the room when the film ends? (Today's plan: separately, from each member's own player.)
