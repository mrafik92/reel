import type { CastFrameworkState, SdkStatus } from "./chromecast";

/**
 * The "Chromecast or Google TV" row in Play on…. Once the Cast SDK has loaded the row stays
 * enabled whatever the framework's cast state says (#378): Chrome (at least 158 on macOS)
 * doesn't look for Cast devices until its own picker opens, so `NO_DEVICES_AVAILABLE` only
 * means "not looked yet", and the picker does the search and says when nothing is there.
 */
export function chromecastRow(
  status: SdkStatus,
  state: CastFrameworkState,
  current: boolean,
  unavailableWhy: string,
  /** The Reel Web app's own Cast (#485): Android's picker, not Chrome's. */
  native = false,
): { enabled: boolean; detail: string } {
  if (status === "idle" || status === "loading") return { enabled: false, detail: "Loading Google Cast…" };
  if (status === "unavailable") return { enabled: false, detail: unavailableWhy || "Not available in this browser" };
  if (state === "CONNECTED") return { enabled: true, detail: current ? "Playing now" : "Connected — tap to play here" };
  if (state === "CONNECTING") return { enabled: true, detail: "Connecting…" };
  if (native) return { enabled: true, detail: "Pick your TV in the next step" };
  if (state === "NO_DEVICES_AVAILABLE") return { enabled: true, detail: "Chrome looks for your Chromecast in the next step" };
  return { enabled: true, detail: "Pick your Chromecast in the next step" };
}
