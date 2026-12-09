import { realTimers, type Timers } from "./clock";
import {
  REACTIONS, roomTarget,
  type Activity, type ActivityKind, type ClientMessage, type EndReason, type Member, type ReactionKind, type Room,
  type ServerMessage,
} from "./protocol";
import type { RoomConnect, RoomConnection, RoomConnectionHandlers } from "./socket";

/**
 * A fake room server in the page, for mock mode (`?mock=1`) and tests: it speaks the room socket
 * protocol (`protocol.ts`), keeps the room's clock (skewed from the page's, so the clock offset is
 * exercised), and has a simulated second member who pauses, plays, seeks and buffers on a script.
 * The UI tickets (#388, #389) build on it without a server. Rules follow the design doc §3 loosely:
 * enough to look right, not a copy of the server's state machine.
 */

export interface MockRoomOptions {
  fileId: number;
  itemId: number;
  /** Title length (s): the script keeps its seeks inside it. */
  durationS: number;
  /** What `next` moves to. Without it `next` does nothing. */
  next?: { fileId: number; itemId: number };
  /** Start position (s) and whether the room starts playing. */
  startS?: number;
  playing?: boolean;
  /** Run the simulated member's script (default on). */
  script?: boolean;
  /** The fake server's clock minus the page's (ms). */
  skewMs?: number;
  /** One-way delay of every message (ms). */
  latencyMs?: number;
  /** Who is host: this player or the simulated member. */
  host?: "you" | "other";
  waitForBuffering?: boolean;
  /** The simulated member's name and device. */
  otherName?: string;
  otherDevice?: string;
  /** This player's name and device. */
  youName?: string;
  youDevice?: string;
  /** More simulated members: they are listed in sync and only send reactions (#524). */
  extra?: { name: string; device: string }[];
  /** How often (ms) a simulated member sends a reaction while the script runs; 0: never (#524). */
  reactEveryMs?: number;
  timers?: Timers;
}

/** One step of the simulated member's script, `atS` seconds into each loop. */
export interface MockStep {
  atS: number;
  act: "pause" | "play" | "seek_forward" | "seek_back" | "buffer" | "skip_intro";
}

/** The default loop (45 s): pause, play, seek forward, buffer for 3 s, seek back. */
export const MOCK_SCRIPT: MockStep[] = [
  { atS: 6, act: "pause" },
  { atS: 10, act: "play" },
  { atS: 16, act: "seek_forward" },
  { atS: 25, act: "buffer" },
  { atS: 36, act: "seek_back" },
];
const LOOP_S = 45;
const BUFFER_S = 3;
const WAIT_MAX_MS = 20_000;
const OTHER_ID = "m-other";
const EXTRA_ID = "m-extra-";

interface Peer {
  id: string;
  h: RoomConnectionHandlers;
  open: boolean;
  status: { pos: number; buffering: boolean; ready: boolean };
}

export class MockRoom {
  readonly room: Room;
  private t: Timers;
  private o: Required<Omit<MockRoomOptions, "next" | "timers">> & Pick<MockRoomOptions, "next">;
  private peers: Peer[] = [];
  private seq = 0;
  private activity: Activity[] = [];
  private otherStatus: Member["status"] = "in_sync";
  private otherBuffering = false;
  private scriptTimer?: unknown;
  private membersTimer?: unknown;
  private reactTimer?: unknown;
  private waitTimer?: unknown;
  private stepAt = 0;
  private closed = false;

  constructor(opts: MockRoomOptions) {
    this.t = opts.timers ?? realTimers;
    this.o = {
      startS: 0, playing: true, script: true, skewMs: 1234, latencyMs: 25, host: "you", waitForBuffering: true,
      otherName: "Lina", otherDevice: "Living room TV", youName: "You", youDevice: "This browser",
      extra: [], reactEveryMs: 5000,
      ...opts,
    } as MockRoom["o"];
    this.room = {
      id: "mock-room", code: "K7Q-4MD", host: this.o.host === "other" ? OTHER_ID : "",
      file_id: opts.fileId, item_id: opts.itemId,
      state: this.o.playing ? "playing" : "paused", waiting_for: [],
      position_s: this.o.startS, at_server_ms: this.serverNow(), rev: 1, wait_for_buffering: this.o.waitForBuffering,
    };
    if (this.o.script) this.scriptTimer = this.t.setInterval(() => this.scriptTick(), 500);
    this.membersTimer = this.t.setInterval(() => this.broadcastMembers(), 2000);
    if (this.o.script && this.o.reactEveryMs > 0) this.reactTimer = this.t.setInterval(() => this.reactTick(), this.o.reactEveryMs);
  }

  /** The `connect` function to give `RoomSync`. */
  readonly connect: RoomConnect = (h) =>
    new Promise<RoomConnection>((resolve, reject) => {
      this.t.setTimeout(() => {
        if (this.closed) {
          reject(new Error("mock room: closed"));
          return;
        }
        const peer: Peer = { id: `m-you-${++this.seq}`, h, open: true, status: { pos: 0, buffering: false, ready: false } };
        this.peers.push(peer);
        if (!this.room.host) this.room.host = peer.id;
        resolve({
          send: (text) => this.later(() => peer.open && this.onClient(peer, text)),
          close: () => this.disconnect(peer, false),
        });
        this.later(() => {
          this.sendTo(peer, { t: "hello", you: peer.id, room: { ...this.room }, members: this.members(), activity: this.activity.slice() });
          this.log(peer.id, "join", this.target());
          this.broadcastMembers();
        });
      }, this.o.latencyMs);
    });

  serverNow(): number {
    return this.t.now() + this.o.skewMs;
  }

  target(): number {
    return roomTarget(this.room, this.serverNow());
  }

  // ---- controls for tests and the debug page ----

  /** The simulated member does something now. */
  act(act: MockStep["act"]): void {
    const pos = this.target();
    switch (act) {
      case "pause":
        if (this.room.state === "playing") this.command(OTHER_ID, "pause", pos);
        return;
      case "play":
        if (this.room.state !== "playing") this.command(OTHER_ID, "play", pos);
        return;
      case "seek_forward":
        this.command(OTHER_ID, "seek", this.wrap(pos + 20));
        return;
      case "seek_back":
        this.command(OTHER_ID, "seek", this.wrap(pos - 15));
        return;
      case "skip_intro":
        this.command(OTHER_ID, "skip_intro", this.wrap(pos + 30));
        return;
      case "buffer":
        this.otherBuffering = true;
        this.updateWaiting();
        this.t.setTimeout(() => {
          this.otherBuffering = false;
          this.updateWaiting();
        }, BUFFER_S * 1000);
        return;
    }
  }

  /** A simulated member (`Lina`, or `extra[i]` as `i + 1`) sends an emoji now, `times` times. */
  react(e: ReactionKind, who = 0, times = 1): void {
    const from = who === 0 ? OTHER_ID : EXTRA_ID + (who - 1);
    for (let i = 0; i < times; i++) {
      this.t.setTimeout(() => this.broadcast({ t: "reaction", from, name: this.nameOf(from), e }), i * 250);
    }
  }

  /** Close every socket as if the network dropped (the clients reconnect). */
  drop(): void {
    this.peers.slice().forEach((p) => this.disconnect(p, true));
  }

  /** End the room for everyone. */
  end(reason: EndReason = "closed"): void {
    this.peers.forEach((p) => this.sendTo(p, { t: "ended", reason }));
    this.closed = true;
    this.later(() => this.close());
  }

  setWaitForBuffering(on: boolean): void {
    this.room.wait_for_buffering = on;
    if (!on && this.room.state === "waiting") this.resume();
    else this.bump();
  }

  close(): void {
    this.closed = true;
    for (const id of [this.scriptTimer, this.membersTimer, this.reactTimer]) this.t.clearInterval(id);
    this.t.clearTimeout(this.waitTimer);
    this.peers.slice().forEach((p) => this.disconnect(p, false));
  }

  // ---- server side ----

  private later(fn: () => void): void {
    this.t.setTimeout(fn, this.o.latencyMs);
  }

  private sendTo(p: Peer, m: ServerMessage): void {
    if (!p.open) return;
    const text = JSON.stringify(m);
    this.later(() => p.open && p.h.message(text));
  }

  private broadcast(m: ServerMessage): void {
    this.peers.forEach((p) => this.sendTo(p, m));
  }

  private disconnect(p: Peer, notify: boolean): void {
    if (!p.open) return;
    p.open = false;
    this.peers = this.peers.filter((x) => x !== p);
    if (this.room.host === p.id) this.room.host = this.peers[0]?.id ?? (this.o.host === "other" ? OTHER_ID : "");
    if (notify) this.later(() => p.h.closed());
    if (this.room.waiting_for.indexOf(p.id) >= 0) this.updateWaiting();
    this.broadcastMembers();
  }

  private onClient(p: Peer, text: string): void {
    let m: ClientMessage;
    try {
      m = JSON.parse(text) as ClientMessage;
    } catch {
      return;
    }
    const pos = this.target();
    switch (m.t) {
      case "ping":
        this.sendTo(p, { t: "pong", c: m.c, s: this.serverNow() });
        return;
      case "play":
        this.command(p.id, "play", pos);
        return;
      case "pause":
        this.command(p.id, "pause", pos);
        return;
      case "seek":
        this.command(p.id, "seek", m.pos);
        return;
      case "skip":
        this.command(p.id, m.kind === "credits" ? "skip_credits" : "skip_intro", m.pos);
        return;
      case "next":
        this.command(p.id, "next", 0);
        return;
      case "play_without":
        if (this.room.state === "waiting") this.command(p.id, "play_without", pos);
        return;
      case "status": {
        const was = p.status;
        p.status = { pos: m.pos, buffering: m.buffering, ready: m.ready };
        if (was.buffering !== m.buffering || was.ready !== m.ready) this.updateWaiting();
        return;
      }
      case "leave":
        this.disconnect(p, false);
        return;
      case "react":
        this.broadcast({ t: "reaction", from: p.id, name: this.nameOf(p.id), e: m.e });
        return;
    }
  }

  private command(from: string, kind: ActivityKind, pos: number): void {
    const r = this.room;
    const now = this.serverNow();
    if (kind === "next") {
      if (!this.o.next) return;
      const cur = { fileId: r.file_id, itemId: r.item_id };
      r.file_id = this.o.next.fileId;
      r.item_id = this.o.next.itemId;
      this.o.next = cur; // `next` again goes back: enough for a demo
      r.position_s = 0;
      r.state = "playing";
      r.waiting_for = [];
    } else if (kind === "pause") {
      r.position_s = pos;
      r.state = "paused";
      r.waiting_for = [];
    } else if (kind === "play" || kind === "play_without") {
      r.position_s = pos;
      r.state = "playing";
      r.waiting_for = [];
    } else {
      r.position_s = Math.max(0, pos);
    }
    r.at_server_ms = now;
    this.t.clearTimeout(this.waitTimer);
    this.bump();
    this.log(from, kind, r.position_s);
  }

  private bump(): void {
    this.room.rev++;
    this.broadcast({ t: "state", room: { ...this.room, waiting_for: this.room.waiting_for.slice() } });
    this.broadcastMembers();
  }

  private log(from: string, kind: ActivityKind, pos: number): void {
    const entry: Activity = { from, name: this.nameOf(from), kind, pos: Math.round(pos * 10) / 10, at_ms: this.serverNow() };
    this.activity = this.activity.concat([entry]).slice(-50);
    this.broadcast({ t: "activity", entry });
  }

  /** Who is buffering right now, and the room's waiting state that follows from it (§3.4). */
  private updateWaiting(): void {
    const r = this.room;
    const buffering = this.peers.filter((p) => p.status.buffering).map((p) => p.id);
    if (this.otherBuffering) buffering.unshift(OTHER_ID);
    if (r.state === "playing" && r.wait_for_buffering && buffering.length) {
      r.position_s = this.target();
      r.at_server_ms = this.serverNow();
      r.state = "waiting";
      r.waiting_for = buffering;
      this.t.clearTimeout(this.waitTimer);
      this.waitTimer = this.t.setTimeout(() => this.resume(), WAIT_MAX_MS);
      this.bump();
      return;
    }
    if (r.state === "waiting") {
      const still = r.waiting_for.filter((id) => buffering.indexOf(id) >= 0 && (id === OTHER_ID || this.peers.some((p) => p.id === id)));
      if (!still.length) this.resume();
      else if (still.length !== r.waiting_for.length) {
        r.waiting_for = still;
        this.bump();
      }
      return;
    }
    this.broadcastMembers();
  }

  private resume(): void {
    const r = this.room;
    this.t.clearTimeout(this.waitTimer);
    r.state = "playing";
    r.waiting_for = [];
    r.at_server_ms = this.serverNow();
    this.bump();
  }

  private scriptTick(): void {
    this.stepAt += 0.5;
    if (this.stepAt >= LOOP_S) this.stepAt = 0;
    for (const s of MOCK_SCRIPT) if (s.atS === this.stepAt) this.act(s.act);
    this.otherStatus = this.otherBuffering ? "buffering" : this.room.state === "playing" ? "in_sync" : "paused";
  }

  private reactTick(): void {
    if (!this.peers.length) return;
    const e = REACTIONS[Math.floor(Math.random() * REACTIONS.length)]!;
    const who = Math.floor(Math.random() * (1 + this.o.extra.length));
    this.react(e, who, Math.random() < 0.3 ? 3 : 1);
  }

  private wrap(pos: number): number {
    const d = this.o.durationS;
    if (pos > d - 5) return 5;
    return Math.max(0, pos);
  }

  private nameOf(id: string): string {
    if (id === OTHER_ID) return this.o.otherName;
    if (id.indexOf(EXTRA_ID) === 0) return this.o.extra[Number(id.slice(EXTRA_ID.length))]?.name ?? "";
    const n = this.peers.findIndex((p) => p.id === id);
    return n <= 0 ? this.o.youName : `${this.o.youName} (${n + 1})`;
  }

  private members(): Member[] {
    const tgt = this.target();
    const out: Member[] = [{
      id: OTHER_ID, user_id: 2, name: this.o.otherName, device: this.o.otherDevice,
      host: this.room.host === OTHER_ID, status: this.otherStatus, pos: Math.round(tgt * 10) / 10,
    }];
    this.o.extra.forEach((x, i) => out.push({
      id: EXTRA_ID + i, user_id: 3 + i, name: x.name, device: x.device, host: false,
      status: this.room.state === "playing" ? "in_sync" : "paused", pos: Math.round(tgt * 10) / 10,
    }));
    this.peers.forEach((p) => {
      const s = p.status;
      const status: Member["status"] = s.buffering ? "buffering" : this.room.state !== "playing" ? "paused"
        : Math.abs(s.pos - tgt) > 1 ? "catching_up" : "in_sync";
      out.push({ id: p.id, user_id: 1, name: this.nameOf(p.id), device: this.o.youDevice, host: this.room.host === p.id, status, pos: s.pos });
    });
    return out;
  }

  private broadcastMembers(): void {
    if (this.peers.length) this.broadcast({ t: "members", members: this.members() });
  }
}
