import { createEffect, onCleanup, onMount } from "solid-js";
import { useLocation } from "@solidjs/router";
import { focusById, focusElement, focusFirst, isTvMode } from "@reel/ui";

import { focusLost } from "./landing";
import { returnPoster } from "./posterMotion";

interface Saved {
  fid?: string;
  y: number;
}
const saved = new Map<string, Saved>();

export interface PageFocusOptions {
  /**
   * With nothing saved to return to, focus the page's first control (`[data-autofocus]`, else the
   * first focusable). Default on. Search turns it off on touch and desktop when it opens on a query:
   * its first control is the search box, and focusing that opens the phone's keyboard (#227).
   */
  focusFirst?: () => boolean;
}

/**
 * Remember focus + scroll for a page and restore them once the page has data
 * (`ready()`), so Back on a remote, or in a browser or Reel Web for Android, lands exactly where the
 * viewer left off.
 */
export function usePageFocus(ready: () => boolean, container?: () => HTMLElement | undefined, opts: PageFocusOptions = {}): void {
  const loc = useLocation();
  const path = loc.pathname;
  let key = path + loc.search;
  // A page may rewrite its own query while it's open (Search keeps `?q=` in step with the box,
  // `replace: true`): save under the address it has when it's left, which is where Back returns.
  createEffect(() => {
    if (loc.pathname === path) key = path + loc.search;
  });
  let done = false;
  let fid: string | undefined;
  let y = 0;

  onMount(() => {
    const onFocus = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      // A title pop-over over this page (#173) isn't the page: keep the card that opened it.
      if (t?.closest?.("[data-title-pop]")) return;
      const holder = t?.closest?.<HTMLElement>("[data-fid]");
      fid = holder?.getAttribute("data-fid") ?? undefined;
    };
    const onScroll = () => {
      if (done) y = window.pageYOffset;
    };
    document.addEventListener("focusin", onFocus);
    window.addEventListener("scroll", onScroll, { passive: true });
    onCleanup(() => {
      document.removeEventListener("focusin", onFocus);
      window.removeEventListener("scroll", onScroll);
      saved.set(key, { fid, y });
    });
  });

  createEffect(() => {
    let ok: boolean;
    try {
      ok = ready();
    } catch {
      // Reading an errored resource throws; the page is showing its error state.
      ok = true;
    }
    if (done || !ok) return;
    // Let the DOM settle (rows mount, grid measures) before measuring.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        done = true;
        const s = saved.get(key);
        window.scrollTo(0, s ? s.y : 0);
        // Back to a page with a title open over it: the pop-over has focus, and gives it back to
        // the card when it closes.
        if (document.querySelector("[data-title-pop]")) return;
        if (s?.fid && focusById(s.fid)) {
          // Focusing brings the card into view in its row. On TV it also re-anchors the page; with
          // touch or a mouse the page goes back to exactly where it was.
          if (!isTvMode()) window.scrollTo(0, s.y);
          returnPoster();
          return;
        }
        if (opts.focusFirst && !opts.focusFirst()) return;
        const root = container?.() ?? document.querySelector("main") ?? document.body;
        focusFirst(root);
      }),
    );
  });
}

/**
 * Put focus back after a re-render removes the focused control (#243): the Movies / Shows header
 * is rebuilt when the source switches, taking the pressed segment with it. Waits up to `frames`
 * animation frames for focus to drop and for `find()` to return the replacement. Stops as soon as
 * the viewer moves focus somewhere else.
 */
export function regainFocus(find: () => HTMLElement | null | undefined, frames = 30): void {
  const origin = document.activeElement;
  const tick = (left: number) =>
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (!focusLost(a)) {
        // Still on the original control (not re-rendered yet), or the viewer moved on.
        if (a === origin && left > 0) tick(left - 1);
        return;
      }
      const el = find();
      if (el) focusElement(el, { smooth: false });
      else if (left > 0) tick(left - 1);
    });
  tick(frames);
}
