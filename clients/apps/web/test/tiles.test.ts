import { describe, expect, test } from "bun:test";
import { lettering, tilesTrackX, tileStyle, tileX, TILE_METRICS } from "../src/lib/tiles";

describe("tile lettering (design doc §3.3)", () => {
  test("stack puts the first word small above the rest", () => {
    expect(lettering({ slug: "quick-watch", label: "Quick watch", style: "stack" })).toEqual({ style: "stack", main: "watch", small: "quick", smallFirst: true });
  });

  test("two adds a small line under the label", () => {
    expect(lettering({ slug: "new", label: "New on Reel", style: "two" })).toEqual({ style: "two", main: "New on Reel", small: "this month" });
    expect(lettering({ slug: "x", label: "Late Night", style: "two" })).toEqual({ style: "two", main: "Late", small: "Night" });
  });

  test("the other styles set the label as it is; an unknown key falls back to wide", () => {
    expect(lettering({ slug: "comedy", label: "Comedy", style: "cond" })).toEqual({ style: "cond", main: "Comedy" });
    expect(tileStyle("neon")).toBe("wide");
    for (const s of ["wide", "cond", "ext", "stack", "script", "two", "italic", "serif", "mono"]) expect(tileStyle(s)).toBe(s);
  });
});

describe("tile row on TV", () => {
  test("the first tile sits at the gutter; after it the row slides with a sliver of the previous tile", () => {
    const pitch = TILE_METRICS.w + TILE_METRICS.gap;
    expect(tilesTrackX(0)).toBe(0);
    expect(tilesTrackX(2)).toBeCloseTo(-2 * pitch + TILE_METRICS.peek);
    // The focused tile's left edge, relative to the gutter, is the same for every tile after the first.
    expect(tileX(2) + tilesTrackX(2)).toBeCloseTo(tileX(5) + tilesTrackX(5));
    expect(tileX(1) + tilesTrackX(1)).toBeCloseTo(TILE_METRICS.peek);
  });
});
