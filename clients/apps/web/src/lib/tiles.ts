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
  main: string;
  /** The small word or line, if the style has one. */
  small?: string;
  /** `stack`: the small word sits above the main one. */
  smallFirst?: boolean;
}

export function tileStyle(style: string): TileStyle {
  return (TILE_STYLES as readonly string[]).indexOf(style) >= 0 ? (style as TileStyle) : "wide";
}

export function lettering(t: FeedTile): Lettering {
  const style = tileStyle(t.style);
  const label = t.label.trim();
  if (style === "stack") {
    const sp = label.indexOf(" ");
    return sp > 0 ? { style, main: label.slice(sp + 1), small: label.slice(0, sp).toLowerCase(), smallFirst: true } : { style, main: label };
  }
  if (style === "two") {
    const sub = SUBLINES[t.slug];
    if (sub) return { style, main: label, small: sub };
    // No line of its own: the label's last word goes under the rest.
    const sp = label.lastIndexOf(" ");
    return sp > 0 ? { style, main: label.slice(0, sp), small: label.slice(sp + 1) } : { style, main: label };
  }
  return { style, main: label };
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
