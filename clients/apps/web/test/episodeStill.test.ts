import { describe, expect, test } from "bun:test";
import { episodeStill } from "../src/lib/episodeStill";

describe("episode still (#482)", () => {
  test("the still the server stores in the episode's poster comes first", () => {
    expect(episodeStill({ poster_url: "/img/still.jpg", backdrop_url: null })).toBe("/img/still.jpg");
    expect(episodeStill({ poster_url: "/img/still.jpg", backdrop_url: "/img/wide.jpg" })).toBe("/img/still.jpg");
  });

  test("a backdrop is the fallback", () => {
    expect(episodeStill({ poster_url: null, backdrop_url: "/img/wide.jpg" })).toBe("/img/wide.jpg");
    expect(episodeStill({ backdrop_url: "/img/wide.jpg" })).toBe("/img/wide.jpg");
  });

  test("neither: null, so the row shows the series' picture", () => {
    expect(episodeStill({})).toBeNull();
    expect(episodeStill({ poster_url: "", backdrop_url: null })).toBeNull();
  });
});
