import { describe, expect, test } from "bun:test";
import { cardRating, vodRatings } from "../src/lib/vodRatings";

describe("IPTV ratings (#138)", () => {
  test("cards show TMDB first, then the provider, labelled", () => {
    expect(cardRating({ rating: 7.04, tmdb_rating: 8.26 })).toBe("TMDB 8.3");
    expect(cardRating({ rating: 6.5, tmdb_rating: null })).toBe("Provider 6.5");
    expect(cardRating({ rating: 0, tmdb_rating: undefined })).toBe("");
  });

  test("the title page lists every source and keeps the provider's score", () => {
    const reviews = {
      ratings: [
        { source: "imdb", label: "IMDb", value: "8.1/10", score_100: 81 },
        { source: "tmdb", label: "TMDB", value: "7.9/10", score_100: 79 },
      ],
    };
    const all = vodRatings({ rating: 7, tmdb_rating: 7.8 }, reviews);
    expect(all.map((r) => `${r.label} ${r.value}`)).toEqual(["IMDb 8.1/10", "TMDB 7.9/10", "Provider 7.0/10"]);
  });

  test("the cached TMDB score stands in until /reviews answers, or when it fails", () => {
    expect(vodRatings({ rating: null, tmdb_rating: 7.8 }).map((r) => r.value)).toEqual(["7.8/10"]);
    expect(vodRatings({ rating: null, tmdb_rating: null }, { ratings: [] })).toEqual([]);
  });
});
