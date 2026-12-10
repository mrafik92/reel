/**
 * Page scrolling rules of the TV remote navigation (#454), pure so they are unit-tested.
 *
 * On TV the page only scrolls to follow focus, so text or pictures above a page's first focus stop
 * (a person's biography above its "Show less" button) could never be scrolled back to: Up found no
 * stop above and left for the fixed top bar. Two rules keep everything reachable:
 *
 * - `revealUp`: Up with no focus stop above scrolls the page up before it may leave for the top bar.
 * - `showsFromTop`: a stop that fits on the first screen shows the page from its top, so a header's
 *   heading, picture and text show together with its button.
 *
 * And one keeps focus on screen (#541):
 *
 * - `anchorScrollTop`: inside a `data-nav-anchor` the page rests the anchor's top at a fixed height,
 *   unless that leaves the focused element off the bottom of the screen (an anchor taller than the
 *   screen, like a person's filmography grid). Then the page follows the element instead.
 */

/** Less hidden than this share of the screen isn't worth a key press of its own. */
export const REVEAL_MIN = 0.08;
/** One Up press scrolls this share of the screen. */
export const REVEAL_STEP = 0.5;

/**
 * How far Up scrolls the page (px, 0 for "don't: move on to the top bar") when no focus stop is above:
 * one step, or all the way when what would be left is too little for another press.
 */
export function revealUp(scrollY: number, viewportHeight: number): number {
  if (!(viewportHeight > 0) || !(scrollY > 0)) return 0;
  const min = viewportHeight * REVEAL_MIN;
  if (scrollY < min) return 0;
  const step = Math.round(viewportHeight * REVEAL_STEP);
  return scrollY - step < min ? scrollY : step;
}

/**
 * Whether a focused element shows the page from its top: its bottom edge, measured from the top of
 * the page, fits on the first screen with `margin` to spare.
 */
export function showsFromTop(pageBottom: number, viewportHeight: number, margin: number): boolean {
  return viewportHeight > 0 && pageBottom <= viewportHeight - margin;
}

/** A box's top and bottom edges, in px from the top of the screen. */
export interface Edges {
  top: number;
  bottom: number;
}

/**
 * Where the page scrolls (its new scrollY) when focus lands on `el` inside the vertical anchor `anchor`:
 * the anchor's top rests `restAt` px from the top of the screen, as long as `el` then shows in full.
 * When it wouldn't, the page scrolls the way it does outside anchors: only when `el` comes within
 * `margin` of an edge, just far enough to leave that margin (its top first when it is too tall for both).
 */
export function anchorScrollTop(scrollY: number, viewportHeight: number, anchor: Edges, el: Edges, restAt: number, margin: number): number {
  const rest = Math.max(0, scrollY + anchor.top - restAt);
  if (el.bottom - (rest - scrollY) <= viewportHeight) return rest;
  const byTop = scrollY + el.top - margin;
  if (el.top < margin) return Math.max(0, byTop);
  if (el.bottom > viewportHeight - margin) return Math.max(0, Math.min(scrollY + el.bottom - viewportHeight + margin, byTop));
  return scrollY;
}
