import type { PlayerAdapter } from "../player";
import { ClockOffset, realTimers, type Timers } from "./clock";
import {
  REACTIONS, encodeClientMessage, parseServerMessage, roomTarget,
  type Activity, type ClientMessage, type EndReason, type Member, type MemberId, type Reaction, type ReactionKind,
  type Room, type SkipKind,
} from "./protocol";
import { RoomGoneError, type RoomConnect, type RoomConnection } from "./socket";

/**
 * How closely a player follows the room (design doc §3.3). The defaults suit a local player;
 * the cast adapter (#390) seeks only, at 1.5 s (Chromecast, AirPlay) or 3 s (DLNA).
 */
export interface DriftThresholds {
  /** Below this gap (s) nothing happens. */
  ignoreS: number;
  /** A speed correction stops once the gap is under this (s). */
  settleS: number;
  /** Above this gap (s) the player seeks instead of changing speed. */
  seekS: number;
  /** Players without `setRate` seek above this gap (s), and never change speed. */
  seekOnlyS: number;
  /** Speed change while correcting: 1 ± this. */
  rateStep: number;
}

export const DEFAULT_THRESHOLDS: DriftThresholds = { ignoreS: 0.3, settleS: 0.1, seekS: 2, seekOnlyS: 1, rateStep: 0.05 };

/** Timings (ms). Tests shorten nothing; they drive fake timers. */
export interface SyncTimings {
  /** Drift check while playing. */
  tickMs: number;
  /** Status report. */
  statusMs: number;
  /**
   * Buffering this long before it's reported as `buffering`: a debounce, so a blip of a few
   * frames doesn't flap `status`. The 1.5 s rule of §3.4 is timed by the server from the first
   * report (`BUFFERING_THRESHOLD_MS`, A121), the same for every kind of member.
   */
  stallMs: number;
  /** Clock samples: `quickPings` every `quickPingMs` after joining, then one every `pingMs`. */
  quickPings: number;
  quickPingMs: number;
  pingMs: number;
  /** How long to wait for the first clock sample before following a playing room anyway. */
  clockGraceMs: number;
  /** A local change made before the server answered is dropped after this. */
  optimisticMs: number;
  /** Reconnect backoff: first and longest wait. */
  retryMs: number;
  retryMaxMs: number;
}

export const DEFAULT_TIMINGS: SyncTimings = {
  tickMs: 500, statusMs: 2000, stallMs: 250, quickPings: 5, quickPingMs: 250, pingMs: 10_000,
  clockGraceMs: 2000, optimisticMs: 3000, retryMs: 1000, retryMaxMs: 15_000,
};

export type RoomConnectionState = "connecting" | "open" | "reconnecting" | "ended";

/** What the UI shows. A new object on every change. */
export interface RoomSnapshot {
  connection: RoomConnectionState;
  /** This connection's member id. */
  you?: MemberId;
  /** The room as this player follows it: the server's state, or a local change it hasn't confirmed yet. */
  room?: Room;
  members: Member[];
  /** Oldest first, at most 50. */
  activity: Activity[];
  /** The members the room is waiting for (state `waiting`). */
  waitingFor: Member[];
  ended?: EndReason;
  /** The room moved to another title (`next`); the player page opens it and calls `attach`. */
  titlePending: boolean;
  /** The player couldn't start by itself (autoplay policy): the viewer has to press play. */
  blocked: boolean;
  /** Diagnostics: local minus room position (s, + = ahead), what the loop is doing, the clock. */
  drift?: number;
  correction: "none" | "rate" | "seek";
  rate: number;
  offsetMs?: number;
  rttMs?: number;
}

export interface RoomSyncEvents {
  change: RoomSnapshot;
  /** A new activity entry (a toast: "Lina paused"). Not sent for the list in `hello`. */
  activity: Activity;
  /** The room is on another title: open a session for `room.file_id` and `attach` its adapter. */
  title: Room;
  /** The room ended for this player. The player keeps playing alone. */
  ended: EndReason;
  /** Someone's emoji (#524): a balloon. This player's own come from `react()` at once, not from the echo. */
  reaction: Reaction;
}

export interface RoomSyncOptions {
  connect: RoomConnect;
  /** The player and the file it plays; or `attach` them later. */
  adapter?: PlayerAdapter;
  fileId?: number;
  /**
   * The player's position right now, if the page can read it cheaply (`video.currentTime`).
   * Without it the position is extrapolated from the adapter's `timeupdate` events.
   */
  position?: () => number;
  thresholds?: Partial<DriftThresholds>;
  timings?: Partial<SyncTimings>;
  timers?: Timers;
}

const ACTIVITY_KEEP = 50;
/** Reactions this player may send in any `REACTION_WINDOW_MS`: the server's limit (#524). */
export const REACTIONS_PER_WINDOW = 5;
export const REACTION_WINDOW_MS = 2000;
/** A self-caused play/pause event arrives within this. */
const SELF_EVENT_MS = 1000;
/** A seek that never settles stops blocking the drift loop after this. */
const SEEK_GIVE_UP_MS = 8000;
/** "On change" status reports are at most this often. */
const STATUS_MIN_GAP_MS = 250;

type Handler<K extends keyof RoomSyncEvents> = (d: RoomSyncEvents[K]) => void;

/**
 * The client side of a watch-together room (#387, design doc §3 and §5.1), with no framework and no
 * `<video>`: it drives a `PlayerAdapter`.
 *
 * - Keeps the room socket open (`connect`, a fresh ticket per attempt), reconnecting with backoff.
 * - Measures the offset to the server's clock with `ping`/`pong` (lowest RTT of the last eight).
 * - Every 500 ms while the room plays, compares the player with the room's clock: a gap under
 *   0.3 s is left alone, 0.3–2 s plays at 0.95× / 1.05× until it's under 0.1 s, more seeks to the
 *   target plus the measured seek time. A player that can't change speed seeks above 1 s.
 * - Reports `status` every 2 s and on change; buffering after 250 ms of it (the server times the
 *   1.5 s that makes the room wait).
 * - The viewer's play, pause, seek, skip and next (`play()` … `next()`) are sent as commands and
 *   applied at once, before the server answers. Play/pause events the player raises by itself
 *   (media keys, a PiP window) are sent too; the ones its own corrections cause are not.
 */
export class RoomSync {
  private th: DriftThresholds;
  private tm: SyncTimings;
  private t: Timers;
  private listeners = new Map<string, Set<(d: any) => void>>();

  // ---- connection ----
  private conn?: RoomConnection;
  private gen = 0;
  private started = false;
  private stopped = false;
  private connection: RoomConnectionState = "connecting";
  private retryWait: number;
  private retryTimer?: unknown;
  private pingTimer?: unknown;
  private quickLeft = 0;
  private clock = new ClockOffset(8);
  private clockGrace = false;
  private clockGraceTimer?: unknown;

  // ---- room ----
  private serverRoom?: Room;
  private room?: Room;
  private appliedRev = -1;
  private optimisticTimer?: unknown;
  private you?: MemberId;
  private members: Member[] = [];
  private activity: Activity[] = [];
  private reacted: number[] = [];
  private ended?: EndReason;
  private notifiedFile?: number;

  // ---- player ----
  private adapter?: PlayerAdapter;
  private fileId?: number;
  private unsubscribe: (() => void)[] = [];
  private canRate = false;
  private rate = 1;
  private hasPos = false;
  private lastPos = 0;
  private lastAt = 0;
  private durationSec = 0;
  private localPlaying = false;
  private bufferingRaw = false;
  private loaded = false;
  private recovering = false;
  private blocked = false;
  private stalled = false;
  private stallTimer?: unknown;
  private selfPlayUntil = 0;
  private selfPauseUntil = 0;
  private seekInFlight?: { to: number; at: number; measure: boolean };
  private seekLeadS = 0.3;
  private drift?: number;
  private correction: RoomSnapshot["correction"] = "none";
  private tickTimer?: unknown;

  // ---- status ----
  private statusTimer?: unknown;
  private statusTrailing?: unknown;
  private lastStatus?: { buffering: boolean; ready: boolean };
  private lastStatusAt = -Infinity;

  private snap: RoomSnapshot;

  constructor(private opts: RoomSyncOptions) {
    this.th = { ...DEFAULT_THRESHOLDS, ...opts.thresholds };
    this.tm = { ...DEFAULT_TIMINGS, ...opts.timings };
    this.t = opts.timers ?? realTimers;
    this.retryWait = this.tm.retryMs;
    this.snap = this.buildSnapshot();
    if (opts.adapter) this.attach(opts.adapter, opts.fileId);
    else this.fileId = opts.fileId;
  }

  // =============================================================================================
  // Public API
  // =============================================================================================

  /** Open the socket. */
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    void this.open();
  }

  get snapshot(): RoomSnapshot {
    return this.snap;
  }

  on<K extends keyof RoomSyncEvents>(type: K, h: Handler<K>): () => void {
    let s = this.listeners.get(type);
    if (!s) this.listeners.set(type, (s = new Set()));
    s.add(h);
    return () => s!.delete(h);
  }

  /** Where the room's title is now (s), on this device's clock: the start position for a new session. */
  targetPosition(): number | undefined {
    return this.room ? roomTarget(this.room, this.serverNow()) : undefined;
  }

  /**
   * Follow the room with this player, which plays `fileId` (the room's file if omitted). Replaces
   * any previous adapter (after `next`, the page opens the new title and attaches its player).
   */
  attach(adapter: PlayerAdapter, fileId?: number): void {
    this.detach();
    this.adapter = adapter;
    this.fileId = fileId ?? this.room?.file_id ?? this.fileId;
    this.hasPos = false;
    this.lastPos = 0;
    this.durationSec = 0;
    this.localPlaying = false;
    this.bufferingRaw = false;
    this.loaded = false;
    this.recovering = false;
    this.blocked = false;
    this.seekInFlight = undefined;
    // Probing with 1 also undoes the viewer's own speed: a room plays at 1× (design doc §3.5).
    this.canRate = adapter.setRate?.(1) === true;
    this.rate = 1;
    this.correction = "none";
    this.drift = undefined;
    const u = this.unsubscribe;
    u.push(adapter.on("timeupdate", (d) => this.onTimeUpdate(d.positionSec, d.durationSec)));
    u.push(adapter.on("ready", (d) => {
      this.loaded = true;
      if (d.durationSec > 0) this.durationSec = d.durationSec;
      this.statusChanged();
      this.follow();
    }));
    u.push(adapter.on("play", () => this.onPlayerPlay()));
    u.push(adapter.on("pause", () => this.onPlayerPause()));
    u.push(adapter.on("ended", () => {
      this.localPlaying = false;
    }));
    u.push(adapter.on("buffering", (b) => this.onBuffering(b)));
    u.push(adapter.on("recovering", (r) => {
      this.recovering = !!r;
    }));
    this.follow();
    this.statusChanged();
    this.changed();
  }

  /** Stop driving the current player (it keeps its state). */
  detach(): void {
    this.unsubscribe.forEach((f) => f());
    this.unsubscribe = [];
    this.stopTick();
    this.clearStall();
    if (this.adapter && this.rate !== 1) this.adapter.setRate?.(1);
    this.rate = 1;
    this.adapter = undefined;
  }

  /** The viewer pressed play. */
  play(): void {
    if (this.room?.state === "playing") {
      // Already playing for the room (this player was blocked or fell behind): just start.
      this.selfPlay();
      this.startTick();
      return;
    }
    const pos = this.localPos() ?? this.room?.position_s ?? 0;
    this.optimistic({ state: "playing", waiting_for: [], position_s: pos, at_server_ms: this.serverNow() });
    this.selfPlay();
    this.send({ t: "play" });
    this.startTick();
  }

  /** The viewer pressed pause. */
  pause(): void {
    if (this.room?.state === "paused") {
      // Already paused for the room: only this player (it was playing on by itself).
      this.stopTick();
      this.resetRate();
      if (this.localPlaying) this.selfPause();
      return;
    }
    const pos = this.localPos() ?? this.targetPosition() ?? 0;
    this.optimistic({ state: "paused", position_s: pos, at_server_ms: this.serverNow() });
    this.stopTick();
    this.resetRate();
    if (this.localPlaying) this.selfPause();
    this.send({ t: "pause" });
  }

  /** The viewer seeked. */
  seek(positionSec: number): void {
    this.localJump(positionSec);
    this.send({ t: "seek", pos: positionSec });
  }

  /** Skip intro / credits: a seek the others see as "skipped the intro". */
  skip(positionSec: number, kind: SkipKind): void {
    this.localJump(positionSec);
    this.send({ t: "skip", pos: positionSec, kind });
  }

  /** Next episode for everyone; the room's new state brings the `title` event. */
  next(): void {
    this.send({ t: "next" });
  }

  /**
   * Send an emoji to everyone in the room (#524). It is shown here at once (the `reaction` event),
   * and the server's echo of it is skipped. False when not connected or over the limit (5 in 2 s,
   * as on the server), so nothing shows here that the others won't see.
   */
  react(e: ReactionKind): boolean {
    if (this.stopped || !this.conn || this.connection !== "open" || !this.you) return false;
    const now = this.t.now();
    this.reacted = this.reacted.filter((at) => now - at < REACTION_WINDOW_MS);
    if (this.reacted.length >= REACTIONS_PER_WINDOW) return false;
    this.reacted.push(now);
    this.send({ t: "react", e });
    const me = this.members.find((m) => m.id === this.you);
    this.emit("reaction", { from: this.you, name: me?.name ?? "", e });
    return true;
  }

  /** End a wait for buffering members; they catch up by themselves. */
  playWithout(): void {
    this.send({ t: "play_without" });
  }

  /**
   * Leave on purpose: say so (`leave`), close the socket and stop following. The player keeps its
   * state. A room everyone left this way ends at once; one whose socket only dropped waits 5 minutes
   * (#418).
   */
  leave(): void {
    if (this.stopped) return;
    this.send({ t: "leave" });
    this.stop();
    this.connection = "ended";
    this.changed();
  }

  destroy(): void {
    this.leave();
    this.listeners.clear();
  }

  // =============================================================================================
  // Socket
  // =============================================================================================

  private async open(): Promise<void> {
    if (this.stopped) return;
    const gen = ++this.gen;
    try {
      const conn = await this.opts.connect({
        message: (text) => {
          if (gen === this.gen) this.onMessage(text);
        },
        closed: () => {
          if (gen === this.gen) this.onClosed();
        },
      });
      if (this.stopped || gen !== this.gen) {
        conn.close();
        return;
      }
      this.conn = conn; // pings and status start with the server's `hello`
    } catch (e) {
      if (gen !== this.gen || this.stopped) return;
      if (e instanceof RoomGoneError) this.end(e.reason);
      else this.retry();
    }
  }

  private onClosed(): void {
    if (this.stopped) return;
    this.conn = undefined;
    this.t.clearTimeout(this.pingTimer);
    this.pingTimer = undefined;
    this.stopStatus();
    this.retry();
  }

  private retry(): void {
    if (this.stopped || this.retryTimer !== undefined) return;
    this.connection = "reconnecting";
    this.changed();
    const wait = this.retryWait;
    this.retryWait = Math.min(this.retryWait * 2, this.tm.retryMaxMs);
    this.retryTimer = this.t.setTimeout(() => {
      this.retryTimer = undefined;
      void this.open();
    }, wait);
  }

  private send(m: ClientMessage): void {
    if (!this.conn) return;
    try {
      this.conn.send(encodeClientMessage(m));
    } catch {
      /* the close handler reconnects */
    }
  }

  private ping(): void {
    this.t.clearTimeout(this.pingTimer);
    if (!this.conn || this.stopped) return;
    this.send({ t: "ping", c: this.t.now() });
    const quick = this.quickLeft > 1;
    if (this.quickLeft > 0) this.quickLeft--;
    this.pingTimer = this.t.setTimeout(() => this.ping(), quick ? this.tm.quickPingMs : this.tm.pingMs);
  }

  private onMessage(text: string): void {
    const m = parseServerMessage(text);
    if (!m || this.stopped) return;
    switch (m.t) {
      case "hello":
        this.you = m.you;
        this.members = m.members ?? [];
        this.activity = (m.activity ?? []).slice(-ACTIVITY_KEEP);
        this.connection = "open";
        this.retryWait = this.tm.retryMs;
        this.quickLeft = this.tm.quickPings;
        this.ping();
        if (!this.clock.ready && this.clockGraceTimer === undefined) {
          this.clockGraceTimer = this.t.setTimeout(() => {
            this.clockGrace = true;
            this.follow();
          }, this.tm.clockGraceMs);
        }
        // A fresh connection's snapshot is authoritative, whatever its rev.
        this.applyRoom(m.room);
        this.startStatus();
        return;
      case "pong": {
        const first = !this.clock.ready;
        if (!this.clock.add(m.c, m.s, this.t.now())) return;
        if (first) this.follow();
        this.changed();
        return;
      }
      case "state":
        if (m.room.rev < this.appliedRev) return;
        this.applyRoom(m.room);
        return;
      case "members":
        this.members = m.members ?? [];
        this.changed();
        return;
      case "activity":
        this.activity = this.activity.concat([m.entry]).slice(-ACTIVITY_KEEP);
        this.emit("activity", m.entry);
        this.changed();
        return;
      case "reaction":
        // our own was shown when it was sent; an emoji this client doesn't know is skipped
        if (m.from === this.you || (REACTIONS as readonly string[]).indexOf(m.e) < 0) return;
        this.emit("reaction", { from: m.from, name: m.name, e: m.e });
        return;
      case "ended":
        this.end(m.reason);
        return;
    }
  }

  private end(reason: EndReason): void {
    if (this.ended) return;
    this.ended = reason;
    this.stop();
    this.connection = "ended";
    this.emit("ended", reason);
    this.changed();
  }

  private stop(): void {
    this.stopped = true;
    this.gen++;
    for (const id of [this.retryTimer, this.pingTimer, this.clockGraceTimer, this.optimisticTimer, this.statusTrailing]) {
      this.t.clearTimeout(id);
    }
    this.stopStatus();
    this.stopTick();
    this.clearStall();
    this.resetRate();
    this.unsubscribe.forEach((f) => f());
    this.unsubscribe = [];
    const c = this.conn;
    this.conn = undefined;
    try {
      c?.close();
    } catch {
      /* already closed */
    }
  }

  // =============================================================================================
  // Room state
  // =============================================================================================

  private serverNow(): number {
    return this.t.now() + this.clock.offsetMs;
  }

  private applyRoom(room: Room): void {
    this.serverRoom = room;
    this.room = room;
    this.appliedRev = room.rev;
    this.t.clearTimeout(this.optimisticTimer);
    this.optimisticTimer = undefined;
    if (this.fileId === undefined) this.fileId = room.file_id;
    if (room.file_id !== this.fileId && this.notifiedFile !== room.file_id) {
      // `next`: this player's title is over for the room. The page opens the new one and attaches.
      this.notifiedFile = room.file_id;
      this.stopTick();
      this.resetRate();
      this.statusChanged();
      this.emit("title", room);
    }
    this.follow();
    this.changed();
  }

  /** A local change shown at once; the server's next state replaces it, or it lapses. */
  private optimistic(change: Partial<Room>): void {
    const base = this.room ?? this.serverRoom;
    if (!base) return;
    this.room = { ...base, ...change };
    this.t.clearTimeout(this.optimisticTimer);
    this.optimisticTimer = this.t.setTimeout(() => {
      this.optimisticTimer = undefined;
      if (!this.serverRoom) return;
      this.room = this.serverRoom;
      this.follow();
      this.changed();
    }, this.tm.optimisticMs);
    this.changed();
  }

  private get titlePending(): boolean {
    return !!this.room && this.fileId !== undefined && this.room.file_id !== this.fileId;
  }

  /** Bring the player to the room's state: play or pause, and where. */
  private follow(): void {
    const room = this.room;
    if (!this.adapter || !room || this.stopped || this.titlePending) return;
    if (room.state === "playing") {
      if (!this.clock.ready && !this.clockGrace) return; // the first pong (or the grace timer) calls back
      if (!this.localPlaying && !this.blocked) {
        const pos = this.localPos();
        const tgt = roomTarget(room, this.serverNow());
        if (pos !== undefined && Math.abs(pos - tgt) > this.pausedThreshold()) this.selfSeek(tgt + this.seekLeadS, true);
        this.selfPlay();
      } else {
        this.tick(); // a remote seek: act now, not at the next check
      }
      this.startTick();
      return;
    }
    this.stopTick();
    this.resetRate();
    this.drift = undefined;
    if (this.localPlaying) this.selfPause();
    const pos = this.localPos();
    if (pos !== undefined && Math.abs(pos - room.position_s) > this.pausedThreshold()) this.selfSeek(room.position_s, false);
  }

  private pausedThreshold(): number {
    return this.canRate ? this.th.ignoreS : this.th.seekOnlyS;
  }

  private localJump(positionSec: number): void {
    const pos = Math.max(0, positionSec);
    this.optimistic({ position_s: pos, at_server_ms: this.serverNow() });
    this.resetRate();
    this.selfSeek(pos, false);
  }

  // =============================================================================================
  // Player
  // =============================================================================================

  private localPos(): number | undefined {
    const p = this.opts.position?.();
    if (p !== undefined && isFinite(p)) return p;
    if (!this.hasPos) return undefined;
    if (!this.localPlaying || this.bufferingRaw) return this.lastPos;
    const dt = Math.min(Math.max(0, this.t.now() - this.lastAt) / 1000, 1.5);
    return this.lastPos + dt * this.rate;
  }

  private onTimeUpdate(positionSec: number, durationSec: number): void {
    if (!isFinite(positionSec)) return;
    const first = !this.hasPos;
    this.hasPos = true;
    this.lastPos = positionSec;
    this.lastAt = this.t.now();
    if (durationSec > 0) {
      this.durationSec = durationSec;
      // Loaded before it was attached (its `ready` went by unseen): it reports a duration now.
      if (!this.loaded) {
        this.loaded = true;
        this.statusChanged();
      }
    }
    const s = this.seekInFlight;
    if (s && !this.bufferingRaw) {
      if (this.localPlaying && positionSec > s.to + 0.05 && positionSec < s.to + 5) {
        // Landed and moving: learn how long a seek takes here (§3.3, "target + expected seek time").
        if (s.measure && this.room?.state === "playing") {
          const miss = roomTarget(this.room, this.serverNow()) - positionSec;
          const lead = Math.min(3, Math.max(0, this.seekLeadS + miss));
          this.seekLeadS = this.seekLeadS * 0.5 + lead * 0.5;
        }
        this.seekInFlight = undefined;
        this.statusChanged();
      } else if (!this.localPlaying && Math.abs(positionSec - s.to) < 0.5) {
        this.seekInFlight = undefined;
        this.statusChanged();
      }
    }
    if (first) this.follow();
  }

  private onPlayerPlay(): void {
    this.localPlaying = true;
    if (this.t.now() < this.selfPlayUntil) {
      this.selfPlayUntil = 0;
      return;
    }
    this.blocked = false;
    // Started from outside the page's controls (media keys, a PiP window): play for the room.
    if (this.recovering || this.titlePending || !this.room || this.room.state === "playing") return;
    const pos = this.localPos() ?? this.room.position_s;
    this.optimistic({ state: "playing", waiting_for: [], position_s: pos, at_server_ms: this.serverNow() });
    this.send({ t: "play" });
    this.startTick();
  }

  private onPlayerPause(): void {
    this.localPlaying = false;
    if (this.t.now() < this.selfPauseUntil) {
      this.selfPauseUntil = 0;
      return;
    }
    // A recovery reloading the stream, the end of the file, or a room that isn't playing anyway:
    // not the viewer pausing.
    if (this.recovering || this.titlePending || !this.room || this.room.state !== "playing") return;
    const pos = this.localPos();
    if (pos !== undefined && this.durationSec > 0 && pos >= this.durationSec - 0.5) return;
    this.optimistic({ state: "paused", position_s: pos ?? this.room.position_s, at_server_ms: this.serverNow() });
    this.stopTick();
    this.resetRate();
    this.send({ t: "pause" });
  }

  private onBuffering(b: boolean): void {
    if (b === this.bufferingRaw) return;
    this.bufferingRaw = b;
    if (b) {
      if (this.stallTimer === undefined) {
        this.stallTimer = this.t.setTimeout(() => {
          this.stallTimer = undefined;
          this.stalled = true;
          this.statusChanged();
          this.changed();
        }, this.tm.stallMs);
      }
    } else {
      this.clearStall();
      this.lastAt = this.t.now();
      this.seekLandedPaused();
    }
    this.statusChanged();
  }

  /**
   * A paused player's seek can report its new spot while the data is still loading, and then never
   * again (a paused `<video>` raises no more `timeupdate`): once the loading ends, it has landed if
   * it is at the seek's target (#388).
   */
  private seekLandedPaused(): void {
    const s = this.seekInFlight;
    if (!s || this.localPlaying || !this.hasPos) return;
    const pos = this.localPos();
    if (pos !== undefined && Math.abs(pos - s.to) < 0.5) this.seekInFlight = undefined;
  }

  private clearStall(): void {
    this.t.clearTimeout(this.stallTimer);
    this.stallTimer = undefined;
    if (this.stalled) {
      this.stalled = false;
      this.statusChanged();
    }
  }

  private selfPlay(): void {
    const a = this.adapter;
    if (!a) return;
    this.selfPlayUntil = this.t.now() + SELF_EVENT_MS;
    this.localPlaying = true;
    this.lastAt = this.t.now();
    let p: Promise<void>;
    try {
      p = a.play();
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(
      () => {
        if (this.blocked) {
          this.blocked = false;
          this.changed();
        }
      },
      (e: { name?: string } | undefined) => {
        if (a !== this.adapter) return;
        this.localPlaying = false;
        this.selfPlayUntil = 0;
        if (e?.name === "NotAllowedError") {
          this.blocked = true;
          this.changed();
        }
      },
    );
  }

  private selfPause(): void {
    const a = this.adapter;
    if (!a) return;
    this.selfPauseUntil = this.t.now() + SELF_EVENT_MS;
    this.lastPos = this.localPos() ?? this.lastPos;
    this.lastAt = this.t.now();
    this.localPlaying = false;
    a.pause();
  }

  private selfSeek(positionSec: number, measure: boolean): void {
    const a = this.adapter;
    if (!a) return;
    let to = Math.max(0, positionSec);
    if (this.durationSec > 0) to = Math.min(to, Math.max(0, this.durationSec - 1));
    this.seekInFlight = { to, at: this.t.now(), measure };
    this.hasPos = true;
    this.lastPos = to;
    this.lastAt = this.t.now();
    a.seek(to);
    this.statusChanged();
  }

  private applyRate(r: number): void {
    if (!this.canRate || !this.adapter) return;
    if (this.adapter.setRate?.(r) === true) {
      this.rate = r;
      this.correction = r === 1 ? "none" : "rate";
    } else {
      // The player stopped accepting rates: seek only from now on.
      this.canRate = false;
      this.rate = 1;
      this.correction = "none";
    }
  }

  private resetRate(): void {
    if (this.rate !== 1) this.applyRate(1);
    this.correction = "none";
  }

  // =============================================================================================
  // Drift loop (§3.3)
  // =============================================================================================

  private startTick(): void {
    if (this.tickTimer !== undefined || this.stopped) return;
    this.tickTimer = this.t.setInterval(() => this.tick(), this.tm.tickMs);
  }

  private stopTick(): void {
    this.t.clearInterval(this.tickTimer);
    this.tickTimer = undefined;
  }

  private tick(): void {
    const room = this.room;
    if (!this.adapter || !room || room.state !== "playing" || this.titlePending) {
      this.stopTick();
      return;
    }
    if (!this.clock.ready && !this.clockGrace) return;
    const s = this.seekInFlight;
    if (s) {
      if (this.t.now() - s.at < SEEK_GIVE_UP_MS) return;
      this.seekInFlight = undefined;
    }
    if (this.bufferingRaw) return;
    const pos = this.localPos();
    if (pos === undefined) return;
    if (!this.localPlaying) {
      // Paused under a playing room (a self-play lost, the file ended): play again, unless the
      // browser needs a tap first or there's nothing left to play.
      if (!this.blocked && !(this.durationSec > 0 && pos >= this.durationSec - 1)) this.follow();
      return;
    }
    const tgt = roomTarget(room, this.serverNow());
    const d = pos - tgt;
    this.drift = d;
    const th = this.th;
    if (this.canRate) {
      if (Math.abs(d) > th.seekS) {
        this.resetRate();
        this.correction = "seek";
        this.selfSeek(tgt + this.seekLeadS, true);
      } else if (this.rate !== 1) {
        const slowing = this.rate < 1;
        if (Math.abs(d) < th.settleS || (slowing ? d < 0 : d > 0)) this.resetRate();
        else this.applyRate(this.rate); // again: a new source or the page may have reset it
      } else if (Math.abs(d) >= th.ignoreS) {
        this.applyRate(d > 0 ? 1 - th.rateStep : 1 + th.rateStep);
      } else {
        this.correction = "none";
      }
    } else if (Math.abs(d) > th.seekOnlyS) {
      this.correction = "seek";
      this.selfSeek(tgt + this.seekLeadS, true);
    } else {
      this.correction = "none";
    }
    this.changed();
  }

  // =============================================================================================
  // Status (§3.4)
  // =============================================================================================

  /**
   * Can play from where it is: loaded, not stalled, and not in the middle of a seek. A paused
   * `<video>` that seeks raises no `waiting`, so the seek itself counts, or a member would report
   * ready before its data is there and end the room's wait after a seek too early.
   */
  private ready(): boolean {
    const s = this.seekInFlight;
    const seeking = !!s && this.t.now() - s.at < SEEK_GIVE_UP_MS;
    return !!this.adapter && !this.titlePending && this.loaded && !this.bufferingRaw && !seeking;
  }

  private startStatus(): void {
    this.stopStatus();
    this.sendStatus();
    this.statusTimer = this.t.setInterval(() => this.sendStatus(), this.tm.statusMs);
  }

  private stopStatus(): void {
    this.t.clearInterval(this.statusTimer);
    this.statusTimer = undefined;
  }

  /** Buffering or ready changed: report now, or soon if one just went out. */
  private statusChanged(): void {
    if (!this.conn) return;
    const l = this.lastStatus;
    if (l && l.buffering === this.stalled && l.ready === this.ready()) return;
    const wait = this.lastStatusAt + STATUS_MIN_GAP_MS - this.t.now();
    if (wait <= 0) {
      this.sendStatus();
      return;
    }
    if (this.statusTrailing !== undefined) return;
    this.statusTrailing = this.t.setTimeout(() => {
      this.statusTrailing = undefined;
      this.statusChanged();
    }, wait);
  }

  private sendStatus(): void {
    if (!this.conn) return;
    const pos = this.titlePending ? 0 : this.localPos() ?? this.targetPosition() ?? 0;
    const st = { buffering: this.stalled, ready: this.ready() };
    this.lastStatus = st;
    this.lastStatusAt = this.t.now();
    this.send({ t: "status", pos: Math.max(0, Math.round(pos * 1000) / 1000), ...st });
  }

  // =============================================================================================
  // Snapshot
  // =============================================================================================

  private buildSnapshot(): RoomSnapshot {
    const room = this.room;
    const waiting = room?.state === "waiting" ? room.waiting_for : [];
    const best = this.clock.best();
    return {
      connection: this.connection,
      you: this.you,
      room,
      members: this.members,
      activity: this.activity,
      waitingFor: waiting.map((id) => this.members.find((m) => m.id === id)).filter((m): m is Member => !!m),
      ended: this.ended,
      titlePending: this.titlePending,
      blocked: this.blocked,
      drift: this.drift,
      correction: this.correction,
      rate: this.rate,
      offsetMs: best?.offsetMs,
      rttMs: best?.rttMs,
    };
  }

  private changed(): void {
    this.snap = this.buildSnapshot();
    this.emit("change", this.snap);
  }

  private emit<K extends keyof RoomSyncEvents>(type: K, d: RoomSyncEvents[K]): void {
    this.listeners.get(type)?.forEach((h) => h(d));
  }
}
