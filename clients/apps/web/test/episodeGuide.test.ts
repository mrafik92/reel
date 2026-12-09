import { describe, expect, mock, test } from "bun:test";
import type { Id, ItemSummary } from "@reel/ui";
import { uiMock } from "./uiMock";

mock.module("@reel/ui", uiMock);

const { episodeDetail, episodeTitle, libraryGuide, seasonLabel, vodGuide } = await import("../src/lib/episodeGuide");

const item = (o: Partial<ItemSummary> & { id: number; kind: ItemSummary["kind"] }): ItemSummary => ({ title: "", played: false, added_at: 0, ...o });

describe("episode list rows (#528)", () => {
  test("titles carry the number; filler titles show the number alone", () => {
    expect(episodeTitle({ no: 3, title: "The Long Night" })).toBe("3. The Long Night");
    expect(episodeTitle({ no: 3, title: "Episode 3" })).toBe("Episode 3");
    expect(episodeTitle({ no: 7, title: "الحلقة 7" })).toBe("Episode 7");
    expect(episodeTitle({ no: 2, title: "  " })).toBe("Episode 2");
  });

  test("detail: runtime, then watched or the time left", () => {
    expect(episodeDetail({ runtime_s: 2700 })).toBe("45m");
    expect(episodeDetail({ runtime_s: 2700, played: true })).toBe("45m · Watched");
    expect(episodeDetail({ runtime_s: 2700, progress: 0.5 })).toBe("45m · 23m left");
    expect(episodeDetail({ runtime_s: 2700, progress: 0.999 })).toBe("45m · 1m left");
    expect(episodeDetail({})).toBeUndefined();
  });

  test("season labels", () => {
    expect(seasonLabel(0)).toBe("Specials");
    expect(seasonLabel(2, "Season 2")).toBe("Season 2");
    expect(seasonLabel(1, "Book One: Water")).toBe("Book One: Water");
    expect(seasonLabel(3)).toBe("Season 3");
  });
});

describe("library guide", () => {
  const tree: Record<string, ItemSummary[]> = {
    "10": [
      item({ id: 13, kind: "season", season_no: 0, title: "Specials" }),
      item({ id: 12, kind: "season", season_no: 2, title: "Season 2" }),
      item({ id: 11, kind: "season", season_no: 1, title: "Season 1" }),
    ],
    "12": [
      item({ id: 22, kind: "episode", episode_no: 2, title: "Two", runtime_s: 1800 }),
      item({ id: 21, kind: "episode", episode_no: 1, title: "One", progress: 0.4 }),
    ],
  };
  const children = (id: Id) => Promise.resolve(tree[String(id)] ?? []);
  const href = (e: ItemSummary) => `/play/${e.id}${e.progress ? "" : "?start=0"}`;

  test("seasons in order with specials last; the playing one is current", async () => {
    const g = await libraryGuide({ show: 10, series: "Show", episode: { id: 22, parent_id: 12, season_no: 2 }, children, href });
    expect(g.seasons.map((s) => s.label)).toEqual(["Season 1", "Season 2", "Specials"]);
    expect(g.season).toBe("12");
    expect(g.episode).toBe("22");
    const eps = await g.seasons[1]!.episodes();
    expect(eps.map((e) => [e.key, e.no, e.href])).toEqual([
      ["21", 1, "/play/21"],
      ["22", 2, "/play/22?start=0"],
    ]);
  });

  test("falls back to the season number when the parent isn't a listed season", async () => {
    const g = await libraryGuide({ show: 10, episode: { id: 99, parent_id: 555, season_no: 1 }, children, href });
    expect(g.season).toBe("11");
  });

  test("a show with episodes straight under it is one season", async () => {
    const flat = (id: Id) =>
      Promise.resolve(String(id) === "5" ? [item({ id: 52, kind: "episode", episode_no: 2 }), item({ id: 51, kind: "episode", episode_no: 1 })] : []);
    const g = await libraryGuide({ show: 5, episode: { id: 51, parent_id: 5 }, children: flat, href });
    expect(g.seasons).toHaveLength(1);
    expect((await g.seasons[0]!.episodes()).map((e) => e.no)).toEqual([1, 2]);
  });
});

describe("IPTV guide", () => {
  test("seasons and episodes in order, empty seasons dropped, links resume", async () => {
    const g = vodGuide({
      series: "Show",
      seasons: [
        { season_no: 2, episodes: [{ id: "b2", episode_no: 2, title: "Episode 2" }, { id: "b1", episode_no: 1, title: "Episode 1", progress: 0.3 }] },
        { season_no: 3, episodes: [] },
        { season_no: 1, name: "Season 1", episodes: [{ id: "a1", episode_no: 1, title: "Pilot" }] },
      ],
      episode: "b2",
      href: (id, progress) => `/vod/play/episode/${id}?series=9${progress ? "" : "&start=0"}`,
    });
    expect(g.seasons.map((s) => s.label)).toEqual(["Season 1", "Season 2"]);
    expect(g.season).toBe("s2");
    const eps = await g.seasons[1]!.episodes();
    expect(eps.map((e) => [e.key, e.href])).toEqual([
      ["b1", "/vod/play/episode/b1?series=9"],
      ["b2", "/vod/play/episode/b2?series=9&start=0"],
    ]);
  });
});
