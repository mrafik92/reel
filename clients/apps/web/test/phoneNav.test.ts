import { describe, expect, test } from "bun:test";
import { PHONE_BAR, inMore, moreCurrent, moreTiles, type MoreState } from "../src/lib/phoneNav";

const idle: MoreState = { myReel: { count: 0, failed: 0 }, requests: 0, queue: { count: 0, failed: 0 } };

describe("phone bottom bar (#514)", () => {
  test("Home · Movies · Shows · Live TV · Discover, with Search in the top bar instead", () => {
    expect(PHONE_BAR.map((t) => t.label)).toEqual(["Home", "Movies", "Shows", "Live TV", "Discover"]);
    expect(PHONE_BAR.some((t) => t.path === "/search")).toBe(false);
  });

  test("a tab is current on its own pages only", () => {
    const current = (p: string) => PHONE_BAR.filter((t) => t.match(p)).map((t) => t.label);
    expect(current("/")).toEqual(["Home"]);
    expect(current("/discover")).toEqual(["Discover"]);
    expect(current("/live/guide")).toEqual(["Live TV"]);
    expect(current("/moviesx")).toEqual([]);
    expect(current("/search")).toEqual([]);
  });
});

describe("More sheet tiles (#514)", () => {
  test("My Reel · Downloads / Requests · Join with code", () => {
    expect(moreTiles(idle).map((t) => t.id)).toEqual(["my", "downloads", "requests", "join"]);
    expect(moreTiles(idle).find((t) => t.id === "join")!.path).toBeUndefined();
  });

  test("nothing going on: no badges, no progress bar", () => {
    for (const t of moreTiles(idle)) {
      expect(t.badge).toBeUndefined();
      expect(t.progress).toBeUndefined();
    }
    expect(moreTiles(idle).map((t) => t.detail)).toEqual(["List & activity", "Nothing downloading", "Nothing pending", "Watch together"]);
  });

  test("live state: counts, the download's progress and failures", () => {
    const [my, dl, req] = moreTiles({
      myReel: { count: 11, failed: 0 },
      requests: 10,
      queue: { count: 2, failed: 1, active: { progress: 0.429 } },
    });
    expect(my!.badge).toBe("11");
    expect(dl!.detail).toBe("42% · 2 active");
    expect(dl!.progress).toBeCloseTo(0.429);
    // Failures only count once nothing is downloading.
    expect(dl!.badge).toBeUndefined();
    expect(req!.badge).toBe("10");
    expect(req!.detail).toBe("10 in progress");
  });

  test("only failures left: the tiles say so with a ! badge", () => {
    const [my, dl] = moreTiles({ myReel: { count: 0, failed: 2 }, requests: 0, queue: { count: 0, failed: 2 } });
    expect(my!.badge).toBe("!");
    expect(dl!.badge).toBe("!");
    expect(dl!.detail).toBe("2 failed");
  });

  test("progress stays between 0 and 1", () => {
    const dl = moreTiles({ ...idle, queue: { count: 1, failed: 0, active: { progress: 1.4 } } })[1]!;
    expect(dl.progress).toBe(1);
    expect(dl.detail).toBe("100% · 1 active");
  });

  test("the current page's tile, and when the More tab is current", () => {
    expect(moreCurrent("/my")).toBe("my");
    expect(moreCurrent("/watch")).toBe("my");
    expect(moreCurrent("/watch/ABCD")).toBeUndefined();
    expect(moreCurrent("/downloads")).toBe("downloads");
    expect(moreCurrent("/requests")).toBe("requests");
    expect(moreCurrent("/discover")).toBeUndefined();
    expect(inMore("/settings/playback")).toBe(true);
    expect(inMore("/admin/users")).toBe(true);
    expect(inMore("/dev/rings")).toBe(true);
    expect(inMore("/requests")).toBe(true);
    expect(inMore("/discover")).toBe(false);
    expect(inMore("/")).toBe(false);
  });
});
