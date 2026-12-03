/**
 * Mock `GET /playback/{id}/debug` (#450). `?si=410|447|449` plays the three real cases the panel
 * was designed on (Midnight Mass failing, The Nice Guys at 0.04×, Chainsaw Man on a slow CPU
 * fallback); anything else is a healthy session of the mode decide picked.
 */
import type { AdminSession, DebugEvent, PipelineStep, SessionDebug, SourceVideo, VariantDebug } from "../types";

const step = (kind: PipelineStep["kind"], device: PipelineStep["device"], name: string, detail?: string, o: Partial<PipelineStep> = {}): PipelineStep => ({
  kind, device, name, detail, filters: [], fallback: false, failed: false, ...o,
});

const video = (o: Partial<SourceVideo>): SourceVideo => ({
  codec: "h264", hdr: "none", probed: true, flags: [], ...o,
});

function variant(o: Partial<VariantDebug>): VariantDebug {
  return {
    id: "main", label: "1080p", width: 1920, height: 1080, state: "running", pipeline: [], segments_done: 0, restarts: 0,
    last_request_s: 1, fallbacks: [], ...o,
  };
}

const server = (o: Partial<SessionDebug["server"]> = {}): SessionDebug["server"] => ({
  load: [0.42, 0.51, 0.48], cpus: 4, transcodes: 0, transcode_cap: 2, processes: 0, process_cap: 6, hwaccel: "vaapi (/dev/dri/renderD128)", degraded: [], ...o,
});

export function scenario(): string {
  try {
    return new URLSearchParams(location.search).get("si") ?? sessionStorage.getItem("reel.mock.si") ?? "";
  } catch {
    return "";
  }
}

/** Remember `?si=` for the tab (the player's URL drops unknown params on navigation). */
export function rememberScenario(): void {
  try {
    const si = new URLSearchParams(location.search).get("si");
    if (si) sessionStorage.setItem("reel.mock.si", si);
  } catch {
    /* private mode */
  }
}

export function mockDebug(s: AdminSession, positionS: number | undefined, now = Date.now()): SessionDebug {
  const started = s.started_at * 1000;
  const age = Math.max(1, (now - started) / 1000);
  const pos = positionS ?? s.position_s;
  const ev = (dt: number, level: DebugEvent["level"], kind: string, message: string, v?: string): DebugEvent => ({
    at_ms: started + dt * 1000, level, kind, message, variant: v,
  });
  const base: SessionDebug = {
    session_id: s.id, mode: s.mode, generated_at_ms: now, started_at: s.started_at, position_s: pos, client_paused: false,
    fallback_playlist: false, segment_secs: 4, variants: [], events: [], reasons: s.reasons, details: true,
    source: { container: "mov,mp4,m4a", duration_s: 6230, bitrate_kbps: 9600, remote: false, video: video({ codec: "h264", profile: "High", width: 1920, height: 1080, bit_depth: 8, fps: 23.976, primaries: "bt709", transfer: "bt709", matrix: "bt709", range: "tv" }), audio: "aac · 6 ch · eng" },
    server: server(),
  };
  const si = scenario();
  if (si === "410") {
    const fb = { at_ms: started + 1000, failed: "GPU tone-map", next: "CPU decode + CPU tone-map", reason: "[Parsed_tonemap_vaapi_0] No mastering display data from input" };
    return {
      ...base, mode: "transcode",
      source: {
        container: "matroska,webm", duration_s: 3912, bitrate_kbps: 3900, remote: false, audio: "eac3 · 6 ch · eng → aac stereo",
        video: video({ codec: "h264", profile: "High", width: 1920, height: 948, coded_width: 1920, coded_height: 960, bit_depth: 8, fps: 24, hdr: "hdr10", primaries: "bt2020", transfer: "smpte2084", flags: ["matrix_missing", "hdr_tags_8bit", "no_mastering", "no_light_level"] }),
      },
      variants: [variant({
        state: "failed", restarts: 3, run_age_s: 2, fallbacks: [fb],
        pipeline: [
          step("decode", "cpu", "h264", "h264 8-bit", { fallback: true }),
          step("tonemap", "cpu", "zscale", "at 1920×948", { failed: true, fallback: true }),
          step("scale", "cpu", "scale", "1920×948"),
          step("encode", "gpu", "h264_vaapi", "low power · 1920×948 · 4000 kbps"),
          step("encode", "cpu", "aac (audio)"),
        ],
        last_error: { diag: "25a83147", at_ms: now - 2000, count: 4, detail: "[Parsed_zscale_0] code 3074: no path between colorspaces | Error while filtering: Generic error in an external library" },
      })],
      events: [
        ev(0, "info", "start", "Session started · transcode 1080p · HDR10 → SDR · GPU tone-map"),
        ev(1, "warn", "fallback", "GPU tone-map failed → CPU decode + CPU tone-map", "main"),
        ev(2, "error", "error", "ffmpeg failed · diag 25a83147", "main"),
        ev(14, "error", "restart", "Restart 1 at segment 0 → same error", "main"),
        ev(38, "error", "restart", "Restart 3 at segment 0 → same error", "main"),
      ],
      server: server({ load: [0.81, 0.64, 0.52], transcodes: 1, processes: 0 }),
    };
  }
  if (si === "447") {
    const steps = [
      step("decode", "gpu", "vaapi", "hevc 10-bit"),
      step("tonemap", "gpu", "tonemap_vaapi", "at 1920×804"),
      step("scale", "gpu", "scale_vaapi", "1920×804"),
      step("encode", "gpu", "h264_vaapi", "low power · 1920×804 · 4000 kbps"),
      step("encode", "cpu", "aac (audio)"),
    ];
    return {
      ...base, mode: "transcode",
      source: {
        container: "matroska,webm", duration_s: 6963, bitrate_kbps: 17000, remote: false, audio: "eac3 · 6 ch · eng → aac stereo", subtitle: "subrip · eng → WebVTT",
        video: video({ codec: "hevc", profile: "Main 10", width: 1920, height: 804, coded_width: 1920, coded_height: 816, bit_depth: 10, fps: 23.976, hdr: "dv", dv_profile: 8, dv_compat_id: 1, primaries: "bt2020", transfer: "smpte2084", matrix: "bt2020nc", mastering: true, mastering_peak_nits: 1000, light_level: true, max_cll: 0, max_fall: 0, flags: ["light_level_zero"] }),
      },
      variants: [
        variant({ id: "1080p", label: "1080p", width: 1920, height: 804, speed: 0.04, fps: 1, run_age_s: age, segments_done: 0, converted_until_s: pos, ahead_s: 0, cpu_percent: 3, pipeline: steps }),
        variant({ id: "480p", label: "480p", width: 854, height: 358, speed: 0.03, fps: 0.7, run_age_s: Math.max(0, age - 16), segments_done: 0, cpu_percent: 2, pipeline: steps }),
        variant({ id: "720p", label: "720p", width: 1280, height: 536, state: "idle", pipeline: steps }),
      ],
      events: [
        ev(0, "info", "start", "Session started · transcode 1080p (+720p, 480p) · DV → SDR · GPU tone-map"),
        ev(1, "info", "ffmpeg_start", "ffmpeg started at segment 0", "1080p"),
        ev(16, "info", "variant_stop", "Stopped (idle)", "720p"),
        ev(16, "info", "ffmpeg_start", "ffmpeg started at segment 0", "480p"),
        ...(age > 30 ? [ev(30, "error", "slow", "Slow: 0.04× for 30 s", "1080p")] : []),
      ],
      server: server({ load: [0.31, 0.4, 0.35], transcodes: 2, processes: 2 }),
    };
  }
  if (si === "449") {
    const fb = { at_ms: started + 1000, failed: "GPU tone-map", next: "CPU decode + CPU tone-map", reason: "[Parsed_tonemap_vaapi_0] No mastering display data from input" };
    const steps = (w: number, h: number, kbps: number) => [
      step("decode", "cpu", "hevc", "hevc 10-bit", { fallback: true }),
      step("tonemap", "cpu", "zscale + tonemap", "hable · at 1920×1080", { fallback: true }),
      step("scale", "cpu", "scale", `1920×1080 → ${w}×${h}`),
      step("encode", "gpu", "h264_vaapi", `low power · ${w}×${h} · ${kbps} kbps`),
      step("encode", "cpu", "aac (audio)"),
    ];
    return {
      ...base, mode: "transcode",
      source: {
        container: "matroska,webm", duration_s: 1420, bitrate_kbps: 8100, remote: false, audio: "ac3 · 6 ch · jpn → aac stereo", subtitle: "ass · eng → rendered by player",
        video: video({ codec: "hevc", profile: "Main 10", width: 1920, height: 1080, bit_depth: 10, fps: 23.976, hdr: "hdr10", primaries: "bt2020", transfer: "smpte2084", matrix: "bt2020nc", flags: ["no_mastering", "no_light_level"] }),
      },
      variants: [
        variant({ id: "480p", label: "480p", width: 854, height: 480, speed: 0.5, fps: 12, run_age_s: age, segments_done: Math.floor(age / 8), converted_until_s: pos + 1.2, ahead_s: 1.2, last_segment_age_s: 6.3, cpu_percent: 385, restarts: 1, fallbacks: [fb], pipeline: steps(854, 480, 1200) }),
        variant({ id: "1080p", label: "1080p", state: "idle", fallbacks: [fb], pipeline: steps(1920, 1080, 4000) }),
        variant({ id: "720p", label: "720p", width: 1280, height: 720, state: "idle", fallbacks: [fb], pipeline: steps(1280, 720, 2500) }),
      ],
      events: [
        ev(0, "info", "start", "Session started · transcode 1080p (+720p, 480p) · HDR10 → SDR · GPU tone-map"),
        ev(1, "warn", "fallback", "GPU tone-map failed → CPU decode + CPU tone-map", "1080p"),
        ev(50, "info", "variant_stop", "Stopped (idle)", "1080p"),
        ev(78, "error", "slow", "Slow: 0.50× for 30 s", "480p"),
      ],
      server: server({ load: [3.92, 3.61, 2.14], transcodes: 1, processes: 1 }),
    };
  }
  if (s.mode === "direct_play") {
    return { ...base, events: [ev(0, "info", "start", "Session started · direct play")] };
  }
  // A healthy conversion: well ahead, resting between bursts.
  const ahead = Math.min(120, age * 1.6);
  return {
    ...base,
    variants: [variant({
      speed: 2.6, fps: 62, run_age_s: age, segments_done: Math.floor((pos + ahead) / 4), converted_until_s: pos + ahead, ahead_s: ahead, last_segment_age_s: 1.2, cpu_percent: 14,
      pipeline: [
        step("decode", "gpu", "vaapi", "hevc 10-bit"),
        step("tonemap", "gpu", "tonemap_vaapi", "at 1920×1080"),
        step("encode", "gpu", "h264_vaapi", "low power · 1920×1080 · 8000 kbps"),
        step("encode", "cpu", "aac (audio)"),
      ],
    })],
    events: [ev(0, "info", "start", `Session started · ${s.mode.replace("_", " ")} 1080p`), ev(1, "info", "ffmpeg_start", "ffmpeg started at segment 0", "main")],
    server: server({ load: [0.61, 0.55, 0.5], transcodes: 1, processes: 1 }),
  };
}
