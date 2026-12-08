import { describe, expect, test } from "bun:test";
import { REVEAL_MIN, REVEAL_STEP, revealUp, showsFromTop } from "../src/navScroll";

const VH = 1080;

describe("revealUp (#454): Up with no focus stop above scrolls the page first", () => {
  test("at the top of the page there is nothing to reveal: Up goes on to the top bar", () => {
    expect(revealUp(0, VH)).toBe(0);
  });

  test("a sliver isn't worth a key press of its own", () => {
    expect(revealUp(VH * REVEAL_MIN - 1, VH)).toBe(0);
  });

  test("a long way down, one press scrolls one step", () => {
    expect(revealUp(2000, VH)).toBe(Math.round(VH * REVEAL_STEP));
  });

  test("near the top, one press goes all the way rather than leave a sliver", () => {
    expect(revealUp(400, VH)).toBe(400);
    expect(revealUp(VH * REVEAL_STEP + 20, VH)).toBe(VH * REVEAL_STEP + 20);
  });

  test("repeated presses always end at the top", () => {
    let y = 1730;
    let presses = 0;
    for (;;) {
      const dy = revealUp(y, VH);
      if (!dy) break;
      y -= dy;
      presses++;
    }
    expect(y).toBe(0);
    // 1730 → 1190 → 650 → 110 → 0
    expect(presses).toBe(4);
  });

  test("nonsense input scrolls nothing", () => {
    expect(revealUp(-5, VH)).toBe(0);
    expect(revealUp(300, 0)).toBe(0);
    expect(revealUp(NaN, VH)).toBe(0);
  });
});

describe("showsFromTop (#454): a stop on the first screen shows the page from its top", () => {
  test("a button that fits on the first screen", () => {
    expect(showsFromTop(700, VH, 160)).toBe(true);
    expect(showsFromTop(920, VH, 160)).toBe(true);
  });

  test("a button below the first screen doesn't", () => {
    expect(showsFromTop(921, VH, 160)).toBe(false);
    expect(showsFromTop(2400, VH, 160)).toBe(false);
  });

  test("no viewport, no jump", () => {
    expect(showsFromTop(10, 0, 0)).toBe(false);
  });
});
