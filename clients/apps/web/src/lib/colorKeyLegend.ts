// What the coloured remote buttons do on the current screen, for the TV legend (#134). Pure
// resolution, kept free of Solid and the DOM so it can be unit-tested; the registry is in
// `colorKeys.ts`.

export type ColorKey = "red" | "green" | "yellow" | "blue";
/** The legend also lists the remote's Play key where it does something other than OK (#456). */
export type LegendKey = ColorKey | "play";

/** The order the buttons sit on LG and Samsung remotes, and the order the legend lists them. */
export const COLOR_KEYS: readonly ColorKey[] = ["red", "green", "yellow", "blue"];
/** Play first, then the colour keys. */
const LEGEND_ORDER: readonly LegendKey[] = ["play", ...COLOR_KEYS];

export interface ColorKeyAction {
  key: LegendKey;
  /** Short verb or noun shown next to the dot: "Groups", "Favourite". */
  label: string | (() => string);
  /** Whether the key does something right now (focus, playback state…). Default: always. */
  when?: () => boolean;
}

export interface ColorKeyGroup {
  actions: readonly ColorKeyAction[];
  /**
   * Stacking level: 0 for a page, higher for what covers it (full-screen playback, a dialog). Only
   * the highest level that has a registration is shown, so a dialog's legend replaces the page's.
   */
  layer: number;
  /** Registration order; a later group wins a key both define. */
  seq: number;
}

export interface LegendItem {
  key: LegendKey;
  label: string;
}

export function resolveLegend(groups: readonly ColorKeyGroup[]): LegendItem[] {
  if (!groups.length) return [];
  const top = Math.max(...groups.map((g) => g.layer));
  const byKey = new Map<LegendKey, { label: string; seq: number }>();
  for (const g of groups) {
    if (g.layer !== top) continue;
    for (const a of g.actions) {
      if (a.when && !a.when()) continue;
      const prev = byKey.get(a.key);
      if (prev && prev.seq > g.seq) continue;
      byKey.set(a.key, { label: typeof a.label === "function" ? a.label() : a.label, seq: g.seq });
    }
  }
  return LEGEND_ORDER.filter((k) => byKey.has(k)).map((k) => ({ key: k, label: byKey.get(k)!.label }));
}
