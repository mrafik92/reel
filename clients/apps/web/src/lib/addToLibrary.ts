import type { DiscoverCard, RequestState } from "../api/types";

type Availability = DiscoverCard["status"];

/**
 * Add to library on IPTV titles (#420): the same request Discover files (Radarr for films, Sonarr
 * for series), by the title's TMDB id. The rules are pure, so they're unit-tested without the DOM.
 */

/** What the title's button shows. */
export type LibraryButton =
  /** No button: no TMDB id, no request rights, TMDB doesn't know the title, or still asking. */
  | { kind: "none" }
  /** In library: opens the library copy (`itemId` null: just imported, look it up on press). */
  | { kind: "library"; itemId: number | null }
  /** Add to library (Request for users whose requests need approval). */
  | { kind: "add"; busy: boolean }
  /** Requested, with the request's ring until it's in the library. */
  | { kind: "requested"; state: RequestState; progress: number }
  /** The search failed or found nothing: Try again, as in Discover. */
  | { kind: "retry"; requestId: string; state: "failed" | "not_found" };

export interface LibraryButtonInput {
  /** The IPTV title's own link to its library copy (`library_item_id`). */
  libraryItemId?: number | null;
  tmdbId?: number | null;
  /** May this user request (`can_request`, admins always)? */
  canRequest: boolean;
  /** Discover's card for the TMDB id; undefined while loading or when TMDB doesn't know it. */
  card?: { status: Availability; library_item_id?: number | null } | null;
  /** The live request for the TMDB id (the app-wide download store). */
  progress?: { request_id: string; state: RequestState; progress: number } | null;
  /** A press is on its way to the server. */
  busy?: boolean;
}

export function libraryButton(i: LibraryButtonInput): LibraryButton {
  if (i.libraryItemId) return { kind: "library", itemId: i.libraryItemId };
  const p = i.progress ?? undefined;
  if (p && p.state === "available") return { kind: "library", itemId: i.card?.library_item_id ?? null };
  if (!i.tmdbId || !i.canRequest) return { kind: "none" };
  if (p && (p.state === "failed" || p.state === "not_found") && p.request_id) {
    return { kind: "retry", requestId: p.request_id, state: p.state };
  }
  if (p && p.state !== "declined" && p.state !== "failed" && p.state !== "not_found") {
    return { kind: "requested", state: p.state, progress: p.progress };
  }
  if (!i.card) return { kind: "none" };
  if (i.card.library_item_id || i.card.status === "available") return { kind: "library", itemId: i.card.library_item_id ?? null };
  if (i.card.status === "requested") return { kind: "requested", state: "requested", progress: 0 };
  return { kind: "add", busy: !!i.busy };
}

/** The button's words: Discover's "Add" / "Request", as "Add to library" for auto-approved users. */
export function addLabel(o: { autoAdd: boolean; busy: boolean; media: "movie" | "tv"; picked: number[] | null }): string {
  if (o.busy) return "Adding…";
  const base = o.autoAdd ? "Add to library" : "Request";
  if (o.media !== "tv" || o.picked == null) return base;
  return `${base} · ${o.picked.length} season${o.picked.length === 1 ? "" : "s"}`;
}

/** The small text after "Requested": how far the request got. */
export function requestedAside(state: RequestState, progress: number, ringLabel: string): string {
  if (state === "requested") return "waiting for approval";
  if (state === "downloading" || state === "stalled") return `${Math.floor(Math.max(0, Math.min(1, progress)) * 100)}%`;
  return ringLabel.toLowerCase();
}

/**
 * Season choice, as in Discover's sheet: `null` means every season (the default, and what an empty
 * request means to the server); toggling the last missing one back on returns to `null`.
 */
export function toggleSeason(all: number[], picked: number[] | null, n: number): number[] | null {
  const cur = picked ?? all.slice();
  const next = cur.indexOf(n) >= 0 ? cur.filter((x) => x !== n) : cur.concat(n).sort((a, b) => a - b);
  return next.length === all.length ? null : next;
}
