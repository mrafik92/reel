import { describe, expect, test } from "bun:test";
import { HlsJsAdapter, WebOsAdapter, type PlayerAdapter } from "../src/player";

class TestVideo extends EventTarget {
  currentTime = 0;
  duration = 90;
  paused = true;
  ended = false;
  readyState = 4;
  error = null;
  canPlayType() { return ""; }
  removeAttribute() {}
  querySelectorAll() { return []; }
  appendChild() {}
  load() {}
}

// The webOS app's native pipeline (#131) and the LG TV browser on hls.js (#468) both play without
// firing `timeupdate`.
const adapters: [string, (v: HTMLVideoElement) => PlayerAdapter][] = [
  ["WebOsAdapter", (v) => new WebOsAdapter(v)],
  ["HlsJsAdapter", (v) => new HlsJsAdapter(v)],
];

describe("the position moves on engines without timeupdate", () => {
  for (const [name, make] of adapters) {
    test(`${name}: publishes the element's position while it plays`, async () => {
      const video = new TestVideo();
      const player = make(video as unknown as HTMLVideoElement);
      const updates: number[] = [];
      player.on("timeupdate", ({ positionSec }) => updates.push(positionSec));

      try {
        video.paused = false;
        video.dispatchEvent(new Event("playing"));
        video.currentTime = 12;
        await Bun.sleep(300);
        expect(updates).toEqual([12]);

        video.paused = true;
        video.dispatchEvent(new Event("pause"));
        video.currentTime = 20;
        await Bun.sleep(300);
        expect(updates).toEqual([12]);

        // A seek while paused reports the new spot once.
        video.currentTime = 40;
        video.dispatchEvent(new Event("seeked"));
        expect(updates).toEqual([12, 40]);
      } finally {
        player.destroy();
      }
    });

    test(`${name}: starts on play and stays quiet where timeupdate fires`, async () => {
      const video = new TestVideo();
      const player = make(video as unknown as HTMLVideoElement);
      const updates: number[] = [];
      player.on("timeupdate", ({ positionSec }) => updates.push(positionSec));

      try {
        video.paused = false;
        video.dispatchEvent(new Event("play"));
        video.currentTime = 5;
        video.dispatchEvent(new Event("timeupdate"));
        await Bun.sleep(300);
        // The element reported 5 itself: the clock adds nothing.
        expect(updates).toEqual([5]);
        video.currentTime = 5.25;
        await Bun.sleep(300);
        expect(updates).toEqual([5, 5.25]);
      } finally {
        player.destroy();
      }
    });

    test(`${name}: stops for good on destroy`, async () => {
      const video = new TestVideo();
      const player = make(video as unknown as HTMLVideoElement);
      const updates: number[] = [];
      player.on("timeupdate", ({ positionSec }) => updates.push(positionSec));
      player.destroy();
      video.paused = false;
      video.dispatchEvent(new Event("playing"));
      video.currentTime = 30;
      await Bun.sleep(300);
      expect(updates).toEqual([]);
    });
  }
});
