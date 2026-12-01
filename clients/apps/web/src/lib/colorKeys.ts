import { createMemo, createRoot, createSignal, onCleanup, type Accessor } from "solid-js";
import { resolveLegend, type ColorKeyAction, type ColorKeyGroup, type LegendItem } from "./colorKeyLegend";

export type { ColorKey, ColorKeyAction } from "./colorKeyLegend";

/**
 * The registry behind the colour-key legend (#134). A screen that handles a coloured remote button
 * (`onRemoteKey`) registers what it does here, and `ColorKeyLegend` in the shell shows it in TV mode.
 * Registering doesn't bind the key: the screen keeps its own handler, and `when` should mirror the
 * conditions that handler checks, so the legend only lists keys that work right now.
 */
const [groups, setGroups] = createSignal<readonly ColorKeyGroup[]>([]);
let seq = 0;

export function registerColorKeys(actions: readonly ColorKeyAction[], opts: { layer?: number } = {}): () => void {
  const g: ColorKeyGroup = { actions, layer: opts.layer ?? 0, seq: ++seq };
  setGroups((gs) => [...gs, g]);
  return () => setGroups((gs) => gs.filter((x) => x !== g));
}

/** Register for the lifetime of the calling component. */
export function useColorKeys(actions: readonly ColorKeyAction[], opts: { layer?: number } = {}): void {
  onCleanup(registerColorKeys(actions, opts));
}

// The focused element, as a signal: actions such as "Pin or hide" depend on what has focus.
const [focused, setFocused] = createSignal<Element | null>(null);
let tracking = false;
/** The element with focus. Reactive once the legend has mounted (it starts the tracking). */
export function focusedElement(): Element | null {
  return focused();
}
export function trackFocus(): () => void {
  if (tracking || typeof document === "undefined") return () => {};
  tracking = true;
  const sync = () => setFocused(document.activeElement);
  // focusout fires before the next element is focused: read activeElement once it has settled.
  const out = () => setTimeout(sync, 0);
  document.addEventListener("focusin", sync);
  document.addEventListener("focusout", out);
  sync();
  return () => {
    tracking = false;
    document.removeEventListener("focusin", sync);
    document.removeEventListener("focusout", out);
  };
}

// Where the legend goes: the newest mounted slot, else (none) the floating corner pill.
const [slots, setSlots] = createSignal<readonly object[]>([]);
/** Claim the legend for an in-page spot for the caller's lifetime. Returns the slot's "is current" accessor. */
export function useLegendSlot(): Accessor<boolean> {
  const me = {};
  setSlots((s) => [...s, me]);
  onCleanup(() => setSlots((s) => s.filter((x) => x !== me)));
  return () => slots()[slots().length - 1] === me;
}
export function hasLegendSlot(): boolean {
  return slots().length > 0;
}

/** The legend's rows: the top layer's actions that apply now, in remote order. */
export const legendItems: Accessor<LegendItem[]> = createRoot(() =>
  createMemo(() => resolveLegend(groups()), [], {
    equals: (a, b) => a.length === b.length && a.every((x, i) => x.key === b[i]!.key && x.label === b[i]!.label),
  }),
);
