import type { DownloadItem } from "../api/types";
import { groupDownloads } from "./downloadGroups";

/**
 * The top bar's tabs (#353, A111): Home · Shows · Movies · Live TV · Discover · My Reel. Pure data, so the
 * order and the "which tab is current" rule are unit-tested without the DOM.
 */
export interface NavTab {
  id: "home" | "shows" | "movies" | "live" | "discover" | "my";
  path: string;
  label: string;
  match: (pathname: string) => boolean;
}

const under = (prefix: string) => (p: string) => p === prefix || p.indexOf(prefix + "/") === 0;

export const MY_REEL_PATH = "/my";

export const TABS: readonly NavTab[] = [
  { id: "home", path: "/", label: "Home", match: (p) => p === "/" },
  { id: "shows", path: "/shows", label: "Shows", match: under("/shows") },
  { id: "movies", path: "/movies", label: "Movies", match: under("/movies") },
  { id: "live", path: "/live", label: "Live TV", match: under("/live") },
  { id: "discover", path: "/discover", label: "Discover", match: under("/discover") },
  // Requests and Downloads left the bar for My Reel (#358); their pages count as being inside it, and
  // so does the Rooms page (`/watch`, #417; not a room link `/watch/:code`).
  {
    id: "my",
    path: MY_REEL_PATH,
    label: "My Reel",
    match: (p) => under(MY_REEL_PATH)(p) || under("/requests")(p) || under("/downloads")(p) || p === "/watch",
  },
];

/** The tab the page belongs to, if any (Search, Settings and title pages belong to none). */
export function currentTab(pathname: string): NavTab | undefined {
  for (const t of TABS) if (t.match(pathname)) return t;
  return undefined;
}

/** What My Reel's badge counts: a Reel request still on its way, keyed by TMDB id. */
export interface RequestState {
  tmdb_id: number;
  state: string;
}

export interface MyReelActivity {
  /** Active requests and downloads, each title once. */
  count: number;
  /** Failed downloads (shown as "!" when nothing else is active). */
  failed: number;
}

/**
 * The count on the My Reel tab: active requests and active downloads together. A requested title that is
 * downloading is both, so it is counted once (by TMDB id); a season pack is one download (`groupDownloads`).
 */
export function myReelActivity(requests: readonly RequestState[], queue: readonly DownloadItem[]): MyReelActivity {
  const keys = new Set<string>();
  for (const r of requests) if (r.state !== "available" && r.state !== "declined") keys.add(`t:${r.tmdb_id}`);
  const live = queue.filter((i) => i.state !== "failed");
  for (const g of groupDownloads(live)) {
    const tmdb = g.item.tmdb_id;
    keys.add(tmdb != null ? `t:${tmdb}` : `d:${g.item.arr_server_id}:${(g.item.download_id ?? "").toLowerCase() || g.item.id}`);
  }
  const failed = groupDownloads(queue.filter((i) => i.state === "failed")).length;
  return { count: keys.size, failed };
}

/** The badge text: the count, "!" when only failures are left, else nothing. */
export function myReelBadge(a: MyReelActivity): string {
  return a.count ? String(a.count) : a.failed > 0 ? "!" : "";
}
