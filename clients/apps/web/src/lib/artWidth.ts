/**
 * Which image width to ask the server for (#416), pure so it is unit-tested. The image cache makes a
 * few fixed widths; the client takes the smallest one that covers the picture as it is drawn, in device
 * pixels. Nothing here asks for the original file: originals are multi-megabyte, and on a TV that is a
 * slow download and a large decode for no visible gain.
 */
import { TV_METRICS, type TvRowMetrics } from "./rowGeometry";

/** The widths the server's image cache makes (`reel_metadata::images::WIDTHS`), smallest first. */
export const IMAGE_WIDTHS: readonly number[] = [92, 185, 342, 500, 780, 1280, 1920];

/** A TV screen is this many rem wide: `html.tv` sets 1.25vw per rem (24 px at 1920). */
export const TV_VIEW_REM = 80;

/** Backdrops are 16:9. */
const BACKDROP_RATIO = 16 / 9;

/** The smallest allowed width of at least `px`; the largest when none is that wide. */
export function imageStep(px: number, steps: readonly number[] = IMAGE_WIDTHS): number {
  for (const s of steps) if (s >= px) return s;
  return steps[steps.length - 1]!;
}

/** How wide a picture of `ratio` (width / height) is drawn with `object-fit: cover` in a box. */
export function coverWidth(boxW: number, boxH: number, ratio = BACKDROP_RATIO): number {
  return Math.max(boxW, boxH * ratio);
}

/** `devicePixelRatio`, or 1 when a browser reports nothing usable. */
function ratioOf(dpr: number | undefined): number {
  return dpr && dpr > 0 && isFinite(dpr) ? dpr : 1;
}

/**
 * The billboard's width on a TV in device pixels, from the layout rather than the DOM: the card runs
 * from gutter to gutter (`TV_METRICS.gutter` on each side) and is wider than 16:9 (74 × 30 rem), so
 * the picture is drawn at the card's width. 1776 px on a 1920×1080 screen.
 */
export function tvBillboardPx(viewportW: number, dpr: number | undefined, m: TvRowMetrics = TV_METRICS): number {
  const remPx = viewportW / TV_VIEW_REM;
  return (TV_VIEW_REM - 2 * m.gutter) * remPx * ratioOf(dpr);
}

/** A picture's box on screen in CSS pixels; 0 × 0 before it is laid out. */
export interface ArtBox {
  boxW: number;
  boxH: number;
  /** The window's width, used while the box isn't laid out yet. */
  viewportW: number;
  dpr?: number;
}

/**
 * The width to ask for a 16:9 backdrop drawn with `object-fit: cover` in a box: one of
 * `IMAGE_WIDTHS`, never the original. Used by every picture whose size is set by CSS rather than by
 * a known layout, such as the title card (#429), so the step follows the layout when it changes.
 */
export function coverArtWidth(b: ArtBox): number {
  // Not laid out yet: assume the window's width.
  const css = b.boxW > 0 ? coverWidth(b.boxW, b.boxH) : b.viewportW;
  return imageStep(css * ratioOf(b.dpr));
}

export type BillboardBox =
  | { tv: true; viewportW: number; dpr?: number }
  /** Desktop and phones: the card's size in CSS pixels; 0 × 0 before it is laid out. */
  | { tv: false; boxW: number; boxH: number; viewportW: number; dpr?: number };

/** The width to ask for the billboard's backdrop: one of `IMAGE_WIDTHS`, never the original. */
export function billboardArtWidth(b: BillboardBox): number {
  if (b.tv) return imageStep(tvBillboardPx(b.viewportW, b.dpr));
  // Not laid out yet, the window's width: the card is nearly that wide.
  return coverArtWidth(b);
}
