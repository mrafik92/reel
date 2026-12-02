import { describe, expect, test } from "bun:test";
import { HlsJsAdapter, WebOsAdapter, type PlayerAdapter } from "../src/player";

/** Just enough `<video>` for the event wiring. */
class EvVideo extends EventTarget {
  currentTime = 0;
  duration = 120;
  paused = true;
  ended = false;
  readyState = 4;
  error = null;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  canPlayType() { return ""; }
  removeAttribute() {}
  querySelectorAll() { return []; }
  appendChild() {}
  load() {}
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
}

const adapters: [string, (v: HTMLVideoElement) => PlayerAdapter][] = [
  ["HlsJsAdapter", (v) => new HlsJsAdapter(v)],
  ["WebOsAdapter", (v) => new WebOsAdapter(v)],
];

describe("a stall that ends while paused (#388)", () => {
  for (const [name, make] of adapters) {
    test(`${name}: canplay ends buffering without a playing event`, () => {
      const v = new EvVideo();
      const a = make(v as unknown as HTMLVideoElement);
      const seen: boolean[] = [];
      a.on("buffering", (b) => seen.push(b));
      // Playing, a seek stalls (`waiting`), then a watch-together room pauses the player before the
      // data arrives: no `playing` follows, only `canplay`.
      v.dispatchEvent(new Event("waiting"));
      v.paused = true;
      v.dispatchEvent(new Event("pause"));
      v.dispatchEvent(new Event("canplay"));
      expect(seen).toEqual([true, false]);
    });
  }
});
