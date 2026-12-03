/**
 * What the player itself sees of a stream, for the Stream info panel and debug reports (#450):
 * per-segment timing split into waiting on the server and downloading, hls.js level switches with
 * a reason, and its recent errors. Bounded lists; no timers.
 */

/** One fetched media segment. */
export interface SegmentTiming {
  /** `Date.now()` when it arrived. */
  at: number;
  sn: number | string;
  /** Level label (`720p`, a variant id) when known. */
  level?: string;
  /** Media seconds it holds. */
  durationSec: number;
  /** Request → first byte: the server preparing it (or the network's latency). */
  waitMs: number;
  /** First byte → last byte. */
  downloadMs: number;
  bytes: number;
}

export interface LevelSwitch {
  at: number;
  from?: string;
  to: string;
  /** Why hls.js moved, as far as the player can tell. */
  reason: string;
}

export interface DiagError {
  at: number;
  details: string;
  fatal: boolean;
  /** HTTP status of a failed request. */
  code?: number;
}

export interface PlayerDiag {
  /** `hls.js 1.5 · MSE`, `native HLS`, `browser video`, `webOS video`, `Tizen AVPlay`. */
  engine: string;
  /** Level being played and whether hls.js picks it (auto). */
  level?: string;
  auto?: boolean;
  /** hls.js' bandwidth estimate (kbit/s). */
  bandwidthKbps?: number;
  segments: SegmentTiming[];
  switches: LevelSwitch[];
  errors: DiagError[];
  /** The segment being fetched now and for how long (ms). */
  loading?: { sn: number | string; level?: string; forMs: number };
}

const KEEP = 12;

function push<T>(list: T[], x: T, keep = KEEP): void {
  list.push(x);
  if (list.length > keep) list.splice(0, list.length - keep);
}

/** hls.js fragment stats (`frag.stats` or `stats` of FRAG_LOADED). */
interface LoadStats {
  loading?: { start?: number; first?: number; end?: number };
  total?: number;
  loaded?: number;
}

/** Collects [`PlayerDiag`] for one adapter (reset on a new source). */
export class DiagRecorder {
  engine = "browser video";
  level?: string;
  auto = true;
  bandwidthKbps?: number;
  private segments: SegmentTiming[] = [];
  private switches: LevelSwitch[] = [];
  private errors: DiagError[] = [];
  private loading?: { sn: number | string; level?: string; at: number };
  /** Last stall (waiting outside a seek) and last quality choice, for switch reasons. */
  private stallAt = 0;
  private chosenAt = 0;

  reset(engine: string): void {
    this.engine = engine;
    this.level = undefined;
    this.auto = true;
    this.bandwidthKbps = undefined;
    this.segments = [];
    this.switches = [];
    this.errors = [];
    this.loading = undefined;
  }

  stalled(now = Date.now()): void {
    this.stallAt = now;
  }

  /** The viewer picked a quality (pinned or capped the levels). */
  chosen(auto: boolean, now = Date.now()): void {
    this.chosenAt = now;
    this.auto = auto;
  }

  fragLoading(sn: number | string, level: string | undefined, now = Date.now()): void {
    this.loading = { sn, level, at: now };
  }

  fragLoaded(sn: number | string, level: string | undefined, durationSec: number, stats: LoadStats, now = Date.now()): void {
    if (this.loading?.sn === sn) this.loading = undefined;
    const l = stats.loading ?? {};
    const start = l.start ?? 0;
    const first = l.first ?? start;
    const end = l.end ?? first;
    push(this.segments, {
      at: now,
      sn,
      level,
      durationSec: Math.round(durationSec * 100) / 100,
      waitMs: Math.max(0, Math.round(first - start)),
      downloadMs: Math.max(0, Math.round(end - first)),
      bytes: stats.total || stats.loaded || 0,
    });
  }

  /** hls.js switched levels; the reason is inferred from what happened just before. */
  switched(to: string, bandwidthKbps: number | undefined, now = Date.now()): void {
    const from = this.level;
    this.level = to;
    if (from === undefined || from === to) return;
    let reason: string;
    if (now - this.chosenAt < 5000) reason = "you chose a quality";
    else if (now - this.stallAt < 8000) reason = "emergency switch after a stall";
    else if (bandwidthKbps) reason = `bandwidth estimate ${(bandwidthKbps / 1000).toFixed(1)} Mbps`;
    else reason = "automatic";
    push(this.switches, { at: now, from, to, reason });
  }

  error(details: string, fatal: boolean, code?: number, now = Date.now()): void {
    push(this.errors, { at: now, details, fatal, ...(code ? { code } : {}) });
  }

  snapshot(now = Date.now()): PlayerDiag {
    return {
      engine: this.engine,
      level: this.level,
      auto: this.auto,
      bandwidthKbps: this.bandwidthKbps,
      segments: this.segments.slice(),
      switches: this.switches.slice(),
      errors: this.errors.slice(),
      loading: this.loading ? { sn: this.loading.sn, level: this.loading.level, forMs: now - this.loading.at } : undefined,
    };
  }
}

/** A level's name: its variant id (`original`, `720p`) when the session has variants, else its
 *  height (`1080p`). */
export function levelLabel(l: { height?: number } | undefined, variant?: string): string {
  if (variant) return variant;
  return l?.height ? `${l.height}p` : "?";
}
