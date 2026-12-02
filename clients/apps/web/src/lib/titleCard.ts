/**
 * Geometry of the TV title card (#424, design doc §3.9). Pure: no DOM, no Solid, so every position is
 * unit-tested. The card is two columns: the left one (picture, title, Play and the other actions) never
 * moves; the right one (overview, episodes, cast, details) is one tall column that moves with a
 * transform so the focused item is fully visible, the way `lib/rowGeometry.ts` moves the Home rows.
 *
 * Sizes are rem at 24 px per rem (`html.tv`, 1920×1080), from the approved mockup: a 1740 × 980 px card
 * with a 700 px left column. `TvTitleCard` sets them on the card as CSS variables, so CSS and this
 * file never disagree. Positions inside the right column depend on text (an overview, a review), so
 * the card measures them once per layout (after a change, not on every key press) and asks
 * `revealOffset` where the column goes.
 */
import { IMAGE_WIDTHS, TV_VIEW_REM, imageStep } from "./artWidth";

export interface TitleCardMetrics {
  /** The card. */
  cardW: number;
  cardH: number;
  /** The left column, picture included. */
  leftW: number;
  /** Inner side margin of both columns. */
  padX: number;
  /** Space above the first and below the last item of the right column. */
  padY: number;
  /** Space kept between the focused item and the edge of the right column (or of a sideways strip). */
  margin: number;
  /** The other actions sit in rows of this many buttons under Play. */
  perRow: number;
  /** An episode row's height, and the space under it. Fixed, so the list is placed without measuring. */
  episodeH: number;
  episodeGap: number;
}

export const TITLE_CARD: TitleCardMetrics = {
  cardW: 72.5,
  cardH: 40.8,
  leftW: 29.2,
  padX: 2,
  padY: 2.4,
  margin: 1.6,
  perRow: 3,
  episodeH: 6.2,
  episodeGap: 0.5,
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

/**
 * The left column's focus rows: the lines before the actions (Play) as they are, then the actions in
 * rows of `perRow`. Values are indices into the column's focusable items, in DOM order.
 */
export function leftRows(lead: number[], actions: number, perRow: number): number[][] {
  const rows: number[][] = [];
  let i = 0;
  for (const n of lead) {
    if (n <= 0) continue;
    const row: number[] = [];
    for (let k = 0; k < n; k++) row.push(i++);
    rows.push(row);
  }
  for (let k = 0; k < actions; k += perRow) {
    const row: number[] = [];
    for (let j = k; j < Math.min(actions, k + perRow); j++) row.push(i++);
    rows.push(row);
  }
  return rows;
}

export type Direction = "up" | "down" | "left" | "right";

/**
 * One step in the left column. Up / Down keep the button's place in its row (the last one of a shorter
 * row); Left / Right stay in the row. `null` at an edge: Right from the end of a row is the caller's
 * cue to enter the right column.
 */
export function leftStep(rows: number[][], item: number, dir: Direction): number | null {
  let r = -1;
  let c = -1;
  for (let i = 0; i < rows.length && r < 0; i++) {
    const j = rows[i]!.indexOf(item);
    if (j >= 0) {
      r = i;
      c = j;
    }
  }
  if (r < 0) return null;
  const row = rows[r]!;
  if (dir === "left") return c > 0 ? row[c - 1]! : null;
  if (dir === "right") return c < row.length - 1 ? row[c + 1]! : null;
  const next = rows[r + (dir === "up" ? -1 : 1)];
  if (!next || !next.length) return null;
  return next[Math.min(c, next.length - 1)]!;
}

/** A long episode list mounts this many rows at most (design doc §8). Shorter lists mount every row. */
export const LIST_WINDOW = 40;
/** Lists longer than this are windowed. */
export const LIST_WINDOWED_FROM = 30;
/** The window moves once focus is this close to either of its ends (and the list goes on). */
const LIST_EDGE = 8;

/**
 * The half-open range of episode rows to mount, for `focus` in a list of `count`. The window keeps its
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

/** Where episode row `i` starts in its list, and the list's height (rem). */
export function episodeTop(i: number, m: TitleCardMetrics = TITLE_CARD): number {
  return i * (m.episodeH + m.episodeGap);
}
export function episodeListHeight(count: number, m: TitleCardMetrics = TITLE_CARD): number {
  return count > 0 ? count * (m.episodeH + m.episodeGap) - m.episodeGap : 0;
}

/**
 * The title's text size: large for a short title, smaller as it grows, so most titles fit in two lines
 * of the left column (a longer one is cut at two lines).
 */
export function titleSize(title: string): "l" | "m" | "s" {
  const n = title.trim().length;
  return n <= 20 ? "l" : n <= 36 ? "m" : "s";
}

/**
 * The width to ask for the card's picture: the left column at the screen's width, in device pixels,
 * rounded up to a step of the image cache (`lib/artWidth.ts`). 780 px on a 1920×1080 TV.
 */
export function titleCardArtWidth(viewportW: number, dpr: number | undefined, m: TitleCardMetrics = TITLE_CARD): number {
  const ratio = dpr && dpr > 0 && isFinite(dpr) ? dpr : 1;
  return imageStep(m.leftW * (viewportW / TV_VIEW_REM) * ratio, IMAGE_WIDTHS);
}

/** `translate3d` in px, rounded so equal positions compare equal as strings (`lib/glide.ts`). */
export function translatePx(x: number, y: number): string {
  return `translate3d(${Math.round(-x)}px, ${Math.round(-y)}px, 0)`;
}
