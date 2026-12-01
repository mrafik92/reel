/**
 * Geometry of the TV row engine (#354, design doc §4). Pure: no DOM, no Solid, so every position is
 * unit-tested and nothing is measured while focus moves. All values are rem; the engine applies them
 * with `transform: translate3d(…rem, …rem, 0)`.
 *
 * Vertical: a page is a list of **stops** (billboard, tiles, row, row, …). Up / Down move one stop and
 * the focused stop snaps to its anchor under the top bar. Horizontal: in a row focus never moves
 * across the screen. The focused title is always in the first slot and the row slides under it.
 *
 * Both axes are split into one shared transform plus a per-element offset, so a step animates two or
 * three elements instead of every card: the page (or a row's track) moves as a whole, and only the
 * one or two elements whose offset changes (the card or row crossing the focus) move on their own.
 */

export type StopKind = "billboard" | "tiles" | "row";

export interface TvRowMetrics {
  /** Side margin; the first slot starts here. */
  gutter: number;
  posterW: number;
  posterH: number;
  /** Space between two cards. */
  gap: number;
  /** Width of the focused (first) slot: the poster's width, or the landscape focus card's (#355). */
  cardW: number;
  /** How much further the previous card shows at the left edge, beyond `gutter − gap`. */
  peek: number;
  /** Row title plus the space between it and the posters. */
  head: number;
  /** Space between the bottom of a row's posters and the next row's title. */
  rowGap: number;
  /** The fixed-height detail slot under the focused row (#355); 0 when there is none. */
  detailH: number;
  /** Where the focused stop's top edge sits, from the top of the stage (the bottom of the top bar). */
  anchor: Record<StopKind, number>;
  /** Heights of the stops that aren't rows, each with the space below it. */
  height: Record<Exclude<StopKind, "row">, number>;
}

/**
 * 1920×1080 at 24 px per rem (`html.tv`), from the approved mockups: the landscape focus card is the
 * posters' height at 16:9 (#355), and its detail slot sits under the row.
 */
export const TV_METRICS: TvRowMetrics = {
  gutter: 3,
  posterW: 12,
  posterH: 18,
  gap: 0.5,
  cardW: 32,
  peek: 0,
  head: 2.05,
  rowGap: 1.4,
  detailH: 8.6,
  anchor: { billboard: 0.35, tiles: 1, row: 1.4 },
  height: { billboard: 31.2, tiles: 6.6 },
};

/** Horizontal distance from one poster to the next. */
export function pitch(m: TvRowMetrics): number {
  return m.posterW + m.gap;
}

export function rowHeight(m: TvRowMetrics): number {
  return m.head + m.posterH + m.rowGap;
}

export function stopHeight(kind: StopKind, m: TvRowMetrics): number {
  return kind === "row" ? rowHeight(m) : m.height[kind];
}

/** Top of every stop in page coordinates, with nothing expanded. */
export function stopOffsets(kinds: readonly StopKind[], m: TvRowMetrics): number[] {
  const out: number[] = [];
  let y = 0;
  for (const k of kinds) {
    out.push(y);
    y += stopHeight(k, m);
  }
  return out;
}

/** The page's own translateY: the focused stop `f` lands on its anchor. */
export function pageY(kinds: readonly StopKind[], f: number, m: TvRowMetrics): number {
  if (!kinds.length) return 0;
  const k = clampIndex(f, kinds.length);
  return m.anchor[kinds[k]!] - stopOffsets(kinds, m)[k]!;
}

/**
 * A stop's offset inside the page. `expanded`: the focused row shows its detail slot (focus is in the
 * page, not in the top bar), which pushes every stop after it down.
 */
export function stopLocalY(kinds: readonly StopKind[], s: number, f: number, m: TvRowMetrics, expanded: boolean): number {
  const off = stopOffsets(kinds, m)[s] ?? 0;
  return off + (expanded && kinds[f] === "row" && s > f ? m.detailH : 0);
}

/** Where stop `s` is on screen, from the top of the stage (design doc §4 `rowY`). */
export function stopY(kinds: readonly StopKind[], s: number, f: number, m: TvRowMetrics, expanded: boolean): number {
  return pageY(kinds, f, m) + stopLocalY(kinds, s, f, m, expanded);
}

/**
 * Where card `i` of a row is when title `f` is in the first slot (design doc §4 `cardX`). `expanded`:
 * the first slot is the focus card's width; otherwise every slot is a poster.
 */
export function cardX(i: number, f: number, m: TvRowMetrics, expanded: boolean): number {
  const p = pitch(m);
  if (i < f) return m.gutter - (f - i) * p + m.peek;
  if (i === f) return m.gutter;
  const first = expanded ? m.cardW : m.posterW;
  return m.gutter + first + m.gap + (i - f - 1) * p;
}

/** The row track's translateX for title `f` in the first slot. */
export function trackX(f: number, m: TvRowMetrics): number {
  return -f * pitch(m);
}

/** Card `i`'s offset inside its track: changes only for the cards next to the first slot. */
export function cardLocalX(i: number, f: number, m: TvRowMetrics, expanded: boolean): number {
  return cardX(i, f, m, expanded) - trackX(f, m);
}

/** Half-open range of card indices to mount: two behind the first slot, and enough to fill the width. */
export function cardWindow(f: number, count: number, m: TvRowMetrics, viewW: number, expanded: boolean): [number, number] {
  if (count <= 0) return [0, 0];
  const k = clampIndex(f, count);
  const first = expanded ? m.cardW : m.posterW;
  const after = Math.max(0, Math.ceil((viewW - m.gutter - first - m.gap) / pitch(m)));
  // One more on the right, so a step never shows an empty slot sliding in.
  return [Math.max(0, k - 2), Math.min(count, k + 2 + after)];
}

/**
 * Inclusive range of stops to mount: the one above the focused stop (so Up slides it in) and every
 * stop that reaches into the stage below it. With rows that is at most three.
 */
export function stopWindow(kinds: readonly StopKind[], f: number, m: TvRowMetrics, viewH: number, expanded: boolean): [number, number] {
  if (!kinds.length) return [0, -1];
  const k = clampIndex(f, kinds.length);
  let hi = k;
  while (hi + 1 < kinds.length && stopY(kinds, hi + 1, k, m, expanded) < viewH) hi++;
  return [Math.max(0, k - 1), hi];
}

export function clampIndex(i: number, count: number): number {
  if (count <= 0) return 0;
  return i < 0 ? 0 : i >= count ? count - 1 : Math.floor(i);
}

/** The title a row was left on, still valid for the row as it is now. */
export function recallIndex(memory: ReadonlyMap<string, number>, rowId: string, count: number): number {
  return clampIndex(memory.get(rowId) ?? 0, count);
}

/** One step along a list without wrapping; `null` at either end. */
export function step(i: number, delta: -1 | 1, count: number): number | null {
  const n = i + delta;
  return n < 0 || n >= count ? null : n;
}

/** A held arrow moves at most one step per this many milliseconds. */
export const HELD_STEP_MS = 120;

/**
 * Rate limit for auto-repeated arrow presses. A fresh press always moves; a repeat moves only when the
 * last step was at least `ms` ago, so a TV that repeats every 50 ms doesn't queue up motion.
 */
export function createStepLimiter(ms = HELD_STEP_MS): (now: number, repeat: boolean) => boolean {
  let last = -Infinity;
  return (now, repeat) => {
    if (repeat && now - last < ms) return false;
    last = now;
    return true;
  };
}

/** `translate3d(…rem, …rem, 0)`, rounded so equal positions compare equal as strings. */
export function translate(x: number, y: number): string {
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return `translate3d(${r(x)}rem, ${r(y)}rem, 0)`;
}
