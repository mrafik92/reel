import type { DownloadItem, RequestDto, RequestState } from "../api/types";
import { groupDownloads } from "./downloadGroups";

/**
 * My Reel (#358, A112): one personal tab with rows for My List, Continue watching, Requests and
 * Downloads. Pure rules here, so they're unit-tested without the DOM.
 */
export type MyReelRow = "mylist" | "continue" | "requests" | "downloads";

const ROWS: readonly MyReelRow[] = ["mylist", "continue", "requests", "downloads"];

/** Who may request: admins always; other users when their permissions allow it (older servers: yes). */
export function canRequest(me: { role?: string; permissions?: { can_request?: boolean } | null } | null | undefined): boolean {
  if (!me) return false;
  return me.role === "admin" || me.permissions?.can_request !== false;
}

/** The rows a user sees, in order. A user without request rights has no Requests row. */
export function myReelRows(requests: boolean): MyReelRow[] {
  return ROWS.filter((r) => r !== "requests" || requests);
}

/** "See all" for each row: the existing full page. Continue watching has none. */
export const SEE_ALL: Readonly<Record<MyReelRow, string | undefined>> = {
  mylist: "/my/list",
  continue: undefined,
  requests: "/requests",
  downloads: "/downloads",
};

/** At most this many cards in a row before "See all". */
export const ROW_LIMIT = 20;

const DONE: readonly RequestState[] = ["available", "declined"];

/** Live state for a request when the progress store tracks this very request. */
export interface LiveRequest {
  request_id: string | number;
  state: RequestState;
  progress: number;
}

export interface RequestTile {
  request: RequestDto;
  state: RequestState;
  progress: number;
}

/**
 * The Requests row: requests still on their way first (newest change first), then finished ones;
 * declined requests are left to the full page. Live progress wins over the list snapshot.
 */
export function requestTiles(
  list: readonly RequestDto[],
  live: (tmdbId: number) => LiveRequest | undefined,
  limit = ROW_LIMIT,
): RequestTile[] {
  const tiles = list.map((r) => {
    const l = live(r.tmdb_id);
    const own = l && String(l.request_id) === String(r.id) ? l : undefined;
    const state = own?.state ?? r.status;
    return { request: r, state, progress: own?.progress ?? (state === "available" ? 1 : 0) };
  });
  return tiles
    .filter((t) => t.state !== "declined")
    .sort((a, b) => {
      const da = DONE.indexOf(a.state) >= 0 ? 1 : 0;
      const db = DONE.indexOf(b.state) >= 0 ? 1 : 0;
      return da - db || b.request.updated_at - a.request.updated_at;
    })
    .slice(0, limit);
}

/** The Downloads row: one tile per download (a season pack is one), the queue's own order. */
export function downloadTiles(queue: readonly DownloadItem[], limit = ROW_LIMIT): DownloadItem[] {
  return groupDownloads([...queue]).map((g) => g.item).slice(0, limit);
}
