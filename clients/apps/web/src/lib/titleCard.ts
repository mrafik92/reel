/**
 * Geometry of the title page (#481, A158; it replaced #424's two-column TV card). Pure: no DOM, no
 * Solid, so every position is unit-tested. On TV the rows under the action wheel are one tall column
 * that moves with a transform so the focused item is fully visible, the way `lib/rowGeometry.ts`
 * moves the Home rows; a sideways strip (cast, episodes) moves the same way along its line.
 *
 * Sizes are rem (24 px per rem at 1920×1080 with `html.tv`). Positions inside the rows depend on text
 * (an overview, a review), so the page measures them once per layout (after a change, not on every
 * key press) and asks `revealOffset` where the column goes. The wheel is `lib/titleWheel.ts`; the
 * picture's width comes from `coverArtWidth` (`lib/artWidth.ts`).
 */

export interface TitlePageMetrics {
  /** Space kept between the focused item and the edge of the rows (or of a sideways strip). */
  margin: number;
  /** Space between the header and the rows once they are entered. */
  rowsGap: number;
  /** How much of the rows shows at the bottom before they are entered (a row's heading and a bit). */
  peek: number;
  /** An episode card's width, and the space after it. Fixed, so a long season is placed by index. */
  episodeW: number;
  episodeGap: number;
}

export const TITLE_PAGE: TitlePageMetrics = {
  margin: 1.6,
  rowsGap: 1.4,
  peek: 4.2,
  episodeW: 15,
  episodeGap: 1.1,
};

/** An item along one axis: where it starts and how long it is (any unit, the same for all arguments). */
export interface Span {
  start: number;
  size: number;
}

/**
 * Where a column (or a sideways strip) should be scrolled to, by transform, so `item` is fully visible
 * with `margin` around it. `prev` is where it is now, `view` the visible length and `content` the whole
 * length. It moves as little as possible; an item longer than the view shows its start. `first` (the
 * column's first focusable item) always brings it back to the very start, so the overview above that
 * item is on screen again.
 */
export function revealOffset(item: Span, prev: number, view: number, content: number, margin: number, first: boolean): number {
  if (first) return 0;
  const max = Math.max(0, content - view);
  let y = prev;
  const end = item.start + item.size;
  if (item.size + 2 * margin >= view || item.start - margin < y) y = item.start - margin;
  else if (end + margin > y + view) y = end + margin - view;
  return y < 0 ? 0 : y > max ? max : y;
}

export type Direction = "up" | "down" | "left" | "right";

/** A long season mounts this many episode cards at most (design doc §8). Shorter lists mount every row. */
export const LIST_WINDOW = 40;
/** Seasons longer than this are windowed. */
export const LIST_WINDOWED_FROM = 30;
/** The window moves once focus is this close to either of its ends (and the list goes on). */
const LIST_EDGE = 8;

/**
 * The half-open range of episode cards to mount, for `focus` in a list of `count`. The window keeps its
 * place while focus stays clear of its ends, so a step usually mounts nothing; near an end it is
 * centred on focus again.
 */
export function listWindow(focus: number, count: number, current?: [number, number], size = LIST_WINDOW): [number, number] {
  if (count <= LIST_WINDOWED_FROM || count <= size) return [0, Math.max(0, count)];
  const f = focus < 0 ? 0 : focus >= count ? count - 1 : focus;
  if (current) {
    const [lo, hi] = current;
    const roomAbove = lo === 0 || f - lo >= LIST_EDGE;
    const roomBelow = hi === count || hi - 1 - f >= LIST_EDGE;
    if (hi - lo === size && f >= lo && f < hi && roomAbove && roomBelow) return current;
  }
  let lo = f - Math.floor(size / 2);
  if (lo < 0) lo = 0;
  if (lo > count - size) lo = count - size;
  return [lo, lo + size];
}

/**
 * The title's text size: large for a short title, smaller as it grows, so most titles fit in two lines
 * of the header (a longer one is cut at two lines).
 */
export function titleSize(title: string): "l" | "m" | "s" {
  const n = title.trim().length;
  return n <= 20 ? "l" : n <= 36 ? "m" : "s";
}

/** `translate3d` in px, rounded so equal positions compare equal as strings (`lib/glide.ts`). */
export function translatePx(x: number, y: number): string {
  return `translate3d(${Math.round(-x)}px, ${Math.round(-y)}px, 0)`;
}
