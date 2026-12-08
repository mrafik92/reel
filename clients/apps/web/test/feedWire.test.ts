import { describe, expect, mock, test } from "bun:test";
import { uiMock } from "./uiMock";

mock.module("@reel/ui", uiMock);

const { browserTile, categoryHref, episodeOf, fromWireFeed, fromWireRow, fromWireTitle, playTargetHref, seeAllHref, titleHref } = await import("../src/lib/feedWire");
const { createFeedPager } = await import("../src/api/homeFeed");
const { mockFeedApi } = await import("../src/api/mock/feed");
import type { WireFeedTitle } from "../src/api/feed";
import type { FeedRow } from "../src/lib/feed";

const base: WireFeedTitle = {
  key: "movie:tmdb:603", source: "library", item_id: 12, vod_id: null, kind: "movie", title: "Northbound Nine", year: 2026,
  genres: ["Action", "Thriller", "Drama"], runtime_s: 8160, in_list: false, badges: [], play: { source: "library", id: 12 },
};

describe("links from ids and play targets (design doc §7.2)", () => {
  test("a library title opens its page and plays its item", () => {
    const t = fromWireTitle(base);
    expect(t.href).toBe("/item/12");
    expect(t.play_href).toBe("/play/12");
    expect(t.genres).toEqual(["Action", "Thriller"]);
  });

  test("an IPTV-only title opens the provider's page and plays its copy", () => {
    const t = fromWireTitle({ ...base, source: "iptv", item_id: null, vod_id: 55, play: { source: "iptv", id: 55, vod_kind: "movie" } });
    expect(t.href).toBe("/vod/movie/55");
    expect(t.play_href).toBe("/vod/play/movie/55");
    expect(titleHref({ kind: "show", item_id: null, vod_id: 7 })).toBe("/vod/series/7");
  });

  test("a resume position travels with the play link", () => {
    expect(playTargetHref({ source: "library", id: 40, position_s: 754.6 })).toBe("/play/40?t=754");
    expect(playTargetHref({ source: "iptv", id: 900, vod_kind: "episode", series_id: 31, position_s: 60 })).toBe("/vod/play/episode/900?t=60&series=31");
    expect(playTargetHref({ source: "iptv", id: 900, vod_kind: "episode", series_id: 31 })).toBe("/vod/play/episode/900?series=31");
  });

  test("OK opens the title everywhere; in Continue watching Play resumes and the episode is named (#456)", () => {
    const show: WireFeedTitle = {
      ...base, key: "show:tmdb:1", kind: "show", item_id: 200, runtime_s: null, seasons: 3, progress: 0.4, remaining_s: 1500,
      play: { source: "library", id: 240, position_s: 1000, season_no: 2, episode_no: 3, episode_title: "Lies", episode_overview: "Ulrich digs." },
    };
    const cont = fromWireTitle(show, "continue_watching");
    expect(cont.href).toBe("/item/200");
    expect(cont.play_href).toBe("/play/240?t=1000");
    expect(cont.resumes).toBe(true);
    expect(cont.episode).toBe("S2:E3");
    expect(cont.episode_title).toBe("Lies");
    expect(cont.episode_overview).toBe("Ulrich digs.");
    const genre = fromWireTitle(show, "genre");
    expect(genre.href).toBe("/item/200");
    expect(genre.resumes).toBe(false);
  });

  test("an IPTV series in Continue watching opens its page too", () => {
    const t = fromWireTitle(
      { ...base, kind: "show", item_id: null, vod_id: 9, source: "iptv", play: { source: "iptv", id: 900, vod_kind: "episode", series_id: 9, position_s: 60 } },
      "continue_watching",
    );
    expect(t.href).toBe("/vod/series/9");
    expect(t.play_href).toBe("/vod/play/episode/900?t=60&series=9");
  });

  test("a series without a play target plays by opening its page", () => {
    const t = fromWireTitle({ ...base, kind: "show", item_id: null, vod_id: 9, source: "iptv", play: null });
    expect(t.play_href).toBe("/vod/series/9");
    expect(t.episode).toBeNull();
  });

  test("the episode comes from the play target only when both numbers are there", () => {
    expect(episodeOf({ source: "library", id: 1, season_no: 1, episode_no: 4 })).toBe("S1:E4");
    expect(episodeOf({ source: "library", id: 1, season_no: 1 })).toBe("");
    expect(episodeOf(null)).toBe("");
  });

  test("the rating chip loses the server's star (the card draws its own)", () => {
    const t = fromWireTitle({ ...base, badges: [{ kind: "rating", label: "★ 7.9 on TMDB" }, { kind: "new_episodes", label: "New episodes" }] });
    expect(t.badges.map((b) => b.label)).toEqual(["7.9 on TMDB", "New episodes"]);
  });
});

describe("rows", () => {
  test("row kinds and See all destinations", () => {
    const row = fromWireRow({ id: "continue", kind: "continue_watching", title: "Continue watching", items: [base] });
    expect(row.kind).toBe("continue");
    expect(row.see_all).toBeNull();
    expect(seeAllHref({ to: "category", slug: "science-fiction" })).toBe("/category/science-fiction");
    expect(seeAllHref({ to: "my_list" })).toBe("/my/list");
    expect(categoryHref("r&b")).toBe("/category/r%26b");
    expect(fromWireRow({ id: "my-list", kind: "my_list", title: "My List", items: [], see_all: { to: "my_list" } }).kind).toBe("my_list");
  });

  test("a feed page keeps its cursor and drops empty rows", () => {
    const f = fromWireFeed({
      billboard: [base], tiles: [{ slug: "romance", label: "Romance", style: "wide" }],
      rows: [{ id: "a", kind: "new", title: "New", items: [base] }, { id: "b", kind: "genre", title: "Empty", items: [] }], next: "4",
    });
    expect(f.rows.map((r) => r.id)).toEqual(["a"]);
    expect(f.next).toBe("4");
    expect(f.tiles[0]).toEqual({ slug: "romance", label: "Romance", style: "wide", href: "/category/romance" });
    expect(f.tiles).toHaveLength(1);
  });

  test("a tab's feed keeps its type in links and starts its tiles with the browser (#357, A131)", () => {
    const f = fromWireFeed({
      billboard: [base], tiles: [{ slug: "drama", label: "Drama", style: "serif" }],
      rows: [
        { id: "new", kind: "new", title: "New on Reel", items: [base], see_all: { to: "category", slug: "new" } },
        { id: "genre-drama", kind: "genre", title: "Drama", items: [base], see_all: { to: "category", slug: "drama" } },
        { id: "my-list", kind: "my_list", title: "My List", items: [base], see_all: { to: "my_list" } },
      ],
    }, "movie");
    expect(f.tiles.map((t) => t.href)).toEqual(["/movies/all", "/movies/category/drama"]);
    expect(f.tiles[0]).toEqual(browserTile("movie"));
    expect(browserTile("show")).toEqual({ slug: "all-shows", label: "All shows", style: "two", href: "/shows/all", browser: true });
    // New on Reel opens today's grid sorted by date added; a genre its category of this type.
    expect(f.rows.map((r) => r.see_all)).toEqual(["/movies/all?view=all&sort=added", "/movies/category/drama", "/my/list"]);
    expect(seeAllHref({ to: "category", slug: "new" }, "show")).toBe("/shows/all?view=all&sort=added");
    expect(seeAllHref({ to: "category", slug: "new" })).toBe("/category/new");
    expect(categoryHref("drama", "show")).toBe("/shows/category/drama");
    // A later page (rows only) adds no tile.
    expect(fromWireFeed({ billboard: [], tiles: [], rows: [], next: null }, "movie").tiles).toEqual([]);
  });
});

describe("paging", () => {
  const row = (id: string): FeedRow => ({ id, kind: "genre", title: id, items: [fromWireTitle(base)] });

  test("pages append once each, a repeated row is dropped, the last page stops", async () => {
    const asked: string[] = [];
    const pages: Record<string, { rows: FeedRow[]; next?: string | null }> = {
      "2": { rows: [row("c"), row("b")], next: "4" },
      "4": { rows: [row("d")], next: null },
    };
    const p = createFeedPager({ rows: [row("a"), row("b")], next: "2" }, (c) => {
      asked.push(c);
      return Promise.resolve(pages[c]!);
    });
    p.more();
    p.more(); // already loading: ignored
    await Promise.resolve();
    await Promise.resolve();
    expect(p.rows().map((r) => r.id)).toEqual(["a", "b", "c"]);
    p.more();
    await Promise.resolve();
    await Promise.resolve();
    expect(p.rows().map((r) => r.id)).toEqual(["a", "b", "c", "d"]);
    expect(p.hasMore()).toBe(false);
    p.more();
    expect(asked).toEqual(["2", "4"]);
  });

  test("a failed page can be asked again", async () => {
    let fail = true;
    const p = createFeedPager({ rows: [row("a")], next: "1" }, () => (fail ? Promise.reject(new Error("offline")) : Promise.resolve({ rows: [row("z")] })));
    p.more();
    await new Promise((r) => setTimeout(r, 0));
    expect(p.hasMore()).toBe(true);
    fail = false;
    p.more();
    await new Promise((r) => setTimeout(r, 0));
    expect(p.rows().map((r) => r.id)).toEqual(["a", "z"]);
  });
});

describe("mock mode serves the server's shape", () => {
  const api = mockFeedApi();

  test("the first Home page: billboard, tiles, four rows and a cursor; then the rest", async () => {
    const first = await api.home("all");
    expect(first.billboard.length).toBeGreaterThan(0);
    expect(first.billboard.length).toBeLessThanOrEqual(5);
    expect(first.tiles.length).toBeGreaterThan(6);
    expect(first.rows).toHaveLength(4);
    expect(first.next).toBe("4");
    const second = await api.home("all", first.next);
    expect(second.billboard).toEqual([]);
    expect(second.tiles).toEqual([]);
    expect(second.rows.length).toBeGreaterThan(0);
    const ids = first.rows.concat(second.rows).map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("every badge kind, IPTV-only titles, logo art and taglines appear", async () => {
    const all = [];
    let cursor: string | null | undefined;
    do {
      const page = await api.home("all", cursor);
      all.push(...page.billboard, ...page.rows.flatMap((r) => r.items));
      cursor = page.next;
    } while (cursor);
    const kinds = new Set(all.flatMap((t) => t.badges.map((b) => b.kind)));
    expect(Array.from(kinds).sort()).toEqual(["because", "new", "new_episodes", "rank", "rating", "top_rated"]);
    expect(all.some((t) => t.source === "iptv" && t.item_id == null && t.vod_id != null)).toBe(true);
    expect(all.some((t) => t.source === "both")).toBe(true);
    expect(all.some((t) => !!t.logo_url)).toBe(true);
    expect(all.some((t) => !t.logo_url)).toBe(true);
    expect(all.some((t) => !!t.tagline)).toBe(true);
    expect(all.every((t) => t.badges.length <= 3)).toBe(true);
    // Every title maps to working links.
    for (const t of all.map((x) => fromWireTitle(x))) expect(t.href.length).toBeGreaterThan(1);
  });

  test("Continue watching resumes, with the episode for a series", async () => {
    const { rows } = await api.home("all");
    const cont = rows.find((r) => r.kind === "continue_watching")!;
    const show = cont.items.find((t) => t.kind === "show")!;
    expect(show.play?.position_s).toBeGreaterThan(0);
    expect(fromWireTitle(show, "continue_watching").episode).toMatch(/^S\d+:E\d+$/);
  });

  test("a type filters the feed (Shows and Movies tabs, #357)", async () => {
    for (const type of ["show", "movie"] as const) {
      const first = await api.home(type);
      expect(first.billboard.length).toBeGreaterThan(0);
      expect(first.billboard.every((t) => t.kind === type)).toBe(true);
      expect(first.tiles.length).toBeGreaterThan(3);
      expect(first.rows).toHaveLength(4);
      expect(first.rows[0]!.kind).toBe("continue_watching");
      const rest = await api.home(type, first.next);
      expect(first.rows.concat(rest.rows).flatMap((r) => r.items).every((t) => t.kind === type)).toBe(true);
      // Every tile opens a category page of this type.
      const pages = await Promise.all(first.tiles.map((t) => api.categoryRows(t.slug, type)));
      for (const page of pages) {
        expect(page.rows.length).toBeGreaterThan(0);
        expect(page.rows.flatMap((r) => r.items).every((x) => x.kind === type)).toBe(true);
      }
    }
    // Quick watch is films only: the Shows tab has no tile for it.
    expect((await api.categories("show")).map((t) => t.slug)).not.toContain("quick-watch");
    expect((await api.categories("movie")).map((t) => t.slug)).toContain("quick-watch");
  }, 15_000);

  test("a source keeps one source's titles and plays its copy (#434)", async () => {
    const pagesOf = async (type: "movie" | "show", source: "library" | "iptv") => {
      const out = [];
      let cursor: string | null | undefined;
      do {
        const page = await api.home(type, cursor, source);
        out.push(...page.billboard, ...page.rows.flatMap((r) => r.items));
        cursor = page.next;
      } while (cursor);
      return out;
    };
    for (const type of ["movie", "show"] as const) {
      const lib = await pagesOf(type, "library");
      expect(lib.length).toBeGreaterThan(0);
      expect(lib.every((t) => t.source === "library" && t.vod_id == null && !t.alt_play && (!t.play || t.play.source === "library"))).toBe(true);
      const iptv = await pagesOf(type, "iptv");
      expect(iptv.length).toBeGreaterThan(0);
      expect(iptv.every((t) => t.source === "iptv" && t.item_id == null && !t.alt_play && (!t.play || t.play.source === "iptv"))).toBe(true);
      // A title in both is under both.
      const all = await pagesOf(type, "all" as never);
      const both = all.find((t) => t.source === "both");
      if (both) {
        expect(lib.some((t) => t.key === both.key)).toBe(true);
        expect(iptv.some((t) => t.key === both.key)).toBe(true);
      }
    }
    // Tiles and category pages follow; a category with nothing from the source is an empty page.
    const tiles = await api.categories("movie", "iptv");
    const page = await api.categoryRows(tiles[0]!.slug, "movie", null, "iptv");
    expect(page.rows.flatMap((r) => r.items).every((t) => t.source === "iptv")).toBe(true);
    const libTiles = (await api.categories("movie", "library")).map((t) => t.slug);
    const onlyIptv = tiles.map((t) => t.slug).find((s) => libTiles.indexOf(s) < 0);
    expect(onlyIptv).toBeDefined();
    expect((await api.categoryRows(onlyIptv!, "movie", null, "library")).rows).toEqual([]);
    await expect(api.categoryRows("no-such-genre", "movie", null, "iptv")).rejects.toMatchObject({ status: 404 });
  }, 20_000);

  test("categories and their pages; an unknown slug is a 404", async () => {
    const tiles = await api.categories("all");
    expect(tiles.slice(3, 6).map((t) => t.slug)).toEqual(["quick-watch", "top-rated", "new"]);
    const styles = new Set(tiles.map((t) => t.style));
    for (const s of styles) expect(["wide", "cond", "ext", "stack", "script", "two", "italic", "serif", "mono"]).toContain(s);
    const romance = await api.categoryRows("romance", "all");
    expect(romance.label).toBe("Romance");
    expect(romance.rows[0]!.title).toBe("Romantic films");
    expect(romance.rows.every((r) => r.items.length >= 6 && r.items.length <= 20)).toBe(true);
    await expect(api.categoryRows("no-such-genre", "all")).rejects.toMatchObject({ status: 404 });
  });
});
