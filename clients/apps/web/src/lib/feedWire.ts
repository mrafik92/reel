/**
 * The one adapter from the server's feed objects (`GET /home/feed`, `GET /categories/{slug}/rows`;
 * design doc §7.2) to the view-model of `lib/feed.ts`. The server sends ids and `play` targets, not
 * paths: links are built here with the app's link builders, so hash routing (packaged TV apps) and
 * path routing work the same way as everywhere else.
 */
import type { FeedType, WireFeed, WireFeedPlay, WireFeedRow, WireFeedTitle, WireRowKind, WireSeeAll } from "../api/feed";
import type { FeedRow, FeedTile, FeedTitle, HomeFeed } from "./feed";
import { itemHref, playHref } from "./links";
import { href } from "./mode";
import { browserPath, categoryPath, tabKindOf } from "./typeTabs";
import { vodHref, vodPlayHref } from "../components/vod/links";

/** View-model row kinds (`lib/feed.ts`); the server's are longer. */
const ROW_KINDS: Record<WireRowKind, string> = {
  continue_watching: "continue",
  my_list: "my_list",
  because: "because",
  top10: "top10",
  new: "new",
  genre: "genre",
  category: "category",
};

/**
 * The in-app page of a category (#356). From the Shows or Movies tab (#357) it keeps the tab's type:
 * `/movies/category/{slug}` shows that category's films only.
 */
export function categoryHref(slug: string, type: FeedType = "all"): string {
  return href(categoryPath(slug, type));
}

/**
 * Where a row's "See all" card leads. On the Shows and Movies tabs (A131) "New on Reel" opens today's
 * browser sorted by date added (the grid, filters and sorting, library and IPTV), and a genre row its
 * category page of that type.
 */
export function seeAllHref(s: WireSeeAll | null | undefined, type: FeedType = "all"): string | null {
  if (!s) return null;
  if (s.to === "my_list") return href("/my/list");
  if (s.to !== "category") return null;
  if (type !== "all" && s.slug === "new") return href(browserPath(tabKindOf(type), "view=all&sort=added", true));
  return categoryHref(s.slug, type);
}

/**
 * The first tile of the Shows and Movies tabs: today's library and IPTV browser, unchanged (A131). First,
 * so on TV the full grid is one press Down from the billboard and OK.
 */
export function browserTile(type: Exclude<FeedType, "all">): FeedTile {
  const kind = tabKindOf(type);
  return { slug: `all-${kind}`, label: `All ${kind}`, style: "two", href: href(browserPath(kind, "", true)), browser: true };
}

/** The player link for a play target: the library player, or the IPTV one (an episode keeps its series). */
export function playTargetHref(p: WireFeedPlay): string {
  const at = p.position_s && p.position_s > 0 ? p.position_s : undefined;
  if (p.source === "library") return playHref({ id: p.id }, { at: at != null ? Math.floor(at) : null });
  const kind = p.vod_kind === "episode" ? "episode" : "movie";
  return vodPlayHref(kind, p.id, { t: at, series: kind === "episode" && p.series_id != null ? p.series_id : undefined });
}

/** The title's own page: the library copy's, else the IPTV one's. */
export function titleHref(t: Pick<WireFeedTitle, "item_id" | "vod_id" | "kind">): string {
  if (t.item_id != null) return itemHref({ id: t.item_id, kind: t.kind });
  if (t.vod_id != null) return vodHref({ kind: t.kind === "show" ? "series" : "movie", id: t.vod_id });
  return href("/");
}

/** `S2:E3` for an episode target, "" when the server didn't say which episode. */
export function episodeOf(p: WireFeedPlay | null | undefined): string {
  if (!p || p.season_no == null || p.episode_no == null) return "";
  return `S${p.season_no}:E${p.episode_no}`;
}

/**
 * One title as the cards show it. OK / a click opens the title everywhere, also in Continue watching
 * (#456): there the Play key and the hover card's ▶ resume, and the card names the episode. A title
 * without a `play` (an IPTV series whose episodes were never listed) plays by opening its page.
 */
export function fromWireTitle(t: WireFeedTitle, rowKind?: WireRowKind | null): FeedTitle {
  const page = titleHref(t);
  const play = t.play ? playTargetHref(t.play) : page;
  const resumes = rowKind === "continue_watching" && !!t.play;
  return {
    key: t.key,
    source: t.source,
    item_id: t.item_id,
    vod_id: t.vod_id,
    kind: t.kind,
    title: t.title,
    year: t.year,
    genres: t.genres.slice(0, 2),
    runtime_s: t.runtime_s,
    seasons: t.seasons,
    content_rating: t.content_rating,
    rating: t.rating,
    overview: t.overview,
    tagline: t.tagline,
    poster_url: t.poster_url,
    backdrop_url: t.backdrop_url,
    logo_url: t.logo_url,
    progress: t.progress,
    remaining_s: t.remaining_s,
    episode: t.kind === "show" ? episodeOf(t.play) || null : null,
    episode_title: t.kind === "show" ? t.play?.episode_title ?? null : null,
    episode_overview: t.kind === "show" ? t.play?.episode_overview ?? null : null,
    resumes,
    in_list: t.in_list,
    // The server writes the rating chip as "★ 7.9 on TMDB"; the client draws its own star.
    badges: t.badges.slice(0, 3).map((b) => (b.kind === "rating" ? { kind: b.kind, label: b.label.replace(/^★\s*/, "") } : b)),
    href: page,
    play_href: play,
  };
}

export function fromWireRow(r: WireFeedRow, type: FeedType = "all"): FeedRow {
  return {
    id: r.id,
    kind: ROW_KINDS[r.kind] ?? r.kind,
    title: r.title,
    items: r.items.map((t) => fromWireTitle(t, r.kind)),
    see_all: seeAllHref(r.see_all, type),
  };
}

/**
 * A feed page. Later pages have no billboard or tiles; their rows are appended to the first page's. The
 * first page of a tab's feed (`type` movie or show) starts its tiles with the tab's browser.
 */
export function fromWireFeed(f: WireFeed, type: FeedType = "all"): HomeFeed {
  const tiles: FeedTile[] = f.tiles.map((t) => ({ slug: t.slug, label: t.label, style: t.style, href: categoryHref(t.slug, type) }));
  const first = f.billboard.length > 0 || f.tiles.length > 0 || f.rows.length > 0;
  if (type !== "all" && first) tiles.unshift(browserTile(type));
  return {
    billboard: f.billboard.map((t) => fromWireTitle(t)),
    tiles,
    rows: f.rows.map((r) => fromWireRow(r, type)).filter((r) => r.items.length > 0),
    next: f.next ?? null,
  };
}
