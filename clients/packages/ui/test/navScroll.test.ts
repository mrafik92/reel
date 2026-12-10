import { describe, expect, test } from "bun:test";
import { anchorScrollTop, REVEAL_MIN, REVEAL_STEP, revealUp, showsFromTop } from "../src/navScroll";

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

describe("anchorScrollTop (#541): a tall anchor still keeps focus on screen", () => {
  const REST = VH * 0.3;
  const M = 160;

  test("a row that fits rests its anchor at the usual height", () => {
    // Anchor 200 px down the screen, page at 0: the anchor moves up to 30vh.
    const y = anchorScrollTop(0, VH, { top: 600, bottom: 900 }, { top: 640, bottom: 880 }, REST, M);
    expect(y).toBe(600 - REST);
  });

  test("never scrolls above the top of the page", () => {
    expect(anchorScrollTop(0, VH, { top: 100, bottom: 400 }, { top: 120, bottom: 380 }, REST, M)).toBe(0);
  });

  test("a tile further down a tall grid is brought in from the bottom (person filmography)", () => {
    // Anchor already resting at 30vh; the focused tile is the third row, below the screen.
    const el = { top: 1100, bottom: 1410 };
    const y = anchorScrollTop(352, VH, { top: REST, bottom: REST + 2000 }, el, REST, M);
    expect(y).toBe(352 + el.bottom - VH + M);
    // After scrolling, the tile shows in full with the margin below it.
    expect(el.bottom - (y - 352)).toBe(VH - M);
  });

  test("a tile just cut by the bottom edge is brought in too", () => {
    const y = anchorScrollTop(352, VH, { top: REST, bottom: REST + 766 }, { top: 779, bottom: 1090 }, REST, M);
    expect(y).toBeGreaterThan(352);
  });

  test("moving back up a tall grid brings the tile above in from the top", () => {
    // Page scrolled 900 px past the rest point; the tile focused by Up is cut by the top edge.
    const y = anchorScrollTop(1252, VH, { top: REST - 900, bottom: REST + 1100 }, { top: 30, bottom: 340 }, REST, M);
    expect(y).toBe(1252 + 30 - M);
  });

  test("a tile already in view deep in a tall grid doesn't move the page", () => {
    expect(anchorScrollTop(1252, VH, { top: REST - 900, bottom: REST + 1100 }, { top: 400, bottom: 710 }, REST, M)).toBe(1252);
  });

  test("back near the top of the grid the anchor rests again", () => {
    // 200 px past the rest point: resting the anchor still shows the tile.
    expect(anchorScrollTop(552, VH, { top: REST - 200, bottom: REST + 1800 }, { top: 400, bottom: 710 }, REST, M)).toBe(352);
  });

  test("an element taller than the space left shows from its top", () => {
    const el = { top: 1200, bottom: 2200 };
    const y = anchorScrollTop(0, VH, { top: REST, bottom: REST + 3000 }, el, REST, M);
    expect(y).toBe(el.top - M);
  });
});
