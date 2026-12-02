import type { ReelEvent } from "@reel/sdk";
import { ApiError } from "../http";
import type { Api } from "../index";
import type { InvitablePerson, RoomJoined, RoomSummary, RoomView, WatchInviteEvent } from "../types";

/**
 * Watch together (#376) in mock mode: the REST half. The room socket is `MockRoom` (`@reel/ui`),
 * which `lib/watch.ts` starts for the ids these return; a simulated member ("Lina") joins it.
 *
 * An invite arrives when the page was opened with `?mockinvite=<seconds>` (once, after that long),
 * so reviewers of other screens never get one by surprise.
 */

/** The mock room's code, as the server sends it (6 characters, no dash). */
export const MOCK_ROOM_CODE = "K7Q4MD";
/** The room an invite points at. */
export const MOCK_INVITE_ROOM = "mock-invite";

const nowS = () => Math.floor(Date.now() / 1000);

const PEOPLE: InvitablePerson[] = [
  { user_id: 2, name: "Lina", online: true, last_seen: nowS() },
  { user_id: 3, name: "Sam", online: true, last_seen: nowS() },
  { user_id: 4, name: "Omar", online: true, last_seen: nowS() - 60 },
  { user_id: 5, name: "Nour", online: false, last_seen: nowS() - 2 * 86400 },
];

type WatchApi = Pick<
  Api,
  "watchInvitable" | "createRoom" | "joinRoom" | "inviteToRoom" | "setRoomWaiting" | "leaveRoom" | "roomTicket" | "watchRooms" | "endRoom"
>;

/** The Rooms page in mock mode (#417): two rooms and one invitation. */
export const MOCK_ROOMS = { hosted: "mock-hosted", joined: "mock-joined", invited: "mock-invited" } as const;

type Film = { fileId: number; itemId: number; title: string };

function mockRooms(films: Film[]): RoomSummary[] {
  const a = films[0];
  if (!a) return [];
  const b = films[1] ?? a;
  const c = films[2] ?? a;
  const now = Date.now();
  return [
    {
      id: MOCK_ROOMS.hosted, title: a.title, file_id: a.fileId, item_id: a.itemId, code: MOCK_ROOM_CODE, host_name: "You",
      relation: "host", state: "playing", position_s: 1734, empty_since_ms: null, invite_expires_at_ms: null,
      members: [{ user_id: 2, name: "Lina", online: true }, { user_id: 1, name: "You", online: false }],
    },
    {
      id: MOCK_ROOMS.joined, title: b.title, file_id: b.fileId, item_id: b.itemId, code: "P3W9TX", host_name: "Sam",
      relation: "member", state: "paused", position_s: 3121, empty_since_ms: now - 3 * 60_000, invite_expires_at_ms: null,
      members: [{ user_id: 3, name: "Sam", online: false }],
    },
    {
      id: MOCK_ROOMS.invited, title: c.title, file_id: c.fileId, item_id: c.itemId, code: null, host_name: "Omar",
      relation: "invited", state: "playing", position_s: 412, empty_since_ms: null, invite_expires_at_ms: now + 25 * 60_000,
      members: [{ user_id: 4, name: "Omar", online: true }, { user_id: 5, name: "Nour", online: true }],
    },
  ];
}

function view(id: string, fileId: number, itemId: number, positionS: number, wait: boolean, host: string): RoomView {
  return {
    id, code: MOCK_ROOM_CODE, host, file_id: fileId, item_id: itemId, state: "paused", waiting_for: [],
    position_s: positionS, at_server_ms: Date.now(), rev: 1, wait_for_buffering: wait,
  };
}

function joined(room: RoomView, title: string, invited: number[] = []): RoomJoined {
  return { room, members: [], activity: [], title, ticket: "mock-ticket", expires_in_s: 60, invited };
}

export function createMockWatch(opts: {
  /** A library title the invite points at: a film with a file. */
  inviteTitle: () => { fileId: number; itemId: number; title: string } | undefined;
  /** Title text for a room on this item. */
  titleOf: (itemId: number) => string;
  /** A few library films with files, for the Rooms page's rooms. */
  films: () => Film[];
  emit: (e: ReelEvent) => void;
}): WatchApi {
  let created: RoomView | undefined;
  let rooms: RoomSummary[] | undefined;
  const listed = () => (rooms ??= mockRooms(opts.films()));
  const drop = (id: string) => {
    rooms = listed().filter((r) => r.id !== id);
  };
  const latency = () => new Promise<void>((r) => setTimeout(r, 120 + Math.random() * 180));

  // `?mockinvite=8`: Lina invites you 8 s after the page loads.
  try {
    const delay = Number(new URLSearchParams(window.location.search).get("mockinvite"));
    if (delay > 0) {
      setTimeout(() => {
        const t = opts.inviteTitle();
        if (!t) return;
        const ev: WatchInviteEvent = {
          type: "watch_invite", user_id: 1, room_id: MOCK_INVITE_ROOM, from: "Lina", title: t.title, item_id: t.itemId,
          position_s: 1734, members: ["Lina", "Sam"], expires_at_ms: Date.now() + 30 * 60_000,
        };
        opts.emit(ev as unknown as ReelEvent);
      }, delay * 1000);
    }
  } catch {
    /* no window (tests) */
  }

  return {
    async watchInvitable() {
      await latency();
      return PEOPLE.map((p) => ({ ...p }));
    },
    async createRoom(b) {
      await latency();
      const itemId = b.item_id ?? Math.floor(b.file_id / 10);
      created = view("mock-room", b.file_id, itemId, b.position_s ?? 0, b.wait_for_buffering ?? true, "");
      return joined(created, opts.titleOf(itemId), (b.invite ?? []).filter((u) => PEOPLE.some((p) => p.user_id === u)));
    },
    async joinRoom(b) {
      await latency();
      const listedRoom = b.room_id ? listed().find((r) => r.id === b.room_id) : undefined;
      if (listedRoom) {
        return joined(
          view(listedRoom.id, listedRoom.file_id, listedRoom.item_id, listedRoom.position_s, true, listedRoom.relation === "host" ? "" : "m-other"),
          listedRoom.title,
        );
      }
      if (b.room_id === MOCK_INVITE_ROOM) {
        const t = opts.inviteTitle();
        if (!t) throw new ApiError(404, "Not found");
        return joined(view(MOCK_INVITE_ROOM, t.fileId, t.itemId, 1734, true, "m-other"), t.title);
      }
      const code = (b.code ?? "").replace(/[^a-z0-9]/gi, "").toUpperCase();
      if (code === "FULL88") throw new ApiError(409, "the room is full");
      if (code === MOCK_ROOM_CODE) {
        const t = created ?? (() => {
          const i = opts.inviteTitle();
          return i ? view("mock-room", i.fileId, i.itemId, 0, true, "m-other") : undefined;
        })();
        if (t) return joined(t, opts.titleOf(t.item_id));
      }
      throw new ApiError(404, "Not found");
    },
    async inviteToRoom(_id, userIds) {
      await latency();
      return { invited: userIds.filter((u) => PEOPLE.some((p) => p.user_id === u)) };
    },
    async setRoomWaiting(id, wait) {
      await latency();
      const r = created && created.id === id ? created : view(id, 0, 0, 0, wait, "");
      r.wait_for_buffering = wait;
      return { ...r };
    },
    async leaveRoom(id) {
      await latency();
      drop(id);
    },
    async watchRooms() {
      await latency();
      return listed().map((r) => ({ ...r, members: r.members.map((m) => ({ ...m })) }));
    },
    async endRoom(id) {
      await latency();
      const r = listed().find((x) => x.id === id);
      if (!r) throw new ApiError(404, "Not found");
      if (r.relation !== "host") throw new ApiError(403, "only the host can end the room");
      drop(id);
    },
    async roomTicket() {
      return { ticket: "mock-ticket", expires_in_s: 60 };
    },
  };
}
