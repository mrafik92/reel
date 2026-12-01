// Where the remote's focus lands when a page or part of a page re-renders (#243). Pure decisions,
// kept apart from the DOM so they can be unit-tested.

/** The parts of a DOM element the decisions read. */
export interface FocusLike {
  readonly tagName: string;
  readonly isConnected: boolean;
}

/**
 * Nothing useful has focus: the document itself, `<main>` (focused by the router on navigation),
 * or an element that was re-rendered away. The next arrow press would otherwise have to find the
 * page again, and nothing is highlighted until it does.
 */
export function focusLost(active: FocusLike | null | undefined): boolean {
  return !active || !active.isConnected || active.tagName === "BODY" || active.tagName === "MAIN" || active.tagName === "HTML";
}

/**
 * Has the viewer already moved focus into the page? Focus left on the side rail or the top bar by
 * the navigation that opened the page doesn't count: the page should take it, like every other page
 * does through `usePageFocus`.
 */
export function focusInPage(active: (FocusLike & Node) | null | undefined, page: { contains(n: Node): boolean } | null | undefined): boolean {
  return !focusLost(active) && !!page && page.contains(active!);
}

export type LiveLanding = { kind: "stay" } | { kind: "watch" } | { kind: "channel"; id: number };

/**
 * Where Live TV puts focus once its channel row has rendered. Full screen and focus the viewer has
 * already moved inside the page stay put. With nothing tuned the hero's Watch button takes it (the
 * preview of the last channel); otherwise the tuned channel's card, or the first card of the row.
 */
export function liveLanding(o: {
  full: boolean;
  inPage: boolean;
  idle: boolean;
  hasWatch: boolean;
  tunedId?: number;
  ids: readonly number[];
}): LiveLanding {
  if (o.full || o.inPage) return { kind: "stay" };
  if (o.idle && o.hasWatch) return { kind: "watch" };
  if (o.tunedId != null && o.ids.includes(o.tunedId)) return { kind: "channel", id: o.tunedId };
  return o.ids.length ? { kind: "channel", id: o.ids[0]! } : { kind: "stay" };
}
