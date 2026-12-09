import { describe, expect, test } from "bun:test";
import { parseSavedCast, SAVED_CAST_MAX_AGE_MS, savedStream, type SavedCast } from "../src/lib/casting/saved";

const NOW = 1_800_000_000_000;
const stream = {
  sessionId: "s1",
  url: "http://10.0.0.2:8420/api/v1/direct/7?s=s1",
  contentType: "video/mp4",
  fmp4: false,
  live: false,
  audio: [{ index: 1, title: "English" }],
  subtitles: [],
};
const base = (over: Partial<SavedCast> = {}): SavedCast => ({
  v: 1,
  target: { kind: "dlna", id: "phone:uuid:lg", name: "[LG] webOS TV OLED65B36LA" },
  meta: { key: "item:161", title: "The Hunchback, Soul of Paris", route: "/play/161" },
  audio: 1,
  sub: -1,
  position: 127,
  stream,
  at: NOW - 60_000,
  ...over,
});
const parse = (v: unknown, now = NOW) => parseSavedCast(typeof v === "string" ? v : JSON.stringify(v), now);

describe("parseSavedCast (#521)", () => {
  test("a phone-DLNA cast with its stream comes back as saved", () => {
    expect(parse(base())).toEqual(base());
  });

  test("a server-DLNA cast needs its cast session, not a stream", () => {
    const server = base({ target: { kind: "dlna", id: "uuid:lg", name: "TV" }, stream: undefined });
    expect(parse(server)).toBeUndefined();
    expect(parse({ ...server, castSession: "cast-1" })?.castSession).toBe("cast-1");
  });

  test("Chromecast needs the stream the receiver is fetching", () => {
    const cc = base({ target: { kind: "chromecast", id: "chromecast", name: "Living room" } });
    expect(parse(cc)?.target.kind).toBe("chromecast");
    expect(parse({ ...cc, stream: undefined })).toBeUndefined();
  });

  test("stale, future, AirPlay, other versions and junk are dropped", () => {
    expect(parse(base({ at: NOW - SAVED_CAST_MAX_AGE_MS - 1 }))).toBeUndefined();
    expect(parse(base({ at: NOW + 5 * 60_000 }))).toBeUndefined();
    expect(parse({ ...base(), target: { kind: "airplay", id: "airplay", name: "AirPlay" } })).toBeUndefined();
    expect(parse({ ...base(), v: 2 })).toBeUndefined();
    expect(parse("{not json")).toBeUndefined();
    expect(parse(null)).toBeUndefined();
    expect(parseSavedCast(null, NOW)).toBeUndefined();
    expect(parse({ ...base(), meta: { title: "x" } })).toBeUndefined();
  });

  test("savedStream keeps the data and drops the live hooks", () => {
    const live = { ...stream, live: true, keepAlive: () => undefined, release: () => undefined };
    const s = savedStream(live);
    expect(s).toEqual({ ...stream, live: true });
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
});
