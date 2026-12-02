import { createEffect, createResource, createSignal, onCleanup, on } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { api, type RoomSummary } from "../api";
import { watchInvites } from "./watchInvites";
import { onResume } from "./connection";

/** The Rooms page's address (#417). `/watch/:code` stays the room-link page; this one has no code. */
export const ROOMS_PATH = "/watch";
/** How often an open Rooms page (or My Reel's entry) asks again. */
export const ROOMS_REFRESH_MS = 10_000;

/**
 * The rooms you host, joined or are invited to (`GET /watch/rooms`, #417), for as long as the
 * calling component lives: refreshed every 10 s while the page is visible, at once when a
 * `watch_invite` arrives on `/events` or the app comes back to the foreground. No room event exists on
 * `/events`, and a new socket for this would cost more than a light poll. Rows keep their identity
 * across refreshes (a keyed store), so the remote's focus stays on its button.
 */
export function createWatchRooms() {
  const [res, { refetch }] = createResource(() => api.watchRooms());
  const [list, setList] = createStore<RoomSummary[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  createEffect(() => {
    const r = res();
    if (!r) return;
    setList(reconcile(r, { key: "id" }));
    setLoaded(true);
  });
  const refresh = () => {
    if (typeof document !== "undefined" && document.hidden) return;
    void refetch();
  };
  const timer = setInterval(refresh, ROOMS_REFRESH_MS);
  const offResume = onResume(() => refresh());
  createEffect(on(() => watchInvites().length, () => refresh(), { defer: true }));
  onCleanup(() => {
    clearInterval(timer);
    offResume();
  });
  return {
    /** `undefined` until the first answer. */
    rooms: () => (loaded() ? (list as RoomSummary[]) : undefined),
    /** The first load failed (later failures keep the last list). */
    error: () => (loaded() ? undefined : (res.error as unknown)),
    /** Ask now; resolves once the new list is in. */
    refresh: async (): Promise<void> => {
      await refetch();
    },
  };
}
