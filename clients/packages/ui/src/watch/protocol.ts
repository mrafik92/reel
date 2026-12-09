/**
 * Watch together (#376): the room socket's wire types, in one place.
 *
 * Socket: `/api/v1/watch/rooms/{id}/socket?ticket=…`, the ticket single-use from
 * `POST /watch/rooms/{id}/ticket` (like `/events`, A38). JSON text frames, `t` is the type,
 * snake_case. This file is the client half of the contract with the server (`api/src/watch.rs`,
 * #386; design doc §4.3): change both together.
 */

export type MemberId = string;

export type RoomPlayState = "playing" | "paused" | "waiting";

export interface Room {
  id: string;
  code: string;
  host: MemberId;
  /** Library file and item ids (integers, as everywhere in the API). */
  file_id: number;
  item_id: number;
  state: RoomPlayState;
  /** Members the room is waiting for (state `waiting`). */
  waiting_for: MemberId[];
  /** Where the title was at server time `at_server_ms`. */
  position_s: number;
  at_server_ms: number;
  /** Bumped on every change; a client ignores a state older than one it applied. */
  rev: number;
  wait_for_buffering: boolean;
}

export type MemberStatus = "in_sync" | "buffering" | "paused" | "catching_up";

/** A member is one connection: the same account on two devices is two members. */
export interface Member {
  id: MemberId;
  user_id: number;
  name: string;
  device: string;
  host: boolean;
  status: MemberStatus;
  pos: number;
}

export type SkipKind = "intro" | "credits";

export type ActivityKind =
  | "play" | "pause" | "seek" | "skip_intro" | "skip_credits" | "next" | "play_without"
  | "join" | "leave" | "kick";

export interface Activity {
  from: MemberId;
  name: string;
  kind: ActivityKind;
  pos: number;
  at_ms: number;
}

export type EndReason = "kicked" | "closed" | "access" | "restart";

/** The emoji a member can send (#524), in the order the clients show them. */
export const REACTIONS = ["heart", "laugh", "thumbs_up", "fire", "party", "wow", "shock", "sad", "angry"] as const;
export type ReactionKind = (typeof REACTIONS)[number];

/** A reaction as the server sends it to every member, the sender included. */
export interface Reaction {
  /** The sender's member id. */
  from: MemberId;
  name: string;
  e: ReactionKind;
}

/** Client → server. */
export type ClientMessage =
  | { t: "ping"; c: number }
  | { t: "play" }
  | { t: "pause" }
  | { t: "seek"; pos: number }
  | { t: "skip"; pos: number; kind: SkipKind }
  | { t: "next" }
  /** Anyone ends a wait; the waited-for members catch up by themselves. */
  | { t: "play_without" }
  /** Every 2 s or on change. */
  | { t: "status"; pos: number; buffering: boolean; ready: boolean }
  /**
   * This connection leaves on purpose (Leave room, closing the player), sent right before the socket
   * closes. A socket that closes without it counts as dropped: the room waits 5 minutes for it (#418).
   */
  | { t: "leave" }
  /** An emoji for everyone in the room (#524). At most 5 in 2 s per member; the server drops the rest. */
  | { t: "react"; e: ReactionKind };

/** Server → client. */
export type ServerMessage =
  | { t: "hello"; you: MemberId; room: Room; members: Member[]; activity: Activity[] }
  | { t: "pong"; c: number; s: number }
  | { t: "state"; room: Room }
  | { t: "members"; members: Member[] }
  | { t: "activity"; entry: Activity }
  | ({ t: "reaction" } & Reaction)
  | { t: "ended"; reason: EndReason };

const SERVER_TYPES = ["hello", "pong", "state", "members", "activity", "reaction", "ended"];

/** Parse one text frame; `undefined` for anything that isn't a known server message. */
export function parseServerMessage(text: string): ServerMessage | undefined {
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!m || typeof m !== "object") return undefined;
  const t = (m as { t?: unknown }).t;
  return typeof t === "string" && SERVER_TYPES.indexOf(t) >= 0 ? (m as ServerMessage) : undefined;
}

export function encodeClientMessage(m: ClientMessage): string {
  return JSON.stringify(m);
}

/**
 * Where the room's title is at `serverNowMs`: `position_s + (now − at_server_ms) / 1000` while
 * playing, else `position_s` (design doc §3.1).
 */
export function roomTarget(room: Pick<Room, "state" | "position_s" | "at_server_ms">, serverNowMs: number): number {
  if (room.state !== "playing") return room.position_s;
  return room.position_s + (serverNowMs - room.at_server_ms) / 1000;
}
