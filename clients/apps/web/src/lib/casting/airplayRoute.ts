/** Fired on a media element when Safari moves it to or from an AirPlay receiver. */
export const AIRPLAY_ROUTE_EVENT = "webkitcurrentplaybacktargetiswirelesschanged";

/**
 * How long the route may stay off before the cast counts as ended. Safari drops the route for a
 * moment whenever the routed <video> changes source, which the player does as AirPlay starts
 * (it swaps in the receiver's stream) and on every reload (#381).
 */
export const AIRPLAY_DROP_GRACE_MS = 6000;

export interface AirplayElement {
  webkitCurrentPlaybackTargetIsWireless?: boolean;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
}

/**
 * Calls `onDrop` once the element has left the AirPlay receiver for `graceMs` without coming
 * back. A route that returns within the grace (a source swap) is ignored. Returns the unwatch.
 */
export function watchAirplayRoute(el: AirplayElement, onDrop: () => void, graceMs = AIRPLAY_DROP_GRACE_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const onChange = () => {
    if (el.webkitCurrentPlaybackTargetIsWireless) return clear();
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!el.webkitCurrentPlaybackTargetIsWireless) onDrop();
    }, graceMs);
  };
  el.addEventListener(AIRPLAY_ROUTE_EVENT, onChange);
  return () => {
    clear();
    el.removeEventListener(AIRPLAY_ROUTE_EVENT, onChange);
  };
}
