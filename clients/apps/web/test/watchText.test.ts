import { describe, expect, test } from "bun:test";
import {
  CODE_ALPHABET, CODE_DELETE, activityText, avatarColor, cleanTypedCode, codeKeyRows, endedText, formatRoomCode, joinErrorText, memberName, nameKey,
  normalizeRoomCode, orderMembers, presence, roomLink, toastWorthy, waitingTitle,
} from "../src/lib/watchText";

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

describe("room codes (#388)", () => {
  test("shown with a dash, compared without", () => {
    expect(formatRoomCode("K7Q4MD")).toBe("K7Q-4MD");
    expect(formatRoomCode("k7q-4md")).toBe("K7Q-4MD");
    expect(normalizeRoomCode(" k7q-4md ")).toBe("K7Q4MD");
    expect(formatRoomCode("ABC")).toBe("ABC");
  });
  test("typed codes keep only the server's alphabet, six at most", () => {
    expect(cleanTypedCode("k7q-4md")).toBe("K7Q4MD");
    // 0, 1, I, L and O are never in a code
    expect(cleanTypedCode("O0I1L K7Q4MDXYZ")).toBe("K7Q4MD");
  });
  test("the remote's key grid (#389): every code character once, delete last, four rows of eight", () => {
    const rows = codeKeyRows(8);
    expect(rows.length).toBe(4);
    rows.forEach((r) => expect(r.length).toBe(8));
    const flat = rows.flat();
    expect(flat[flat.length - 1]).toBe(CODE_DELETE);
    expect(flat.slice(0, -1).join("")).toBe(CODE_ALPHABET);
    expect(codeKeyRows(31).map((r) => r.length)).toEqual([31, 1]);
  });
  test("room link, with and without hash routing", () => {
    expect(roomLink("https://reel.example/", "K7Q4MD", false)).toBe("https://reel.example/watch/K7Q-4MD");
    expect(roomLink("file:///app/index.html", "K7Q4MD", true)).toBe("file:///app/index.html/#/watch/K7Q-4MD");
  });
});

describe("activity", () => {
  test("words for every kind", () => {
    expect(activityText({ kind: "skip_intro", pos: 92 }, clock)).toBe("skipped the intro");
    expect(activityText({ kind: "play", pos: 0 }, clock)).toBe("resumed");
    expect(activityText({ kind: "seek", pos: 3734 }, clock)).toBe("jumped to 62:14");
    for (const k of ["pause", "skip_credits", "next", "play_without", "join", "leave", "kick"] as const) {
      expect(activityText({ kind: k, pos: 1 }, clock).length).toBeGreaterThan(2);
    }
  });
  test("toasts only for what others did", () => {
    expect(toastWorthy({ from: "m1", kind: "pause" }, "m1")).toBe(false);
    expect(toastWorthy({ from: "m2", kind: "pause" }, "m1")).toBe(true);
  });
});

describe("members", () => {
  const ms = [
    { id: "a", host: false, name: "Sam" },
    { id: "b", host: true, name: "Lina" },
    { id: "c", host: false, name: "Omar" },
    { id: "me", host: false, name: "Rafik" },
  ];
  test("you first, then the host, then by joining order", () => {
    expect(orderMembers(ms, "me").map((m) => m.id)).toEqual(["me", "b", "a", "c"]);
  });
  test("you are You", () => {
    expect(memberName(ms[3]!, "me")).toBe("You");
    expect(memberName(ms[0]!, "me")).toBe("Sam");
  });
  test("one colour per account, stable for a name", () => {
    expect(avatarColor(3)).toBe(avatarColor(3));
    expect(avatarColor(3)).not.toBe(avatarColor(4));
    expect(nameKey("Lina")).toBe(nameKey("Lina"));
  });
});

describe("presence and messages", () => {
  const now = 1_000_000;
  test("online first wording", () => {
    expect(presence({ online: true, last_seen: now - 5 }, now)).toBe("Online");
    expect(presence({ online: false, last_seen: now - 2 * 86400 }, now)).toBe("Last seen 2 days ago");
    expect(presence({ online: false, last_seen: now - 86400 }, now)).toBe("Last seen yesterday");
    expect(presence({ online: false, last_seen: now - 7200 }, now)).toBe("Last seen 2 hours ago");
    expect(presence({ online: false, last_seen: null }, now)).toBe("Not seen yet");
  });
  test("waiting titles", () => {
    expect(waitingTitle(["Lina"])).toBe("Waiting for Lina…");
    expect(waitingTitle(["Lina", "Sam"])).toBe("Waiting for Lina and Sam…");
    expect(waitingTitle(["a", "b", "c"])).toBe("Waiting for 3 people…");
  });
  test("why the room ended, and why a join failed", () => {
    expect(endedText("access", true)).toContain("episode");
    expect(endedText("kicked", false)).toContain("removed");
    expect(endedText("restart", false)).toContain("on your own");
    expect(joinErrorText(409, true)).toContain("full");
    expect(joinErrorText(403, false)).toContain("removed");
    expect(joinErrorText(404, true)).toContain("code");
    expect(joinErrorText(404, false)).toContain("expired");
  });
});
