//! Debug snapshot of live sessions (#450). Needs a real ffmpeg/ffprobe; skips without them.

use reel_playback::debug::{StepDevice, StepKind, VariantState};
use reel_playback::decision::*;
use reel_playback::model::*;
use reel_playback::{HwAccel, SessionConfig, SessionManager, StartRequest};
use std::path::{Path, PathBuf};
use std::process::Command;

mod common;
use common::have_ffmpeg;

fn make_source(dir: &Path) -> PathBuf {
    let mut c = Command::new("ffmpeg");
    c.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=320x240:rate=25:duration=12",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=12",
        "-c:v",
        "libx264",
        "-g",
        "25",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "ac3",
        "-ac",
        "2",
    ]);
    common::ffmpeg_fixture(c, &dir.join("src.mkv"))
}

fn request(path: &Path, hdr: Hdr, tonemap: bool) -> StartRequest {
    let mut v = StreamInfo::new(0, StreamKind::Video, "h264");
    v.width = Some(320);
    v.height = Some(240);
    v.bit_depth = Some(8);
    v.hdr = hdr;
    let mut a = StreamInfo::new(1, StreamKind::Audio, "ac3");
    a.channels = Some(2);
    a.language = Some("eng".into());
    StartRequest {
        user_id: 1,
        device_id: None,
        file: FileInfo {
            id: 1,
            path: path.to_string_lossy().into(),
            container: Some("matroska,webm".into()),
            duration_s: Some(12.0),
            bitrate: Some(500_000),
        },
        streams: vec![v, a],
        decision: PlaybackDecision {
            mode: PlaybackMode::Transcode,
            video: VideoAction::Encode {
                codec: "h264".into(),
                width: 160,
                height: 120,
                bitrate_kbps: 300,
                tonemap,
            },
            audio: AudioAction::Encode {
                codec: "aac".into(),
                channels: 2,
                bitrate_kbps: 128,
            },
            subtitle: SubtitleAction::None,
            reasons: vec!["test".into()],
            video_index: Some(0),
            audio_index: Some(1),
            subtitle_index: None,
        },
        start_position_s: 0.0,
        user_max_streams: None,
        user_max_transcodes: None,
        user_agent: None,
    }
}

#[tokio::test]
async fn snapshot_of_a_software_transcode() {
    if !have_ffmpeg() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let src = make_source(tmp.path());
    let mgr = SessionManager::new(SessionConfig::new(tmp.path()), HwAccel::Software);
    let info = mgr
        .create_session(request(&src, Hdr::None, false))
        .await
        .unwrap();
    mgr.segment_path(&info.id, "seg_00000.m4s").await.unwrap();

    let d = mgr.debug(&info.id, Some(0.0), true).await.unwrap();
    assert_eq!(d.session_id, info.id);
    assert_eq!(d.reasons, vec!["test".to_string()]);
    assert!(d.details);
    let v = &d.variants[0];
    let steps: Vec<_> = v.pipeline.iter().map(|s| (s.kind, s.device)).collect();
    assert_eq!(
        steps,
        vec![
            (StepKind::Decode, StepDevice::Cpu),
            (StepKind::Scale, StepDevice::Cpu),
            (StepKind::Encode, StepDevice::Cpu),
            (StepKind::Encode, StepDevice::Cpu),
        ],
        "{:?}",
        v.pipeline
    );
    assert_eq!(v.pipeline[1].detail.as_deref(), Some("320×240 → 160×120"));
    assert_eq!(v.pipeline[2].name, "libx264");
    assert_eq!(v.pipeline[3].name, "aac (audio)");
    assert!(v.pipeline.iter().all(|s| !s.fallback && !s.failed));
    assert!(v.segments_done >= 1, "{v:?}");
    assert!(v.converted_until_s.unwrap() >= 4.0, "{v:?}");
    assert_eq!(v.ahead_s, v.converted_until_s);
    assert!(v.last_segment_age_s.is_some());
    assert_eq!(v.restarts, 0);
    assert!(v.last_error.is_none());
    let kinds: Vec<&str> = d.events.iter().map(|e| e.kind.as_str()).collect();
    assert_eq!(&kinds[..2], &["start", "ffmpeg_start"], "{:?}", d.events);
    // the colour probe ran once on the real file
    let video = d.source.video.as_ref().unwrap();
    assert!(video.probed, "{video:?}");
    assert_eq!(video.coded_width, Some(320));
    assert_eq!(video.fps, Some(25.0));
    assert!(video.flags.is_empty(), "{:?}", video.flags);
    assert_eq!(d.source.audio.as_deref(), Some("ac3 · 2 ch · eng"));
    assert!(d.server.cpus >= 1);
    assert_eq!(d.server.hwaccel, "software");
    mgr.shutdown().await;
}

/// A fake ffmpeg that fails like Midnight Mass did (#410).
fn failing_ffmpeg(dir: &Path) -> String {
    use std::os::unix::fs::PermissionsExt;
    let sh = dir.join("ffmpeg-fails.sh");
    std::fs::write(
        &sh,
        "#!/bin/sh\necho '[Parsed_zscale_0 @ 0x1] code 3074: no path between colorspaces' >&2\necho '[Parsed_zscale_0] code 3074: no path between colorspaces' >&2\nexit 1\n",
    )
    .unwrap();
    std::fs::set_permissions(&sh, std::fs::Permissions::from_mode(0o755)).unwrap();
    sh.to_string_lossy().into_owned()
}

#[tokio::test]
async fn snapshot_of_a_failing_tonemap() {
    if !have_ffmpeg() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let src = make_source(tmp.path());
    let mut cfg = SessionConfig::new(tmp.path());
    cfg.ffmpeg_path = failing_ffmpeg(tmp.path());
    let mgr = SessionManager::new(cfg, HwAccel::Software);
    let info = mgr
        .create_session(request(&src, Hdr::Hdr10, true))
        .await
        .unwrap();
    let err = mgr
        .segment_path(&info.id, "seg_00000.m4s")
        .await
        .unwrap_err();
    let shown = err.to_string();

    let d = mgr.debug(&info.id, None, true).await.unwrap();
    let v = &d.variants[0];
    assert_eq!(v.state, VariantState::Failed);
    assert_eq!(v.restarts, 2);
    let e = v.last_error.as_ref().unwrap();
    // the same id the client saw
    assert!(shown.contains(&e.diag), "{shown} / {}", e.diag);
    assert!(e.detail.as_deref().unwrap().contains("code 3074"));
    // the tone-map step is the one that failed
    let tm = v
        .pipeline
        .iter()
        .find(|s| s.kind == StepKind::Tonemap)
        .unwrap();
    assert!(
        tm.failed && tm.device == StepDevice::Cpu,
        "{:?}",
        v.pipeline
    );
    assert_eq!(tm.detail.as_deref(), Some("at 320×240"));
    let kinds: Vec<&str> = d.events.iter().map(|e| e.kind.as_str()).collect();
    assert!(
        kinds.contains(&"restart") && kinds.contains(&"error"),
        "{kinds:?}"
    );
    // events never carry ffmpeg's words
    assert!(d.events.iter().all(|e| !e.message.contains("3074")));
    // 8-bit with HDR10 tags is flagged without a probe too
    let flags = &d.source.video.as_ref().unwrap().flags;
    assert!(flags.contains(&"hdr_tags_8bit".to_string()), "{flags:?}");

    // a non-admin owner sees the diag id but not ffmpeg's stderr
    let d = mgr.debug(&info.id, None, false).await.unwrap();
    let e = d.variants[0].last_error.as_ref().unwrap();
    assert!(e.detail.is_none() && !e.diag.is_empty());
    assert!(!d.details);
    mgr.shutdown().await;
}

#[tokio::test]
async fn direct_play_has_no_variants() {
    let tmp = tempfile::tempdir().unwrap();
    let mgr = SessionManager::new(SessionConfig::new(tmp.path()), HwAccel::Software);
    let mut req = request(Path::new("/nonexistent/x.mp4"), Hdr::None, false);
    req.decision.mode = PlaybackMode::DirectPlay;
    req.decision.video = VideoAction::Copy;
    req.decision.audio = AudioAction::Copy;
    let info = mgr.create_session(req).await.unwrap();
    let d = mgr.debug(&info.id, None, false).await.unwrap();
    assert!(d.variants.is_empty());
    assert_eq!(d.events.len(), 1);
    assert!(d.events[0].message.contains("direct play"));
    assert!(matches!(
        mgr.debug("nope", None, false).await,
        Err(reel_playback::PlaybackError::SessionNotFound)
    ));
}
