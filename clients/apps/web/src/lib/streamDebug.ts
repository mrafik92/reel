/**
 * Stream info (#450): what the panel shows and what a debug report holds, from the server's live
 * snapshot (`GET /playback/{id}/debug`) and what this player sees. Pure functions plus the element
 * stats collector; the panel itself is `components/player/StreamInfo.tsx`.
 */
import type { PlayerDiag } from "@reel/ui";
import type { DecideResponse, PipelineStep, SessionDebug, SourceVideo, VariantDebug } from "../api";

export type Tone = "ok" | "warn" | "danger";

// ───────────────────────── player element stats ─────────────────────────

export interface ElementSnapshot {
  /** Seconds buffered ahead of the playhead. */
  bufferAheadS: number;
  stalls: number;
  /** Total stall time, the current one included (ms). */
  stallMs: number;
  longestStallMs: number;
  /** A stall is going on, for this long (ms). */
  stalledForMs?: number;
  /** No picture yet: how long the player has been waiting for the first frame (ms). */
  waitingFirstMs?: number;
  dropped?: number;
  decoded?: number;
  position: number;
}

/**
 * Stalls (`waiting` outside a seek, after the first frame), stall time and the wait for the first
 * frame of one `<video>` element. `reset()` on a new session.
 */
export class ElementStats {
  private stalls = 0;
  private stallMs = 0;
  private longest = 0;
  private since?: number;
  private started = false;
  private loadAt = Date.now();
  private offs: (() => void)[] = [];

  constructor(private v: HTMLVideoElement) {
    const on = (ev: string, f: () => void) => {
      v.addEventListener(ev, f);
      this.offs.push(() => v.removeEventListener(ev, f));
    };
    on("playing", () => {
      this.started = true;
      this.end();
    });
    on("waiting", () => {
      if (!this.started || v.seeking || this.since !== undefined) return;
      this.since = Date.now();
      this.stalls++;
    });
    // a seek during a stall ends it (the wait after a seek isn't a stall)
    on("seeking", () => this.end());
    on("pause", () => this.end());
  }

  private end(now = Date.now()): void {
    if (this.since === undefined) return;
    const d = now - this.since;
    this.stallMs += d;
    this.longest = Math.max(this.longest, d);
    this.since = undefined;
  }

  reset(): void {
    this.stalls = 0;
    this.stallMs = 0;
    this.longest = 0;
    this.since = undefined;
    this.started = false;
    this.loadAt = Date.now();
  }

  snapshot(now = Date.now()): ElementSnapshot {
    const v = this.v;
    const t = v.currentTime || 0;
    let ahead = 0;
    try {
      for (let i = 0; i < v.buffered.length; i++) {
        if (v.buffered.start(i) <= t + 0.3 && v.buffered.end(i) > t) ahead = Math.max(ahead, v.buffered.end(i) - t);
      }
    } catch {
      /* some engines throw on a detached source */
    }
    const cur = this.since !== undefined ? now - this.since : 0;
    const q = playbackQuality(v);
    return {
      bufferAheadS: Math.round(ahead * 10) / 10,
      stalls: this.stalls,
      stallMs: this.stallMs + cur,
      longestStallMs: Math.max(this.longest, cur),
      stalledForMs: this.since !== undefined ? cur : undefined,
      waitingFirstMs: this.started ? undefined : now - this.loadAt,
      dropped: q?.dropped,
      decoded: q?.total,
      position: t,
    };
  }

  destroy(): void {
    this.offs.forEach((f) => f());
    this.offs = [];
  }
}

/** Dropped / total frames: `getVideoPlaybackQuality`, else the old WebKit counters (Chromium 68). */
export function playbackQuality(v: HTMLVideoElement): { dropped: number; total: number } | undefined {
  const q = typeof v.getVideoPlaybackQuality === "function" ? v.getVideoPlaybackQuality() : undefined;
  if (q) return { dropped: q.droppedVideoFrames, total: q.totalVideoFrames };
  const w = v as HTMLVideoElement & { webkitDroppedFrameCount?: number; webkitDecodedFrameCount?: number };
  if (typeof w.webkitDecodedFrameCount === "number") return { dropped: w.webkitDroppedFrameCount ?? 0, total: w.webkitDecodedFrameCount };
  return undefined;
}

// ───────────────────────── health ─────────────────────────

export interface HealthInput {
  mode: DecideResponse["mode"];
  /** The variant being watched (server snapshot). */
  variant?: VariantDebug;
  el: ElementSnapshot;
  /** How long the watched variant has been below 0.9× (ms; see `SlowTracker`). */
  slowForMs: number;
  player?: PlayerDiag;
}

export interface Health {
  tone: Tone;
  head: string;
  sub: string;
  /** The tile that explains it (`speed`, `waiting`, `stalls`), coloured; the others stay white. */
  cause?: "speed" | "waiting" | "stalls" | "buffer";
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const fmtX = (x: number) => `${x.toFixed(2)}×`;
const secs = (ms: number) => Math.round(ms / 1000);

/** Speed below 0.9× since when, per variant run (red only once it lasts 20 s). */
export class SlowTracker {
  private since?: number;
  private key?: string;
  update(v: VariantDebug | undefined, now = Date.now()): number {
    const key = v ? `${v.id}/${v.restarts}` : undefined;
    if (key !== this.key) {
      this.key = key;
      this.since = undefined;
    }
    if (v?.speed != null && v.state === "running" && v.speed < 0.9) {
      this.since ??= now;
      return now - this.since;
    }
    this.since = undefined;
    return 0;
  }
}

/** The approved rules (#450): red when ffmpeg fails, converts under 0.9× for 20 s, there's no
 *  picture after 15 s or the player stalled 3+ times; yellow for a fallback, 1–2 stalls or
 *  0.9–1.1×; green otherwise. */
export function healthOf(h: HealthInput): Health {
  const v = h.variant;
  const el = h.el;
  const stallText = el.stalls ? ` The player stalled ${plural(el.stalls, "time")}.` : "";
  const fb = v?.fallbacks[v.fallbacks.length - 1];
  if (v && (v.state === "failed" || (v.last_error && v.segments_done === 0))) {
    return {
      tone: "danger",
      cause: "speed",
      head: "The server can't convert this file",
      sub: `ffmpeg fails before any output, so segments fail.${v.restarts ? ` It restarted ${plural(v.restarts, "time")} with the same error.` : ""}`,
    };
  }
  const noOutput = v && v.segments_done === 0 && (v.run_age_s ?? 0) >= 15;
  if (v && v.speed != null && (h.slowForMs >= 20_000 || noOutput) && v.speed < 0.9) {
    const why = fb
      ? ` The ${fb.failed} failed, so it runs on a fallback (${fb.next}).`
      : noOutput
        ? " It hasn't failed, so no fallback was tried."
        : "";
    if (noOutput) {
      return {
        tone: "danger",
        cause: "speed",
        head: "Converting far slower than playback",
        sub: `ffmpeg is running but has written no segment in ${Math.round(v.run_age_s ?? 0)} s.${why}`,
      };
    }
    return {
      tone: "danger",
      cause: "speed",
      head: `Converting slower than playback (${fmtX(v.speed)})`,
      sub: `It can't keep up, so playback will keep stopping.${why}${stallText}`,
    };
  }
  if (el.waitingFirstMs != null && el.waitingFirstMs >= 15_000) {
    const seg = segmentSplit(h.player);
    return {
      tone: "danger",
      cause: "waiting",
      head: `No picture after ${secs(el.waitingFirstMs)} s`,
      sub: h.player?.loading
        ? `Segment ${h.player.loading.sn} was requested ${secs(h.player.loading.forMs)} s ago and hasn't arrived.`
        : seg?.text ?? "The player is still waiting for the stream.",
    };
  }
  if (el.stalls >= 3) {
    const seg = segmentSplit(h.player);
    return {
      tone: "danger",
      cause: "stalls",
      head: `Stalling: ${plural(el.stalls, "stall")}, ${secs(el.stallMs)} s in total`,
      sub: seg ? `${seg.text}. ${seg.server ? "The server is the slow part." : "The network is the slow part."}` : "Playback keeps running out of buffer.",
    };
  }
  if (fb) {
    return { tone: "warn", head: "Playing, on a fallback", sub: `The ${fb.failed} failed; now ${fb.next}.${stallText}` };
  }
  if (el.stalls > 0) {
    return { tone: "warn", cause: "stalls", head: `Stalled ${plural(el.stalls, "time")}`, sub: `${secs(el.stallMs)} s in total.${segmentSplit(h.player) ? ` ${segmentSplit(h.player)!.text}.` : ""}` };
  }
  if (v?.speed != null && v.state === "running" && v.speed < 0.9) {
    return { tone: "warn", cause: "speed", head: `Converting slower than playback (${fmtX(v.speed)})`, sub: "If it stays this slow for 20 s, playback will stop to buffer." };
  }
  if (v?.speed != null && v.state === "running" && v.speed < 1.1) {
    return { tone: "warn", cause: "speed", head: `Converting just fast enough (${fmtX(v.speed)})`, sub: "Any slowdown on the server will make it buffer." };
  }
  if (h.mode === "direct_play") {
    return { tone: "ok", cause: "buffer", head: "Playing smoothly", sub: `${Math.round(el.bufferAheadS)} s buffered, no stalls. Nothing is converted.` };
  }
  const ahead = v?.ahead_s != null ? `, ${Math.max(0, Math.round(v.ahead_s))} s ahead` : "";
  return {
    tone: "ok",
    cause: v?.speed != null ? "speed" : "buffer",
    head: "Playing smoothly",
    sub: v?.speed != null ? `Converting at ${fmtX(v.speed)} real time${ahead}.` : `${Math.round(el.bufferAheadS)} s buffered, no stalls.`,
  };
}

// ───────────────────────── tiles ─────────────────────────

export interface Tile {
  key: string;
  label: string;
  value: string;
  unit?: string;
  note: string;
  tone?: Tone;
}

export function tilesOf(mode: DecideResponse["mode"], h: Health, el: ElementSnapshot, v: VariantDebug | undefined, connectionKbps?: number): Tile[] {
  const tone = (key: string): Tone | undefined => (h.cause === key ? h.tone : undefined);
  const buffer: Tile = { key: "buffer", label: "Buffer", value: `${el.bufferAheadS.toFixed(el.bufferAheadS < 10 ? 1 : 0)} s`, note: "in the player", tone: tone("buffer") };
  const stalls: Tile =
    el.waitingFirstMs != null && el.waitingFirstMs >= 3000
      ? { key: "waiting", label: "Waiting", value: `${secs(el.waitingFirstMs)} s`, note: "no picture yet", tone: tone("waiting") }
      : { key: "stalls", label: "Stalls", value: String(el.stalls), note: el.stalls ? `${secs(el.stallMs)} s in total` : "since start", tone: tone("stalls") };
  if (mode === "direct_play" || !v) {
    return [
      buffer,
      stalls,
      { key: "dropped", label: "Dropped", value: el.dropped != null ? String(el.dropped) : "—", note: el.decoded != null ? `of ${el.decoded.toLocaleString("en")} frames` : "frames" },
      { key: "connection", label: "Connection", value: connectionKbps ? String(Math.round(connectionKbps / 1000)) : "—", unit: connectionKbps ? " Mbps" : undefined, note: "measured here" },
    ];
  }
  const failing = v.state === "failed";
  return [
    {
      key: "speed",
      label: "Speed",
      value: failing ? "—" : v.state === "paused" ? "Ahead" : v.speed != null ? fmtX(v.speed) : "…",
      note: failing ? "ffmpeg exits" : v.state === "paused" ? "far enough, resting" : v.fps != null && v.speed != null && v.speed < 0.5 ? `≈ ${Math.round(v.fps)} fps` : "of real time",
      tone: tone("speed"),
    },
    { key: "ahead", label: "Ahead", value: v.ahead_s != null ? `${Math.max(0, v.ahead_s).toFixed(v.ahead_s < 10 ? 1 : 0)} s` : "—", note: "converted" },
    buffer,
    stalls,
  ];
}

// ───────────────────────── text ─────────────────────────

const DEVICE = { gpu: "GPU", cpu: "CPU" } as const;
const KIND: Record<PipelineStep["kind"], string> = {
  source: "Source",
  decode: "Decode",
  tonemap: "Tone-map",
  scale: "Scale",
  upload: "Upload",
  download: "Download",
  burn_in: "Burn-in",
  encode: "Encode",
  copy: "Copy",
  filter: "Filter",
};

export function stepRow(s: PipelineStep): { label: string; main: string; detail?: string; tag?: string; tone?: Tone } {
  return {
    label: s.name.endsWith("(audio)") ? "Audio" : KIND[s.kind],
    main: s.kind === "copy" ? "Copied" : `${DEVICE[s.device]} ${s.name.replace(" (audio)", "")}`,
    detail: s.detail ?? undefined,
    tag: s.failed ? "failed" : s.fallback ? "fallback" : undefined,
    tone: s.failed ? "danger" : s.fallback ? "warn" : undefined,
  };
}

/** One line under the pipeline: last segment, ffmpeg CPU, restarts. */
export function statsLine(v: VariantDebug, segmentSecs: number): string {
  const parts: string[] = [];
  if (v.state === "failed") parts.push("ffmpeg exited with an error");
  else if (v.segments_done === 0 && v.run_age_s != null) parts.push(`No segment yet, running ${Math.round(v.run_age_s)} s`);
  else if (v.last_segment_age_s != null) parts.push(`Last segment ${v.last_segment_age_s.toFixed(1)} s ago (${segmentSecs} s segments)`);
  if (v.cpu_percent != null) parts.push(`ffmpeg CPU ${Math.round(v.cpu_percent)}%`);
  parts.push(plural(v.restarts, "restart"));
  return parts.join(" · ");
}

/** Other variants, one line each. */
export function otherVariantLine(v: VariantDebug): string {
  const state = { running: "running", paused: "paused (far enough ahead)", idle: "stopped", failed: "failed" }[v.state];
  const bits = [`${v.label} · ${state}`];
  if (v.state === "running" && v.speed != null) bits.push(fmtX(v.speed));
  if (v.state === "running" && v.segments_done === 0) bits.push("no segment yet");
  return bits.join(" · ");
}

const PRETTY: Record<string, string> = {
  bt709: "BT.709", bt2020: "BT.2020", bt2020nc: "BT.2020nc", bt2020c: "BT.2020c", smpte2084: "PQ", "arib-std-b67": "HLG",
  bt470bg: "BT.601", smpte170m: "BT.601", ictcp: "ICtCp", tv: "limited", pc: "full",
};
const pretty = (x?: string | null) => (x ? PRETTY[x] ?? x : undefined);

export interface Row {
  k: string;
  v: string;
  tone?: Tone;
  /** Parts of `v` to flag: [text, tone]. */
  flags?: [string, Tone][];
}

type Flag = "matrix_missing" | "hdr_tags_8bit" | "no_mastering" | "no_light_level" | "light_level_zero";
const FLAG_TEXT: Record<Flag, [string, Tone]> = {
  matrix_missing: ["matrix missing", "danger"],
  hdr_tags_8bit: ["8-bit with HDR tags", "warn"],
  no_mastering: ["no mastering data", "warn"],
  no_light_level: ["no light level", "warn"],
  light_level_zero: ["MaxCLL 0 (unset)", "warn"],
};

const HDR_NAME: Record<string, string> = { none: "SDR", hdr10: "HDR10", hlg: "HLG", dv: "Dolby Vision" };

/** Split `v` so each flagged part can be coloured: `[{t}, {t, tone}, …]` (first match of each). */
export function marked(v: string, flags: [string, Tone][] = []): { t: string; tone?: Tone }[] {
  let parts: { t: string; tone?: Tone }[] = [{ t: v }];
  for (const [text, tone] of flags) {
    const i = parts.findIndex((p) => !p.tone && p.t.includes(text));
    if (i < 0) continue;
    const p = parts[i]!;
    const at = p.t.indexOf(text);
    const split = [{ t: p.t.slice(0, at) }, { t: text, tone }, { t: p.t.slice(at + text.length) }].filter((x) => x.t);
    parts = [...parts.slice(0, i), ...split, ...parts.slice(i + 1)];
  }
  return parts;
}

export function sourceRows(d: SessionDebug): Row[] {
  const rows: Row[] = [];
  const s = d.source;
  const file = [s.container?.split(",")[0]?.toUpperCase(), s.duration_s ? duration(s.duration_s) : undefined, s.bitrate_kbps ? `${(s.bitrate_kbps / 1000).toFixed(1)} Mbps` : undefined]
    .filter(Boolean)
    .join(" · ");
  if (file) rows.push({ k: "File", v: s.remote ? `${file} · provider` : file });
  const v = s.video;
  if (v) rows.push(...videoRows(v));
  if (s.audio) rows.push({ k: "Audio", v: s.audio });
  rows.push({ k: "Subtitles", v: s.subtitle ?? "None" });
  return rows;
}

function videoRows(v: SourceVideo): Row[] {
  const rows: Row[] = [];
  const flags = new Set(v.flags);
  const flag = (f: Flag): [string, Tone][] => (flags.has(f) ? [FLAG_TEXT[f]] : []);
  const size = v.width && v.height ? `${v.width}×${v.height}` : undefined;
  const coded = v.coded_width && v.coded_height && (v.coded_width !== v.width || v.coded_height !== v.height) ? ` (coded ${v.coded_width}×${v.coded_height})` : "";
  rows.push({
    k: "Video",
    v: [v.codec?.toUpperCase(), v.profile, flags.has("hdr_tags_8bit") ? FLAG_TEXT.hdr_tags_8bit[0] : v.bit_depth ? `${v.bit_depth}-bit` : undefined, size ? size + coded : undefined, v.fps ? `${Math.round(v.fps * 1000) / 1000} fps` : undefined]
      .filter(Boolean)
      .join(" · "),
    flags: flag("hdr_tags_8bit"),
  });
  if (v.probed) {
    const matrix = flags.has("matrix_missing") ? "missing" : pretty(v.matrix) ?? "?";
    rows.push({
      k: "Colour",
      v: `Primaries ${pretty(v.primaries) ?? "?"} · Transfer ${pretty(v.transfer) ?? "?"} · Matrix ${matrix}`,
      flags: flags.has("matrix_missing") ? [["missing", "danger"]] : [],
    });
  }
  if (v.hdr !== "none" || flags.size) {
    const bits: string[] = [];
    if (v.hdr === "dv" && v.dv_profile != null) bits.push(`Dolby Vision ${v.dv_profile}${v.dv_compat_id != null ? `.${v.dv_compat_id}` : ""}`);
    else bits.push(HDR_NAME[v.hdr] ?? v.hdr);
    if (v.mastering) bits.push(v.mastering_peak_nits ? `mastering ${Math.round(v.mastering_peak_nits)} nits` : "mastering data");
    if (flags.has("no_mastering")) bits.push(FLAG_TEXT.no_mastering[0]);
    if (v.light_level && !flags.has("light_level_zero") && v.max_cll != null) bits.push(`MaxCLL ${v.max_cll}${v.max_fall != null ? ` / MaxFALL ${v.max_fall}` : ""}`);
    for (const f of ["no_light_level", "light_level_zero"] as const) if (flags.has(f)) bits.push(FLAG_TEXT[f][0]);
    rows.push({ k: "HDR", v: bits.join(" · "), flags: (["no_mastering", "no_light_level", "light_level_zero"] as const).flatMap(flag) });
  }
  return rows;
}

export function duration(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

/** Recent segments: how long they take against how long they last, and where the time goes. */
export function segmentSplit(p?: PlayerDiag): { text: string; server: boolean; slow: boolean } | undefined {
  const segs = p?.segments.slice(-6) ?? [];
  if (!segs.length) return undefined;
  const avg = (f: (x: (typeof segs)[number]) => number) => segs.reduce((a, x) => a + f(x), 0) / segs.length;
  const dur = avg((x) => x.durationSec);
  const wait = avg((x) => x.waitMs) / 1000;
  const dl = avg((x) => x.downloadMs) / 1000;
  const total = wait + dl;
  const server = wait >= dl;
  const slow = total > dur * 0.8;
  return {
    text: `${dur.toFixed(1)} s segments take ${total.toFixed(1)} s: ${wait.toFixed(1)} s waiting on the server, ${dl.toFixed(1)} s download`,
    server,
    slow,
  };
}

export function playerRows(p: PlayerDiag | undefined, el: ElementSnapshot): Row[] {
  const rows: Row[] = [];
  rows.push({ k: "Engine", v: p?.engine ?? "browser video" });
  if (el.longestStallMs > 0) rows.push({ k: "Stalls", v: `Longest ${(el.longestStallMs / 1000).toFixed(1)} s` });
  const seg = segmentSplit(p);
  if (p?.loading && p.loading.forMs > 3000) {
    rows.push({ k: `Segment ${p.loading.sn}`, v: `requested ${secs(p.loading.forMs)} s ago, still waiting`, tone: "danger" });
  } else if (seg) {
    rows.push({ k: "Segments", v: seg.text, tone: seg.slow ? "danger" : undefined });
  }
  if (p?.level) rows.push({ k: "Level", v: `${p.level}${p.auto === false ? " (chosen)" : " (auto)"}${p.switches.length ? ` · ${plural(p.switches.length, "switch", "switches")}, see What happened` : " · no switches"}` });
  if (el.decoded != null) rows.push({ k: "Frames", v: `${el.dropped ?? 0} dropped of ${el.decoded.toLocaleString("en")}` });
  const errs = p?.errors ?? [];
  if (errs.length) {
    const counts = new Map<string, number>();
    for (const e of errs) counts.set(e.details + (e.code ? ` ${e.code}` : ""), (counts.get(e.details + (e.code ? ` ${e.code}` : "")) ?? 0) + 1);
    rows.push({ k: "Errors", v: [...counts].map(([d, n]) => `${d} × ${n}`).join(" · "), tone: errs.some((e) => e.fatal) ? "danger" : undefined });
  } else {
    rows.push({ k: "Errors", v: "None" });
  }
  return rows;
}

export function serverRows(d: SessionDebug): Row[] {
  const s = d.server;
  const rows: Row[] = [];
  if (s.load) {
    const hot = (s.load[0] ?? 0) >= s.cpus * 0.9;
    rows.push({ k: "Load", v: `${s.load.map((x) => x.toFixed(2)).join(" · ")} (${s.cpus} cores)`, flags: hot ? [[(s.load[0] ?? 0).toFixed(2), "danger"]] : [] });
  }
  rows.push({ k: "Transcodes", v: `${s.transcodes}${s.transcode_cap ? ` of ${s.transcode_cap}` : ""} running · ffmpeg ${s.processes} of ${s.process_cap}` });
  rows.push({ k: "Hardware", v: `${s.hwaccel}${s.degraded.length ? ` · off: ${s.degraded.join(", ")}` : ""}` });
  return rows;
}

export interface TimelineEntry {
  at: number;
  who: "server" | "player";
  text: string;
  tone?: Tone;
}

/** Server events and the player's own (switches, stalls, errors) in one timeline, oldest first. */
export function timeline(d: SessionDebug | undefined, p: PlayerDiag | undefined, keep = 14): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  for (const e of d?.events ?? []) {
    out.push({
      at: e.at_ms,
      who: "server",
      text: (e.variant && e.variant !== "main" && e.kind !== "start" ? `${e.variant}: ` : "") + e.message,
      tone: e.level === "error" ? "danger" : e.level === "warn" ? "warn" : undefined,
    });
  }
  for (const s of p?.switches ?? []) out.push({ at: s.at, who: "player", text: `Level ${s.from} → ${s.to} · ${s.reason}`, tone: "warn" });
  for (const e of p?.errors ?? []) {
    out.push({ at: e.at, who: "player", text: `${e.details}${e.code ? ` (${e.code})` : ""}${e.fatal ? " · fatal" : ""}`, tone: e.fatal ? "danger" : "warn" });
  }
  out.sort((a, b) => a.at - b.at);
  return out.slice(-keep);
}

export function clock(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// ───────────────────────── report ─────────────────────────

export interface ReportInput {
  session: DecideResponse;
  server?: SessionDebug;
  player?: PlayerDiag;
  el: ElementSnapshot;
  health: Health;
  item?: { id: number; title: string };
  estimateKbps?: number;
}

/** The player's half of a debug report. Signed media URLs are left out (they grant access). */
export function playerReport(r: Omit<ReportInput, "server">): Record<string, unknown> {
  const { url: _url, subtitles, ...session } = r.session as DecideResponse & { url?: string };
  return {
    kind: "reel-stream-debug",
    version: 1,
    at: new Date().toISOString(),
    session_id: r.session.session_id,
    item: r.item,
    page: location.pathname,
    user_agent: navigator.userAgent,
    screen: `${screen.width}×${screen.height}`,
    health: r.health,
    decision: { ...session, subtitles: subtitles?.map(({ url: _u, ...s }) => s) },
    player: { ...r.player, element: r.el, estimate_kbps: r.estimateKbps },
  };
}

/** Everything, for "Copy debug report". */
export function fullReport(r: ReportInput): Record<string, unknown> {
  return { ...playerReport(r), server: r.server ?? null };
}

/** Copy text: the async Clipboard API, else a hidden textarea and `execCommand` (http, old engines). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}
