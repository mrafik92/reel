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

// ---- #461: reload after a deploy ---------------------------------------------------------------

import { busyPath, createDeployWatcher, DEPLOY_GUARD_MS, DEPLOY_IDLE_MS, entryOf, reloadNow } from "../src/lib/staleBuild";

const built = (entry: string) =>
  `<!doctype html><html><head><script type="module" crossorigin src="${entry}"></script>` +
  `<link rel="modulepreload" crossorigin href="/assets/vendor-x1.js"></head><body><div id="root"></div></body></html>`;

test("entryOf reads the entry bundle of a built index.html only", () => {
  expect(entryOf(built("/assets/index-Ab12Cd.js"))).toBe("/assets/index-Ab12Cd.js");
  expect(entryOf(built("./assets/index-Zz9.js"))).toBe("./assets/index-Zz9.js");
  // the dev server's index.html and error pages have no hashed entry
  expect(entryOf('<script type="module" src="/src/index.tsx"></script>')).toBeNull();
  expect(entryOf("")).toBeNull();
});

test("busy routes: playback, Live TV, a room, settings; browsing is not", () => {
  for (const p of ["/play/42", "/vod/play/movie/7", "/live", "/live/guide", "/watch/ABC123", "/admin", "/admin/users", "/settings/playback", "/setup", "/invite/x"])
    expect(busyPath(p)).toBe(true);
  for (const p of ["/", "/item/42", "/movies", "/shows/all", "/watch", "/search", "/my/list", "/livefoo"]) expect(busyPath(p)).toBe(false);
});

test("reloadNow: only a stale page, never busy, and only off screen, just resumed or idle", () => {
  const m = { stale: true, busy: false, hidden: false, justResumed: false, idleMs: 0 };
  expect(reloadNow(m)).toBe(false); // someone is pressing keys right now
  expect(reloadNow({ ...m, idleMs: DEPLOY_IDLE_MS })).toBe(true);
  expect(reloadNow({ ...m, justResumed: true })).toBe(true);
  expect(reloadNow({ ...m, hidden: true })).toBe(true);
  expect(reloadNow({ ...m, hidden: true, busy: true })).toBe(false);
  expect(reloadNow({ ...m, justResumed: true, busy: true })).toBe(false);
  expect(reloadNow({ ...m, stale: false, hidden: true, idleMs: 1e9 })).toBe(false);
});

function deployHost(opts: { loaded?: string | null; index?: string | null; store?: Map<string, string>; now?: number } = {}) {
  let now = opts.now ?? 1_000_000;
  let index: string | null | Error = opts.index === undefined ? built("/assets/index-new.js") : opts.index;
  let busy = false;
  let hidden = false;
  let reloads = 0;
  const store = opts.store ?? new Map<string, string>();
  const w = createDeployWatcher({
    loadedEntry: () => (opts.loaded === undefined ? "/assets/index-old.js" : opts.loaded),
    fetchIndex: async () => {
      if (index instanceof Error) throw index;
      return index;
    },
    busy: () => busy,
    hidden: () => hidden,
    now: () => now,
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
    reload: () => void reloads++,
  });
  return {
    w,
    reloads: () => reloads,
    tick: (ms: number) => void (now += ms),
    set: (o: { busy?: boolean; hidden?: boolean; index?: string | null | Error }) => {
      if (o.busy !== undefined) busy = o.busy;
      if (o.hidden !== undefined) hidden = o.hidden;
      if (o.index !== undefined) index = o.index;
    },
  };
}

test("back on screen after a deploy: reloads right away", async () => {
  const h = deployHost();
  h.tick(10 * 60_000);
  h.w.resumed();
  await h.w.check();
  expect(h.reloads()).toBe(1);
});

test("same build: never reloads", async () => {
  const h = deployHost({ index: built("/assets/index-old.js") });
  h.tick(DEPLOY_IDLE_MS * 10);
  h.w.resumed();
  await h.w.check();
  expect(h.w.stale()).toBe(false);
  expect(h.reloads()).toBe(0);
});

test("a deploy during playback waits until the player closes", async () => {
  const h = deployHost();
  h.set({ busy: true });
  h.w.resumed();
  await h.w.check();
  expect(h.w.stale()).toBe(true);
  expect(h.reloads()).toBe(0);
  h.tick(2 * 60 * 60_000);
  expect(h.w.settle()).toBe(false); // still watching
  h.set({ busy: false });
  h.w.input(); // Back out of the player
  expect(h.w.settle()).toBe(false); // they're browsing: wait for a quiet minute
  h.tick(DEPLOY_IDLE_MS);
  expect(h.w.settle()).toBe(true);
  expect(h.reloads()).toBe(1);
  expect(h.w.settle()).toBe(false); // once
});

test("unreadable index.html, dev server or a failed fetch never reload", async () => {
  for (const h of [deployHost({ index: null }), deployHost({ index: "<html>Bad gateway</html>" }), deployHost({ loaded: null })]) {
    h.w.resumed();
    await h.w.check();
    expect(h.reloads()).toBe(0);
  }
  const h = deployHost();
  h.set({ index: new Error("offline") });
  h.w.resumed();
  await h.w.check();
  expect(h.reloads()).toBe(0);
  h.set({ index: built("/assets/index-new.js") });
  await h.w.check();
  expect(h.reloads()).toBe(1);
});

test("a reload that didn't change the bundle is not repeated within the guard", async () => {
  const store = new Map<string, string>();
  const first = deployHost({ store });
  first.w.resumed();
  await first.w.check();
  expect(first.reloads()).toBe(1);
  // the next page still runs the old bundle (a stale proxy cache): no reload loop
  const again = deployHost({ store, now: 1_000_000 + 30_000 });
  again.w.resumed();
  await again.w.check();
  expect(again.reloads()).toBe(0);
  // after the guard window it tries once more
  const later = deployHost({ store, now: 1_000_000 + DEPLOY_GUARD_MS + 1 });
  later.w.resumed();
  await later.w.check();
  expect(later.reloads()).toBe(1);
});

// ---- #539: a page that came back on the player picks up the build on its next move -----------

test("back on the player after a deploy: no reload there, then the next route change reloads", async () => {
  const h = deployHost();
  h.set({ busy: true }); // reopened on /play/42
  h.w.resumed();
  await h.w.check();
  expect(h.w.stale()).toBe(true);
  expect(h.reloads()).toBe(0);
  h.tick(5_000);
  h.w.input(); // presses on the player
  expect(h.w.routed()).toBe(false); // still busy (another player route, Live TV)
  h.tick(5_000);
  h.set({ busy: false }); // Back to the title page
  h.w.input();
  expect(h.w.settle()).toBe(false); // the idle rule alone would wait a quiet minute
  expect(h.w.routed()).toBe(true); // the route change loads the new build right away
  expect(h.reloads()).toBe(1);
  expect(h.w.routed()).toBe(false); // once
});

test("route changes do nothing without a new build, and respect the reload guard", async () => {
  const same = deployHost({ index: built("/assets/index-old.js") });
  await same.w.check();
  expect(same.w.routed()).toBe(false);
  expect(same.reloads()).toBe(0);

  const store = new Map<string, string>([["reel.deployReloadAt", String(1_000_000 - 30_000)]]);
  const h = deployHost({ store }); // reloaded 30 s ago and still on the old bundle (proxy cache)
  h.set({ busy: true });
  await h.w.check();
  h.set({ busy: false });
  expect(h.w.routed()).toBe(false);
  expect(h.reloads()).toBe(0);
});
