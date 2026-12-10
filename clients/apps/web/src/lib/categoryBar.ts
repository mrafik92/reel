import type { FeedType } from "../api/feed";
import { categoryPath } from "./typeTabs";

/**
 * The genre bar of a category page (#544): every category tile as a chip, so the viewer switches genre
 * in place instead of going back to Home. Genres keep the tiles' order (the viewer's genres first); the
 * computed collections (#351) follow after a divider.
 */

/** The slugs of the computed collections (`server/crates/api/src/feed/categories.rs`). */
export const COLLECTION_SLUGS = ["quick-watch", "top-rated", "new"];

/** On TV, focus rests this long on a chip before the rows switch to it: no page load per key press. */
export const CATBAR_SETTLE_MS = 600;

export interface BarChip {
  slug: string;
  label: string;
  /** In-app path of the chip's category page, keeping the page's type (a tab's category stays in it). */
  path: string;
  collection: boolean;
}

/**
 * The chips for a page of `type` showing `current`. A category the tiles don't list (a pair or a small
 * genre opened from a row's "See all") still gets its chip, first, once its label is known.
 */
export function barChips(tiles: { slug: string; label: string }[], current: { slug: string; label?: string }, type: FeedType): BarChip[] {
  const chip = (slug: string, label: string): BarChip => ({ slug, label, path: categoryPath(slug, type), collection: COLLECTION_SLUGS.indexOf(slug) >= 0 });
  const seen: Record<string, true> = {};
  const all: BarChip[] = [];
  for (const t of tiles) {
    if (seen[t.slug]) continue;
    seen[t.slug] = true;
    all.push(chip(t.slug, t.label));
  }
  // No tiles (still loading, or none for this source): no bar, the page keeps its plain title.
  if (!all.length) return [];
  const genres = all.filter((c) => !c.collection);
  const collections = all.filter((c) => c.collection);
  if (!seen[current.slug] && current.label) {
    const c = chip(current.slug, current.label);
    (c.collection ? collections : genres).unshift(c);
  }
  return genres.concat(collections);
}
