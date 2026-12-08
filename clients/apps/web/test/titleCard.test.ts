import { describe, expect, test } from "bun:test";
import { LIST_WINDOW, TITLE_PAGE, listWindow, revealOffset, titleSize, translatePx } from "../src/lib/titleCard";

// The rows column at 1920×1080 once entered: under the header, at 24 px per rem.
const VIEW = 979;
const MARGIN = TITLE_PAGE.margin * 24;

describe("moving the rows column (revealOffset)", () => {
  test("its first item always brings the column back to the very top", () => {
    expect(revealOffset({ start: 60, size: 160 }, 1200, VIEW, 5000, MARGIN, true)).toBe(0);
    expect(revealOffset({ start: 4000, size: 160 }, 1200, VIEW, 5000, MARGIN, true)).toBe(0);
  });

  test("an item already fully visible with its margin moves nothing", () => {
    expect(revealOffset({ start: 300, size: 150 }, 0, VIEW, 5000, MARGIN, false)).toBe(0);
    expect(revealOffset({ start: 1500, size: 150 }, 1000, VIEW, 5000, MARGIN, false)).toBe(1000);
  });

  test("an item below the view comes up just far enough to show its margin under it", () => {
    const y = revealOffset({ start: 900, size: 150 }, 0, VIEW, 5000, MARGIN, false);
    expect(y).toBeCloseTo(900 + 150 + MARGIN - VIEW);
    // Fully visible now, with the margin.
    expect(900 + 150 + MARGIN).toBeCloseTo(y + VIEW);
  });

  test("an item above the view comes down to its margin", () => {
    expect(revealOffset({ start: 700, size: 150 }, 1000, VIEW, 5000, MARGIN, false)).toBeCloseTo(700 - MARGIN);
  });

  test("an item taller than the view shows its start", () => {
    expect(revealOffset({ start: 2000, size: 1200 }, 0, VIEW, 5000, MARGIN, false)).toBeCloseTo(2000 - MARGIN);
  });

  test("never past either end of the content", () => {
    expect(revealOffset({ start: 4900, size: 90 }, 0, VIEW, 5000, MARGIN, false)).toBe(5000 - VIEW);
    expect(revealOffset({ start: 10, size: 90 }, 400, VIEW, 5000, MARGIN, false)).toBe(0);
    // Content shorter than the view never moves.
    expect(revealOffset({ start: 600, size: 300 }, 0, VIEW, 900, MARGIN, false)).toBe(0);
  });

  test("works sideways for a strip the same way", () => {
    // Cast tiles 168 px apart in a 920 px strip of 20.
    const tile = (i: number) => ({ start: i * 190, size: 168 });
    let x = 0;
    for (let i = 1; i < 20; i++) {
      x = revealOffset(tile(i), x, 920, 20 * 190 - 22, MARGIN, false);
      expect(tile(i).start - x).toBeGreaterThanOrEqual(0);
      expect(tile(i).start + 168 - x).toBeLessThanOrEqual(920);
    }
    expect(revealOffset(tile(0), x, 920, 20 * 190 - 22, MARGIN, true)).toBe(0);
  });
});

describe("episode cards (listWindow)", () => {
  test("up to 30 episode cards are all mounted", () => {
    expect(listWindow(0, 12)).toEqual([0, 12]);
    expect(listWindow(29, 30)).toEqual([0, 30]);
    expect(listWindow(0, 0)).toEqual([0, 0]);
  });

  test("a longer list mounts a window around focus, inside the list", () => {
    expect(listWindow(0, 60)).toEqual([0, LIST_WINDOW]);
    expect(listWindow(37, 60)).toEqual([17, 57]);
    expect(listWindow(59, 60)).toEqual([60 - LIST_WINDOW, 60]);
  });

  test("the window stays put while focus is clear of its ends, so a step mounts nothing", () => {
    const w: [number, number] = [10, 50];
    expect(listWindow(30, 300, w)).toBe(w);
    expect(listWindow(18, 300, w)).toBe(w);
    expect(listWindow(41, 300, w)).toBe(w);
    // Near an end it moves, centred on focus again.
    expect(listWindow(17, 300, w)).toEqual([0, 40]);
    expect(listWindow(42, 300, w)).toEqual([22, 62]);
  });

  test("at the list's own ends the window doesn't move for the edge", () => {
    expect(listWindow(2, 300, [0, 40])).toEqual([0, 40]);
    expect(listWindow(298, 300, [260, 300])).toEqual([260, 300]);
  });

  test("every step of a long season keeps the focused row and its neighbours mounted", () => {
    let w = listWindow(0, 200);
    for (let f = 0; f < 200; f++) {
      w = listWindow(f, 200, w);
      expect(w[0]).toBeLessThanOrEqual(Math.max(0, f - 1));
      expect(w[1]).toBeGreaterThanOrEqual(Math.min(200, f + 2));
      expect(w[1] - w[0]).toBe(LIST_WINDOW);
    }
  });

});

describe("the page's sizes", () => {
  test("episode cards are wide 16:9 cards a fixed pitch apart, about five on screen", () => {
    const pitch = TITLE_PAGE.episodeW + TITLE_PAGE.episodeGap;
    expect(TITLE_PAGE.episodeW * 24).toBeCloseTo(360);
    expect(Math.floor((80 - 5) / pitch)).toBe(4);
  });

  test("a long title gets a smaller size", () => {
    expect(titleSize("Undertow")).toBe("l");
    expect(titleSize("The Cartographer's Daughter")).toBe("m");
    expect(titleSize("The Cartographer's Daughter and the Lighthouse Keeper")).toBe("s");
  });

  test("translatePx moves the content up by the offset, rounded to whole pixels", () => {
    expect(translatePx(0, 340.4)).toBe("translate3d(0px, -340px, 0)");
    expect(translatePx(120.6, 0)).toBe("translate3d(-121px, 0px, 0)");
    expect(translatePx(0, 0)).toBe(translatePx(0, 0.2));
  });
});
