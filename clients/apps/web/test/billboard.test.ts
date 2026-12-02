import { describe, expect, test } from "bun:test";
import { billboardActions, billboardChips, nextFeatured, stepAction } from "../src/lib/billboard";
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

  test("rotation wraps round", () => {
    expect(nextFeatured(0, 5)).toBe(1);
    expect(nextFeatured(4, 5)).toBe(0);
    expect(nextFeatured(0, 0)).toBe(0);
  });
});
