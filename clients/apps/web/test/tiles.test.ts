import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIT_STEPS, letterUnits, lettering, letteringEm, TILE_EM, TILE_STYLES, tilesTrackX, tileStyle, tileX, TILE_METRICS } from "../src/lib/tiles";

const tile = (label: string, style: string, slug = "x") => lettering({ slug, label, style });

describe("tile lettering (design doc §3.3)", () => {
  test("stack puts the first word small above the rest", () => {
    expect(tile("Quick watch", "stack", "quick-watch")).toEqual({ style: "stack", lines: ["watch"], small: "quick", smallFirst: true, step: 0 });
  });

  test("two adds a small line under the label", () => {
    expect(tile("New on Reel", "two", "new")).toEqual({ style: "two", lines: ["New on Reel"], small: "this month", step: 0 });
    expect(tile("Late Night", "two")).toEqual({ style: "two", lines: ["Late"], small: "Night", step: 0 });
  });

  test("the other styles set a short label as it is; an unknown key falls back to wide", () => {
    expect(tile("Comedy", "cond")).toEqual({ style: "cond", lines: ["Comedy"], step: 0 });
    expect(tileStyle("neon")).toBe("wide");
    for (const s of TILE_STYLES) expect(tileStyle(s)).toBe(s);
  });
});

/** TMDB's movie and TV genres as the server names them, the collections, and a few provider genres. */
const GENRES = [
  "Action", "Adventure", "Animation", "Comedy", "Crime", "Documentary", "Drama", "Family", "Fantasy", "History", "Horror",
  "Music", "Mystery", "Romance", "Science Fiction", "TV Movie", "Thriller", "War", "Western",
  "Action & Adventure", "Kids", "News", "Reality", "Sci-Fi & Fantasy", "Soap", "Talk", "War & Politics", "Kids & Family",
  "Quick watch", "Top rated", "New on Reel", "Documentaries", "Stand-Up Comedy", "Film Noir", "Martial Arts", "Entertainment",
];

describe("every label fits its tile (#435)", () => {
  test("Science Fiction is two lines in every style that sets it on its own", () => {
    for (const s of ["wide", "cond", "ext", "script", "italic", "serif", "mono"]) expect(tile("Science Fiction", s).lines).toEqual(["Science", "Fiction"]);
    expect(tile("Science Fiction", "stack")).toMatchObject({ lines: ["Fiction"], small: "science" });
    expect(tile("Science Fiction", "two")).toMatchObject({ lines: ["Science"], small: "Fiction" });
  });

  test("a label with \"&\" breaks after it, and stack takes it up with the first word", () => {
    expect(tile("Action & Adventure", "wide").lines).toEqual(["Action &", "Adventure"]);
    expect(tile("War & Politics", "cond").lines).toEqual(["War &", "Politics"]);
    expect(tile("Kids & Family", "italic").lines).toEqual(["Kids &", "Family"]);
    expect(tile("Sci-Fi & Fantasy", "serif").lines).toEqual(["Sci-Fi &", "Fantasy"]);
    expect(tile("War & Politics", "stack")).toMatchObject({ small: "war &", lines: ["Politics"] });
  });

  test("one long word stays one line, a size step smaller where the style is wide", () => {
    expect(tile("Documentary", "ext")).toEqual({ style: "ext", lines: ["Documentary"], step: 2 });
    expect(tile("Documentary", "wide")).toMatchObject({ lines: ["Documentary"], step: 1 });
    expect(tile("Documentary", "italic").step).toBeGreaterThan(0);
    // A narrow style keeps its size.
    expect(tile("Documentary", "two").step).toBe(0);
    expect(tile("Animation", "wide").step).toBe(0);
  });

  test("short labels are untouched in every style", () => {
    for (const s of TILE_STYLES) for (const g of ["Drama", "Comedy", "War", "Crime", "News", "Kids"]) {
      const l = tile(g, s);
      expect(l.lines).toEqual([g]);
      expect(l.step).toBe(0);
    }
  });

  test("a label stays on one line at its size when it fits; two lines only to keep a larger size", () => {
    expect(tile("TV Movie", "wide")).toMatchObject({ lines: ["TV Movie"], step: 0 });
    expect(tile("Film Noir", "cond")).toMatchObject({ lines: ["Film Noir"], step: 0 });
  });

  test("every real genre, in every style, fits the tile at its step, on at most two lines", () => {
    for (const s of TILE_STYLES) for (const g of GENRES) {
      const l = tile(g, s, g === "New on Reel" ? "new" : genreSlugOf(g));
      expect(l.lines.length).toBeLessThanOrEqual(2);
      expect(letteringEm(l) * FIT_STEPS[l.step]).toBeLessThanOrEqual(TILE_EM);
    }
  });

  test("letters are weighted: narrow ones count half, M and W more, lower case less", () => {
    expect(letterUnits("ILL")).toBe(2.5);
    expect(letterUnits("WAR")).toBeCloseTo(3.35);
    expect(letterUnits("war")).toBeCloseTo(0.8 + 1.35 + 0.5);
    expect(letterUnits("ILL", true)).toBe(3);
  });

  test("the size steps are the ones the CSS sets", () => {
    const css = readFileSync(join(import.meta.dir, "../src/styles/next.css"), "utf8");
    const step = (n: number) => Number(new RegExp(`\\.ftile__fit--${n} \\{\\s*font-size: ([\\d.]+)em`).exec(css)?.[1]);
    expect([1, step(1), step(2), step(3)]).toEqual([...FIT_STEPS]);
    expect(css).not.toMatch(/\.ftile[^{]*\{[^}]*clamp\(/);
  });
});

const genreSlugOf = (g: string) => g.toLowerCase().replace(/[^a-z0-9]+/g, "-");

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
