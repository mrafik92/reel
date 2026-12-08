/**
 * The streaming-style browse endpoints of epic #349: the Home feed (`GET /home/feed`, #175, A108), the
 * category tiles (`GET /categories`) and a category page's rows (`GET /categories/{slug}/rows`, #351,
 * A109). Types are the generated wire types; `lib/feedWire.ts` maps them to the view-model the pages use.
 *
 * HTTP by default, in-browser fixtures in the same wire shape with `?mock=1` (`api/mock/feed.ts`), so the
 * same adapter runs in both.
 */
import { MOCK } from "../lib/mode";
import { http } from "./http";
import type { components } from "./openapi";

type S = components["schemas"];

export type WireFeed = S["Feed"];
export type WireFeedTitle = S["FeedTitle"];
export type WireFeedRow = S["FeedRow"];
export type WireFeedPlay = S["FeedPlay"];
export type WireFeedTile = S["FeedTile"];
export type WireSeeAll = S["FeedSeeAll"];
export type WireRowKind = S["FeedRowKind"];
export type WireCategoryPage = S["CategoryPage"];
export type WireSimilar = S["SimilarTitles"];

/** The title a More like this row is for (#397): a library title, an IPTV title or a TMDB one (Discover). */
export type SimilarRef =
  | { item_id: number }
  | { vod_kind: "movie" | "series"; vod_id: number }
  | { kind: "movie" | "show"; tmdb_id: number };

/** Which titles a feed holds: Home (`all`), or the Shows and Movies tabs (#357). */
export type FeedType = "all" | "movie" | "show";

/**
 * Which copies a feed holds (#434): every title, or only those with a library / IPTV copy, shown and
 * played from that copy. The Shows and Movies tabs' switch.
 */
export type FeedSource = "all" | "library" | "iptv";

export interface FeedApi {
  /** One page of the Home feed. The first (no cursor) carries the billboard, the tiles and four rows. */
  home(type: FeedType, cursor?: string | null, source?: FeedSource): Promise<WireFeed>;
  categories(type: FeedType, source?: FeedSource): Promise<WireFeedTile[]>;
  /**
   * One page of a category's rows; 404 for an unknown slug. With a source, a category the person has
   * titles in but none from that source is a page with no rows.
   */
  categoryRows(slug: string, type: FeedType, cursor?: string | null, source?: FeedSource): Promise<WireCategoryPage>;
  /**
   * More like this (`GET /titles/similar`, #397): 6–20 titles or none. `pending` while TMDB's lists
   * load on the server: ask again in a few seconds.
   */
  similar(of: SimilarRef): Promise<WireSimilar>;
}

/** `source` only when it filters, so Home's requests stay as they were. */
const src = (s?: FeedSource) => (s && s !== "all" ? s : undefined);

const httpFeed: FeedApi = {
  home: (type, cursor, source) => http.get<WireFeed>("/home/feed", { type, source: src(source), cursor: cursor || undefined }),
  categories: (type, source) => http.get<WireFeedTile[]>("/categories", { type, source: src(source) }),
  categoryRows: (slug, type, cursor, source) =>
    http.get<WireCategoryPage>(`/categories/${encodeURIComponent(slug)}/rows`, { type, source: src(source), cursor: cursor || undefined }),
  similar: (of) => http.get<WireSimilar>("/titles/similar", of),
};

let impl: Promise<FeedApi> | undefined;
const pick = (): Promise<FeedApi> =>
  (impl ??= MOCK ? import("./mock/feed").then((m) => m.mockFeedApi()) : Promise.resolve(httpFeed));

export const feedApi: FeedApi = {
  home: (type, cursor, source) => pick().then((a) => a.home(type, cursor, source)),
  categories: (type, source) => pick().then((a) => a.categories(type, source)),
  categoryRows: (slug, type, cursor, source) => pick().then((a) => a.categoryRows(slug, type, cursor, source)),
  similar: (of) => pick().then((a) => a.similar(of)),
};
