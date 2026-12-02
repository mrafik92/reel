/**
 * How a mode flag (`mock`, `tv`, `next` in `lib/mode.ts`) is decided. Pure, so it is unit-tested.
 *
 * A flag's query value (`?next=0`, `?tv=1`) wins and is remembered for the browser session, on or off.
 * Without one the remembered choice counts, and without that the build's default. Only `1`, `true`, `0`
 * and `false` are flag values: the sign-in page uses `?next=<path>` for where to return to, and that
 * must not switch anything.
 */
export interface FlagChoice {
  on: boolean;
  /** What to remember for the session; `null` leaves the stored choice as it is. */
  store: "1" | "0" | null;
}

export function chooseFlag(query: string | null, stored: string | null, fallback: boolean): FlagChoice {
  if (query === "1" || query === "true") return { on: true, store: "1" };
  if (query === "0" || query === "false") return { on: false, store: "0" };
  if (stored === "1") return { on: true, store: null };
  if (stored === "0") return { on: false, store: null };
  return { on: fallback, store: null };
}
