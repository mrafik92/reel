import { expect, test } from "bun:test";
import { installStaleBuildReload, RELOAD_GUARD_MS, shouldReload } from "../src/lib/staleBuild";

test("reloads unless it already reloaded within the guard window (#347)", () => {
  expect(shouldReload(1_000_000, null)).toBe(true);
  expect(shouldReload(1_000_000, 1_000_000 - RELOAD_GUARD_MS - 1)).toBe(true);
  expect(shouldReload(1_000_000, 1_000_000 - 5_000)).toBe(false);
  expect(shouldReload(1_000_000, Number.NaN)).toBe(true);
  expect(shouldReload(1_000_000, 2_000_000)).toBe(true); // clock went backwards
});

function host() {
  const target = new EventTarget();
  const store = new Map<string, string>();
  let reloads = 0;
  const w = {
    addEventListener: target.addEventListener.bind(target),
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    } as unknown as Storage,
    location: { reload: () => void reloads++ },
  };
  installStaleBuildReload(w);
  const fail = () => {
    const e = new Event("vite:preloadError", { cancelable: true });
    target.dispatchEvent(e);
    return e.defaultPrevented;
  };
  return { fail, reloads: () => reloads };
}

test("a failed chunk load reloads the page once, then lets the next failure surface", () => {
  const h = host();
  expect(h.fail()).toBe(true);
  expect(h.reloads()).toBe(1);
  // the reload didn't help (same session, seconds later): don't loop
  expect(h.fail()).toBe(false);
  expect(h.reloads()).toBe(1);
});
