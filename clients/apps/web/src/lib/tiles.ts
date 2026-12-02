/**
 * Category tiles (#356, design doc §3.3): how a tile's label is set in its lettering style, and where
 * tiles sit on TV. Pure, so both are unit-tested.
 *
 * The server sends a style key per tile (A109); the client owns the CSS. Two styles set a small second
 * word: `stack` puts the first word small above the rest ("quick / WATCH"), `two` puts a small line under
 * the label ("NEW ON REEL / this month").
 */
import type { FeedTile } from "./feed";

export const TILE_STYLES = ["wide", "cond", "ext", "stack", "script", "two", "italic", "serif", "mono"] as const;
export type TileStyle = (typeof TILE_STYLES)[number];

/** The small line under a `two` tile, for the collections that have one. */
const SUBLINES: Record<string, string> = {
  new: "this month",
};

export interface Lettering {
  style: TileStyle;
  /** The label's big type: one line, or two when one is too wide for the tile (#435). */
  lines: string[];
  /** The small word or line, if the style has one. */
  small?: string;
  /** `stack`: the small word sits above the main one. */
  smallFirst?: boolean;
  /** 0 is the style's own size; 1 to 3 are the smaller `FIT_STEPS` for a word that is still too wide. */
  step: FitStep;
}

export function tileStyle(style: string): TileStyle {
  return (TILE_STYLES as readonly string[]).indexOf(style) >= 0 ? (style as TileStyle) : "wide";
}

/**
 * How labels are fitted to a tile (#435). No DOM measuring: a line's width is estimated from its
 * letters, with a width per style measured once in Chromium from the CSS in `styles/next.css`
 * (`.ftile--*`, with their `scaleX` / `skewX` / `rotate`), and rounded up to the widest real label.
 *
 * Widths are in em of the tile's font size. Every tile is about 10.3 of them wide (TV 10.4 rem at
 * 1 rem, desktop 10 rem at 0.95 rem, phones 7.4 rem at 0.72 rem: 10.28), so one rule serves all three.
 * A word too long even at the smallest step (about 14 capitals in the widest style) is still clipped.
 */
export const TILE_EM = 10.2;
/** The font-size steps, as `.ftile__fit--1` to `--3` set them. */
export const FIT_STEPS = [1, 0.84, 0.7, 0.58] as const;
export type FitStep = 0 | 1 | 2 | 3;

interface Face {
  /** Em per letter unit (`letterUnits`), transforms included. */
  k: number;
  /** The label's padding, both sides together. */
  pad: number;
  upper: boolean;
  /** Every letter is the same width. */
  mono?: boolean;
  /** Em per letter unit of the style's small line. */
  smallK?: number;
}

const FACES: Record<TileStyle, Face> = {
  wide: { k: 0.9, pad: 0.76, upper: true },
  cond: { k: 0.95, pad: 1.01, upper: true },
  ext: { k: 1.17, pad: 1.23, upper: true },
  stack: { k: 1.08, pad: 1.2, upper: true, smallK: 0.65 },
  // Snell Roundhand where there is one, else an italic serif: the wider of the two.
  script: { k: 1.3, pad: 1.35, upper: false },
  two: { k: 0.75, pad: 0.76, upper: true, smallK: 0.68 },
  italic: { k: 1.15, pad: 1.2, upper: true },
  serif: { k: 1.28, pad: 1.08, upper: false },
  mono: { k: 0.77, pad: 0.84, upper: true, mono: true },
};

const NARROW = " iljItfr'.,-:;!|1";
const WIDE = "MWmw";

/** A line's width in letter units: narrow letters count half, M and W more, lower case less. */
export function letterUnits(text: string, mono = false): number {
  if (mono) return text.length;
  let u = 0;
  for (const c of text) {
    if (NARROW.indexOf(c) >= 0) u += 0.5;
    else if (WIDE.indexOf(c) >= 0) u += 1.35;
    else if (c >= "a" && c <= "z") u += 0.8;
    else u += 1;
  }
  return u;
}

/** A line's width in em of the tile, padding included, at the style's own size. */
function lineEm(text: string, f: Face): number {
  return f.k * letterUnits(f.upper ? text.toUpperCase() : text, f.mono) + f.pad;
}

/** The largest size that fits `em` in the tile; the smallest one when none does. */
function stepFor(em: number): FitStep {
  for (let i = 0; i < FIT_STEPS.length; i++) if (em * FIT_STEPS[i]! <= TILE_EM) return i as FitStep;
  return 3;
}

/** Two lines with the longer one as short as possible, split between words; null for one word. */
function twoLines(text: string, f: Face): string[] | null {
  const words = text.split(/\s+/);
  let best: string[] | null = null;
  let bestEm = Infinity;
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const em = Math.max(lineEm(lines[0]!, f), lineEm(lines[1]!, f));
    if (em < bestEm) [best, bestEm] = [lines, em];
  }
  return best;
}

export function lettering(t: FeedTile): Lettering {
  const style = tileStyle(t.style);
  const f = FACES[style];
  const label = t.label.trim().replace(/\s+/g, " ");
  let text = label;
  let small: string | undefined;
  let smallFirst: boolean | undefined;
  if (style === "stack") {
    // The first word small above the rest ("quick / WATCH"); a "&" goes up with it ("war & / POLITICS").
    const m = /^(\S+(?: &)?) (.+)$/.exec(label);
    if (m) [small, text, smallFirst] = [m[1]!.toLowerCase(), m[2]!, true];
  } else if (style === "two") {
    const sub = SUBLINES[t.slug];
    if (sub) small = sub;
    else {
      // No line of its own: the label's last word goes under the rest.
      const sp = label.lastIndexOf(" ");
      if (sp > 0) [text, small] = [label.slice(0, sp), label.slice(sp + 1)];
    }
  }
  const set = (lines: string[]): Lettering => {
    const l: Lettering = { style, lines, step: 0 };
    if (small) l.small = small;
    if (smallFirst) l.smallFirst = true;
    l.step = stepFor(letteringEm(l));
    return l;
  };
  // One line if it fits as well as two would; two lines (#435) when that keeps a larger size.
  const one = set([text]);
  const split = one.step > 0 ? twoLines(text, f) : null;
  const two = split ? set(split) : null;
  return two && two.step < one.step ? two : one;
}

/** The estimated width of a tile's widest line at the style's own size, in em of the tile. */
export function letteringEm(l: Lettering): number {
  const f = FACES[l.style];
  const smallEm = l.small && f.smallK ? f.smallK * letterUnits(l.style === "stack" ? l.small : l.small.toUpperCase()) + f.pad : 0;
  return Math.max(smallEm, ...l.lines.map((line) => lineEm(line, f)));
}

/** Tile sizes on TV, in rem (1920×1080 at 24 px per rem), from the approved mockup. */
export const TILE_METRICS = {
  w: 10.4,
  h: 5.6,
  gap: 0.7,
  /** With a tile before the focused one, this much more of it shows at the left edge. */
  peek: 1.9,
};

/**
 * The tile row's translateX with tile `f` focused: the row slides so the focused tile is in the first
 * slot. The first tile sits at the gutter; after it, a sliver of the previous tile shows (mockup
 * `tv-home-tiles.jpg`).
 */
export function tilesTrackX(f: number, m = TILE_METRICS): number {
  return f <= 0 ? 0 : -f * (m.w + m.gap) + m.peek;
}

/** Tile `i`'s left edge inside the track (the track starts at the gutter). */
export function tileX(i: number, m = TILE_METRICS): number {
  return i * (m.w + m.gap);
}
