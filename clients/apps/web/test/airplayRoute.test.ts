import { describe, expect, test } from "bun:test";
import { AIRPLAY_ROUTE_EVENT, watchAirplayRoute, type AirplayElement } from "../src/lib/casting/airplayRoute";

/** A <video> stand-in whose AirPlay route the test flips. */
function fakeVideo() {
  const fns = new Set<() => void>();
  const el: AirplayElement & { route(on: boolean): void; listeners(): number } = {
    webkitCurrentPlaybackTargetIsWireless: true,
    addEventListener: (t, fn) => t === AIRPLAY_ROUTE_EVENT && fns.add(fn),
    removeEventListener: (t, fn) => t === AIRPLAY_ROUTE_EVENT && fns.delete(fn),
    route(on) {
      this.webkitCurrentPlaybackTargetIsWireless = on;
      fns.forEach((f) => f());
    },
    listeners: () => fns.size,
  };
  return el;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("AirPlay route watch (#381)", () => {
  test("a drop that comes back within the grace (a source swap) doesn't end the cast", async () => {
    const v = fakeVideo();
    let drops = 0;
    watchAirplayRoute(v, () => drops++, 40);
    v.route(false);
    await wait(10);
    v.route(true);
    await wait(60);
    expect(drops).toBe(0);
  });

  test("a lasting drop ends the cast once", async () => {
    const v = fakeVideo();
    let drops = 0;
    watchAirplayRoute(v, () => drops++, 40);
    v.route(false);
    v.route(false);
    await wait(60);
    expect(drops).toBe(1);
  });

  test("unwatching cancels a pending drop and removes the listener", async () => {
    const v = fakeVideo();
    let drops = 0;
    const off = watchAirplayRoute(v, () => drops++, 40);
    v.route(false);
    off();
    await wait(60);
    expect(drops).toBe(0);
    expect(v.listeners()).toBe(0);
  });
});
