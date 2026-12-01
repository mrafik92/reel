/**
 * Mockup pages for epic #376, Watch together (docs/design/376-watch-together.md).
 *
 *   cd docs/design/376-watch-together/mockup && bun build.ts && ./shoot.sh
 *
 * Writes static HTML into ./out (not committed), then shoot.sh screenshots each page with
 * headless Chrome into ../*.jpg. The pages use Reel's tokens (ui.css) and the mock-mode artwork
 * generators, so the pictures show Reel's own palette and sample titles.
 */
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { backdropArt, hash, logoArt, posterArt } from "../../../../clients/apps/web/src/api/mock/art";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../../..");
const out = join(here, "out");
mkdirSync(out, { recursive: true });

const bunStore = join(repo, "clients/node_modules/.bun");
const interDir = readdirSync(bunStore).find((d) => d.indexOf("@fontsource-variable+inter") === 0);
if (interDir) {
  copyFileSync(
    join(bunStore, interDir, "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"),
    join(out, "inter.woff2"),
  );
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// ---------- icons (stroke, 24 grid) ----------
const P: Record<string, string> = {
  back: `<path d="M15 5l-7 7 7 7"/>`,
  play: `<path class="f" d="M7 4.5v15l13-7.5z"/>`,
  pause: `<path class="f" d="M6 4h4v16H6zM14 4h4v16h-4z"/>`,
  rew: `<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4h4"/><text x="12" y="15.5" text-anchor="middle" font-size="7" font-weight="700" fill="currentColor" stroke="none">10</text>`,
  fwd: `<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v4h-4"/><text x="12" y="15.5" text-anchor="middle" font-size="7" font-weight="700" fill="currentColor" stroke="none">10</text>`,
  people: `<circle cx="9" cy="8" r="3.2"/><path d="M3 19c.6-3.4 3-5 6-5s5.4 1.6 6 5"/><circle cx="17" cy="9" r="2.6"/><path d="M16.5 14.2c2.4.2 4 1.6 4.5 4.3"/>`,
  chat: `<path d="M4 5h16v11H9l-5 4z"/>`,
  smile: `<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14c1 1.4 2.2 2 3.5 2s2.5-.6 3.5-2"/><path d="M9 9.5h.01M15 9.5h.01"/>`,
  send: `<path d="M4 12l16-8-6 16-2.5-6.5z"/>`,
  vol: `<path class="f" d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/>`,
  subs: `<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M7 14.5h4M13 14.5h4M7 11h10"/>`,
  full: `<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>`,
  next: `<path class="f" d="M5 5v14l10-7z"/><path d="M18 5v14"/>`,
  check: `<path d="M5 12.5l4.5 4.5L19 7.5"/>`,
  close: `<path d="M6 6l12 12M18 6L6 18"/>`,
  copy: `<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>`,
  plus: `<path d="M12 5v14M5 12h14"/>`,
  crown: `<path class="f" d="M4 8l4 3 4-6 4 6 4-3-1.5 10h-13z"/>`,
  settings: `<circle cx="12" cy="12" r="3"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8"/>`,
  search: `<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>`,
  info: `<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.8h.01"/>`,
  plusl: `<path d="M12 5v14M5 12h14"/>`,
};
const icon = (n: string, cls = "") => `<svg class="icon ${cls}" viewBox="0 0 24 24">${P[n]}</svg>`;

// ---------- people ----------
interface M { name: string; color: string; status: "sync" | "buffer" | "paused" | "behind"; host?: boolean; device: string; you?: boolean }
const MEMBERS: M[] = [
  { name: "You", color: "#e50914", status: "sync", host: true, device: "Chrome on Mac", you: true },
  { name: "Sam", color: "#2f80ed", status: "sync", device: "LG TV" },
  { name: "Lina", color: "#9b51e0", status: "sync", device: "Reel Web on Pixel 8" },
  { name: "Omar", color: "#27ae60", status: "sync", device: "Edge on Windows" },
];
const withStatus = (over: Partial<Record<string, M["status"]>>) => MEMBERS.map((m) => ({ ...m, status: over[m.name] ?? m.status }));
const av = (m: M, size = "") => `<span class="av ${size}" style="background:${m.color}">${m.you ? "M" : m.name[0]}<i class="dot dot--${m.status}"></i></span>`;

const statusText: Record<M["status"], string> = { sync: "In sync", buffer: "Buffering…", paused: "Paused", behind: "Catching up" };

// ---------- title ----------
const T = { title: "Meridian", year: 2019, genre: "Sci-Fi", len: "2h 23m", cr: "PG-13", rating: 8.4 };
const seed = hash(T.title);
const bd = backdropArt(seed);
const logo = logoArt(T.title, seed);

// ---------- player pieces ----------
function playerTop(o: { tv?: boolean; legend?: boolean } = {}): string {
  const roomPill = `<span class="roompill">${MEMBERS.map((m) => av(m)).join("")}<span class="roompill__n">4 watching</span></span>`;
  const legend = o.legend
    ? `<span class="keys"><span class="key"><i class="kdot kdot--y"></i>React</span><span class="key"><i class="kdot kdot--b"></i>Chat</span></span>`
    : "";
  return `<header class="ptop">
    <span class="ptop__back">${icon("back")}</span>
    <span class="ptop__title"><b>${T.title}</b><span>${T.year} · Watching together</span></span>
    <span class="ptop__right">${legend}${roomPill}</span>
  </header>`;
}

function playerBottom(o: { paused?: boolean; pos?: number; focus?: string; tv?: boolean } = {}): string {
  const pos = o.pos ?? 43.5;
  const f = (n: string) => (o.focus === n ? " is-focus" : "");
  return `<footer class="pbot">
    <div class="scrub"><div class="scrub__buf" style="width:${pos + 6}%"></div><div class="scrub__fill" style="width:${pos}%"></div><div class="scrub__knob" style="left:${pos}%"></div>
      ${MEMBERS.filter((m) => !m.you).map((m, i) => `<span class="scrub__peer" style="left:${pos + [0, 0.15, -0.1][i]!}%;background:${m.color}"></span>`).join("")}
    </div>
    <div class="times"><span>1:02:14</span><span>−1:20:46</span></div>
    <div class="ctrls">
      <span class="ctrls__l"><span class="cbtn${f("vol")}">${icon("vol")}</span></span>
      <span class="ctrls__c"><span class="cbtn${f("rew")}">${icon("rew")}</span><span class="cbtn cbtn--big${f("play")}">${icon(o.paused ? "play" : "pause")}</span><span class="cbtn${f("fwd")}">${icon("fwd")}</span></span>
      <span class="ctrls__r"><span class="cbtn cbtn--lbl${f("room")}">${icon("people")}<span>Room</span></span><span class="cbtn cbtn--lbl${f("subs")}">${icon("subs")}<span>English</span></span><span class="cbtn${f("full")}">${icon("full")}</span></span>
    </div>
  </footer>`;
}

const frame = (inner: string, cls = "") => `<div class="video ${cls}" style="background-image:url('${bd}')"><div class="grad grad--top"></div><div class="grad grad--bot"></div>${inner}</div>`;

// ---------- chat ----------
interface Msg { who?: string; text: string; sys?: boolean; t?: string }
const CHAT: Msg[] = [
  { sys: true, text: "Lina joined" },
  { sys: true, text: "Sam started the room at 0:00" },
  { who: "Sam", text: "popcorn ready 🍿" },
  { who: "Omar", text: "first time watching this one" },
  { who: "Lina", text: "the score in this bit is unreal" },
  { sys: true, text: "Lina skipped the intro" },
  { who: "You", text: "wait for the terminator line scene" },
  { sys: true, text: "Sam paused at 1:01:50" },
  { sys: true, text: "Sam resumed" },
  { who: "Sam", text: "had to grab a blanket, carry on" },
  { who: "Omar", text: "that sunrise 😮" },
];
const member = (n: string) => MEMBERS.find((m) => m.name === n)!;
function msg(m: Msg): string {
  if (m.sys) return `<p class="msg msg--sys">${esc(m.text)}</p>`;
  const mm = member(m.who!);
  return `<div class="msg${mm.you ? " msg--you" : ""}">${av({ ...mm, status: "sync" }, "av--s nodot")}<div><b style="color:${mm.color === "#e50914" ? "var(--accent-hi)" : mm.color}">${esc(mm.you ? "You" : mm.name)}</b><p>${esc(m.text)}</p></div></div>`;
}
const REACTS = ["😂", "😮", "❤️", "👏", "😢", "🔥"];

function chatPanel(members: M[]): string {
  return `<aside class="panel">
    <header class="panel__head"><span><b>Watch together</b><span class="code">Code <b>K7Q-4MD</b> ${icon("copy")}</span></span><span class="cbtn cbtn--s">${icon("settings")}</span><span class="cbtn cbtn--s">${icon("close")}</span></header>
    <ul class="members">${members.map((m) => `<li>${av(m)}<span class="members__name">${m.you ? "You" : m.name}${m.host ? ` <span class="host">${icon("crown")}host</span>` : ""}<small>${m.device}</small></span><span class="members__st st--${m.status}">${statusText[m.status]}</span></li>`).join("")}
      <li class="members__invite">${icon("plus")}Invite someone</li></ul>
    <div class="chat">${CHAT.map(msg).join("")}</div>
    <div class="reacts">${REACTS.map((r) => `<span>${r}</span>`).join("")}</div>
    <div class="compose"><span class="compose__in">Message the room…</span><span class="cbtn cbtn--s">${icon("send")}</span></div>
  </aside>`;
}

const floats = (items: [string, string, number, number][]) =>
  items.map(([e, who, x, y]) => `<span class="float" style="left:${x}%;bottom:${y}%"><span class="float__e">${e}</span><span class="float__w" style="background:${member(who).color}">${who[0]}</span></span>`).join("");

// ---------- pages ----------
interface Page { name: string; cls: string; w: number; h: number; title: string; body: string }
const pages: Page[] = [];
const add = (p: Page) => pages.push(p);

// 1. Desktop title page: start a room.
add({
  name: "desktop-start", cls: "desk", w: 1440, h: 900, title: "Desktop: start a room from the title page",
  body: `<div class="item" style="background-image:url('${bd}')"><div class="item__shade"></div>
    <div class="item__body"><img class="item__logo" src="${logo}"><p class="meta"><b class="ok">${T.rating}</b> · ${T.year} · ${T.cr} · ${T.len} · ${T.genre}</p>
      <div class="btns"><span class="btn btn--play">${icon("play")}Play</span><span class="btn btn--2 is-focus">${icon("people")}Watch together</span><span class="btn btn--icon">${icon("plusl")}</span></div>
      <p class="over">Stranded on the dark side of a tidally locked planet, a botanist walks toward the terminator line where the sun never sets, carrying the last seeds of the colony.</p></div>
  </div>
  <div class="scrim"></div>
  <div class="wsheet">
    <header class="wsheet__head"><div><p class="eyebrow">Watch together</p><h2>${T.title}</h2></div><span class="cbtn cbtn--s">${icon("close")}</span></header>
    <p class="wsheet__lead">Everyone watches on their own screen. Anyone can pause, seek or skip, and it happens for the whole room.</p>
    <h3>Invite</h3>
    <ul class="pick">
      ${[["Sam", true, "Online · LG TV"], ["Lina", true, "Online · Pixel 8"], ["Omar", false, "Online · Edge"], ["Nour", false, "Last seen 2 days ago"]]
        .map(([n, on, sub]) => `<li class="${on ? "on" : ""}"><span class="av" style="background:${(member(n as string) ?? { color: "#f2994a" }).color}">${(n as string)[0]}</span><span class="pick__n">${n}<small>${sub}</small></span><span class="box">${on ? icon("check") : ""}</span></li>`)
        .join("")}
    </ul>
    <div class="coderow"><span><small>Or share the room code</small><b>K7Q-4MD</b></span><span class="btn btn--ghost">${icon("copy")}Copy link</span></div>
    <label class="toggle"><span><b>Pause when someone is buffering</b><small>Everyone waits for a slow connection. Turn off to keep playing; they catch up.</small></span><span class="sw on"><i></i></span></label>
    <div class="wsheet__foot"><span class="btn btn--play">${icon("play")}Start and invite 2</span></div>
  </div>`,
});

// 2. Desktop player, room panel open.
add({
  name: "desktop-player", cls: "desk", w: 1440, h: 900, title: "Desktop: player in a room, chat open",
  body: `<div class="split">${frame(
    playerTop() +
      `<div class="toast">${av(member("Lina"), "av--s nodot")}<span><b>Lina</b> skipped the intro</span></div>` +
      floats([["😮", "Omar", 82, 26], ["🔥", "Sam", 86, 38], ["😮", "Lina", 79, 47]]) +
      playerBottom({ pos: 43.5 }),
    "video--split",
  )}${chatPanel(MEMBERS)}</div>`,
});

// 3. Desktop player, waiting for a buffering member.
add({
  name: "desktop-waiting", cls: "desk", w: 1440, h: 900, title: "Desktop: room waits for a buffering member",
  body: frame(
    playerTop() +
      `<div class="wait"><div class="spin"></div><h2>Waiting for Lina…</h2><p>Lina's connection is catching up. The room plays again when everyone is ready.</p>
        <div class="wait__who">${withStatus({ Lina: "buffer" }).map((m) => `<span class="wait__m">${av(m)}<small>${m.you ? "You" : m.name}</small><em class="st--${m.status}">${m.status === "buffer" ? "Buffering 62 %" : "Ready"}</em></span>`).join("")}</div>
        <div class="btns btns--c"><span class="btn btn--2 is-focus">${icon("play")}Play without Lina</span></div>
        <p class="hint">Lina catches up by herself when her player is ready.</p></div>` +
      playerBottom({ paused: true, pos: 43.5 }),
    "video--dim",
  ),
});

// 4. TV: an invite arrives while browsing.
{
  const rowT = ["Northbound Nine", "Small Hours", "Harbour Lights", "Velvet Engine", "The Long Quiet", "Glasswing", "Salt & Static"];
  add({
    name: "tv-invite", cls: "tv", w: 1920, h: 1080, title: "TV: an invite arrives",
    body: `<div class="tvhome"><div class="tvhome__bb" style="background-image:url('${backdropArt(hash("Northbound Nine"))}')"></div>
      <div class="tvrow"><h3>Continue watching</h3><div class="tvrow__cards">${rowT.map((t) => `<img class="pc" src="${posterArt(t, hash(t))}">`).join("")}</div></div>
      <div class="tvrow"><h3>Recently added</h3><div class="tvrow__cards">${rowT.slice().reverse().map((t) => `<img class="pc" src="${posterArt(t, hash(t) + 3)}">`).join("")}</div></div></div>
      <div class="invite">
        <img class="invite__art" src="${bd}">
        <div class="invite__body"><p class="eyebrow">${av(member("Sam"), "av--s nodot")} Sam invites you to watch together</p>
          <img class="invite__logo" src="${logo}"><p class="meta">${T.year} · ${T.len} · playing at 1:02:14 · 3 watching</p>
          <div class="btns"><span class="btn btn--play is-focus">${icon("people")}Join</span><span class="btn btn--2">Not now</span></div></div>
      </div>`,
  });
}

// 5. TV player in a room: reactions tray up, chat bubbles.
add({
  name: "tv-player", cls: "tv", w: 1920, h: 1080, title: "TV: player in a room, reactions open",
  body: frame(
    playerTop({ tv: true, legend: true }) +
      `<div class="tvchat">${CHAT.slice(-3).map(msg).join("")}</div>` +
      floats([["😮", "Omar", 88, 40], ["🔥", "Lina", 91, 52]]) +
      `<div class="tray">${REACTS.map((r, i) => `<span class="${i === 2 ? "is-focus" : ""}">${r}</span>`).join("")}<span class="tray__hint">OK sends · Back closes</span></div>` +
      playerBottom({ pos: 43.5 }),
  ),
});

// 6. Phone, portrait.
add({
  name: "phone-room", cls: "phone", w: 1000, h: 960, title: "Phone: room, portrait",
  body: `<div class="phboard"><div class="phframe"><div class="ph">
    ${frame(`<span class="ph__back">${icon("back")}</span><span class="ph__full">${icon("full")}</span><span class="ph__play">${icon("pause")}</span>
      <div class="ph__scrub"><div class="scrub"><div class="scrub__fill" style="width:43.5%"></div><div class="scrub__knob" style="left:43.5%"></div></div><div class="times"><span>1:02:14</span><span>−1:20:46</span></div></div>`, "video--ph")}
    <div class="ph__title"><span><b>${T.title}</b><small>Code K7Q-4MD · 4 watching</small></span><span class="ph__avs">${MEMBERS.map((m) => av(m, "av--s")).join("")}</span></div>
    <div class="chat chat--ph">${CHAT.slice(2).map(msg).join("")}</div>
    <div class="reacts reacts--ph">${REACTS.map((r) => `<span>${r}</span>`).join("")}</div>
    <div class="compose compose--ph"><span class="compose__in">Message the room…</span><span class="cbtn cbtn--s">${icon("send")}</span></div>
  </div></div></div>`,
});

for (const p of pages) {
  const html = `<!doctype html><html class="${p.cls}"><head><meta charset="utf-8">
<meta name="viewport" content="width=${p.w}">
<meta name="shot" content="${p.w}x${p.h}">
<title>${esc(p.title)}</title>
<link rel="stylesheet" href="../../../../../clients/packages/ui/src/styles/ui.css">
<link rel="stylesheet" href="../mockup.css">
</head><body><div class="page">${p.body}</div></body></html>`;
  writeFileSync(join(out, p.name + ".html"), html);
}
writeFileSync(join(out, "pages.json"), JSON.stringify(pages.map(({ name, w, h }) => ({ name, w, h }))));
console.log(`${pages.length} pages → ${out}`);
