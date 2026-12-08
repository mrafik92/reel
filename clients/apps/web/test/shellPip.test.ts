import { describe, expect, mock, test } from "bun:test";
import { uiMock } from "./uiMock";

mock.module("@reel/ui", uiMock);
const { pickVideo, stateOf } = await import("../src/lib/shellPip");
type V = Parameters<typeof stateOf>[0] & object;

const video = (over: Partial<V> = {}): V => ({
  paused: false,
  ended: false,
  readyState: 4,
  videoWidth: 1920,
  videoHeight: 1080,
  clientWidth: 400,
  clientHeight: 225,
  ...over,
});

describe("PiP picture (#480)", () => {
  test("the playing video, the largest when several play", () => {
    const preview = video({ clientWidth: 200, clientHeight: 112 });
    const main = video({ clientWidth: 800, clientHeight: 450 });
    expect(pickVideo([preview, main])).toBe(main);
    expect(pickVideo([video({ paused: true }), preview])).toBe(preview);
  });

  test("no picture: nothing playing, no frame yet, or not laid out", () => {
    expect(pickVideo([video({ paused: true })])).toBeNull();
    expect(pickVideo([video({ ended: true })])).toBeNull();
    expect(pickVideo([video({ readyState: 1 })])).toBeNull();
    expect(pickVideo([video({ videoWidth: 0, videoHeight: 0 })])).toBeNull();
    expect(pickVideo([video({ clientWidth: 0, clientHeight: 0 })])).toBeNull();
    expect(pickVideo([])).toBeNull();
  });

  test("a paused picture stays chosen (play/pause in the PiP window)", () => {
    const main = video({ paused: true });
    expect(pickVideo([main], main)).toBe(main);
    // …but not once it left the page
    expect(pickVideo([video({ paused: true })], main)).toBeNull();
    // and a video that starts playing takes over
    const other = video();
    expect(pickVideo([main, other], main)).toBe(other);
  });

  test("state string the shell parses", () => {
    expect(stateOf(null)).toBe("");
    expect(stateOf(video())).toBe("1:1920:1080");
    expect(stateOf(video({ paused: true, videoWidth: 1280, videoHeight: 534 }))).toBe("0:1280:534");
    expect(stateOf(video({ ended: true }))).toBe("0:1920:1080");
  });
});
