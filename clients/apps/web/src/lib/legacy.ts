/**
 * Small shims for old TV browser engines. Samsung Tizen 5.0 (2019 TVs) runs Chromium 63, which lacks
 * `globalThis` and `queueMicrotask` (71), `Array.prototype.flat/flatMap` (69) and `Object.fromEntries` (73). Syntax is
 * lowered at build time (`vite.config.ts` targets chrome63 for Tizen); these cover the runtime APIs
 * the app and its dependencies touch. Imported first in `index.tsx`; a no-op on current browsers.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
const g: any =
  typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : typeof window !== "undefined" ? window : {};
if (typeof globalThis === "undefined") g.globalThis = g;
// Solid's createResource calls queueMicrotask (Chrome 71); without it every resource throws and the
// app never leaves the loading screen.
if (typeof g.queueMicrotask !== "function") {
  g.queueMicrotask = (cb: () => void) => {
    Promise.resolve()
      .then(cb)
      .catch((e) => setTimeout(() => { throw e; }));
  };
}

const ap: any = Array.prototype;
function define(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, { value, configurable: true, writable: true });
}
if (!ap.flat) {
  define(ap, "flat", function flat(this: unknown[], depth = 1): unknown[] {
    const out: unknown[] = [];
    const walk = (arr: unknown[], d: number) => {
      for (const v of arr) {
        if (Array.isArray(v) && d > 0) walk(v, d - 1);
        else out.push(v);
      }
    };
    walk(this, depth);
    return out;
  });
}
if (!ap.flatMap) {
  define(ap, "flatMap", function flatMap(this: unknown[], fn: (v: unknown, i: number, a: unknown[]) => unknown, thisArg?: unknown) {
    return ap.map.call(this, fn, thisArg).flat(1);
  });
}
if (!(Object as any).fromEntries) {
  define(Object, "fromEntries", (entries: Iterable<[PropertyKey, unknown]>) => {
    const o: Record<PropertyKey, unknown> = {};
    for (const [k, v] of entries) o[k as string] = v;
    return o;
  });
}

export {};
