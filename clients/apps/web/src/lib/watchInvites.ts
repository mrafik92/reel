import { createSignal } from "solid-js";
import type { WatchInviteEvent } from "../api";
import { onAuthChange } from "./auth";
import { playbackPrefs } from "./prefs";

/**
 * Watch together invites (#376, #388): the `watch_invite` events on `/events`, newest last. The
 * shell shows the newest as a card with Join and Not now, wherever the user is. An invite lapses
 * at `expires_at_ms` (30 min, or when the room ends); the server also stops sending them to users
 * who muted invites (Settings → Playback), and this checks the setting too (mock mode).
 */
const [invites, setInvites] = createSignal<WatchInviteEvent[]>([]);
export { invites as watchInvites };

export function noteWatchInvite(e: WatchInviteEvent): void {
  if (playbackPrefs()?.mute_watch_invites) return;
  // A second invite to the same room replaces the first.
  setInvites((l) => l.filter((x) => x.room_id !== e.room_id).concat(e));
  const left = e.expires_at_ms - Date.now();
  setTimeout(() => dismissWatchInvite(e.room_id), Math.max(1000, Math.min(left, 30 * 60_000)));
}

export function dismissWatchInvite(roomId: string): void {
  setInvites((l) => l.filter((x) => x.room_id !== roomId));
}

onAuthChange(() => setInvites([]));
