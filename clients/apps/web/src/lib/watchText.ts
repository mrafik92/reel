/**
 * Watch together (#376): the words and small decisions of the room UI, kept free of Solid and the DOM
 * so they are unit-tested (`test/watchText.test.ts`).
 */
import type { Activity, EndReason, Member, MemberStatus } from "@reel/ui";

/** The code as people read it: `K7Q4MD` → `K7Q-4MD`. */
export function formatRoomCode(code: string): string {
  const c = normalizeRoomCode(code);
  return c.length === 6 ? `${c.slice(0, 3)}-${c.slice(3)}` : c;
}

/** What someone typed, as the server compares it: case and dashes don't matter. */
export function normalizeRoomCode(code: string): string {
  return code.replace(/[^a-z0-9]/gi, "").toUpperCase();
}

/** The server's code alphabet (`api/src/watch.rs`): no look-alikes, so no 0, 1, I, L or O. */
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 6;

/** Delete on the Join with code grid. */
export const CODE_DELETE = "⌫";

/** The code alphabet as a remote keyboard (#389): rows of `width`, delete last. */
export function codeKeyRows(width = 8): string[][] {
  const rows: string[][] = [];
  for (let i = 0; i < CODE_ALPHABET.length; i += width) rows.push(CODE_ALPHABET.slice(i, i + width).split(""));
  const last = rows[rows.length - 1]!;
  if (last.length < width) last.push(CODE_DELETE);
  else rows.push([CODE_DELETE]);
  return rows;
}

/** What someone typed, kept to characters a code can have, at most six. */
export function cleanTypedCode(code: string): string {
  return normalizeRoomCode(code)
    .split("")
    .filter((ch) => CODE_ALPHABET.indexOf(ch) >= 0)
    .join("")
    .slice(0, CODE_LENGTH);
}

/** The room link people share; it signs in first when needed (D5: accounts on this server only). */
export function roomLink(origin: string, code: string, hashRouting: boolean): string {
  const path = `/watch/${formatRoomCode(code)}`;
  return `${origin.replace(/\/$/, "")}${hashRouting ? "/#" : ""}${path}`;
}

/** "Lina skipped the intro": the toast and the activity list. `undefined` for nothing worth saying. */
export function activityText(a: Pick<Activity, "kind" | "pos">, clock: (s: number) => string): string {
  switch (a.kind) {
    case "play":
      return "resumed";
    case "pause":
      return "paused";
    case "seek":
      return `jumped to ${clock(a.pos)}`;
    case "skip_intro":
      return "skipped the intro";
    case "skip_credits":
      return "skipped the credits";
    case "next":
      return "started the next episode";
    case "play_without":
      return "played without waiting";
    case "join":
      return "joined";
    case "leave":
      return "left";
    case "kick":
      return "was removed";
  }
}

/** Activity worth a toast: what others did. Your own actions you saw happen. */
export function toastWorthy(a: Pick<Activity, "from" | "kind">, you: string | undefined): boolean {
  return a.from !== you;
}

export const STATUS_LABEL: Record<MemberStatus, string> = {
  in_sync: "In sync",
  buffering: "Buffering",
  paused: "Paused",
  catching_up: "Catching up",
};

/** "You" for this connection, else the member's name. */
export function memberName(m: Pick<Member, "id" | "name">, you: string | undefined): string {
  return m.id === you ? "You" : m.name;
}

/** You first, then the host, then in the order they joined. */
export function orderMembers<M extends Pick<Member, "id" | "host">>(members: M[], you: string | undefined): M[] {
  const rank = (m: M) => (m.id === you ? 0 : m.host ? 1 : 2);
  return members
    .map((m, i) => ({ m, i }))
    .sort((a, b) => rank(a.m) - rank(b.m) || a.i - b.i)
    .map((x) => x.m);
}

/** One colour per person (by account), the same on every screen. */
const AVATAR = ["#e50914", "#2f7cf6", "#9b51e0", "#1fa463", "#f2994a", "#eb5757", "#2d9cdb", "#bb6bd9"];
export function avatarColor(userId: number): string {
  return AVATAR[Math.abs(userId) % AVATAR.length]!;
}

export function initial(name: string): string {
  const ch = name.trim().charAt(0);
  return ch ? ch.toUpperCase() : "?";
}

/** "Online" or "Last seen 2 days ago", for the invite list. */
export function presence(p: { online: boolean; last_seen?: number | null }, nowS: number): string {
  if (p.online) return "Online";
  if (!p.last_seen) return "Not seen yet";
  const d = Math.max(0, nowS - p.last_seen);
  if (d < 3600) return "Last seen just now";
  if (d < 86400) {
    const h = Math.floor(d / 3600);
    return `Last seen ${h} hour${h === 1 ? "" : "s"} ago`;
  }
  const days = Math.floor(d / 86400);
  if (days < 30) return `Last seen ${days === 1 ? "yesterday" : `${days} days ago`}`;
  return "Last seen over a month ago";
}

/** Waiting card: who the room waits for, by name. */
export function waitingTitle(names: string[]): string {
  if (!names.length) return "Waiting…";
  if (names.length === 1) return `Waiting for ${names[0]}…`;
  if (names.length === 2) return `Waiting for ${names[0]} and ${names[1]}…`;
  return `Waiting for ${names.length} people…`;
}

/** Why the room ended for this player, in a sentence. The player keeps playing alone. */
export function endedText(reason: EndReason, nextEpisode: boolean): string {
  switch (reason) {
    case "kicked":
      return "The host removed you from the room. You keep watching on your own.";
    case "access":
      return nextEpisode
        ? "The room moved to an episode you can't open, so you left the room."
        : "You can't open this title any more, so you left the room.";
    case "restart":
      return "Reel restarted, so the room ended. You keep watching on your own.";
    case "closed":
      return "The room ended. You keep watching on your own.";
  }
}

/** A failed join, in words (design doc §4.2: 403 removed, 404 gone or no access, 409 full, 429). */
export function joinErrorText(status: number, byCode: boolean): string {
  switch (status) {
    case 403:
      return "The host removed you from this room. Ask them to invite you again.";
    case 409:
      return "This room is full (8 people).";
    case 429:
      return "Too many tries. Wait a minute and try again.";
    case 404:
      return byCode
        ? "No room with that code. Check the code, or the room may have ended, or you can't open its title."
        : "This invite has expired or the room has ended.";
    default:
      return "Couldn't join the room. Try again.";
  }
}

/** A stable number for a name, for an avatar colour when there's no account id (an invite's sender). */
export function nameKey(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// ---- the Rooms page (#417) ---------------------------------------------------------------------

/** The fields of a `RoomSummary` (`GET /watch/rooms`) these texts read. */
export interface RoomLine {
  relation: "host" | "member" | "invited";
  state: "playing" | "paused" | "waiting";
  position_s: number;
  code?: string | null;
  host_name: string;
  members: { user_id: number; name: string; online: boolean }[];
  empty_since_ms?: number | null;
}

/** Whose room and how to get in: "You host · K7Q-4MD", "Sam's room · P3W-9TX", "Omar invited you". */
export function roomRelationText(r: RoomLine): string {
  const code = r.code ? ` · ${formatRoomCode(r.code)}` : "";
  if (r.relation === "host") return `You host${code}`;
  if (r.relation === "invited") return `${r.host_name || "Someone"} invited you`;
  return `${r.host_name ? `${r.host_name}'s room` : "A room you joined"}${code}`;
}

/**
 * Where the room is: "Playing · 28:54", "Paused at 52:01", or, when nobody is connected, how long it
 * has been empty and who it waits for ("Empty for 3 min · waiting for Sam to come back").
 */
export function roomStateText(r: RoomLine, nowMs: number, clock: (s: number) => string, youId?: number): string {
  if (r.empty_since_ms != null) {
    const min = Math.max(0, Math.floor((nowMs - r.empty_since_ms) / 60_000));
    const away = r.members.filter((m) => !m.online).map((m) => (m.user_id === youId ? "you" : m.name));
    const since = min < 1 ? "Empty for under a minute" : `Empty for ${min} min`;
    if (!away.length) return since;
    const who = away.length === 1 ? away[0]! : away.length === 2 ? `${away[0]} and ${away[1]}` : `${away.length} people`;
    return `${since} · waiting for ${who} to come back`;
  }
  const at = clock(Math.max(0, r.position_s));
  if (r.state === "playing") return `Playing · ${at}`;
  if (r.state === "waiting") return `Waiting for someone · ${at}`;
  return `Paused at ${at}`;
}

/** Who is in it: names, you as "You", people who dropped off marked "(away)". */
export function roomPeopleText(r: RoomLine, youId?: number): string {
  if (!r.members.length) return "Nobody yet";
  return r.members.map((m) => `${m.user_id === youId ? "You" : m.name}${m.online ? "" : " (away)"}`).join(", ");
}

/** The My Reel entry's line: "2 rooms · 1 invitation"; empty when there is nothing. */
export function roomsSummaryText(rooms: { relation: RoomLine["relation"] }[]): string {
  const invites = rooms.filter((r) => r.relation === "invited").length;
  const open = rooms.length - invites;
  const parts: string[] = [];
  if (open) parts.push(`${open} room${open === 1 ? "" : "s"}`);
  if (invites) parts.push(`${invites} invitation${invites === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/** A 429 from `POST /watch/rooms` that is about the host's limit (it points at the Rooms page). */
export function isTooManyRooms(status: number, message: string): boolean {
  return status === 429 && /Rooms page/.test(message);
}

/** People (accounts, not devices) in a room: reaction name tags show from three up (#524). */
export function peopleInRoom(members: Pick<Member, "user_id">[]): number {
  const seen: number[] = [];
  for (const m of members) if (seen.indexOf(m.user_id) < 0) seen.push(m.user_id);
  return seen.length;
}
