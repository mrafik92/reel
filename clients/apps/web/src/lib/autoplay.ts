import { createSignal } from "solid-js";
import type { DecideResponse } from "../api";

/**
 * Auto-play the next episode (#535): a switch in the player, on by default and remembered per
 * device, and the moment the "Up next" card starts counting down.
 */

/** How long the Up next card counts down before the next episode opens. */
export const UP_NEXT_SECONDS = 10;

const KEY = "reel.player.autoplayNext";
const [autoplayNext, setSignal] = createSignal(read());
export { autoplayNext };

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export function setAutoplayNext(on: boolean): void {
  setSignal(on);
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* private mode: it lasts for this page only */
  }
}

/**
 * Where the Up next card appears: when the last credits marker starts, or `UP_NEXT_SECONDS`
 * before the end when the file has none. Undefined while the length is unknown.
 */
export function upNextAt(markers: DecideResponse["skip_markers"], duration: number): number | undefined {
  if (!(duration > UP_NEXT_SECONDS)) return undefined;
  const credits = markers?.filter((m) => m.kind === "credits" && m.start_s < duration).sort((a, b) => b.start_s - a.start_s)[0];
  return credits ? Math.min(credits.start_s, duration - UP_NEXT_SECONDS) : duration - UP_NEXT_SECONDS;
}
