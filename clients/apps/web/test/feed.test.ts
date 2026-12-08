import { describe, expect, test } from "bun:test";
import {
  episodeHeading, episodeLine, focusBadge, formatLength, homeStops, metaParts, myListRefOf, posterBadge, progressOf, resumeLabel, resumeState,
  type FeedTitle,
} from "../src/lib/feed";
import { pageY, TV_METRICS } from "../src/lib/rowGeometry";

const movie: FeedTitle = {
  key: "lib:1", source: "library", item_id: 1, kind: "movie", title: "Northbound Nine", year: 2026, genres: ["Action", "Thriller"],
  runtime_s: 136 * 60, content_rating: "R", rating: 7.9, badges: [], href: "/item/1", play_href: "/play/1",
};

describe("the metadata line", () => {
  test("a film in progress: kind, genre, year, length and time left (mockup)", () => {
    expect(metaParts({ ...movie, progress: 0.44, remaining_s: 76 * 60 })).toEqual(["Movie", "Action", "2026", "2h 16m", "1h 16m left"]);
  });

  test("a series: seasons instead of a runtime, and the episode in progress", () => {
    const show: FeedTitle = { ...movie, kind: "show", runtime_s: null, seasons: 3, year: 2022, genres: ["Drama"] };
    expect(metaParts(show)).toEqual(["Show", "Drama", "2022", "3 Seasons"]);
    // Discover on TV (#504): the request state ends the line
    expect(metaParts({ ...show, note: "Requested" })).toEqual(["Show", "Drama", "2022", "3 Seasons", "Requested"]);
    expect(metaParts({ ...show, seasons: 1 })).toContain("1 Season");
    expect(metaParts({ ...show, progress: 0.5, remaining_s: 1200, episode: "S2:E3" })).toEqual(["Show", "Drama", "2022", "3 Seasons", "S2:E3", "20m left"]);
    // Continue watching names the episode above the line (#456)
    expect(metaParts({ ...show, progress: 0.5, remaining_s: 1200, episode: "S2:E3", resumes: true })).toEqual(["Show", "Drama", "2022", "3 Seasons", "20m left"]);
  });

  test("unknown parts are left out", () => {
    expect(metaParts({ ...movie, genres: [], year: null, runtime_s: null })).toEqual(["Movie"]);
    expect(formatLength(0)).toBe("");
    expect(formatLength(3600)).toBe("1h");
  });
});

describe("badges", () => {
  test("the focus card shows a rank first, then Top rated, then the rating", () => {
    expect(focusBadge({ ...movie, badges: [{ kind: "new", label: "Recently added" }, { kind: "rank", label: "#2 in Movies" }] })?.label).toBe("#2 in Movies");
    expect(focusBadge({ ...movie, badges: [{ kind: "because", label: "Because…" }, { kind: "top_rated", label: "Top rated" }] })?.label).toBe("Top rated");
    // No badge: the rating stands in for one.
    expect(focusBadge(movie)).toEqual({ kind: "rating", label: "7.9 on TMDB" });
    expect(focusBadge({ ...movie, rating: null })).toBeNull();
  });

  test("posters only wear a rank", () => {
    expect(posterBadge({ ...movie, badges: [{ kind: "new", label: "Recently added" }] })).toBeNull();
    expect(posterBadge({ ...movie, badges: [{ kind: "rank", label: "#4 in Shows" }] })?.label).toBe("#4 in Shows");
  });
});

test("progress is only drawn between the ends", () => {
  expect(progressOf({ progress: 0.001 })).toBe(0);
  expect(progressOf({ progress: 0.999 })).toBe(0);
  expect(progressOf({ progress: 0.4 })).toBe(0.4);
  expect(progressOf({})).toBe(0);
});

test("My List stores the library title, else the IPTV title", () => {
  expect(myListRefOf(movie)).toEqual({ item_id: 1 });
  expect(myListRefOf({ ...movie, item_id: null, vod_id: 7, kind: "show" })).toEqual({ type: "series", vod_id: 7 });
  expect(myListRefOf({ ...movie, item_id: null })).toBeNull();
});

describe("stops", () => {
  test("rows become stops in order; empty rows are left out", () => {
    const feed = { billboard: [movie], tiles: [{ slug: "action", label: "Action", style: "wide" }], rows: [
      { id: "a", kind: "continue", title: "A", items: [movie] },
      { id: "b", kind: "genre", title: "B", items: [] },
      { id: "c", kind: "genre", title: "C", items: [movie] },
    ] };
    expect(homeStops(feed).map((s) => s.kind)).toEqual(["row", "row"]);
    expect(homeStops(feed, { billboard: true, tiles: true }).map((s) => s.kind)).toEqual(["billboard", "tiles", "row", "row"]);
  });

  test("no billboard (no title with a picture big enough, #436): the page starts with the tiles", () => {
    const feed = { billboard: [], tiles: [{ slug: "action", label: "Action", style: "wide" }], rows: [
      { id: "a", kind: "continue", title: "A", items: [movie] },
    ] };
    const kinds = homeStops(feed, { billboard: true, tiles: true }).map((s) => s.kind);
    expect(kinds).toEqual(["tiles", "row"]);
    // the first stop sits at its own anchor under the top bar, as when Up comes back to it
    expect(pageY(kinds, 0, TV_METRICS)).toBe(TV_METRICS.anchor.tiles);
    // nor tiles: the first row
    expect(homeStops({ ...feed, tiles: [] }, { billboard: true, tiles: true }).map((s) => s.kind)).toEqual(["row"]);
  });
});

describe("Continue watching names the episode (#456)", () => {
  const show: FeedTitle = { ...movie, key: "show:1", kind: "show", runtime_s: null, seasons: 2 };
  const ep: FeedTitle = { ...show, resumes: true, episode: "S1:E7", episode_title: "Family Meal", progress: 0.4, remaining_s: 45 * 60 };

  test("the heading and the card's line", () => {
    expect(episodeHeading(ep)).toEqual({ code: "S1:E7", name: "Family Meal" });
    expect(episodeLine(ep)).toBe("S1:E7 · Family Meal");
    expect(episodeLine({ ...ep, episode_title: null })).toBe("S1:E7");
    expect(episodeHeading({ ...ep, resumes: false })).toBeNull();
    expect(episodeLine({ ...movie, resumes: true, progress: 0.4 })).toBe("");
  });

  test("the time left, or Up next for an episode not started", () => {
    expect(resumeState(ep)).toBe("45m left");
    expect(resumeState({ ...ep, progress: 0, remaining_s: 48 * 60 })).toBe("Up next");
    expect(resumeState({ ...movie, resumes: true, progress: 0.5, remaining_s: 3600 })).toBe("1h left");
    expect(resumeState({ ...ep, resumes: false })).toBe("");
  });

  test("what the Play key does", () => {
    expect(resumeLabel(ep)).toBe("Resume S1:E7");
    expect(resumeLabel({ ...ep, progress: 0 })).toBe("Play S1:E7");
    expect(resumeLabel({ ...movie, progress: 0.3 })).toBe("Resume");
  });
});
