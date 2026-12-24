//! Live per-session debug snapshot (#450): what the player's Stream info panel and Admin → Now
//! playing show to explain a misbehaving stream without SSH.
//!
//! Everything here is cheap to read on every poll: transcode speed comes from ffmpeg's own
//! `-progress` output (already streaming), the pipeline is read off the filter chain the session
//! actually built, CPU and load come from `/proc`. The only subprocess is one ffprobe of the first
//! video frame per session ([`probe_colour`]), run the first time the panel asks and never again.

use crate::model::Hdr;
use crate::{PlaybackDecision, PlaybackMode};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use utoipa::ToSchema;

/// Most events a session keeps (oldest dropped first).
pub const MAX_EVENTS: usize = 50;
/// Speed window shown in the panel.
pub const SPEED_WINDOW: Duration = Duration::from_secs(10);
/// A running variant below [`SLOW_SPEED`] over this window is logged and recorded once per run.
pub const SLOW_WINDOW: Duration = Duration::from_secs(30);
pub const SLOW_SPEED: f64 = 0.5;
/// Progress samples older than this are dropped.
const SAMPLE_KEEP: Duration = Duration::from_secs(40);

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ───────────────────────── snapshot types ─────────────────────────

/// Live debug snapshot of one playback session.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SessionDebug {
    pub session_id: String,
    pub mode: PlaybackMode,
    /// Unix milliseconds when this snapshot was taken.
    pub generated_at_ms: i64,
    pub started_at: i64,
    /// Playhead used for `ahead_s`: the `position_s` query parameter, else the last progress ping.
    pub position_s: f64,
    pub client_paused: bool,
    /// No keyframe index: ffmpeg's growing EVENT playlist is served (not seekable).
    pub fallback_playlist: bool,
    /// Nominal segment length (seconds).
    pub segment_secs: u32,
    /// Variant of the most recent segment request.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivering: Option<String>,
    /// Every ffmpeg variant, the primary first; empty for direct play.
    pub variants: Vec<VariantDebug>,
    pub source: SourceDebug,
    pub server: ServerDebug,
    /// Oldest first, at most [`MAX_EVENTS`].
    pub events: Vec<DebugEvent>,
    /// The decision's reasons (as on the decide response).
    pub reasons: Vec<String>,
    /// ffmpeg's own words (stderr lines in errors and fallbacks) are included: admins only.
    pub details: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum VariantState {
    /// ffmpeg is converting.
    Running,
    /// ffmpeg is paused by the read-ahead throttle (far enough ahead of the player).
    Paused,
    /// No ffmpeg (never started, or stopped while nobody watched this variant).
    Idle,
    /// The last ffmpeg run exited with an error.
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct VariantDebug {
    pub id: String,
    pub label: String,
    /// Output size (0 when unknown, e.g. a copied picture).
    pub width: u32,
    pub height: u32,
    pub state: VariantState,
    /// The steps the current (or last) run performs, in order.
    pub pipeline: Vec<PipelineStep>,
    /// Converted seconds of media per second, over the last 10 s of the run. `None` before ffmpeg
    /// reported progress, and while paused.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<f64>,
    /// Frames per second ffmpeg reports.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    /// Media time up to which segments are finished (the end of the last one).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub converted_until_s: Option<f64>,
    /// `converted_until_s` minus the playhead.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ahead_s: Option<f64>,
    /// Seconds since the newest segment of this run was finished.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_segment_age_s: Option<f64>,
    /// Segments this run has finished.
    pub segments_done: u32,
    /// Seconds since this run started.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_age_s: Option<f64>,
    /// ffmpeg's CPU use (100 = one core). Linux only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_percent: Option<f64>,
    /// ffmpeg (re)starts after the first.
    pub restarts: u32,
    /// Seconds since the player last asked for one of its files.
    pub last_request_s: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<DebugError>,
    /// Hardware steps given up on this variant, oldest first.
    pub fallbacks: Vec<DebugFallback>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum StepKind {
    /// Reads the file (direct play, or a remux).
    Source,
    Decode,
    Tonemap,
    Scale,
    /// Frames move from system memory to the GPU.
    Upload,
    /// Frames move from the GPU to system memory.
    Download,
    BurnIn,
    Encode,
    /// The stream is copied without re-encoding.
    Copy,
    /// Any other filter (shown by name).
    Filter,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum StepDevice {
    Gpu,
    Cpu,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct PipelineStep {
    pub kind: StepKind,
    pub device: StepDevice,
    /// e.g. `tonemap_vaapi`, `zscale + tonemap (hable)`, `h264_vaapi`.
    pub name: String,
    /// e.g. `at 1920×804`, `1920×1080 → 854×480`, `low power · 4000 kbps`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// ffmpeg filter names this step is made of (to match `[Parsed_<name>_N]` in errors).
    pub filters: Vec<String>,
    /// Runs here because a hardware step failed earlier (#316).
    pub fallback: bool,
    /// The last error names one of this step's filters.
    pub failed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DebugError {
    /// Same id as the server log line and the error response (`ref`).
    pub diag: String,
    pub at_ms: i64,
    /// Times this error happened on this variant.
    pub count: u32,
    /// Redacted stderr tail (admins only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DebugFallback {
    pub at_ms: i64,
    /// What was given up, e.g. `GPU decode and GPU filters`.
    pub failed: String,
    /// The encoder of the next run, e.g. `h264_vaapi (low power), software decode`.
    pub next: String,
    /// ffmpeg's reason (redacted stderr; admins only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct SourceDebug {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub container: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_s: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bitrate_kbps: Option<u32>,
    /// The file is a provider (remote) file: no colour probe.
    pub remote: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video: Option<SourceVideo>,
    /// e.g. `eac3 · 6 ch · eng`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio: Option<String>,
    /// e.g. `subrip · eng`, `hdmv_pgs_subtitle · eng · external`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct SourceVideo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bit_depth: Option<i64>,
    /// HDR kind the scanner stored.
    pub hdr: Hdr,
    /// The first-frame probe ran (the fields below are filled from it).
    pub probed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coded_width: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coded_height: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pix_fmt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primaries: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transfer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matrix: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub range: Option<String>,
    /// Mastering-display metadata present (stream or first frame).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mastering: Option<bool>,
    /// Peak luminance of the mastering display (nits).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mastering_peak_nits: Option<f64>,
    /// Content light level `(MaxCLL, MaxFALL)` when present.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_cll: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_fall: Option<u32>,
    /// Content light level metadata present.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub light_level: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dv_profile: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dv_compat_id: Option<u32>,
    /// Anomalies worth a flag: `matrix_missing`, `hdr_tags_8bit`, `no_mastering`, `no_light_level`,
    /// `light_level_zero`.
    pub flags: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct ServerDebug {
    /// 1, 5 and 15 minute load averages (Linux).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub load: Option<[f64; 3]>,
    pub cpus: usize,
    /// Transcodes running (VOD sessions and live TV) and the server-wide cap (0 = none).
    pub transcodes: usize,
    pub transcode_cap: usize,
    /// ffmpeg/ffprobe processes running and the budget.
    pub processes: usize,
    pub process_cap: usize,
    /// Backend in use, e.g. `vaapi`.
    pub hwaccel: String,
    /// Hardware steps disabled for every file after failing (#316).
    pub degraded: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum EventLevel {
    Info,
    Warn,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DebugEvent {
    pub at_ms: i64,
    pub level: EventLevel,
    /// `start`, `ffmpeg_start`, `restart`, `fallback`, `slow`, `error`, `invalid_segment`,
    /// `variant_stop`, `variant_refused`.
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    pub message: String,
}

// ───────────────────────── event ring ─────────────────────────

#[derive(Default)]
pub(crate) struct Events(std::sync::Mutex<VecDeque<DebugEvent>>);

impl Events {
    pub fn push(&self, level: EventLevel, kind: &str, variant: Option<&str>, message: String) {
        let mut q = self.0.lock().unwrap();
        q.push_back(DebugEvent {
            at_ms: now_ms(),
            level,
            kind: kind.to_string(),
            variant: variant.map(str::to_string),
            message,
        });
        while q.len() > MAX_EVENTS {
            q.pop_front();
        }
    }

    pub fn all(&self) -> Vec<DebugEvent> {
        self.0.lock().unwrap().iter().cloned().collect()
    }
}

// ───────────────────────── ffmpeg -progress ─────────────────────────

/// Progress of one ffmpeg run, fed by its `-progress pipe:1` output.
#[derive(Default)]
pub(crate) struct Progress {
    /// (when, output media time in seconds), oldest first.
    samples: VecDeque<(Instant, f64)>,
    fps: Option<f64>,
    /// Block being read (ffmpeg writes `key=value` lines ending with `progress=…`).
    pending_out: Option<f64>,
    pending_fps: Option<f64>,
    /// Set once per run when it was flagged slow.
    pub slow_flagged: bool,
    /// The run lines are accepted from (a killed run's reader may still be draining).
    run: u32,
}

impl Progress {
    /// A new run, or ffmpeg resumed after a pause: earlier samples don't describe it.
    pub fn reset(&mut self) {
        self.samples.clear();
        self.pending_out = None;
        self.pending_fps = None;
    }

    pub fn new_run(&mut self, run: u32) {
        self.reset();
        self.fps = None;
        self.slow_flagged = false;
        self.run = run;
    }

    /// A line from run `run`'s output; ignored once a newer run started.
    pub fn line_of(&mut self, run: u32, line: &str, now: Instant) {
        if run == self.run {
            self.line(line, now);
        }
    }

    pub fn has_samples(&self) -> bool {
        !self.samples.is_empty()
    }

    /// One line of ffmpeg's `-progress` output.
    pub fn line(&mut self, line: &str, now: Instant) {
        let Some((k, v)) = line.trim().split_once('=') else {
            return;
        };
        match k {
            // `out_time_ms` is microseconds too (an old ffmpeg naming mistake)
            "out_time_us" | "out_time_ms" => {
                if let Ok(us) = v.trim().parse::<i64>() {
                    self.pending_out = Some(us as f64 / 1_000_000.0);
                }
            }
            "fps" => self.pending_fps = v.trim().parse::<f64>().ok(),
            "progress" => {
                if let Some(t) = self.pending_out.take() {
                    self.samples.push_back((now, t));
                }
                if let Some(f) = self.pending_fps.take() {
                    self.fps = Some(f);
                }
                while self
                    .samples
                    .front()
                    .is_some_and(|(at, _)| now.duration_since(*at) > SAMPLE_KEEP)
                    && self.samples.len() > 1
                {
                    self.samples.pop_front();
                }
            }
            _ => {}
        }
    }

    pub fn fps(&self) -> Option<f64> {
        self.fps
    }

    /// Media seconds converted per wall second over `window` ending at `now`. A run that stopped
    /// reporting counts as not progressing (its speed falls towards 0). `None` until samples span
    /// at least `window / 5` (and 1 s).
    pub fn speed(&self, now: Instant, window: Duration) -> Option<f64> {
        let last = self.samples.back()?;
        let from = now.checked_sub(window).unwrap_or(now);
        // the newest sample at or before the window start, else the oldest one
        let base = self
            .samples
            .iter()
            .rev()
            .find(|(at, _)| *at <= from)
            .or_else(|| self.samples.front())?;
        let span = now.duration_since(base.0).as_secs_f64();
        if span < (window.as_secs_f64() / 5.0).max(1.0) {
            return None;
        }
        Some(((last.1 - base.1) / span).max(0.0))
    }

    /// How long this run has been reporting (for the slow check).
    pub fn span(&self, now: Instant) -> Duration {
        self.samples
            .front()
            .map_or(Duration::ZERO, |(at, _)| now.duration_since(*at))
    }
}

// ───────────────────────── pipeline ─────────────────────────

/// Classify one ffmpeg filter (`name=options`). `None`: a pixel-format step not worth showing.
/// New hardware filters only need a line here to show up properly.
fn classify(filter: &str) -> Option<(StepKind, StepDevice, String)> {
    let name = filter.split('=').next().unwrap_or(filter).trim();
    let gpu = name.ends_with("_vaapi")
        || name.ends_with("_qsv")
        || name.ends_with("_opencl")
        || name.ends_with("_cuda")
        || name.ends_with("_vulkan");
    let device = if gpu {
        StepDevice::Gpu
    } else {
        StepDevice::Cpu
    };
    let kind = match name {
        "format" | "null" | "setsar" | "setparams" => return None,
        n if n.starts_with("tonemap") || n == "zscale" || n == "colorspace" => StepKind::Tonemap,
        n if n.starts_with("scale") => StepKind::Scale,
        "hwupload" | "hwmap" => StepKind::Upload,
        "hwdownload" => StepKind::Download,
        "subtitles" | "overlay" | "ass" => StepKind::BurnIn,
        _ => StepKind::Filter,
    };
    let device = match kind {
        // hwmap/hwupload put frames on the GPU
        StepKind::Upload => StepDevice::Gpu,
        StepKind::Download => StepDevice::Cpu,
        _ => device,
    };
    Some((kind, device, name.to_string()))
}

/// `w=1280:h=720` / `1280:720` / `w=1280:h=720:format=nv12` → (1280, 720).
fn scale_size(filter: &str) -> Option<(u32, u32)> {
    let opts = filter.split_once('=')?.1;
    let mut w = None;
    let mut h = None;
    for (i, part) in opts.split(':').enumerate() {
        match part.split_once('=') {
            Some(("w" | "width", v)) => w = v.parse().ok(),
            Some(("h" | "height", v)) => h = v.parse().ok(),
            None if i == 0 => w = part.parse().ok(),
            None if i == 1 => h = part.parse().ok(),
            _ => {}
        }
    }
    Some((w?, h?))
}

fn size_text((w, h): (u32, u32)) -> String {
    format!("{w}×{h}")
}

/// Pipeline steps from the filters a run applies (in order, a top-level `,`-separated chain whose
/// items may come from several chains). Consecutive filters of the same kind and device form one
/// step (the software tone-map is five filters). `src` is the decoded picture size.
pub(crate) fn filter_steps(filters: &[String], src: Option<(u32, u32)>) -> Vec<PipelineStep> {
    let mut out: Vec<PipelineStep> = Vec::new();
    let mut size = src;
    for f in filters {
        let Some((kind, device, name)) = classify(f) else {
            continue;
        };
        let mut detail = None;
        if kind == StepKind::Scale
            && let Some(to) = scale_size(f)
        {
            detail = Some(match size {
                Some(from) if from != to => format!("{} → {}", size_text(from), size_text(to)),
                _ => size_text(to),
            });
            size = Some(to);
        }
        if let Some(prev) = out.last_mut()
            && prev.kind == kind
            && prev.device == device
            && kind != StepKind::Scale
        {
            if !prev.filters.contains(&name) {
                prev.filters.push(name);
            }
            continue;
        }
        if kind == StepKind::Tonemap {
            detail = size.map(|s| format!("at {}", size_text(s)));
        }
        out.push(PipelineStep {
            kind,
            device,
            name: name.clone(),
            detail,
            filters: vec![name],
            fallback: false,
            failed: false,
        });
    }
    for s in &mut out {
        s.name = step_name(s);
    }
    out
}

fn step_name(s: &PipelineStep) -> String {
    let f = &s.filters;
    if s.kind == StepKind::Tonemap && f.iter().any(|x| x == "tonemap") {
        return "zscale + tonemap (hable)".into();
    }
    f.join(" + ")
}

/// Split a `-vf` chain into its filters (top level commas; no filter Reel builds quotes a comma
/// except burned-in subtitle file names, which are escaped with `\,`).
pub(crate) fn split_chain(chain: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut esc = false;
    for c in chain.chars() {
        if esc {
            cur.push(c);
            esc = false;
        } else if c == '\\' {
            cur.push(c);
            esc = true;
        } else if c == ',' {
            out.push(std::mem::take(&mut cur));
        } else {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Mark the step whose filter the error text names (`[Parsed_zscale_0] …`).
pub(crate) fn mark_failed(steps: &mut [PipelineStep], error: &str) {
    let Some(i) = error.find("[Parsed_") else {
        return;
    };
    let rest = &error[i + "[Parsed_".len()..];
    let Some(end) = rest.find(']') else { return };
    let tag = &rest[..end]; // e.g. `zscale_0`, `tonemap_vaapi_0`
    let name = tag.rsplit_once('_').map_or(tag, |(n, _)| n);
    if let Some(s) = steps
        .iter_mut()
        .find(|s| s.filters.iter().any(|f| f == name))
    {
        s.failed = true;
    }
}

/// Human name of a failed hardware step ([`crate::hwaccel`] names).
pub fn failed_step_label(step: &str) -> String {
    match step {
        crate::hwaccel::VAAPI_LOW_POWER => "low-power encoder".into(),
        crate::hwaccel::VAAPI_TONEMAP => "VAAPI tone-map".into(),
        crate::hwaccel::OPENCL_TONEMAP => "OpenCL tone-map".into(),
        crate::hwaccel::VAAPI_HW_DECODE
        | crate::hwaccel::QSV_HW_DECODE
        | crate::hwaccel::CUDA_HW_DECODE => "GPU decode and GPU filters".into(),
        other => format!("the {other} backend"),
    }
}

// ───────────────────────── source ─────────────────────────

/// The decision's streams, described for the panel.
pub(crate) fn describe_stream(
    codec: Option<&str>,
    channels: Option<i64>,
    language: Option<&str>,
    external: bool,
) -> String {
    let mut parts: Vec<String> = Vec::new();
    parts.push(codec.unwrap_or("?").to_string());
    if let Some(c) = channels {
        parts.push(format!("{c} ch"));
    }
    if let Some(l) = language.filter(|l| !l.is_empty()) {
        parts.push(l.to_string());
    }
    if external {
        parts.push("external".into());
    }
    parts.join(" · ")
}

/// Fill `v` from ffprobe's JSON (`-show_streams -show_frames` of one video stream and frame).
pub(crate) fn apply_probe(v: &mut SourceVideo, json: &serde_json::Value) {
    let s = &json["streams"][0];
    let text = |key: &str| -> Option<String> {
        s[key]
            .as_str()
            .filter(|x| !x.is_empty() && *x != "unknown")
            .map(str::to_string)
    };
    let int = |key: &str| s[key].as_i64().filter(|x| *x > 0);
    v.probed = true;
    v.coded_width = int("coded_width");
    v.coded_height = int("coded_height");
    v.pix_fmt = text("pix_fmt");
    v.primaries = text("color_primaries");
    v.transfer = text("color_transfer");
    v.matrix = text("color_space");
    v.range = text("color_range");
    if v.profile.is_none() {
        v.profile = text("profile");
    }
    v.fps = s["avg_frame_rate"]
        .as_str()
        .or(s["r_frame_rate"].as_str())
        .and_then(rate);
    let mut side: Vec<&serde_json::Value> = Vec::new();
    for list in [&s["side_data_list"], &json["frames"][0]["side_data_list"]] {
        if let Some(a) = list.as_array() {
            side.extend(a.iter());
        }
    }
    for d in side {
        match d["side_data_type"].as_str().unwrap_or("") {
            "Mastering display metadata" => {
                v.mastering = Some(true);
                v.mastering_peak_nits = d["max_luminance"]
                    .as_str()
                    .and_then(rate)
                    .or(d["max_luminance"].as_f64());
            }
            "Content light level metadata" => {
                v.light_level = Some(true);
                v.max_cll = d["max_content"].as_u64().map(|x| x as u32);
                v.max_fall = d["max_average"].as_u64().map(|x| x as u32);
            }
            "DOVI configuration record" => {
                v.dv_profile = d["dv_profile"].as_u64().map(|x| x as u32);
                v.dv_compat_id = d["dv_bl_signal_compatibility_id"]
                    .as_u64()
                    .map(|x| x as u32);
            }
            _ => {}
        }
    }
    if v.mastering.is_none() {
        v.mastering = Some(false);
    }
    if v.light_level.is_none() {
        v.light_level = Some(false);
    }
    v.flags = flags(v);
}

/// `24000/1001` → 23.976.
fn rate(s: &str) -> Option<f64> {
    match s.split_once('/') {
        Some((a, b)) => {
            let (a, b) = (a.parse::<f64>().ok()?, b.parse::<f64>().ok()?);
            (b > 0.0 && a > 0.0).then(|| a / b)
        }
        None => s.parse().ok().filter(|x: &f64| *x > 0.0),
    }
}

pub(crate) fn flags(v: &SourceVideo) -> Vec<String> {
    let mut f = Vec::new();
    let hdr_tags =
        matches!(v.transfer.as_deref(), Some("smpte2084" | "arib-std-b67")) || v.hdr != Hdr::None;
    if hdr_tags && v.matrix.is_none() {
        f.push("matrix_missing".into());
    }
    if hdr_tags && v.bit_depth == Some(8) {
        f.push("hdr_tags_8bit".into());
    }
    let pq = v.transfer.as_deref() == Some("smpte2084") || v.hdr == Hdr::Hdr10;
    if pq && v.mastering == Some(false) {
        f.push("no_mastering".into());
    }
    if pq && v.light_level == Some(false) {
        f.push("no_light_level".into());
    }
    if v.light_level == Some(true) && v.max_cll == Some(0) {
        f.push("light_level_zero".into());
    }
    f
}

/// ffprobe arguments for the first frame of stream `idx`.
pub(crate) fn probe_args(input: &str, idx: i64) -> Vec<String> {
    [
        "-v",
        "error",
        "-select_streams",
        &idx.to_string(),
        "-show_streams",
        "-show_frames",
        "-read_intervals",
        "%+#1",
        "-of",
        "json",
        "-protocol_whitelist",
        "file",
        input,
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

// ───────────────────────── /proc ─────────────────────────

/// `(utime + stime)` clock ticks of a process (Linux).
pub(crate) fn proc_ticks(pid: u32) -> Option<u64> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    parse_ticks(&stat)
}

fn parse_ticks(stat: &str) -> Option<u64> {
    // the command name may contain spaces: fields start after the last ')'
    let rest = &stat[stat.rfind(')')? + 1..];
    let f: Vec<&str> = rest.split_whitespace().collect();
    // after ')' : state(3) … utime is field 14, stime 15 → indexes 11, 12 here
    Some(f.get(11)?.parse::<u64>().ok()? + f.get(12)?.parse::<u64>().ok()?)
}

/// Clock ticks per second (`sysconf(_SC_CLK_TCK)`; 100 on every Linux Reel runs on).
pub(crate) const CLK_TCK: f64 = 100.0;

pub(crate) fn loadavg() -> Option<[f64; 3]> {
    let s = std::fs::read_to_string("/proc/loadavg").ok()?;
    let mut it = s.split_whitespace().map(|x| x.parse::<f64>().ok());
    Some([it.next()??, it.next()??, it.next()??])
}

/// Debug data of a session's start, for the INFO log line and the first event.
pub(crate) fn start_summary(d: &PlaybackDecision, pipeline: &[PipelineStep]) -> String {
    let mode = match d.mode {
        PlaybackMode::DirectPlay => "direct play",
        PlaybackMode::Remux => "remux",
        PlaybackMode::AudioTranscode => "audio transcode",
        PlaybackMode::Transcode => "transcode",
    };
    if pipeline.is_empty() {
        return mode.to_string();
    }
    format!("{mode} · {}", pipeline_text(pipeline))
}

/// `GPU decode → GPU tonemap_vaapi at 1920×804 → …`
pub fn pipeline_text(steps: &[PipelineStep]) -> String {
    steps
        .iter()
        .map(|s| {
            let dev = match s.device {
                StepDevice::Gpu => "GPU",
                StepDevice::Cpu => "CPU",
            };
            match &s.detail {
                Some(d) => format!("{dev} {} {d}", s.name),
                None => format!("{dev} {}", s.name),
            }
        })
        .collect::<Vec<_>>()
        .join(" → ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chain(s: &str) -> Vec<String> {
        split_chain(s)
    }

    #[test]
    fn progress_speed_over_window() {
        let t0 = Instant::now();
        let mut p = Progress::default();
        // 0.5× real time: 0.25 s of media every 0.5 s, for 12 s
        for i in 0..=24 {
            let at = t0 + Duration::from_millis(500 * i);
            p.line(&format!("out_time_us={}", 250_000 * i), at);
            p.line("fps=12.00", at);
            p.line("progress=continue", at);
        }
        let now = t0 + Duration::from_secs(12);
        let s = p.speed(now, SPEED_WINDOW).unwrap();
        assert!((s - 0.5).abs() < 0.01, "{s}");
        assert_eq!(p.fps(), Some(12.0));
        // ffmpeg stops reporting (stuck on the GPU): the speed falls with time
        let later = now + Duration::from_secs(10);
        assert!(p.speed(later, SPEED_WINDOW).unwrap() < 0.05);
        // too little history
        let mut q = Progress::default();
        q.line("out_time_us=1000000", t0);
        q.line("progress=continue", t0);
        assert_eq!(q.speed(t0 + Duration::from_millis(500), SPEED_WINDOW), None);
        // N/A before the first frame is ignored
        q.line("out_time_us=N/A", t0);
        q.line("progress=continue", t0);
        assert_eq!(q.samples.len(), 1);
    }

    #[test]
    fn vaapi_tonemap_pipeline() {
        let steps = filter_steps(
            &chain(
                "tonemap_vaapi=format=nv12:p=bt709:t=bt709:m=bt709,scale_vaapi=w=1920:h=804:format=nv12",
            ),
            Some((1920, 804)),
        );
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].kind, StepKind::Tonemap);
        assert_eq!(steps[0].device, StepDevice::Gpu);
        assert_eq!(steps[0].name, "tonemap_vaapi");
        assert_eq!(steps[0].detail.as_deref(), Some("at 1920×804"));
        assert_eq!(steps[1].kind, StepKind::Scale);
        assert_eq!(steps[1].detail.as_deref(), Some("1920×804"));
    }

    #[test]
    fn software_tonemap_is_one_step_and_scale_shows_the_size_change() {
        let sw = "zscale=tin=smpte2084:pin=bt2020:min=bt2020nc:t=linear:npl=100:p=bt2020,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";
        let mut f = chain(sw);
        f.extend(chain(
            "format=nv12,hwupload,scale_vaapi=w=854:h=480:format=nv12",
        ));
        let steps = filter_steps(&f, Some((1920, 1080)));
        let kinds: Vec<_> = steps.iter().map(|s| (s.kind, s.device)).collect();
        assert_eq!(
            kinds,
            vec![
                (StepKind::Tonemap, StepDevice::Cpu),
                (StepKind::Upload, StepDevice::Gpu),
                (StepKind::Scale, StepDevice::Gpu)
            ]
        );
        assert_eq!(steps[0].name, "zscale + tonemap (hable)");
        assert_eq!(steps[0].detail.as_deref(), Some("at 1920×1080"));
        assert_eq!(steps[2].detail.as_deref(), Some("1920×1080 → 854×480"));
        // the error names zscale: the tone-map step failed
        let mut steps = steps;
        mark_failed(
            &mut steps,
            "[Parsed_zscale_0] code 3074: no path between colorspaces | Error while filtering",
        );
        assert!(steps[0].failed && !steps[1].failed && !steps[2].failed);
    }

    #[test]
    fn aligned_vaapi_tonemap_and_new_filters() {
        // #448-style chain: scale to an aligned size first, tone-map there, then the exact size
        let steps = filter_steps(
            &chain(
                "scale_vaapi=w=1920:h=800:format=p010,tonemap_vaapi=format=nv12,scale_vaapi=w=1920:h=804:format=nv12",
            ),
            Some((1920, 804)),
        );
        assert_eq!(steps.len(), 3);
        assert_eq!(steps[1].detail.as_deref(), Some("at 1920×800"));
        // #449-style OpenCL tone-map: a GPU tone-map step between two maps
        let steps = filter_steps(
            &chain(
                "hwmap=derive_device=opencl,tonemap_opencl=tonemap=hable:format=nv12,hwmap=derive_device=vaapi:reverse=1,scale_vaapi=w=1280:h=720",
            ),
            Some((1920, 1080)),
        );
        assert_eq!(steps[1].kind, StepKind::Tonemap);
        assert_eq!(steps[1].device, StepDevice::Gpu);
        assert_eq!(steps[1].name, "tonemap_opencl");
        // unknown filters still show, by name
        let steps = filter_steps(&chain("yadif,scale=1280:720"), None);
        assert_eq!(steps[0].kind, StepKind::Filter);
        assert_eq!(steps[1].detail.as_deref(), Some("1280×720"));
    }

    #[test]
    fn split_keeps_escaped_commas() {
        assert_eq!(
            split_chain(r"subtitles=filename=a\,b.ass:si=0,scale=1:2"),
            vec![r"subtitles=filename=a\,b.ass:si=0", "scale=1:2"]
        );
    }

    #[test]
    fn probe_json_fills_colour_and_flags() {
        // Midnight Mass (#410): 8-bit H.264 tagged PQ with no matrix and no HDR metadata
        let j: serde_json::Value = serde_json::json!({
            "streams": [{"codec_name":"h264","coded_width":1920,"coded_height":960,"pix_fmt":"yuv420p",
              "color_range":"tv","color_space":"unknown","color_transfer":"smpte2084","color_primaries":"bt2020",
              "avg_frame_rate":"24/1"}],
            "frames": [{"side_data_list": []}]
        });
        let mut v = SourceVideo {
            bit_depth: Some(8),
            hdr: Hdr::Hdr10,
            ..Default::default()
        };
        apply_probe(&mut v, &j);
        assert_eq!(v.matrix, None);
        assert_eq!(v.coded_height, Some(960));
        assert_eq!(v.fps, Some(24.0));
        assert_eq!(
            v.flags,
            vec![
                "matrix_missing",
                "hdr_tags_8bit",
                "no_mastering",
                "no_light_level"
            ]
        );
        // The Nice Guys (#447): DV 8.1 with mastering data and MaxCLL 0
        let j = serde_json::json!({
            "streams": [{"color_space":"bt2020nc","color_transfer":"smpte2084","color_primaries":"bt2020",
              "avg_frame_rate":"24000/1001",
              "side_data_list":[{"side_data_type":"DOVI configuration record","dv_profile":8,"dv_bl_signal_compatibility_id":1}]}],
            "frames": [{"side_data_list": [
              {"side_data_type":"Mastering display metadata","max_luminance":"10000000/10000"},
              {"side_data_type":"Content light level metadata","max_content":0,"max_average":0}]}]
        });
        let mut v = SourceVideo {
            bit_depth: Some(10),
            hdr: Hdr::Dv,
            ..Default::default()
        };
        apply_probe(&mut v, &j);
        assert_eq!(v.dv_profile, Some(8));
        assert_eq!(v.dv_compat_id, Some(1));
        assert_eq!(v.mastering_peak_nits, Some(1000.0));
        assert_eq!(v.flags, vec!["light_level_zero"]);
        assert!((v.fps.unwrap() - 23.976).abs() < 0.001);
    }

    #[test]
    fn proc_stat_ticks() {
        let stat =
            "1234 (ff mpeg) S 1 1234 1234 0 -1 4194304 100 0 0 0 250 50 0 0 20 0 1 0 100 0 0";
        assert_eq!(parse_ticks(stat), Some(300));
    }

    #[test]
    fn event_ring_is_bounded() {
        let e = Events::default();
        for i in 0..(MAX_EVENTS + 5) {
            e.push(EventLevel::Info, "start", None, format!("{i}"));
        }
        let all = e.all();
        assert_eq!(all.len(), MAX_EVENTS);
        assert_eq!(all[0].message, "5");
    }
}
