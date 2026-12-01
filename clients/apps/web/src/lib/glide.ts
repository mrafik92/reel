/**
 * Move an element to a new transform with the Web Animations API (Chromium 36+, so every TV). Used by
 * the TV row engine (#354), which never reads layout: it only knows where an element was sent last.
 *
 * A move that interrupts a running one starts from the previous *target*, not from wherever the
 * element is mid-flight (design doc §4, held arrow): the motion never lags behind the keys, and
 * nothing is measured. The element's own `style.transform` always holds the target, so a cancelled
 * or finished animation leaves it in the right place.
 */

/** Row step (Left / Right). */
export const STEP_MS = 220;
/** Snap (Up / Down). */
export const SNAP_MS = 260;
/** `--ease-part` in ui.css; the animation API needs the literal value. */
export const EASE_PART = "cubic-bezier(0.2, 0, 0, 1)";

const sent = new WeakMap<Element, string>();
const running = new WeakMap<Element, Animation>();

let reduce: boolean | undefined;
function reducedMotion(): boolean {
  if (reduce === undefined) {
    try {
      reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      reduce = false;
    }
  }
  return reduce;
}

/** Send `el` to `to`. The first call for an element places it without motion. */
export function glide(el: HTMLElement, to: string, ms: number): void {
  const from = sent.get(el);
  if (from === to) return;
  sent.set(el, to);
  el.style.transform = to;
  const prev = running.get(el);
  if (prev) {
    prev.cancel();
    running.delete(el);
  }
  if (from === undefined || !ms || reducedMotion() || typeof el.animate !== "function") return;
  const a = el.animate([{ transform: from }, { transform: to }], { duration: ms, easing: EASE_PART });
  running.set(el, a);
  a.onfinish = () => {
    if (running.get(el) === a) running.delete(el);
  };
}

/** Forget an element (it was unmounted); the next `glide` places it without motion. */
export function forgetGlide(el: HTMLElement): void {
  running.get(el)?.cancel();
  running.delete(el);
  sent.delete(el);
}
