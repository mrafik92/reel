import type { IconName } from "@reel/ui";
import { MY_REEL_PATH, type MyReelActivity } from "./topNav";

/**
 * Phone navigation (≤760px, #514): the bottom bar and the More sheet behind its last tab. Pure data, so the
 * order, the "which tab is current" rule and the tiles' live state are unit-tested without the DOM.
 * Search isn't here: it is the icon on the right of each main page's phone top bar.
 */
export interface PhoneTab {
  path: string;
  label: string;
  icon: IconName;
  match: (pathname: string) => boolean;
}

const under = (prefix: string) => (p: string) => p === prefix || p.indexOf(prefix + "/") === 0;

/** The bar's tabs before More: Home · Movies · Shows · Live TV · Discover. */
export const PHONE_BAR: readonly PhoneTab[] = [
  { path: "/", label: "Home", icon: "home", match: (p) => p === "/" },
  { path: "/movies", label: "Movies", icon: "film", match: under("/movies") },
  { path: "/shows", label: "Shows", icon: "tv", match: under("/shows") },
  { path: "/live", label: "Live TV", icon: "live", match: under("/live") },
  { path: "/discover", label: "Discover", icon: "compass", match: under("/discover") },
];

/** The More sheet's tiles, in grid order: My Reel · Downloads / Requests · Join with code. */
export type MoreTileId = "my" | "downloads" | "requests" | "join";

export interface MoreTile {
  id: MoreTileId;
  title: string;
  icon: IconName;
  /** The page it opens; Join with code opens a dialog instead. */
  path?: string;
  detail: string;
  /** Red count in the corner; "!" when only failures are left. */
  badge?: string;
  /** 0–1 while something downloads. */
  progress?: number;
}

/** What the tiles show: the same signals as the old sheet's detail lines and the More tab's badge. */
export interface MoreState {
  myReel: MyReelActivity;
  /** Requests on their way (not available or declined). */
  requests: number;
  /** `queueSummary()`: downloads in flight, failed ones, and the progress of the active ones. */
  queue: { count: number; failed: number; active?: { progress: number } };
}

export function moreTiles(s: MoreState): MoreTile[] {
  const q = s.queue;
  const downloading = q.active ? Math.max(0, Math.min(1, q.active.progress)) : undefined;
  return [
    {
      id: "my",
      title: "My Reel",
      icon: "user",
      path: MY_REEL_PATH,
      detail: "List & activity",
      badge: s.myReel.count ? String(s.myReel.count) : s.myReel.failed > 0 ? "!" : undefined,
    },
    {
      id: "downloads",
      title: "Downloads",
      icon: "download",
      path: "/downloads",
      detail:
        downloading !== undefined
          ? `${Math.floor(downloading * 100)}% · ${q.count} active`
          : q.failed
            ? `${q.failed} failed`
            : "Nothing downloading",
      badge: downloading === undefined && q.failed ? "!" : undefined,
      progress: downloading,
    },
    {
      id: "requests",
      title: "Requests",
      icon: "inbox",
      path: "/requests",
      detail: s.requests ? `${s.requests} in progress` : "Nothing pending",
      badge: s.requests ? String(s.requests) : undefined,
    },
    { id: "join", title: "Join with code", icon: "users", detail: "Watch together" },
  ];
}

/** The tile the current page belongs to, outlined in the sheet. */
export function moreCurrent(pathname: string): MoreTileId | undefined {
  if (under(MY_REEL_PATH)(pathname) || pathname === "/watch") return "my";
  if (under("/downloads")(pathname)) return "downloads";
  if (under("/requests")(pathname)) return "requests";
  return undefined;
}

/** Pages behind More that aren't tiles: Settings (and the admin pages it opens) and the design lab. */
export const MORE_EXTRA = /^\/(settings|admin|dev)(\/|$)/;

/** Whether the More tab is the current one: a tile's page, Settings or the design lab. */
export function inMore(pathname: string): boolean {
  return MORE_EXTRA.test(pathname) || moreCurrent(pathname) !== undefined;
}
