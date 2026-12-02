import { Emitter, type LoadOptions, type PlayerAdapter, type PlayerEventHandler, type PlayerEventMap } from "../src/player";
import type { Timers } from "../src/watch/clock";
import type { Room, ServerMessage, ClientMessage } from "../src/watch/protocol";
import { RoomGoneError, type RoomConnect, type RoomConnectionHandlers } from "../src/watch/socket";

/** Hand-driven timers and wall clock for the room controller's tests. */
export class FakeTimers implements Timers {
  t = 1_700_000_000_000;
  private seq = 0;
  private q: { id: number; at: number; fn: () => void; every?: number }[] = [];

  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => this.add(fn, ms);
  setInterval = (fn: () => void, ms: number) => this.add(fn, ms, Math.max(1, ms));
  clearTimeout = (id: unknown) => {
    this.q = this.q.filter((x) => x.id !== id);
  };
  clearInterval = (id: unknown) => this.clearTimeout(id);

  private add(fn: () => void, ms: number, every?: number): number {
    const id = ++this.seq;
    this.q.push({ id, at: this.t + Math.max(0, ms), fn, every });
    return id;
  }

  /** Move the clock forward, running due timers in order (and promise callbacks between them). */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    await flush();
    for (;;) {
      let next: (typeof this.q)[number] | undefined;
      for (const x of this.q) if (x.at <= end && (!next || x.at < next.at || (x.at === next.at && x.id < next.id))) next = x;
      if (!next) break;
      this.t = next.at;
      if (next.every) next.at += next.every;
      else this.q = this.q.filter((x) => x !== next);
      next.fn();
      await flush();
    }
    this.t = end;
    await flush();
  }
}

export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

/**
 * A player with a simulated playhead on fake time: plays at its rate, reports `timeupdate` every
 * 250 ms, raises play/pause events a moment after the call (like a `<video>`), and can take a while
 * to seek (buffering meanwhile).
 */
export class FakePlayer implements PlayerAdapter {
  ev = new Emitter();
  pos = 0;
  rate = 1;
  playing = false;
  bufferingUntil = 0;
  seekDelayMs = 0;
  /**
   * Like a real `<video>`: no `timeupdate` while paused except one when a seek lands on its spot,
   * which can come while the data is still loading (#388).
   */
  realistic = false;
  private seekReport = false;
  calls: string[] = [];
  rejectPlay?: string;
  private at: number;
  private timer: unknown;

  constructor(private t: FakeTimers, public canRate = true, public durationS = 3600) {
    this.at = t.now();
    this.timer = t.setInterval(() => this.report(), 250);
    if (!canRate) (this as { setRate?: unknown }).setRate = undefined;
  }

  /** Bring `pos` up to now. */
  private advanceHead(): void {
    const now = this.t.now();
    const from = Math.max(this.at, this.bufferingUntil);
    if (this.playing && now > from) this.pos += ((now - from) / 1000) * this.rate;
    this.at = now;
  }

  private report(): void {
    this.advanceHead();
    if (this.realistic && !this.playing) {
      if (this.seekReport) {
        this.seekReport = false;
        this.ev.emit("timeupdate", { positionSec: this.pos, durationSec: this.durationS });
      }
      if (this.bufferingUntil && this.t.now() >= this.bufferingUntil) {
        this.bufferingUntil = 0;
        this.ev.emit("buffering", false);
      }
      return;
    }
    if (this.bufferingUntil && this.t.now() >= this.bufferingUntil) {
      this.bufferingUntil = 0;
      this.ev.emit("buffering", false);
    }
    this.ev.emit("timeupdate", { positionSec: this.pos, durationSec: this.durationS });
  }

  load(_url: string, _o?: LoadOptions): Promise<void> {
    this.ev.emit("ready", { durationSec: this.durationS });
    return Promise.resolve();
  }
  play(): Promise<void> {
    this.calls.push("play");
    if (this.rejectPlay) {
      const e = new Error("blocked");
      e.name = this.rejectPlay;
      return Promise.reject(e);
    }
    this.advanceHead();
    this.playing = true;
    this.t.setTimeout(() => this.ev.emit("play", undefined), 0);
    return Promise.resolve();
  }
  pause(): void {
    this.calls.push("pause");
    this.advanceHead();
    this.playing = false;
    this.t.setTimeout(() => this.ev.emit("pause", undefined), 0);
  }
  seek(p: number): void {
    this.calls.push(`seek:${p.toFixed(2)}`);
    this.advanceHead();
    this.pos = p;
    this.seekReport = true;
    if (this.seekDelayMs > 0) {
      this.bufferingUntil = this.t.now() + this.seekDelayMs;
      this.ev.emit("buffering", true);
    }
  }
  setRate?(r: number): boolean {
    this.calls.push(`rate:${r}`);
    this.advanceHead();
    this.rate = r;
    return true;
  }
  /** Something outside the page paused or played it (media keys). */
  external(kind: "play" | "pause"): void {
    this.advanceHead();
    this.playing = kind === "play";
    this.ev.emit(kind, undefined);
  }
  destroy(): void {
    this.t.clearInterval(this.timer);
  }
  on<K extends keyof PlayerEventMap>(type: K, h: PlayerEventHandler<K>): () => void {
    return this.ev.on(type, h);
  }
}

/** A room socket the test plays the server for. */
export class FakeServer {
  /** With timers, pings are answered after `rttMs` from a server clock `skewMs` ahead. */
  constructor(private t?: FakeTimers, public skewMs = 0, public rttMs = 40) {}
  connects = 0;
  sent: ClientMessage[] = [];
  h?: RoomConnectionHandlers;
  open = false;
  /** Make the next connects fail: an Error to retry, a RoomGoneError to end. */
  failWith: Error[] = [];

  connect: RoomConnect = async (h) => {
    this.connects++;
    const f = this.failWith.shift();
    if (f) throw f;
    this.h = h;
    this.open = true;
    return {
      send: (text) => {
        if (!this.open) return;
        const m = JSON.parse(text) as ClientMessage;
        this.sent.push(m);
        const t = this.t;
        if (m.t === "ping" && t) {
          const s = m.c + this.rttMs / 2 + this.skewMs;
          t.setTimeout(() => this.open && this.push({ t: "pong", c: m.c, s }), this.rttMs);
        }
      },
      close: () => {
        this.open = false;
      },
    };
  };

  push(m: ServerMessage): void {
    this.h?.message(JSON.stringify(m));
  }
  drop(): void {
    this.open = false;
    this.h?.closed();
  }
  /** Sent messages of one type. */
  of<T extends ClientMessage["t"]>(t: T): Extract<ClientMessage, { t: T }>[] {
    return this.sent.filter((m) => m.t === t) as Extract<ClientMessage, { t: T }>[];
  }
  commands(): string[] {
    return this.sent.filter((m) => m.t !== "ping" && m.t !== "status").map((m) => m.t);
  }
}

export { RoomGoneError };

export function room(over: Partial<Room> = {}): Room {
  return {
    id: "r1", code: "K7Q-4MD", host: "m1", file_id: 1, item_id: 11, state: "playing", waiting_for: [],
    position_s: 100, at_server_ms: 0, rev: 1, wait_for_buffering: true, ...over,
  };
}
