/**
 * The title page's action wheel (#481): the options under the synopsis, four at a time. Pure, so
 * every position is unit-tested; `components/TitlePage.tsx` moves the list by transform.
 *
 * Down / Up turn the wheel: the highlighted option stays in the second slot, with the one before it
 * dimmed above, until the list's end comes into the window. The window never shows empty slots
 * below the last option, and the first option brings the wheel back to the top.
 */

/** Options visible at once. */
export const WHEEL_VISIBLE = 4;

/**
 * The index of the first visible option when option `focus` (of `count`) is highlighted. `slot` is
 * where the highlight sits once the wheel turns (1 = the second slot).
 */
export function wheelTop(focus: number, count: number, visible = WHEEL_VISIBLE, slot = 1): number {
  const max = Math.max(0, count - visible);
  const top = focus - slot;
  return top < 0 ? 0 : top > max ? max : top;
}

/** The wheel turned by `steps` without moving focus (a mouse wheel, ▲ ▼): the new first option. */
export function wheelScroll(top: number, steps: number, count: number, visible = WHEEL_VISIBLE): number {
  const max = Math.max(0, count - visible);
  const t = top + steps;
  return t < 0 ? 0 : t > max ? max : t;
}

/** How many options are above and below the window. */
export function wheelHidden(top: number, count: number, visible = WHEEL_VISIBLE): { above: number; below: number } {
  return { above: Math.max(0, top), below: Math.max(0, count - top - visible) };
}
