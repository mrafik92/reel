import { describe, expect, test } from "bun:test";
import {
  advanceDelay,
  BILLBOARD_SWIPE,
  billboardActions,
  billboardChips,
  holdEnds,
  holdRotation,
  KEY_HOLD_MS,
  MAX_ART_WAIT_MS,
  MAX_PHONE_CHIPS,
  nextFeatured,
  ROTATE_MS,
  rotationFill,
  shouldAdvance,
  startRotation,
  stepAction,
  swipedFeatured,
  TOUCH_HOLD_MS,
  untilFull,
} from "../src/lib/billboard";
import { createSwipe } from "../src/lib/swipe";
import type { FeedTitle } from "../src/lib/feed";

const film: FeedTitle = {
  key: "movie:tmdb:1", source: "library", item_id: 100, kind: "movie", title: "The Lantern Coast", year: 2025, genres: ["Drama"],
  runtime_s: 7680, badges: [], href: "/item/100", play_href: "/play/100",
};

describe("billboard buttons (design doc §3.2)", () => {
  test("Play, More info, My List", () => {
    expect(billboardActions(film).map((a) => [a.id, a.label, a.href])).toEqual([
      ["play", "Play", "/play/100"],
      ["info", "More info", "/item/100"],
      ["list", "My List", undefined],
    ]);
  });

  test("a title in progress resumes, with the time left", () => {
    const [play] = billboardActions({ ...film, progress: 0.4, remaining_s: 4560, play_href: "/play/100?t=3120" });
    expect(play).toEqual({ id: "play", label: "Resume", sub: "1h 16m left", href: "/play/100?t=3120" });
  });

  test("Left / Right stop at the ends", () => {
    expect(stepAction(0, -1, 3)).toBe(0);
    expect(stepAction(0, 1, 3)).toBe(1);
    expect(stepAction(2, 1, 3)).toBe(2);
  });
});

describe("chips and rotation", () => {
  test("at most three chips, in the feed's order", () => {
    const badges = [
      { kind: "rank" as const, label: "#2 in Movies" }, { kind: "new" as const, label: "Recently added" },
      { kind: "because" as const, label: "Because you watched Meridian" }, { kind: "new_episodes" as const, label: "New episodes" },
    ];
    expect(billboardChips({ ...film, badges }).map((b) => b.kind)).toEqual(["rank", "new", "because"]);
  });

  test("phones show at most two (#359)", () => {
    const badges = [
      { kind: "rank" as const, label: "#2 in Movies" }, { kind: "new" as const, label: "Recently added" },
      { kind: "because" as const, label: "Because you watched Meridian" },
    ];
    expect(billboardChips({ ...film, badges }, MAX_PHONE_CHIPS).map((b) => b.kind)).toEqual(["rank", "new"]);
    expect(billboardChips({ ...film, badges: badges.slice(0, 1) }, MAX_PHONE_CHIPS)).toHaveLength(1);
  });

  test("rotation wraps round", () => {
    expect(nextFeatured(0, 5)).toBe(1);
    expect(nextFeatured(4, 5)).toBe(0);
    expect(nextFeatured(0, 0)).toBe(0);
  });
});

describe("rotation clock (#442)", () => {
  test("6 s per title, faster than #171's 10 s", () => {
    expect(ROTATE_MS).toBe(6000);
  });

  test("the bar fills over the time to the next title, and the change comes when it is full", () => {
    const r = startRotation(1000);
    expect(rotationFill(r, 1000)).toBe(0);
    expect(rotationFill(r, 4000)).toBeCloseTo(0.5);
    expect(untilFull(r, 4000)).toBe(3000);
    expect(shouldAdvance(r, 6999, true)).toBe(false);
    expect(shouldAdvance(r, 7000, true)).toBe(true);
    expect(rotationFill(r, 20_000)).toBe(1);
  });

  test("held, the fill stops where it is; resumed, it goes on from there", () => {
    let r = startRotation(0);
    r = holdRotation(r, true, 2000);
    expect(rotationFill(r, 2000)).toBeCloseTo(1 / 3);
    // Ten seconds of holding change nothing.
    expect(rotationFill(r, 12_000)).toBeCloseTo(1 / 3);
    expect(untilFull(r, 12_000)).toBe(Infinity);
    expect(shouldAdvance(r, 12_000, true)).toBe(false);
    expect(advanceDelay(r, 12_000)).toBe(Infinity);
    r = holdRotation(r, false, 12_000);
    expect(rotationFill(r, 12_000)).toBeCloseTo(1 / 3);
    expect(untilFull(r, 12_000)).toBe(4000);
    expect(shouldAdvance(r, 16_000, true)).toBe(true);
    // Holding twice, or resuming twice, is the same as once.
    expect(holdRotation(r, false, 13_000)).toBe(r);
  });

  test("a title starting while held starts with an empty bar that waits", () => {
    const r = startRotation(500, true);
    expect(rotationFill(r, 60_000)).toBe(0);
    expect(shouldAdvance(r, 60_000, true)).toBe(false);
  });

  test("a full bar waits for the next picture, but not for ever", () => {
    const r = startRotation(0);
    expect(shouldAdvance(r, 6000, false)).toBe(false);
    expect(rotationFill(r, 7000)).toBe(1);
    expect(advanceDelay(r, 7000)).toBe(MAX_ART_WAIT_MS - 1000);
    expect(shouldAdvance(r, 7000, true)).toBe(true);
    expect(shouldAdvance(r, 6000 + MAX_ART_WAIT_MS, false)).toBe(true);
    expect(advanceDelay(r, 1000)).toBe(5000);
  });

  test("after the last title comes the first; by hand it goes both ways", () => {
    expect(nextFeatured(4, 5)).toBe(0);
    expect(swipedFeatured(0, -1, 5)).toBe(4);
    expect(swipedFeatured(4, 1, 5)).toBe(0);
    expect(swipedFeatured(2, -1, 5)).toBe(1);
    expect(swipedFeatured(0, 1, 1)).toBe(0);
  });

  test("a key press holds about one interval, a touch more briefly", () => {
    expect(holdEnds(100, "key")).toBe(100 + KEY_HOLD_MS);
    expect(holdEnds(100, "touch")).toBe(100 + TOUCH_HOLD_MS);
    expect(KEY_HOLD_MS).toBe(ROTATE_MS);
    expect(TOUCH_HOLD_MS).toBeLessThan(KEY_HOLD_MS);
  });
});

describe("phone swipe (#359)", () => {
  const pt = (x: number, y: number) => ({ identifier: 0, clientX: x, clientY: y });
  const gesture = (x0: number, y0: number, x1: number, y1: number, ms = 200) => {
    const s = createSwipe(BILLBOARD_SWIPE);
    s.start([pt(x0, y0)], 0);
    s.move([pt((x0 + x1) / 2, (y0 + y1) / 2)]);
    return s.end([pt(x1, y1)], 0, ms);
  };

  test("left is the next title, right the previous one, both wrapping", () => {
    expect(swipedFeatured(0, gesture(300, 200, 120, 210), 5)).toBe(1);
    expect(swipedFeatured(0, gesture(120, 200, 300, 190), 5)).toBe(4);
    expect(swipedFeatured(4, 1, 5)).toBe(0);
    expect(swipedFeatured(2, 0, 5)).toBe(2);
    expect(swipedFeatured(0, -1, 0)).toBe(0);
  });

  test("a page scroll, a tap or a short nudge doesn't change the title", () => {
    expect(gesture(200, 500, 215, 200)).toBe(0);
    expect(gesture(200, 300, 202, 301, 80)).toBe(0);
    expect(gesture(200, 300, 170, 302)).toBe(0);
  });

  test("a scroll that turns sideways stays a scroll", () => {
    const s = createSwipe(BILLBOARD_SWIPE);
    s.start([pt(200, 500)], 0);
    s.move([pt(204, 470)]);
    expect(s.active()).toBe(false);
    s.move([pt(60, 460)]);
    expect(s.end([pt(40, 460)], 0, 300)).toBe(0);
  });
});
