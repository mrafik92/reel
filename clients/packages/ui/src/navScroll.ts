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
