/**
 * Mock mode (`?mock=1`) for the streaming-style browse endpoints of epic #349, in the server's wire
 * shape (`GET /home/feed`, `GET /categories`, `GET /categories/{slug}/rows`), so the same adapter
 * (`lib/feedWire.ts`) runs as against a server. Built over the sample library (`buildDb`, the same ids as
 * the mock API, so every link opens) and the sample IPTV catalog, with the fixtures' logo art and
 * taglines. Rows follow the approved mockups; every badge kind of design doc §7.4 appears somewhere, and
 * some titles are IPTV only.
 */
import type { FeedApi, FeedSource, FeedType, SimilarRef, WireCategoryPage, WireFeed, WireFeedPlay, WireFeedRow, WireFeedTile, WireFeedTitle, WireSimilar } from "../feed";
import { ApiError } from "../http";
import { buildTmdb } from "./discover";
import { buildDb, type Rec } from "./fixtures";
import { vodDb } from "./vod";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const latency = () => sleep(90 + Math.random() * 160);

const DAY = 86400;
/** Rows per page, as on the server. */
const PAGE_ROWS = 4;
const ROW_ITEMS = 20;
/** A genre needs this many titles for a tile (A109), and a category row this many. */
const MIN_TILE = 12;
const MIN_ROW = 6;

/** Tile lettering per slug: the server's table (`feed::categories::style`). */
const STYLES: Record<string, string> = {
  romance: "wide", animation: "wide", western: "wide", kids: "wide",
  comedy: "cond", horror: "cond", war: "cond",
  action: "ext", crime: "ext", adventure: "ext",
  "quick-watch": "stack",
  "top-rated": "script", fantasy: "script", music: "script",
  new: "two",
  "science-fiction": "italic", thriller: "italic", mystery: "italic",
  drama: "serif", family: "serif", history: "serif",
  documentary: "mono", news: "mono",
};
const ANY_STYLE = ["wide", "cond", "ext", "script", "italic", "serif", "mono"];

/** The folded genre name joined with `-`, as the server makes slugs. */
export function genreSlug(name: string): string {
  return name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function styleOf(slug: string): string {
  if (STYLES[slug]) return STYLES[slug]!;
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) >>> 0;
  return ANY_STYLE[h % ANY_STYLE.length]!;
}

const COLLECTIONS: [string, string][] = [["quick-watch", "Quick watch"], ["top-rated", "Top rated"], ["new", "New on Reel"]];

/** Genre names the way the server's alias table writes them. */
const canonGenre = (g: string) => (g === "Sci-Fi" ? "Science Fiction" : g);

interface MockTitle extends WireFeedTitle {
  added_at: number;
  watched: boolean;
  /** Every genre (the wire carries two). */
  all_genres: string[];
}

interface Catalog {
  titles: MockTitle[];
  byName: Map<string, MockTitle>;
}

function shortOverview(s: string | null | undefined): string | null {
  if (!s) return null;
  return s.length > 240 ? s.slice(0, 237).replace(/\s+\S*$/, "") + "…" : s;
}

function buildCatalog(): Catalog {
  const db = buildDb();
  const vod = vodDb();
  const titles: MockTitle[] = [];
  const byName = new Map<string, MockTitle>();
  // Library titles the provider also lists: one title, `source: "both"`, and the library copy plays.
  const vodMovieOf = new Map<number, number>();
  for (const m of vod.movies) if (m.library_item_id != null) vodMovieOf.set(m.library_item_id, Number(m.id));
  const vodSeriesOf = new Map<number, number>();
  for (const s of vod.series) if (s.library_item_id != null) vodSeriesOf.set(s.library_item_id, Number(s.id));

  const firstEpisode = (show: Rec): number | null => {
    for (const sid of show.childIds) for (const eid of db.byId.get(sid)?.childIds ?? []) return eid;
    return null;
  };

  db.byId.forEach((r) => {
    const s = r.summary;
    if (s.kind !== "movie" && s.kind !== "show") return;
    const show = s.kind === "show";
    const vodId = show ? vodSeriesOf.get(s.id) : vodMovieOf.get(s.id);
    const target = show ? firstEpisode(r) : s.id;
    const play: WireFeedPlay | null = target == null ? null : { source: "library", id: target };
    const alt: WireFeedPlay | null = vodId == null ? null : show ? null : { source: "iptv", id: vodId, vod_kind: "movie" };
    const genres = (r.genres ?? []).map(canonGenre);
    const t: MockTitle = {
      key: `${show ? "show" : "movie"}:tmdb:${r.tmdb_id}`,
      source: vodId != null ? "both" : "library",
      item_id: s.id,
      vod_id: vodId ?? null,
      kind: show ? "show" : "movie",
      title: s.title,
      year: s.year ?? null,
      genres: genres.slice(0, 2),
      all_genres: genres,
      runtime_s: show ? null : r.runtime_s ?? null,
      seasons: show ? r.childIds.length || null : null,
      content_rating: r.content_rating ?? null,
      rating: r.rating ?? null,
      overview: shortOverview(r.overview),
      tagline: s.tagline ?? null,
      poster_url: s.poster_url ?? null,
      backdrop_url: s.backdrop_url ?? null,
      logo_url: s.logo_url ?? null,
      progress: null,
      remaining_s: null,
      in_list: false,
      badges: [],
      play,
      alt_play: alt,
      added_at: s.added_at,
      watched: !!s.played,
    };
    titles.push(t);
    byName.set(t.title, t);
  });

  // Titles only the provider has: they carry the "IPTV" mark and play the provider's copy.
  for (const m of vod.movies) {
    if (m.library_item_id != null || !m.poster_url || byName.has(m.title)) continue;
    const genres = (m.genres ?? []).map(canonGenre);
    const t: MockTitle = {
      key: m.tmdb_id ? `movie:tmdb:${m.tmdb_id}` : `movie:vod:${m.id}`,
      source: "iptv",
      item_id: null,
      vod_id: Number(m.id),
      kind: "movie",
      title: m.title,
      year: m.year ?? null,
      genres: genres.slice(0, 2),
      all_genres: genres,
      runtime_s: m.runtime_s ?? null,
      seasons: null,
      content_rating: null,
      rating: m.tmdb_rating ?? m.rating ?? null,
      overview: shortOverview(m.overview),
      tagline: null,
      poster_url: m.poster_url,
      backdrop_url: m.backdrop_url ?? null,
      logo_url: null,
      progress: null,
      remaining_s: null,
      in_list: false,
      badges: [],
      play: { source: "iptv", id: Number(m.id), vod_kind: "movie" },
      alt_play: null,
      added_at: m.added_at ?? 0,
      watched: !!m.played,
    };
    titles.push(t);
    byName.set(t.title, t);
  }
  for (const s of vod.series) {
    if (s.library_item_id != null || !s.poster_url || byName.has(s.title)) continue;
    const genres = (s.genres ?? []).map(canonGenre);
    const ep = s.seasons[0]?.episodes[0];
    const t: MockTitle = {
      key: s.tmdb_id ? `show:tmdb:${s.tmdb_id}` : `show:vod:${s.id}`,
      source: "iptv",
      item_id: null,
      vod_id: Number(s.id),
      kind: "show",
      title: s.title,
      year: s.year ?? null,
      genres: genres.slice(0, 2),
      all_genres: genres,
      runtime_s: null,
      seasons: s.seasons.length || null,
      content_rating: null,
      rating: s.tmdb_rating ?? s.rating ?? null,
      overview: shortOverview(s.overview),
      tagline: null,
      poster_url: s.poster_url,
      backdrop_url: s.backdrop_url ?? null,
      logo_url: null,
      progress: null,
      remaining_s: null,
      in_list: false,
      badges: [],
      // An IPTV series whose episodes were never listed has no play target: OK opens it.
      play: ep ? { source: "iptv", id: Number(ep.id), vod_kind: "episode", series_id: Number(s.id) } : null,
      alt_play: null,
      added_at: 0,
      watched: false,
    };
    titles.push(t);
    byName.set(t.title, t);
  }
  return { titles, byName };
}

/**
 * The catalog as one source shows it (#434), as on the server: only titles with a copy from it, shown
 * and played from that copy. A title in both keeps the library's sample art either way (the mock IPTV
 * copy has no picture of its own here); an IPTV series in both has no episode to start, so OK opens it.
 */
function bySource(cat: Catalog, source: FeedSource): Catalog {
  if (source === "all") return cat;
  const titles: MockTitle[] = [];
  for (const t of cat.titles) {
    if (source === "library" && t.source === "iptv") continue;
    if (source === "iptv" && t.source === "library") continue;
    if (t.source !== "both") titles.push(t);
    else if (source === "library") titles.push({ ...t, source: "library", vod_id: null, alt_play: null });
    else titles.push({ ...t, source: "iptv", item_id: null, content_rating: null, play: t.alt_play ?? null, alt_play: null });
  }
  return { titles, byName: new Map(titles.map((t) => [t.title, t])) };
}

const ORDER = ["rank", "new", "because", "top_rated", "rating", "new_episodes"];

/**
 * Badges as the server gives them (A110): §7.4 order, at most three, and the rating chip only when
 * nothing above it applies.
 */
function withBadges(t: MockTitle, extra: Map<string, WireFeedTitle["badges"]>, now: number): MockTitle {
  const out = (extra.get(t.key) ?? []).slice();
  const has = (k: string) => out.some((b) => b.kind === k);
  if (now - t.added_at < 14 * DAY && !has("new")) out.push({ kind: "new", label: "Recently added" });
  if ((t.rating ?? 0) >= 8 && !has("top_rated")) out.push({ kind: "top_rated", label: "Top rated" });
  if (!out.some((b) => b.kind !== "new_episodes") && t.rating) out.push({ kind: "rating", label: `★ ${t.rating.toFixed(1)} on TMDB` });
  out.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  return { ...t, badges: out.slice(0, 3) };
}

const wire = (t: MockTitle): WireFeedTitle => {
  const { added_at: _a, watched: _w, all_genres: _g, ...rest } = t;
  return rest;
};

const ofType = (type: FeedType) => (t: MockTitle) => type === "all" || t.kind === type;

interface MockState {
  cat: Catalog;
  now: number;
  badges: Map<string, WireFeedTitle["badges"]>;
  /** Continue watching, in the order of the mockup: title → its resume state. */
  continuing: { title: string; progress: number }[];
  myList: string[];
}

function state(source: FeedSource): MockState {
  const cat = bySource(buildCatalog(), source);
  const now = Math.max(0, ...cat.titles.map((t) => t.added_at));
  const badges = new Map<string, WireFeedTitle["badges"]>();
  const add = (name: string, b: WireFeedTitle["badges"][number]) => {
    const t = cat.byName.get(name);
    if (!t) return;
    const list = badges.get(t.key) ?? [];
    if (!list.some((x) => x.kind === b.kind)) list.push(b);
    badges.set(t.key, list);
  };
  // Ranks are the title's, so they show wherever it appears: Kitchen Brigade is "#4 in Shows" in
  // Continue watching too, as in the mockups.
  const counts = { movie: 0, show: 0 };
  for (const name of TOP10) {
    const t = cat.byName.get(name);
    if (t) add(name, { kind: "rank", label: `#${++counts[t.kind]} in ${t.kind === "show" ? "Shows" : "Movies"}` });
  }
  for (const name of BECAUSE) add(name, { kind: "because", label: "Because you watched Meridian" });
  add("The Lantern Coast", { kind: "because", label: "Because you watched Meridian" });
  add("The Lantern Coast", { kind: "new", label: "Recently added" });
  for (const name of ["Overtime", "The Long Quiet"]) add(name, { kind: "new_episodes", label: "New episodes" });
  return {
    cat,
    now,
    badges,
    continuing: [
      { title: "Harbour Lights", progress: 0.38 }, { title: "Northbound Nine", progress: 0.44 }, { title: "Paper Kingdoms", progress: 0.86 },
      { title: "Meridian", progress: 0.7 }, { title: "Kitchen Brigade", progress: 0.06 }, { title: "The Long Quiet", progress: 0.55 },
      { title: "Velvet Engine", progress: 0.3 }, { title: "Brass Hearts", progress: 0.55 },
    ],
    myList: ["Wolves of Avalon Street", "The Cartographer's Daughter", "Ferryman"],
  };
}

const TOP10 = ["Field Notes", "The Lantern Coast", "Overtime", "Glasswing", "Ferryman", "Small Hours", "Kitchen Brigade", "Wolves of Avalon Street", "The Cartographer's Daughter", "Low Orbit"];
const BECAUSE = ["Low Orbit", "Salt & Static", "The Long Quiet", "The Quiet Assignment", "Undertow", "Ferryman", "Velvet Engine", "Glasswing"];

/** The title as this user sees it: badges, My List and (in Continue watching) the resume target. */
function present(st: MockState, t: MockTitle): MockTitle {
  return { ...withBadges(t, st.badges, st.now), in_list: st.myList.includes(t.title) };
}

/** Episode names and synopses for the series in Continue watching (#456). */
const MOCK_EPISODES: { title: string; overview: string }[] = [
  { title: "Family Meal", overview: "Service collapses when the walk-in freezer dies an hour before the critic arrives, and the kitchen bets everything on a staff meal nobody has written down." },
  { title: "Low Tide", overview: "A storm cuts the harbour off for a night, and two old rivals have to share the last working radio." },
  { title: "The Long Count", overview: "An audit turns up a ledger that should not exist, and everyone who signed it starts to remember things differently." },
  { title: "Static", overview: "The signal returns after eleven years of silence, carrying a voice that knows every name in town." },
];

/** Continue watching: a series resumes an episode with its own season and episode numbers. */
function continueRow(st: MockState, type: FeedType): MockTitle[] {
  const out: MockTitle[] = [];
  st.continuing.forEach(({ title, progress }, i) => {
    const t = st.cat.byName.get(title);
    if (!t || !ofType(type)(t)) return;
    const len = t.kind === "show" ? 48 * 60 : t.runtime_s ?? 6000;
    const position = Math.round(len * progress);
    const base: WireFeedPlay | null = t.play ?? (t.item_id != null ? { source: "library", id: t.item_id } : null);
    // An IPTV series with no episode listed has nothing to resume: OK opens it.
    const play: WireFeedPlay | null = !base
      ? null
      : t.kind === "show"
        ? {
            ...base,
            position_s: position,
            season_no: 1 + (i % 2),
            episode_no: 3 + i,
            episode_title: MOCK_EPISODES[i % MOCK_EPISODES.length]!.title,
            episode_overview: MOCK_EPISODES[i % MOCK_EPISODES.length]!.overview,
          }
        : { ...base, position_s: position };
    out.push({ ...present(st, t), progress, remaining_s: len - position, play });
  });
  return out;
}

function homeRows(st: MockState, type: FeedType): WireFeedRow[] {
  const keep = ofType(type);
  const named = (names: string[]) => names.map((n) => st.cat.byName.get(n)).filter((t): t is MockTitle => !!t && keep(t)).map((t) => present(st, t));
  const iptvOnly = st.cat.titles.filter((t) => t.source === "iptv" && t.backdrop_url && t.overview && keep(t));
  const recent = st.cat.titles.filter((t) => t.source !== "iptv" && keep(t)).sort((a, b) => b.added_at - a.added_at).slice(0, 7);
  const fresh = recent.concat(iptvOnly.slice(0, 2)).map((t) => present(st, { ...t, badges: [] }));
  const myList = named(st.myList).concat(iptvOnly.slice(2, 3).map((t) => present(st, t))).map((t) => ({ ...t, in_list: true }));
  const rows: WireFeedRow[] = [
    { id: "continue", kind: "continue_watching", title: "Continue watching", items: continueRow(st, type).map(wire) },
    { id: "because-movie-meridian", kind: "because", title: "Because you watched Meridian", items: named(BECAUSE).map(wire) },
    { id: "top10", kind: "top10", title: type === "show" ? "Top 10 shows this week" : type === "movie" ? "Top 10 movies this week" : "Top 10 on Reel this week", items: named(TOP10).map(wire) },
    { id: "new", kind: "new", title: "New on Reel", items: fresh.map(wire), see_all: { to: "category", slug: "new" } },
    { id: "my-list", kind: "my_list", title: "My List", items: myList.map(wire), see_all: { to: "my_list" } },
  ];
  // Genre rows: the biggest genres, IPTV titles mixed in, each ending in its category.
  for (const g of genresBySize(st, type).slice(0, 8)) {
    const items = rankedIn(st, type, (t) => t.all_genres.includes(g)).slice(0, ROW_ITEMS);
    if (items.length >= MIN_ROW) rows.push({ id: `genre-${genreSlug(g)}`, kind: "genre", title: g, items: items.map(wire), see_all: { to: "category", slug: genreSlug(g) } });
  }
  return rows.filter((r) => r.items.length > 0);
}

function genresBySize(st: MockState, type: FeedType): string[] {
  const count = new Map<string, number>();
  for (const t of st.cat.titles) if (ofType(type)(t)) for (const g of t.all_genres) count.set(g, (count.get(g) ?? 0) + 1);
  return Array.from(count.entries()).filter(([, n]) => n >= MIN_TILE).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([g]) => g);
}

/**
 * Titles matching `pred`, presented for this user: rated first and watched last, as on the server. The
 * sample library's hand-made titles (logo art, real taglines) lead, so mock pages look like the mockups
 * rather than a wall of generated IPTV titles.
 */
function rankedIn(st: MockState, type: FeedType, pred: (t: MockTitle) => boolean): MockTitle[] {
  const score = (t: MockTitle) => (t.rating ?? 5) + (t.source !== "iptv" ? 2 : 0) + (t.logo_url ? 1 : 0) - (t.watched ? 20 : 0);
  return st.cat.titles
    .filter((t) => ofType(type)(t) && pred(t))
    .sort((a, b) => score(b) - score(a) || a.title.localeCompare(b.title))
    .map((t) => present(st, t));
}

/** The tiles: the mockup's lead genres first, the collections after the first three. */
function tiles(st: MockState, type: FeedType): WireFeedTile[] {
  const lead = ["Romance", "Comedy", "Action"];
  const all = genresBySize(st, type);
  const genres = lead.filter((g) => all.includes(g)).concat(all.filter((g) => !lead.includes(g)));
  const tile = (slug: string, label: string): WireFeedTile => ({ slug, label, style: styleOf(slug) });
  const out = genres.slice(0, 3).map((g) => tile(genreSlug(g), g));
  // A collection needs a row's worth of titles of this type, as on the server: Shows has no Quick watch.
  for (const [slug, label] of COLLECTIONS) if (rankedIn(st, type, collection(st, slug)).length >= MIN_ROW) out.push(tile(slug, label));
  for (const g of genres.slice(3)) out.push(tile(genreSlug(g), g));
  return typeof location !== "undefined" && new URLSearchParams(location.search).get("mocktiles") === "long" ? longTiles() : out;
}

/**
 * `?mocktiles=long` (#435): the longest real labels in every lettering style, to check that none is
 * clipped. The slugs are made up, so these tiles don't open a category.
 */
const LONG_LABELS = ["Science Fiction", "Action & Adventure", "Documentary", "War & Politics"];
function longTiles(): WireFeedTile[] {
  const styles = ["wide", "cond", "ext", "stack", "script", "two", "italic", "serif", "mono"];
  return LONG_LABELS.flatMap((label) => styles.map((style) => ({ slug: `${genreSlug(label)}-${style}`, label, style })));
}

/** Which titles a computed collection (Quick watch, Top rated, New on Reel) holds. */
function collection(st: MockState, slug: string): (t: MockTitle) => boolean {
  if (slug === "quick-watch") return (t) => t.kind === "movie" && !!t.runtime_s && t.runtime_s <= 100 * 60;
  if (slug === "top-rated") return (t) => (t.rating ?? 0) >= 8;
  return (t) => st.now - t.added_at < 30 * DAY;
}

const PAIR_NAMES: Record<string, string> = {
  "Romance+Comedy": "Romantic comedies", "Romance+Drama": "Bittersweet romance", "Drama+Crime": "Crime dramas",
  "Comedy+Drama": "Dramedies", "Action+Thriller": "Action thrillers", "Science Fiction+Drama": "Thoughtful sci-fi",
};

function categoryPage(st: MockState, slug: string, type: FeedType): { label: string; rows: WireFeedRow[] } | null {
  const genre = genresBySize(st, type).concat(st.cat.titles.flatMap((t) => t.all_genres)).find((g) => genreSlug(g) === slug);
  const coll = COLLECTIONS.find(([s]) => s === slug);
  if (!genre && !coll) return null;
  const label = coll ? coll[1] : genre === "Science Fiction" ? "Sci-Fi" : genre!;
  const pred = genre ? (t: MockTitle): boolean => t.all_genres.includes(genre) : collection(st, slug);
  const ranked = rankedIn(st, type, pred);
  const used = new Map<string, number>();
  const rows: WireFeedRow[] = [];
  const push = (id: string, title: string, list: MockTitle[]) => {
    const items = list.filter((t) => (used.get(t.key) ?? 0) < 2).slice(0, ROW_ITEMS);
    if (items.length < MIN_ROW) return;
    for (const t of items) used.set(t.key, (used.get(t.key) ?? 0) + 1);
    rows.push({ id, kind: "category", title, items: items.map(wire) });
  };
  const films = genre === "Romance" ? "Romantic films" : `${label}: films`;
  push("films", films, ranked.filter((t) => t.kind === "movie"));
  const pairs = genresBySize(st, type).filter((g) => g !== genre).map((g) => [g, ranked.filter((t) => t.all_genres.includes(g))] as const).filter(([, v]) => v.length >= MIN_ROW);
  const pairName = (g: string) => (genre ? PAIR_NAMES[`${genre}+${g}`] ?? `${label} & ${g}` : g);
  if (pairs[0]) push(`pair-${genreSlug(pairs[0][0])}`, pairName(pairs[0][0]), pairs[0][1].slice());
  push("series", genre === "Romance" ? "Romance series" : `${label}: series`, ranked.filter((t) => t.kind === "show"));
  if (slug !== "top-rated") push("top-rated", "Top rated you haven't seen", ranked.filter((t) => !t.watched && (t.rating ?? 0) >= 7.5).sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0)));
  if (slug !== "new") push("new", "New on Reel", ranked.slice().sort((a, b) => b.added_at - a.added_at));
  for (const [g, v] of pairs.slice(1, 4)) push(`pair-${genreSlug(g)}`, pairName(g), v.slice());
  const decades = new Map<number, MockTitle[]>();
  for (const t of ranked) if (t.year && t.year > 1900) decades.set(Math.floor(t.year / 10) * 10, (decades.get(Math.floor(t.year / 10) * 10) ?? []).concat(t));
  Array.from(decades.entries()).sort((a, b) => b[1].length - a[1].length || b[0] - a[0]).slice(0, 3).forEach(([d, v]) => push(`decade-${d}`, `${d}s`, v));
  if (!rows.length && ranked.length) rows.push({ id: "all", kind: "category", title: label, items: ranked.slice(0, ROW_ITEMS).map(wire) });
  return { label, rows };
}

function page<T>(all: T[], cursor?: string | null): { items: T[]; next: string | null } {
  const offset = cursor ? Number(cursor) : 0;
  if (!Number.isFinite(offset) || offset < 0) throw new ApiError(400, "invalid cursor");
  const end = Math.min(all.length, offset + PAGE_ROWS);
  return { items: all.slice(offset, end), next: end < all.length ? String(end) : null };
}

/** The catalog title a More like this request names. */
function seedOf(cat: Catalog, of: SimilarRef): MockTitle | undefined {
  if ("item_id" in of) return cat.titles.find((t) => t.item_id === of.item_id);
  if ("vod_id" in of) return cat.titles.find((t) => t.vod_id === of.vod_id && t.kind === (of.vod_kind === "series" ? "show" : "movie"));
  return cat.titles.find((t) => t.key === `${of.kind}:tmdb:${of.tmdb_id}`);
}

/**
 * More like this (#397): titles of the same kind sharing a genre, best rated first, with three TMDB
 * titles that aren't on Reel mixed in (third, sixth and tenth, as TMDB's order would put them); none
 * under six. The first request for a title is `pending`, as on a cold server cache, so the client's
 * second ask is exercised too.
 */
function similarOf(st: MockState, of: SimilarRef, asked: Set<string>): WireSimilar {
  const key = JSON.stringify(of);
  if (!asked.has(key)) {
    asked.add(key);
    return { items: [], pending: true };
  }
  const seed = seedOf(st.cat, of);
  // Discover titles outside the catalog: the genres aren't known here, so take the films.
  const kind = seed?.kind ?? ("kind" in of ? of.kind : "vod_kind" in of && of.vod_kind === "series" ? "show" : "movie");
  const items = st.cat.titles
    .filter((t) => t !== seed && t.kind === kind && (!seed || t.all_genres.some((g) => seed.all_genres.includes(g))))
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
    .slice(0, ROW_ITEMS - 3)
    .map((t): WireSimilar["items"][number] => ({ title: wire(present(st, t)) }));
  if (items.length < MIN_ROW) return { items: [], pending: false };
  const media = kind === "show" ? "tv" : "movie";
  // Never the title itself (a Discover title's own row).
  const self = "tmdb_id" in of ? of.tmdb_id : null;
  const missing = buildTmdb([]).filter((c) => c.media_type === media && c.tmdb_id !== self).slice(0, 3);
  missing.forEach(({ genres: _g, runtime_minutes: _r, seasons: _s, lists: _l, ...card }, i) => {
    items.splice([2, 5, 9][i]!, 0, { discover: card });
  });
  return { items, pending: false };
}

export function mockFeedApi(): FeedApi {
  const states = new Map<FeedSource, MockState>();
  const asked = new Set<string>();
  const get = (source: FeedSource = "all") => {
    let st = states.get(source);
    if (!st) {
      st = state(source);
      states.set(source, st);
    }
    return st;
  };
  return {
    async home(type, cursor, source) {
      await latency();
      const s = get(source);
      const rows = homeRows(s, type);
      const p = page(rows, cursor);
      const first = !cursor;
      // `?mockbillboard=0`: no title has a picture big enough for the billboard (#436), so the
      // feed sends none and the page starts with the tiles.
      const noBillboard = typeof location !== "undefined" && new URLSearchParams(location.search).get("mockbillboard") === "0";
      const billboard = first && !noBillboard
        ? ["The Lantern Coast", "Northbound Nine", "Harbour Lights", "Field Notes", "Meridian"]
            .map((n) => s.cat.byName.get(n))
            .filter((t): t is MockTitle => !!t && ofType(type)(t))
            .map((t) => wire(present(s, t)))
        : [];
      // Billboard: a resumable title carries its resume target, as on the server.
      const cont = new Map(continueRow(s, type).map((t) => [t.key, t]));
      const feed: WireFeed = {
        billboard: billboard.map((t) => (cont.has(t.key) ? wire(cont.get(t.key)!) : t)),
        tiles: first ? tiles(s, type) : [],
        rows: p.items,
        next: p.next,
      };
      return feed;
    },
    async categories(type, source) {
      await latency();
      return tiles(get(source), type);
    },
    async categoryRows(slug, type, cursor, source): Promise<WireCategoryPage> {
      await latency();
      const c = categoryPage(get(source), slug, type);
      // A category with titles, but none from the chosen source, is an empty page, as on the server.
      if (source && source !== "all" && (!c || !c.rows.length)) {
        const any = categoryPage(get(), slug, type);
        if (any && any.rows.length) return { slug, label: any.label, style: styleOf(slug), rows: [], next: null };
      }
      if (!c || !c.rows.length) throw new ApiError(404, "category not found");
      const p = page(c.rows, cursor);
      return { slug, label: c.label, style: styleOf(slug), rows: p.items, next: p.next };
    },
    async similar(of) {
      await latency();
      return similarOf(get(), of, asked);
    },
  };
}
