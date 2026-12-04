import { popOf, titleParam, titleRefOfPath } from "./titlePop";

/**
 * The page before the current one, for the player's way to the title page (#456). It is the last
 * place the app showed, not the browser's history, which a page can't read.
 */
export interface Place {
  pathname: string;
  search: string;
}

let current: Place | null = null;
let previous: Place | null = null;

/** Called by the shell on every location change. */
export function notePlace(p: Place): void {
  if (current && current.pathname === p.pathname && current.search === p.search) return;
  previous = current;
  current = { pathname: p.pathname, search: p.search };
}

export function previousPlace(): Place | null {
  return previous;
}

/**
 * How the player opens a title page (`to`): `back` when the viewer came from that title (its page, or
 * its pop-over on a browse page), so Back afterwards doesn't land on it twice; else `replace`, so the
 * title page takes the player's place in history and Back returns to where playback started.
 */
export function titleLeave(to: string, prev: Place | null): "back" | "replace" {
  const ref = titleRefOfPath(to);
  if (!ref || !prev) return "replace";
  const want = titleParam(ref);
  const page = titleRefOfPath(prev.pathname);
  const pop = popOf(prev);
  return (page && titleParam(page) === want) || (pop && titleParam(pop) === want) ? "back" : "replace";
}
