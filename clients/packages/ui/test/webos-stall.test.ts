import { describe, expect, jest, test } from "bun:test";
import { WebOsAdapter } from "../src/player";
import { tvServerProfile, withoutDirectPlay } from "../src/profile";

class TestVideo extends EventTarget {
  currentTime = 0;
  duration = 5400;
  paused = true;
  ended = false;
  readyState = 0;
  removeAttribute() {}
  querySelectorAll() { return []; }
  appendChild() {}
  load() {}
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
}

function setup() {
  jest.useFakeTimers();
  const warn = console.warn;
  console.warn = () => undefined;
  const video = new TestVideo();
  const player = new WebOsAdapter(video as unknown as HTMLVideoElement);
  const errors: string[] = [];
  player.on("error", (e) => { if (e.fatal) errors.push(e.message); });
  const done = () => {
    player.destroy();
    console.warn = warn;
    jest.useRealTimers();
  };
  return { video, player, errors, done };
}

describe("WebOsAdapter stall watchdog (#258)", () => {
  test("a direct-play start that never loads reports a fatal error after 25 s", async () => {
    const { player, errors, done } = setup();
    try {
      await player.load("http://s/api/v1/stream/x/direct", { autoplay: true });
      jest.advanceTimersByTime(24_000);
      expect(errors).toEqual([]);
      jest.advanceTimersByTime(2_000);
      expect(errors).toEqual(["The stream stopped loading"]);
      jest.advanceTimersByTime(60_000);
      expect(errors.length).toBe(1);
    } finally {
      done();
    }
  });

  test("stuck mid-film without a waiting event (connection reset): error; moving or paused: none", async () => {
    const { video, player, errors, done } = setup();
    try {
      await player.load("http://s/api/v1/stream/x/direct", { autoplay: true, startPositionSec: 700 });
      video.readyState = 4;
      video.currentTime = 700;
      video.dispatchEvent(new Event("playing"));
      // Playing normally for a minute: the clock sees the position move.
      for (let i = 0; i < 240; i++) {
        video.currentTime += 0.25;
        jest.advanceTimersByTime(250);
      }
      expect(errors).toEqual([]);
      // Paused by the viewer for a long time: not a stall.
      player.pause();
      jest.advanceTimersByTime(120_000);
      expect(errors).toEqual([]);
      // Playing again, then the position freezes (the TV dropped the connection).
      await player.play();
      video.dispatchEvent(new Event("playing"));
      jest.advanceTimersByTime(26_000);
      expect(errors).toEqual(["The stream stopped loading"]);
    } finally {
      done();
    }
  });

  test("a wait that recovers clears the watchdog", async () => {
    const { video, player, errors, done } = setup();
    try {
      await player.load("http://s/api/v1/stream/x/direct", { autoplay: true });
      video.readyState = 4;
      video.dispatchEvent(new Event("playing"));
      video.dispatchEvent(new Event("waiting"));
      jest.advanceTimersByTime(10_000);
      video.dispatchEvent(new Event("playing"));
      for (let i = 0; i < 160; i++) {
        video.currentTime += 0.25;
        jest.advanceTimersByTime(250);
      }
      expect(errors).toEqual([]);
    } finally {
      done();
    }
  });
});

describe("withoutDirectPlay (#258)", () => {
  test("a TV preset becomes its full profile with no container accepted as is", () => {
    const r = withoutDirectPlay({ preset: "webos" });
    expect("profile" in r && r.profile).toEqual({ ...tvServerProfile("webos"), name: "webos-no-direct", containers: [] });
  });
  test("a custom profile keeps everything but its containers", () => {
    const p = { ...tvServerProfile("tizen"), name: "tizen-custom", max_width: 1920, max_height: 1080 };
    expect(withoutDirectPlay({ profile: p })).toEqual({ profile: { ...p, containers: [] } });
  });
  test("other presets are left alone", () => {
    expect(withoutDirectPlay({ preset: "web_safari" })).toEqual({ preset: "web_safari" });
  });
});
