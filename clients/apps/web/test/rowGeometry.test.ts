import { describe, expect, test } from "bun:test";
import {
  TV_METRICS, cardLocalX, cardWindow, cardX, clampIndex, createStepLimiter, pageY, recallIndex, rowHeight,
  step, stopLocalY, stopOffsets, stopWindow, stopY, trackX, translate,
  type StopKind, type TvRowMetrics,
} from "../src/lib/rowGeometry";

// 1920×1080 TV: 24 px per rem, so the screen is 80 × 45 rem and the stage under the 4.25 rem bar is 40.75.
// TV_METRICS has the landscape focus card and its detail slot (#355); M is the same page with a
// poster-wide first slot and no detail slot, to check the formulas both ways.
const WIDE: TvRowMetrics = TV_METRICS;
const M: TvRowMetrics = { ...TV_METRICS, cardW: TV_METRICS.posterW, detailH: 0 };
const VIEW_W = 80;
const VIEW_H = 45 - 4.25;
const ROWS: StopKind[] = ["row", "row", "row", "row", "row", "row"];

describe("cards in a row (cardX)", () => {
  test("the focused title is in the first slot, at the gutter", () => {
    for (const f of [0, 1, 7]) {
      expect(cardX(f, f, M, true)).toBe(M.gutter);
      expect(cardX(f, f, WIDE, true)).toBe(WIDE.gutter);
    }
  });

  test("the previous card's sliver shows at the left edge, and older cards are off screen", () => {
    const prev = cardX(2, 3, M, true);
    expect(prev + M.posterW).toBeCloseTo(M.gutter - M.gap + M.peek); // its right edge
    expect(prev + M.posterW).toBeGreaterThan(0);
    expect(cardX(1, 3, M, true) + M.posterW).toBeLessThan(0);
  });

  test("cards after the first slot follow it, one pitch apart", () => {
    expect(cardX(4, 3, M, true)).toBe(M.gutter + M.posterW + M.gap);
    expect(cardX(5, 3, M, true) - cardX(4, 3, M, true)).toBe(M.posterW + M.gap);
    // The landscape card is wider; the next poster starts after it (mockup: x ≈ 852 px of 1920).
    expect(cardX(4, 3, WIDE, true)).toBe(WIDE.gutter + WIDE.cardW + WIDE.gap);
    expect(cardX(4, 3, WIDE, true) * 24).toBe(852);
  });

  test("a row without the focus card is plain posters", () => {
    for (let i = 3; i < 9; i++) expect(cardX(i, 3, WIDE, false)).toBe(WIDE.gutter + (i - 3) * (WIDE.posterW + WIDE.gap));
  });

  test("Right slides every card one pitch left; the first slot doesn't move", () => {
    for (let i = 0; i < 12; i++) {
      if (i === 3 || i === 4) continue; // the cards entering and leaving the first slot
      expect(cardX(i, 4, M, true) - cardX(i, 3, M, true)).toBeCloseTo(-(M.posterW + M.gap));
    }
    expect(cardX(4, 4, WIDE, true)).toBe(cardX(3, 3, WIDE, true));
  });

  test("track plus local offset is the card's position", () => {
    for (const m of [M, WIDE])
      for (let f = 0; f < 6; f++)
        for (let i = 0; i < 12; i++) expect(trackX(f, m) + cardLocalX(i, f, m, true)).toBeCloseTo(cardX(i, f, m, true));
  });

  test("a step moves the track and at most the two cards beside the first slot", () => {
    for (const m of [M, WIDE])
      for (let f = 0; f < 8; f++) {
        const moved: number[] = [];
        for (let i = 0; i < 14; i++) if (cardLocalX(i, f, m, true) !== cardLocalX(i, f + 1, m, true)) moved.push(i);
        expect(moved.every((i) => i === f || i === f + 1)).toBe(true);
      }
  });
});

describe("which cards are mounted", () => {
  test("about ten cards around the first slot, enough to fill the screen", () => {
    const [lo, hi] = cardWindow(10, 40, M, VIEW_W, true);
    expect(lo).toBe(8);
    expect(hi - lo).toBeLessThanOrEqual(11);
    // The last mounted card starts past the right edge, so the screen is always full.
    expect(cardX(hi - 1, 10, M, true)).toBeGreaterThanOrEqual(VIEW_W);
    const wide = cardWindow(10, 40, WIDE, VIEW_W, true);
    expect(cardX(wide[1] - 1, 10, WIDE, true)).toBeGreaterThanOrEqual(VIEW_W);
    expect(wide[1] - wide[0]).toBeLessThanOrEqual(9);
  });

  test("clamped to the row at both ends", () => {
    expect(cardWindow(0, 40, M, VIEW_W, true)[0]).toBe(0);
    expect(cardWindow(39, 40, M, VIEW_W, true)).toEqual([37, 40]);
    expect(cardWindow(0, 3, M, VIEW_W, true)).toEqual([0, 3]);
    expect(cardWindow(0, 0, M, VIEW_W, true)).toEqual([0, 0]);
  });
});

describe("rows on the page (rowY)", () => {
  test("the focused row sits at its anchor under the top bar", () => {
    for (let f = 0; f < ROWS.length; f++) expect(stopY(ROWS, f, f, M, true)).toBeCloseTo(M.anchor.row);
  });

  test("the row below peeks in under the detail slot", () => {
    const next = stopY(ROWS, 3, 2, WIDE, true);
    expect(next).toBeCloseTo(WIDE.anchor.row + rowHeight(WIDE) + WIDE.detailH);
    // Its title and the tops of its posters are on screen, the rest is below it.
    expect(next + WIDE.head).toBeLessThan(VIEW_H);
    expect(next + WIDE.head + WIDE.posterH).toBeGreaterThan(VIEW_H);
    // Mockup: the next row's title at y ≈ 857 px (4.25 rem bar + stage offset).
    expect(Math.round((next + 4.25) * 24)).toBe(857);
  });

  test("rows above the focused one have left the screen", () => {
    expect(stopY(ROWS, 1, 2, WIDE, true) + rowHeight(WIDE)).toBeLessThanOrEqual(WIDE.anchor.row + 1e-9);
  });

  test("with focus in the top bar the detail slot closes and the next row moves up", () => {
    expect(stopY(ROWS, 3, 2, WIDE, false)).toBeCloseTo(WIDE.anchor.row + rowHeight(WIDE));
    expect(stopY(ROWS, 2, 2, WIDE, false)).toBeCloseTo(WIDE.anchor.row);
  });

  test("page plus local offset is the row's position, and a snap moves one row on its own", () => {
    for (let f = 0; f < ROWS.length - 1; f++) {
      for (let s = 0; s < ROWS.length; s++)
        expect(pageY(ROWS, f, WIDE) + stopLocalY(ROWS, s, f, WIDE, true)).toBeCloseTo(stopY(ROWS, s, f, WIDE, true));
      const moved = ROWS.map((_, s) => s).filter((s) => stopLocalY(ROWS, s, f, WIDE, true) !== stopLocalY(ROWS, s, f + 1, WIDE, true));
      expect(moved).toEqual([f + 1]);
    }
  });

  test("billboard and tiles stops: each lands on its own anchor, then the rows", () => {
    const kinds: StopKind[] = ["billboard", "tiles", "row", "row"];
    expect(stopOffsets(kinds, M)).toEqual([0, M.height.billboard, M.height.billboard + M.height.tiles, M.height.billboard + M.height.tiles + rowHeight(M)]);
    expect(stopY(kinds, 0, 0, M, true)).toBeCloseTo(M.anchor.billboard);
    expect(stopY(kinds, 1, 1, M, true)).toBeCloseTo(M.anchor.tiles);
    // Tiles focused: the first row follows right under them.
    expect(stopY(kinds, 2, 1, M, true)).toBeCloseTo(M.anchor.tiles + M.height.tiles);
    expect(stopY(kinds, 2, 2, M, true)).toBeCloseTo(M.anchor.row);
    // The billboard and tiles are off screen once a row is focused.
    expect(stopY(kinds, 1, 2, M, true) + M.height.tiles).toBeLessThanOrEqual(M.anchor.row + 1e-9);
  });
});

describe("which rows are mounted", () => {
  test("at most three: the one above, the focused one, the one peeking in", () => {
    for (const m of [M, WIDE])
      for (let f = 0; f < ROWS.length; f++) {
        const [lo, hi] = stopWindow(ROWS, f, m, VIEW_H, true);
        expect(lo).toBe(Math.max(0, f - 1));
        expect(hi).toBe(Math.min(ROWS.length - 1, f + 1));
      }
  });

  test("the billboard view mounts what reaches into the screen", () => {
    const kinds: StopKind[] = ["billboard", "tiles", "row", "row", "row"];
    expect(stopWindow(kinds, 0, M, VIEW_H, true)).toEqual([0, 2]);
    expect(stopWindow([], 0, M, VIEW_H, true)).toEqual([0, -1]);
  });
});

describe("row memory and steps", () => {
  test("a row comes back on the title it was left on, clamped to its length now", () => {
    const mem = new Map([["cw", 5], ["new", 2]]);
    expect(recallIndex(mem, "cw", 10)).toBe(5);
    expect(recallIndex(mem, "cw", 4)).toBe(3);
    expect(recallIndex(mem, "other", 10)).toBe(0);
    expect(recallIndex(mem, "new", 0)).toBe(0);
  });

  test("no wrap-around", () => {
    expect(step(0, -1, 5)).toBeNull();
    expect(step(4, 1, 5)).toBeNull();
    expect(step(2, 1, 5)).toBe(3);
    expect(clampIndex(-3, 5)).toBe(0);
    expect(clampIndex(9, 5)).toBe(4);
  });
});

describe("held arrow", () => {
  test("fresh presses always step; repeats at most one step per 120 ms", () => {
    const ok = createStepLimiter();
    expect(ok(0, false)).toBe(true);
    expect(ok(50, true)).toBe(false);
    expect(ok(100, true)).toBe(false);
    expect(ok(120, true)).toBe(true);
    expect(ok(130, false)).toBe(true);
    expect(ok(200, true)).toBe(false);
    expect(ok(250, true)).toBe(true);
  });

  test("a TV repeating every 40 ms for 3 s makes at most 25 steps", () => {
    const ok = createStepLimiter();
    let steps = 0;
    for (let t = 0; t <= 3000; t += 40) if (ok(t, t > 0)) steps++;
    expect(steps).toBeLessThanOrEqual(26);
    expect(steps).toBeGreaterThanOrEqual(20);
  });
});

test("transforms are rem and rounded", () => {
  expect(translate(1 / 3, -2)).toBe("translate3d(0.333rem, -2rem, 0)");
});
