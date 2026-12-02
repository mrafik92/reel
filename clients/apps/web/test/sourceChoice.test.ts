import { describe, expect, test } from "bun:test";
import { browserSource, choiceLabel, feedSource, parseChoice, sourceChoice, storeSourceChoice } from "../src/lib/sourceChoice";
import { switchTab } from "../src/lib/typeTabs";

describe("the tabs' source switch (#434, A143)", () => {
  test("only the three choices are read back", () => {
    expect(parseChoice("all")).toBe("all");
    expect(parseChoice("library")).toBe("library");
    expect(parseChoice("iptv")).toBe("iptv");
    expect(parseChoice("both")).toBeUndefined();
    expect(parseChoice(null)).toBeUndefined();
    expect(choiceLabel("library")).toBe("My library");
  });

  test("the feed filters only for people who have both sources", () => {
    expect(feedSource("iptv", true)).toBe("iptv");
    // still loading: the stored choice, so the page loads once
    expect(feedSource("library", undefined)).toBe("library");
    // one source only: a choice left from earlier never hides it
    expect(feedSource("iptv", false)).toBe("all");
    expect(feedSource("all", false)).toBe("all");
  });

  test("All in the browser is its old default: the library, or IPTV without one", () => {
    expect(browserSource("all", true)).toBe("library");
    expect(browserSource("all", false)).toBe("iptv");
    expect(browserSource("library", true)).toBe("library");
    expect(browserSource("iptv", true)).toBe("iptv");
  });

  test("one choice per tab, kept in the browsers' storage key", () => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    storeSourceChoice("shows", "iptv");
    expect(sourceChoice("shows")).toBe("iptv");
    expect(store.get("reel.source.shows")).toBe("iptv");
    storeSourceChoice("movies", "library");
    expect(sourceChoice("shows")).toBe("iptv");
    expect(sourceChoice("movies")).toBe("library");
  });

  test("the top bar shows it on the tabs, their category pages and their browsers", () => {
    expect(switchTab("/shows", true)).toEqual({ kind: "shows", browser: false });
    expect(switchTab("/movies/", true)).toEqual({ kind: "movies", browser: false });
    expect(switchTab("/movies/category/top-rated", true)).toEqual({ kind: "movies", browser: false });
    expect(switchTab("/shows/all", true)).toEqual({ kind: "shows", browser: true });
    for (const p of ["/", "/live", "/discover", "/my", "/category/romance", "/movies/other", "/shows/category/a/b", "/search"]) {
      expect(switchTab(p, true)).toBeNull();
    }
    // without the flag /movies is the browser, with its own switch
    expect(switchTab("/movies", false)).toBeNull();
  });
});
