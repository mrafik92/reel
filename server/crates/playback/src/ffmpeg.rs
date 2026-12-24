//! Pure ffmpeg command-line builder for HLS fMP4 output.

use crate::decision::{AudioAction, PlaybackDecision, VideoAction};
use crate::hwaccel::HwAccel;
use crate::model::Hdr;
use std::path::Path;

/// File names inside a session directory.
pub const INIT_NAME: &str = "init.mp4";
pub const SEGMENT_PATTERN: &str = "seg_%05d.m4s";
/// Copy-mode output: one file per source GOP, concatenated into playlist segments by the session.
pub const GOP_PATTERN: &str = "gop_%05d.m4s";
/// mov muxer options for HLS fMP4 segments: absolute timestamps after restarts, no edit lists
/// (they differ per run and shift the timeline), negative CTS offsets instead.
pub const HLS_SEGMENT_OPTIONS: &str = "movflags=+frag_discont+negative_cts_offsets:use_editlist=0";
pub const FFMPEG_PLAYLIST: &str = "ffmpeg.m3u8";

pub fn segment_name(n: u32) -> String {
    format!("seg_{n:05}.m4s")
}

pub fn gop_name(n: u32) -> String {
    format!("gop_{n:05}.m4s")
}

/// Parse `gop_00012.m4s` → 12.
pub fn parse_gop_name(name: &str) -> Option<u32> {
    name.strip_prefix("gop_")?
        .strip_suffix(".m4s")?
        .parse()
        .ok()
}

/// Parse `seg_00012.m4s` → 12.
pub fn parse_segment_name(name: &str) -> Option<u32> {
    name.strip_prefix("seg_")?
        .strip_suffix(".m4s")?
        .parse()
        .ok()
}

#[derive(Debug, Clone, PartialEq)]
pub struct BurnIn {
    /// Ordinal among the *subtitle* streams of the input (for `0:s:N` / `si=N`).
    pub ordinal: u32,
    pub image: bool,
    /// External text subtitle file to burn instead of an embedded stream.
    pub external_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct BuildParams<'a> {
    pub input: &'a str,
    pub decision: &'a PlaybackDecision,
    pub hwaccel: &'a HwAccel,
    /// Source video codec (normalised); used for `-tag:v hvc1` on HEVC copy.
    pub source_video_codec: Option<&'a str>,
    pub source_hdr: Hdr,
    /// Source video bit depth from the probe; picks the tone-map input matrix (see [`sw_tonemap`]).
    pub source_bit_depth: Option<i64>,
    pub burn_in: Option<BurnIn>,
    /// Decode in software even where the backend could decode in hardware; frames are uploaded
    /// for the hardware filters and encoder. Set after a hardware decode failed (#316).
    pub sw_decode: bool,
    /// Don't tone-map with `tonemap_vaapi`: it failed on this file, whose frames carry no mastering
    /// metadata (#449). OpenCL tone-maps instead, else the CPU (see [`tonemapper`]).
    pub skip_vaapi_tonemap: bool,
    pub start_segment: u32,
    pub segment_secs: u32,
    pub out_dir: &'a Path,
}

/// User-Agent for remote (provider) inputs.
pub const REMOTE_UA: &str = "VLC/3.0.20 LibVLC/3.0.20";

/// Is the input a network URL (remote VOD) rather than a local file?
pub fn is_remote(input: &str) -> bool {
    input.starts_with("http://") || input.starts_with("https://")
}

fn backslash_escape(s: &str, special: &[char]) -> String {
    let mut o = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        if special.contains(&c) {
            o.push('\\');
        }
        o.push(c);
    }
    o
}

/// Escape a value (file name) for `filter=option=VALUE` inside a `-vf`/`-lavfi` graph.
///
/// ffmpeg parses twice (see "Quoting and escaping" in ffmpeg-utils): first the filter's option
/// string, where `\`, `'` and `:` are special, then the filtergraph description, where `\`, `'`,
/// `[`, `]`, `,` and `;` are special. The value is escaped for the first level, then the result for
/// the second.
pub fn escape_filter_value(s: &str) -> String {
    let level1 = backslash_escape(s, &['\\', '\'', ':']);
    backslash_escape(&level1, &['\\', '\'', '[', ']', ',', ';'])
}

/// `-protocol_whitelist` for an input: local files only, or plain http to the loopback upstream
/// proxy (never https/tls/crypto/concat/subfile/data…).
pub fn protocol_whitelist(remote: bool) -> &'static str {
    if remote { "http,tcp" } else { "file" }
}

/// Is the source Dolby Vision profile 5 re-encoded without its RPU (#410)? Such files are 8-bit,
/// tagged PQ like HDR10 but with no matrix, and their samples are ICtCp (IPTPQc2), not BT.2020 YCbCr:
/// read as BT.2020 they come out magenta/green. HDR10 itself must be 10-bit, so an 8-bit HDR10 source
/// is taken to be one of these.
fn baked_dv5(p: &BuildParams<'_>) -> bool {
    p.source_hdr == Hdr::Hdr10 && p.source_bit_depth == Some(8)
}

/// Where an encode tone-maps HDR to SDR (#449).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tonemap {
    /// `tonemap_vaapi` on the hardware-decoded frames. Fastest, but it needs mastering display
    /// metadata on the frames.
    Vaapi,
    /// `tonemap_opencl` on the hardware-decoded frames, mapped to OpenCL and back: no metadata
    /// needed, the frames stay on the GPU.
    OpenCl,
    /// zscale + hable on the CPU: after a GPU decode and downscale, or after a software decode.
    Cpu,
}

impl Tonemap {
    /// Shown next to the encoder in the session status.
    pub fn label(self) -> &'static str {
        match self {
            Tonemap::Vaapi => "VAAPI tone-map",
            Tonemap::OpenCl => "OpenCL tone-map",
            Tonemap::Cpu => "CPU tone-map",
        }
    }
}

/// Largest picture a fallback tone-map (OpenCL or the CPU) works at; a larger output is scaled up
/// on the GPU afterwards. On the N100, `tonemap_opencl` at 2160p runs below real time (0.6–0.9×),
/// at 1080p then scaled to 2160p 1.6× (#449).
pub const FALLBACK_TONEMAP_MAX: (u32, u32) = (1920, 1080);

/// Size a fallback tone-map works at: the output size, or the largest even size inside
/// [`FALLBACK_TONEMAP_MAX`] with the same aspect.
pub fn fallback_tonemap_size(w: u32, h: u32) -> (u32, u32) {
    let (mw, mh) = FALLBACK_TONEMAP_MAX;
    if w <= mw && h <= mh {
        return (w, h);
    }
    let scale = (mw as f64 / w as f64).min(mh as f64 / h as f64);
    let even = |v: f64| ((v.round() as u32) & !1).max(2);
    (even(w as f64 * scale), even(h as f64 * scale))
}

/// Where a run tone-maps. With a hardware VAAPI decode: `tonemap_vaapi`, unless it failed on the
/// file; then OpenCL when it passed the startup test; else the CPU after a GPU downscale. With an
/// NVIDIA decode (#551): OpenCL, else the CPU after a GPU downscale. Every other backend, and a
/// software decode, tone-map on the CPU.
pub fn pick_tonemapper(hw: &HwAccel, hw_decoded: bool, skip_vaapi_tonemap: bool) -> Tonemap {
    match hw {
        _ if !hw_decoded => Tonemap::Cpu,
        HwAccel::Vaapi { .. } if !skip_vaapi_tonemap => Tonemap::Vaapi,
        HwAccel::Vaapi { .. } | HwAccel::Nvenc { .. } if hw.opencl() => Tonemap::OpenCl,
        _ => Tonemap::Cpu,
    }
}

/// Where this run tone-maps (`None`: it doesn't); see [`pick_tonemapper`].
pub fn tonemapper(p: &BuildParams<'_>) -> Option<Tonemap> {
    let VideoAction::Encode { tonemap: true, .. } = p.decision.video else {
        return None;
    };
    Some(pick_tonemapper(
        p.hwaccel,
        decodes_in_hardware(p),
        p.skip_vaapi_tonemap,
    ))
}

/// Software HDR → SDR chain. The input transfer, primaries and matrix are pinned from the probed
/// HDR kind instead of trusting the frame tags: with an untagged matrix zscale has "no path between
/// colorspaces" and every segment fails (#410). Every HDR kind Reel tone-maps is BT.2020
/// non-constant luminance (Dolby Vision only as profile 8.1), except a baked profile 5. The linear
/// output keeps BT.2020 primaries explicitly: since ffmpeg 7.1 zscale takes unset output properties
/// from the frame, and pinned BT.2020 → untagged has no path either.
fn sw_tonemap(p: &BuildParams<'_>) -> String {
    let input = match p.source_hdr {
        Hdr::Hlg => "tin=arib-std-b67:pin=bt2020:min=bt2020nc",
        _ if baked_dv5(p) => "tin=smpte2084:pin=bt2020:min=ictcp",
        _ => "tin=smpte2084:pin=bt2020:min=bt2020nc",
    };
    format!(
        "zscale={input}:t=linear:npl=100:p=bt2020,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p"
    )
}

/// Whether the input should be hardware-decoded for this backend/decision. A baked profile 5
/// source that is tone-mapped stays in software: `tonemap_vaapi` would read it as BT.2020.
fn hw_decode(p: &BuildParams<'_>, tonemap: bool) -> bool {
    let burn = p.burn_in.is_some();
    match p.hwaccel {
        HwAccel::Vaapi { .. } => !burn && !(tonemap && baked_dv5(p)),
        HwAccel::Qsv { .. } => !burn && !tonemap,
        HwAccel::Nvenc { .. } => {
            !burn
                && !(tonemap && baked_dv5(p))
                && p.hwaccel
                    .cuda_decodes(p.source_video_codec, p.source_bit_depth)
        }
        _ => false,
    }
}

/// Does this run decode the video on the GPU (`-hwaccel …`)? Only encodes do, never with burn-in
/// or [`BuildParams::sw_decode`].
pub fn decodes_in_hardware(p: &BuildParams<'_>) -> bool {
    match &p.decision.video {
        VideoAction::Encode { tonemap, .. } => !p.sw_decode && hw_decode(p, *tonemap),
        _ => false,
    }
}

/// Seconds past a keyframe at which to seek so ffmpeg lands exactly on that keyframe (ffmpeg
/// seeks ~0.13s early when the stream has B-frames, otherwise to the last keyframe <= ts).
pub const KEYFRAME_SEEK_MARGIN: f64 = 0.25;

/// Fixed-grid output (encode, or copy when no keyframe plan is available).
pub fn build_args(p: &BuildParams<'_>) -> Vec<String> {
    build_inner(p, None)
}

/// Output on a keyframe plan (`start_segment` refers to `plan` segments).
///
/// - Copy: cut at every source keyframe (`gop_%05d.m4s`, numbered by keyframe index); ffmpeg is
///   started at that segment's keyframe and the session assembles GOPs into plan segments.
/// - Encode (an aligned rung, #111): IDR frames are forced at exactly the plan's segment starts
///   and nowhere else, and a file is cut at every keyframe, so `seg_n` covers the same frames as
///   the copied variant's segment `n`.
pub fn build_args_with_plan(p: &BuildParams<'_>, plan: &crate::plan::SegmentPlan) -> Vec<String> {
    build_inner(p, Some(plan))
}

/// GOP length of an encode on a plan: large enough that the encoder never inserts a keyframe of
/// its own (only the forced ones at plan boundaries exist, and each starts a file).
pub const ALIGNED_GOP: u32 = 100_000;

/// Most bytes of the `-force_key_frames` time list (Linux caps one argument at 128 KiB). Past
/// it the rung stops forcing keyframes; the segment check then rejects the next segment and the
/// session restarts ffmpeg from there.
pub const MAX_FORCED_LIST_BYTES: usize = 100_000;

/// `-force_key_frames` list for an encode (re)started at plan segment `start`: the boundaries
/// *after* it, each 1 ms early so the frame exactly at the boundary is the one chosen.
///
/// - Never a time before the run's first frame: ffmpeg forces one keyframe for every listed time
///   already in the past (1-frame segments).
/// - Not `start` itself: the encoder's first frame is always an IDR, and ffmpeg ≤ 6's accurate
///   seek starts on the frame *covering* the seek time (79.997 s for `-ss 80` at 23.976 fps), so
///   listing the boundary would force the next frame too (measured on CT 113, ffmpeg 5.1).
pub fn forced_keyframe_list(plan: &crate::plan::SegmentPlan, start: u32) -> String {
    let mut out = String::new();
    for i in start + 1..plan.len() {
        let ms = ((plan.start(i) * 1000.0).round() as i64 - 1).max(0);
        let item = format!("{}.{:03}", ms / 1000, ms % 1000);
        if out.len() + item.len() + 1 > MAX_FORCED_LIST_BYTES {
            break;
        }
        if !out.is_empty() {
            out.push(',');
        }
        out.push_str(&item);
    }
    out
}

/// Keyframe expression for an encode without a plan (legacy callers; sessions always pass their
/// plan). Relative to the previous forced frame, so it drifts by up to a frame per segment.
const RELATIVE_GRID: &str = "expr:if(isnan(prev_forced_t),gte(t,0),gte(t,prev_forced_t+{}))";

fn build_inner(p: &BuildParams<'_>, plan: Option<&crate::plan::SegmentPlan>) -> Vec<String> {
    let mut a: Vec<String> = Vec::new();
    let mut push = |xs: &[&str]| a.extend(xs.iter().map(|s| s.to_string()));
    push(&[
        "-hide_banner",
        "-nostdin",
        "-nostats",
        "-loglevel",
        "warning",
        "-y",
    ]);

    let encode = match &p.decision.video {
        VideoAction::Encode {
            codec,
            width,
            height,
            bitrate_kbps,
            tonemap,
        } => Some((codec.as_str(), *width, *height, *bitrate_kbps, *tonemap)),
        _ => None,
    };
    // an encode on a plan (source keyframes or the fixed grid): IDR frames only at the plan's
    // boundaries, one file per segment
    let aligned = plan.filter(|_| encode.is_some());
    let hwdec = decodes_in_hardware(p);

    if encode.is_some() {
        match p.hwaccel {
            HwAccel::Vaapi { device, .. } => {
                push(&[
                    "-init_hw_device",
                    &format!("vaapi=va:{device}"),
                    "-filter_hw_device",
                    "va",
                ]);
                if hwdec {
                    push(&[
                        "-hwaccel",
                        "vaapi",
                        "-hwaccel_device",
                        "va",
                        "-hwaccel_output_format",
                        "vaapi",
                    ]);
                }
            }
            HwAccel::Qsv { device } => {
                push(&[
                    "-init_hw_device",
                    &format!("vaapi=va:{device}"),
                    "-init_hw_device",
                    "qsv=qs@va",
                    "-filter_hw_device",
                    "qs",
                ]);
                if hwdec {
                    push(&[
                        "-hwaccel",
                        "qsv",
                        "-hwaccel_device",
                        "qs",
                        "-hwaccel_output_format",
                        "qsv",
                    ]);
                }
            }
            HwAccel::Nvenc { .. } if hwdec => {
                push(&["-init_hw_device", "cuda=cu"]);
                if tonemapper(p) == Some(Tonemap::OpenCl) {
                    push(&[
                        "-init_hw_device",
                        crate::hwaccel::CUDA_OPENCL_DEVICE,
                        "-filter_hw_device",
                        "ocl",
                    ]);
                }
                // one decoder thread: ffmpeg reserves GPU surfaces per thread, which costs a 4K
                // stream 1.45 GB instead of 0.93 GB and decodes no faster (#551)
                push(&[
                    "-hwaccel",
                    "cuda",
                    "-hwaccel_device",
                    "cu",
                    "-hwaccel_output_format",
                    "cuda",
                    "-threads",
                    "1",
                ]);
            }
            _ => {}
        }
    }

    let remote = is_remote(p.input);
    if remote {
        // loopback upstream proxy: it supplies the provider URL/credentials/user agent; ffmpeg
        // only needs to survive dropped connections
        push(&[
            "-reconnect",
            "1",
            "-reconnect_streamed",
            "1",
            "-reconnect_delay_max",
            "5",
        ]);
    }
    if p.start_segment > 0 {
        let t = match (plan, aligned) {
            // encodes seek accurately (decode and drop): no margin
            (Some(_), Some(pl)) => format!("{:.3}", pl.start(p.start_segment)),
            (Some(pl), None) => format!("{:.3}", pl.start(p.start_segment) + KEYFRAME_SEEK_MARGIN),
            (None, _) => (p.start_segment * p.segment_secs).to_string(),
        };
        if matches!(p.decision.video, VideoAction::Copy) {
            // do not trim decoded audio up to the (margin-shifted) seek time: audio must start
            // at the same keyframe the copied video starts at
            push(&["-noaccurate_seek"]);
        }
        push(&["-ss", &t]);
    }
    push(&[
        "-copyts",
        "-start_at_zero",
        "-protocol_whitelist",
        protocol_whitelist(remote),
        "-i",
        p.input,
    ]);

    // ---- stream mapping + filters ----
    let mut complex: Option<String> = None;
    let mut simple_vf: Option<String> = None;
    if let Some(vi) = p.decision.video_index {
        if let Some((_, w, h, _, tm)) = encode {
            let (pre, post) = filter_chains(p, hwdec, w, h, tm);
            match &p.burn_in {
                Some(b) if b.image => {
                    let pre = if pre.is_empty() {
                        "null".to_string()
                    } else {
                        pre.join(",")
                    };
                    let post = if post.is_empty() {
                        "null".to_string()
                    } else {
                        post.join(",")
                    };
                    complex = Some(format!(
                        "[0:{vi}]{pre}[v0];[v0][0:s:{}]overlay=eof_action=pass[v1];[v1]{post}[vout]",
                        b.ordinal
                    ));
                }
                Some(b) => {
                    let mut chain = pre;
                    let file = b.external_path.as_deref().unwrap_or(p.input);
                    let mut sub = format!("subtitles=filename={}", escape_filter_value(file));
                    if b.external_path.is_none() {
                        sub.push_str(&format!(":si={}", b.ordinal));
                    }
                    chain.push(sub);
                    chain.extend(post);
                    simple_vf = Some(chain.join(","));
                }
                None => {
                    let mut chain = pre;
                    chain.extend(post);
                    simple_vf = Some(chain.join(","));
                }
            }
        }
        if complex.is_some() {
            push(&[
                "-filter_complex",
                complex.as_deref().unwrap_or_default(),
                "-map",
                "[vout]",
            ]);
        } else {
            push(&["-map", &format!("0:{vi}")]);
        }
    }
    if let Some(ai) = p.decision.audio_index {
        push(&["-map", &format!("0:{ai}")]);
    }
    push(&["-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1"]);

    // ---- video codec ----
    match (&p.decision.video, encode) {
        (VideoAction::Copy, _) => {
            push(&["-c:v", "copy"]);
            if p.source_video_codec == Some("hevc") {
                push(&["-tag:v", "hvc1"]);
            }
        }
        (_, Some((codec, _, _, br, _))) => {
            if let Some(vf) = &simple_vf {
                push(&["-vf", vf]);
            }
            let enc = p.hwaccel.video_encoder(codec);
            push(&["-c:v", enc]);
            if enc.starts_with("hevc") {
                // same sample entry as copied HEVC: hls.js only switches between variants whose
                // codec fourCC matches (#111)
                push(&["-tag:v", "hvc1"]);
            }
            // fixed-function encoder when it passed the startup probe (#113)
            if p.hwaccel.low_power().for_codec(codec) {
                push(&["-low_power", "1"]);
            }
            // H.264 profile only; the HEVC encoders pick Main/Main10 from the input
            let profile: &[&str] = if enc.starts_with("hevc") {
                &[]
            } else {
                &["-profile:v", "high"]
            };
            match p.hwaccel {
                HwAccel::Software => push(&[
                    "-preset",
                    "veryfast",
                    "-profile:v",
                    "high",
                    "-sc_threshold",
                    "0",
                ]),
                HwAccel::Nvenc { .. } => {
                    // without it NVENC codes a forced keyframe as a plain I-frame, the HLS muxer
                    // never cuts there and only the first segment appears (#551)
                    push(&["-preset", "p4", "-forced-idr", "1"]);
                    push(profile);
                }
                HwAccel::VideoToolbox => {
                    push(profile);
                    push(&["-realtime", "0"]);
                }
                HwAccel::Vaapi { .. } => {
                    push(profile);
                    push(&["-rc_mode", "VBR"]);
                }
                HwAccel::Qsv { .. } => {
                    push(profile);
                    push(&["-preset", "veryfast"]);
                }
            }
            push(&[
                "-b:v",
                &format!("{br}k"),
                "-maxrate",
                &format!("{}k", br + br / 5),
                "-bufsize",
                &format!("{}k", br * 2),
            ]);
            if aligned.is_some() {
                push(&["-g", &ALIGNED_GOP.to_string()]);
            }
            // the list is absolute (source timestamps, also after `-ss` with `-copyts`), so every
            // run and every variant lands on the same frames; an expression's `t` counts from the
            // run's first frame instead
            match aligned {
                Some(pl) => {
                    // empty when the run starts on the last segment: its first frame is the IDR
                    let list = forced_keyframe_list(pl, p.start_segment);
                    if !list.is_empty() {
                        push(&["-force_key_frames", &list]);
                    }
                }
                None => push(&[
                    "-force_key_frames",
                    &RELATIVE_GRID.replace("{}", &p.segment_secs.to_string()),
                ]),
            }
        }
        _ => {}
    }

    // ---- audio codec ----
    match &p.decision.audio {
        AudioAction::Copy => push(&["-c:a", "copy"]),
        AudioAction::Encode {
            codec,
            channels,
            bitrate_kbps,
        } => {
            push(&[
                "-c:a",
                codec,
                "-b:a",
                &format!("{bitrate_kbps}k"),
                "-ac",
                &channels.to_string(),
            ]);
        }
        AudioAction::None => {}
    }

    // ---- HLS fMP4 output ----
    let dir = p.out_dir;
    let (hls_time, pattern, start_number) = match plan {
        // cut at every (forced) keyframe: one file per plan segment
        // (the muxer's own `hls_time` grid counts from the run's first frame, which an accurate
        // seek puts up to a frame after the boundary: it would skip absolute keyframes)
        Some(_) if aligned.is_some() => ("0.001".to_string(), SEGMENT_PATTERN, p.start_segment),
        // cut at every keyframe; the session concatenates GOP files per plan segment
        Some(pl) => (
            "0.001".to_string(),
            GOP_PATTERN,
            pl.first_gop(p.start_segment),
        ),
        None => (p.segment_secs.to_string(), SEGMENT_PATTERN, p.start_segment),
    };
    let seg = dir.join(pattern);
    push(&[
        "-f",
        "hls",
        "-hls_time",
        &hls_time,
        "-hls_playlist_type",
        "event",
        "-hls_list_size",
        "0",
        "-hls_segment_type",
        "fmp4",
        "-hls_fmp4_init_filename",
        INIT_NAME,
        "-hls_segment_filename",
        &seg.to_string_lossy(),
        "-hls_flags",
        "independent_segments+temp_file",
        // keep absolute timestamps (tfdt) when ffmpeg is restarted mid-file
        "-hls_segment_options",
        HLS_SEGMENT_OPTIONS,
        "-start_number",
        &start_number.to_string(),
    ]);
    a.push(dir.join(FFMPEG_PLAYLIST).to_string_lossy().into_owned());
    a
}

/// The video filters a run applies, in order, one filter per item (the burn-in step as a bare
/// `subtitles` / `overlay`). Empty when the video is copied.
pub fn video_filters(p: &BuildParams<'_>) -> Vec<String> {
    let VideoAction::Encode {
        width,
        height,
        tonemap,
        ..
    } = &p.decision.video
    else {
        return Vec::new();
    };
    let (pre, post) = filter_chains(p, decodes_in_hardware(p), *width, *height, *tonemap);
    let mut out: Vec<String> = pre
        .iter()
        .flat_map(|c| crate::debug::split_chain(c))
        .collect();
    if let Some(b) = &p.burn_in {
        out.push(if b.image { "overlay" } else { "subtitles" }.to_string());
    }
    out.extend(post.iter().flat_map(|c| crate::debug::split_chain(c)));
    out
}

/// What a run does, step by step, for the Stream info panel (#450): decode, the filters read off
/// [`video_filters`] (so a new filter in [`filter_chains`] shows up by itself), encode, and the
/// audio when it is re-encoded. `src` is the source picture size.
pub fn describe_pipeline(
    p: &BuildParams<'_>,
    src: Option<(u32, u32)>,
) -> Vec<crate::debug::PipelineStep> {
    use crate::debug::{PipelineStep, StepDevice, StepKind};
    let step = |kind, device, name: String, detail: Option<String>| PipelineStep {
        kind,
        device,
        name,
        detail,
        filters: Vec::new(),
        fallback: false,
        failed: false,
    };
    let mut out = Vec::new();
    match &p.decision.video {
        VideoAction::Encode {
            codec,
            bitrate_kbps,
            width,
            height,
            ..
        } => {
            let src_codec = p.source_video_codec.unwrap_or("video");
            let depth = p
                .source_bit_depth
                .map_or(String::new(), |b| format!(" {b}-bit"));
            if decodes_in_hardware(p) {
                out.push(step(
                    StepKind::Decode,
                    StepDevice::Gpu,
                    match p.hwaccel {
                        HwAccel::Nvenc { .. } => "nvdec".to_string(),
                        hw => hw.name().to_string(),
                    },
                    Some(format!("{src_codec}{depth}")),
                ));
            } else {
                out.push(step(
                    StepKind::Decode,
                    StepDevice::Cpu,
                    src_codec.to_string(),
                    Some(format!("{src_codec}{depth}")),
                ));
            }
            out.extend(crate::debug::filter_steps(&video_filters(p), src));
            let lp = p.hwaccel.low_power().for_codec(codec);
            let mut detail = vec![format!("{width}×{height}"), format!("{bitrate_kbps} kbps")];
            if lp {
                detail.insert(0, "low power".into());
            }
            out.push(step(
                StepKind::Encode,
                if *p.hwaccel == HwAccel::Software {
                    StepDevice::Cpu
                } else {
                    StepDevice::Gpu
                },
                p.hwaccel.video_encoder(codec).to_string(),
                Some(detail.join(" · ")),
            ));
        }
        VideoAction::Copy => out.push(step(
            StepKind::Copy,
            StepDevice::Cpu,
            "video copied".into(),
            Some(format!(
                "{} · no re-encode",
                p.source_video_codec.unwrap_or("video")
            )),
        )),
        _ => {}
    }
    if let AudioAction::Encode {
        codec,
        channels,
        bitrate_kbps,
    } = &p.decision.audio
    {
        out.push(step(
            StepKind::Encode,
            StepDevice::Cpu,
            format!("{codec} (audio)"),
            Some(format!("{channels} ch · {bitrate_kbps} kbps")),
        ));
    }
    out
}

/// GPU tone-map to a `w`×`h` SDR picture. The iHD driver's HDR tone-mapping crawls (~1 fps, waiting
/// on the GPU) when the surface height isn't a multiple of 8, as with 1920×804 or 3840×1604 films
/// (#447). So the decoded frame is first scaled, still 10-bit, to the output size with both sides
/// rounded down to a multiple of 8, tone-mapped there (also cheaper than at the source size), and
/// only scaled to the exact output size afterwards when that differs.
fn vaapi_tonemap(w: u32, h: u32) -> Vec<String> {
    let align = |v: u32| (v / 8 * 8).max(8);
    let (tw, th) = (align(w), align(h));
    let mut chain = vec![
        format!("scale_vaapi=w={tw}:h={th}:format=p010"),
        "tonemap_vaapi=format=nv12:p=bt709:t=bt709:m=bt709".to_string(),
    ];
    if (tw, th) != (w, h) {
        chain.push(format!("scale_vaapi=w={w}:h={h}:format=nv12"));
    }
    chain
}

/// OpenCL tone-map to a `w`×`h` SDR picture, all on the GPU (#449): scaled (still 10-bit) to the
/// output size, at most [`FALLBACK_TONEMAP_MAX`], mapped to OpenCL for `tonemap_opencl`, mapped back
/// to VAAPI for the encoder, and scaled up to the output size only when that is larger. Unlike
/// `tonemap_vaapi` (#447), it runs at full speed at sizes that aren't multiples of 8 (1920×804:
/// 3.2× on the N100).
fn opencl_tonemap(w: u32, h: u32) -> Vec<String> {
    let (tw, th) = fallback_tonemap_size(w, h);
    let mut chain = vec![format!("scale_vaapi=w={tw}:h={th}:format=p010")];
    chain.extend(crate::hwaccel::opencl_tonemap_chain());
    if (tw, th) != (w, h) {
        chain.push(format!("scale_vaapi=w={w}:h={h}:format=nv12"));
    }
    chain
}

/// Returns (pre-overlay chain, post chain). For text burn-in the subtitles filter sits between them.
fn filter_chains(
    p: &BuildParams<'_>,
    hwdec: bool,
    w: u32,
    h: u32,
    tonemap: bool,
) -> (Vec<String>, Vec<String>) {
    let mut pre: Vec<String> = Vec::new();
    let mut post: Vec<String> = Vec::new();
    match p.hwaccel {
        HwAccel::Vaapi { .. } if hwdec => match tonemapper(p).filter(|_| tonemap) {
            Some(Tonemap::OpenCl) => pre.extend(opencl_tonemap(w, h)),
            Some(Tonemap::Cpu) => {
                // the GPU decodes and downscales; only the output-size picture goes through the CPU
                let (tw, th) = fallback_tonemap_size(w, h);
                pre.push(format!("scale_vaapi=w={tw}:h={th}:format=p010"));
                pre.push("hwdownload".into());
                pre.push("format=p010le".into());
                pre.push(sw_tonemap(p));
                pre.push("format=nv12".into());
                pre.push("hwupload".into());
                if (tw, th) != (w, h) {
                    pre.push(format!("scale_vaapi=w={w}:h={h}:format=nv12"));
                }
            }
            Some(Tonemap::Vaapi) => pre.extend(vaapi_tonemap(w, h)),
            None => pre.push(format!("scale_vaapi=w={w}:h={h}:format=nv12")),
        },
        HwAccel::Qsv { .. } if hwdec => {
            pre.push(format!("scale_qsv=w={w}:h={h}:format=nv12"));
        }
        // NVIDIA (#551): decoded and scaled on the card. ffmpeg can't share CUDA frames with OpenCL, so
        // the output-size picture passes through system memory around the tone-map; NVENC takes it
        // from there.
        HwAccel::Nvenc { .. } if hwdec => match tonemapper(p).filter(|_| tonemap) {
            None => pre.push(format!("scale_cuda=w={w}:h={h}:format=nv12")),
            Some(t) => {
                pre.push(format!("scale_cuda=w={w}:h={h}:format=p010le"));
                pre.push("hwdownload".into());
                pre.push("format=p010le".into());
                if t == Tonemap::OpenCl {
                    let transfer = match p.source_hdr {
                        Hdr::Hlg => "arib-std-b67",
                        _ => "smpte2084",
                    };
                    pre.extend(crate::hwaccel::cuda_opencl_tonemap_chain(transfer));
                } else {
                    pre.push(sw_tonemap(p));
                }
            }
        },
        // CPU decode with a CPU tone-map: scaled first, because tone-mapping a 4K picture on the CPU
        // is slower than real time (0.7× against 1.9×, #551). Burned-in subtitles are drawn at the
        // source size, so they keep the order below.
        HwAccel::Nvenc { .. } if tonemap && p.burn_in.is_none() => {
            pre.push(format!("scale={w}:{h}"));
            pre.push(sw_tonemap(p));
        }
        HwAccel::Vaapi { .. } => {
            if tonemap {
                pre.push(sw_tonemap(p));
            }
            post.push("format=nv12".into());
            post.push("hwupload".into());
            post.push(format!("scale_vaapi=w={w}:h={h}:format=nv12"));
        }
        HwAccel::Qsv { .. } => {
            if tonemap {
                pre.push(sw_tonemap(p));
            }
            post.push("format=nv12".into());
            post.push("hwupload=extra_hw_frames=64".into());
            post.push(format!("scale_qsv=w={w}:h={h}"));
        }
        _ => {
            if tonemap {
                pre.push(sw_tonemap(p));
            }
            post.push(format!("scale={w}:{h}"));
            post.push("format=yuv420p".into());
        }
    }
    (pre, post)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::decision::{PlaybackMode, SubtitleAction};

    fn dec(video: VideoAction, audio: AudioAction) -> PlaybackDecision {
        PlaybackDecision {
            mode: PlaybackMode::Transcode,
            video,
            audio,
            subtitle: SubtitleAction::None,
            reasons: vec![],
            video_index: Some(0),
            audio_index: Some(1),
            subtitle_index: None,
        }
    }

    fn enc(tonemap: bool) -> VideoAction {
        VideoAction::Encode {
            codec: "h264".into(),
            width: 1280,
            height: 720,
            bitrate_kbps: 4000,
            tonemap,
        }
    }

    fn aac() -> AudioAction {
        AudioAction::Encode {
            codec: "aac".into(),
            channels: 2,
            bitrate_kbps: 160,
        }
    }

    fn params<'a>(d: &'a PlaybackDecision, hw: &'a HwAccel, start: u32) -> BuildParams<'a> {
        BuildParams {
            input: "/m/a b.mkv",
            decision: d,
            hwaccel: hw,
            source_video_codec: Some("h264"),
            source_hdr: Hdr::None,
            source_bit_depth: None,
            burn_in: None,
            sw_decode: false,
            skip_vaapi_tonemap: false,
            start_segment: start,
            segment_secs: 4,
            out_dir: Path::new("/tmp/o"),
        }
    }

    const HLS_TAIL: &str = "-f hls -hls_time 4 -hls_playlist_type event -hls_list_size 0 -hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4 -hls_segment_filename /tmp/o/seg_%05d.m4s -hls_flags independent_segments+temp_file -hls_segment_options movflags=+frag_discont+negative_cts_offsets:use_editlist=0";
    const HEAD: &str = "-hide_banner -nostdin -nostats -loglevel warning -y";
    const KF: &str =
        "-force_key_frames expr:if(isnan(prev_forced_t),gte(t,0),gte(t,prev_forced_t+4))";

    fn s(args: Vec<String>) -> String {
        args.join(" ")
    }

    #[test]
    fn remux_copy_copy() {
        let d = dec(VideoAction::Copy, AudioAction::Copy);
        let got = s(build_args(&params(&d, &HwAccel::Software, 0)));
        assert_eq!(
            got,
            format!(
                "{HEAD} -copyts -start_at_zero -protocol_whitelist file -i /m/a b.mkv -map 0:0 -map 0:1 -sn -dn -map_metadata -1 -map_chapters -1 -c:v copy -c:a copy {HLS_TAIL} -start_number 0 /tmp/o/ffmpeg.m3u8"
            )
        );
    }

    #[test]
    fn hevc_copy_gets_hvc1_tag() {
        let d = dec(VideoAction::Copy, AudioAction::Copy);
        let mut p = params(&d, &HwAccel::Software, 0);
        p.source_video_codec = Some("hevc");
        assert!(s(build_args(&p)).contains("-c:v copy -tag:v hvc1"));
    }

    #[test]
    fn seek_start_number_and_ss_before_input() {
        let d = dec(VideoAction::Copy, aac());
        let got = s(build_args(&params(&d, &HwAccel::Software, 2)));
        assert!(
            got.contains("-ss 8 -copyts -start_at_zero -protocol_whitelist file -i /m/a b.mkv")
        );
        assert!(got.contains("-start_number 2 /tmp/o/ffmpeg.m3u8"));
        assert!(got.contains("-c:a aac -b:a 160k -ac 2"));
    }

    #[test]
    fn software_transcode() {
        let d = dec(enc(false), aac());
        let got = s(build_args(&params(&d, &HwAccel::Software, 0)));
        assert_eq!(
            got,
            format!(
                "{HEAD} -copyts -start_at_zero -protocol_whitelist file -i /m/a b.mkv -map 0:0 -map 0:1 -sn -dn -map_metadata -1 -map_chapters -1 -vf scale=1280:720,format=yuv420p -c:v libx264 -preset veryfast -profile:v high -sc_threshold 0 -b:v 4000k -maxrate 4800k -bufsize 8000k {KF} -c:a aac -b:a 160k -ac 2 {HLS_TAIL} -start_number 0 /tmp/o/ffmpeg.m3u8"
            )
        );
    }

    const TONEMAP_TAIL: &str = "t=linear:npl=100:p=bt2020,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";

    #[test]
    fn software_tonemap_chain() {
        let d = dec(enc(true), aac());
        let mut p = params(&d, &HwAccel::Software, 0);
        p.source_hdr = Hdr::Hdr10;
        p.source_bit_depth = Some(10);
        let got = s(build_args(&p));
        assert!(got.contains(&format!("-vf zscale=tin=smpte2084:pin=bt2020:min=bt2020nc:{TONEMAP_TAIL},scale=1280:720,format=yuv420p")), "{got}");
    }

    #[test]
    fn tonemap_input_is_pinned_from_the_hdr_kind() {
        // #410: an untagged matrix must not fail the chain, so the input is never left to the tags
        let d = dec(enc(true), aac());
        let cases = [
            (
                Hdr::Hlg,
                Some(10),
                "tin=arib-std-b67:pin=bt2020:min=bt2020nc",
            ),
            (Hdr::Dv, Some(10), "tin=smpte2084:pin=bt2020:min=bt2020nc"),
            (Hdr::Hdr10, None, "tin=smpte2084:pin=bt2020:min=bt2020nc"),
            (
                Hdr::Hlg,
                Some(8),
                "tin=arib-std-b67:pin=bt2020:min=bt2020nc",
            ),
            // 8-bit "HDR10" is Dolby Vision profile 5 re-encoded without its RPU: ICtCp samples
            (Hdr::Hdr10, Some(8), "tin=smpte2084:pin=bt2020:min=ictcp"),
        ];
        for (hdr, depth, input) in cases {
            let mut p = params(&d, &HwAccel::Software, 0);
            p.source_hdr = hdr;
            p.source_bit_depth = depth;
            let got = s(build_args(&p));
            assert!(
                got.contains(&format!("-vf zscale={input}:{TONEMAP_TAIL},")),
                "{hdr:?} {depth:?}: {got}"
            );
        }
    }

    #[test]
    fn baked_dolby_vision_profile_5_tonemaps_in_software_on_vaapi() {
        // tonemap_vaapi would read the ICtCp samples as BT.2020 (and refuses the missing mastering data)
        let hw = HwAccel::vaapi("/dev/dri/renderD128");
        let d = dec(enc(true), aac());
        let mut p = params(&d, &hw, 0);
        p.source_hdr = Hdr::Hdr10;
        p.source_bit_depth = Some(8);
        assert!(!decodes_in_hardware(&p));
        let got = s(build_args(&p));
        assert!(
            !got.contains("-hwaccel vaapi") && !got.contains("tonemap_vaapi"),
            "{got}"
        );
        assert!(got.contains(&format!("-vf zscale=tin=smpte2084:pin=bt2020:min=ictcp:{TONEMAP_TAIL},format=nv12,hwupload,scale_vaapi=w=1280:h=720:format=nv12 -c:v h264_vaapi")), "{got}");
        // a real 10-bit HDR10 source keeps the GPU tone-mapper; without tone mapping, 8-bit decodes on the GPU
        p.source_bit_depth = Some(10);
        assert!(decodes_in_hardware(&p));
        let d = dec(enc(false), aac());
        let mut p = params(&d, &hw, 0);
        p.source_hdr = Hdr::Hdr10;
        p.source_bit_depth = Some(8);
        assert!(decodes_in_hardware(&p));
    }

    #[test]
    fn vaapi_hw_decode_and_tonemap() {
        let hw = HwAccel::vaapi("/dev/dri/renderD128");
        let d = dec(enc(true), aac());
        let got = s(build_args(&params(&d, &hw, 0)));
        assert!(got.starts_with(&format!(
            "{HEAD} -init_hw_device vaapi=va:/dev/dri/renderD128 -filter_hw_device va -hwaccel vaapi -hwaccel_device va -hwaccel_output_format vaapi -copyts"
        )));
        // scaled (10-bit) to the output size first, then tone-mapped there
        assert!(got.contains("-vf scale_vaapi=w=1280:h=720:format=p010,tonemap_vaapi=format=nv12:p=bt709:t=bt709:m=bt709 -c:v h264_vaapi -profile:v high -rc_mode VBR -b:v 4000k -maxrate 4800k -bufsize 8000k"), "{got}");
    }

    #[test]
    fn vaapi_tonemap_runs_on_a_surface_aligned_to_8() {
        // #447: tonemap_vaapi crawls at ~1 fps when the height isn't a multiple of 8 (1920×804)
        assert_eq!(
            vaapi_tonemap(1920, 804),
            [
                "scale_vaapi=w=1920:h=800:format=p010",
                "tonemap_vaapi=format=nv12:p=bt709:t=bt709:m=bt709",
                "scale_vaapi=w=1920:h=804:format=nv12",
            ]
        );
        assert_eq!(
            vaapi_tonemap(1918, 1604)[0],
            "scale_vaapi=w=1912:h=1600:format=p010"
        );
        assert_eq!(vaapi_tonemap(1280, 536).len(), 2, "aligned: no final scale");
        assert_eq!(vaapi_tonemap(4, 4)[0], "scale_vaapi=w=8:h=8:format=p010");

        let hw = HwAccel::vaapi("/dev/dri/renderD128");
        let d = dec(
            VideoAction::Encode {
                codec: "h264".into(),
                width: 1920,
                height: 804,
                bitrate_kbps: 4000,
                tonemap: true,
            },
            aac(),
        );
        let got = s(build_args(&params(&d, &hw, 0)));
        assert!(got.contains("-vf scale_vaapi=w=1920:h=800:format=p010,tonemap_vaapi=format=nv12:p=bt709:t=bt709:m=bt709,scale_vaapi=w=1920:h=804:format=nv12 -c:v h264_vaapi"), "{got}");
        // without tone mapping the single scale is unchanged
        let d = dec(
            VideoAction::Encode {
                codec: "h264".into(),
                width: 1920,
                height: 804,
                bitrate_kbps: 4000,
                tonemap: false,
            },
            aac(),
        );
        let got = s(build_args(&params(&d, &hw, 0)));
        assert!(
            got.contains("-vf scale_vaapi=w=1920:h=804:format=nv12 -c:v h264_vaapi"),
            "{got}"
        );
    }

    fn vaapi_cl() -> HwAccel {
        HwAccel::Vaapi {
            device: "/dev/dri/renderD128".into(),
            low_power: crate::hwaccel::LowPower::default(),
            opencl: true,
        }
    }

    fn enc_size(w: u32, h: u32, tonemap: bool) -> VideoAction {
        VideoAction::Encode {
            codec: "h264".into(),
            width: w,
            height: h,
            bitrate_kbps: 4000,
            tonemap,
        }
    }

    const CL: &str = "hwmap=derive_device=opencl,tonemap_opencl=tonemap=hable:desat=0:peak=10:format=nv12:p=bt709:t=bt709:m=bt709:r=tv,hwmap=derive_device=vaapi:reverse=1";

    #[test]
    fn tonemap_vaapi_is_preferred_even_with_opencl() {
        let hw = vaapi_cl();
        let d = dec(enc(true), aac());
        let p = params(&d, &hw, 0);
        assert_eq!(tonemapper(&p), Some(Tonemap::Vaapi));
        let got = s(build_args(&p));
        assert!(got.contains(",tonemap_vaapi="), "{got}");
        assert!(!got.contains("opencl"), "{got}");
        // no tone mapping: nothing to choose
        let d = dec(enc(false), aac());
        assert_eq!(tonemapper(&params(&d, &hw, 0)), None);
    }

    #[test]
    fn opencl_tonemaps_on_the_gpu_after_tonemap_vaapi_failed() {
        // #449: HDR10 without mastering metadata on its frames
        let hw = vaapi_cl();
        let d = dec(enc(true), aac());
        let mut p = params(&d, &hw, 0);
        p.skip_vaapi_tonemap = true;
        assert_eq!(tonemapper(&p), Some(Tonemap::OpenCl));
        let got = s(build_args(&p));
        // decoded on the GPU; the frames never leave it
        assert!(
            got.contains("-hwaccel vaapi -hwaccel_device va -hwaccel_output_format vaapi"),
            "{got}"
        );
        assert!(
            got.contains(&format!(
                "-vf scale_vaapi=w=1280:h=720:format=p010,{CL} -c:v h264_vaapi"
            )),
            "{got}"
        );
        assert!(
            !got.contains("hwdownload") && !got.contains("zscale"),
            "{got}"
        );
    }

    #[test]
    fn opencl_tonemaps_any_height_without_aligning_it() {
        // unlike tonemap_vaapi (#447), tonemap_opencl runs at full speed at 1920×804
        assert_eq!(
            opencl_tonemap(1920, 804),
            [
                "scale_vaapi=w=1920:h=804:format=p010".to_string(),
                "hwmap=derive_device=opencl".into(),
                "tonemap_opencl=tonemap=hable:desat=0:peak=10:format=nv12:p=bt709:t=bt709:m=bt709:r=tv".into(),
                "hwmap=derive_device=vaapi:reverse=1".into(),
            ]
        );
    }

    #[test]
    fn a_4k_output_is_tonemapped_at_1080p_and_scaled_up_on_the_gpu() {
        assert_eq!(fallback_tonemap_size(3840, 2160), (1920, 1080));
        assert_eq!(fallback_tonemap_size(3840, 1604), (1920, 802));
        assert_eq!(fallback_tonemap_size(1920, 1080), (1920, 1080));
        assert_eq!(fallback_tonemap_size(1280, 720), (1280, 720));
        assert_eq!(fallback_tonemap_size(2048, 858), (1920, 804));
        assert_eq!(fallback_tonemap_size(1440, 1440), (1080, 1080));
        let chain = opencl_tonemap(3840, 2160);
        assert_eq!(chain[0], "scale_vaapi=w=1920:h=1080:format=p010");
        assert_eq!(chain[4], "scale_vaapi=w=3840:h=2160:format=nv12");
        assert_eq!(chain.len(), 5);
    }

    #[test]
    fn without_opencl_the_cpu_tonemaps_the_gpu_downscaled_picture() {
        // #449: GPU decode and scale to the output size, CPU tone-map there, upload for the encoder
        let hw = HwAccel::vaapi("/dev/dri/renderD128");
        let d = dec(enc(true), aac());
        let mut p = params(&d, &hw, 0);
        p.skip_vaapi_tonemap = true;
        assert_eq!(tonemapper(&p), Some(Tonemap::Cpu));
        let got = s(build_args(&p));
        assert!(got.contains("-hwaccel vaapi"), "{got}");
        assert!(
            got.contains(&format!(
                "-vf scale_vaapi=w=1280:h=720:format=p010,hwdownload,format=p010le,{},format=nv12,hwupload -c:v h264_vaapi",
                sw_tonemap(&p)
            )),
            "{got}"
        );
        // a 4K output: tone-mapped at 1080p, scaled up after the upload
        let d = dec(enc_size(3840, 2160, true), aac());
        let mut p = params(&d, &hw, 0);
        p.skip_vaapi_tonemap = true;
        let got = s(build_args(&p));
        assert!(
            got.contains(&format!(
                "-vf scale_vaapi=w=1920:h=1080:format=p010,hwdownload,format=p010le,{},format=nv12,hwupload,scale_vaapi=w=3840:h=2160:format=nv12 -c:v",
                sw_tonemap(&p)
            )),
            "{got}"
        );
    }

    #[test]
    fn a_software_decode_tonemaps_on_the_cpu_even_with_opencl() {
        let hw = vaapi_cl();
        let d = dec(enc(true), aac());
        let mut p = params(&d, &hw, 0);
        p.sw_decode = true;
        p.skip_vaapi_tonemap = true;
        assert_eq!(tonemapper(&p), Some(Tonemap::Cpu));
        let got = s(build_args(&p));
        assert!(!got.contains("opencl"), "{got}");
        assert!(
            got.contains(&format!("-vf {},format=nv12,hwupload", sw_tonemap(&p))),
            "{got}"
        );
        // other backends always tone-map on the CPU
        assert_eq!(
            tonemapper(&params(&d, &HwAccel::Software, 0)),
            Some(Tonemap::Cpu)
        );
    }

    #[test]
    fn vaapi_software_decode_uploads_frames_for_the_vaapi_encoder() {
        // #316: a source the GPU can't decode is decoded on the CPU and uploaded
        let hw = HwAccel::vaapi("/dev/dri/renderD128");
        let d = dec(enc(true), aac());
        let mut p = params(&d, &hw, 0);
        p.sw_decode = true;
        assert!(!decodes_in_hardware(&p));
        let got = s(build_args(&p));
        assert!(got.starts_with(&format!(
            "{HEAD} -init_hw_device vaapi=va:/dev/dri/renderD128 -filter_hw_device va -copyts"
        )));
        assert!(!got.contains("-hwaccel "), "{got}");
        assert!(got.contains(&format!(
            "-vf zscale=tin=smpte2084:pin=bt2020:min=bt2020nc:{TONEMAP_TAIL},format=nv12,hwupload,scale_vaapi=w=1280:h=720:format=nv12 -c:v h264_vaapi"
        )));
        p.sw_decode = false;
        assert!(decodes_in_hardware(&p));
    }

    #[test]
    fn vaapi_burn_in_text_uses_hwupload() {
        let hw = HwAccel::vaapi("/dev/dri/renderD128");
        let d = dec(enc(false), aac());
        let mut p = params(&d, &hw, 0);
        p.burn_in = Some(BurnIn {
            ordinal: 1,
            image: false,
            external_path: None,
        });
        let got = s(build_args(&p));
        assert!(!got.contains("-hwaccel vaapi"));
        assert!(got.contains(
            "-vf subtitles=filename=/m/a b.mkv:si=1,format=nv12,hwupload,scale_vaapi=w=1280:h=720:format=nv12 -c:v h264_vaapi"
        ));
    }

    fn vaapi_lp(h264: bool, hevc: bool) -> HwAccel {
        HwAccel::Vaapi {
            device: "/dev/dri/renderD128".into(),
            low_power: crate::hwaccel::LowPower { h264, hevc },
            opencl: false,
        }
    }

    fn enc_codec(codec: &str) -> VideoAction {
        VideoAction::Encode {
            codec: codec.into(),
            width: 1280,
            height: 720,
            bitrate_kbps: 4000,
            tonemap: false,
        }
    }

    #[test]
    fn vaapi_low_power_h264() {
        let d = dec(enc(false), aac());
        let got = s(build_args(&params(&d, &vaapi_lp(true, false), 0)));
        assert!(got.contains(
            "-vf scale_vaapi=w=1280:h=720:format=nv12 -c:v h264_vaapi -low_power 1 -profile:v high -rc_mode VBR -b:v 4000k -maxrate 4800k -bufsize 8000k"
        ), "{got}");
        // only one low_power flag, and the hardware pipeline is unchanged
        assert_eq!(got.matches("-low_power").count(), 1);
        assert!(got.contains("-hwaccel vaapi -hwaccel_device va -hwaccel_output_format vaapi"));
    }

    #[test]
    fn vaapi_without_low_power_support_uses_the_regular_encoder() {
        // HEVC-only LP must not switch the H.264 encoder to low power
        let d = dec(enc(false), aac());
        for hw in [vaapi_lp(false, false), vaapi_lp(false, true)] {
            let got = s(build_args(&params(&d, &hw, 0)));
            assert!(!got.contains("-low_power"), "{got}");
            assert!(got.contains("-c:v h264_vaapi -profile:v high -rc_mode VBR -b:v 4000k"));
        }
    }

    #[test]
    fn vaapi_hevc_output_low_power_and_fallback() {
        let d = dec(enc_codec("hevc"), aac());
        let got = s(build_args(&params(&d, &vaapi_lp(true, true), 0)));
        assert!(
            got.contains("-c:v hevc_vaapi -tag:v hvc1 -low_power 1 -rc_mode VBR -b:v 4000k"),
            "{got}"
        );
        assert!(!got.contains("-profile:v high"), "{got}");
        let got = s(build_args(&params(&d, &vaapi_lp(true, false), 0)));
        assert!(
            got.contains("-c:v hevc_vaapi -tag:v hvc1 -rc_mode VBR -b:v 4000k"),
            "{got}"
        );
        // no HEVC in software: H.264 with its profile
        let got = s(build_args(&params(&d, &HwAccel::Software, 0)));
        assert!(
            got.contains("-c:v libx264 -preset veryfast -profile:v high"),
            "{got}"
        );
    }

    #[test]
    fn low_power_never_applies_to_copy() {
        let d = dec(VideoAction::Copy, aac());
        let got = s(build_args(&params(&d, &vaapi_lp(true, true), 0)));
        assert!(
            !got.contains("-low_power") && !got.contains("-init_hw_device"),
            "{got}"
        );
    }

    #[test]
    fn qsv_chains() {
        let hw = HwAccel::Qsv {
            device: "/dev/dri/renderD128".into(),
        };
        let d = dec(enc(false), aac());
        let got = s(build_args(&params(&d, &hw, 0)));
        assert!(got.contains("-init_hw_device qsv=qs@va -filter_hw_device qs -hwaccel qsv -hwaccel_device qs -hwaccel_output_format qsv"));
        assert!(got.contains("-vf scale_qsv=w=1280:h=720:format=nv12 -c:v h264_qsv"));
        // tonemap forces software decode + upload
        let d = dec(enc(true), aac());
        let got = s(build_args(&params(&d, &hw, 0)));
        assert!(!got.contains("-hwaccel qsv"));
        assert!(got.contains("format=yuv420p,format=nv12,hwupload=extra_hw_frames=64,scale_qsv=w=1280:h=720 -c:v h264_qsv"));
    }

    #[test]
    fn nvenc_and_videotoolbox() {
        let d = dec(enc(false), aac());
        let got = s(build_args(&params(&d, &HwAccel::nvenc(), 0)));
        assert!(
            got.contains("-c:v h264_nvenc -preset p4 -forced-idr 1 -profile:v high -b:v 4000k")
        );
        let got = s(build_args(&params(&d, &HwAccel::VideoToolbox, 0)));
        assert!(got.contains("-c:v h264_videotoolbox -profile:v high -realtime 0 -b:v 4000k"));
    }

    fn nvidia() -> HwAccel {
        HwAccel::Nvenc {
            cuda_decode: vec!["h264".into(), "hevc".into()],
            opencl: true,
        }
    }

    const NV_IN: &str = "-hwaccel cuda -hwaccel_device cu -hwaccel_output_format cuda -threads 1";

    #[test]
    fn nvidia_decodes_and_scales_on_the_card() {
        let hw = nvidia();
        let d = dec(enc(false), aac());
        let got = s(build_args(&params(&d, &hw, 2)));
        assert!(
            got.starts_with(&format!(
                "{HEAD} -init_hw_device cuda=cu {NV_IN} -ss 8 -copyts"
            )),
            "{got}"
        );
        assert!(
            got.contains("-vf scale_cuda=w=1280:h=720:format=nv12 -c:v h264_nvenc -preset p4"),
            "{got}"
        );
        assert!(!got.contains("opencl"), "{got}");
        // a copied video never touches the card
        let d = dec(VideoAction::Copy, aac());
        assert!(!s(build_args(&params(&d, &hw, 0))).contains("cuda"));
    }

    #[test]
    fn nvidia_tonemaps_with_opencl_through_system_memory() {
        let hw = nvidia();
        let d = dec(enc(true), aac());
        let mut p = params(&d, &hw, 0);
        p.source_video_codec = Some("hevc");
        p.source_hdr = Hdr::Hdr10;
        p.source_bit_depth = Some(10);
        assert_eq!(tonemapper(&p), Some(Tonemap::OpenCl));
        let got = s(build_args(&p));
        assert!(got.contains(&format!("-init_hw_device cuda=cu -init_hw_device opencl=ocl:.0,platform_vendor=NVIDIA Corporation -filter_hw_device ocl {NV_IN}")), "{got}");
        assert!(got.contains("-vf scale_cuda=w=1280:h=720:format=p010le,hwdownload,format=p010le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc,hwupload,tonemap_opencl=tonemap=hable:desat=0:peak=10:format=nv12:p=bt709:t=bt709:m=bt709:r=tv,hwdownload,format=nv12 -c:v h264_nvenc"), "{got}");
        p.source_hdr = Hdr::Hlg;
        assert!(s(build_args(&p)).contains("color_trc=arib-std-b67"));
        // without OpenCL the CPU tone-maps the downscaled picture
        let no_cl = hw.without_opencl().unwrap();
        p.hwaccel = &no_cl;
        p.source_hdr = Hdr::Hdr10;
        assert_eq!(tonemapper(&p), Some(Tonemap::Cpu));
        let got = s(build_args(&p));
        assert!(got.contains(&format!("-vf scale_cuda=w=1280:h=720:format=p010le,hwdownload,format=p010le,zscale=tin=smpte2084:pin=bt2020:min=bt2020nc:{TONEMAP_TAIL} -c:v h264_nvenc")), "{got}");
        assert!(!got.contains("opencl"), "{got}");
    }

    #[test]
    fn nvidia_leaves_what_the_card_cannot_decode_to_the_cpu() {
        let hw = nvidia();
        let sdr = dec(enc(false), aac());
        let mut p = params(&sdr, &hw, 0);
        for (codec, depth) in [("av1", 10), ("h264", 10), ("mpeg2video", 8)] {
            p.source_video_codec = Some(codec);
            p.source_bit_depth = Some(depth);
            assert!(!decodes_in_hardware(&p), "{codec}");
            let got = s(build_args(&p));
            assert!(!got.contains("cuda"), "{got}");
            assert!(
                got.contains("-vf scale=1280:720,format=yuv420p -c:v h264_nvenc"),
                "{got}"
            );
        }
        // HDR: scaled before the CPU tone-map, on one that failed on the card too
        let hdr = dec(enc(true), aac());
        let mut p = params(&hdr, &hw, 0);
        p.source_video_codec = Some("hevc");
        p.source_hdr = Hdr::Hdr10;
        p.source_bit_depth = Some(10);
        p.sw_decode = true;
        let got = s(build_args(&p));
        assert!(got.contains(&format!("-vf scale=1280:720,zscale=tin=smpte2084:pin=bt2020:min=bt2020nc:{TONEMAP_TAIL} -c:v h264_nvenc")), "{got}");
        // baked Dolby Vision profile 5 and burned-in subtitles stay on the CPU
        p.sw_decode = false;
        assert!(decodes_in_hardware(&p));
        p.source_bit_depth = Some(8);
        assert!(!decodes_in_hardware(&p));
        p.source_bit_depth = Some(10);
        p.burn_in = Some(BurnIn {
            ordinal: 0,
            image: false,
            external_path: None,
        });
        assert!(!decodes_in_hardware(&p));
    }

    #[test]
    fn image_subtitle_overlay_uses_filter_complex() {
        let d = dec(enc(false), aac());
        let mut p = params(&d, &HwAccel::Software, 0);
        p.burn_in = Some(BurnIn {
            ordinal: 2,
            image: true,
            external_path: None,
        });
        let got = s(build_args(&p));
        assert!(got.contains(
            "-filter_complex [0:0]null[v0];[v0][0:s:2]overlay=eof_action=pass[v1];[v1]scale=1280:720,format=yuv420p[vout] -map [vout] -map 0:1"
        ));
        assert!(!got.contains("-vf "));
    }

    #[test]
    fn external_text_subtitle_burn_in_escapes() {
        let d = dec(enc(false), aac());
        let mut p = params(&d, &HwAccel::Software, 0);
        p.burn_in = Some(BurnIn {
            ordinal: 0,
            image: false,
            external_path: Some("/s/it's, [a].srt".into()),
        });
        let got = s(build_args(&p));
        // two-level escaping: \ ' : (option parser) then \ ' [ ] , ; (filtergraph parser)
        assert!(
            got.contains(r"-vf subtitles=filename=/s/it\\\'s\, \[a\].srt,scale=1280:720"),
            "{got}"
        );
    }

    #[test]
    fn eac3_audio_args_and_no_audio() {
        let d = dec(
            VideoAction::Copy,
            AudioAction::Encode {
                codec: "eac3".into(),
                channels: 6,
                bitrate_kbps: 640,
            },
        );
        let got = s(build_args(&params(&d, &HwAccel::Software, 0)));
        assert!(got.contains("-c:v copy -c:a eac3 -b:a 640k -ac 6 -f hls"));
        let mut d = dec(VideoAction::Copy, AudioAction::None);
        d.audio_index = None;
        let got = s(build_args(&params(&d, &HwAccel::Software, 0)));
        assert!(!got.contains("-c:a"));
        assert!(!got.contains("-map 0:1"));
    }

    #[test]
    fn copy_plan_cuts_at_keyframes_and_seeks_to_exact_gop() {
        let kfs: Vec<f64> = (0..20).map(|i| i as f64 * 1.48).collect();
        let plan = crate::plan::SegmentPlan::from_keyframes(&kfs, 29.6, 4);
        let d = dec(VideoAction::Copy, AudioAction::Copy);
        let got = s(build_args_with_plan(
            &params(&d, &HwAccel::Software, 2),
            &plan,
        ));
        // segment 2 starts at kf #6 (8.88s)
        assert!(got.contains("-ss 9.130 -copyts"), "{got}");
        assert!(got.contains("-hls_time 0.001"));
        assert!(got.contains("-hls_segment_filename /tmp/o/gop_%05d.m4s"));
        assert!(got.contains("-start_number 6 /tmp/o/ffmpeg.m3u8"), "{got}");
        let got0 = s(build_args_with_plan(
            &params(&d, &HwAccel::Software, 0),
            &plan,
        ));
        assert!(!got0.contains("-ss "));
        assert!(got0.contains("-start_number 0 "));
    }

    fn irregular_plan() -> crate::plan::SegmentPlan {
        // the #111 prototype source: keyframes where the source put them
        let kfs = [0.0, 3.208, 7.917, 12.5, 16.125, 21.0, 25.333, 28.625];
        crate::plan::SegmentPlan::from_keyframes(&kfs, 30.0, 4)
    }

    #[test]
    fn aligned_rung_forces_keyframes_at_plan_starts_only() {
        let plan = irregular_plan();
        assert_eq!(
            (0..plan.len()).map(|i| plan.start(i)).collect::<Vec<_>>(),
            vec![0.0, 7.917, 12.5, 21.0, 25.333]
        );
        let d = dec(enc(false), aac());
        let got = s(build_args_with_plan(
            &params(&d, &HwAccel::Software, 0),
            &plan,
        ));
        assert!(!got.contains("-ss "), "{got}");
        assert!(
            got.contains("-g 100000 -force_key_frames 7.916,12.499,20.999,25.332 "),
            "{got}"
        );
        assert!(got.contains("-hls_time 0.001"), "{got}");
        assert!(
            got.contains("-hls_segment_filename /tmp/o/seg_%05d.m4s"),
            "{got}"
        );
        assert!(got.contains("-start_number 0 /tmp/o/ffmpeg.m3u8"), "{got}");
        assert!(!got.contains("gop_"), "{got}");
    }

    #[test]
    fn aligned_rung_restart_passes_only_future_times_and_seeks_exactly() {
        let plan = irregular_plan();
        let d = dec(enc(false), aac());
        let got = s(build_args_with_plan(
            &params(&d, &HwAccel::Software, 2),
            &plan,
        ));
        // accurate seek to the boundary itself (no keyframe margin for encodes)
        assert!(got.contains("-ss 12.500 -copyts"), "{got}");
        // a past time (or the restart boundary itself) would force an extra 1-frame segment
        assert!(got.contains("-force_key_frames 20.999,25.332 "), "{got}");
        assert!(got.contains("-start_number 2 /tmp/o/ffmpeg.m3u8"), "{got}");
    }

    #[test]
    fn copy_on_a_plan_is_unchanged_by_alignment() {
        let plan = irregular_plan();
        let d = dec(VideoAction::Copy, aac());
        let got = s(build_args_with_plan(
            &params(&d, &HwAccel::Software, 2),
            &plan,
        ));
        assert!(got.contains("-noaccurate_seek -ss 12.750"), "{got}");
        assert!(
            !got.contains("-force_key_frames") && !got.contains("-g "),
            "{got}"
        );
        assert!(got.contains("gop_%05d.m4s"), "{got}");
    }

    #[test]
    fn fixed_plan_encode_uses_the_absolute_list_and_cuts_at_each_keyframe() {
        let plan = crate::plan::SegmentPlan::fixed(130.0, 4);
        let d = dec(enc(false), aac());
        let got = s(build_args_with_plan(
            &params(&d, &HwAccel::Software, 25),
            &plan,
        ));
        assert!(got.contains("-ss 100.000 -copyts"), "{got}");
        assert!(
            got.contains(
                "-force_key_frames 103.999,107.999,111.999,115.999,119.999,123.999,127.999 "
            ),
            "{got}"
        );
        assert!(!got.contains("prev_forced_t"), "{got}");
        assert!(
            got.contains("-g 100000 ")
                && got.contains("-hls_time 0.001 ")
                && got.contains("seg_%05d.m4s"),
            "{got}"
        );
        assert!(got.contains("-start_number 25 "), "{got}");
    }

    #[test]
    fn restart_on_the_last_segment_forces_nothing() {
        let plan = irregular_plan();
        let d = dec(enc(false), aac());
        let got = s(build_args_with_plan(
            &params(&d, &HwAccel::Software, plan.len() - 1),
            &plan,
        ));
        assert!(!got.contains("-force_key_frames"), "{got}");
        assert!(got.contains("-g 100000 "), "{got}");
    }

    #[test]
    fn forced_list_is_capped() {
        // ~12 h of 4 s segments would exceed one argv string
        let plan = crate::plan::SegmentPlan::fixed(12.0 * 3600.0, 4);
        let l = forced_keyframe_list(&plan, 0);
        assert!(l.len() <= MAX_FORCED_LIST_BYTES);
        assert!(l.starts_with("3.999,7.999,11.999,"), "{}", &l[..40]);
        assert!(!l.ends_with(','));
        assert!(l.split(',').count() < plan.len() as usize);
    }

    #[test]
    fn hevc_encode_tagged_hvc1_like_copy() {
        let d = dec(enc_codec("hevc"), aac());
        let got = s(build_args(&params(&d, &vaapi_lp(false, false), 0)));
        assert!(got.contains("-c:v hevc_vaapi -tag:v hvc1 "), "{got}");
        let d = dec(enc(false), aac());
        let got = s(build_args(&params(&d, &vaapi_lp(false, false), 0)));
        assert!(!got.contains("hvc1"), "{got}");
    }

    #[test]
    fn segment_names() {
        assert_eq!(segment_name(7), "seg_00007.m4s");
        assert_eq!(parse_segment_name("seg_00012.m4s"), Some(12));
        assert_eq!(parse_segment_name("init.mp4"), None);
    }
}
