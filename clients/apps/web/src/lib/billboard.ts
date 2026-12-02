/**
 * Rules of the Home billboard (#171, design doc §3.2), pure so they are unit-tested: which buttons it
 * has, what Play says, which badge chips it shows, and how it rotates.
 */
import { formatLength, progressOf, type FeedBadge, type FeedTitle } from "./feed";
import { SWIPE_MAX_MS, SWIPE_SLOP, type SwipeDir, type SwipeOpts } from "./swipe";

/** The billboard advances this often while it isn't focused or hovered. */
export const ROTATE_MS = 10_000;
/** At most this many featured titles rotate (the feed sends up to five). */
export const MAX_BILLBOARD = 5;
/** At most this many badge chips, bottom-right. */
export const MAX_CHIPS = 3;
/** Phones (#359): at most two chips, centred under the metadata line. */
export const MAX_PHONE_CHIPS = 2;

/**
 * Phones (#359): a sideways swipe on the billboard changes the title. Shorter than Live TV's channel
 * swipe (the card is narrower than the screen is tall) and less strict about the angle; the page's
 * vertical scroll still wins when the finger goes up or down first.
 */
export const BILLBOARD_SWIPE: SwipeOpts = { axis: "x", min: 40, ratio: 1.5, maxMs: SWIPE_MAX_MS, slop: SWIPE_SLOP };

export type BillboardActionId = "play" | "info" | "list";

export interface BillboardAction {
  id: BillboardActionId;
  label: string;
  /** "1h 16m left" next to Resume. */
  sub?: string;
  /** Where Play and More info go; My List toggles in place. */
  href?: string;
}

/**
 * Play (or Resume with the time left, when the title is in progress), More info, My List. Left / Right
 * move along them on TV.
 */
export function billboardActions(t: FeedTitle): BillboardAction[] {
  const resume = progressOf(t) > 0;
  const left = resume ? formatLength(t.remaining_s) : "";
  return [
    { id: "play", label: resume ? "Resume" : "Play", sub: left ? `${left} left` : undefined, href: t.play_href },
    // More info opens the title (the details pop-over of #173 takes over such navigations).
    { id: "info", label: "More info", href: t.href },
    { id: "list", label: "My List" },
  ];
}

/** The chips: the feed's badges in its order (§7.4), at most three (two on phones). */
export function billboardChips(t: FeedTitle, max: number = MAX_CHIPS): FeedBadge[] {
  return t.badges.slice(0, max);
}

/** The next featured title, wrapping round. */
export function nextFeatured(i: number, count: number): number {
  return count > 0 ? (i + 1) % count : 0;
}

/** The title a swipe lands on: left is the next one, right the previous one, both wrapping round. */
export function swipedFeatured(i: number, dir: SwipeDir, count: number): number {
  if (count < 1) return 0;
  return (((i + dir) % count) + count) % count;
}

/** One step along the buttons, without wrapping. */
export function stepAction(i: number, dir: -1 | 1, count: number): number {
  const n = i + dir;
  return n < 0 ? 0 : n >= count ? count - 1 : n;
}
