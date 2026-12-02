import { createContext, useContext } from "solid-js";

/**
 * Title details as a pop-over over the page they were opened from (#173, A118).
 *
 * Callers keep linking to the title routes (`/item/:id`, `/vod/movie/:id`, `/vod/series/:id`). When an
 * in-app navigation goes from a browse page to one of them, the shell turns it into the same page with
 * `?title=<kind>:<id>` added: the router keeps the page mounted (same path), so its scroll, row
 * positions and focus stay, and the shell draws the title over it. Everything here is pure, so the
 * decision is unit-tested; `app/Shell.tsx` wires it to the router.
 */

export type TitleKind = "item" | "movie" | "series";

export interface TitleRef {
  kind: TitleKind;
  /** Decoded id: a library item id, or an IPTV id (any string). */
  id: string;
}

/** The query parameter that holds the open title. */
export const TITLE_PARAM = "title";

/** History-state key: how many pop-over entries this one sits on (1 = the first over the page). */
export const POP_DEPTH = "titlePop";

/** Phones keep the full title page: the sheet is full width there anyway (≤ 760 px, as in CSS). */
export const PHONE_QUERY = "(max-width: 760px)";

/** Pages whose titles open as a pop-over. Everything else (player, admin, Downloads…) opens the page. */
const BROWSE = /^\/(movies|shows|(?:movies|shows)\/all|my|my\/list|search|discover|(?:movies\/|shows\/)?category\/[^/]+|person\/[^/]+)?\/?$/;

export function isBrowsePath(pathname: string): boolean {
  return BROWSE.test(pathname);
}

function splitPath(url: string): { pathname: string; search: string } {
  const noHash = url.split("#")[0]!;
  const q = noHash.indexOf("?");
  return q < 0 ? { pathname: noHash, search: "" } : { pathname: noHash.slice(0, q), search: noHash.slice(q) };
}

function decode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

/** The title a router path points at, or null. Query and hash are ignored. */
export function titleRefOfPath(url: string): TitleRef | null {
  const { pathname } = splitPath(url);
  const m = /^\/(item|vod\/movie|vod\/series)\/([^/]+)\/?$/.exec(pathname);
  if (!m) return null;
  const id = decode(m[2]!);
  if (!id) return null;
  return { kind: m[1] === "item" ? "item" : m[1] === "vod/movie" ? "movie" : "series", id };
}

/** The title's own page (a router path, without the hash-routing `#`). */
export function titlePath(ref: TitleRef): string {
  const id = encodeURIComponent(ref.id);
  return ref.kind === "item" ? `/item/${id}` : `/vod/${ref.kind}/${id}`;
}

/** `item:42`, `movie:abc`: the value of `?title=`, unencoded. */
export function titleParam(ref: TitleRef): string {
  return `${ref.kind}:${ref.id}`;
}

export function parseTitleParam(value: string | null | undefined): TitleRef | null {
  if (!value) return null;
  const i = value.indexOf(":");
  if (i < 0) return null;
  const kind = value.slice(0, i);
  const id = value.slice(i + 1);
  if (!id || (kind !== "item" && kind !== "movie" && kind !== "series")) return null;
  return { kind, id };
}

/** The `?title=` value of a query string (`?a=1&title=item:42`), raw, or null. */
export function titleOfSearch(search: string): string | null {
  const parts = (search.charAt(0) === "?" ? search.slice(1) : search).split("&");
  for (const p of parts) {
    const eq = p.indexOf("=");
    const key = eq < 0 ? p : p.slice(0, eq);
    if (key === TITLE_PARAM) return eq < 0 ? null : decode(p.slice(eq + 1).replace(/\+/g, " "));
  }
  return null;
}

/** A query string without `title=`, keeping every other parameter as written. */
export function withoutTitle(search: string): string {
  const parts = (search.charAt(0) === "?" ? search.slice(1) : search)
    .split("&")
    .filter((p) => p && (p.indexOf("=") < 0 ? p : p.slice(0, p.indexOf("="))) !== TITLE_PARAM);
  return parts.length ? `?${parts.join("&")}` : "";
}

/** The page under the pop-over: its path and query without `title=`. */
export function baseUrl(loc: { pathname: string; search: string }): string {
  return loc.pathname + withoutTitle(loc.search);
}

/** `page?…&title=item:42`. The id is encoded; `:` stays readable. */
export function popUrl(loc: { pathname: string; search: string }, ref: TitleRef): string {
  const rest = withoutTitle(loc.search);
  return `${loc.pathname}${rest ? rest + "&" : "?"}${TITLE_PARAM}=${ref.kind}:${encodeURIComponent(ref.id)}`;
}

/** The pop-over a location shows: on a browse page with a valid `?title=`. */
export function popOf(loc: { pathname: string; search: string }): TitleRef | null {
  return isBrowsePath(loc.pathname) ? parseTitleParam(titleOfSearch(loc.search)) : null;
}

export interface PopDecision {
  /** Where to go instead: the page the navigation came from, with the title over it. */
  url: string;
  /**
   * History depth of the new entry (`POP_DEPTH`): how many entries back the page without a pop-over
   * is, so closing can go back past every pop-over entry. 0 when there is none to go back to.
   */
  depth: number;
}

/**
 * Should an in-app navigation open a pop-over instead of the title page?
 *
 * - `to` is the router path being opened; only title routes qualify.
 * - `from` is the current location. It must be a browse page (or one with a pop-over open, which a
 *   title inside the pop-over replaces, e.g. "Library details" on an IPTV film).
 * - `fromDepth` is the current entry's `POP_DEPTH` (0 when none).
 * - `phone` and `modal` (another dialog, like the random picker, is in front) keep the page change.
 */
export function popDecision(
  to: string,
  from: { pathname: string; search: string },
  opts: { fromDepth: number; replace?: boolean; phone: boolean; modal: boolean },
): PopDecision | null {
  if (opts.phone || opts.modal) return null;
  const ref = titleRefOfPath(to);
  if (!ref || !isBrowsePath(from.pathname)) return null;
  const open = !!popOf(from);
  // A replace swaps this entry, so what lies behind it doesn't change.
  const depth = opts.replace ? (open ? opts.fromDepth : 0) : open ? opts.fromDepth + 1 : 1;
  return { url: popUrl(from, ref), depth };
}

/** What a title page needs when it is drawn inside the pop-over rather than as a route. */
export interface TitlePopApi {
  ref: TitleRef;
  /** The page has its data: focus its first control (Play) inside the pop-over. */
  ready(): void;
  /** ✕, a click on the empty space: close the pop-over. */
  close(): void;
}

export const TitlePopContext = createContext<TitlePopApi>();

/** The pop-over this component renders in, or undefined on the title's own page. */
export function useTitlePop(): TitlePopApi | undefined {
  return useContext(TitlePopContext);
}
