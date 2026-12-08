/**
 * The view-model of the streaming-style Home (epic #349). Every component of the new Home takes these
 * types and nothing else. They come from the server feed (`GET /home/feed`, #175) through one adapter,
 * `lib/feedWire.ts`, which turns its ids and play targets into links; mock mode serves the same wire
 * shape (`api/mock/feed.ts`). Field names follow design doc §7.2.
 *
 * Pure: no Solid, no `@reel/ui`, so the helpers are unit-tested as they are.
 */

export type TitleSource = "library" | "iptv" | "both";
export type TitleKind = "movie" | "show";
export type BadgeKind = "rank" | "new" | "because" | "top_rated" | "rating" | "new_episodes";

/** Design doc §7.4. The server sends at most three, in this order of importance. */
export interface FeedBadge {
  kind: BadgeKind;
  label: string;
}

export interface FeedTitle {
  /** Unique in the feed: the same title in two rows has the same key. */
  key: string;
  source: TitleSource;
  item_id?: number | null;
  vod_id?: number | string | null;
  kind: TitleKind;
  title: string;
  year?: number | null;
  /** At most two. */
  genres: string[];
  /** Movies. */
  runtime_s?: number | null;
  /** Shows. */
  seasons?: number | null;
  content_rating?: string | null;
  /** TMDB score, 0–10. */
  rating?: number | null;
  /** At most 240 characters. */
  overview?: string | null;
  /** TMDB tagline (#350); absent until the server has it. */
  tagline?: string | null;
  poster_url?: string | null;
  backdrop_url?: string | null;
  /** Logo art (#350); absent until the server has it: the title shows in text instead. */
  logo_url?: string | null;
  /** 0..1, Continue watching. */
  progress?: number | null;
  remaining_s?: number | null;
  /** The episode Play starts, from the play target: "S2:E3". The series' art and title stand for it. */
  episode?: string | null;
  /** Continue watching: the name of that episode (#456). */
  episode_title?: string | null;
  /** Continue watching: that episode's synopsis (#456), shown instead of the series'. */
  episode_overview?: string | null;
  /** In Continue watching with something to resume: Play (the key, the hover card's ▶) resumes it (#456). */
  resumes?: boolean;
  /** In the user's My List (#139). */
  in_list?: boolean;
  badges: FeedBadge[];
  /** Client-only (Discover on TV, #504): the request state, on the poster and in the line under the row. */
  note?: string | null;
  /** Where OK / a click goes: always the title page (#456). */
  href: string;
  /** Where the Play key goes (in Continue watching, the resume target). */
  play_href: string;
}

export interface FeedRow {
  id: string;
  /** `continue`, `my_list`, `because`, `top10`, `new`, `genre`, `category`. */
  kind: string;
  title: string;
  items: FeedTitle[];
  /** In-app href of the "See all" card; absent when the row has no destination. */
  see_all?: string | null;
}

/** A category tile (#356). The client owns the CSS for each lettering style. */
export interface FeedTile {
  slug: string;
  label: string;
  style: string;
  /** In-app href the tile opens; the category page of `slug` when absent. */
  href?: string;
  /** The Shows and Movies tabs' first tile: it opens today's browser, not a category (#357). */
  browser?: boolean;
}

export interface HomeFeed {
  billboard: FeedTitle[];
  tiles: FeedTile[];
  rows: FeedRow[];
  /** Cursor of the next page of rows; absent on the last page. */
  next?: string | null;
}

/** One stop of the vertical model (design doc §4). Wave 1 only builds rows; #171 and #356 add the rest. */
export type FeedStop =
  | { kind: "billboard"; items: FeedTitle[] }
  | { kind: "tiles"; tiles: FeedTile[] }
  | { kind: "row"; row: FeedRow };

/** The stops of a Home page, top to bottom. Empty rows are left out. */
export function homeStops(feed: HomeFeed, opts: { billboard?: boolean; tiles?: boolean } = {}): FeedStop[] {
  const out: FeedStop[] = [];
  if (opts.billboard && feed.billboard.length) out.push({ kind: "billboard", items: feed.billboard });
  if (opts.tiles && feed.tiles.length) out.push({ kind: "tiles", tiles: feed.tiles });
  for (const row of feed.rows) if (row.items.length) out.push({ kind: "row", row });
  return out;
}

/** `2h 16m`, `48m`, "" when unknown. */
export function formatLength(seconds: number | null | undefined): string {
  if (!seconds || seconds < 0) return "";
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/** Progress worth drawing: 0 when not started or finished. */
export function progressOf(t: Pick<FeedTitle, "progress">): number {
  const p = t.progress ?? 0;
  return p > 0.005 && p < 0.995 ? p : 0;
}

/**
 * The metadata line: `Movie · Action · 2026 · 2h 16m · 1h 16m left` (the age rating is drawn apart, in
 * its box). Series: `Show · Drama · 2022 · 3 Seasons`.
 */
export function metaParts(t: FeedTitle): string[] {
  const out: string[] = [t.kind === "show" ? "Show" : "Movie"];
  if (t.genres[0]) out.push(t.genres[0]);
  if (t.year) out.push(String(t.year));
  if (t.kind === "show") {
    if (t.seasons) out.push(`${t.seasons} ${t.seasons === 1 ? "Season" : "Seasons"}`);
  } else {
    const len = formatLength(t.runtime_s);
    if (len) out.push(len);
  }
  // Continue watching names its episode above this line (`episodeHeading`), so it isn't repeated here.
  if (t.episode && progressOf(t) && !t.resumes) out.push(t.episode);
  const left = progressOf(t) ? formatLength(t.remaining_s) : "";
  if (left) out.push(`${left} left`);
  if (t.note) out.push(t.note);
  return out;
}

/** The episode Continue watching resumes (#456): `{ code: "S1:E7", name: "Family Meal" }`; null otherwise. */
export function episodeHeading(t: FeedTitle): { code: string; name: string } | null {
  if (!t.resumes || !t.episode) return null;
  return { code: t.episode, name: t.episode_title ?? "" };
}

/** `S1:E7 · Family Meal`, `S1:E7`, or "" (a film, or not in Continue watching). */
export function episodeLine(t: FeedTitle): string {
  const h = episodeHeading(t);
  return h ? [h.code, h.name].filter(Boolean).join(" · ") : "";
}

/** In Continue watching: `45m left`, `Up next` for an episode not started yet, "" otherwise (#456). */
export function resumeState(t: FeedTitle): string {
  if (!t.resumes) return "";
  const left = progressOf(t) ? formatLength(t.remaining_s) : "";
  if (left) return `${left} left`;
  return t.episode && !progressOf(t) ? "Up next" : "";
}

/** What the Play key does on a Continue watching title: `Resume S1:E7`, `Play S1:E8`, `Resume`. */
export function resumeLabel(t: FeedTitle): string {
  const verb = progressOf(t) ? "Resume" : "Play";
  return t.episode ? `${verb} ${t.episode}` : verb;
}

/** `7.9 on TMDB`, or "" without a score. */
export function ratingLabel(rating: number | null | undefined): string {
  return rating && rating > 0 ? `${rating.toFixed(1)} on TMDB` : "";
}

/**
 * The focus card's one badge (bottom-right): a rank, "Top rated", or the rating. Reel has no awards
 * data, so it is never anything else. A title without a badge shows its rating when it has one.
 */
export function focusBadge(t: FeedTitle): FeedBadge | null {
  const pick = t.badges.find((b) => b.kind === "rank") ?? t.badges.find((b) => b.kind === "top_rated");
  if (pick) return pick;
  const rated = t.badges.find((b) => b.kind === "rating");
  if (rated) return rated;
  const label = ratingLabel(t.rating);
  return label ? { kind: "rating", label } : null;
}

/** The chip on a poster's corner: only a rank ("#4 in Shows"), as in the mockups. */
export function posterBadge(t: FeedTitle): FeedBadge | null {
  return t.badges.find((b) => b.kind === "rank") ?? null;
}

/** What My List stores for this title (the API resolves the rest, A104). `null`: nothing to store. */
export function myListRefOf(t: FeedTitle): { item_id: number } | { type: "movie" | "series"; vod_id: number | string } | null {
  if (t.item_id != null) return { item_id: t.item_id };
  if (t.vod_id != null) return { type: t.kind === "show" ? "series" : "movie", vod_id: t.vod_id };
  return null;
}
