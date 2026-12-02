/**
 * Rules of the Home billboard (#171, design doc §3.2), pure so they are unit-tested: which buttons it
 * has, what Play says, which badge chips it shows, and how it rotates (#442: the clock behind the
 * progress bar, holds, and waiting for the next picture).
 */
import { formatLength, progressOf, type FeedBadge, type FeedTitle } from "./feed";
import { SWIPE_MAX_MS, SWIPE_SLOP, type SwipeDir, type SwipeOpts } from "./swipe";

/** Each featured title stays this long, not counting holds (#442; 10 s before). */
export const ROTATE_MS = 6_000;
/** A key press on the billboard (TV remote, desktop keyboard, a click) holds the rotation this long. */
export const KEY_HOLD_MS = 6_000;
/** A touch on the billboard holds it more briefly. */
export const TOUCH_HOLD_MS = 3_000;
/**
 * The next picture loads and decodes behind the shown one; when the bar is full and it isn't ready,
 * the change waits for it, but no longer than this (a picture that never loads mustn't stop the
 * billboard; the title then changes and its picture fades in when it comes, as #171 did).
 */
export const MAX_ART_WAIT_MS = 4_000;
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

/**
 * The rotation clock (#442): how long the shown title has run, not counting holds. One clock drives
 * both the progress bar's fill and the change of title. Pure: the caller passes the time.
 */
export interface Rotation {
  /** Time run as of `at`, in ms. */
  run: number;
  at: number;
  held: boolean;
}

/** A new title starts with an empty bar (also after a change by hand). */
export function startRotation(now: number, held = false): Rotation {
  return { run: 0, at: now, held };
}

/** Time run so far: it stops while held. */
export function rotationRun(r: Rotation, now: number): number {
  return r.held ? r.run : r.run + Math.max(0, now - r.at);
}

/** Hold or resume: the fill stops where it is and later goes on from there. */
export function holdRotation(r: Rotation, held: boolean, now: number): Rotation {
  return held === r.held ? r : { run: rotationRun(r, now), at: now, held };
}

/** How full the bar is, 0 to 1. */
export function rotationFill(r: Rotation, now: number, ms: number = ROTATE_MS): number {
  return Math.min(1, rotationRun(r, now) / ms);
}

/** Time until the bar is full; Infinity while held. */
export function untilFull(r: Rotation, now: number, ms: number = ROTATE_MS): number {
  return r.held ? Infinity : Math.max(0, ms - rotationRun(r, now));
}

/**
 * Whether the next title comes on now: the bar is full and its picture is ready, or the picture has
 * kept it waiting `MAX_ART_WAIT_MS`. Never while held.
 */
export function shouldAdvance(r: Rotation, now: number, artReady: boolean, ms: number = ROTATE_MS): boolean {
  if (r.held) return false;
  const run = rotationRun(r, now);
  return run >= ms && (artReady || run >= ms + MAX_ART_WAIT_MS);
}

/** How long until `shouldAdvance` can turn true with nothing else changing (the picture may come sooner). */
export function advanceDelay(r: Rotation, now: number, ms: number = ROTATE_MS): number {
  if (r.held) return Infinity;
  const run = rotationRun(r, now);
  return run < ms ? ms - run : Math.max(0, ms + MAX_ART_WAIT_MS - run);
}

/** When a hold started by a press ends. */
export function holdEnds(now: number, by: "key" | "touch"): number {
  return now + (by === "touch" ? TOUCH_HOLD_MS : KEY_HOLD_MS);
}

/** The next featured title, wrapping round. */
export function nextFeatured(i: number, count: number): number {
  return count > 0 ? (i + 1) % count : 0;
}

/**
 * The title a swipe or a step by hand lands on: +1 is the next one (a swipe to the left), -1 the
 * previous one, both wrapping round.
 */
export function swipedFeatured(i: number, dir: SwipeDir, count: number): number {
  if (count < 1) return 0;
  return (((i + dir) % count) + count) % count;
}

/** One step along the buttons, without wrapping. */
export function stepAction(i: number, dir: -1 | 1, count: number): number {
  const n = i + dir;
  return n < 0 ? 0 : n >= count ? count - 1 : n;
}
