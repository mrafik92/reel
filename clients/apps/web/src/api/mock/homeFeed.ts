/**
 * Mock-mode data for the streaming-style Home (epic #349), in the view-model of `lib/feed.ts`. Rows
 * like the approved mockups, built over the sample library (`buildDb`, the same ids as the mock API,
 * so every link opens) and the sample IPTV catalog. Some titles have logo art and a tagline and some
 * don't; every badge kind of design doc §7.4 appears somewhere.
 */
import type { ItemSummary } from "@reel/ui";
import type { FeedBadge, FeedRow, FeedTitle, HomeFeed } from "../../lib/feed";
import { itemHref, playHref } from "../../lib/links";
import { href } from "../../lib/mode";
import { vodHref, vodPlayHref } from "../../components/vod/links";
import { buildDb, type Db, type Rec } from "./fixtures";
import { vodDb } from "./vod";

type LogoStyle = "script" | "stencil" | "wide" | "serif" | "tight" | "caps";

/** Stand-ins for TMDB logo art (#350): lettering on a transparent background, in system faces. */
const LOGOS: Record<string, LogoStyle> = {
  "The Lantern Coast": "script",
  "Small Hours": "wide",
  Honeyfield: "serif",
  "Northbound Nine": "stencil",
  "Harbour Lights": "caps",
  Meridian: "wide",
  "Velvet Engine": "tight",
  "Kitchen Brigade": "tight",
  "The Long Quiet": "wide",
  Glasswing: "script",
  "Field Notes": "serif",
};

/** TMDB taglines (#350). Titles not listed have none, as many real titles don't. */
const TAGLINES: Record<string, string> = {
  "The Lantern Coast": "Every light is a promise.",
  "Small Hours": "One night. No reason to go home.",
  Honeyfield: "She gave it one star. He kept the bees.",
  "Northbound Nine": "One train. No stops.",
  "Harbour Lights": "Everything comes in through the port.",
  Meridian: "The long way home.",
  "Salt & Static": "Some stations never stop broadcasting.",
};

const FONTS: Record<LogoStyle, { family: string; weight: number; spacing: number; upper: boolean; color: string }> = {
  script: { family: "'Snell Roundhand','Brush Script MT','Apple Chancery',cursive", weight: 700, spacing: 0, upper: false, color: "#f6dc9c" },
  stencil: { family: "Impact,'Arial Narrow Bold','Arial Narrow',sans-serif", weight: 900, spacing: 1, upper: true, color: "#ffffff" },
  wide: { family: "'Helvetica Neue',Arial,sans-serif", weight: 300, spacing: 14, upper: true, color: "#ffffff" },
  serif: { family: "Georgia,'Times New Roman',serif", weight: 700, spacing: 0, upper: false, color: "#fff4e0" },
  tight: { family: "'Helvetica Neue',Arial,sans-serif", weight: 900, spacing: -3, upper: false, color: "#ffffff" },
  caps: { family: "'Helvetica Neue',Arial,sans-serif", weight: 800, spacing: 2, upper: true, color: "#ffffff" },
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function logoArt(title: string, style: LogoStyle): string {
  const f = FONTS[style];
  const text = f.upper ? title.toUpperCase() : style === "tight" ? title.toLowerCase() : title;
  // Logo art is wide and short, like TMDB's: the lettering is stretched to fill the box exactly.
  const w = Math.max(240, Math.min(700, text.length * 46 + (f.spacing > 0 ? text.length * f.spacing : 0)));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} 110">` +
    `<text x="4" y="82" textLength="${w - 8}" lengthAdjust="spacingAndGlyphs" font-family="${f.family}" font-weight="${f.weight}" ` +
    `font-size="84" letter-spacing="${f.spacing}" fill="${f.color}">${esc(text)}</text></svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

const DAY = 86400;

/** Builds the feed once per page load; the fixtures are deterministic. */
export function mockHomeFeed(): HomeFeed {
  const db = buildDb();
  const vod = vodDb();
  const recs = new Map<string, Rec>();
  db.byId.forEach((r) => {
    if (r.summary.kind === "movie" || r.summary.kind === "show") recs.set(r.summary.title, r);
  });
  // Library titles the provider also lists: one card, `source: "both"`, and the library copy plays.
  const onIptv = new Set<number>();
  for (const m of vod.movies) if (m.library_item_id != null) onIptv.add(m.library_item_id);

  const badges = new Map<string, FeedBadge[]>();
  const addBadge = (key: string, b: FeedBadge) => {
    const list = badges.get(key) ?? [];
    if (!list.some((x) => x.kind === b.kind)) list.push(b);
    badges.set(key, list);
  };

  const seasonsOf = (r: Rec) => r.childIds.length || null;
  /** The episode Continue watching resumes: the one in progress, else the first unwatched. */
  const nextEpisode = (show: Rec): ItemSummary | undefined => {
    let firstUnplayed: ItemSummary | undefined;
    for (const sid of show.childIds) {
      for (const eid of db.byId.get(sid)?.childIds ?? []) {
        const ep = db.byId.get(eid)?.summary;
        if (!ep) continue;
        if (ep.progress) return ep;
        if (!ep.played && !firstUnplayed) firstUnplayed = ep;
      }
    }
    return firstUnplayed;
  };

  const lib = (title: string): FeedTitle | undefined => {
    const r = recs.get(title);
    if (!r) return undefined;
    const s = r.summary;
    const show = s.kind === "show";
    const ep = show ? nextEpisode(r) : undefined;
    const logo = LOGOS[s.title];
    return {
      key: `lib:${s.id}`,
      source: onIptv.has(s.id) ? "both" : "library",
      item_id: s.id,
      kind: show ? "show" : "movie",
      title: s.title,
      year: s.year,
      genres: (r.genres ?? []).slice(0, 2).map((g) => (g === "Science Fiction" ? "Sci-Fi" : g)),
      runtime_s: show ? null : r.runtime_s,
      seasons: show ? seasonsOf(r) : null,
      content_rating: r.content_rating,
      rating: r.rating,
      overview: r.overview.length > 240 ? r.overview.slice(0, 237).replace(/\s+\S*$/, "") + "…" : r.overview,
      tagline: TAGLINES[s.title] ?? null,
      poster_url: s.poster_url,
      backdrop_url: s.backdrop_url,
      logo_url: logo ? logoArt(s.title, logo) : null,
      badges: [],
      href: itemHref(s),
      play_href: show ? (ep ? playHref(ep) : itemHref(s)) : playHref(s),
    };
  };

  // Titles only the IPTV provider has (they carry the "IPTV" mark).
  const iptv: FeedTitle[] = vod.movies
    .filter((m) => m.library_item_id == null && m.tmdb_rating && m.poster_url && m.backdrop_url && m.overview)
    .slice(0, 6)
    .map((m) => ({
      key: `vod:movie:${m.id}`,
      source: "iptv",
      vod_id: m.id,
      kind: "movie",
      title: m.title,
      year: m.year,
      genres: (m.genres ?? []).slice(0, 2),
      runtime_s: m.runtime_s,
      content_rating: null,
      rating: m.tmdb_rating,
      overview: m.overview,
      poster_url: m.poster_url,
      backdrop_url: m.backdrop_url,
      badges: [],
      href: vodHref({ kind: "movie", id: m.id }),
      play_href: vodPlayHref("movie", m.id),
    }));

  const pick = (...titles: string[]) => titles.map(lib).filter((t): t is FeedTitle => !!t);

  // Continue watching: the mockup's titles and progress; a series resumes its episode, under its own art.
  const CW: [string, number][] = [
    ["Harbour Lights", 0.38], ["Northbound Nine", 0.44], ["Paper Kingdoms", 0.86], ["Meridian", 0.7],
    ["Kitchen Brigade", 0.06], ["The Long Quiet", 0.55], ["Velvet Engine", 0.3], ["Brass Hearts", 0.55],
  ];
  const continueRow: FeedTitle[] = CW.flatMap(([title, p]) => {
    const t = lib(title);
    const r = recs.get(title);
    if (!t || !r) return [];
    if (t.kind === "show") {
      const ep = nextEpisode(r);
      if (!ep) return [];
      const epRec = db.byId.get(ep.id);
      const len = epRec?.runtime_s ?? 45 * 60;
      return [{
        ...t,
        progress: p,
        remaining_s: Math.round(len * (1 - p)),
        episode: `S${ep.season_no ?? 1}:E${ep.episode_no ?? 1}`,
        href: playHref(ep, { at: Math.round(len * p) }),
        play_href: playHref(ep, { at: Math.round(len * p) }),
      }];
    }
    const len = t.runtime_s ?? 0;
    const resume = playHref({ id: t.item_id! }, { at: Math.round(len * p) });
    return [{ ...t, progress: p, remaining_s: Math.round(len * (1 - p)), href: resume, play_href: resume }];
  });

  const because = pick("Low Orbit", "Salt & Static", "The Long Quiet", "The Quiet Assignment", "Undertow", "Ferryman", "Velvet Engine", "Glasswing");
  // Ranks are the title's, so they show wherever it appears: Kitchen Brigade is "#4 in Shows" in
  // Continue watching too, as in the mockups.
  const top = pick("Field Notes", "The Lantern Coast", "Overtime", "Glasswing", "Ferryman", "Small Hours", "Kitchen Brigade", "Wolves of Avalon Street", "The Cartographer's Daughter", "Low Orbit");
  const fresh = [...pick("Low Orbit", "Northbound Nine", "Overtime", "The Lantern Coast", "Glasswing"), iptv[0], ...pick("Salt & Static", "The Long Quiet"), iptv[1]]
    .filter((t): t is FeedTitle => !!t);
  const romance = [...pick("Small Hours", "Honeyfield"), iptv[2], iptv[3], ...pick("Kite Season", "Brass Hearts", "The Lantern Coast")]
    .filter((t): t is FeedTitle => !!t);
  const myList = [...pick("Wolves of Avalon Street", "The Cartographer's Daughter", "Ferryman"), iptv[4]].filter((t): t is FeedTitle => !!t);

  // Badges, in §7.4 order: rank, new, because, top_rated, rating, new_episodes.
  const counts = { movie: 0, show: 0 };
  for (const t of top) addBadge(t.key, { kind: "rank", label: `#${++counts[t.kind]} in ${t.kind === "show" ? "Shows" : "Movies"}` });
  for (const t of fresh) addBadge(t.key, { kind: "new", label: "Recently added" });
  for (const t of because) addBadge(t.key, { kind: "because", label: "Because you watched Meridian" });
  for (const t of [...top, ...because, ...fresh, ...romance, ...continueRow, ...myList])
    if ((t.rating ?? 0) >= 8) addBadge(t.key, { kind: "top_rated", label: "Top rated" });
  const salt = recs.get("Salt & Static");
  if (salt) addBadge(`lib:${salt.summary.id}`, { kind: "rating", label: `${(salt.rating ?? 0).toFixed(1)} on TMDB` });
  for (const name of ["Overtime", "The Long Quiet"]) {
    const r = recs.get(name);
    if (r) addBadge(`lib:${r.summary.id}`, { kind: "new_episodes", label: "New episodes" });
  }
  const ORDER = ["rank", "new", "because", "top_rated", "rating", "new_episodes"];
  const withBadges = (t: FeedTitle): FeedTitle => {
    const all = t.badges.concat((badges.get(t.key) ?? []).filter((b) => !t.badges.some((x) => x.kind === b.kind)));
    return { ...t, badges: all.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)).slice(0, 3) };
  };

  const rows: FeedRow[] = [
    { id: "continue", kind: "continue", title: "Continue watching", items: continueRow },
    { id: "because:meridian", kind: "because", title: "Because you watched Meridian", items: because },
    { id: "top10", kind: "top10", title: "Top 10 on Reel this week", items: top },
    { id: "new", kind: "new", title: "New on Reel", items: fresh, see_all: href("/movies?sort=added") },
    { id: "my_list", kind: "my_list", title: "My List", items: myList },
    { id: "genre:romance", kind: "genre", title: "Romantic films", items: romance, see_all: href("/movies?genre=Romance") },
    ...genreRows(db, lib),
  ];

  return {
    billboard: pick("The Lantern Coast", "Northbound Nine", "Harbour Lights").map(withBadges),
    tiles: [],
    rows: rows.map((r) => ({ ...r, items: r.items.map(withBadges) })),
  };
}

/** Long genre rows over the generated catalogue, so paging and windowing have something to do. */
function genreRows(db: Db, lib: (title: string) => FeedTitle | undefined): FeedRow[] {
  const GENRES: [string, string][] = [["Drama", "Dramas"], ["Comedy", "Comedies"], ["Thriller", "Thrillers"], ["Science Fiction", "Sci-Fi"], ["Crime", "Crime"], ["Documentary", "Documentaries"]];
  const now = Math.max(...Array.from(db.byId.values()).map((r) => r.summary.added_at));
  return GENRES.map(([g, title]) => {
    const items: FeedTitle[] = [];
    db.byId.forEach((r) => {
      if (items.length >= 20 || (r.summary.kind !== "movie" && r.summary.kind !== "show") || !(r.genres ?? []).includes(g)) return;
      const t = lib(r.summary.title);
      // A recently added film in a genre row also carries the badge, as the feed would send it.
      if (t) items.push(now - r.summary.added_at < 14 * DAY ? { ...t, badges: [{ kind: "new", label: "Recently added" }] } : t);
    });
    return { id: `genre:${g.toLowerCase()}`, kind: "genre", title, items, see_all: href(`/movies?genre=${encodeURIComponent(g)}`) };
  });
}
