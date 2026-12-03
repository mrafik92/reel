//! Software HDR → SDR tone mapping on a real ffmpeg (#410). Skips when ffmpeg or its `zscale`
//! filter (libzimg) is missing; CI's ffmpeg has both.

use reel_playback::HwAccel;
use reel_playback::decision::*;
use reel_playback::ffmpeg::{BuildParams, build_args};
use reel_playback::model::Hdr;
use std::path::{Path, PathBuf};
use std::process::Command;

mod common;
use common::have_ffmpeg;

fn have_zscale() -> bool {
    have_ffmpeg()
        && Command::new("ffmpeg")
            .args(["-hide_banner", "-filters"])
            .output()
            .is_ok_and(|o| {
                String::from_utf8_lossy(&o.stdout)
                    .lines()
                    .any(|l| l.split_whitespace().nth(1) == Some("zscale"))
            })
}

/// 8-bit H.264 tagged BT.2020 + PQ with no matrix: what a Dolby Vision profile 5 re-encode
/// without its RPU looks like (Midnight Mass in #410).
fn untagged_matrix_pq_source(dir: &Path) -> PathBuf {
    let mut c = Command::new("ffmpeg");
    c.args(["-hide_banner", "-loglevel", "error", "-y"])
        .args([
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=320x240:rate=25:duration=2",
        ])
        // tagged on the frames: newer ffmpeg ignores `-color_primaries`/`-color_trc` here
        .args([
            "-vf",
            "setparams=color_primaries=bt2020:color_trc=smpte2084",
        ])
        .args(["-c:v", "libx264", "-g", "25", "-pix_fmt", "yuv420p"]);
    common::ffmpeg_fixture(c, &dir.join("pq-no-matrix.mkv"))
}

fn tonemap_decision() -> PlaybackDecision {
    PlaybackDecision {
        mode: PlaybackMode::Transcode,
        video: VideoAction::Encode {
            codec: "h264".into(),
            width: 320,
            height: 240,
            bitrate_kbps: 500,
            tonemap: true,
        },
        audio: AudioAction::Copy,
        subtitle: SubtitleAction::None,
        reasons: vec![],
        video_index: Some(0),
        audio_index: None,
        subtitle_index: None,
    }
}

#[test]
fn tonemapping_a_source_without_a_matrix_tag_produces_segments() {
    if !have_zscale() {
        eprintln!("skipping: ffmpeg with zscale not available");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let src = untagged_matrix_pq_source(tmp.path());
    let d = tonemap_decision();
    // 10-bit HDR10 reads the samples as BT.2020; 8-bit "HDR10" (baked profile 5) as ICtCp
    for depth in [Some(10), Some(8), None] {
        let out = tmp.path().join(format!("out-{depth:?}"));
        std::fs::create_dir_all(&out).unwrap();
        let args = build_args(&BuildParams {
            input: src.to_str().unwrap(),
            decision: &d,
            hwaccel: &HwAccel::Software,
            source_video_codec: Some("h264"),
            source_hdr: Hdr::Hdr10,
            source_bit_depth: depth,
            burn_in: None,
            sw_decode: false,
            skip_vaapi_tonemap: false,
            start_segment: 0,
            segment_secs: 1,
            out_dir: &out,
        });
        let o = Command::new("ffmpeg").args(&args).output().unwrap();
        let stderr = String::from_utf8_lossy(&o.stderr);
        assert!(o.status.success(), "{depth:?}: {stderr}");
        assert!(!stderr.contains("no path between colorspaces"), "{stderr}");
        assert!(out.join("init.mp4").exists(), "{depth:?}: no init segment");
        assert!(
            out.join("seg_00000.m4s").exists(),
            "{depth:?}: no first segment"
        );
    }
}
