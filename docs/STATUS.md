# Status: 2026-12-02

The repo is public (#268) so GitHub-hosted Actions minutes are free again; private-repo minutes ran out on 2026-11-18, which stopped CI and image builds. The self-hosted deploy runner is gone: unregistered from GitHub, its deploy access removed, container CT 116 destroyed, and the `deploy` workflow removed, because fork PRs could run code on a self-hosted runner of a public repo. Deploys now run from the owner's Mac with `deploy/ct113/deploy.py`, which still moves shipped tickets to Deployed. `ci.yml` runs on PRs again and `image.yml` skips docs-only pushes. A full-history secrets scan found no live secrets, and the repo's unused Actions secrets are deleted. The default `GITHUB_TOKEN` is read-only and fork PR workflows from all external contributors need approval. Still to do: the owner revokes the old `PROJECT_TOKEN` PAT if it still exists. The public face of the repo is refreshed (#295): a README with screenshots from sample data, the About description and topics, a social preview image in `.github/social-preview.png` (uploaded by hand in Settings → General), and a `SECURITY.md` pointing to GitHub's private vulnerability reporting, which is now turned on.

`main` is protected by the active *Protect main* ruleset (#283): changes need a PR and passing CI, force-pushes and deletion are blocked, and nobody can bypass it. GitHub reports the rules as active on `main`. A rejected direct push and a merge under the ruleset haven't been exercised yet.

The streaming-style redesign of the web client (#281) is deployed in `49654c1`, not yet verified: neutral tokens, Inter and glass surfaces, a top bar on desktop and TV, a billboard Home with a ranked row, a preview card on hover and key focus, a title sheet with a vertical episode list, and a restyle of every other page including Live TV. `GET /home` now lists Continue watching per title. Checked in mock mode with Playwright on desktop, at 1920×1080 in TV mode with arrow keys, and at phone width. After the deploy, the live server serves the new bundle and reports healthy. Real TVs, the phone app and signed-in use of the live server are still to be checked.

The new top navigation for epic #349 (#353) is built (🧪): profile left, search and pill tabs (Home · Shows · Movies · Live TV · Discover · My Reel) centred, logo right; Requests and Downloads moved into My Reel, which carries their count. Checked with Playwright in mock mode on desktop with a mouse, at 1000 px (Browse menu), at phone width (bottom bar unchanged) and at 1920×1080 TV mode with arrow keys only. Not yet checked on the webOS TV or the Google TV app.

The streaming-style interface of epic #349 is the default since #415 (built 🧪, asked for by the owner on 2026-12-02): Home with the billboard, category tiles and snapped rows, the Shows and Movies tabs, category pages and the phone layout load without a flag. `?next=0` (kept for the browser session) brings back the previous Home and browsers until the device pass (#360) is done; the previous Home's code is removed after that. Checked in mock mode with Playwright (desktop, 1920×1080 TV mode with arrow keys, phone width) and by the Chromium 68 guard, which now runs over the new Home; not checked on a TV, a real phone or the live server.

The title details pop-over (#173, epic #349) is built (🧪): from Home (both), Movies / Shows (library and IPTV), My Reel, Search, Discover and person pages, a title opens over the page with its own `?title=` address, and the page keeps its scroll, rows and focus. Checked with Playwright in mock mode: desktop (Escape, ✕, a click on the empty space and browser Back each return focus to the card at the same scroll; reload, a direct link, a title opened inside the pop-over, the player and back), a phone viewport (the title page, as before) and 1920×1080 TV mode with arrow keys only on the old and the new Home (third card of the second title row, Back returns to it; on the new Home the same row and title stay in the first slot and the rows don't move), plus the packaged TV build from `file://` with hash routing in headless Chrome. Not yet checked on the webOS TV, the Google TV app or against the live server. *More like this* is left to #397 (needs a per-title recommendations endpoint).

My Reel (#358) is built (🧪): the My Reel tab opens a page of My List, Continue watching, Requests and Downloads rows, each ending in "See all" (a new My List grid, and the existing Requests and Downloads pages), with an empty state per row and no Requests row for users without request rights. Checked with Playwright in mock mode (desktop, phone with the More sheet, 1920×1080 TV mode with arrow keys only); the empty states and the hidden Requests row with a temporary local switch. Not yet checked against the live server or on the TVs.

Join with code (#432, 🧪): on a phone it was reachable only from the profile button on Home; it is now also in the bottom bar's More sheet on every page. Checked in mock mode at 390×844 (More → Join with code opens the dialog, keys type); not on a real phone or in Reel Web for Android.

Watch together (epic #376) has its first client piece built (🧪, #385): the player adapters can play at 0.95× or 1.05× to close a small gap (`setRate`; the browser and webOS players do it, Samsung's AVPlay answers no and will seek). Unit-tested per adapter, and checked in Chromium in mock mode (the rate measured 1.046× and 0.951× on the sample stream, `preservesPitch` stays on). Headless Chromium couldn't show whether the pitch is audibly preserved, and `playbackRate` 1.05 on a direct-play file on the LG TV is still to check in the epic's real-setup pass (#391). The client sync controller is built too (🧪, #387): `RoomSync` keeps a player on the room's clock (clock offset, 0.95×/1.05× or a seek, status reports, the viewer's commands applied at once and its own corrections never sent back), with a mock room for mock mode. Unit-tested with a fake player, socket and clock, and checked in Chromium on the developer page `/dev/watch?mock=1`: the player followed the simulated member's pause, play, +20 s seek and buffering wait, corrected a 1 s gap at 0.95×, and reconnected after a dropped socket. The desktop and phone screens are built (🧪, #388): start a room from a title page or the player, invite people, join from an invite card or a `/watch/<code>` link, the room pill, Room panel, toasts, waiting card and the phone layout. Checked with Playwright in mock mode (desktop, a phone upright and on its side) and against a local server with two accounts in two Chrome windows: the invite reached the second account, play, pause, a seek, Skip intro and Next episode mirrored (within 0.15 s), the waiting card appeared when the second window's network was slowed, *Play without* resumed the room and the slow member caught up by itself, and leaving showed on the other side. That run found a paused player stuck "not ready" after a seek, fixed in `RoomSync` and the `<video>` adapters (A127). The TV screens are built too (🧪, #389): the invite card, Join with code typed on a key grid, the Room panel on the Blue key with the legend, and the waiting card, all with the remote only. Checked with Playwright at 1920×1080 in TV mode with arrow keys, OK, Back and Blue (31 checks in mock mode), and against the local server with a TV-mode browser and a desktop browser: the TV took the invite on Join, joined in sync, followed the desktop's pause with a toast, and its OK on Play reached the desktop. Not yet checked: the LG TV and Google TV app, phones on the real setup, and the live server.

The Live TV channel-list redesign (#254) is rolled back in the code to the player with horizontal channel rows, at the owner's request. The rollback is live in `c03f32b`.

One file VAAPI couldn't decode switched every later transcode to software until a restart (#316): an HDR film stuttered on a Chromecast because it was tone-mapped and encoded on the CPU. Reel was restarted on 2026-12-01 (VAAPI back, the film plays on `h264_vaapi` low power). The fix is deployed in `fac38f7`, not yet verified on the real setup (🧪): software decode + VAAPI encode as a fallback step, and failures remembered per file, server-wide only after 3 different files fail.

The webOS direct-play audio selection fix (#255) is deployed in `3a64eeb`, not yet verified: the player applies the selected audio after native tracks appear. Unit tests cover selection and incomplete track lists; verification on the LG TV and reported title remains pending.

Library poster transitions and the title entrance (#252) are deployed in `3a64eeb` for the web app, not yet verified. Desktop and 1920×1080 TV mode checks cover opening and returning to the selected poster, including reduced motion and the fallback without the browser animation API. Real TV verification remains pending.

The Live TV retune after returning from the background (#248) is deployed in `83d40c4`, not yet verified: when the first tune gets no answer because the network isn't back yet (Reel Web on Android), the page waits for the network and retries once instead of showing *Can't reach Reel*; server and provider errors still show at once. Unit tests and Playwright (mock mode, and the live server with the network off on return: one failed request, one retry 2 s later, playing) cover it; the Android emulator and a real phone remain to check.

Per-episode offsets in multi-episode files (#25) are deployed in `93b01b1`, not yet verified on the real setup: each episode starts at its own offset, and progress and *played* count per episode. Check on a real `S01E01E02` file that the split lands on the episode change, or set the starts by API.

Intro and credits skipping (#23) is deployed in `93b01b1` for local episodes, not yet verified on the real setup. Verify chapter and audio detection on the library, then try Skip with the arrow keys and OK on a TV.

The native Compose Android app (epic #29) was discarded by the owner on 2026-11-19 after comparing it with Reel Web on the phone, and removed in #260 (ARCHITECTURE A71); its tickets (#29, #185–#196, #209–#218) are closed as not planned and the code stays in git history. Reel Web for Android is the only Android client.

Startup diagnostics (#210) are deployed (`3a64eeb`) for debug measurement in web development builds (the Compose app's Media3 instrumentation went with it). A synthetic MP4 resume run completed 20 warm attempts per client on local loopback, with the Compose app on an Android emulator at p50/p95 543/598 ms and desktop Chrome 131/148 ms, zero recorded failures. These different environments are a harness check. Cold, LAN, Tailscale, physical phone, real remux/transcode and controlled IPTV VOD remain unmeasured.

Verified by the owner on 2026-11-19: **Reel Web for Android** 0.1.1 on their phone against server `3a64eeb` (epic #225), and the **LG webOS app** on their LG TV (#17). Both are ✅ live.

Live build: **`d80662a`** (2026-12-02; the build before it was `4811577`; migration 0031 applied cleanly) on CT 113 → https://reel.rafikii.co (LAN + Tailscale only).

Reel Web for Android (epic #225), the WebView client, has its shell built (#226) and Back, full screen and insets (#227): checked on an Android 15 phone emulator against the live server (setup, sign-in kept across a force stop, Search → title → Back, external links, TLS refusal, error screens) and a dev build of the web app (full screen, Back order, rotation, keyboard). Recovery (#228) is built: a 20 s load timeout, plain-language error screens, and an automatic retry when the network returns, checked on the emulator with airplane mode, an unroutable address and a refused port. The web half of #227 (Search scroll and focus on return, Back on the sign-in page) is deployed (`3a64eeb`). The Android TV check (#231) passed on the Android TV emulator with D-pad and remote keys only, so the APK now has a Leanback launcher entry and banner. Its web fixes (Back on Home, play/pause keys, the player's control row) and TV mode (#229) are deployed too (`3a64eeb`). Its playback matrix (#230) is recorded on the emulator. The HEVC Main 10 profile and silent HLS startup fixes are deployed in `4c73e9d` (🧪 #245), with the original title still to replay on a decoder limited to HEVC Main. Web-player follow-up #246 is deployed in `4c73e9d`, with the emulator replay still to do (#247, *Next* leaving full screen, and #248, the Live retune after the background, are deployed in `83d40c4`, not yet verified). The owner verified 0.1.1 on their phone against `3a64eeb` (2026-11-19); Android TV is still emulator-only. Reel Web releases are built on the Mac with `scripts/android-release.sh` (#232), sent to the phone with Taildrop and published to GitHub releases only on request. The script is checked with a throwaway keystore and dry runs; 0.1.1 was built with the release key and installed on the owner's phone, and no GitHub release exists yet.

The sign-in epic (#150) is deployed in `c03f32b`, with its real-world checks still open: admin powers only from the LAN or Tailscale (#127), the 12-character password rule (#148), passkeys, TOTP and recovery codes with a second factor required for admins (#146), TV sign-in approved on a phone (#147), and optional Google, Microsoft and OpenID Connect sign-in (#149). Checked with server tests and in Chromium against a local server (virtual authenticator, mock OpenID issuer, desktop, 1920×1080 TV mode and phone width). The image built in CI with OpenSSL, the migrations applied on CT 113, and the new routes answer there. Nobody has signed in through these flows on the real server yet, or used a real TV, a real phone passkey, or a real provider account. **Admin actions stay off until the admin account adds a second factor.**

Passwordless sign-in (#287) is deployed (live since `4c9d820`): QR login on computers and TVs, email code + 2FA through WorkOS, password-free invites, per-account removal of stored passwords, and an emergency Reel passkey. Checked with server tests and in Chromium against a mock provider. WorkOS Production is configured and the admin account is linked. On the live server the login page shows the QR code at desktop and TV sizes, email at desktop and phone sizes, and redirects to WorkOS. A real phone, a real TV and a full WorkOS login through the new screen are still to be checked. **Both accounts still have stored passwords:** the admin's is removed after adding a Reel passkey, and the other account's after it links WorkOS.

A second login on the IPTV provider no longer duplicates the catalog (#297, deployed in `b12243d`, with a follow-up in `93b01b1`; not yet verified on the real provider). The owner added the provider's second username as a second Xtream source (`lionz2`, same server), and every channel, movie, series and category showed twice. Logins on the same server now share one catalog, and each login adds a connection for live TV and VOD. Checked with server tests; since the deploy, the startup pass hides the copies on CT 113 without a refresh. Live TV and VOD with both logins in use at once still need checking on the real provider.

The admin **Retry all** action in Requests → Problems is deployed (`b12243d`) as part of #67. Indexer health reporting and automatic recovery remain open in that issue.

## What's verified on real hardware and data

- **Library:** 178 movies, 4 shows, 4 anime from NFS, with TMDB metadata. Rename detection, multi-episode files and targeted webhook rescans all work.
- **Playback:**
  - **Direct play:** MP4/H.264/AAC (5.1 included).
  - **Remux + audio transcode:** MKV with EAC3 audio. Keyframe-indexed and seek-safe; segment timelines were verified with tfdt checks.
  - **VAAPI transcode:** 1080p→720p at **8.3× realtime** on the N100.
- **Adaptive quality, server side:** a 6 Mbps user cap → 720p at ~4 Mbps. The admin's cap has since been removed (#2).
- **Requests → Radarr/Sonarr → qBittorrent:** queue progress, qBittorrent client state, webhooks → available.
- **Picker, search, person pages, reviews (TMDB), Downloads page, player controls, subtitles overlay, automatic subtitle selection.**
- **IPTV:**
  - 11,950 channels / 175 groups; live HLS through the hub with VAAPI transcode.
  - Group browser; newest-wins on the single-connection plan.
  - **EPG ~1,436 channels / ~54k programmes** from external guides.
  - VOD catalog imported (41k movies / 15k series).
  - VOD **direct play** through the upstream proxy (#3, 2026-11-11): seeks resume in 0.4–0.6 s, exactly one
    provider connection, a stop frees it in ~2 s, and no provider login in ffmpeg args or logs. Remux seek was broken on that build (#92; the fix is deployed in `70d03eb`).
- **Ops:** GitHub → GHCR → CT 113 deploys (`deploy/ct113/deploy.py` from the owner's Mac since #268, which also moves shipped tickets to Deployed; no self-hosted runner); version shown in Settings → About; container resource limits; transcode caps (3 total, 2 per user).
- **Clients:** **Reel Web for Android** 0.1.1 on the owner's phone against `3a64eeb` (2026-11-19, epic #225). The **LG webOS app** installed and checked on the owner's LG TV (2026-11-19, #17).
- **Network:** Tailscale now **direct** (UDP 41641 static-port rule on OPNsense) → 9–15 Mbps remote, up from 3.5 Mbps over the DERP relay.

## Built but not exercised for real (🧪)

- **Add to library on IPTV titles** (#420, epic #155): built, not deployed. IPTV films and series file Discover's request by TMDB id from a button next to Play and My List, which follows the request (*Add to library* → *Requested* with the ring → *In library*; *Try again* for failed and not-found), with Discover's season chips for series. Request creation now checks for duplicates and the quota and inserts under one lock, so presses that arrive together file one request (before, three at once filed three: `simultaneous_requests_for_one_title_file_it_once`). Checked with Playwright in mock mode: 1920×1080 TV mode with arrow keys and OK only, in the pop-over (Play → My List → Add to library, two quick OK presses file one request and focus stays on the button through *Requested* to *In library*, which opens the library copy; a series with one season unticked asks for the other three), desktop and phone width on the full page. Not yet checked: real Radarr/Sonarr through the button, the live server, the TVs, and a user without request rights on the real setup (unit-tested only).

- **All libraries for users and invites** (#412): deployed in `d80662a`, not yet verified. Choosing *All libraries* in Settings → Users saved an empty grant set, which the server read as no library, so a regular account saw only IPTV. Now it is a flag that covers libraries added later, and migration 0031 sets it for accounts and open invites without grants. On the live server it changed nothing: by the time it ran, the regular account had been set to Movies by hand, and there were no invites. API tests cover invites, PATCH semantics, a library added later and an empty set; a migration test covers 0031. Checked in the web app in mock mode at desktop and 1920×1080 TV size.

- **Watch together room rules** (#384, epic #376): the pure room state machine in `reel_playback::room` is built and unit-tested with a fake clock (commands and `rev` order, the target while playing and paused, the 1.5 s buffering threshold and 20 s wait, *play without*, waiting off, the wait after a seek, host hand-over, the member and activity limits, the 5-minute end). Nothing calls it yet: the API and room socket come in #386.

- **Watch together rooms API and socket** (#386, epic #376): built, not deployed; the client controller (#387) speaks its protocol but has only run against its mock room. API tests cover two members seeing each other's commands in `rev` order, the access checks on join, ticket, socket and next episode (a member who can't open the next episode is dropped with `ended{access}`), losing a library mid-room, kick and rejoin, ticket reuse, the 8-member, 2-per-host and 50-room limits, 10 code attempts a minute, 10 frames a second, invites reaching only the invited user (admins included, muted users skipped), and the audit rows. Not yet exercised: a real room across two devices over Tailscale.

- **Watch together: empty rooms end** (#418, epic #376): built (🧪), not deployed. The owner got "you already host 2 rooms" after a few tries, because every room lived and counted for 5 minutes after it emptied. Now a room everyone left on purpose (Leave room, Back out of the player, the new `leave` socket frame, or `DELETE …/me`) ends at once; a room whose members only dropped off waits 5 minutes for them; the host's limit counts rooms with people in them, and starting a room ends the host's own empty rooms. Unit tests for each rule and API tests (start, leave, start again five times; a dropped host and a dropped member coming back; a new room replacing the host's empty ones, not someone else's). Still to check on the real setup: the same loop on the LG TV and a laptop. Checked against a local server with two browsers (start, Back, start again five times; a member's closed tab kept the room for them; a reload kept it; a new room replaced the empty one) and in TV mode with the arrow keys and Back. A closed tab or TV app can't be told from a reload, so it waits the 5 minutes (without blocking the host); so does the player's Back when it leaves Reel's page (a room link opened in a tab that has other sites behind it), because the player goes back in browser history.

- **Watch together: Rooms page** (#417, epic #376): built (🧪), not deployed. `GET /watch/rooms` lists only the rooms you host, are in, or hold a live invite to (the code only once admitted), and the host can end a room for everyone (`DELETE /watch/rooms/{id}`, audited); the web page at `/watch` (My Reel → Watch together) has Join / Rejoin, Leave and End room. An API test covers host, member, invited (no code; gone once access is lost) and a stranger (nothing; 404 on end), and the member's 403 on end. Checked with Playwright in mock mode on desktop, a phone width and 1920×1080 TV with the arrow keys (End room's second press, focus moving to the next room, Back), and against a local server with two browsers. Still to check on the real setup: the page on the LG TV, and ending a room while someone watches on another device.

- **Watch together: invite list** (#419, epic #376): built (🧪), not deployed. Accounts with *All libraries* were missing from every invite list (its own SQL only knew admins and `library_access` rows), which is why the owner couldn't see another account that could see them. The list now uses the server's one library rule (`sees_library`, A138). "Online" (any Reel socket) was checked in the code: every client keeps `/events` open on every page while signed in, so the only gap was a list fetched once; an open list now refreshes every 15 s. API test (admin, per-library, All libraries, Series-only, no access, disabled) and a local two-browser check (desktop and 1920×1080 TV): an All-libraries account is listed, and turns online within 15 s with the sheet open and the remote's focus unmoved. Still to check on the real setup with the owner's two accounts.

- **Watch together client** (#385, #387, #388, epic #376): `setRate` on the player adapters, the `RoomSync` controller with its mock room, and the desktop and phone screens. Run against a local server with two browsers (#388); still to check on the real setup: `playbackRate` 1.05 on the LG TV in direct play, AVPlay's seek-only sync on a Samsung TV, a phone over Tailscale, and the TV screens on the webOS TV and the Google TV app (#389).

- **Home feed API** (#175, epic #349): `GET /home/feed` is built, not deployed; the new Home (the default since #415) reads it, pages further rows with the cursor and builds links from its ids and play targets (adapter unit-tested; mock mode serves the same shape). Not checked against the live server. API tests cover library + IPTV de-duplication, the rows and paging, the type filter, the 60 s cache and its invalidation on progress and My List changes, restricted users, *Because you watched* from cached TMDB recommendations, and gzip. Measured on a fixture of 60k IPTV films, 15k series and 3k library films (release build, a Mac): first page 206 ms with the catalog built from cold, 14 ms with the catalog warm, under 1 ms from the per-user cache; 60 KB of JSON, 9 KB gzipped (budget: 300 ms, 60 KB compressed). Still to measure on CT 113 with the real IPTV catalog. Logo art and taglines come from the #350 artwork table.

- **Streaming-style Home, TV row engine and focus card (#354, #355, epic #349):** built, and the default since #415 (`?next=0` brings back the previous Home). Rows snap, focus stays in the first slot on a landscape focus card with its detail slot under the row, Back returns to the first row, a held arrow moves at most one step per 120 ms; geometry, row memory and the key limiter are unit-tested. In desktop Chrome at 1920×1080 with 4× and 6× CPU throttling (mock mode, dev build), a row step and a snap ran at 60 fps with the focus card and the movement started 4–17 ms after the key; holding Right for 2 s and 3 s loaded no artwork until the key was released, then one backdrop. Not yet measured on the webOS TV or the Google TV app (#360), not checked against the live server.

- **Home billboard** (#171, epic #349): built, and the default since #415. The button rules (Play / Resume with time left, More info, My List), the chips and rotation are unit-tested; checked with Playwright in mock mode at 1920×1080 TV mode with arrow keys only (focus outline and buttons, Left / Right, OK on More info, rotation while focus is in the top bar and none while focused, Back from a row), desktop (buttons always shown, My List toggles) and a 390×844 phone. Not yet checked on a TV or against the live server.
- **Sharper billboard picture** (#416, epic #349): built, not deployed. The feed now prefers TMDB's backdrop over the IPTV provider's picture (library images stay first) and the image cache has a 1920 px step; the billboard asks for the step that covers the card in device pixels (1920 on a 1920×1080 TV, never the original). The source order and the width choice are unit-tested, and an API test checks the order through `/home/feed`; checked with Playwright in mock mode at 1920×1080 TV mode with arrow keys, desktop and a 390×844 phone (same rendering as before; mock art is vector, so it can't show sharpness). Not yet checked on a TV or against the live server.
- **Title page backdrop** (#429, epic #349): built, not deployed. IPTV title pages use the feed's backdrop order (library, TMDB, provider), the title card asks for the image step that covers its art in device pixels, and a title whose only backdrop is in its artwork can be featured on the billboard. API tests cover the title pages' source (TMDB before the provider, artwork, a library copy first) and a billboard candidate with only an artwork backdrop; the width choice is unit-tested. Checked with Playwright in mock mode: a 1920×1080 TV with arrow keys (the pop-over asks for 1920 px), desktop (1280) and a 390×844 phone (500 at 1×), one backdrop request each, rendering the same as before. Not yet checked on a TV or against the live server.
- **Billboard art gate** (#436, epic #349): built, not deployed. Only titles with a library or TMDB backdrop are featured; a title with just the provider's picture is left out, and with no candidate there is no billboard. API tests cover a provider-only series, movie and blank TMDB details (never featured, still in rows with their picture), a TMDB backdrop (featured) and an IPTV-only account with no billboard. Checked with Playwright in mock mode with `?mockbillboard=0`: a 1920×1080 TV with arrow keys starts on the tiles (Down to the rows, Up back to the tiles, Up again to the top bar), desktop and a 390×844 phone start with the tiles; with the billboard nothing changed. Not yet checked on a TV or against the live server.
- **Phone layout of the new Home** (#359, epic #349): built, and the default since #415. The billboard swipe (left = next, right = previous, a vertical drag still scrolls) and the two-chip limit are unit-tested; checked with Playwright in mock mode with touch emulation at 390×844 and 360×800 upright and 740×360 and 844×390 on the side: no horizontal page scroll, Play, My List, search, profile and the category back arrow are 44 px, the profile menu stays on screen, a swipe over CDP touch events changes the title and a tap on the art opens it. Desktop at 1440×900 and TV at 1920×1080 with arrow keys render the same as before (pixel-compared with `main`). Not yet checked in the Android app (Reel Web), on an iPhone or against the live server.
- **Category tiles and category pages** (#356, epic #349): built, and the default since #415. Lettering rules and the TV tile row's geometry are unit-tested; checked with Playwright in mock mode at 1920×1080 TV mode with arrow keys only (tiles stop, Left / Right with the previous tile peeking, OK opens `/category/romance` with the first row focused, Down and Right in the page, Back returns to Home on the same tile), on desktop (tiles scroll, click opens the page, the top bar's back arrow returns) and on a 390×844 phone. Script lettering uses the device's script face, else an italic serif: not yet seen on webOS, Google TV or Tizen. Not checked against the live server.
- **Shows and Movies tabs** (#357, epic #349): built, and the default since #415. `/movies` and `/shows` are Home's page for one type, the tiles open category pages of that type, and today's browsers moved to `/movies/all` and `/shows/all` (an "All movies" / "All shows" tile and New on Reel's "See all"; older `/movies?…` links are sent on). Routes, links and the redirect are unit-tested; checked with Playwright in mock mode on desktop, a 390 px phone and 1920×1080 TV mode with arrow keys only (tab → tile → category → Back lands on the tile; All movies → browser → Back), and `/movies` unchanged with `?next=0`. Not checked against the live server or on a TV.
- **Categories API** (#351, epic #349): `GET /categories` and `GET /categories/{slug}/rows` are built, not deployed; the new Home shows the tiles from the feed and opens category pages from the rows endpoint (#356). API tests cover genre-name merging, the tile order (most-watched genres first), the collections, rows of 6 to 20 titles with a title in at most two rows of a page, and restricted users. On the same 78k-title fixture (release build): tiles 2 ms, a category page 2–15 ms, 7–8 KB gzipped per four-row page (budget: 300 ms). Still to measure on CT 113.

- **Badges and Top 10** (#352, epic #349): built, not deployed, not shown by the web app yet. API tests cover the weekly ranking (distinct viewers, then plays, last 7 days, library + IPTV), the trending fill, restricted users' ranks, the badge order and limit, the rating badge, and new episodes for library shows and IPTV series. Check on CT 113 that the Top 10 reflects the household's week and that IPTV "New episodes" matches what the provider added (it relies on the provider bumping a series' modified date).

- **Chromium 68 web build** (#304, deployed in `4c73e9d`): the production bundle supplies the built-ins it needs and targets Chromium 68 syntax. The clients job rejects chunks with newer syntax (optional chaining, `??`, class fields) and checks Home, IPTV browsing and Live TV in current Chromium with newer APIs removed. A native Chromium 68 engine and real TV playback still need verification.

- **Title page closes on a click beside the card** (#373): built and checked in a desktop browser in mock mode (click left, right, above; a selection dragged out doesn't close; phone layout unchanged). Not yet checked on the live server.

- **Title logo art and taglines** (#350): built and tested in CI (logo choice, the wanted-only worker, PNG resizes with alpha, the fields on library, IPTV and Discover responses). Not yet checked on the live server: that logos show for real library and IPTV titles, and how long the first worker pass over the library takes. Nothing displays them until the TV interface tickets (#355, #171) land.

- **Client API declarations (#105, #275; deployed in `4c73e9d`):** both the SDK and web now generate from the committed OpenAPI spec. CI rejects drift in either declaration.

- **Sign-in epic** (#150; #127, #146, #147, #148, #149): see the note at the top and FEATURES. Still to check for real: a passkey from a phone and a Mac over the LAN and the public name, the phone code on the LG TV, and Google and Microsoft accounts. **Admin actions are off until the admin enrolls a factor** (OPERATIONS → Runbooks).

- **Late subtitles (#237):** follow-up import scans and six-hour reconciliation are deployed in `3a64eeb`; verification pending. A manual Movies scan on 2026-11-18 registered Frida’s subtitle on the live server.

- **Streaming-style redesign** (#281, replaces the #177 crimson + cream theme): deployed in `49654c1`, checked in mock mode only. A scripted D-pad walk reached every focusable control on 16 pages at 1920×1080 without losing focus. Not yet checked on the LG TV, in Reel Web for Android, signed in on the live server, or with a series that really has several in-progress episodes.
- **UI polish: rows make room for the preview card, numbered-row numerals, smaller touches** (#301): deployed in `62de12d`, not yet verified on the real setup. Checked with Playwright in mock mode on desktop (1440×900: poster, landscape and numbered rows, first tile, last tile clamped at the right gutter, a tile at the left gutter in a scrolled row, "10", quick moves between neighbours, row scrolling with a card open, paging-arrow state at the row's end, reduced motion), in TV mode at 1920×1080 with arrow keys (opaque card, neighbours part, holding an arrow opens nothing, the D-pad scroll lands on the tile's resting position) and at 390 px (no card, no overflow). Not checked: the LG and Samsung TVs (Chromium 68 rendering of the SVG numerals and the inlined font), Reel Web for Android, or the live server.
- **Pages left open across a deploy** (#347): the Google TV app kept running the old bundle after a deploy, and opening an IPTV film failed because that build's lazily loaded page was gone and the server answered with `index.html` (200, `text/html`). Missing `/assets/*` files are now a 404, and the web app reloads once when a lazily loaded page fails to load (not again within a minute). Deployed in `4c73e9d`, not yet verified on the real setup; check by leaving the TV app open across the next deploy.
- **Trailers for library titles** (#302): the server half (TMDB videos during enrichment, the startup backfill, `trailer_youtube_id` on item detail) and the title-page **Trailer** action are deployed in `37d077d`, not yet verified on the real setup. Unit and integration tests cover the trailer choice, the backfill and the API field. Checked with Playwright in mock mode on desktop (1440×900: a film with a trailer opens and plays the overlay, Esc closes it and focus returns; a film without one shows no button) and in TV mode at 1920×1080 with arrow keys on a series (→ reaches Trailer, Enter opens it with focus on Close, Back closes it). Still to do: check against the live server once the backfill has run, on the real TV, and the muted trailer in the desktop preview card, which isn't built yet.
- **Player redesign, "open picture"** (#293): deployed in `b12243d`, not yet verified on the real setup. Checked with Playwright in mock mode: desktop (1440×810, and 770–1400 px wide with no overlapping controls), TV mode at 1920×1080 with arrow keys (Down from the timeline lands on Play, every action plus the mode label and Back are reachable, the Audio & subtitles menu traps focus, moves between its columns with ←/→ and returns focus to its button), and phone sizes 863×360, 667×375 and 412×915 (every target at least 44 px, Next clear of the other actions, which fixes #264 in mock). The cast remote view keeps its look. Not checked: a real phone, the LG and Samsung TV apps, Safari, or the live server.
- **YouTube-style click** (#183): a mouse click plays/pauses (double-click = full screen, undoing it); a touch tap shows the controls and a double-tap on a side seeks ±10 s, adding up. Checked with Playwright in mock mode (mouse 1280×800, touch 390×844, 1920×1080 TV with arrow keys); deployed in `79e03f9`, not yet checked on a real phone.
- **Phone bottom bar** (#180): five tabs + More (sheet with the rest); the inverted rail focus is keyboard/TV only, so a tapped tab no longer stays dark. Checked with Playwright (touch emulation at 360/390/430 px, desktop, 1920×1080 TV with arrow keys) in mock mode and against the live API from a dev build; deployed in `aa4cfa3`, not yet checked on a real phone. `viewport-fit=cover` is new: iPhone landscape (player, Live TV) needs a look on the device.
- **Report a problem** (#144): deployed in `4c73e9d` (follow-up in `93b01b1`), not yet verified on the real setup. API tests cover a user's report waiting for an admin, an admin's report replacing at once, dedup, the daily limit, an Arr failure recorded on the report, a season-pack episode that keeps the pack, and Fix match; all with mocked Radarr/Sonarr. A scanner test covers the hold that keeps the item and its watch state while the file is replaced. Checked with Playwright in mock mode on desktop, phone and 1920×1080 TV mode with arrow keys (title page, player flag, admin Reports). Still to check on the real setup: *The Odyssey* through Radarr (blocklist, delete, new download, same item afterwards).
- **Trailers on Google TV (Reel Web for Android) showed YouTube error 153** (#302): the embed request carried no referrer, because Reel serves pages with `Referrer-Policy: no-referrer` and YouTube now refuses embeds without one. The trailer iframe now sets `referrerpolicy="strict-origin-when-cross-origin"`. Reproduced on the owner's Google TV Streamer (WebView 157) and confirmed there by setting the attribute on the live iframe, after which the trailer played; the fix is deployed in `4c73e9d`, not yet verified on the real setup.
- **Discover trailers** (#302): the Discover title sheet's **Trailer** button (TMDB's trailer from the same detail request, not stored) is deployed in `4c73e9d`, not yet verified on the real setup. An API test covers a film with a trailer, a series with only a teaser and a title without either. Checked with Playwright in mock mode on desktop (1440×900: the overlay opens above the sheet, Esc closes only the trailer and focus returns to the button; 12 of 40 titles without a trailer show no button) and in TV mode at 1920×1080 with arrow keys (Add → Trailer, Enter opens it, Back closes it). Not checked on the live server or the real TV.
- **Reel Web for Android, emulator-only details** (#226, #227, #228, #230; the app itself is ✅ on the owner's phone): the WebView shell, Back order, full-screen video, offline recovery and the playback matrix ([design §8](design/225-android-web.md#8-playback-in-webview-230)), checked on a phone emulator (live server, and a dev build of the web app for #227/#228). Fixed in #228: an unroutable address now shows *Can't reach Reel* after 20 s instead of a blank page for minutes, and the app reloads by itself when the network returns. The ~20 s cold start from #226 didn't reproduce (0.9–3.4 s measured). A page's own `location.reload()` isn't covered by the load timeout. A reported black bottom half after hiding the keyboard didn't reproduce on the emulator. The full matrix hasn't been repeated on the phone, and it isn't tried over Tailscale off the LAN yet. Emulator first-frame times are software-decoded and not phone results. The headset-button fix (A68) is built. Open from the matrix: replay the Main 10 title (Ant-Man and the Wasp) with the #245 fix, #246 (hls.js request storm after a burn-in switch; 🧪 fix deployed in `4c73e9d`, to replay), #247 (*Next* left full screen; deployed in `83d40c4`), #248 (Live retune after returning from the background; deployed in `83d40c4`).
- **webOS/Tizen apps:** the webOS app is ✅ (owner's LG TV, 2026-11-19, #17). The elapsed-time fallback (#131) and Live TV fullscreen sizing fix (#132) are deployed in `3a64eeb` and awaiting hardware verification in the LG browser and app. Tizen has yet to be installed on a TV, and its package ID is a placeholder.
- **Casting:** AirPlay and Chromecast still need successful playback verification on real devices. Casting to a TV on the sender's network (#309) is deployed in `00c369f`, not verified: senders away from the home LAN get cast URLs on the public name. CT 113 has `REEL_CAST_LAN_NETWORKS=10.10.10.0/24,!10.10.10.1` (Tailscale clients arrive as `10.10.10.1`). Still to check: a cast from outside the LAN to a Chromecast or AirPlay TV. Chrome (158, macOS) didn't offer the Chromecast at all, because Reel greyed the row out until Chrome reported devices and Chrome only looks once its picker opens. Found from a laptop off the home LAN on 2026-12-02; built (🧪 #378): the row stays enabled. First AirPlay try (Safari on a Mac off the home LAN → LG OLED65B3, 2026-12-02) looped: a new session every second and 404s on the TV, because the player's source swap dropped the route for a moment and Reel took that as a disconnect. Fix built (🧪 #381), not yet tried on the TV. The Google TV Streamer loaded Reel’s HLS stream then stopped with a receiver error (#401). Standalone test streams confirmed AAC plays and AC3/E-AC-3 fail on both a Google TV Streamer and an older Chromecast. The shared H.264 1080p and AAC 5.1 preset is built and needs a cast from Reel on the updated server. DLNA and Reel TV apps on the sender's network: #311. **DLNA** only reaches TVs on the server's LAN, needs the TV IPs + a CT 113 firewall rule.
- **Colour-button legend on TV** (#134): deployed in `4c73e9d`, not yet verified on the real setup. Unit tests cover the legend resolution (remote order, `when`, layers, overrides). Checked with Playwright in mock mode at 1920×1080 in TV mode with arrow keys and synthetic colour-key events: the Live TV groups row, the group browser and its pin/hide menu, a playing channel, full screen with and without the OSD, and the guide; no legend on desktop (1440×900) or phone (390×844). Not checked on the LG or Samsung TV.
- **TV focus on Live TV and the source switch** (#243): deployed in `4c73e9d`, not yet verified on the real setup. Live TV takes focus on open even when the nav link that opened it kept it (Watch in the hero when nothing is tuned, else the tuned or first channel card), Watch keeps focus when it starts a channel (on the picture from the hero, on Full screen from the panel), and switching Movies/Shows between My library and IPTV keeps focus on the pressed segment instead of dropping it to the page. Unit tests cover the landing rules; checked with Playwright in mock mode at 1920×1080 with arrow keys (and against `main`, where focus stayed on the top-bar link and fell to `<body>`). Not checked on a TV.
- **Reel Web on Android TV** (#231): checked on the Android TV emulator only (D-pad and `adb` key events, a dev build of the web app against the live API), not on a real TV or remote. Live TV and the IPTV source switch left focus on the rail/body for one press; the fix is deployed in `4c73e9d` (#243, below). An HEVC + E-AC3 title stalled on the emulator (audio transcode, no segment in 25 s), which is #230's to classify.
- **Web identity in Reel Web for Android** (#229): client `android-web`, "Reel Web on <model>", TV mode from the ` (TV)` token, Chromecast off in the shell. Checked with Playwright using spoofed shell user agents (mock mode, and the live API storing the session); deployed in `3a64eeb`, not yet seen through the real APK on an emulator or phone.
- **Continue watching and Next up** (#135): deployed in `93b01b1` for library and IPTV titles, not yet verified on the real setup. Playwright mock checks cover Home and both source modes in Movies and Shows at desktop and phone widths and at 1920×1080 with arrow keys. Resume and advancing after a finished episode still need verification on the live server and LG TV.
- **My List** (#139): deployed in `93b01b1` for library, IPTV and requestable titles, keyed by title identity (A105). Checked with Playwright in mock mode at desktop, phone and 1920×1080 TV mode (arrows to the button, yellow key on a card). Not yet checked on the live server or the LG TV, and the yellow key isn't in the key legend yet (#134).
- **IPTV history across provider changes** (#140): deployed in `93b01b1`; tested with two fake Xtream providers using different stream ids (progress, played state, an episode after its list loads, favourites by tvg-id and by name, an unmatched title and channel kept, a disabled source handing over). Not exercised on the live provider; a real switch hasn't happened. There's no JSON export/import of history.
- **IPTV movie genres** (#239): the live catalog had 22 tagged movies out of 41,368. The bulk import, TMDB backfill and full-catalog picker are deployed in `3a64eeb`. Live backfill coverage isn't checked yet.
- **IPTV ratings** (#138): TMDB scores for IPTV cards and title pages, filled by a paced background worker, plus IMDb / RT / Metacritic on title pages through `/reviews`. Checked with server tests (wiremock TMDB: one lookup per identity, title matching, dead ids, the detail-page lookup) and Playwright in mock mode (desktop, phone, 1920×1080 TV with arrow keys). Deployed in `93b01b1`, not yet verified on the real setup; the first pass over the live catalog will take many hours, and the TV check on the real catalog is the owner's.
- **IPTV versions** (#137): one card per title in browse, lanes, search and category counts, a version picker on title pages (remembered per user), and progress shared across versions. Checked with server tests on a fixture catalog of messy provider names (six listings of one film, remakes, a same-name film in the same year, cuts, yearless copies), an API test, and Playwright in mock mode (desktop, phone, 1920×1080 TV with arrow keys: pick a version, play it, come back to it preselected; a show's French version). Deployed in `93b01b1`, not yet verified on the real setup; the startup pass groups the live catalog; real provider names may need more tags in `vod_title`.
- **IPTV VOD remux/transcode playback** through the upstream proxy (#3; direct play is verified, remux seek was broken on `65bd851`, fix deployed in `70d03eb`: #92). Reviewed in code and
  covered by CI tests with local fake providers (2026-11-11):
  - Movie and series episode, direct play (proxied through `/vod/direct` with `Range`) and remux/transcode (ffmpeg
    reads a loopback proxy URL, `Range` passed through).
  - A remux seek never holds two provider connections, and stopping closes the connection. ffmpeg's own HTTP seek
    (5.1 in the image, 8.0 in CI) opens the new connection *before* closing the old one, so every seek (matroska
    cue lookup, restart at a new position) briefly needed two. The proxy now gives a session's input one
    connection: a new request cuts the previous one and waits for it to be released
    (`exclusive_input_closes_the_old_connection_before_a_seek_opens_the_next`,
    `remote_remux_seek_and_stop_keep_a_single_provider_connection`).
  - **A remux can be seeked** (#92, deployed in `70d03eb`). On build `65bd851` (#3 check) a forced
    VOD remux played with one provider connection but could not be seeked: remote copy sessions skipped the
    keyframe index and served ffmpeg's EVENT playlist without ENDLIST, which hls.js treats as live
    (`duration = Infinity`, nothing seekable). The index is now read from the MKV Cues / MP4 `stss` with a few
    `Range` requests through the session's exclusive proxy token (cached per title), so the playlist is a full VOD
    playlist and a seek restarts ffmpeg at that keyframe, still with one provider connection
    (`remote_mkv_remux_is_seekable`, `remote_mp4_remux_with_moov_at_the_end_is_seekable`,
    `provider_without_range_support_falls_back_without_downloading_the_file`).
  - Takeover, stop or idle reap now also closes a **paused** direct-play stream (it used to keep the provider
    connection open until the browser let go).
  - The source's configured User-Agent is now used for every VOD request (probe, direct play, ffmpeg, subtitles);
    before, only the probe used it.
  - No provider URL or login in ffmpeg/ffprobe argv, client errors or the proxy's logs.
  - Live, read-only (2026-11-11, build `99b0deb`): CT 113 container logs (30 days) and `ps` had no provider login,
    Xtream credential paths or `username=`/`password=` values; the only provider URL in the logs is a masked
    guide URL (`username=***&password=***`); the running ffmpeg reads `pipe:0`. **Playback was not tried live**:
    someone was watching live TV, and the provider allows one connection.
- **Direct (local) Live TV playback** (#77): built and tested in CI, not yet tried on a TV or against the real provider. `REEL_ALLOW_DIRECT_LIVE=true` **is set on CT 113** (found by #16, 2026-11-15). 🧪 #126 restricts it to LAN or Tailscale clients with IPTV access (deployed in `4c73e9d`, not yet verified on the real setup).
- **Live TV HLS upstreams through the upstream proxy** (#11): built and tested in CI with local HLS fixtures, deployed in `65bd851` (the provider has no HLS channels, so it isn't exercised live). Only channels whose provider URL is HLS (`.m3u8` or an HLS content type) go through ffmpeg and the proxy; raw MPEG-TS channels are read by the hub directly, as before. Tokens of a playlist that is still in flight when its lease or session ends are no longer registered (they used to outlive the hub connection until their sliding expiry; `a_playlist_in_flight_when_its_owner_ends_registers_nothing`).
- **Compressed HLS playlists** (#112, item 1): built and tested in CI, deployed in `86de9a4`. Every `.m3u8` response is sent brotli/gzip when asked (`playlists_are_compressed_media_is_not`: master and media playlists decode to the same bytes; segments and direct play come back uncompressed, and a ranged direct-play request is still a `206` with the exact slice). Local run, 2.5 h title (2,250 segments), signed media playlist: 216,234 B plain → 6,512 B gzip → 2,788 B br; hls.js 1.5 in Chrome parsed the br playlist and buffered the first segment. Still open in #112: short first segments, trailing-`moov` MP4s, hls.js startup tuning.
- **Live TV transcodes under the transcode limits** (#13): built and tested in CI
  (`live_transcodes_count_against_the_transcode_limits` with an MPEG-2 fake provider,
  `external_transcodes_count_against_the_limits`), deployed in `1a39b38`.
- **Provider login hidden in admin responses; library links scoped to visible libraries** (#15): built and tested in CI
  (`admin_source_responses_never_contain_provider_credentials`,
  `discover_cards_link_only_library_items_the_viewer_can_open`, the downloads test), deployed in `1a39b38`.
- **Notifications** (Discord/Telegram/webhook).
- **Repeated *available* notifications** (#276): fix deployed in `2fddeab` and covered by unit tests. The owner's check on a real multi-batch import is pending. A stale tracker or webhook update can no longer move an `available` request back in flight, which is what re-sent the notification on later imports.
- **Player menus in full screen** (#94, deployed in `790b7e1`). Checked 2026-11-15 with Playwright in mock mode: in real
  browser full screen (Chrome) the speed, audio, subtitle and "Play on…" sheets open over the video, work with
  mouse and keys, and close without leaving full screen; a toast shows too. Leaving full screen with a sheet open
  keeps it open with focus inside. 1920×1080 TV mode (arrow keys, Back) is unchanged. Not checked: Safari.
- **Next episode keeps full screen** (#247, deployed in `83d40c4`). Checked 2026-11-19 with Playwright in Chrome through a dev
  server: mock mode and the live API (The Remarried Empress E1 → E2), desktop mouse, phone touch (Pixel 7 landscape) and
  1920×1080 TV mode (double-click the picture, arrow keys to *Next*, OK). Full screen stays on through *Next*, the new
  episode's button toggles it, Back leaves it, and a sheet opened afterwards shows over the video. The same run on `main`
  loses full screen at *Next*. On the Android 15 phone emulator, Reel Web (debug, real `adb` taps) stays in landscape full
  screen from E1 to E2 and turns back to portrait on Back. Not checked: Safari, a real phone or TV.
- **Settings → Playback inside the settings layout** (#88, deployed in `790b7e1`). Checked 2026-11-15 with Playwright in mock
  mode: desktop (nav kept, Playback highlighted, back/forward, prefs save in the pane), as a non-admin (rail → Settings
  opens Playback; nav shows Playback + About; `/admin/…` says admin-only), the player sheet's "Subtitle & audio
  preferences" link, and 1920×1080 TV mode (Right from the Playback link enters the pane, Left returns to it, up/down
  stay on their side). Not checked live yet.
- **Playback quality choice** (#87, deployed in `86de9a4`). Checked 2026-11-16 with Playwright, mock mode and the dev build
  against the live server (nobody else watching, progress pings stubbed): Settings → Playback → Quality saves per
  device and every decide sends it; the player's Quality sheet re-decides from the playhead and the server replaces
  the session. Live: Original on Spider-Man (H.264 + EAC3 MKV) → video copy, audio-only transcode; 720p on the same
  file → VAAPI transcode with "quality 720p requested"; Original on Frankenstein (4K DV) → the "Can't play the
  original here" card, then Play transcoded → tone-mapped 1080p. User-limit wording checked in mock only (no user
  has a limit live). 1920×1080 TV mode with arrow keys (mock and live): the button, the sheet and the card's
  Play transcoded are all reachable, and focus stays on Quality after a switch. Over this Mac's remote link
  (~2 Mbit/s that day) Original at 25 Mbit/s can't keep up and stalls; 720p plays.
- **Pause and session loss** (#95, #100, #96; deployed in `bc6c69b`, owner verification pending). A paused player keeps its
  converted session: it pings `paused: true` every 10 s (up to 30 min of pause), and the server gives such a session
  30 min instead of 60 s (`paused_session_*`/`an_abandoned_paused_session_*` tests). A session the server ended
  anyway is reopened at the same position, right away if playing and on the next play if paused. A recovery (reload,
  decoder restart) or an automatic reopen no longer starts a paused video: that was #100 (the adapter called
  `play()` after every recovery step, and the app's reopen used `autoplay: true`). Checked 2026-11-15 with Playwright
  in mock mode, desktop and 1920×1080 TV mode (Enter on the play button): paused + session reaped → stays paused, no
  overlay → play reopens at the same spot; a media error while paused → reloaded at the playhead, still paused (the
  old code started playing by itself); reaped while playing → reopened within ~10 s, still playing.
  #96 (The Mongoose stalls): reproduced live on `70d03eb`. Chrome's HTTP/3 connection over Tailscale wedged in 3 of 5
  runs (segment headers arrive, the body never does, and every request on the connection hangs, progress pings
  included), so the server saw nothing and reaped the session. 2 of 2 runs with `--disable-quic` played past the first
  minute. The transport is #108 (owner decision at Caddy); the player now reopens the session once the connection
  is back, and a stall's error says whether a segment is stuck in flight.
  Live on `bc6c69b` (2026-11-15, Playwright, Chrome over Tailscale, The Mongoose from 85 s; desktop and 1920×1080
  TV mode with arrow keys and Enter): over TCP (`--disable-quic`), a 5.5 min pause sent 33 `paused: true` pings
  10 s apart, the session stayed on the server the whole time (no reap), the video stayed on the same frame and
  resumed from it on play; with its session ended while paused it stayed paused without an error, and play opened
  a new session at the same spot. Over HTTP/3 the same start wedged again (`segment 9 requested … ago and still
  loading` while the segment was ready on the server), and the automatic reopen's `decide` hung on the same
  connection ("Can't reach your Reel server"): that's #108, not fixable in the app. The stall message after a
  rebuild reported the old pipeline's last segment; it now reports the rebuilt player's own state (playlist in
  flight, or nothing since the restart).
- **Player and connection resilience** (#91, #93, #81, deployed in `70d03eb`). Checked 2026-11-12 with Playwright
  (mock mode, and the new web client against the live `65bd851` server; desktop and 1920×1080 TV mode):
  - Chrome had been playing HLS with its **built-in player**, not hls.js (`canPlayType(mpegurl)` is now "maybe"
    in Chrome), so the app had no say over buffering or retries; `CHUNK_DEMUXER_ERROR_APPEND_FAILED` in #91 came
    from it. hls.js is now used wherever MSE exists. Against the live server: start at 2:30 in ~10 s,
    `init.mp4` loaded once (the startup double-load is gone), and two connection resets on one segment were
    retried with no error.
  - Live TV on the old 6 × 1 s window (France 5): a `404 seg_00016` was recovered without an error; when the
    provider feed itself stalled (`upstream failed: stalled: no data for 8.0s`, five times in a minute) the player
    showed "Catching up with the live stream…" and then re-tuned once by itself. The longer server window (30 s
    + 20 s grace) is in CI only.
  - #81: with the browser offline, a page showed "Can't reach your Reel server" and filled in by itself ~1.4 s
    after the network came back; the events socket was replaced after a long absence from the tab.
  - Not checked: the 90 s VOD buffer riding out the 2:44–3:16 bitrate peak. The test Mac's link to the server
    was below the file's bitrate the whole time (10 downloads running), so it starved either way; that needs a
    link faster than the file's average. Chrome over HTTP/3 on Tailscale wasn't reproduced (Playwright went
    through the dev proxy over TCP).

- **7.1 AAC in the browser** (🧪, deployed in `aeefdca`, not yet verified): a file whose main audio is 7.1 AAC (Guardians of the Galaxy
  Vol. 3, file 56) stopped at 0:00 with "mediaSourceRequiresReset" in Chrome, on the owner's Android phone and on
  desktop. The server copied the 8-channel AAC into the remux, and Chrome's MSE AAC parser refuses 7.1 AAC (this file
  signals it with a program config element; ffmpeg's own 7.1 AAC uses channel config 12, also refused). MSE players now
  get 7.1 AAC as 5.1 AAC with the video copied; 5.1 AAC and 7.1 Opus are still copied (checked in Chrome with the
  file's real audio track). Not caused by #111 ①: the same title fails the same way on the build before it.

## Playback baseline (2026-11-15, build `70d03eb`, #102)

Measured read-only, with the admin's 6 Mbit/s cap in place. Full numbers, the comparison with YouTube and the
proposal are in [#102](https://github.com/mrafik92/reel/issues/102#issuecomment-6887831224).

- **Test paths.** Desktop Chrome on a Mac **outside the home LAN, over Tailscale** (direct, RTT 100–230 ms, raw
  throughput swinging 4–27 Mbit/s, default HTTP/3). Server-side numbers are from loopback inside CT 113, so they
  show the pipeline without the network. A browser on the home LAN wasn't measured.
- **Browser over Tailscale:**

  | Title | Mode | Delivered | Decide → first frame | Seek +45 s / to 50 % |
  |---|---|---|---|---|
  | Paranormal Activity (1080p H.264 MP4, 2.7 Mbit/s) | direct play | 1080p, original | 8.9 s (the `moov` is at the end: 4.1 MB tail fetch first) | 9.5 s / 4.1 s |
  | Meet Joe Black (1080p HEVC 10-bit MKV, 6.5 Mbit/s) | transcode 720p (cap) | 720p H.264 ~4 Mbit/s | 1.8 s | 12.7 s / 4.0 s |
  | Spider-Man 2002 (1080p H.264 + EAC3, 24.7 Mbit/s) | transcode 720p (EAC3 + cap) | 720p H.264 ~4 Mbit/s | 3.0 s | 4.2 s / 11.8 s |
  | Frankenstein (4K HEVC DV/HDR10, 25 Mbit/s) | transcode 720p, tone-mapped to SDR | 720p H.264 SDR | 9.9 s | 6.8 s / 9.7 s |

  Opening the player page adds 2.3–4.1 s before decide. Every stall (2–4 per ~70 s run, 0.3–5.3 s) followed a
  seek, on a fixed 4–5.5 Mbit/s rendition while the link dipped; one never recovered (#108).
- **Server pipeline (no network):** decide 0.04–0.06 s; first segment ready 0.7–0.8 s after decide for 1080p
  sources and 2.6 s for the 4K DV tone-map; far seek 1.0–2.7 s; transcodes run at 8.3× / 5.9× / 2.6× realtime.
  CT 113 serves a file at ~1.9 Gbit/s on the host bridge, so the server isn't the throughput bottleneck.
- **N100 (VAAPI, ffmpeg 5.1, iHD 23.1.1):** remux 107×; 1080p→720p H.264 9×; 1080p HEVC encode 3× (6× with
  `-low_power 1`); 3-rung H.264 ladder 2.5× (4.3× low-power); 4K DV tone-map 2.6×; two concurrent 1080p→720p
  4.5× each. H.264/HEVC (Main10)/VP9 encode in hardware; **no AV1 encode**. Plex shares the GPU on CT 113.
- **Effect of the cap (estimate from probe data, Chrome on this Mac):** 124 of 311 files (40 %) get a video
  transcode, 95 of them only because of the cap; without it, 29 (9 %: HDR/4K/10-bit H.264).

- **Honest connection errors** (#90, deployed in `86de9a4`). Checked 2026-11-16 with Playwright on a production
  build (`vite preview`), with failures simulated by route interception: a dropped connection on Live TV shows
  "Couldn't load your channels / Check your connection and try again" with **Try again** and no `?mock=1` tip
  (the tip is compiled out of production bundles); a 503 shows the server's message; browser offline shows
  "You're offline"; a failed refresh of an already-loaded Live TV list keeps the list and shows a toast; in
  1920×1080 TV mode an arrow key lands on **Try again** and it stays focused through the background retries
  (the card is no longer swapped for the skeleton on each attempt). Mock mode unchanged. Signed in against the
  live server (`8b5fbbb`-era server, channel list only, nothing tuned): the list loads; with `iptv/*` requests
  reset, a fresh load shows the card and Try again recovers, and a refresh of an already-loaded list keeps it with
  a toast. Cancelled requests are covered by unit tests (`clients/apps/web/test/http.test.ts`). Not checked: a
  real outage with the container stopped.

## Known gaps / bugs

| Area | Gap |
|---|---|
| Network | Chrome over HTTP/3 on Tailscale (MTU 1280) saw `QUIC_TOO_MANY_RTOS`, status-0 responses and wedged QUIC connections (#91, #93, #96, #108). **Applied 2026-11-15 on CT 107:** Reel's LAN handler sends `Alt-Svc: clear` and h3 is off on the public `:8443` listener, so Chrome uses HTTP/2 for reel.rafikii.co (checked: a reload over Tailscale was all h2). Other LAN sites keep h3. Not yet re-checked: a long playback over Tailscale without wedges (#108) |
| Ops | Caddy's packaged unit ran `caddy run --environ`, which wrote CT 107's Cloudflare token (`CF_API_TOKEN`) to the journal at every start. `--environ` is removed (drop-in, 2026-11-15) and later starts are clean, but the token is **not rotated yet** (owner deferred it) and the old journal entries are still there; purge them after the rotation (OPERATIONS → Public edge) |
| Player | **Automatic quality is built, not verified** (🧪, #111 ③, #1): hls.js browsers get a multi-variant session, a stored bandwidth estimate and local quality switches (see FEATURES). Checked against the live server on 2026-11-18 from a slow remote link (~0.5–2 Mbit/s): Meet Joe Black started on its 480p HEVC rung, stayed there with no stall, and pinning Original started the original variant lazily without a new decide. Not yet measured: the design's 3.5 Mbit/s throttled run (no stall > 1 s over 5 min, original within 30 s of unthrottling) and the LAN first-frame/far-seek times. Safari, webOS/Tizen, casts and IPTV VOD still have no automatic quality: on a slow link, pick 720p/480p (each pick reopens the session) |
| Player | **One rendition per session**: no multi-variant playlist, so the player can't step down on a link dip or start low and climb. #111 replaces this (A6, design approved: [design/111-multivariant-hls.md](design/111-multivariant-hls.md)). Part ① (aligned variants, #182) is merged. Part ② is built and tested (🧪): the variant set, the multi-variant master, lazy rung admission with the transcode caps re-checked, idle stop (30 s), and the API fields (`adaptive`, `bandwidth_kbps`, `variants`, `start_variant`, Now playing's `variants`/`delivering`). Part ③ (the web client) is built and tested (🧪) and in review. A link slower than a file's peak bitrate still stalls (e.g. The Remarried Empress E1: 5.9 Mbit/s average, 11–13 Mbit/s at 2:44–3:16). The player now waits and recovers instead of stopping (#91), but only a lower rendition fixes it (#87, #111; with ③ the hls.js player steps down by itself) |
| Player | **Bursty originals flapped between 1080p and 480p** (#380): the original's `BANDWIDTH` was guessed as 1.7× its average, so hls.js gave up on heavy segments of The Odyssey (3.45 Mbit/s average, 15.4 Mbit/s over 30 s) and fell to 480p, the only rung its average allowed. Fixed and tested (🧪): the peak is measured from the keyframe index and a 720p step is offered (A119). Not yet checked on the live server |
| Player | HDR/DV files are always tone-mapped to SDR in the browser (the profile probe reports no HDR), and the tone-map is the slowest path (2.6× realtime, 9.9 s to first frame remotely) (#114) |
| Player | Start-up costs on slow links: MP4s with a trailing `moov` make the browser fetch the index from the end of the file first; transcode segments are 4 s from the start (#112) |
| Player | 🧪 (deployed in `4c73e9d`) Browser VOD sends the probed HEVC depth and profile. An incompatible HLS master or a master that starts no media requests surfaces a playback error (#245). Replay Ant-Man and the Wasp on a Main-only Android decoder to verify the transcode |
| Player | 🧪 After a switch to burned-in PGS subtitles, hls.js re-requested one 480p segment ~250 times in 30 s, and the 429 was the server refusing that rung (transcode cap). The player now keeps ABR off a refused rung for 30 s, and off a rung whose fragment is requested 8 times in 2 s (#246, deployed in `4c73e9d`). Desktop Chrome looped every ~2 s on a refused rung and no longer does; the emulator's 100 ms storm still needs a replay. *1080p* in a session whose top variant is 1080p allows every variant (rungs are caps, not pins), so it showed *playing 480p* |
| Player | 🧪 Fixed by the #293 redesign (live since `942ec63`), which moved *Next* into the fixed-width action row (#264: on a landscape phone at 863×360 CSS px *Next* overlapped the Audio button). Re-measured with Playwright in mock mode at 863×360 and 932×430 landscape, 412×915, 390×844 and 360×740 portrait (touch), 1440×900 desktop, and 1920×1080 TV mode with arrow keys: no overlapping controls, every button's centre hits that button, no horizontal scroll, *Next* is 134×48 in landscape and 45×45 in portrait. Deployed in `4c73e9d` (#264). Still to check by tapping ⏭ on a real landscape phone |
| Player | 🧪 webOS direct play could stay stuck after a connection reset: later plays got a decision, but the TV made no media request (#258). Deployed in `4c73e9d`: a stall watchdog in the webOS adapter (no progress for 25 s while meant to play, or a start that never loads, becomes an error), and after a failed direct play on a native pipeline the player reopens as HLS (a profile with no containers, so the server remuxes). Checked with unit tests and a webOS user agent in mock mode (the watchdog fires at 25 s and the player reopens). Not checked on the TV: whether the TV's player fires `waiting`/`error` after the reset, whether HLS gets going where the file URL didn't, and what reset the connection in the first place |
| Transcode | VAAPI output is always H.264, even for HEVC-capable clients (#113 part 2, after #111). The low-power encoders (part 1) are built and tested, not yet checked live |
| IPTV | Some provider feeds stall for 8 s at a time (France 5 on 2026-11-12); the hub reconnects and the player re-tunes, but the picture freezes meanwhile |
| Reviews | IMDb/RT/Metacritic scores need `REEL_OMDB_API_KEY` |
| EPG | Al Jazeera guide fully covered by AE1 (fine). The EG1 guide is stale upstream (removed) |
| IPTV | Live HLS has no quality ladder (live transcode is fixed) |
| IPTV | A VOD remux of a file without a container keyframe index (MPEG-TS, AVI), or from a provider that ignores `Range`, still serves ffmpeg's EVENT playlist and can't be seeked (#92). Transcodes and MKV/MP4 remuxes are seekable |
| Downloads | 🧪 #145 (deployed in `4c73e9d`, follow-up in `93b01b1`) adds **Needs manual import**, the Arr diagnosis for admins, and one row per download for cases like the blocked *Common Side Effects* season pack. Live verification remains pending. |
| Requests | **Torrent searches fail in bursts, outside Reel** (#66). Root cause: gluetun's DNS-over-TLS to Cloudflare (1.1.1.1:853) times out or gets reset. Prowlarr runs inside gluetun, so every indexer fails at the same moment (`EAI_AGAIN`: 119 of 165 indexer errors from 2026-10-30 to 11-10). The same DoT path feeds gluetun's health check, which caused VPN reconnect loops of 4 h (11-03) and 3 h (11-05). Prowlarr's backoff then reaches Radarr/Sonarr as HTTP 429, and they escalate their own backoff up to 12 h. Requests made in that window search with **0 active indexers**, and Reel marks them `not_found`. There are no Cloudflare/VPN-IP blocks, and Prowlarr↔Arr sync is fine. Fix awaiting owner approval (CT 105): switch gluetun to Proton's in-tunnel DNS, then Retry the 8 `not_found` requests (releases exist for them). Surfacing this in Reel is covered by #67 |
| Toolchain | Rust 1.100.1 is pinned locally, in CI and for Docker builds (#27). sqlx is on 0.9 (#80, 🧪 deployed in `93b01b1`; migrations 0021–0029 applied cleanly on it): its bundled SQLite (`libsqlite3-sys` 0.40) closes RUSTSEC-2026-0459, and `cargo audit` has no exceptions left (see Security posture) |

## Security posture

**Sign-in epic (#150, deployed in `c03f32b`, not yet verified).** It closes the in-Reel part of #127: admin powers need the LAN or Tailscale on every route, and a second factor. The Caddy `@lan_only` rules stay as a second layer. `cargo audit` on this build reports only RUSTSEC-2026-0459 (#80, accepted). `url` moved to 2.5.9 because WebAuthn calls `Url::origin()` on client data (RUSTSEC-2026-0592). RUSTSEC-2026-0009 (`time`) has a reasoned exception: the fix needs rustc 1.88 and Reel never parses RFC 2822. The epic hasn't had an independent security review, which is worth doing before #32.

### Re-review 2026-11-15 (#16): GO with conditions

The go/no-go gate for the DNS-only public edge (A39, #32). Three independent reviewers worked from one brief:
Claude Opus 5.5, Claude Sonnet 5.5 and Claude Fable 5.1. GPT wasn't available: the Codex provider is disabled
in the orchestrator, so the council had no non-Claude member this time. The coordinator verified every finding
against the code and dropped the ones it couldn't confirm. The review covered `origin/main` `1b5c1ed`, which is
the live build `1a39b38` plus docs, and `deploy/ct107/reel.caddy`. Live checks were read-only.

**Result: no Critical or High findings.** No auth bypass, IDOR, setup bypass, SSRF, path traversal or ffmpeg
injection was found from the internet. Verified for this review:

- **Edge path blocks.** Caddy 2.11.7, the same build as CT 107, ran locally with PIECE 2 in front of an echo
  backend. Case, percent-encoding, `//`, `./`, `../`, `%2F` and trailing-slash variants of the blocked paths
  get a 403.
- **Variants Caddy lets through.** Some forms pass Caddy: `;` path parameters, a trailing `.`, `%00`, `%20`,
  a backslash, `%5c` and `setup%3F`. Sent straight to Reel, none of them matches a route; they all fall
  through to the SPA. Every API route is under `/api/v1`, with no second mount or alias.
- **Client IP.** Reel on CT 113 sees `10.10.10.73` as the TCP peer, because Docker's DNAT keeps the source.
  It trusts XFF only from that peer, so a client behind the public site gets its real address. That means the
  LAN-only `/setup` check and the login lockout key on the real client.
- **WAN source.** WAN connections reach Caddy `:8443` with their real public source. In 7 days of public access
  logs, the only private source was OPNsense hairpin traffic from the LAN.
- **Information leaks.** Unauthenticated `/api/v1/health` returns only `{"status":"ok"}`, and
  `/api/v1/openapi.json` needs sign-in.
- **#14 on CT 113.** `/appdata` is `0700`; `reel.db`, `-wal`, `-shm` and `signing.key` are `0600`.
- **Slow clients.** Caddy's default read-header timeout cut a slow header off after about 65 s.
- **Blocked admin API in the web app.** A 403 shows "You don't have access to that". It doesn't sign the user out.

**M2 fixes re-checked**, all in the live build: #7, #8, #9, #10, #11, #12, #13, #14 and #28 close their findings.
#15 is partly closed: library links are scoped, but Discover's availability badge and download progress are still
server-wide in the live build. 🧪 #128 scopes both (deployed in `4c73e9d`).

**New tickets** (milestone M2 for the Mediums; all in Backlog):

| Severity | Ticket | Finding |
|---|---|---|
| Medium | #125 | 🧪 Lockout audits are sampled once per minute per IP bucket. Audit rows age out after 90 days by default. Deployed in `4c73e9d`, not yet verified |
| Medium | #126 | 🧪 Direct playback and its capability flag are limited to LAN or Tailscale clients with IPTV access. Deployed in `4c73e9d`, not yet verified |
| Medium | #127 | Admin powers aren't LAN-only. An admin can sign in from the internet with a password alone, and some admin-only routes are outside `/api/v1/admin` (`POST /libraries`, `/libraries/{id}/scan`, `/requests/{id}/approve` and `/decline`, takeover, session kill) |
| Low | #128 | 🧪 Deployed in `4c73e9d` (follow-up in `93b01b1`), not yet verified: Discover badge and progress scoped to the viewer; signed URLs end with their session; `REEL_MAX_SESSIONS` (32) and the invite preset for admin-created users; stale session rows pruned every minute; WS tickets capped instead of flushed; invite codes masked in logs; library paths admin-only; casting needs `can_cast`; logo/VOD-art URLs need the feature; TMDB image downloads (8) and resizes (4) capped; Arr error bodies kept in the log; JSON 404 for unknown API paths; collision-free artwork cache keys; `?token=` doc fixed. Not changed on purpose: `/people`, `/reviews` and `/images/tmdb` stay open to every user, because library title pages use them (cast, ratings) and `/images/tmdb` only serves server-signed paths |

**Dependencies** (2026-12-01, with #27 and #80):
- `cargo audit`: no vulnerabilities and no ignores. Two warnings remain: RUSTSEC-2026-0486 (`rustix` 1.1.5 xattr
  functions, only through dev-dependencies, not in the server binary) and the unmaintained `paste` (a proc macro
  used by `utoipa-axum` at build time).
- `bun audit`: 9 advisories (1 high, 7 moderate, 1 low), all in `vite`, `esbuild` and `launch-editor`. Those are
  dev-server and build tools only. The image serves prebuilt static files, so none of them reach production.
- **#80 ruling: accept, not a blocker.** The CVE needs a crafted `reel.db` plus `-wal` pair with mismatched page
  sizes, opened by Reel. Reel opens only its own database in the `0700` data dir. Writing there already means
  full compromise. Nothing on the network reaches it. The sqlx 0.9 move (#80) now removes the
  advisory: `libsqlite3-sys` 0.40 bundles a fixed SQLite.

**Verdict: GO with conditions** for the Cloudflare DNS-only exposure (#32). All of these must hold before the
public A record and the `:8443` site go live:

1. **#125 fixed and deployed:** sample `login_locked` audits and prune `audit_log` (deployed in `4c73e9d`; verification pending).
2. **#126:** unset `REEL_ALLOW_DIRECT_LIVE` on CT 113, or deploy the restriction to LAN and Tailscale clients (the restriction is deployed in `4c73e9d`; verification pending).
3. **#127, minimum:** add method-aware blocks to `@lan_only` in `deploy/ct107/reel.caddy` for `POST /api/v1/libraries*`
   and `POST /api/v1/requests/*/approve|decline`. Give the admin account a password of 16+ random characters.
   The in-Reel rule (no admin powers from non-LAN client IPs) can follow.
4. **Out of Reel's scope, owner-postponed:** rotate the Cloudflare token (still in CT 107's journal).

Recommended, not blocking:
- Explicit `timeouts { read_header 10s idle 2m }` on `servers :8443`. Don't set `write`: it would cut long streams.
- Flip the CSP from report-only to enforced after the DevTools check. With the session token in `localStorage`,
  that's the main XSS mitigation.
- Fix #128.

### First council (2026-11-03)

A three-reviewer council ran on 2026-11-03 (a general reviewer, plus Sonnet and GPT council members). It found
**no Critical issues** and established no auth bypass, SQL injection, path traversal or shell injection.

**Fixed and deployed:**

- Login: Argon2 concurrency slots, failures recorded before verification, (user, IP) lockout, /64 buckets, input caps, sampled audit, bounded limiter.
- First-run `/setup` restricted to the LAN or a one-time token; `trusted_proxies` client-IP trust; signed URLs with `sign_epoch`; 90-day absolute sessions.
- Per-user permissions (IPTV / VOD / requests / casting); DLNA admin-only by default; Arr routing options admin-only.
- Webhooks: secret of 32+ characters, header/Basic auth, constant-time comparison, per-IP lockout, `..` paths rejected.
- WebSocket tickets; sockets closed on revoke; logs no longer contain query strings; safe post-login redirect.

**Fixed and deployed (in the live build; owner verification pending):**

- `/events?token=` removed (#28): the WebSocket accepts only a single-use ticket or an `Authorization` header, so the session token can't land in proxy or edge logs. The SDK (used by the web, webOS and Tizen builds) no longer falls back to `?token=` when the ticket request fails; it retries with backoff.
- Playback errors are generic (stderr redacted server-side); atomic stream/transcode limits; global ffmpeg process budget; single-flight subtitle conversion; no software HEVC.
- **Upstream proxy for ffmpeg/ffprobe** (SSRF policy + credentials out of argv) for VOD, remote subtitles and remote probes.
- Local ffprobe/ffmpeg restricted to `-protocol_whitelist file`; symlink-safe scanning; two-level subtitle filter escaping; scratch-disk budget.
- `stream_guard` decodes the session id (no %-encoded owner-check bypass); `/health` build info and `openapi.json` only for signed-in users.
- Container: memory 3 GB, PIDs 512, CPUs 3; transcode caps.

**The 2026-11-03 items** (all fixed; re-reviewed by #16 above):

1. ~~Upgrade `quick-xml` to ≥ 0.41; sqlx with sqlite only~~ Fixed (#7, ✅ live): `quick-xml` 0.42 (RUSTSEC-2026-0194/-0195 gone) in the XMLTV and DLNA parsers. sqlx was already built SQLite-only; every crate now uses the one workspace entry and CI fails if `sqlx-mysql`, `sqlx-postgres` or `rsa` enter the build graph. `rsa` (RUSTSEC-2023-0071) stays listed in `Cargo.lock` only, because cargo records disabled optional deps, and was ignored with that reason in `server/.cargo/audit.toml` until sqlx 0.9 removed it (#80). Verified on `65bd851` (2026-11-11): guide refresh OK, `&` and accents correct, migrations clean. DLNA discovery on the real TV still to check. A fresh `cargo audit` also found RUSTSEC-2026-0459 (bundled SQLite in `libsqlite3-sys` 0.30), tracked in #80: the fix needs sqlx 0.9, which needs rustc 1.94.
2. ~~IPTV/EPG ingestion budgets: bytes, gzip expansion, line/token sizes, record counts, deadlines~~ Fixed (#8, ✅ live): playlist, guide and Xtream API downloads have byte caps and deadlines, gunzipped guides an expanded-size cap, M3U lines and XML events/attributes/texts length caps, channel/programme/VOD/category lists count caps, and downloaded guides are deleted on every exit path. Limits in `server/crates/iptv/src/limits.rs` (ARCHITECTURE A21). Verified on `65bd851` (2026-11-11): a full refresh succeeds (11,950 channels, 41,338 movies, 15,147 series, ~54k programmes), no limit errors, no leftover temp files.
3. ~~Logo/TMDB image fetches: streaming size cutoff, single-flight, cache size budget~~ Fixed (#9, 🧪 deployed in `1a39b38`): bodies are cut off at a byte cap (TMDB 32 MiB, logos/VOD 2 MiB) or deadline (30 s / 10 s) while streaming, concurrent fetches of one image share a single download (the lock map is emptied as fetches finish), failures are remembered briefly, and the TMDB and IPTV image caches have disk budgets with LRU eviction (`REEL_IMAGE_CACHE_MAX_MB`, `REEL_IPTV_IMAGE_CACHE_MAX_MB`; ARCHITECTURE A33). Owner check on the live build pending.
4. ~~Local artwork: canonicalize under the library roots + magic-byte sniff~~ Fixed (#10, 🧪 deployed in `1a39b38`): the image route resolves symlinks, requires a library root, caps size and sniffs magic bytes. Owner check on the real library pending.
5. ~~SSRF guard gaps (IPv4-compatible v6, `64:ff9b::/96`, `2002::/16`, `192.0.0.0/24`); route **live IPTV** HLS upstreams through the upstream proxy~~ Fixed (#11, ✅ live): `net.rs` judges NAT64, 6to4, Teredo and IPv4-translated addresses by the IPv4 address they carry, refuses `::a.b.c.d`, `64:ff9b:1::/48`, `192.0.0.0/24`, `100::/64` and `fec0::/10`, and the guarded client no longer sends the previous (login) URL as `Referer` on redirects. The live hub hands ffmpeg only a loopback proxy URL. Verified on `65bd851` (2026-11-11): no provider login in ffmpeg args (472 samples) or logs. The provider has no HLS channels, so the live-HLS proxy path is covered by CI only. Live TV stalls are tracked in #93.
6. ~~DLNA discovery trust: bind control URLs to the responding IP, cap body sizes, setting to disable discovery~~ Fixed (#12, 🧪 deployed in `1a39b38`): an SSDP `LOCATION` must be on the IP that answered, AVTransport/`URLBase` URLs must stay on the description's host (a foreign volume or icon URL is dropped), descriptions (256 KiB) and SOAP answers (64 KiB) are capped, redirects are not followed, an SSDP answer can't take over a TV added by IP, and `REEL_CAST_DISCOVERY=false` turns SSDP off (ARCHITECTURE A34). Owner check on the live build pending.
7. ~~Live IPTV transcodes counted against the user's `max_transcodes`~~ Fixed (#13, 🧪 deployed in `1a39b38`): a live HLS session whose shared packager re-encodes video counts as one transcode of its viewer (joining a running packager included) and each such packager as one server-wide, together with playback transcodes, under one admission lock. A user's own oldest live transcode gives way when they zap (newest wins); playback transcodes and other users' never do. Passthrough, direct and copy/audio-only HLS don't count. Owner check on the live build pending.
8. ~~Signing key / data dir permissions created atomically (0600/0700)~~ Fixed (#14, 🧪 deployed in `1a39b38`): `signing.key` is written to a new `0600` temp file and renamed into place, the data dir and any parent Reel creates are `0700`, and a new `reel.db` is created `0600` before SQLite opens it (SQLite gives `-wal`/`-shm` the same mode). At startup the data dir is tightened to `0700` and the key, `reel.db`, `-wal`, `-shm` and `-journal` to `0600` (owner bits kept; a file the process doesn't own is logged, not fatal). CT 113 before the fix (2026-11-15): everything owned by uid 1000 (the container's `reel` user); data dir `0755`, `reel.db`/`-wal`/`-shm` `0644`, `signing.key` already `0600`, 3,586 world-readable entries. Checked on CT 113 by #16 (2026-11-15): `/appdata` `0700`; `reel.db`, `-wal`, `-shm` and `signing.key` `0600`.
9. ~~Redact `epg_urls`/source URL credentials in admin DTOs; filter `library_item_id` in Discover/Downloads by library visibility~~ Fixed (#15, 🧪 deployed in `1a39b38`): admin source responses mask the source URL, guide URLs and the Xtream username; edits accept the masked values back, refuse a URL that still holds `***`, and need the login again to move an Xtream source to another server. Discover (lists, search, detail), person pages, global search and Downloads link only a copy of a title in a library the viewer can open. Owner check on the live build pending.
10. Edge, if ever public: only Caddy 443 forwarded; block `/api/v1/{admin,setup,webhooks,cast}/*` from the WAN; CSP/Permissions-Policy at Caddy; rate limits/CrowdSec; geo allowlist. **Prepared, not applied** (#31): a reviewed Caddy site for the public `:8443` listener (`deploy/ct107/reel.caddy`, checked with Caddy 2.11.7: path blocks incl. encoded/dot/double-slash variants, XFF overwrite, headers, no h3), a merge script, the runbook and an external check script (OPERATIONS → Public edge). Reel now takes `REEL_TRUSTED_PROXIES=10.10.10.73` in plain form (it used to refuse to start), logs whose XFF it believes, and `edge_*` tests show a spoofed XFF can't open the LAN-only setup or dodge the login lockout. Decision: Cloudflare DNS-only (A39). Not done: Caddy rate limiting (module not installed; Reel's lockout covers login), geo allowlist (optional, whole public listener), CSP still report-only. Applied 2026-11-15: CT 113 trusts only Caddy (`REEL_TRUSTED_PROXIES=10.10.10.73`, the any-LAN-peer `REEL_TRUST_PROXY_HEADERS` alias is gone) and the #108 h3 part of the Caddy change; the public `:8443` site is not applied. Go-live is #32.

**Decision on record:** Reel stays **private** (LAN + Tailscale) until the #16 conditions above (#125, #126, #127 minimum) are met; then #32 may apply the public edge.

## Backlog (next)

1. Playback like YouTube (#102 proposal, awaiting owner approval): quality picker with a per-device default (#87),
   then remove the admin's 6 Mbps cap (#2); multi-variant HLS with a lazy low rung and hls.js ABR (#111, replaces
   the closed PR #69's re-decide stepping, #1); faster first frame (#112); low-power/HEVC encodes (#113); HDR in the browser
   (#114); optional background pre-encode (#115).
2. Meet the #16 go-live conditions (#125, #126, #127), then #32; then #128.
3. Verify Tizen on a real TV and the webOS fixes #131/#132; DLNA with the TV IPs; AirPlay/Chromecast.
4. IPTV VOD playback check on the provider (#3, owner); live HLS quality ladder.
5. OMDb key for IMDb/RT scores.
6. Seek previews (#22) and intro/credits skip (#23) are deployed in `93b01b1`: check them on the live library and the N100 load.
7. Android: Reel Web for Android (epic #225, #226–#232), the WebView client for phones and Android TV; the shell (#226), Back/full screen (#227), recovery (#228), web identity (#229), the TV check (#231, emulator) and local release builds with Taildrop and Obtainium (#232) are built, and the owner verified 0.1.1 on their phone (2026-11-19); open: verifying the web-player fixes #245–#248 (all deployed) and a real Android TV. The Compose app (epic #29) was dropped for it on 2026-11-19 and removed in #260. iOS later.
