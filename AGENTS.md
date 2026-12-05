# AGENTS.md — working on Reel

Reel is a self-hosted media server: a Rust server in `server/` and a SolidJS web app in `clients/`.
It runs live on the owner's homelab (Proxmox **CT 113**, https://reel.rafikii.co). Read **`docs/`** first:
[`FEATURES`](docs/FEATURES.md), [`ARCHITECTURE`](docs/ARCHITECTURE.md) (includes the design decisions),
[`STATUS`](docs/STATUS.md) and [`OPERATIONS`](docs/OPERATIONS.md).

## 1. Work comes from tickets

All work is tracked on **GitHub Project #1** (https://github.com/users/mrafik92/projects/1). Each card is
an issue in `mrafik92/reel`. When asked to "work on #N":

1. **Read it:** `gh issue view N -R mrafik92/reel --comments`. Don't create a new issue for existing work.
   File new issues only for new problems you discover, using the templates in `.github/ISSUE_TEMPLATE/`.
2. **Move it to Implementing** (see §2 for the command), then create a branch `N-short-slug` from `main`.
3. **Implement it** with tests. Keep commits focused, and mention the ticket in every commit message:
   `Refs #N`.
4. **Validate locally** (see §3) and **update the docs** (see §6) before pushing. Docs changes go in the
   same PR as the code.
5. **Open a PR**: `gh pr create -R mrafik92/reel --base main --head <branch>`, filling in the PR template.
   Write **`Refs #N`, never `Closes #N` / `Fixes #N`**, and **don't** link the PR in the issue's *Development*
   sidebar: every GitHub "link" closes the issue on merge, which would jump the card to Done.
   GitHub also closes an issue when a commit on `main` says *fix/fixes/fixed, close/closes/closed* or
   *resolve/resolves/resolved* right before `#N`, even in ordinary prose ("fixed #128's leftover…" closed
   #128 on 2026-12-01). Never put those words directly before a ticket number in commits or PR bodies.
   Then **move the card to Reviewing yourself** (§2, option `01a8ebed`) and comment the PR URL on the issue
   (`gh issue comment N -R mrafik92/reel -b "🔎 In review: <PR url>"`). The board tracks issues only; PRs
   don't get their own cards.
   If `main` moved meanwhile and the PR conflicts, merge `origin/main` into your branch and resolve
   (docs: keep both sides' rows/sections), then re-run §3.
6. **After merge** (by the owner, or by you when explicitly asked), CI builds the image. To deploy (only when
   asked), run `deploy/ct113/deploy.py` from the Mac (`--dry-run` first). It moves every ticket referenced in the shipped commits to **Deployed** and
   comments the build SHA. Then run `scripts/sync_obsidian.py` so the owner's Obsidian notes match `docs/`.
   **Once the PR is merged, remove the ticket's worktree** (merging counts, deploying isn't needed): each one
   keeps its own multi-GB `server/target`, and leftovers have filled the Mac's disk. From the main checkout run
   `git worktree remove <path>` for the ticket's worktree. Skip it if its commits aren't all in `origin/main`,
   if anything is still running in it, or if Git refuses because of modified or untracked files: say so instead
   of adding `--force`. Leave other tickets' unmerged worktrees alone. The branch stays.
7. **Verified** and **Done** belong to the owner. They check the change on the real setup, fill in
   *Verified on*, and close the issue, which moves the card to Done. Don't close tickets yourself
   unless told to.

Why `Refs` and not `Closes`: closing on merge would jump the card straight to Done and skip Deployed and
Verified. Most Reel changes need a check on real media, TVs or the IPTV provider.

## 2. Moving a ticket's status

```sh
P=PVT_kwHOAEJSo84BqIrh                   # project id
F=PVTSSF_lAHOAEJSo84BqIrhzhohHPk         # Status field id
# option ids: Backlog ac7383d3 · To do f80e7288 · Implementing 45fd31a9 · Reviewing 01a8ebed
#             Deployed 0af4576f · Verified 12d1a64c · Done c65bb556
ITEM=$(gh project item-list 1 --owner mrafik92 --format json --limit 500 \
        --jq ".items[] | select(.content.number==N) | .id")
gh project item-edit --id "$ITEM" --project-id $P --field-id $F --single-select-option-id 45fd31a9   # → Implementing
```

Other fields on the board: Area, Priority (P0–Idea), Size (S/M/L), Milestone, and *Verified on* (text).

## 3. Build, test, validate

```sh
# server (server/rust-toolchain.toml pins the same Rust 1.100.1 used by CI and Docker)
cd server && cargo fmt --check && cargo clippy --workspace --all-targets -- -D warnings \
          && cargo test --workspace && cargo build --locked -p reel-api
cargo run -q -p reel-api --bin export-openapi > openapi.json   # after any API change; commit it

# clients (bun workspaces; pnpm is not installed)
cd clients && bun install && bun run typecheck && bun run build
# Chromium 68 (webOS 5) guard over the build (#304); locally, point REEL_CHROME at an installed Chrome
cd apps/web && REEL_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" bun run check:chromium68
cd ../..
# From clients/, regenerate and commit both API declarations after updating server/openapi.json:
bun run --filter @reel/sdk generate
bun run --filter @reel/web gen:api
```

```sh
# Reel Web for Android, the only Android app (WebView client, #225; JDK 17–21 + Android SDK,
# setup in clients/android-web/README.md)
cd clients/android-web && ./gradlew lint testDebugUnitTest assembleDebug
# release script (#232): unit tests, no build or network
scripts/tests/android-release-test.sh
```

- **CI runs on every PR** (`ci.yml` on GitHub-hosted runners, free since the repo went public in #268). Still
  run the commands above locally before pushing, paste their results into the PR, and check that CI is green.

- **Security audit:** `cd server && cargo audit`. Exceptions go in `server/.cargo/audit.toml`, each with a reason; never ignore an advisory without one. Keep sqlx on the single workspace entry (SQLite only); CI fails if a MySQL/Postgres driver or `rsa` gets built.
- **Always commit `server/Cargo.lock`** when dependencies change. The image build uses `--locked` and fails otherwise.
- Tests that generate media need `ffmpeg` (installed locally and in CI).
- `server/target` can grow past 25 GB. Run `cargo clean` if disk space gets low.
- Web UI work: verify in a browser with Playwright, in mock mode (`?mock=1`) and against the live server.
  Check both desktop and **1920×1080 TV mode with arrow-key navigation**.

## 4. Deploying

- Images: GitHub Actions `image.yml` → `ghcr.io/mrafik92/reel:latest` (~10 min for server changes,
  ~1 min for web-only).
  Pushes that only touch `docs/**` or `*.md` build no image.
- Deploy: `deploy/ct113/deploy.py` from the Mac (`--dry-run` first). It pulls, restarts, health-checks and
  moves shipped tickets to Deployed. There is no deploy workflow.
- **No self-hosted runners on this repo while it is public**: a fork PR could run code on the homelab. Only
  GitHub-hosted runners (`ubuntu-latest`), and never a workflow that reaches the LAN.
- **Android releases** (Reel Web) are built on the Mac, not by Actions:
  `scripts/android-release.sh web [--version X.Y.Z] [--taildrop] [--github-release]` builds a signed APK
  into `dist/`, `--taildrop` sends it to the owner's phone, and `--github-release` publishes it (only when
  asked). The keystore password is the owner's: never look for it, guess it or ask for it in chat; test with
  `--dry-run` and a throwaway keystore. Details: `clients/android-web/README.md` → Release builds.
- Live access for checks: `ssh minix-local` → `pct exec 113 -- …` (Reel runs in Docker there). Admin
  credentials for API smoke tests are in `/root/.reel-admin` on minix. Never print them. Once that account
  has a second factor (#146), its password alone returns a 202 challenge: use a non-admin test account for
  smoke tests, and never read or reuse the owner's recovery codes or authenticator secret.

## 5. Guardrails

- **No secrets** in commits, issues, PRs, logs or chat: provider logins, API keys, tokens or passwords.
  Use hidden prompts (`read -rs`) and root-only files (see `docs/OPERATIONS.md#credentials-and-where-they-live`).
- **Ask before changing infrastructure:** OPNsense, Proxmox host, CT firewall rules, Caddy (CT 107), DNS
  (Technitium) and the Arr stack (CT 105). Read-only inspection is fine.
- Reel stays **private** (LAN + Tailscale) until the security tickets in milestone *M2 – Security gate*
  are done and re-reviewed. Don't add public exposure.
- The IPTV provider rate-limits (HTTP 46x) and allows **one connection**. Don't hammer its API. Reel is in
  development: deploys and channel tuning don't wait for viewers, so don't check who is watching first.
- **`main` is protected** by the *Protect main* ruleset (#283): changes land only through a PR with passing
  `changes`, `server`, `clients`, `android-web` and `docs` checks. Force-pushes and deletion are blocked, and
  nobody can bypass it. Don't disable or edit the ruleset unless the owner asks. A PR that renames or removes
  one of these CI jobs must say so, because the ruleset has to change with it (`docs/OPERATIONS.md`).
- Stage only the files you changed (`git add <paths>`, never `git add -A`). Don't commit `clients/data/`
  or other local artifacts.
- Keep `docs/STATUS.md` honest (see §6).

## 6. Docs are part of every PR

**A PR isn't done until `docs/` describes the code as it is after the merge.** Before opening the PR, go
through this table and update every doc your change affects. If nothing applies, say so in the PR
("Docs: no change, because …").

| If the PR… | Update |
|---|---|
| adds, changes or removes a feature, or changes its status (✅ live / 🧪 built / ⏳ partial) | `docs/FEATURES.md` |
| changes components, crates, data flow, the data model (migrations), the security model, or makes a design choice | `docs/ARCHITECTURE.md` (§5: add or adjust a decision row with *why* and *trade-off*) |
| fixes or opens a gap, changes what's verified, closes or adds security items, or changes the backlog | `docs/STATUS.md` (bump the date and the live-build line when deploying) |
| changes deploy, config/env vars, credential locations, CT 113 compose, firewall needs or runbooks | `docs/OPERATIONS.md` and, if generic, `deploy/README.md` |
| changes the API | `server/openapi.json` (regenerated), plus the client types |
| changes how agents should work | this `AGENTS.md` |

Rules:
- Write what is **true now**, not plans. Plans and ideas belong in tickets.
- Status words must match reality: only mark something ✅ **live** once it's deployed and checked on the real
  setup. Built and tested in CI is 🧪.
- Keep secrets out: name *where* a credential lives, never its value.
- After the merge and deploy, run `scripts/sync_obsidian.py`. It mirrors `docs/` into the owner's Obsidian
  vault (`~/Documents/obsidian/notes-/Reel`). `scripts/sync_obsidian.py --check` reports drift without writing.
- When the ticket moves to Verified, the owner may ask you to flip 🧪 → ✅ in `FEATURES.md`/`STATUS.md`. Do
  that in a small follow-up commit with `Refs #N`.
