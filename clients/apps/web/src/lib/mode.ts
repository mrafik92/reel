import { isTvUserAgent } from "@reel/ui";
import { chooseFlag } from "./flag";

function flag(name: string, envOn: boolean): boolean {
  const key = `reel.${name}`;
  let q: string | null = null;
  let stored: string | null = null;
  try {
    q = new URLSearchParams(location.search).get(name);
  } catch {
    /* ignore */
  }
  try {
    stored = sessionStorage.getItem(key);
  } catch {
    /* storage disabled */
  }
  const choice = chooseFlag(q, stored, envOn);
  try {
    if (choice.store) sessionStorage.setItem(key, choice.store);
  } catch {
    /* storage disabled */
  }
  return choice.on;
}

/** Mock data mode: `?mock=1` or `VITE_MOCK=1`. `?mock=0` turns it off. Either is kept for the session. */
export const MOCK = flag("mock", import.meta.env.VITE_MOCK === "1");

/** 10-foot mode: TV user agents, `VITE_TARGET=tv`, or `?tv=1` for previewing in a desktop browser. */
export const TV = flag("tv", import.meta.env.VITE_TARGET === "tv") || isTvUserAgent();

/**
 * The streaming-style interface of epic #349: Home with the billboard, tiles and snapped rows, the Shows
 * and Movies tabs and the category pages. On for everyone since #415. `?next=0` (kept for the session)
 * brings back the previous Home and puts the browsers back at `/movies` and `/shows`, as a way back until
 * the device pass (#360); `?next=1` returns. A build with `VITE_NEXT=0` has it off by default.
 */
export const NEXT = flag("next", import.meta.env.VITE_NEXT !== "0");

/** Packaged TV apps load from file:// — hash routing works there without a server fallback. */
export const HASH_ROUTING = typeof location !== "undefined" && location.protocol === "file:";

/** Build an in-app href that works in both history and hash routing. */
export function href(path: string): string {
  return HASH_ROUTING ? "#" + path : path;
}
