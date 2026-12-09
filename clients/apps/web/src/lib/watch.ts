import { createSignal } from "solid-js";
import {
  MockRoom, RoomGoneError, RoomSync, connectWebSocket, getServerUrl,
  type Activity, type EndReason, type ReactionKind, type Room, type RoomConnect, type RoomSnapshot,
} from "@reel/ui";
import { api, ApiError, type CreateRoom, type RoomJoined } from "../api";
import { MOCK } from "./mode";
import { currentUser, onAuthChange } from "./auth";
import { activityText, peopleInRoom, toastWorthy } from "./watchText";
import { formatClock } from "@reel/ui";

/**
 * Watch together (#376, #388): the room this app is in, at most one. It outlives the player page's
 * episode swaps (next episode opens a new `PlayerView` under the same route), so it lives here and
 * not in the player: the player attaches its adapter to `room().sync` and routes the viewer's
 * play, pause, seeks, skips and next through it. Leaving the player leaves the room.
 *
 * Mock mode (`?mock=1`) swaps the socket for `MockRoom`, a fake room server with a simulated member
 * on a script (pauses, seeks, buffers), so the whole UI works without a server.
 */

export interface ActiveRoom {
  id: string;
  /** As the server sends it (`K7Q4MD`); `formatRoomCode` shows it as `K7Q-4MD`. */
  code: string;
  /** "Dark · S1:E2 · Lies". */
  title: string;
  /** The title when this app entered the room (`room` in the snapshot follows next episode). */
  fileId: number;
  itemId: number;
  sync: RoomSync;
  /** Mock mode: the fake server, for the debug page. */
  mock?: MockRoom;
  /** The host pressed Start: play once this player can (the room is created paused). */
  autoplay: boolean;
}

export interface RoomToast {
  key: number;
  name: string;
  userId: number;
  text: string;
}

export interface RoomEnded {
  reason: EndReason;
  /** The room had moved to another episode (an `access` end then means that episode). */
  nextEpisode: boolean;
}

const [room, setRoom] = createSignal<ActiveRoom>();
const [snapshot, setSnapshot] = createSignal<RoomSnapshot>();
const [toast, setToast] = createSignal<RoomToast>();
const [ended, setEnded] = createSignal<RoomEnded>();

/** The room this app is in. */
export { room as activeRoom, snapshot as roomSnapshot, toast as roomToast, ended as roomEnded };

/** Toasts show for this long (design doc §5.3). */
export const TOAST_MS = 3000;
let toastKey = 0;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function showToast(a: Activity, userId: number): void {
  if (toastTimer) clearTimeout(toastTimer);
  setToast({ key: ++toastKey, name: a.name, userId, text: activityText(a, formatClock) });
  toastTimer = setTimeout(() => setToast(undefined), TOAST_MS);
}

export function dismissRoomEnded(): void {
  setEnded(undefined);
}

// ---- the player's position, read cheaply (`video.currentTime`) --------------------------------
let positionSource: (() => number | undefined) | undefined;
/** The player page says where its picture is; cleared when it goes. */
export function setRoomPosition(fn: (() => number | undefined) | undefined): void {
  positionSource = fn;
}

// ---- reactions (#524) ------------------------------------------------------------------------

/** A reaction to show as a balloon: who sent it and with which emoji. */
export interface ShownReaction {
  e: ReactionKind;
  /** "You" for this device's own. */
  name: string;
  userId: number;
  /** The name tag shows only when more than two people are in the room. */
  tag: boolean;
}

const reactionHandlers = new Set<(r: ShownReaction) => void>();
/** The player's balloons subscribe here. */
export function onRoomReaction(fn: (r: ShownReaction) => void): () => void {
  reactionHandlers.add(fn);
  return () => reactionHandlers.delete(fn);
}

/** Send an emoji to the room; false when it can't (not connected, or 5 in the last 2 s). */
export function sendReaction(e: ReactionKind): boolean {
  return room()?.sync.react(e) ?? false;
}

const SHOW_REACTIONS_KEY = "reel.watch.showReactions";
function readShowReactions(): boolean {
  try {
    return window.localStorage.getItem(SHOW_REACTIONS_KEY) !== "0";
  } catch {
    return true;
  }
}
const [showReactions, setShowReactionsRaw] = createSignal(readShowReactions());
/** The Room panel's *Show reactions*: on this device only. Others still get yours. */
export { showReactions };
export function setShowReactions(on: boolean): void {
  setShowReactionsRaw(on);
  try {
    window.localStorage.setItem(SHOW_REACTIONS_KEY, on ? "1" : "0");
  } catch {
    /* private mode: for this page only */
  }
}

// ---- next episode: the page opens the new title ---------------------------------------------
const titleHandlers = new Set<(r: Room) => void>();
export function onRoomTitle(fn: (r: Room) => void): () => void {
  titleHandlers.add(fn);
  return () => titleHandlers.delete(fn);
}

function socketUrl(id: string, ticket: string): string {
  const base = (getServerUrl() || window.location.origin).replace(/\/$/, "").replace(/^http/, "ws");
  return `${base}/api/v1/watch/rooms/${encodeURIComponent(id)}/socket?ticket=${encodeURIComponent(ticket)}`;
}

/** 404 / 403 on a ticket: the room is gone for this user (`RoomSync` stops retrying). */
function goneFrom(e: unknown): unknown {
  if (e instanceof ApiError && e.status === 404) return new RoomGoneError("closed");
  if (e instanceof ApiError && e.status === 403) return new RoomGoneError("kicked");
  return e;
}

const MOCK_EXTRA = [
  { name: "Sam", device: "LG TV" },
  { name: "Omar", device: "Edge on Windows" },
  { name: "Nour", device: "Reel Web on Galaxy S24" },
];
function mockPeople(): number {
  const n = Number(new URLSearchParams(window.location.search).get("mockpeople"));
  return Number.isFinite(n) ? n : 2;
}

/** Mock mode: what `MockRoom` needs for this title. */
async function mockRoomFor(j: RoomJoined, host: "you" | "other"): Promise<MockRoom> {
  let next: { fileId: number; itemId: number } | undefined;
  try {
    const it = await api.item(j.room.item_id);
    if (it.kind === "episode" && it.parent_id != null) {
      const eps = await api.children(it.parent_id);
      const n = eps
        .filter((e) => e.kind === "episode" && (e.episode_no ?? -1) > (it.episode_no ?? -1))
        .sort((a, b) => (a.episode_no ?? 0) - (b.episode_no ?? 0))[0];
      const nd = n && (await api.item(n.id));
      if (nd && nd.files[0]) next = { fileId: Number(nd.files[0].id), itemId: Number(nd.id) };
    }
  } catch {
    /* no next episode in the demo */
  }
  return new MockRoom({
    fileId: j.room.file_id, itemId: j.room.item_id, durationS: 90, next,
    startS: Math.min(j.room.position_s, 60), playing: host === "other",
    host, waitForBuffering: j.room.wait_for_buffering,
    otherName: "Lina", otherDevice: "Reel Web on Pixel 8", youName: currentUser()?.username ?? "Me", youDevice: "Chrome on Mac",
    // `?mockpeople=4`: two more people in the room, who only react (#524). Lina reacts too.
    extra: MOCK_EXTRA.slice(0, Math.max(0, mockPeople() - 2)),
  });
}

/**
 * Enter a room just created or joined: open its socket and follow it. Any other room is left first.
 * `autoplay`: the host pressed Start; the room plays once this player is ready.
 */
export async function enterRoom(j: RoomJoined, o: { autoplay?: boolean; mockHost?: "you" | "other" } = {}): Promise<ActiveRoom> {
  leaveRoom();
  setEnded(undefined);
  let mock: MockRoom | undefined;
  let connect: RoomConnect;
  if (MOCK) {
    mock = await mockRoomFor(j, o.mockHost ?? "you");
    connect = mock.connect;
  } else {
    // The first connection uses the ticket that came with create / join while it's fresh.
    let first: { ticket: string; until: number } | undefined = { ticket: j.ticket, until: Date.now() + (j.expires_in_s - 5) * 1000 };
    connect = connectWebSocket(async () => {
      const f = first;
      first = undefined;
      if (f && Date.now() < f.until) return socketUrl(j.room.id, f.ticket);
      try {
        return socketUrl(j.room.id, (await api.roomTicket(j.room.id)).ticket);
      } catch (e) {
        throw goneFrom(e);
      }
    });
  }
  const sync = new RoomSync({
    connect,
    fileId: j.room.file_id,
    position: () => positionSource?.() ?? NaN,
  });
  const r: ActiveRoom = {
    id: j.room.id, code: j.room.code, title: j.title, fileId: j.room.file_id, itemId: j.room.item_id, sync, mock, autoplay: !!o.autoplay,
  };
  sync.on("change", (s) => {
    if (room() === r) setSnapshot(s);
  });
  sync.on("activity", (a) => {
    if (room() !== r || !toastWorthy(a, sync.snapshot.you)) return;
    const m = sync.snapshot.members.find((x) => x.id === a.from);
    showToast(a, m?.user_id ?? 0);
  });
  sync.on("reaction", (x) => {
    if (room() !== r || !showReactions()) return;
    const s = sync.snapshot;
    const m = s.members.find((y) => y.id === x.from);
    const shown: ShownReaction = {
      e: x.e, name: x.from === s.you ? "You" : x.name, userId: m?.user_id ?? 0, tag: peopleInRoom(s.members) > 2,
    };
    reactionHandlers.forEach((h) => h(shown));
  });
  sync.on("title", (room) => titleHandlers.forEach((h) => h(room)));
  sync.on("ended", (reason) => {
    if (room() !== r) return;
    setEnded({ reason, nextEpisode: sync.snapshot.titlePending });
    drop(r);
  });
  setRoom(r);
  setSnapshot(sync.snapshot);
  sync.start();
  return r;
}

function drop(r: ActiveRoom): void {
  r.sync.destroy();
  r.mock?.close();
  if (room() === r) {
    setRoom(undefined);
    setSnapshot(undefined);
    setToast(undefined);
  }
}

/**
 * Leave the room on this device, on purpose: `RoomSync` sends `leave`, then closes the socket, so a
 * room everyone left ends at once (#418). Leaving the player (Back, another page, another title)
 * comes here. A reload or a closed tab can't be told apart in the browser, so those only drop the
 * socket and the room waits 5 minutes for this device. The player keeps playing alone.
 * (`DELETE /watch/rooms/{id}/me` would leave on every device.)
 */
export function leaveRoom(): void {
  const r = room();
  if (r) drop(r);
}

/** The host's Start was used: don't start again on the next player mount. */
export function consumeAutoplay(r: ActiveRoom): boolean {
  const a = r.autoplay;
  r.autoplay = false;
  return a;
}

// ---- creating from the start sheet ------------------------------------------------------------

/**
 * A room made before Start (Copy link asks for a code). Start reuses it for the same title, so the
 * link already sent stays good; making a room for another title ends this one while it's still
 * empty (the server ends the host's empty rooms on create, #418).
 */
let prepared: { key: string; joined: RoomJoined; at: number } | undefined;
const PREPARED_MS = 4 * 60_000;

function keyOf(b: CreateRoom): string {
  return `${b.file_id}:${b.item_id ?? ""}`;
}

/** The room for this title, made now or reused. */
export async function prepareRoom(b: CreateRoom): Promise<RoomJoined> {
  if (prepared && prepared.key === keyOf(b) && Date.now() - prepared.at < PREPARED_MS) {
    if ((b.wait_for_buffering ?? true) !== prepared.joined.room.wait_for_buffering) {
      prepared.joined.room = await api.setRoomWaiting(prepared.joined.room.id, b.wait_for_buffering ?? true);
    }
    return prepared.joined;
  }
  const joined = await api.createRoom({ ...b, invite: [] });
  prepared = { key: keyOf(b), joined, at: Date.now() };
  return joined;
}

/** Start: the prepared room (or a new one), the invites sent, and this app in it. */
export async function startRoom(b: CreateRoom): Promise<ActiveRoom> {
  const reuse = prepared && prepared.key === keyOf(b) && Date.now() - prepared.at < PREPARED_MS;
  let joined: RoomJoined;
  if (reuse) {
    joined = await prepareRoom(b);
    const invite = b.invite ?? [];
    if (invite.length) await api.inviteToRoom(joined.room.id, invite);
    // The prepared ticket may have expired: fetch a fresh one for the socket.
    joined = { ...joined, ...(await api.roomTicket(joined.room.id)) };
  } else {
    joined = await api.createRoom(b);
  }
  prepared = undefined;
  return enterRoom(joined, { autoplay: true, mockHost: "you" });
}

/** Join by code or from an invite, and follow the room. */
export async function joinRoom(by: { code: string } | { roomId: string }): Promise<ActiveRoom> {
  const joined = await api.joinRoom("code" in by ? { code: by.code } : { room_id: by.roomId });
  return enterRoom(joined, { mockHost: "other" });
}

/** Host only: wait for members who buffer (D4). */
export async function setWaiting(on: boolean): Promise<void> {
  const r = room();
  if (!r) return;
  if (r.mock) {
    r.mock.setWaitForBuffering(on);
    return;
  }
  await api.setRoomWaiting(r.id, on);
}

/** Signing out (or in as someone else) leaves the room. */
onAuthChange(() => leaveRoom());

// Mock mode and dev builds only: reviewers and the Playwright checks drive the simulated member from the console
// (`__reelRoom()?.mock?.act("buffer")`).
if ((MOCK || import.meta.env.DEV) && typeof window !== "undefined") (window as unknown as { __reelRoom?: () => ActiveRoom | undefined }).__reelRoom = room;
