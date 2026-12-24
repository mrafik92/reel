//! Hardware acceleration detection (ffmpeg subprocess probing).

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;
use utoipa::ToSchema;

pub const DEFAULT_VAAPI_DEVICE: &str = "/dev/dri/renderD128";

/// Name under which a failed low-power encoder is recorded in [`HwAccelStatus::degraded`].
pub const VAAPI_LOW_POWER: &str = "vaapi-lp";

/// Name under which a failed VAAPI hardware *decode* is recorded: the source is then decoded in
/// software and uploaded to the GPU for the VAAPI filters and encoder (#316).
pub const VAAPI_HW_DECODE: &str = "vaapi-decode";

/// [`VAAPI_HW_DECODE`] for QSV.
pub const QSV_HW_DECODE: &str = "qsv-decode";

/// Where the NVIDIA driver keeps the GPU code it compiles for `scale_cuda` and `tonemap_opencl`.
/// Its default is in the home directory, which the container can't write to, and compiling again
/// costs every ffmpeg start about 3.5 s (#551). Used by both.
pub const NVIDIA_CACHE_ENV: &str = "CUDA_CACHE_PATH";

/// The NVIDIA code cache inside Reel's data directory (a few MB).
pub fn nvidia_cache_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("gpu-cache")
}

/// [`VAAPI_HW_DECODE`] for NVIDIA (#551). Never recorded for every file: which codecs the card decodes
/// is tested at startup, so a later failure belongs to the file or to a moment without free GPU
/// memory.
pub const CUDA_HW_DECODE: &str = "cuda-decode";

/// Name under which a failed `tonemap_vaapi` is recorded for a file: its frames carry no mastering
/// display metadata, which the filter requires (#449). Never recorded for every file: it is a
/// property of the file, not of the GPU.
pub const VAAPI_TONEMAP: &str = "vaapi-tonemap";

/// Name under which a failed OpenCL tone-map (`tonemap_opencl` with VAAPI ↔ OpenCL interop) is
/// recorded; the file then tone-maps on the CPU (#449).
pub const OPENCL_TONEMAP: &str = "opencl-tonemap";

/// VAAPI low-power (fixed-function, `VAEntrypointEncSliceLP`) encoders that passed a test encode at
/// startup. Used with `-low_power 1`; Intel's VDEnc roughly doubles HEVC/ladder throughput on the
/// N100 (#102, #113).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct LowPower {
    pub h264: bool,
    pub hevc: bool,
}

impl LowPower {
    pub fn any(&self) -> bool {
        self.h264 || self.hevc
    }
    /// Low-power support for an output codec (`"hevc"`, anything else is H.264).
    pub fn for_codec(&self, codec: &str) -> bool {
        if codec == "hevc" {
            self.hevc
        } else {
            self.h264
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HwAccel {
    Vaapi {
        device: String,
        /// Low-power encoders to use (`-low_power 1`); the regular encoders otherwise.
        #[serde(default)]
        low_power: LowPower,
        /// OpenCL on the same GPU passed a startup tone-map test (`tonemap_opencl` on frames mapped
        /// from VAAPI). Tone-maps HDR without mastering metadata on the GPU (#449).
        #[serde(default)]
        opencl: bool,
    },
    Qsv {
        device: String,
    },
    Nvenc {
        /// Source codecs (`h264`, `hevc`, `vp9`, `av1`) whose decode on the card, with `scale_cuda`,
        /// passed a startup test; every other codec is decoded on the CPU (#551).
        #[serde(default)]
        cuda_decode: Vec<String>,
        /// `tonemap_opencl` passed a startup test on the card: HDR is tone-mapped there after a GPU
        /// decode (#551).
        #[serde(default)]
        opencl: bool,
    },
    VideoToolbox,
    Software,
}

impl HwAccel {
    /// NVENC that only encodes: decoding, scaling and tone-mapping stay on the CPU.
    pub fn nvenc() -> Self {
        HwAccel::Nvenc {
            cuda_decode: Vec::new(),
            opencl: false,
        }
    }

    /// Whether an NVIDIA card decodes this source (#551). H.264 only up to 8 bits: no card before
    /// the RTX 50 series decodes 10-bit H.264.
    pub fn cuda_decodes(&self, codec: Option<&str>, bit_depth: Option<i64>) -> bool {
        match (self, codec) {
            (HwAccel::Nvenc { cuda_decode, .. }, Some(codec)) => {
                cuda_decode.iter().any(|c| c == codec)
                    && !(codec == "h264" && bit_depth.is_some_and(|b| b > 8))
            }
            _ => false,
        }
    }

    /// VAAPI on `device` with the regular (non-low-power) encoders.
    pub fn vaapi(device: impl Into<String>) -> Self {
        HwAccel::Vaapi {
            device: device.into(),
            low_power: LowPower::default(),
            opencl: false,
        }
    }

    /// Whether OpenCL tone-mapping passed the startup test (VAAPI and NVENC only).
    pub fn opencl(&self) -> bool {
        matches!(
            self,
            HwAccel::Vaapi { opencl: true, .. } | HwAccel::Nvenc { opencl: true, .. }
        )
    }

    /// The same backend without OpenCL tone-mapping (`None`: it has none to switch off).
    pub fn without_opencl(&self) -> Option<HwAccel> {
        match self {
            HwAccel::Vaapi {
                device,
                low_power,
                opencl: true,
            } => Some(HwAccel::Vaapi {
                device: device.clone(),
                low_power: *low_power,
                opencl: false,
            }),
            HwAccel::Nvenc {
                cuda_decode,
                opencl: true,
            } => Some(HwAccel::Nvenc {
                cuda_decode: cuda_decode.clone(),
                opencl: false,
            }),
            _ => None,
        }
    }

    /// Low-power encoders this backend uses (none for anything but VAAPI).
    pub fn low_power(&self) -> LowPower {
        match self {
            HwAccel::Vaapi { low_power, .. } => *low_power,
            _ => LowPower::default(),
        }
    }

    /// The same backend with the low-power encoders switched off (`None`: nothing to switch off).
    pub fn without_low_power(&self) -> Option<HwAccel> {
        match self {
            HwAccel::Vaapi {
                device,
                low_power,
                opencl,
            } if low_power.any() => Some(HwAccel::Vaapi {
                device: device.clone(),
                low_power: LowPower::default(),
                opencl: *opencl,
            }),
            _ => None,
        }
    }

    /// Name recorded when this backend's hardware decode fails (`None`: it never decodes in
    /// hardware).
    pub fn decode_step(&self) -> Option<&'static str> {
        match self {
            HwAccel::Vaapi { .. } => Some(VAAPI_HW_DECODE),
            HwAccel::Qsv { .. } => Some(QSV_HW_DECODE),
            HwAccel::Nvenc { cuda_decode, .. } if !cuda_decode.is_empty() => Some(CUDA_HW_DECODE),
            _ => None,
        }
    }

    /// ffmpeg video encoder for an output codec (`"hevc"`, anything else is H.264).
    /// Software HEVC encoding is never offered (CPU-exhaustion vector): H.264 instead.
    pub fn video_encoder(&self, codec: &str) -> &'static str {
        match (codec, self) {
            ("hevc", HwAccel::Vaapi { .. }) => "hevc_vaapi",
            ("hevc", HwAccel::Qsv { .. }) => "hevc_qsv",
            ("hevc", HwAccel::Nvenc { .. }) => "hevc_nvenc",
            ("hevc", HwAccel::VideoToolbox) => "hevc_videotoolbox",
            (_, hw) => hw.h264_encoder(),
        }
    }

    /// Human-readable encoder for an output codec, e.g. `h264_vaapi (low power)` (admin display).
    pub fn encoder_label(&self, codec: &str) -> String {
        let enc = self.video_encoder(codec);
        if self.low_power().for_codec(codec) {
            format!("{enc} (low power)")
        } else {
            enc.to_string()
        }
    }

    pub fn name(&self) -> &'static str {
        match self {
            HwAccel::Vaapi { .. } => "vaapi",
            HwAccel::Qsv { .. } => "qsv",
            HwAccel::Nvenc { .. } => "nvenc",
            HwAccel::VideoToolbox => "videotoolbox",
            HwAccel::Software => "software",
        }
    }
    /// ffmpeg H.264 encoder name for this backend.
    pub fn h264_encoder(&self) -> &'static str {
        match self {
            HwAccel::Vaapi { .. } => "h264_vaapi",
            HwAccel::Qsv { .. } => "h264_qsv",
            HwAccel::Nvenc { .. } => "h264_nvenc",
            HwAccel::VideoToolbox => "h264_videotoolbox",
            HwAccel::Software => "libx264",
        }
    }
}

/// Result of startup probing, exposed in the admin "hw accel status" endpoint.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct HwAccelStatus {
    pub selected: HwAccel,
    /// Backends that passed a 1-frame test encode, in preference order.
    pub available: Vec<HwAccel>,
    /// ffmpeg `-hwaccels` output entries.
    pub ffmpeg_hwaccels: Vec<String>,
    /// Failures/diagnostics per tested backend.
    pub notes: Vec<String>,
    /// Backends that failed at runtime (ffmpeg exited early) and are no longer used.
    #[serde(default)]
    pub degraded: Vec<String>,
}

impl HwAccelStatus {
    pub fn software() -> Self {
        HwAccelStatus {
            selected: HwAccel::Software,
            available: vec![],
            ffmpeg_hwaccels: vec![],
            notes: vec![],
            degraded: vec![],
        }
    }
}

/// Parse `ffmpeg -hwaccels` output (first line is a header).
pub fn parse_hwaccels(out: &str) -> Vec<String> {
    out.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.ends_with(':'))
        .map(String::from)
        .collect()
}

/// Parse `ffmpeg -encoders` output into the set of encoder names.
pub fn parse_encoders(out: &str) -> HashSet<String> {
    out.lines()
        .filter_map(|l| {
            let mut it = l.split_whitespace();
            let flags = it.next()?;
            let name = it.next()?;
            // flags look like "V....D"; skip the "------" separator and header rows
            (name != "="
                && flags.len() == 6
                && flags.chars().all(|c| c.is_ascii_uppercase() || c == '.'))
            .then(|| name.to_string())
        })
        .collect()
}

/// Arguments for the 1-frame test encode of a backend.
pub fn test_encode_args(hw: &HwAccel) -> Vec<String> {
    encode_probe_args(hw, hw.h264_encoder(), false)
}

/// Arguments for the low-power test encode of `encoder` (`h264_vaapi` / `hevc_vaapi`). It uses the
/// rate control of real transcodes (VBR at a bitrate): low-power bitrate control needs the GPU's HuC
/// firmware, so a constant-QP probe could pass where real sessions would fail.
pub fn low_power_test_args(device: &str, encoder: &str) -> Vec<String> {
    encode_probe_args(&HwAccel::vaapi(device), encoder, true)
}

/// Parse `ffmpeg -filters` output into the set of filter names.
pub fn parse_filters(out: &str) -> HashSet<String> {
    out.lines()
        .filter_map(|l| {
            let mut it = l.split_whitespace();
            let flags = it.next()?;
            let name = it.next()?;
            let io = it.next()?;
            // rows look like " ... tonemap_opencl    V->V  description"
            (io.contains("->") && flags.chars().all(|c| c.is_ascii_uppercase() || c == '.'))
                .then(|| name.to_string())
        })
        .collect()
}

/// Filters the OpenCL tone-map needs.
pub const OPENCL_FILTERS: [&str; 2] = ["hwmap", "tonemap_opencl"];

/// Peak brightness `tonemap_opencl` assumes, in units of 100 nits: 1000 nits, the usual HDR10
/// mastering peak. Without it the filter reads the peak from the frame's metadata, and frames with
/// none (#449) are taken to peak at 10 000 nits, which comes out too dark.
pub const OPENCL_TONEMAP_PEAK: u32 = 10;

/// OpenCL on the NVIDIA card. The platform is picked by vendor: the image also ships Intel's OpenCL
/// runtime, so platform 0 isn't always NVIDIA's.
pub const CUDA_OPENCL_DEVICE: &str = "opencl=ocl:.0,platform_vendor=NVIDIA Corporation";

/// `tonemap_opencl` for the NVIDIA card, from P010 to NV12 frames in system memory (#551): ffmpeg
/// can't share frames between CUDA and OpenCL. The input colours are pinned instead of trusting the
/// frame tags (as in #410); `transfer` is `smpte2084` or `arib-std-b67`.
pub fn cuda_opencl_tonemap_chain(transfer: &str) -> [String; 5] {
    [
        format!("setparams=color_primaries=bt2020:color_trc={transfer}:colorspace=bt2020nc"),
        "hwupload".into(),
        format!(
            "tonemap_opencl=tonemap=hable:desat=0:peak={OPENCL_TONEMAP_PEAK}:format=nv12:p=bt709:t=bt709:m=bt709:r=tv"
        ),
        "hwdownload".into(),
        "format=nv12".into(),
    ]
}

/// One-frame 256×256 samples (codec, ffmpeg demuxer, base64) for the NVIDIA decode test; the HEVC one
/// is Main 10.
const CUDA_SAMPLES: [(&str, &str, &str); 4] = [
    ("h264", "h264", include_str!("probe/h264.b64")),
    ("hevc", "hevc", include_str!("probe/hevc.b64")),
    ("vp9", "ivf", include_str!("probe/vp9.b64")),
    ("av1", "ivf", include_str!("probe/av1.b64")),
];

/// Arguments for the startup test of one codec on an NVIDIA card: decode, scale and encode a frame
/// without leaving the GPU, as real sessions do.
pub fn cuda_test_args(format: &str, sample_b64: &str) -> Vec<String> {
    [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-hwaccel",
        "cuda",
        "-hwaccel_output_format",
        "cuda",
        "-threads",
        "1",
        "-f",
        format,
        "-i",
        &format!("data:application/octet-stream;base64,{}", sample_b64.trim()),
        "-vf",
        "scale_cuda=w=256:h=256:format=nv12",
        "-frames:v",
        "1",
        "-c:v",
        "h264_nvenc",
        "-f",
        "null",
        "-",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

/// Arguments for the startup test of the OpenCL tone-map on an NVIDIA card.
pub fn cuda_opencl_test_args() -> Vec<String> {
    let vf = format!(
        "format=p010le,{}",
        cuda_opencl_tonemap_chain("smpte2084").join(",")
    );
    [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-init_hw_device",
        CUDA_OPENCL_DEVICE,
        "-filter_hw_device",
        "ocl",
        "-f",
        "lavfi",
        "-i",
        "color=c=gray:s=256x256:d=0.2:r=10",
        "-vf",
        &vf,
        "-frames:v",
        "1",
        "-c:v",
        "h264_nvenc",
        "-f",
        "null",
        "-",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

/// `tonemap_opencl` and the VAAPI ↔ OpenCL mappings around it, from VAAPI P010 frames to VAAPI
/// NV12 frames: the frames stay on the GPU (#449).
pub fn opencl_tonemap_chain() -> [String; 3] {
    [
        "hwmap=derive_device=opencl".into(),
        format!(
            "tonemap_opencl=tonemap=hable:desat=0:peak={OPENCL_TONEMAP_PEAK}:format=nv12:p=bt709:t=bt709:m=bt709:r=tv"
        ),
        "hwmap=derive_device=vaapi:reverse=1".into(),
    ]
}

/// Arguments for the startup test of the OpenCL tone-map: one HDR-tagged frame uploaded to VAAPI,
/// tone-mapped through OpenCL and encoded with `h264_vaapi`, as real sessions do.
pub fn opencl_test_args(device: &str) -> Vec<String> {
    let vf = format!(
        "setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc,format=p010,hwupload,{}",
        opencl_tonemap_chain().join(",")
    );
    [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-init_hw_device",
        &format!("vaapi=va:{device}"),
        "-init_hw_device",
        "opencl=ocl@va",
        "-filter_hw_device",
        "va",
        "-f",
        "lavfi",
        "-i",
        "color=c=gray:s=256x256:d=0.2:r=10",
        "-vf",
        &vf,
        "-frames:v",
        "1",
        "-c:v",
        "h264_vaapi",
        "-f",
        "null",
        "-",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

fn encode_probe_args(hw: &HwAccel, encoder: &str, low_power: bool) -> Vec<String> {
    let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostdin"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let mut push = |xs: &[&str]| a.extend(xs.iter().map(|s| s.to_string()));
    match hw {
        HwAccel::Vaapi { device, .. } => push(&[
            "-init_hw_device",
            &format!("vaapi=va:{device}"),
            "-filter_hw_device",
            "va",
        ]),
        HwAccel::Qsv { device } => push(&[
            "-init_hw_device",
            &format!("vaapi=va:{device}"),
            "-init_hw_device",
            "qsv=qs@va",
            "-filter_hw_device",
            "qs",
        ]),
        _ => {}
    }
    push(&["-f", "lavfi", "-i", "color=c=black:s=256x256:d=0.2:r=10"]);
    match hw {
        HwAccel::Vaapi { .. } => push(&["-vf", "format=nv12,hwupload"]),
        HwAccel::Qsv { .. } => push(&["-vf", "format=nv12,hwupload=extra_hw_frames=16"]),
        _ => push(&["-vf", "format=yuv420p"]),
    }
    push(&["-frames:v", "1", "-c:v", encoder]);
    if low_power {
        push(&[
            "-low_power",
            "1",
            "-rc_mode",
            "VBR",
            "-b:v",
            "2000k",
            "-maxrate",
            "2400k",
        ]);
    }
    push(&["-f", "null", "-"]);
    a
}

async fn run(ffmpeg: &str, args: &[&str]) -> Option<String> {
    let out = tokio::time::timeout(
        Duration::from_secs(10),
        Command::new(ffmpeg)
            .args(args)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

async fn test_encode(ffmpeg: &str, args: Vec<String>) -> Result<(), String> {
    test_encode_cached(ffmpeg, args, None).await
}

/// [`test_encode`] with the NVIDIA code cache in `cache` ([`NVIDIA_CACHE_ENV`]).
async fn test_encode_cached(
    ffmpeg: &str,
    args: Vec<String>,
    cache: Option<&Path>,
) -> Result<(), String> {
    let mut cmd = Command::new(ffmpeg);
    if let Some(dir) = cache {
        cmd.env(NVIDIA_CACHE_ENV, dir);
    }
    let out = tokio::time::timeout(
        Duration::from_secs(20),
        cmd.args(args)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| "timed out".to_string())?
    .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(crate::redact::redact_text(
            String::from_utf8_lossy(&out.stderr)
                .lines()
                .last()
                .unwrap_or("failed"),
        ))
    }
}

/// Probe ffmpeg for usable hardware encoders; falls back to software.
///
/// Preference order: VideoToolbox, NVENC, VAAPI, QSV, software.
/// `data_dir` holds the NVIDIA code cache, shared with playback ([`nvidia_cache_dir`]).
pub async fn detect_with(
    ffmpeg: &str,
    vaapi_device: &str,
    data_dir: Option<&Path>,
) -> HwAccelStatus {
    let mut status = HwAccelStatus::software();
    let Some(hw_out) = run(ffmpeg, &["-hide_banner", "-hwaccels"]).await else {
        status.notes.push("ffmpeg not runnable".into());
        return status;
    };
    status.ffmpeg_hwaccels = parse_hwaccels(&hw_out);
    let encoders = run(ffmpeg, &["-hide_banner", "-encoders"])
        .await
        .map(|o| parse_encoders(&o))
        .unwrap_or_default();
    let filters = run(ffmpeg, &["-hide_banner", "-filters"])
        .await
        .map(|o| parse_filters(&o))
        .unwrap_or_default();

    let candidates = [
        HwAccel::VideoToolbox,
        HwAccel::nvenc(),
        HwAccel::vaapi(vaapi_device),
        HwAccel::Qsv {
            device: vaapi_device.to_string(),
        },
    ];
    for c in candidates {
        if !encoders.contains(c.h264_encoder()) {
            continue;
        }
        if matches!(c, HwAccel::Vaapi { .. } | HwAccel::Qsv { .. })
            && !Path::new(vaapi_device).exists()
        {
            status
                .notes
                .push(format!("{}: {vaapi_device} missing", c.name()));
            continue;
        }
        match test_encode(ffmpeg, test_encode_args(&c)).await {
            Ok(()) => {
                let c = match c {
                    HwAccel::Vaapi { device, .. } => {
                        let low_power =
                            probe_low_power(ffmpeg, &device, &encoders, &mut status.notes).await;
                        let opencl =
                            probe_opencl(ffmpeg, &device, &filters, &mut status.notes).await;
                        HwAccel::Vaapi {
                            device,
                            low_power,
                            opencl,
                        }
                    }
                    HwAccel::Nvenc { .. } => {
                        probe_nvidia(ffmpeg, &filters, data_dir, &mut status.notes).await
                    }
                    c => c,
                };
                status.available.push(c)
            }
            Err(e) => status.notes.push(format!("{}: {e}", c.name())),
        }
    }
    if let Some(first) = status.available.first() {
        status.selected = first.clone();
    }
    status
}

/// Test-encode the low-power VAAPI encoders (H.264 and HEVC separately). Each result is noted;
/// `REEL_VAAPI_LOW_POWER=0` skips the probe and keeps the regular encoders.
async fn probe_low_power(
    ffmpeg: &str,
    device: &str,
    encoders: &HashSet<String>,
    notes: &mut Vec<String>,
) -> LowPower {
    if std::env::var("REEL_VAAPI_LOW_POWER").is_ok_and(|v| low_power_disabled(&v)) {
        notes.push("vaapi: low-power encoders disabled (REEL_VAAPI_LOW_POWER)".into());
        return LowPower::default();
    }
    let mut lp = LowPower::default();
    for (encoder, flag) in [("h264_vaapi", &mut lp.h264), ("hevc_vaapi", &mut lp.hevc)] {
        if !encoders.contains(encoder) {
            continue;
        }
        match test_encode(ffmpeg, low_power_test_args(device, encoder)).await {
            Ok(()) => {
                *flag = true;
                notes.push(format!("vaapi: {encoder} low power available"));
            }
            Err(e) => notes.push(format!("vaapi: {encoder} low power unavailable: {e}")),
        }
    }
    lp
}

/// Test the OpenCL tone-map on the VAAPI device (#449). It needs ffmpeg's `tonemap_opencl` and an
/// OpenCL runtime for the GPU (Intel's compute runtime in the image). The result is noted;
/// `REEL_OPENCL_TONEMAP=0` skips the test and tone-maps HDR without mastering metadata on the CPU.
async fn probe_opencl(
    ffmpeg: &str,
    device: &str,
    filters: &HashSet<String>,
    notes: &mut Vec<String>,
) -> bool {
    if std::env::var("REEL_OPENCL_TONEMAP").is_ok_and(|v| low_power_disabled(&v)) {
        notes.push("vaapi: OpenCL tone-mapping disabled (REEL_OPENCL_TONEMAP)".into());
        return false;
    }
    if let Some(missing) = OPENCL_FILTERS.iter().find(|f| !filters.contains(**f)) {
        notes.push(format!(
            "vaapi: OpenCL tone-mapping unavailable: ffmpeg has no {missing} filter"
        ));
        return false;
    }
    match test_encode(ffmpeg, opencl_test_args(device)).await {
        Ok(()) => {
            notes.push("vaapi: OpenCL tone-mapping available".into());
            true
        }
        Err(e) => {
            notes.push(format!("vaapi: OpenCL tone-mapping unavailable: {e}"));
            false
        }
    }
}

/// Test what an NVIDIA card does besides encoding (#551): decoding per codec, and the OpenCL
/// tone-map (`REEL_OPENCL_TONEMAP=0` skips that one). Each result is noted.
async fn probe_nvidia(
    ffmpeg: &str,
    filters: &HashSet<String>,
    data_dir: Option<&Path>,
    notes: &mut Vec<String>,
) -> HwAccel {
    let cache = data_dir.map(nvidia_cache_dir);
    let cache = cache.as_deref();
    let mut cuda_decode = Vec::new();
    if filters.contains("scale_cuda") {
        for (codec, format, sample) in CUDA_SAMPLES {
            match test_encode_cached(ffmpeg, cuda_test_args(format, sample), cache).await {
                Ok(()) => cuda_decode.push(codec.to_string()),
                Err(e) => notes.push(format!("nvenc: no GPU decoding of {codec}: {e}")),
            }
        }
    } else {
        notes.push("nvenc: GPU decoding unavailable: ffmpeg has no scale_cuda filter".into());
    }
    let mut opencl = false;
    if cuda_decode.is_empty() {
        // tone-mapping on the card only follows a GPU decode
    } else if std::env::var("REEL_OPENCL_TONEMAP").is_ok_and(|v| low_power_disabled(&v)) {
        notes.push("nvenc: OpenCL tone-mapping disabled (REEL_OPENCL_TONEMAP)".into());
    } else {
        match test_encode_cached(ffmpeg, cuda_opencl_test_args(), cache).await {
            Ok(()) => {
                opencl = true;
                notes.push("nvenc: OpenCL tone-mapping available".into());
            }
            Err(e) => notes.push(format!("nvenc: OpenCL tone-mapping unavailable: {e}")),
        }
    }
    HwAccel::Nvenc {
        cuda_decode,
        opencl,
    }
}

/// `REEL_VAAPI_LOW_POWER` / `REEL_OPENCL_TONEMAP` values that switch the feature off.
pub fn low_power_disabled(v: &str) -> bool {
    matches!(
        v.trim().to_ascii_lowercase().as_str(),
        "0" | "false" | "off" | "no"
    )
}

/// Detect using `ffmpeg` from `PATH` and the default VAAPI render node.
pub async fn detect() -> HwAccelStatus {
    detect_with("ffmpeg", DEFAULT_VAAPI_DEVICE, None).await
}

/// [`detect`] for a server whose data directory is `data_dir`.
pub async fn detect_for(data_dir: &Path) -> HwAccelStatus {
    detect_with("ffmpeg", DEFAULT_VAAPI_DEVICE, Some(data_dir)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lp(h264: bool, hevc: bool) -> HwAccel {
        HwAccel::Vaapi {
            device: DEFAULT_VAAPI_DEVICE.into(),
            low_power: LowPower { h264, hevc },
            opencl: false,
        }
    }

    #[test]
    fn opencl_flag_survives_low_power_removal_and_can_be_dropped() {
        let hw = HwAccel::Vaapi {
            device: DEFAULT_VAAPI_DEVICE.into(),
            low_power: LowPower {
                h264: true,
                hevc: false,
            },
            opencl: true,
        };
        assert!(hw.opencl());
        let regular = hw.without_low_power().unwrap();
        assert!(regular.opencl() && !regular.low_power().any());
        let no_cl = hw.without_opencl().unwrap();
        assert!(!no_cl.opencl() && no_cl.low_power().h264);
        assert_eq!(no_cl.without_opencl(), None);
        assert_eq!(HwAccel::Software.without_opencl(), None);
        assert!(!HwAccel::vaapi(DEFAULT_VAAPI_DEVICE).opencl());
    }

    #[test]
    fn filters_are_parsed_from_ffmpeg_output() {
        let out = "Filters:\n  T.. = Timeline support\n  .S. = Slice threading\n  ..C = Command support\n  A = Audio input/output\n  | = Source or sink filter\n ... hwmap             V->V       Map hardware frames\n ... tonemap_opencl    V->V       Perform HDR to SDR conversion with tonemapping.\n T.C scale             V->V       Scale the input video size.\n ... color             |->V       Provide an uniformly colored input.\n";
        let f = parse_filters(out);
        for name in ["hwmap", "tonemap_opencl", "scale", "color"] {
            assert!(f.contains(name), "{name}: {f:?}");
        }
        assert!(!f.contains("="), "{f:?}");
        assert!(!f.contains("Timeline"), "{f:?}");
    }

    #[test]
    fn opencl_test_maps_vaapi_frames_through_tonemap_opencl() {
        let a = opencl_test_args(DEFAULT_VAAPI_DEVICE).join(" ");
        assert!(
            a.contains("-init_hw_device vaapi=va:/dev/dri/renderD128 -init_hw_device opencl=ocl@va -filter_hw_device va"),
            "{a}"
        );
        assert!(
            a.contains("format=p010,hwupload,hwmap=derive_device=opencl,tonemap_opencl=tonemap=hable:desat=0:peak=10:format=nv12:p=bt709:t=bt709:m=bt709:r=tv,hwmap=derive_device=vaapi:reverse=1 -frames:v 1 -c:v h264_vaapi -f null -"),
            "{a}"
        );
    }

    #[test]
    fn low_power_probe_uses_vbr_like_real_transcodes() {
        let a = low_power_test_args(DEFAULT_VAAPI_DEVICE, "hevc_vaapi").join(" ");
        assert!(
            a.contains("-init_hw_device vaapi=va:/dev/dri/renderD128"),
            "{a}"
        );
        assert!(
            a.contains(
                "-c:v hevc_vaapi -low_power 1 -rc_mode VBR -b:v 2000k -maxrate 2400k -f null -"
            ),
            "{a}"
        );
        // the regular probe stays as it was
        let a = test_encode_args(&HwAccel::vaapi(DEFAULT_VAAPI_DEVICE)).join(" ");
        assert!(a.ends_with("-frames:v 1 -c:v h264_vaapi -f null -"), "{a}");
    }

    #[test]
    fn encoder_labels_and_low_power_removal() {
        assert_eq!(
            lp(true, false).encoder_label("h264"),
            "h264_vaapi (low power)"
        );
        assert_eq!(lp(true, false).encoder_label("hevc"), "hevc_vaapi");
        assert_eq!(
            lp(false, true).encoder_label("hevc"),
            "hevc_vaapi (low power)"
        );
        assert_eq!(HwAccel::Software.encoder_label("hevc"), "libx264");
        assert_eq!(
            lp(true, true).without_low_power(),
            Some(HwAccel::vaapi(DEFAULT_VAAPI_DEVICE))
        );
        assert_eq!(lp(false, false).without_low_power(), None);
        assert_eq!(HwAccel::nvenc().without_low_power(), None);
    }

    #[test]
    fn vaapi_without_low_power_field_still_deserializes() {
        let hw: HwAccel =
            serde_json::from_str(r#"{"type":"vaapi","device":"/dev/dri/renderD128"}"#).unwrap();
        assert_eq!(hw, HwAccel::vaapi("/dev/dri/renderD128"));
        let json = serde_json::to_string(&lp(true, false)).unwrap();
        assert!(
            json.contains(r#""low_power":{"h264":true,"hevc":false}"#),
            "{json}"
        );
        assert!(json.contains(r#""opencl":false"#), "{json}");
    }

    #[test]
    fn nvenc_decodes_only_the_codecs_that_passed() {
        let hw = HwAccel::Nvenc {
            cuda_decode: vec!["h264".into(), "hevc".into()],
            opencl: true,
        };
        assert!(hw.cuda_decodes(Some("h264"), Some(8)));
        assert!(hw.cuda_decodes(Some("h264"), None));
        assert!(!hw.cuda_decodes(Some("h264"), Some(10)));
        assert!(hw.cuda_decodes(Some("hevc"), Some(10)));
        assert!(!hw.cuda_decodes(Some("av1"), Some(10)));
        assert!(!hw.cuda_decodes(None, None));
        assert!(!HwAccel::nvenc().cuda_decodes(Some("h264"), Some(8)));
        assert_eq!(hw.decode_step(), Some(CUDA_HW_DECODE));
        assert_eq!(HwAccel::nvenc().decode_step(), None);
        assert!(hw.opencl() && !hw.without_opencl().unwrap().opencl());
        // JSON written before #551
        let old: HwAccel = serde_json::from_str(r#"{"type":"nvenc"}"#).unwrap();
        assert_eq!(old, HwAccel::nvenc());
    }

    #[test]
    fn nvidia_probes_run_the_real_pipeline() {
        for (_, format, sample) in CUDA_SAMPLES {
            let a = cuda_test_args(format, sample).join(" ");
            assert!(
                a.contains(&format!("-threads 1 -f {format} -i data:")),
                "{a}"
            );
            assert!(
                a.ends_with(
                    "-vf scale_cuda=w=256:h=256:format=nv12 -frames:v 1 -c:v h264_nvenc -f null -"
                ),
                "{a}"
            );
        }
        let a = cuda_opencl_test_args().join(" ");
        assert!(
            a.contains("platform_vendor=NVIDIA Corporation -filter_hw_device ocl"),
            "{a}"
        );
    }

    #[test]
    fn low_power_env_values() {
        for v in ["0", "false", "OFF", " no "] {
            assert!(low_power_disabled(v), "{v}");
        }
        for v in ["1", "true", "on", ""] {
            assert!(!low_power_disabled(v), "{v}");
        }
    }
}
