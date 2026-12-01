/**
 * Mockup pages for epic #349 (docs/design/349-streaming-tv-ui.md).
 *
 *   cd docs/design/349-streaming-tv-ui/mockup && bun build.ts
 *
 * Writes static HTML into ./out (not committed). The pages use Reel's tokens (ui.css) and the
 * mock-mode artwork generators, so the pictures show Reel's own palette and sample titles.
 * Open them over a static server rooted at the repo (or file://) and screenshot at the
 * viewport named in each file's <meta name="shot">.
 */
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { backdropArt, hash, posterArt } from "../../../../clients/apps/web/src/api/mock/art";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../../..");
const out = join(here, "out");
mkdirSync(out, { recursive: true });

// Inter, from the web app's dependency (run `bun install` in clients/ first).
const bunStore = join(repo, "clients/node_modules/.bun");
const interDir = readdirSync(bunStore).find((d) => d.indexOf("@fontsource-variable+inter") === 0);
if (interDir) {
  copyFileSync(
    join(bunStore, interDir, "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"),
    join(out, "inter.woff2"),
  );
}

// ---------- sample titles (the mock-mode fixtures) ----------
interface T {
  title: string; kind: "Movie" | "Show"; year: number; genre: string; len: string; cr: string; rating: number;
  logo: string; overview: string; tagline?: string; src?: "IPTV";
}
const TITLES: T[] = [
  { title: "The Lantern Coast", kind: "Movie", year: 2025, genre: "Drama", len: "2h 8m", cr: "PG-13", rating: 8.1, logo: "script", tagline: "Every light is a promise.",
    overview: "When the lighthouse on a remote Breton island goes dark for the first time in ninety years, a disgraced harbour pilot returns home to find the keeper missing and the village unwilling to say why." },
  { title: "Small Hours", kind: "Movie", year: 2022, genre: "Romance", len: "1h 37m", cr: "PG-13", rating: 7.4, logo: "wide", tagline: "One night. No reason to go home.",
    overview: "Over a single sleepless night in Osaka, a jazz pianist and an insomniac translator walk the city and talk about everything except the reason neither can go home." },
  { title: "Honeyfield", kind: "Movie", year: 2021, genre: "Romance", len: "1h 39m", cr: "PG-13", rating: 6.8, logo: "serif", tagline: "She gave it one star. He kept the bees.",
    overview: "A London food critic inherits half of a Welsh beekeeping farm. The other half belongs to the one man who ever gave her restaurant a bad review." },
  { title: "Northbound Nine", kind: "Movie", year: 2026, genre: "Action", len: "2h 16m", cr: "R", rating: 7.9, logo: "stencil", tagline: "One train. No stops.",
    overview: "A decommissioned overnight sleeper is hijacked somewhere above the Arctic Circle. The only person who knows every bolt of it is the retired conductor sleeping in carriage nine." },
  { title: "Harbour Lights", kind: "Show", year: 2022, genre: "Drama", len: "3 Seasons", cr: "TV-MA", rating: 8.5, logo: "caps", tagline: "Everything comes in through the port.",
    overview: "Port authority investigators in Rotterdam untangle the smuggling routes that run through Europe's busiest harbour, and their own families." },
  { title: "Meridian", kind: "Movie", year: 2019, genre: "Sci-Fi", len: "2h 23m", cr: "PG-13", rating: 8.4, logo: "wide", tagline: "The long way home.",
    overview: "Stranded on the dark side of a tidally locked planet, a botanist walks toward the terminator line where the sun never sets, carrying the last seeds of the colony." },
  { title: "Paper Kingdoms", kind: "Movie", year: 2023, genre: "Comedy", len: "1h 41m", cr: "PG-13", rating: 7.2, logo: "serif",
    overview: "Two rival stationery shops on the same Lisbon street go to war over a single, very valuable fountain pen in this warm comedy about family businesses and stubborn love." },
  { title: "Velvet Engine", kind: "Movie", year: 2024, genre: "Crime", len: "2h 11m", cr: "R", rating: 8.3, logo: "tight",
    overview: "Detroit, 1971. A soul singer moonlighting as a getaway driver gets one last job, and a record deal, on the same Friday night." },
  { title: "Kitchen Brigade", kind: "Show", year: 2021, genre: "Comedy", len: "4 Seasons", cr: "TV-14", rating: 7.9, logo: "tight",
    overview: "A fine-dining kitchen in Lyon loses its star chef overnight, and the line cooks decide to keep the doors open without telling anyone." },
  { title: "The Long Quiet", kind: "Show", year: 2024, genre: "Sci-Fi", len: "2 Seasons", cr: "TV-14", rating: 8.2, logo: "wide",
    overview: "A deep-space listening post picks up a signal that sounds exactly like the crew's own voices, recorded ten years from now." },
  { title: "Salt & Static", kind: "Movie", year: 2024, genre: "Sci-Fi", len: "1h 54m", cr: "R", rating: 7.6, logo: "caps",
    overview: "A night-shift radio engineer on a salt flat observatory starts receiving broadcasts from a station that was demolished in 1978." },
  { title: "Brass Hearts", kind: "Movie", year: 2023, genre: "Comedy", len: "1h 48m", cr: "PG", rating: 7.1, logo: "serif",
    overview: "A failing colliery brass band enters a national competition with a conductor who can't read music." },
  { title: "Ferryman", kind: "Show", year: 2023, genre: "Thriller", len: "1 Season", cr: "TV-MA", rating: 7.7, logo: "caps",
    overview: "A night ferry captain on the Baltic starts finding passengers who were never on the manifest." },
  { title: "Kite Season", kind: "Movie", year: 2018, genre: "Family", len: "1h 35m", cr: "PG", rating: 7.3, logo: "script",
    overview: "Three siblings build the biggest kite the world has ever seen to pull their grieving father out of his workshop." },
  { title: "Undertow", kind: "Movie", year: 2020, genre: "Horror", len: "1h 44m", cr: "R", rating: 6.9, logo: "stencil",
    overview: "A free-diver documenting a flooded mining town hears knocking from inside a sealed church." },
  { title: "Low Orbit", kind: "Movie", year: 2026, genre: "Sci-Fi", len: "2h 7m", cr: "PG-13", rating: 7.0, logo: "caps",
    overview: "A salvage crew racing to strip a dead space station discovers its last occupant is still aboard." },
  { title: "Glasswing", kind: "Movie", year: 2025, genre: "Animation", len: "1h 32m", cr: "G", rating: 8.0, logo: "script",
    overview: "A shy dragonfly made of stained glass must cross a city of storms to relight the cathedral window she fell from." },
  { title: "Wolves of Avalon Street", kind: "Movie", year: 2017, genre: "Crime", len: "2h 19m", cr: "R", rating: 7.7, logo: "stencil",
    overview: "Three generations of a Boston family run the last independent bar on a gentrifying street." },
  { title: "The Quiet Assignment", kind: "Movie", year: 2022, genre: "Thriller", len: "2h 2m", cr: "R", rating: 7.5, logo: "wide",
    overview: "A stenographer at a closed-door tribunal realises the testimony she is transcribing has been rehearsed." },
  { title: "Overtime", kind: "Show", year: 2025, genre: "Drama", len: "1 Season", cr: "TV-14", rating: 7.4, logo: "tight",
    overview: "A second-division football club is bought by its own supporters, who have no idea how to run one." },
  { title: "Field Notes", kind: "Show", year: 2020, genre: "Documentary", len: "3 Seasons", cr: "TV-G", rating: 8.8, logo: "serif",
    overview: "Naturalists return to the same square mile of forest every season for ten years." },
  { title: "The Cartographer's Daughter", kind: "Movie", year: 2021, genre: "Adventure", len: "1h 58m", cr: "PG", rating: 7.8, logo: "serif",
    overview: "Armed with her late father's unfinished atlas, a twelve-year-old sets out to chart the one valley he never reached." },
  { title: "First Ferry Home", kind: "Movie", year: 2024, genre: "Romance", len: "1h 46m", cr: "PG-13", rating: 7.0, logo: "script", src: "IPTV",
    overview: "Two strangers miss the last boat off a Greek island and spend the night arguing about whose fault it was." },
  { title: "Tuesdays in June", kind: "Movie", year: 2023, genre: "Romance", len: "1h 52m", cr: "PG-13", rating: 7.3, logo: "serif", src: "IPTV",
    overview: "A wedding florist and a divorce lawyer keep getting booked for the same couples." },
  { title: "Paper Planes", kind: "Show", year: 2022, genre: "Romance", len: "2 Seasons", cr: "TV-14", rating: 7.6, logo: "tight", src: "IPTV",
    overview: "Pen pals since childhood finally live in the same city, and neither is who the letters promised." },
];
const byTitle = (t: string): T => {
  const r = TITLES.find((x) => x.title === t);
  if (!r) throw new Error("no title " + t);
  return r;
};
const seed = (t: T) => hash(t.title) % 9973;
const poster = (t: T) => posterArt(t.title, seed(t), t.tagline ?? "");
const backdrop = (t: T) => backdropArt(seed(t));

// ---------- pieces ----------
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const PATHS: Record<string, string> = {
  search: "M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15zM21 21l-5.2-5.2",
  play: "M6.375 4.5v15L18.5625 12z",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5v.5",
  plus: "M12 5v14M5 12h14",
  check: "M4.5 12.5l5 5L19.5 7",
  star: "M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z",
  back: "M15 5l-7 7 7 7",
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",
  film: "M4 4h16v16H4zM8 4v16M16 4v16M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4",
  tv: "M3 6h18v12H3zM8 21h8M12 18v3",
  live: "M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  heart: "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.600-7 10-7 10z",
};
const icon = (n: string, fill = false) =>
  `<svg class="icon${fill ? " icon--fill" : ""}" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[n]}"/></svg>`;

const logo = `<span class="logo"><span class="logo__mark"><i></i></span><span class="logo__word">reel</span></span>`;

const TABS = ["Home", "Shows", "Movies", "Live TV", "Discover", "My Reel"];
interface NavOpts { current?: string; focus?: string; hover?: string; count?: number }
function nav(o: NavOpts = {}): string {
  const cls = (name: string) =>
    [o.current === name ? "is-current" : "", o.focus === name ? "is-focus" : "", o.hover === name ? "is-hover" : ""].join(" ");
  return `<header class="nav">
  <a class="nav__profile ${o.focus === "profile" ? "is-focus" : ""}"><span class="avatar">R</span><span class="caret"></span></a>
  <nav class="nav__tabs">
    <a class="nav__search ${cls("search")}">${icon("search")}</a>
    ${TABS.map((t) => `<a class="nav__tab ${cls(t)}">${t}${t === "My Reel" && o.count ? `<span class="nav__count">${o.count}</span>` : ""}</a>`).join("")}
  </nav>
  <span class="nav__brand">${logo}</span>
</header>`;
}
function cathead(title: string, back = false): string {
  return `<header class="cathead">${back ? `<a class="cathead__back">${icon("back")}</a>` : ""}<h1 class="cathead__title">${esc(title)}</h1><span class="nav__brand">${logo}</span></header>`;
}

const tlogo = (t: T, sm = false) => `<div class="tlogo tlogo--${t.logo}${sm ? " tlogo--sm" : ""}">${esc(t.title)}</div>`;
const mline = (t: T, extra: string[] = [], dim = false) =>
  `<p class="mline${dim ? " mline--dim" : ""}">${[t.kind, t.genre, String(t.year), t.len, ...extra].map((x) => `<span>${esc(x)}</span>`).join("")}<span class="age"><b>${t.cr}</b></span></p>`;

const chip = (kind: "new" | "rank" | "match" | "star", text: string) => {
  const glyph =
    kind === "new" ? `<span class="glyph glyph--new">${icon("plus")}</span>`
    : kind === "rank" ? `<span class="glyph glyph--rank">10</span>`
    : kind === "match" ? `<span class="glyph glyph--match">${icon("heart", true)}</span>`
    : `<span class="glyph glyph--star">${icon("star", true)}</span>`;
  return `<span class="chip2">${glyph}${esc(text)}</span>`;
};

interface BbOpts { focus?: boolean; actions?: boolean; focusBtn?: number; dots?: boolean; phone?: boolean }
function billboard(t: T, chips: string[], o: BbOpts = {}): string {
  const actions = o.phone
    ? `<div class="bb__actions"><a class="btn2 btn2--primary">${icon("play", true)}Play</a><a class="btn2">${icon("plus")}My List</a></div>`
    : o.actions
    ? `<div class="bb__actions">
        <a class="btn2 btn2--primary ${o.focusBtn === 0 ? "is-focus" : ""}">${icon("play", true)}Play</a>
        <a class="btn2 ${o.focusBtn === 1 ? "is-focus" : ""}">${icon("info")}More info</a>
        <a class="btn2 btn2--round ${o.focusBtn === 2 ? "is-focus" : ""}">${icon("plus")}</a>
      </div>`
    : "";
  return `<section class="bb ${o.focus ? "is-focus" : ""}">
  <img class="bb__art" src="${backdrop(t)}" alt="">
  <div class="bb__scrim"></div>
  ${o.dots ? `<div class="bb__dots"><i class="on"></i><i></i><i></i><i></i><i></i></div>` : ""}
  <div class="bb__body">${tlogo(t)}${mline(t)}${o.phone ? `<div class="bb__chips chips">${chips.join("")}</div>` : ""}${actions}</div>
  ${o.phone ? "" : `<div class="bb__chips chips">${chips.join("")}</div>`}
</section>`;
}

const CATS: [string, string][] = [
  ["wide", "Romance"],
  ["cond", "Comedy"],
  ["ext", "Action"],
  ["stack", "<small>quick</small>Watch"],
  ["script", "Top Rated"],
  ["two", "New on Reel<small>this month</small>"],
  ["italic", "Sci-Fi"],
  ["italic", "Thrillers"],
  ["ext", "Crime"],
  ["serif", "Drama"],
  ["mono", "Documentary"],
];
function cats(focus = -1, first = 0): string {
  const list = CATS.slice(Math.max(0, first - 1));
  return `<div class="cats ${first > 0 ? "cats--slid" : ""}">${list
    .map(([style, label], i) => {
      const idx = i + Math.max(0, first - 1);
      const c = [idx === focus ? "is-focus" : "", first > 0 && i === 0 ? "is-prev" : ""].join(" ");
      return `<a class="cat cat--${style} ${c}"><span class="cat__in">${label}</span></a>`;
    })
    .join("")}</div>`;
}

interface CardOpts { progress?: number; tag?: string; prev?: boolean }
const pcard = (t: T, o: CardOpts = {}) =>
  `<a class="pc ${o.prev ? "is-prev" : ""}"><img src="${poster(t)}" alt="">${t.src ? `<span class="pc__src">${t.src}</span>` : ""}${o.tag ? `<span class="pc__tag">${o.tag}</span>` : ""}${o.progress ? `<span class="pc__bar"><i style="width:${o.progress}%"></i></span>` : ""}</a>`;

interface XOpts { progress?: number; badge?: string; panel?: string }
const xcard = (t: T, o: XOpts = {}) =>
  `<a class="xc ${o.panel ? "xc--panel" : ""}"><img class="xc__art" src="${backdrop(t)}" alt=""><div class="xc__scrim"></div>${tlogo(t, true)}${t.tagline ? `<p class="xc__quote">${esc(t.tagline)}</p>` : ""}${o.badge ?? `<span class="xc__badge">${icon("star", true)}${t.rating.toFixed(1)} on TMDB</span>`}${o.progress ? `<span class="xc__bar"><i style="width:${o.progress}%"></i></span>` : ""}${o.panel ?? ""}</a>`;

interface RowOpts { dim?: boolean; slid?: boolean; detail?: string; action?: string }
const row = (title: string, cards: string[], o: RowOpts = {}) =>
  `<section class="rw ${o.dim ? "is-dim" : ""} ${o.slid ? "rw--slid" : ""}"><h2 class="rw__title">${esc(title)}${o.action ? `<a class="rw__action">${o.action}</a>` : ""}</h2><div class="rw__track">${cards.join("")}</div>${o.detail ?? ""}</section>`;
const detail = (t: T, extra: string[] = []) => `<div class="rw__detail">${mline(t, extra)}<p class="syn">${esc(t.overview)}</p></div>`;

const CW: [string, number][] = [
  ["Harbour Lights", 38], ["Northbound Nine", 44], ["Paper Kingdoms", 86], ["Meridian", 70],
  ["Kitchen Brigade", 6], ["The Long Quiet", 100], ["Velvet Engine", 30], ["Brass Hearts", 55],
];
const cwCards = () =>
  CW.map(([n, p], i) => pcard(byTitle(n), { progress: p, tag: i === 4 ? chip("rank", "#4 in Shows") : undefined }));
const names = (...n: string[]) => n.map(byTitle);
const BYW = names("Low Orbit", "Salt & Static", "The Long Quiet", "The Quiet Assignment", "Undertow", "Ferryman", "Velvet Engine", "Glasswing");
const ROMANCE = names("Small Hours", "Honeyfield", "First Ferry Home", "Tuesdays in June", "Paper Planes", "Kite Season", "Brass Hearts");
const BITTER = names("The Lantern Coast", "Paper Planes", "Overtime", "Kite Season", "Harbour Lights", "Field Notes", "Glasswing", "Meridian");
const TOP = names("Field Notes", "Harbour Lights", "Meridian", "Velvet Engine", "The Long Quiet", "The Lantern Coast", "Glasswing", "Kitchen Brigade", "Northbound Nine");
const NEW = names("Low Orbit", "Northbound Nine", "Overtime", "The Lantern Coast", "Glasswing", "First Ferry Home", "Salt & Static", "The Long Quiet", "Tuesdays in June");

const hero = byTitle("The Lantern Coast");
const heroChips = [chip("new", "Recently added"), chip("rank", "#2 in Movies"), chip("match", "Because you watched Meridian")];

// ---------- pages ----------
interface Page { name: string; cls: string; w: number; h: number; full?: boolean; body: string; title: string }
const pages: Page[] = [];
const add = (p: Page) => pages.push(p);

// TV 1: Home, focus in the nav (mirrors the billboard photo).
add({
  name: "tv-home-billboard", cls: "tv", w: 1920, h: 1080, title: "TV Home: billboard",
  body: nav({ current: "Home", focus: "Home", count: 4 }) + billboard(hero, heroChips, { dots: true }) + cats() + row("Continue watching", cwCards()),
});
// TV 2: Home, focus on the billboard.
add({
  name: "tv-home-billboard-focus", cls: "tv", w: 1920, h: 1080, title: "TV Home: billboard focused",
  body: nav({ current: "Home", count: 4 }) + billboard(hero, heroChips, { focus: true, actions: true, focusBtn: 0, dots: true }) + cats() + row("Continue watching", cwCards()),
});
// TV 3: Home, focus on a category tile (mirrors the tile photo).
add({
  name: "tv-home-tiles", cls: "tv", w: 1920, h: 1080, title: "TV Home: category tile focused",
  body:
    nav({ current: "Home", count: 4 }) +
    cats(2, 2) +
    row("Continue watching", cwCards()) +
    row("Because you watched Meridian", BYW.map((t) => pcard(t))),
});
// TV 3b: the same screen with focus in the nav (mirrors the Continue Watching photo).
add({
  name: "tv-home-rows-nav", cls: "tv", w: 1920, h: 1080, title: "TV Home: rows, focus in the nav",
  body:
    nav({ current: "Home", focus: "Home", count: 4 }) +
    cats() +
    row("Continue watching", cwCards()) +
    row("Because you watched Meridian", BYW.map((t) => pcard(t))),
});
// TV 4: Home, focus in Continue watching: the row takes the screen.
{
  const t = byTitle("Northbound Nine");
  add({
    name: "tv-home-row-focus", cls: "tv", w: 1920, h: 1080, title: "TV Home: row focused, card expanded",
    body:
      nav({ current: "Home", count: 4 }) +
      row(
        "Continue watching",
        [pcard(byTitle("Harbour Lights"), { progress: 38, prev: true }), xcard(t, { progress: 44 }), ...cwCards().slice(2)],
        { slid: true, detail: detail(t, ["1h 16m left"]) },
      ) +
      row("Because you watched Meridian", BYW.map((x) => pcard(x)), { dim: true }),
  });
}
// TV 5: category page (mirrors the two category photos).
{
  const t = byTitle("Small Hours");
  add({
    name: "tv-category", cls: "tv", w: 1920, h: 1080, title: "TV category page",
    body:
      cathead("Romance") +
      row("Romantic films", [xcard(t), ...ROMANCE.slice(1).map((x) => pcard(x))], { detail: detail(t) }) +
      row("Bittersweet romance", BITTER.map((x) => pcard(x)), { dim: true }),
  });
}
{
  const t = byTitle("Harbour Lights");
  add({
    name: "tv-category-show", cls: "tv", w: 1920, h: 1080, title: "TV category page: a show, second card",
    body:
      cathead("Top Rated") +
      row(
        "Top rated on Reel",
        [pcard(byTitle("Field Notes"), { prev: true }), xcard(t, { badge: `<span class="xc__badge"><span class="glyph glyph--rank">10</span>#2 in Shows this week</span>` }), ...TOP.slice(2).map((x) => pcard(x))],
        { slid: true, detail: detail(t) },
      ) +
      row("Critics' picks you haven't watched", NEW.map((x) => pcard(x)), { dim: true }),
  });
}
// TV 6: nav states.
{
  const c = (label: string, strip: string) => `<div class="board__case"><p class="board__label">${label}</p><div class="board__strip">${strip}</div></div>`;
  add({
    name: "tv-nav-states", cls: "tv", w: 1920, h: 1080, title: "Top navigation states",
    body: `<div class="board"><h1>Top navigation: states</h1>
${c("<b>1. Focus on the current tab</b>: white pill, dark text.", nav({ current: "Home", focus: "Home", count: 4 }))}
${c("<b>2. Focus is in the page</b> (billboard, tiles, rows): the current tab stays marked with a grey pill.", nav({ current: "Home", count: 4 }))}
${c("<b>3. Focus moved to another tab</b>: white pill on the focused tab, grey pill on the current page. OK opens it.", nav({ current: "Home", focus: "Movies", count: 4 }))}
${c("<b>4. Search focused.</b> OK opens Search.", nav({ current: "Home", focus: "search", count: 4 }))}
${c("<b>5. Profile focused.</b> OK opens the account menu (profile, settings, admin, sign out).", nav({ current: "Shows", focus: "profile", count: 4 }))}
${c("<b>6. Category page</b>: the tabs give way to the category name; Back returns to Home.", cathead("Romance"))}
</div>`,
  });
}

// Desktop: Home (full page).
{
  const panel = (t: T) => `<div class="xc__panel"><div class="bb__actions"><span class="btn2 btn2--primary">${icon("play", true)}Play</span><span class="btn2 btn2--round">${icon("plus")}</span><span class="btn2 btn2--round">${icon("info")}</span></div>${mline(t, [], true)}<p class="syn">${esc(t.overview)}</p></div>`;
  const t = byTitle("Salt & Static");
  add({
    name: "desktop-home", cls: "desktop", w: 1440, h: 900, full: true, title: "Desktop Home",
    body:
      nav({ current: "Home", focus: "Home", hover: "Movies", count: 4 }) +
      billboard(hero, heroChips, { actions: true, dots: true }) +
      cats() +
      row("Continue watching", cwCards()) +
      row("Because you watched Meridian", [pcard(BYW[0]!), xcard(t, { panel: panel(t) }), ...BYW.slice(2).map((x) => pcard(x))], { action: "Explore all ›" }) +
      row("Top 10 on Reel this week", TOP.map((x) => pcard(x))) +
      row("New on Reel", NEW.map((x) => pcard(x))) +
      `<div style="height:3rem"></div>`,
  });
  const r = byTitle("Small Hours");
  add({
    name: "desktop-category", cls: "desktop fixed", w: 1440, h: 900, title: "Desktop category page",
    body:
      cathead("Romance", true) +
      row("Romantic films", [xcard(r, { panel: panel(r) }), ...ROMANCE.slice(1).map((x) => pcard(x)), ...BITTER.slice(0, 3).map((x) => pcard(x))]) +
      row("Bittersweet romance", [...BITTER, ...ROMANCE.slice(0, 2)].map((x) => pcard(x))) +
      row("Romance series", [...NEW, ...TOP.slice(0, 2)].map((x) => pcard(x))),
  });
}

// Phone.
{
  const tabbar = `<nav class="tabbar">${[["home", "Home", 1], ["film", "Movies", 0], ["tv", "Shows", 0], ["live", "Live TV", 0], ["search", "Search", 0], ["more", "More", 0]]
    .map(([i, l, c]) => `<a class="${c ? "is-current" : ""}">${icon(String(i))}${l}</a>`)
    .join("")}</nav>`;
  const pbar = `<header class="pbar">${logo}<span class="pbar__tools">${icon("search")}<span class="avatar">R</span></span></header>`;
  add({
    name: "phone-home", cls: "phone full", w: 390, h: 844, full: true, title: "Phone Home",
    body:
      pbar +
      billboard(hero, [chip("new", "Recently added"), chip("rank", "#2 in Movies")], { phone: true }) +
      cats() +
      row("Continue watching", cwCards()) +
      row("Because you watched Meridian", BYW.map((x) => pcard(x))) +
      row("Top 10 on Reel this week", TOP.map((x) => pcard(x))) +
      `<div style="height:5.5rem"></div>` +
      tabbar,
  });
  add({
    name: "phone-category", cls: "phone", w: 390, h: 844, title: "Phone category page",
    body:
      cathead("Romance", true).replace(/<span class="nav__brand">.*?<\/span><\/span><\/span>/s, "") +
      row("Romantic films", ROMANCE.map((x) => pcard(x))) +
      row("Bittersweet romance", BITTER.map((x) => pcard(x))) +
      row("Romance series", NEW.map((x) => pcard(x))) +
      tabbar,
  });
}

for (const p of pages) {
  const html = `<!doctype html>
<html lang="en" class="${p.cls}" data-input="key">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="shot" content="${p.w}x${p.h}${p.full ? " full-page" : ""}">
<title>#349 mockup: ${esc(p.title)}</title>
<link rel="stylesheet" href="../../../../../clients/packages/ui/src/styles/ui.css">
<link rel="stylesheet" href="../mockup.css">
</head>
<body>
<div class="page">
${p.body}
</div>
</body>
</html>
`;
  writeFileSync(join(out, p.name + ".html"), html);
}
writeFileSync(join(out, "pages.json"), JSON.stringify(pages.map(({ name, w, h, full }) => ({ name, w, h, full: !!full }))));
console.log(pages.map((p) => `${p.name}  ${p.w}x${p.h}${p.full ? " full" : ""}`).join("\n"));
