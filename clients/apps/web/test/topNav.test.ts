import { expect, test } from "bun:test";
import type { DownloadItem } from "../src/api/types";
import { currentTab, myReelActivity, myReelBadge, TABS } from "../src/lib/topNav";

const dl = (id: string, extra: Partial<DownloadItem> = {}): DownloadItem => ({
  id, arr_server_id: 1, arr_name: "Radarr", media_type: "movie", title: "Low Orbit",
  download_id: id, state: "downloading", progress: 0.4, ...extra,
});

test("the tabs are Home, Shows, Movies, Live TV, Discover and My Reel, in that order", () => {
  expect(TABS.map((t) => t.label)).toEqual(["Home", "Shows", "Movies", "Live TV", "Discover", "My Reel"]);
  expect(TABS.map((t) => t.path)).toEqual(["/", "/shows", "/movies", "/live", "/discover", "/my"]);
});

test("each page belongs to at most one tab", () => {
  expect(currentTab("/")?.id).toBe("home");
  expect(currentTab("/shows")?.id).toBe("shows");
  expect(currentTab("/movies")?.id).toBe("movies");
  // The tabs' browsers and category pages (#357) belong to their tab.
  expect(currentTab("/movies/all")?.id).toBe("movies");
  expect(currentTab("/shows/all")?.id).toBe("shows");
  expect(currentTab("/movies/category/drama")?.id).toBe("movies");
  expect(currentTab("/shows/category/drama")?.id).toBe("shows");
  expect(currentTab("/live/guide")?.id).toBe("live");
  expect(currentTab("/discover")?.id).toBe("discover");
  expect(currentTab("/my")?.id).toBe("my");
  // Requests and Downloads live inside My Reel now.
  expect(currentTab("/requests")?.id).toBe("my");
  expect(currentTab("/downloads")?.id).toBe("my");
  for (const p of ["/search", "/settings/playback", "/admin", "/item/3", "/vod/movie/1", "/moviesx", "/mystery"]) {
    expect(currentTab(p)).toBeUndefined();
  }
});

test("My Reel counts a requested title that is downloading once", () => {
  const a = myReelActivity(
    [{ tmdb_id: 10, state: "downloading" }, { tmdb_id: 11, state: "pending" }, { tmdb_id: 12, state: "available" }, { tmdb_id: 13, state: "declined" }],
    [dl("a", { tmdb_id: 10 }), dl("b", { tmdb_id: 20 }), dl("c", { tmdb_id: null })],
  );
  // 10 (request + download), 11 (request), 20 (download), c (download without TMDB id)
  expect(a).toEqual({ count: 4, failed: 0 });
  expect(myReelBadge(a)).toBe("4");
});

test("a season pack is one download, and failures only show when nothing else is active", () => {
  const pack = [dl("1:1", { download_id: "PACK", tmdb_id: null }), dl("1:2", { download_id: "pack", tmdb_id: null })];
  expect(myReelActivity([], pack).count).toBe(1);
  const failed = myReelActivity([], [dl("x", { state: "failed" })]);
  expect(failed).toEqual({ count: 0, failed: 1 });
  expect(myReelBadge(failed)).toBe("!");
  expect(myReelBadge(myReelActivity([], []))).toBe("");
});
