import { describe, expect, test } from "bun:test";
import type { PlayerDiag } from "@reel/ui";
import type { SessionDebug, VariantDebug } from "../src/api";
import {
  type ElementSnapshot,
  SlowTracker,
  healthOf,
  marked,
  playerRows,
  segmentSplit,
  sourceRows,
  stepRow,
  tilesOf,
  timeline,
} from "../src/lib/streamDebug";

const el = (o: Partial<ElementSnapshot> = {}): ElementSnapshot => ({
  bufferAheadS: 24,
  stalls: 0,
  stallMs: 0,
  longestStallMs: 0,
  position: 100,
  ...o,
});

const variant = (o: Partial<VariantDebug> = {}): VariantDebug => ({
  id: "1080p",
  label: "1080p",
  width: 1920,
  height: 1080,
  state: "running",
  pipeline: [],
  speed: 2.4,
  ahead_s: 48,
  segments_done: 30,
  run_age_s: 120,
  restarts: 0,
  last_request_s: 1,
  fallbacks: [],
  ...o,
});

const diag = (o: Partial<PlayerDiag> = {}): PlayerDiag => ({ engine: "hls.js 1.5 · MSE", segments: [], switches: [], errors: [], ...o });

describe("health", () => {
  test("a healthy transcode is green and names its speed", () => {
    const h = healthOf({ mode: "transcode", variant: variant(), el: el(), slowForMs: 0 });
    expect(h.tone).toBe("ok");
    expect(h.sub).toContain("2.40×");
    expect(h.cause).toBe("speed");
  });

  test("direct play is green on its buffer", () => {
    const h = healthOf({ mode: "direct_play", el: el(), slowForMs: 0 });
    expect(h).toMatchObject({ tone: "ok", cause: "buffer" });
    expect(h.sub).toContain("Nothing is converted");
  });

  test("ffmpeg failing is red (Midnight Mass, #410)", () => {
    const v = variant({ state: "failed", speed: null, segments_done: 0, restarts: 2, last_error: { diag: "abc", at_ms: 1, count: 3 } });
    const h = healthOf({ mode: "transcode", variant: v, el: el({ waitingFirstMs: 20_000 }), slowForMs: 0 });
    expect(h.tone).toBe("danger");
    expect(h.head).toBe("The server can't convert this file");
    expect(h.sub).toContain("restarted 2 times");
  });

  test("slow for 20 s is red; shorter is only yellow when under 1.1×", () => {
    const v = variant({ speed: 0.6 });
    expect(healthOf({ mode: "transcode", variant: v, el: el(), slowForMs: 19_000 }).tone).toBe("warn");
    const h = healthOf({ mode: "transcode", variant: v, el: el(), slowForMs: 21_000 });
    expect(h).toMatchObject({ tone: "danger", cause: "speed" });
    expect(h.head).toContain("0.60×");
  });

  test("no segment after 15 s is red at once (Chainsaw Man, #449)", () => {
    const v = variant({ speed: 0.05, segments_done: 0, run_age_s: 41 });
    const h = healthOf({ mode: "transcode", variant: v, el: el({ waitingFirstMs: 41_000 }), slowForMs: 2000 });
    expect(h.tone).toBe("danger");
    expect(h.sub).toContain("no segment in 41 s");
    expect(h.sub).toContain("no fallback was tried");
  });

  test("a fallback is yellow and says what failed (Nice Guys, #447)", () => {
    const v = variant({ fallbacks: [{ at_ms: 1, failed: "VAAPI tone-map", next: "CPU tone-map" }] });
    const h = healthOf({ mode: "transcode", variant: v, el: el(), slowForMs: 0 });
    expect(h.tone).toBe("warn");
    expect(h.sub).toContain("VAAPI tone-map failed");
  });

  test("stalls: 1–2 yellow, 3+ red with the segment split", () => {
    expect(healthOf({ mode: "direct_play", el: el({ stalls: 2, stallMs: 4000 }), slowForMs: 0 }).tone).toBe("warn");
    const p = diag({ segments: [1, 2, 3].map((sn) => ({ at: sn, sn, durationSec: 4, waitMs: 6100, downloadMs: 200, bytes: 1 })) });
    const h = healthOf({ mode: "transcode", variant: variant({ speed: 1.5 }), el: el({ stalls: 3, stallMs: 9000 }), slowForMs: 0, player: p });
    expect(h).toMatchObject({ tone: "danger", cause: "stalls" });
    expect(h.sub).toContain("6.1 s waiting on the server");
    expect(h.sub).toContain("server is the slow part");
  });

  test("no picture after 15 s is red with the pending segment", () => {
    const h = healthOf({ mode: "direct_play", el: el({ waitingFirstMs: 16_000 }), slowForMs: 0, player: diag({ loading: { sn: 0, forMs: 16_000 } }) });
    expect(h).toMatchObject({ tone: "danger", cause: "waiting" });
    expect(h.sub).toContain("Segment 0 was requested 16 s ago");
  });
});

describe("slow tracker", () => {
  test("counts from the first slow sample and restarts per run", () => {
    const t = new SlowTracker();
    expect(t.update(variant({ speed: 0.5 }), 1000)).toBe(0);
    expect(t.update(variant({ speed: 0.5 }), 6000)).toBe(5000);
    expect(t.update(variant({ speed: 0.5, restarts: 1 }), 7000)).toBe(0);
    expect(t.update(variant({ speed: 1.2, restarts: 1 }), 8000)).toBe(0);
    expect(t.update(variant({ speed: 0.5, restarts: 1 }), 9000)).toBe(0);
  });
});

describe("tiles", () => {
  test("transcode: speed, ahead, buffer, stalls; only the cause coloured", () => {
    const h = healthOf({ mode: "transcode", variant: variant({ speed: 0.6 }), el: el(), slowForMs: 30_000 });
    const t = tilesOf("transcode", h, el(), variant({ speed: 0.6 }));
    expect(t.map((x) => x.key)).toEqual(["speed", "ahead", "buffer", "stalls"]);
    expect(t.filter((x) => x.tone).map((x) => x.key)).toEqual(["speed"]);
  });

  test("waiting replaces stalls before the first frame", () => {
    const e = el({ waitingFirstMs: 9000 });
    const t = tilesOf("transcode", healthOf({ mode: "transcode", variant: variant(), el: e, slowForMs: 0 }), e, variant());
    expect(t[3]).toMatchObject({ key: "waiting", value: "9 s" });
  });

  test("direct play: buffer, stalls, dropped, connection", () => {
    const e = el({ dropped: 3, decoded: 12000 });
    const t = tilesOf("direct_play", healthOf({ mode: "direct_play", el: e, slowForMs: 0 }), e, undefined, 41_000);
    expect(t.map((x) => x.key)).toEqual(["buffer", "stalls", "dropped", "connection"]);
    expect(t[3]).toMatchObject({ value: "41", unit: " Mbps" });
  });
});

describe("text", () => {
  test("pipeline steps: fallback and failed tags", () => {
    expect(stepRow({ kind: "tonemap", device: "gpu", name: "tonemap_vaapi", filters: [], fallback: false, failed: true })).toMatchObject({
      label: "Tone-map",
      main: "GPU tonemap_vaapi",
      tag: "failed",
      tone: "danger",
    });
    expect(stepRow({ kind: "encode", device: "cpu", name: "aac (audio)", filters: [], fallback: false, failed: false })).toMatchObject({ label: "Audio", main: "CPU aac" });
  });

  test("source flags the colour problems", () => {
    const d = {
      source: {
        container: "matroska,webm",
        duration_s: 3900,
        bitrate_kbps: 12000,
        remote: false,
        video: {
          codec: "hevc",
          profile: "Main",
          width: 3840,
          height: 2160,
          bit_depth: 8,
          hdr: "hdr10",
          probed: true,
          primaries: "bt2020",
          transfer: "smpte2084",
          flags: ["matrix_missing", "hdr_tags_8bit", "no_mastering"],
        },
      },
    } as unknown as SessionDebug;
    const rows = sourceRows(d);
    expect(rows[0]!.v).toBe("MATROSKA · 1h 05m · 12.0 Mbps");
    const video = rows.find((r) => r.k === "Video")!;
    expect(video.v).toContain("8-bit with HDR tags");
    const colour = rows.find((r) => r.k === "Colour")!;
    expect(colour.v).toBe("Primaries BT.2020 · Transfer PQ · Matrix missing");
    expect(colour.flags).toEqual([["missing", "danger"]]);
    expect(rows.find((r) => r.k === "HDR")!.v).toBe("HDR10 · no mastering data");
    expect(rows.at(-1)).toEqual({ k: "Subtitles", v: "None" });
  });

  test("marked splits out the flagged words", () => {
    expect(marked("Matrix missing · ok")).toEqual([{ t: "Matrix missing · ok" }]);
    expect(marked("HDR10 · no mastering data · MaxCLL 0 (unset)", [["no mastering data", "warn"], ["MaxCLL 0 (unset)", "warn"]])).toEqual([
      { t: "HDR10 · " },
      { t: "no mastering data", tone: "warn" },
      { t: " · " },
      { t: "MaxCLL 0 (unset)", tone: "warn" },
    ]);
  });

  test("segment split names the slow part", () => {
    expect(segmentSplit(diag())).toBeUndefined();
    const s = segmentSplit(diag({ segments: [{ at: 1, sn: 1, durationSec: 4, waitMs: 300, downloadMs: 3500, bytes: 1 }] }))!;
    expect(s).toMatchObject({ server: false, slow: true });
    expect(s.text).toBe("4.0 s segments take 3.8 s: 0.3 s waiting on the server, 3.5 s download");
  });

  test("player rows count errors and flag a stuck segment", () => {
    const p = diag({
      errors: [
        { at: 1, details: "fragLoadError", fatal: false, code: 500 },
        { at: 2, details: "fragLoadError", fatal: false, code: 500 },
      ],
      loading: { sn: 7, forMs: 12_000 },
    });
    const rows = playerRows(p, el());
    expect(rows.find((r) => r.k === "Errors")!.v).toBe("fragLoadError 500 × 2");
    expect(rows.find((r) => r.k === "Segment 7")).toMatchObject({ tone: "danger" });
  });

  test("timeline merges server and player events in order", () => {
    const d = {
      events: [
        { at_ms: 10, level: "info", kind: "start", variant: "1080p", message: "Session started" },
        { at_ms: 30, level: "error", kind: "error", variant: "1080p", message: "ffmpeg failed" },
      ],
    } as unknown as SessionDebug;
    const t = timeline(d, diag({ switches: [{ at: 20, from: "1080p", to: "720p", reason: "automatic" }] }));
    expect(t.map((x) => x.who)).toEqual(["server", "player", "server"]);
    expect(t[0]!.text).toBe("Session started");
    expect(t[2]).toMatchObject({ text: "1080p: ffmpeg failed", tone: "danger" });
  });
});
