import type { DiscoverCard } from "../api";
import type { FeedRow, FeedTitle } from "./feed";

/** The key a Discover card has in the TV row engine (#504). */
export function discoverKey(c: Pick<DiscoverCard, "media_type" | "tmdb_id">): string {
  return `d:${c.media_type}:${c.tmdb_id}`;
}

/**
 * A Discover card as a title of the TV row engine (#504): poster, backdrop and logo art for the focus
 * card, the synopsis and rating for the line under the row. `iptv`: the provider has it (the poster's
 * IPTV mark); `note`: the request state; `href` / `playHref`: where a click and the Play key go.
 */
export function discoverFeedTitle(c: DiscoverCard, o: { iptv: boolean; note?: string; href: string; playHref?: string }): FeedTitle {
  return {
    key: discoverKey(c),
    source: o.iptv ? "iptv" : "library",
    kind: c.media_type === "tv" ? "show" : "movie",
    title: c.title,
    year: c.year ?? null,
    genres: [],
    rating: c.vote_average ?? null,
    overview: c.overview ?? null,
    tagline: c.tagline ?? null,
    poster_url: c.poster_url ?? null,
    backdrop_url: c.backdrop_url ?? null,
    logo_url: c.logo_url ?? null,
    badges: [],
    note: o.note ?? null,
    href: o.href,
    play_href: o.playHref ?? o.href,
  };
}

/** A Discover lane as a row of the TV row engine. */
export function discoverRow(id: string, title: string, items: FeedTitle[]): FeedRow {
  return { id: `discover:${id}`, kind: "discover", title, items, see_all: null };
}
