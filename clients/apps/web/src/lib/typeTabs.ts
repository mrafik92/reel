/**
 * The Shows and Movies tabs (#357, design doc §3.7, A131): routes and links. Pure, so they are
 * unit-tested; every function returns a router path (no hash-routing `#`, wrap it in `href()` for a link).
 *
 * `/movies` and `/shows` are Home's structure filtered to one type, and the library and IPTV browsers are
 * at `/movies/all` and `/shows/all`. Category pages opened from a tab keep the type under the tab:
 * `/movies/category/{slug}`. With the `next` flag off (`?next=0`, `lib/mode.ts`) `/movies` and `/shows`
 * are the browsers, as they were before #415.
 */
import type { FeedType } from "../api/feed";

/** A tab's path segment; the same words as the library kinds. */
export type TabKind = "movies" | "shows";

export function tabKindOf(type: Exclude<FeedType, "all">): TabKind {
  return type === "show" ? "shows" : "movies";
}

export function feedTypeOf(kind: TabKind): Exclude<FeedType, "all"> {
  return kind === "shows" ? "show" : "movie";
}

/**
 * The query keys of the library and IPTV browsers (`lib/browse.ts`, `components/vod/VodBrowser.tsx`,
 * `pages/Library.tsx`). A `/movies` or `/shows` link carrying one is a deep link into a browser.
 */
export const BROWSER_KEYS = [
  "lib", "source", "view", "sort", "seed", "cat", "q",
  "genre", "year_from", "year_to", "min_rating", "max_runtime_min", "unwatched",
] as const;

/** The browser of a tab: `/movies/all` with the flag on, `/movies` without. `query` has no `?`. */
export function browserPath(kind: TabKind, query = "", next: boolean): string {
  const q = query.charAt(0) === "?" ? query.slice(1) : query;
  return `/${kind}${next ? "/all" : ""}${q ? "?" + q : ""}`;
}

/** A category page: Home's (`/category/{slug}`), or one under a tab that keeps the tab's type. */
export function categoryPath(slug: string, type: FeedType = "all"): string {
  const s = encodeURIComponent(slug);
  return type === "all" ? `/category/${s}` : `/${tabKindOf(type)}/category/${s}`;
}

/** The page a category page returns to when there is no history to go back to. */
export function categoryHome(type: FeedType): string {
  return type === "all" ? "/" : `/${tabKindOf(type)}`;
}

function keysOf(search: string): string[] {
  const s = search.charAt(0) === "?" ? search.slice(1) : search;
  return s ? s.split("&").map((p) => (p.indexOf("=") < 0 ? p : p.slice(0, p.indexOf("=")))) : [];
}

/**
 * With the flag on, a deep link into today's browsers (`/movies?lib=2&genre=Drama`, a bookmark, an older
 * build's link) goes on to `/movies/all` with the same query, `?title=` and the mode flags included.
 * `null` when the location is a tab page (no browser keys) or not a tab at all.
 */
export function browserRedirect(loc: { pathname: string; search: string }): string | null {
  const m = /^\/(movies|shows)\/?$/.exec(loc.pathname);
  if (!m) return null;
  const keys = keysOf(loc.search);
  if (!keys.some((k) => (BROWSER_KEYS as readonly string[]).indexOf(k) >= 0)) return null;
  return `/${m[1]}/all${loc.search.charAt(0) === "?" || !loc.search ? loc.search : "?" + loc.search}`;
}

/** The pages built like Home (billboard under the top bar): Home always, the two tabs with the flag. */
export function isStreamTab(pathname: string, next: boolean): boolean {
  return pathname === "/" || (next && /^\/(movies|shows)\/?$/.test(pathname));
}

/**
 * Where the top bar shows the source switch (#434): the Shows and Movies tabs, their category pages and
 * their browsers (`/shows`, `/shows/category/{slug}`, `/shows/all`). Only with the flag: without it
 * `/movies` is the browser, which has its own switch. Returns the tab, or `null` elsewhere.
 */
export function switchTab(pathname: string, next: boolean): { kind: TabKind; browser: boolean } | null {
  if (!next) return null;
  const m = /^\/(movies|shows)(?:\/(all|category\/[^/]+))?\/?$/.exec(pathname);
  if (!m) return null;
  return { kind: m[1] as TabKind, browser: m[2] === "all" };
}
