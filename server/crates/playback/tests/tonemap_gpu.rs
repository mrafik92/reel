//! GPU tone mapping on a real ffmpeg and GPU (#449): `tonemap_opencl` on VAAPI frames, and the CPU
//! fallback after a GPU downscale. Each test skips unless the VAAPI render node works (and, for
//! OpenCL, ffmpeg's `tonemap_opencl` with an OpenCL runtime passes the startup test), so they run on
//! a machine with an Intel GPU, such as CT 113, and skip on CI's runners.

use reel_playback::HwAccel;
use reel_playback::decision::*;
use reel_playback::ffmpeg::{BuildParams, Tonemap, build_args, tonemapper};
use reel_playback::hwaccel::{DEFAULT_VAAPI_DEVICE, LowPower, opencl_test_args, test_encode_args};
use reel_playback::model::Hdr;
use std::path::{Path, PathBuf};
use std::process::Command;

mod common;
use common::have_ffmpeg;

fn ffmpeg_ok(args: &[String]) -> bool {
    Command::new("ffmpeg")
        .args(args)
        .output()
        .is_ok_and(|o| o.status.success())
}

fn have_vaapi() -> bool {
    have_ffmpeg()
        && Path::new(DEFAULT_VAAPI_DEVICE).exists()
        && ffmpeg_ok(&test_encode_args(&HwAccel::vaapi(DEFAULT_VAAPI_DEVICE)))
}

fn have_opencl() -> bool {
    have_vaapi() && ffmpeg_ok(&opencl_test_args(DEFAULT_VAAPI_DEVICE))
}

fn vaapi(opencl: bool) -> HwAccel {
    HwAccel::Vaapi {
        device: DEFAULT_VAAPI_DEVICE.into(),
        low_power: LowPower::default(),
        opencl,
    }
}

/// 10-bit HEVC tagged BT.2020 + PQ with no mastering display or light level metadata at all, like
/// Chainsaw Man in #449. 1920×804 checks a height that isn't a multiple of 8 (#447).
fn hdr10_without_metadata(dir: &Path) -> PathBuf {
    let mut c = Command::new("ffmpeg");
    c.args(["-hide_banner", "-loglevel", "error", "-y"])
        .args([
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1920x804:rate=24:duration=2",
        ])
        .args([
            "-vf",
            "setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc,format=yuv420p10le",
        ])
        .args(["-c:v", "libx265", "-x265-params", "log-level=error"])
        .args([
            "-color_primaries",
            "bt2020",
            "-color_trc",
            "smpte2084",
            "-colorspace",
            "bt2020nc",
        ]);
    common::ffmpeg_fixture(c, &dir.join("hdr10-no-metadata.mkv"))
}

fn decision() -> PlaybackDecision {
    PlaybackDecision {
        mode: PlaybackMode::Transcode,
        video: VideoAction::Encode {
            codec: "h264".into(),
            width: 1920,
            height: 804,
            bitrate_kbps: 4000,
            tonemap: true,
        },
        audio: AudioAction::None,
        subtitle: SubtitleAction::None,
        reasons: vec![],
        video_index: Some(0),
        audio_index: None,
        subtitle_index: None,
    }
}

/// Run the session's ffmpeg command; returns (success, stderr).
fn transcode(src: &Path, out: &Path, hw: &HwAccel, skip_vaapi_tonemap: bool) -> (bool, String) {
    std::fs::create_dir_all(out).unwrap();
    let d = decision();
    let p = BuildParams {
        input: src.to_str().unwrap(),
        decision: &d,
        hwaccel: hw,
        source_video_codec: Some("hevc"),
        source_hdr: Hdr::Hdr10,
        source_bit_depth: Some(10),
        burn_in: None,
        sw_decode: false,
        skip_vaapi_tonemap,
        start_segment: 0,
        segment_secs: 1,
        out_dir: out,
    };
    let o = Command::new("ffmpeg")
        .args(build_args(&p))
        .output()
        .unwrap();
    (
        o.status.success(),
        String::from_utf8_lossy(&o.stderr).into_owned(),
    )
}

fn assert_segments(out: &Path, stderr: &str) {
    assert!(out.join("init.mp4").exists(), "no init segment: {stderr}");
    assert!(
        out.join("seg_00000.m4s").exists(),
        "no first segment: {stderr}"
    );
}

#[test]
fn tonemap_vaapi_failing_on_missing_metadata_names_itself() {
    // the session's ladder recognises the failure by the filter's name in the error
    if !have_vaapi() {
        eprintln!("skipping: no working VAAPI device");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let src = hdr10_without_metadata(tmp.path());
    let (ok, stderr) = transcode(&src, &tmp.path().join("vaapi"), &vaapi(false), false);
    if !ok {
        assert!(stderr.contains("tonemap_vaapi"), "{stderr}");
    }
}

#[test]
fn opencl_tonemaps_hdr10_without_metadata_on_the_gpu() {
    if !have_opencl() {
        eprintln!("skipping: no VAAPI device with OpenCL tone-mapping");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let src = hdr10_without_metadata(tmp.path());
    let hw = vaapi(true);
    let out = tmp.path().join("opencl");
    let (ok, stderr) = transcode(&src, &out, &hw, true);
    assert!(ok, "{stderr}");
    assert_segments(&out, &stderr);
}

#[test]
fn without_opencl_the_cpu_tonemaps_after_a_gpu_downscale() {
    if !have_vaapi() {
        eprintln!("skipping: no working VAAPI device");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let src = hdr10_without_metadata(tmp.path());
    let hw = vaapi(false);
    let d = decision();
    let out = tmp.path().join("cpu");
    let p = BuildParams {
        input: "x",
        decision: &d,
        hwaccel: &hw,
        source_video_codec: Some("hevc"),
        source_hdr: Hdr::Hdr10,
        source_bit_depth: Some(10),
        burn_in: None,
        sw_decode: false,
        skip_vaapi_tonemap: true,
        start_segment: 0,
        segment_secs: 1,
        out_dir: &out,
    };
    assert_eq!(tonemapper(&p), Some(Tonemap::Cpu));
    let (ok, stderr) = transcode(&src, &out, &hw, true);
    assert!(ok, "{stderr}");
    assert_segments(&out, &stderr);
}
