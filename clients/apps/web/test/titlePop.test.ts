import { describe, expect, test } from "bun:test";
import {
  baseUrl, isBrowsePath, parseTitleParam, popDecision, popOf, popUrl, titleOfSearch, titleParam, titlePath, titleRefOfPath,
  withoutTitle,
} from "../src/lib/titlePop";

const home = { pathname: "/", search: "" };
const opts = { fromDepth: 0, phone: false, modal: false };

describe("title routes", () => {
  test("library, IPTV film and IPTV series paths parse", () => {
    expect(titleRefOfPath("/item/42")).toEqual({ kind: "item", id: "42" });
    expect(titleRefOfPath("/vod/movie/abc%20d")).toEqual({ kind: "movie", id: "abc d" });
    expect(titleRefOfPath("/vod/series/7?x=1#h")).toEqual({ kind: "series", id: "7" });
  });
  test("other paths are not titles", () => {
    for (const p of ["/", "/play/42", "/vod/play/movie/1", "/item", "/item/1/extra", "/items/1", "/vod/movie/%E0%A4%A"]) {
      expect(titleRefOfPath(p)).toBeNull();
    }
  });
  test("a ref round-trips through its path and its parameter", () => {
    const ref = { kind: "movie" as const, id: "a/b:c" };
    expect(titleRefOfPath(titlePath(ref))).toEqual(ref);
    expect(parseTitleParam(titleParam(ref))).toEqual(ref);
  });
  test("bad parameters are ignored", () => {
    for (const v of [null, "", "42", "item:", "show:1", ":1"]) expect(parseTitleParam(v)).toBeNull();
  });
});

describe("browse pages", () => {
  test("Home, Movies, Shows, My Reel, Search, Discover, a person and a category", () => {
    for (const p of ["/", "/movies", "/shows", "/my", "/my/list", "/search", "/discover", "/person/12", "/category/drama"]) {
      expect(isBrowsePath(p)).toBe(true);
    }
  });
  test("the Shows and Movies tabs' browsers and category pages (#357)", () => {
    for (const p of ["/movies/all", "/shows/all", "/movies/category/drama", "/shows/category/top-rated"]) {
      expect(isBrowsePath(p)).toBe(true);
    }
  });
  test("title pages, the player, settings and the rest are not", () => {
    for (const p of ["/item/1", "/vod/movie/1", "/play/1", "/downloads", "/requests", "/live", "/admin", "/settings/playback", "/my/other", "/movies/other", "/movies/category", "/my/category/x"]) {
      expect(isBrowsePath(p)).toBe(false);
    }
  });
});

describe("query strings", () => {
  test("the pop-over adds or replaces title= and keeps the page's own parameters", () => {
    expect(popUrl(home, { kind: "item", id: "42" })).toBe("/?title=item:42");
    expect(popUrl({ pathname: "/movies", search: "?source=iptv&view=all" }, { kind: "movie", id: "x y" })).toBe(
      "/movies?source=iptv&view=all&title=movie:x%20y",
    );
    expect(popUrl({ pathname: "/", search: "?title=item:1&a=2" }, { kind: "item", id: "3" })).toBe("/?a=2&title=item:3");
  });
  test("reading and removing title=", () => {
    expect(titleOfSearch("?a=1&title=movie:x%20y")).toBe("movie:x y");
    expect(titleOfSearch("?subtitle=item:1")).toBeNull();
    expect(withoutTitle("?a=1&title=item:1&b=2")).toBe("?a=1&b=2");
    expect(withoutTitle("?title=item:1")).toBe("");
    expect(baseUrl({ pathname: "/shows", search: "?title=item:4&lib=2" })).toBe("/shows?lib=2");
  });
  test("a pop-over shows only on a browse page with a valid title", () => {
    expect(popOf({ pathname: "/", search: "?title=series:9" })).toEqual({ kind: "series", id: "9" });
    expect(popOf({ pathname: "/downloads", search: "?title=item:1" })).toBeNull();
    expect(popOf({ pathname: "/", search: "?title=nope" })).toBeNull();
  });
});

describe("popDecision", () => {
  test("a title opened from a browse page opens over it", () => {
    expect(popDecision("/item/42", { pathname: "/movies", search: "?lib=1" }, opts)).toEqual({ url: "/movies?lib=1&title=item:42", depth: 1 });
  });
  test("phones, other dialogs, other pages and non-title targets keep the page change", () => {
    expect(popDecision("/item/42", home, { ...opts, phone: true })).toBeNull();
    expect(popDecision("/item/42", home, { ...opts, modal: true })).toBeNull();
    expect(popDecision("/item/42", { pathname: "/downloads", search: "" }, opts)).toBeNull();
    expect(popDecision("/play/42", home, opts)).toBeNull();
    expect(popDecision("/item/42", { pathname: "/item/7", search: "" }, opts)).toBeNull();
  });
  test("a title opened inside a pop-over stacks on it; a replace keeps the depth", () => {
    const open = { pathname: "/", search: "?title=movie:9" };
    expect(popDecision("/item/42", open, { ...opts, fromDepth: 1 })).toEqual({ url: "/?title=item:42", depth: 2 });
    expect(popDecision("/vod/movie/8", open, { ...opts, fromDepth: 2, replace: true })).toEqual({ url: "/?title=movie:8", depth: 2 });
    // Opened from a link (no history behind it): the next one can go back to it, a replace can't.
    expect(popDecision("/item/42", open, opts)).toEqual({ url: "/?title=item:42", depth: 1 });
    expect(popDecision("/vod/series/8", open, { ...opts, replace: true })).toEqual({ url: "/?title=series:8", depth: 0 });
    // A replace from the page itself leaves nothing behind it either.
    expect(popDecision("/item/42", home, { ...opts, replace: true })).toEqual({ url: "/?title=item:42", depth: 0 });
  });
});
