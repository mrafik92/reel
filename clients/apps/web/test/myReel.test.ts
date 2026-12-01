import { expect, test } from "bun:test";
import type { DownloadItem, RequestDto } from "../src/api/types";
import { canRequest, downloadTiles, myReelRows, requestTiles, SEE_ALL } from "../src/lib/myReel";

const req = (id: number, extra: Partial<RequestDto> = {}): RequestDto => ({
  id, tmdb_id: 100 + id, media_type: "movie", status: "downloading", title: `T${id}`,
  created_at: 1000 + id, updated_at: 1000 + id, user_id: 2, ...extra,
});
const dl = (id: string, extra: Partial<DownloadItem> = {}): DownloadItem => ({
  id, arr_server_id: 1, arr_name: "Sonarr", media_type: "tv", title: "Pack", download_id: id,
  state: "downloading", progress: 0.5, ...extra,
});

test("the rows are My List, Continue watching, Requests and Downloads; no Requests without request rights", () => {
  expect(myReelRows(true)).toEqual(["mylist", "continue", "requests", "downloads"]);
  expect(myReelRows(false)).toEqual(["mylist", "continue", "downloads"]);
});

test("request rights: admins always, users by permission, older servers without permissions yes", () => {
  expect(canRequest({ role: "admin", permissions: { can_request: false } })).toBe(true);
  expect(canRequest({ role: "user", permissions: { can_request: false } })).toBe(false);
  expect(canRequest({ role: "user", permissions: { can_request: true } })).toBe(true);
  expect(canRequest({ role: "user" })).toBe(true);
  expect(canRequest(null)).toBe(false);
});

test("each row with a full page has a See all destination", () => {
  expect(SEE_ALL).toEqual({ mylist: "/my/list", continue: undefined, requests: "/requests", downloads: "/downloads" });
});

test("requests on their way come first, newest change first; declined ones stay on the full page", () => {
  const list = [
    req(1, { status: "available", updated_at: 5000 }),
    req(2, { status: "requested", updated_at: 2000 }),
    req(3, { status: "declined", updated_at: 9000 }),
    req(4, { status: "queued", updated_at: 3000 }),
  ];
  const tiles = requestTiles(list, () => undefined);
  expect(tiles.map((t) => t.request.id)).toEqual([4, 2, 1]);
  expect(tiles.find((t) => t.request.id === 1)!.progress).toBe(1);
});

test("live progress wins, but only for the same request", () => {
  const list = [req(1, { status: "queued" }), req(2, { status: "queued" })];
  const live = (tmdb: number) =>
    tmdb === 101 ? { request_id: "1", state: "downloading" as const, progress: 0.4 } : { request_id: 99, state: "available" as const, progress: 1 };
  const tiles = requestTiles(list, live);
  expect(tiles.map((t) => [t.request.id, t.state, t.progress])).toEqual([[2, "queued", 0], [1, "downloading", 0.4]]);
});

test("rows stop at the limit, and a season pack is one download", () => {
  expect(requestTiles(Array.from({ length: 30 }, (_, i) => req(i + 1)), () => undefined)).toHaveLength(20);
  expect(downloadTiles([dl("A"), dl("1:2", { download_id: "a" }), dl("B")])).toHaveLength(2);
});
