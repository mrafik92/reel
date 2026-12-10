/**
 * A page left open across a deploy (the TV and Android apps keep one page for hours) still runs
 * the old bundle, and the lazily loaded pages of that build are gone from the server (#347). Vite
 * reports the failed import as `vite:preloadError`: reload once to pick up the new build. A second
 * failure within a minute is left to surface, so a chunk that is really broken can't loop.
 */
const KEY = "reel.staleBuildReloadAt";
export const RELOAD_GUARD_MS = 60_000;

export function shouldReload(now: number, last: number | null, guardMs = RELOAD_GUARD_MS): boolean {
  return last === null || !Number.isFinite(last) || now < last || now - last > guardMs;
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

// ---- New build after a deploy (#461) -----------------------------------------------------------
//
// The chunk-failure reload above only helps once the old page touches a chunk that is gone. A page
// that stays open (Reel Web on Google TV keeps one WebView alive in the background) never picks up
// a new look otherwise: `index.html` is served `no-cache`, so a reload is all it takes. The page
// re-reads `index.html` when it comes back to the screen and every few minutes, and when the entry
// bundle it names is not the one running, it reloads at a calm moment: never during playback, a
// cast, a watch-together room, an admin form or while typing. A page that came back on a busy
// route (the player) reloads on its next move to a route that isn't busy (#539).

/** How often a visible page re-reads `index.html`. */
export const DEPLOY_CHECK_MS = 5 * 60_000;
/** Once a new build is known, how often to look for a calm moment. */
export const DEPLOY_WAIT_MS = 15_000;
/** No key, click or touch for this long counts as idle. */
export const DEPLOY_IDLE_MS = 60_000;
/** A deploy reload that didn't change the bundle (an odd proxy cache) is not repeated sooner than this. */
export const DEPLOY_GUARD_MS = 10 * 60_000;
const DEPLOY_KEY = "reel.deployReloadAt";

const ENTRY_RE = /<script\b[^>]*\bsrc="([^"]*\/assets\/index-[^"]+\.js)"/;

/** The entry bundle a built `index.html` loads, e.g. `/assets/index-Ab12Cd.js`; null for anything else. */
export function entryOf(html: string): string | null {
  return ENTRY_RE.exec(html)?.[1] ?? null;
}

/** Routes where a reload would cut into something: playback, Live TV, a room, settings forms. */
const BUSY_PATHS = [/^\/play\//, /^\/vod\/play\//, /^\/live(\/|$)/, /^\/watch\/[^/]+/, /^\/admin(\/|$)/, /^\/settings\//, /^\/setup(\/|$)/, /^\/invite\//];

export function busyPath(path: string): boolean {
  return BUSY_PATHS.some((r) => r.test(path));
}

export interface Moment {
  /** `index.html` names another entry bundle than the running one. */
  stale: boolean;
  /** Playback, a cast, a busy route or a focused text field. */
  busy: boolean;
  /** The page is off screen (backgrounded app, other tab). */
  hidden: boolean;
  /** Back on screen and nothing pressed since. */
  justResumed: boolean;
  /** Time since the last key, click or touch. */
  idleMs: number;
}

export function reloadNow(m: Moment): boolean {
  return m.stale && !m.busy && (m.hidden || m.justResumed || m.idleMs >= DEPLOY_IDLE_MS);
}

export interface DeployHost {
  /** The entry bundle this page runs, or null (dev server, file:// TV packages): then nothing is checked. */
  loadedEntry(): string | null;
  /** The current `index.html`, or null when it can't be read. */
  fetchIndex(): Promise<string | null>;
  busy(): boolean;
  hidden(): boolean;
  now(): number;
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  reload(): void;
}

/** The decision core, without timers or listeners (they're wired in `installDeployReload`). */
export function createDeployWatcher(h: DeployHost) {
  const loaded = h.loadedEntry();
  let stale = false;
  let checking = false;
  let lastInput = h.now();
  let resumedAt = -Infinity;
  let done = false;

  const guardOk = (): boolean => {
    let last: number | null = null;
    try {
      const v = h.storage?.getItem(DEPLOY_KEY) ?? null;
      last = v === null ? null : Number(v);
    } catch {
      // storage unavailable: the bundle check itself keeps this from looping
    }
    return shouldReload(h.now(), last, DEPLOY_GUARD_MS);
  };

  const fire = (): true => {
    try {
      h.storage?.setItem(DEPLOY_KEY, String(h.now()));
    } catch {
      // no storage: reload anyway, the new page runs the new entry so it won't fire again
    }
    done = true;
    h.reload();
    return true;
  };

  /** Reload if a new build is known and now is a good moment. Returns true when it reloaded. */
  const settle = (): boolean => {
    if (done || !stale) return false;
    const now = h.now();
    const m: Moment = { stale, busy: h.busy(), hidden: h.hidden(), justResumed: resumedAt >= lastInput, idleMs: now - lastInput };
    if (!reloadNow(m) || !guardOk()) return false;
    return fire();
  };

  return {
    enabled: loaded !== null,
    stale: () => stale,
    /** Re-read `index.html`; then reload if the moment allows. */
    async check(): Promise<void> {
      if (!loaded || stale || checking || done) return void settle();
      checking = true;
      try {
        const remote = entryOf((await h.fetchIndex()) ?? "");
        if (remote && remote !== loaded) stale = true;
      } catch {
        // offline or the server is restarting: the next check will tell
      } finally {
        checking = false;
      }
      settle();
    },
    settle,
    /**
     * The page just moved to another route (#539). The screen changes anyway, so a known new build
     * loads now, idle or not, unless the new route is busy too (Play from a title page). This is what
     * catches a page that came back on the player: Back out of it lands on the new build.
     */
    routed(): boolean {
      if (done || !stale || h.busy() || !guardOk()) return false;
      return fire();
    },
    input(): void {
      lastInput = h.now();
    },
    resumed(): void {
      resumedAt = h.now();
    },
  };
}

const holds = new Set<string>();

/**
 * Hold off the deploy reload for app state the DOM doesn't show, such as an active cast (its remote
 * lives in this page). Lives here, not in the caster, so the entry bundle doesn't pull casting in.
 */
export function holdDeployReload(key: string, on: boolean): void {
  if (on) holds.add(key);
  else holds.delete(key);
}

/** Text fields keep what's typed only until a reload. */
function typing(doc: Document): boolean {
  const el = doc.activeElement as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  return el.tagName === "INPUT" && !/^(button|checkbox|radio|range|submit|reset|color|file|image)$/i.test((el as HTMLInputElement).type);
}

function audibleVideo(doc: Document): boolean {
  return Array.prototype.some.call(doc.querySelectorAll("video, audio"), (v: HTMLMediaElement) => !v.paused && !v.ended && !v.muted);
}

let active: ReturnType<typeof createDeployWatcher> | null = null;

/** Call on every route change (the Shell does): a page running an old build reloads into the new route (#539). */
export function deployRouteChanged(): void {
  active?.routed();
}

/** Watch for a new build. `onResume` is the app's "back on screen" signal (`lib/connection`). */
export function installDeployReload(opts: { onResume: (fn: () => void) => void; hashRouting: boolean }): void {
  if (typeof window === "undefined" || !/^https?:$/.test(location.protocol)) return;
  const path = () => (opts.hashRouting ? location.hash.replace(/^#/, "").split("?")[0] || "/" : location.pathname);
  let storage: DeployHost["storage"] = null;
  try {
    storage = window.sessionStorage;
  } catch {
    // blocked storage
  }
  const w = createDeployWatcher({
    loadedEntry: () => document.querySelector('script[type="module"][src*="/assets/index-"]')?.getAttribute("src") ?? null,
    fetchIndex: async () => {
      const res = await fetch("/", { cache: "no-store", credentials: "same-origin" });
      return res.ok && (res.headers.get("content-type") ?? "").includes("text/html") ? res.text() : null;
    },
    busy: () => busyPath(path()) || audibleVideo(document) || typing(document) || holds.size > 0,
    hidden: () => document.hidden,
    now: () => Date.now(),
    storage,
    reload: () => location.reload(),
  });
  if (!w.enabled) return;
  active = w;
  for (const t of ["keydown", "pointerdown", "touchstart", "wheel"]) window.addEventListener(t, () => w.input(), { capture: true, passive: true });
  opts.onResume(() => {
    w.resumed();
    void w.check();
  });
  setInterval(() => {
    if (w.stale()) w.settle();
  }, DEPLOY_WAIT_MS);
  setInterval(() => {
    if (!document.hidden) void w.check();
  }, DEPLOY_CHECK_MS);
}
