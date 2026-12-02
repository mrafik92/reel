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

/** Which titles a feed holds: Home (`all`), or the Shows and Movies tabs (#357). */
export type FeedType = "all" | "movie" | "show";

export interface FeedApi {
  /** One page of the Home feed. The first (no cursor) carries the billboard, the tiles and four rows. */
  home(type: FeedType, cursor?: string | null): Promise<WireFeed>;
  categories(type: FeedType): Promise<WireFeedTile[]>;
  /** One page of a category's rows; 404 for an unknown slug. */
  categoryRows(slug: string, type: FeedType, cursor?: string | null): Promise<WireCategoryPage>;
}

const httpFeed: FeedApi = {
  home: (type, cursor) => http.get<WireFeed>("/home/feed", { type, cursor: cursor || undefined }),
  categories: (type) => http.get<WireFeedTile[]>("/categories", { type }),
  categoryRows: (slug, type, cursor) =>
    http.get<WireCategoryPage>(`/categories/${encodeURIComponent(slug)}/rows`, { type, cursor: cursor || undefined }),
};

let impl: Promise<FeedApi> | undefined;
const pick = (): Promise<FeedApi> =>
  (impl ??= MOCK ? import("./mock/feed").then((m) => m.mockFeedApi()) : Promise.resolve(httpFeed));

export const feedApi: FeedApi = {
  home: (type, cursor) => pick().then((a) => a.home(type, cursor)),
  categories: (type) => pick().then((a) => a.categories(type)),
  categoryRows: (slug, type, cursor) => pick().then((a) => a.categoryRows(slug, type, cursor)),
};
