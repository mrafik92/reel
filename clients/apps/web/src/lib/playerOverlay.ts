/**
 * The player's spinner overlay: buffering, and the reason of an automatic recovery (#133).
 * Player.tsx feeds it the adapter's events for the current source.
 */
export interface OverlayState {
  buffering: boolean;
  /** "Reconnecting to the server" etc. while a restart or adapter recovery runs. */
  recovering?: string;
  /** Position of the previous `time` event from this source. */
  lastPos?: number;
}

export type OverlayEvent =
  | { type: "play" }
  | { type: "buffering"; on: boolean }
  | { type: "recovering"; reason?: string }
  | { type: "time"; pos: number; paused: boolean; seeking: boolean };

/** Larger jumps between two reports are seeks, not playback (timeupdate fires every ~250 ms). */
const MAX_STEP_S = 2;

export function overlayStep(s: OverlayState, e: OverlayEvent): OverlayState {
  switch (e.type) {
    case "play":
      return { ...s, buffering: false };
    case "buffering":
      return { ...s, buffering: e.on };
    case "recovering":
      return { ...s, recovering: e.reason };
    case "time": {
      // The picture moves: whatever the element did or didn't report (webOS can miss `playing`
      // after `waiting`, and a restart may land a little before its start point), it isn't
      // buffering or recovering. A seek jump, a pause or a stuck clock is not motion.
      const step = s.lastPos == null ? 0 : e.pos - s.lastPos;
      const moving = !e.paused && !e.seeking && step > 0 && step < MAX_STEP_S;
      return moving ? { buffering: false, recovering: undefined, lastPos: e.pos } : { ...s, lastPos: e.pos };
    }
  }
}
