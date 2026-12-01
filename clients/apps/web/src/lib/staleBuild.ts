/**
 * A page left open across a deploy (the TV and Android apps keep one page for hours) still runs
 * the old bundle, and the lazily loaded pages of that build are gone from the server (#347). Vite
 * reports the failed import as `vite:preloadError`: reload once to pick up the new build. A second
 * failure within a minute is left to surface, so a chunk that is really broken can't loop.
 */
const KEY = "reel.staleBuildReloadAt";
export const RELOAD_GUARD_MS = 60_000;

export function shouldReload(now: number, last: number | null): boolean {
  return last === null || !Number.isFinite(last) || now < last || now - last > RELOAD_GUARD_MS;
}

type Host = Pick<Window, "addEventListener" | "sessionStorage"> & { location: { reload(): void } };

export function installStaleBuildReload(w: Host = window): void {
  w.addEventListener("vite:preloadError", (e: Event) => {
    let last: number | null = null;
    try {
      const v = w.sessionStorage.getItem(KEY);
      last = v === null ? null : Number(v);
    } catch {
      // storage unavailable: fall through and reload once
    }
    const now = Date.now();
    if (!shouldReload(now, last)) return;
    try {
      w.sessionStorage.setItem(KEY, String(now));
    } catch {
      // without storage there's no loop guard; Vite only fires this on a failed chunk load
    }
    e.preventDefault();
    w.location.reload();
  });
}
