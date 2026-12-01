import { describe, expect, test } from "bun:test";
import { overlayStep, type OverlayEvent, type OverlayState } from "../src/lib/playerOverlay";

const run = (s: OverlayState, events: OverlayEvent[]) => events.reduce(overlayStep, s);
const time = (pos: number, o: Partial<Extract<OverlayEvent, { type: "time" }>> = {}): OverlayEvent =>
  ({ type: "time", pos, paused: false, seeking: false, ...o });
/** What `start()` sets when the player reopens the session after a failure. */
const restarting: OverlayState = { buffering: true, recovering: "Reconnecting to the server" };
const visible = (s: OverlayState) => s.buffering || !!s.recovering;

describe("overlay after a recovery (#133)", () => {
  test("the restarted stream plays but the element never fires `playing` after `waiting` (webOS)", () => {
    const s = run(restarting, [
      { type: "play" },
      { type: "buffering", on: true }, // waiting while the new session's first segments arrive
      { type: "recovering", reason: "Restarting the video decoder" }, // adapter-level step
      time(3598.1), // hls.js lands on the segment start, before 3600 s
      time(3598.4),
      time(3598.7),
    ]);
    expect(visible(s)).toBe(false);
  });

  test("frames moving clears a restart even before the position passes the restart point", () => {
    const s = run(restarting, [{ type: "play" }, time(99.0), time(99.25)]);
    expect(s).toMatchObject({ buffering: false, recovering: undefined });
  });

  test("a desktop recovery that ends with `playing` still clears", () => {
    const s = run(restarting, [{ type: "play" }, { type: "buffering", on: true }, { type: "buffering", on: false }, time(10), time(10.3)]);
    expect(visible(s)).toBe(false);
  });
});

describe("the overlay stays while nothing plays", () => {
  test("one position report is not motion (it may be the restart's start point)", () => {
    expect(visible(run(restarting, [time(50)]))).toBe(true);
  });
  test("a seek jump while waiting is not motion", () => {
    const s = run({ buffering: true }, [time(10), time(600, { seeking: true }), time(600.4, { seeking: true })]);
    expect(s.buffering).toBe(true);
    expect(run({ buffering: true }, [time(10), time(600)]).buffering).toBe(true);
  });
  test("paused or stuck positions are not motion", () => {
    expect(run({ buffering: true }, [time(10, { paused: true }), time(10.3, { paused: true })]).buffering).toBe(true);
    expect(run({ buffering: true }, [time(10), time(10), time(10)]).buffering).toBe(true);
  });
  test("going backwards (a loop or a seek back) is not motion", () => {
    expect(run({ buffering: true }, [time(10), time(9.5)]).buffering).toBe(true);
  });
});
