import { describe, expect, test } from "bun:test";
import { browserPath, browserRedirect, categoryHome, categoryPath, feedTypeOf, isStreamTab, tabKindOf } from "../src/lib/typeTabs";

describe("Shows and Movies tabs (#357, A131)", () => {
  test("types and path segments map both ways", () => {
    expect(tabKindOf("movie")).toBe("movies");
    expect(tabKindOf("show")).toBe("shows");
    expect(feedTypeOf("movies")).toBe("movie");
    expect(feedTypeOf("shows")).toBe("show");
  });

  test("the browser lives under /all with the flag, at the tab's own path without it", () => {
    expect(browserPath("movies", "", true)).toBe("/movies/all");
    expect(browserPath("shows", "lib=2&genre=Drama", true)).toBe("/shows/all?lib=2&genre=Drama");
    expect(browserPath("movies", "?view=all", true)).toBe("/movies/all?view=all");
    expect(browserPath("movies", "lib=2", false)).toBe("/movies?lib=2");
    expect(browserPath("shows", "", false)).toBe("/shows");
  });

  test("a category page keeps the tab's type, and returns to the tab", () => {
    expect(categoryPath("drama")).toBe("/category/drama");
    expect(categoryPath("drama", "all")).toBe("/category/drama");
    expect(categoryPath("drama", "movie")).toBe("/movies/category/drama");
    expect(categoryPath("r&b", "show")).toBe("/shows/category/r%26b");
    expect(categoryHome("all")).toBe("/");
    expect(categoryHome("movie")).toBe("/movies");
    expect(categoryHome("show")).toBe("/shows");
  });

  test("deep links into today's browsers go on to /all with their query", () => {
    expect(browserRedirect({ pathname: "/movies", search: "?lib=2&genre=Drama" })).toBe("/movies/all?lib=2&genre=Drama");
    expect(browserRedirect({ pathname: "/shows/", search: "?source=iptv&cat=12" })).toBe("/shows/all?source=iptv&cat=12");
    // The pop-over and the mode flags travel with it.
    expect(browserRedirect({ pathname: "/movies", search: "?view=all&title=item:4&mock=1" })).toBe("/movies/all?view=all&title=item:4&mock=1");
    expect(browserRedirect({ pathname: "/movies", search: "?unwatched" })).toBe("/movies/all?unwatched");
  });

  test("the tab itself, a pop-over over it and other pages stay where they are", () => {
    expect(browserRedirect({ pathname: "/movies", search: "" })).toBeNull();
    expect(browserRedirect({ pathname: "/movies", search: "?title=item:4" })).toBeNull();
    expect(browserRedirect({ pathname: "/shows", search: "?next=1&tv=1&mock=1" })).toBeNull();
    expect(browserRedirect({ pathname: "/movies/all", search: "?lib=2" })).toBeNull();
    expect(browserRedirect({ pathname: "/category/drama", search: "?lib=2" })).toBeNull();
    expect(browserRedirect({ pathname: "/moviesx", search: "?lib=2" })).toBeNull();
  });

  test("the tabs are built like Home only with the flag", () => {
    expect(isStreamTab("/", false)).toBe(true);
    expect(isStreamTab("/movies", false)).toBe(false);
    expect(isStreamTab("/movies", true)).toBe(true);
    expect(isStreamTab("/shows/", true)).toBe(true);
    expect(isStreamTab("/movies/all", true)).toBe(false);
    expect(isStreamTab("/movies/category/drama", true)).toBe(false);
  });
});
