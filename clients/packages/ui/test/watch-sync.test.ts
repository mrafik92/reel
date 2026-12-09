import { describe, expect, test } from "bun:test";
import { ClockOffset } from "../src/watch/clock";
import { parseServerMessage, roomTarget, type Room } from "../src/watch/protocol";
import { RoomSync, type RoomSyncOptions } from "../src/watch/sync";
import { MockRoom } from "../src/watch/mock";
import { connectWebSocket } from "../src/watch/socket";
import { FakePlayer, FakeServer, FakeTimers, RoomGoneError, flush, room } from "./watch-fakes";

const SKEW = 5000; // the server's clock runs 5 s ahead of this device

function setup(o: { canRate?: boolean; skewMs?: number; player?: boolean; opts?: Partial<RoomSyncOptions> } = {}) {
  const t = new FakeTimers();
  const server = new FakeServer(t, o.skewMs ?? SKEW);
  const player = new FakePlayer(t, o.canRate ?? true);
  const sync = new RoomSync({
    connect: server.connect, adapter: o.player === false ? undefined : player, fileId: 1, timers: t, ...o.opts,
  });
  sync.start();
  const serverNow = () => t.now() + (o.skewMs ?? SKEW);
  /** The server's hello, with the room `over` at the server's current time. */
  const hello = (over: Partial<Room> = {}) =>
    server.push({
      t: "hello", you: "m2", room: room({ at_server_ms: serverNow(), ...over }),
      members: [
        { id: "m1", user_id: 1, name: "Lina", device: "TV", host: true, status: "in_sync", pos: 0 },
        { id: "m2", user_id: 2, name: "Sam", device: "Laptop", host: false, status: "in_sync", pos: 0 },
      ],
      activity: [],
    });
  const state = (over: Partial<Room>) => server.push({ t: "state", room: room({ at_server_ms: serverNow(), ...over }) });
  const target = () => roomTarget(sync.snapshot.room!, serverNow());
  return { t, server, player, sync, hello, state, serverNow, target };
}

/** Joined a playing room at 100 s with the player at 100 s and the clock measured. */
async function joinedPlaying(o: Parameters<typeof setup>[0] = {}) {
  const s = setup(o);
  await s.t.advance(0);
  s.player.pos = 100;
  s.hello({ position_s: 100 });
  await s.t.advance(1500); // quick pings answered; the player started and settled
  s.server.sent = [];
  s.player.calls = [];
  return s;
}

describe("clock offset (design §3.2)", () => {
  test("offset = s − (c + rtt/2), from the lowest-RTT sample of the last eight", () => {
    const c = new ClockOffset();
    expect(c.ready).toBe(false);
    expect(c.offsetMs).toBe(0);
    // sent at 1000, answered at 1100 (rtt 100); the server read 6050 → offset 5000
    expect(c.add(1000, 6050, 1100)).toEqual({ offsetMs: 5000, rttMs: 100 });
    c.add(2000, 7030, 2020); // rtt 20 → offset 5020: the better sample wins
    expect(c.offsetMs).toBe(5020);
    c.add(3000, 9000, 3300); // rtt 300, offset 5850: ignored while a better one is kept
    expect(c.offsetMs).toBe(5020);
    for (let i = 0; i < 7; i++) c.add(4000 + i, 9000 + i + 100, 4000 + i + 200); // rtt 200, offset 5000
    // the rtt-20 sample is now older than the last eight
    expect(c.best()).toEqual({ offsetMs: 5000, rttMs: 200 });
  });

  test("impossible samples are dropped", () => {
    const c = new ClockOffset();
    expect(c.add(1000, 5000, 900)).toBeUndefined(); // answered before it was sent
    expect(c.add(1000, 5000, 20_000)).toBeUndefined(); // a 19 s round trip
    expect(c.ready).toBe(false);
  });

  test("five quick pings after hello, then one every 10 s; the offset is applied", async () => {
    const { t, server, sync, hello } = setup();
    await t.advance(0);
    expect(server.of("ping").length).toBe(0); // nothing before the server's hello
    hello();
    await t.advance(1100);
    expect(server.of("ping").length).toBe(5);
    await t.advance(9000);
    expect(server.of("ping").length).toBe(5);
    await t.advance(1100);
    expect(server.of("ping").length).toBe(6);
    expect(sync.snapshot.offsetMs).toBe(SKEW);
    expect(sync.snapshot.rttMs).toBe(40);
  });
});

describe("protocol", () => {
  test("unknown or broken frames are ignored", () => {
    expect(parseServerMessage("nope")).toBeUndefined();
    expect(parseServerMessage('{"t":"chat","text":"hi"}')).toBeUndefined();
    expect(parseServerMessage('{"t":"pong","c":1,"s":2}')).toEqual({ t: "pong", c: 1, s: 2 });
  });

  test("target position: moves with the server clock only while playing", () => {
    const r = room({ position_s: 10, at_server_ms: 1000 });
    expect(roomTarget(r, 3500)).toBe(12.5);
    expect(roomTarget({ ...r, state: "paused" }, 3500)).toBe(10);
    expect(roomTarget({ ...r, state: "waiting" }, 3500)).toBe(10);
  });
});

describe("joining", () => {
  test("a playing room: waits for the clock, then seeks to the room and plays", async () => {
    const { t, player, hello, sync, target } = setup();
    await t.advance(0);
    player.pos = 20; // the session opened somewhere else
    hello({ position_s: 100 });
    // no clock sample yet: a skewed clock would pick the wrong spot (rate:1 is the capability probe)
    expect(player.calls).toEqual(["rate:1"]);
    await t.advance(100);
    expect(player.calls).toContain("play");
    // once the player reports where it is, the loop sees 80 s and seeks
    await t.advance(1000);
    expect(player.calls.find((c) => c.startsWith("seek"))).toMatch(/^seek:10[01]\.\d+/);
    await t.advance(3000);
    expect(Math.abs(player.pos - target())).toBeLessThan(0.3);
    expect(sync.snapshot.connection).toBe("open");
    expect(sync.snapshot.you).toBe("m2");
  });

  test("a paused room: pauses at the room's position without waiting for the clock", async () => {
    const { t, player, hello } = setup();
    await t.advance(0);
    player.pos = 50;
    player.playing = true;
    hello({ state: "paused", position_s: 70 });
    // the player hasn't reported a position yet: nothing to compare
    await t.advance(300);
    expect(player.calls).toContain("seek:70.00");
  });
});

describe("drift loop (design §3.3)", () => {
  test("under 0.3 s: nothing", async () => {
    const { t, player } = await joinedPlaying();
    player.pos += 0.2;
    await t.advance(3000);
    expect(player.calls).toEqual([]);
  });

  test("0.3–2 s ahead: 0.95× until under 0.1 s, then 1×", async () => {
    const { t, player, sync, target } = await joinedPlaying();
    player.pos += 1;
    await t.advance(1000); // seen at the next timeupdate, acted on at the next check
    expect(player.rate).toBe(0.95);
    expect(sync.snapshot.correction).toBe("rate");
    // 1 s at −5 %: about 20 s
    await t.advance(15_000);
    expect(player.rate).toBe(0.95);
    await t.advance(6_000);
    expect(player.rate).toBe(1);
    expect(player.calls.filter((c) => c.startsWith("seek"))).toEqual([]);
    expect(Math.abs(player.pos - target())).toBeLessThan(0.15);
    expect(sync.snapshot.correction).toBe("none");
  });

  test("0.3–2 s behind: 1.05×; a rate reset under it is applied again", async () => {
    const { t, player } = await joinedPlaying();
    player.pos -= 0.6;
    await t.advance(1000);
    expect(player.rate).toBe(1.05);
    player.rate = 1; // e.g. a new source reset playbackRate
    await t.advance(500);
    expect(player.rate).toBe(1.05);
    await t.advance(15_000);
    expect(player.rate).toBe(1);
  });

  test("over 2 s: a seek to the target plus the expected seek time, learnt from the last seek", async () => {
    const { t, player, target } = await joinedPlaying();
    const leads: number[] = [];
    const seek = player.seek.bind(player);
    player.seek = (p) => {
      leads.push(p - target());
      seek(p);
    };
    player.seekDelayMs = 1000;
    player.pos -= 5;
    await t.advance(1000);
    expect(leads.length).toBe(1);
    expect(leads[0]).toBeCloseTo(0.3, 2); // the default lead
    await t.advance(1600);
    // it landed 0.7 s behind (a 1 s seek, a 0.3 s lead): the rate step closes that
    player.pos -= 5;
    await t.advance(1000);
    expect(leads.length).toBe(2);
    // the lead moved halfway to the real 1 s
    expect(leads[1]).toBeGreaterThan(0.6);
    expect(leads[1]).toBeLessThan(1);
  });

  test("a player without setRate seeks only, above 1 s", async () => {
    const { t, player } = await joinedPlaying({ canRate: false });
    player.pos += 0.8;
    await t.advance(2000);
    expect(player.calls).toEqual([]);
    player.pos += 0.5;
    await t.advance(1000);
    expect(player.calls.length).toBe(1);
    expect(player.calls[0]).toMatch(/^seek:/);
  });

  test("thresholds are options (the cast adapter's 3 s)", async () => {
    const { t, player } = await joinedPlaying({ canRate: false, opts: { thresholds: { seekOnlyS: 3 } } });
    player.pos += 2.5;
    await t.advance(2000);
    expect(player.calls).toEqual([]);
    player.pos += 1;
    await t.advance(1000);
    expect(player.calls[0]).toMatch(/^seek:/);
  });

  test("no correction while the player buffers", async () => {
    const { t, player, sync } = await joinedPlaying();
    sync["onBuffering"](true);
    player.pos -= 5;
    await t.advance(1000);
    expect(player.calls).toEqual([]);
  });
});

describe("commands and self-event suppression", () => {
  test("the room's pause and play don't come back as commands", async () => {
    const { t, server, player, state } = await joinedPlaying();
    state({ state: "paused", position_s: player.pos, rev: 2 });
    await t.advance(500);
    expect(player.playing).toBe(false);
    state({ state: "playing", position_s: player.pos, rev: 3 });
    await t.advance(500);
    expect(player.playing).toBe(true);
    expect(server.commands()).toEqual([]);
  });

  test("a correction seek isn't a command", async () => {
    const { t, server, player } = await joinedPlaying();
    player.pos -= 5;
    await t.advance(2000);
    expect(player.calls.some((c) => c.startsWith("seek"))).toBe(true);
    expect(server.commands()).toEqual([]);
  });

  test("the viewer's pause applies at once, goes to the room, and the server's answer replaces it", async () => {
    const { t, server, player, sync, state } = await joinedPlaying();
    sync.pause();
    expect(player.playing).toBe(false);
    expect(sync.snapshot.room!.state).toBe("paused");
    await t.advance(10);
    expect(server.commands()).toEqual(["pause"]);
    state({ state: "paused", position_s: player.pos, rev: 2 });
    await t.advance(5000);
    expect(sync.snapshot.room!.rev).toBe(2);
    expect(player.playing).toBe(false);
    expect(server.commands()).toEqual(["pause"]); // its own pause event wasn't sent again
  });

  test("pause in a paused room and play in a playing one send nothing", async () => {
    const { t, server, sync, state, player } = await joinedPlaying();
    sync.play();
    state({ state: "paused", position_s: player.pos, rev: 2 });
    await t.advance(10);
    sync.pause();
    await t.advance(10);
    expect(server.commands()).toEqual([]);
  });

  test("an unanswered local change lapses back to the server's state", async () => {
    const { t, player, sync } = await joinedPlaying();
    sync.pause();
    await t.advance(3500);
    expect(sync.snapshot.room!.state).toBe("playing");
    expect(player.playing).toBe(true);
  });

  test("seek, skip, next and play without are sent; seek and skip move the player at once", async () => {
    const { t, server, player, sync } = await joinedPlaying();
    sync.seek(600);
    expect(player.calls).toContain("seek:600.00");
    sync.skip(700, "intro");
    sync.next();
    sync.playWithout();
    await t.advance(10);
    expect(server.sent.filter((m) => m.t !== "ping" && m.t !== "status")).toEqual([
      { t: "seek", pos: 600 }, { t: "skip", pos: 700, kind: "intro" }, { t: "next" }, { t: "play_without" },
    ]);
  });

  test("a pause from outside the page (media keys) becomes a room command; a recovery's doesn't", async () => {
    const { t, server, player, sync } = await joinedPlaying();
    player.ev.emit("recovering", { attempt: 1, reason: "network" });
    player.external("pause");
    await t.advance(10);
    expect(server.commands()).toEqual([]);
    player.ev.emit("recovering", null);
    player.external("play");
    await t.advance(10);
    player.external("pause");
    await t.advance(10);
    expect(server.commands()).toEqual(["pause"]);
    expect(sync.snapshot.room!.state).toBe("paused");
  });

  test("blocked autoplay: reported, and the viewer's play starts it without a command", async () => {
    const { t, server, player, sync, hello } = setup();
    player.rejectPlay = "NotAllowedError";
    await t.advance(0);
    hello({ position_s: 100 });
    await t.advance(1000);
    expect(sync.snapshot.blocked).toBe(true);
    player.rejectPlay = undefined;
    sync.play();
    await t.advance(10);
    expect(player.playing).toBe(true);
    expect(sync.snapshot.blocked).toBe(false);
    expect(server.commands()).toEqual([]);
  });
});

describe("room state", () => {
  test("a state older than one applied is ignored", async () => {
    const { t, player, sync, state } = await joinedPlaying();
    state({ state: "paused", position_s: 300, rev: 5 });
    await t.advance(10);
    state({ state: "playing", position_s: 10, rev: 4 });
    await t.advance(1000);
    expect(sync.snapshot.room!.rev).toBe(5);
    expect(player.playing).toBe(false);
    expect(player.calls).toContain("seek:300.00");
  });

  test("waiting: the player pauses and the snapshot names who it waits for", async () => {
    const { t, player, sync, state } = await joinedPlaying();
    state({ state: "waiting", waiting_for: ["m1"], position_s: player.pos, rev: 2 });
    await t.advance(10);
    expect(player.playing).toBe(false);
    expect(sync.snapshot.waitingFor.map((m) => m.name)).toEqual(["Lina"]);
  });

  test("members and activity reach the snapshot; a new entry is an event", async () => {
    const { t, server, sync } = await joinedPlaying();
    const toasts: string[] = [];
    sync.on("activity", (a) => toasts.push(`${a.name} ${a.kind}`));
    server.push({ t: "activity", entry: { from: "m1", name: "Lina", kind: "pause", pos: 101, at_ms: 1 } });
    server.push({ t: "members", members: [] });
    await t.advance(0);
    expect(toasts).toEqual(["Lina pause"]);
    expect(sync.snapshot.activity.length).toBe(1);
    expect(sync.snapshot.members).toEqual([]);
  });

  test("reactions (#524): ours show at once and go to the room, 5 in 2 s; the echo and unknown emoji are skipped", async () => {
    const { t, server, sync } = await joinedPlaying();
    const seen: string[] = [];
    sync.on("reaction", (r) => seen.push(`${r.name} ${r.e}`));
    expect(sync.react("fire")).toBe(true);
    expect(seen).toEqual(["Sam fire"]);
    for (let i = 0; i < 5; i++) sync.react("laugh");
    expect(server.of("react").map((m) => m.e)).toEqual(["fire", "laugh", "laugh", "laugh", "laugh"]);
    expect(seen.length).toBe(5);
    await t.advance(2000);
    expect(sync.react("heart")).toBe(true);
    // the server's echo of our own, someone else's, and an emoji this client doesn't know
    server.push({ t: "reaction", from: "m2", name: "Sam", e: "fire" });
    server.push({ t: "reaction", from: "m1", name: "Lina", e: "party" });
    server.push({ t: "reaction", from: "m1", name: "Lina", e: "unicorn" } as never);
    await t.advance(0);
    expect(seen.slice(-2)).toEqual(["Sam heart", "Lina party"]);
    expect(sync.snapshot.activity.length).toBe(0);
  });

  test("no reaction before the room is open", async () => {
    const { t, server, sync } = setup();
    await t.advance(0);
    expect(sync.react("heart")).toBe(false);
    expect(server.of("react").length).toBe(0);
  });

  test("next episode: the owner is told, the old player is left alone, the new one is followed", async () => {
    const { t, server, player, sync, state } = await joinedPlaying();
    const titles: number[] = [];
    sync.on("title", (r) => titles.push(r.file_id));
    state({ file_id: 2, item_id: 12, position_s: 0, rev: 2 });
    await t.advance(2500);
    expect(titles).toEqual([2]);
    expect(sync.snapshot.titlePending).toBe(true);
    expect(player.calls).toEqual([]);
    expect(server.of("status").pop()!.ready).toBe(false);
    const next = new FakePlayer(t);
    await next.load("x");
    sync.attach(next, 2);
    await t.advance(1000);
    expect(next.playing).toBe(true);
    expect(sync.snapshot.titlePending).toBe(false);
    expect(server.of("status").pop()!.ready).toBe(true);
  });
});

describe("status reports (design §3.4)", () => {
  test("every 2 s with the position; buffering after a 250 ms debounce, at once when it ends", async () => {
    const { t, server, player } = await joinedPlaying();
    await player.load("x");
    await t.advance(4000);
    const st = server.of("status");
    expect(st.length).toBe(2);
    expect(st[1]!.pos - st[0]!.pos).toBeCloseTo(2, 1);
    expect(st[st.length - 1]).toMatchObject({ buffering: false, ready: true });
    server.sent = [];
    player.ev.emit("buffering", true);
    await t.advance(100);
    // not ready any more (reported at once), but not "buffering" yet
    expect(server.of("status").pop()).toMatchObject({ buffering: false, ready: false });
    await t.advance(200);
    // 250 ms in: reported; the server times the 1.5 s before the room waits
    expect(server.of("status").pop()).toMatchObject({ buffering: true, ready: false });
    server.sent = [];
    player.ev.emit("buffering", false);
    await t.advance(250); // on change, at most one report per 250 ms
    expect(server.of("status").pop()).toMatchObject({ buffering: false, ready: true });
  });

  test("a seek counts as not ready until it lands, also while paused (no `waiting` then)", async () => {
    const { t, server, player, state } = await joinedPlaying();
    await player.load("x");
    await t.advance(300);
    server.sent = [];
    // the server waits for everyone after a seek: the room is paused at the new position
    state({ state: "waiting", waiting_for: ["m1", "m2"], position_s: 900, rev: 2 });
    await t.advance(10);
    expect(player.calls).toContain("seek:900.00");
    expect(server.of("status").pop()).toMatchObject({ ready: false, pos: 900 });
    await t.advance(300); // the player reports 900: landed
    expect(server.of("status").pop()).toMatchObject({ ready: true, buffering: false, pos: 900 });
  });

  test("a seek that lands while the data is still loading is ready once buffering ends, paused (#388)", async () => {
    const { t, server, player, state } = await joinedPlaying();
    await player.load("x");
    player.realistic = true;
    player.seekDelayMs = 1000;
    await t.advance(300);
    server.sent = [];
    // Someone seeks while the room plays: the server waits for everyone at 900 s. This player
    // pauses and seeks; its one `timeupdate` comes while it is still loading, and then only
    // `buffering: false` (a paused `<video>` raises no further `timeupdate`).
    state({ state: "waiting", waiting_for: ["m1", "m2"], position_s: 900, rev: 2 });
    await t.advance(10);
    expect(player.calls).toContain("seek:900.00");
    await t.advance(1500);
    expect(server.of("status").pop()).toMatchObject({ ready: true, buffering: false, pos: 900 });
  });

  test("a blip under 250 ms is never reported as buffering", async () => {
    const { t, server, player } = await joinedPlaying();
    player.ev.emit("buffering", true);
    await t.advance(200);
    player.ev.emit("buffering", false);
    await t.advance(3000);
    expect(server.of("status").some((s) => s.buffering)).toBe(false);
  });
});

describe("connection", () => {
  test("reconnects with backoff and a fresh connect (ticket) each time; hello resets it", async () => {
    const { t, server, sync, hello } = await joinedPlaying();
    expect(server.connects).toBe(1);
    server.failWith = [new Error("down"), new Error("down")];
    server.drop();
    expect(sync.snapshot.connection).toBe("reconnecting");
    await t.advance(1000);
    expect(server.connects).toBe(2); // failed
    await t.advance(2000);
    expect(server.connects).toBe(3); // failed
    await t.advance(3999);
    expect(server.connects).toBe(3);
    await t.advance(1);
    expect(server.connects).toBe(4);
    hello({ position_s: 130, rev: 1 }); // a fresh connection's hello applies whatever its rev
    await t.advance(10);
    expect(sync.snapshot.connection).toBe("open");
    expect(sync.snapshot.room!.position_s).toBe(130);
    server.drop();
    await t.advance(1000);
    expect(server.connects).toBe(5); // backoff back to 1 s
  });

  test("the room goes on with the last state while disconnected", async () => {
    const { t, server, player, target } = await joinedPlaying();
    server.failWith = Array.from({ length: 10 }, () => new Error("down"));
    server.drop();
    player.pos -= 1;
    await t.advance(30_000);
    expect(Math.abs(player.pos - target())).toBeLessThan(0.3);
  });

  test("ended: reported, the player plays on at 1×, no reconnect", async () => {
    const { t, server, player, sync } = await joinedPlaying();
    const ended: string[] = [];
    sync.on("ended", (r) => ended.push(r));
    player.pos += 1;
    await t.advance(1000);
    expect(player.rate).toBe(0.95);
    server.push({ t: "ended", reason: "kicked" });
    await t.advance(10);
    expect(ended).toEqual(["kicked"]);
    expect(player.rate).toBe(1);
    expect(player.playing).toBe(true);
    expect(sync.snapshot).toMatchObject({ connection: "ended", ended: "kicked" });
    server.drop();
    await t.advance(30_000);
    expect(server.connects).toBe(1);
  });

  test("leaving says so before the socket closes; an end from the server doesn't (#418)", async () => {
    const { t, server, sync } = await joinedPlaying();
    sync.leave();
    expect(server.sent.map((m) => m.t)).toEqual(["leave"]);
    expect(server.open).toBe(false);
    expect(sync.snapshot.connection).toBe("ended");
    sync.destroy();
    expect(server.sent.length).toBe(1);
    // ended by the server: nothing to say
    const s2 = await joinedPlaying();
    s2.server.push({ t: "ended", reason: "closed" });
    await s2.t.advance(10);
    s2.sync.destroy();
    expect(s2.server.of("leave")).toEqual([]);
    await t.advance(30_000);
    expect(server.connects).toBe(1);
  });

  test("a room that is gone on reconnect ends", async () => {
    const { t, server, sync } = await joinedPlaying();
    server.failWith = [new RoomGoneError("access")];
    server.drop();
    await t.advance(1000);
    expect(sync.snapshot.ended).toBe("access");
    await t.advance(60_000);
    expect(server.connects).toBe(2);
  });
});

describe("mock room (?mock=1)", () => {
  function mockSetup() {
    const t = new FakeTimers();
    const mock = new MockRoom({ fileId: 1, itemId: 11, durationS: 600, startS: 30, timers: t, next: { fileId: 2, itemId: 12 } });
    const player = new FakePlayer(t, true, 600);
    player.pos = 30;
    const sync = new RoomSync({ connect: mock.connect, adapter: player, fileId: 1, timers: t });
    sync.start();
    return { t, mock, player, sync };
  }

  test("the player follows the simulated member's pause, play and seek", async () => {
    const { t, mock, player, sync } = mockSetup();
    await player.load("x");
    await t.advance(5000);
    expect(player.playing).toBe(true);
    expect(sync.snapshot.offsetMs).toBe(1234);
    await t.advance(1500); // 6 s: Lina pauses
    expect(player.playing).toBe(false);
    expect(sync.snapshot.activity.map((a) => `${a.name} ${a.kind}`)).toContain("Lina pause");
    await t.advance(4000); // 10 s: Lina plays
    expect(player.playing).toBe(true);
    await t.advance(6000); // 16 s: Lina seeks 20 s ahead
    await t.advance(2000);
    expect(Math.abs(player.pos - mock.target())).toBeLessThan(0.3);
    expect(sync.snapshot.members.map((m) => m.name)).toEqual(["Lina", "You"]);
  });

  test("simulated members react, and our reaction comes back from the room once (#524)", async () => {
    const t = new FakeTimers();
    const mock = new MockRoom({
      fileId: 1, itemId: 11, durationS: 600, timers: t, reactEveryMs: 4000, extra: [{ name: "Sam", device: "LG TV" }],
    });
    const sync = new RoomSync({ connect: mock.connect, fileId: 1, timers: t });
    sync.start();
    const seen: string[] = [];
    sync.on("reaction", (r) => seen.push(r.name));
    await t.advance(5000); // one tick at 4 s, its burst over by 4.6 s
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((n) => n === "Lina" || n === "Sam")).toBe(true);
    expect(sync.snapshot.members.map((m) => m.name)).toEqual(["Lina", "Sam", "You"]);
    seen.length = 0;
    mock.react("wow", 1);
    sync.react("heart");
    await t.advance(200);
    expect(seen).toEqual(["You", "Sam"]);
    mock.close();
  });

  test("the simulated member buffering puts the room in waiting, then it plays on", async () => {
    const { t, player, sync } = mockSetup();
    await player.load("x");
    await t.advance(25_100);
    expect(sync.snapshot.room!.state).toBe("waiting");
    expect(sync.snapshot.waitingFor.map((m) => m.name)).toEqual(["Lina"]);
    expect(player.playing).toBe(false);
    await t.advance(3500);
    expect(sync.snapshot.room!.state).toBe("playing");
    expect(player.playing).toBe(true);
  });

  test("next, a dropped network and the end of the room", async () => {
    const { t, mock, sync } = mockSetup();
    const titles: number[] = [];
    sync.on("title", (r) => titles.push(r.file_id));
    await t.advance(1000);
    sync.next();
    await t.advance(200);
    expect(titles).toEqual([2]);
    mock.drop();
    await t.advance(100);
    expect(sync.snapshot.connection).toBe("reconnecting");
    await t.advance(1500);
    expect(sync.snapshot.connection).toBe("open");
    mock.end("closed");
    await t.advance(200);
    expect(sync.snapshot.ended).toBe("closed");
  });
});

describe("connectWebSocket", () => {
  class FakeWs {
    readyState = 0;
    sent: string[] = [];
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    constructor(public url: string) {}
    send(d: string) {
      this.sent.push(d);
    }
    close() {
      this.readyState = 3;
    }
  }

  test("asks for a fresh URL (ticket) per connect, forwards text frames and the close", async () => {
    const urls = ["wss://r/socket?ticket=a", "wss://r/socket?ticket=b"];
    const made: FakeWs[] = [];
    const connect = connectWebSocket(async () => urls.shift()!, (u) => {
      const w = new FakeWs(u);
      made.push(w);
      return w;
    });
    const got: string[] = [];
    let closed = 0;
    const p = connect({ message: (m) => got.push(m), closed: () => closed++ });
    await flush();
    const ws = made[0]!;
    expect(ws.url).toBe("wss://r/socket?ticket=a");
    ws.readyState = 1;
    ws.onopen!({});
    const c = await p;
    c.send("x");
    ws.onmessage!({ data: '{"t":"pong","c":1,"s":2}' });
    ws.onmessage!({ data: new ArrayBuffer(2) }); // binary frames aren't the protocol
    ws.onclose!({});
    expect(ws.sent).toEqual(["x"]);
    expect(got).toEqual(['{"t":"pong","c":1,"s":2}']);
    expect(closed).toBe(1);
    const p2 = connect({ message: () => {}, closed: () => {} });
    await flush();
    expect(made[1]!.url).toBe("wss://r/socket?ticket=b");
    made[1]!.onclose!({});
    await expect(p2).rejects.toThrow("closed before opening");
  });

  test("a gone room rejects with RoomGoneError from the URL step", async () => {
    const connect = connectWebSocket(async () => {
      throw new RoomGoneError("access");
    });
    await expect(connect({ message: () => {}, closed: () => {} })).rejects.toBeInstanceOf(RoomGoneError);
  });
});
