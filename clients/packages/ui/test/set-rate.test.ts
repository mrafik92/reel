import { describe, expect, test } from "bun:test";
import { AvPlayAdapter, HlsJsAdapter, WebOsAdapter, setVideoRate, type PlayerAdapter } from "../src/player";

/** A `<video>` stand-in with the rate properties the adapters touch (#385). */
class RateVideo extends EventTarget {
  currentTime = 0;
  duration = 5400;
  paused = true;
  ended = false;
  readyState = 4;
  error = null;
  defaultPlaybackRate = 1;
  preservesPitch = true;
  rates: number[] = [];
  private rate = 1;
  /** Rates the engine refuses (throws NotSupportedError). */
  refuse = new Set<number>();
  get playbackRate(): number {
    return this.rate;
  }
  set playbackRate(r: number) {
    if (this.refuse.has(r)) throw new DOMException("rate", "NotSupportedError");
    this.rate = r;
    this.rates.push(r);
  }
  canPlayType() { return ""; }
  removeAttribute() {}
  querySelectorAll() { return []; }
  appendChild() {}
  /** A new source resets the rate to the default one (HTML spec). */
  load() {
    this.rate = this.defaultPlaybackRate;
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

const adapters: [string, (v: HTMLVideoElement) => PlayerAdapter][] = [
  ["HlsJsAdapter (direct play, native HLS, hls.js)", (v) => new HlsJsAdapter(v)],
  ["WebOsAdapter", (v) => new WebOsAdapter(v)],
];

describe("PlayerAdapter.setRate (#385)", () => {
  for (const [name, make] of adapters) {
    test(`${name}: sets playbackRate, returns true, and goes back to 1`, () => {
      const v = new RateVideo();
      const a = make(v as unknown as HTMLVideoElement);
      expect(a.setRate?.(1.05)).toBe(true);
      expect(v.playbackRate).toBe(1.05);
      expect(a.setRate?.(0.95)).toBe(true);
      expect(v.playbackRate).toBe(0.95);
      expect(a.setRate?.(1)).toBe(true);
      expect(v.playbackRate).toBe(1);
      // The correction is temporary: the viewer's own speed (defaultPlaybackRate) is untouched,
      // and pitch is left to the browser (preserved by default).
      expect(v.defaultPlaybackRate).toBe(1);
      expect(v.preservesPitch).toBe(true);
      a.destroy();
    });

    test(`${name}: the same rate again doesn't touch the element; bad rates are refused`, () => {
      const v = new RateVideo();
      const a = make(v as unknown as HTMLVideoElement);
      a.setRate?.(1.05);
      a.setRate?.(1.05);
      expect(v.rates).toEqual([1.05]);
      expect(a.setRate?.(0)).toBe(false);
      expect(a.setRate?.(-1)).toBe(false);
      expect(a.setRate?.(NaN)).toBe(false);
      expect(a.setRate?.(Infinity)).toBe(false);
      expect(v.playbackRate).toBe(1.05);
      a.destroy();
    });
  }

  test("a rate the engine refuses returns false", () => {
    const v = new RateVideo();
    v.refuse.add(1.05);
    expect(setVideoRate(v as unknown as HTMLVideoElement, 1.05)).toBe(false);
    expect(v.playbackRate).toBe(1);
  });

  test("HlsJsAdapter: a correction doesn't change the viewer's speed a new source starts at", () => {
    const v = new RateVideo();
    v.defaultPlaybackRate = 1.5; // the viewer chose 1.5× in the speed menu
    v.playbackRate = 1.5;
    const a = new HlsJsAdapter(v as unknown as HTMLVideoElement);
    a.setRate(1.05);
    expect(v.defaultPlaybackRate).toBe(1.5);
    v.load();
    expect(v.playbackRate).toBe(1.5);
    a.destroy();
  });

  test("HlsJsAdapter: false once destroyed", () => {
    const v = new RateVideo();
    const a = new HlsJsAdapter(v as unknown as HTMLVideoElement);
    a.destroy();
    expect(a.setRate(1.05)).toBe(false);
  });

  test("AvPlayAdapter: no 0.95 / 1.05 speeds, so it answers false and leaves the player alone", () => {
    const calls: string[] = [];
    const av = new Proxy({} as AVPlay, {
      get: (_t, k) => (...args: unknown[]) => {
        calls.push(`${String(k)}:${args.join(",")}`);
      },
    });
    const a = new AvPlayAdapter(undefined, () => av);
    expect(a.setRate(1.05)).toBe(false);
    expect(a.setRate(0.95)).toBe(false);
    expect(a.setRate(1)).toBe(false);
    expect(calls).toEqual([]);
    a.destroy();
  });
});
