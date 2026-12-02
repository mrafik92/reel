use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, ensure};
use reel_playback::{HwAccel, media::low_priority_command};
use tokio::{fs, time::MissedTickBehavior};

use crate::AppState;

use super::{COLUMNS, CURRENT, Generation, ROWS, enabled};

const TICK: Duration = Duration::from_secs(15);
const CLEANUP_INTERVAL: Duration = Duration::from_secs(15 * 60);
const TIME_LIMIT: Duration = Duration::from_secs(30 * 60);
const MAX_FRAMES: u32 = 1440;
const FRAME_WIDTH: u32 = 240;
const FRAME_HEIGHT: u32 = 136;

#[derive(sqlx::FromRow)]
struct Candidate {
    file_id: i64,
    path: String,
    size: i64,
    mtime: i64,
    duration_s: f64,
}

impl Candidate {
    fn generation(&self) -> Generation {
        let duration = self.duration_s.ceil() as u32;
        let interval_s = 10.max(duration.div_ceil(MAX_FRAMES));
        Generation {
            file_id: self.file_id,
            size: self.size,
            mtime: self.mtime,
            interval_s,
            frame_count: duration.div_ceil(interval_s),
        }
    }
}

pub(super) fn root(st: &AppState) -> PathBuf {
    st.config.data_dir.join("trickplay")
}

impl AppState {
    /// One low-priority worker per server. Scans add rows to the same queue as the initial backfill.
    pub fn spawn_trickplay(&self) {
        let st = self.clone();
        tokio::spawn(async move {
            let root = root(&st);
            let mut last_cleanup = None::<Instant>;
            loop {
                // Sleep between items, even if the previous job took longer than a tick.
                tokio::time::sleep(TICK).await;
                if last_cleanup.is_none_or(|last| last.elapsed() >= CLEANUP_INTERVAL) {
                    if let Err(e) = cleanup(&st, &root).await {
                        tracing::warn!("trickplay cleanup failed: {e}");
                    }
                    last_cleanup = Some(Instant::now());
                }
                if let Err(e) = work(&st, &root).await {
                    tracing::warn!("trickplay worker failed: {e}");
                }
            }
        });
    }
}

/// Remove staging data left by an interrupted server, and generations made obsolete by a
/// replacement or deletion. Cleanup and publication run on the same worker.
async fn cleanup(st: &AppState, root: &Path) -> Result<()> {
    fs::create_dir_all(root).await?;
    let keep: HashSet<_> =
        sqlx::query_as::<_, Generation>(sqlx::AssertSqlSafe(format!("SELECT t.* {CURRENT}")))
            .fetch_all(&st.db)
            .await?
            .into_iter()
            .map(Generation::directory)
            .collect();
    let mut entries = fs::read_dir(root).await?;
    while let Some(entry) = entries.next_entry().await? {
        if entry.file_type().await?.is_dir()
            && !keep.contains(entry.file_name().to_string_lossy().as_ref())
        {
            fs::remove_dir_all(entry.path()).await?;
        }
    }
    Ok(())
}

async fn may_run(st: &AppState) -> Result<bool, sqlx::Error> {
    Ok(!st.playback.has_transcodes() && enabled(&st.db).await?)
}

async fn work(st: &AppState, root: &Path) -> Result<()> {
    if !may_run(st).await? {
        return Ok(());
    }
    let Some(candidate) = sqlx::query_as::<_, Candidate>(
        "SELECT f.id AS file_id, f.path, f.size, f.mtime, f.duration_s
         FROM media_files f
         LEFT JOIN trickplay_files t ON t.file_id = f.id AND t.size = f.size AND t.mtime = f.mtime
         WHERE f.duration_s > 0
           AND EXISTS (SELECT 1 FROM streams s WHERE s.file_id = f.id AND s.kind = 'video')
           AND (t.file_id IS NULL OR (t.frame_count = 0 AND t.retry_at <= unixepoch()))
         ORDER BY f.id LIMIT 1",
    )
    .fetch_optional(&st.db)
    .await?
    else {
        return Ok(());
    };
    let mut generation = candidate.generation();
    let staging = root.join(".building");
    remove_dir(&staging).await?;
    fs::create_dir_all(&staging).await?;

    let result = generate(st, &candidate, generation, &staging).await;
    match result {
        Ok(false) => return remove_dir(&staging).await, // yielded to playback or disabled
        Ok(true) => {
            let destination = root.join(generation.directory());
            remove_dir(&destination).await?;
            fs::rename(&staging, &destination).await?;
        }
        Err(e) => {
            tracing::warn!(
                file_id = generation.file_id,
                "trickplay generation failed: {e}"
            );
            generation.frame_count = 0;
            remove_dir(&staging).await?;
        }
    }

    // The scanner can replace or delete a file while ffmpeg reads it. Only commit when the
    // fingerprint still matches. The sweep collects a published directory if this write loses.
    sqlx::query(
        "INSERT INTO trickplay_files (file_id, size, mtime, interval_s, frame_count, retry_at)
         SELECT id, size, mtime, ?, ?, unixepoch() + 86400
         FROM media_files WHERE id = ? AND size = ? AND mtime = ?
         ON CONFLICT(file_id) DO UPDATE SET size = excluded.size, mtime = excluded.mtime,
           interval_s = excluded.interval_s, frame_count = excluded.frame_count,
           retry_at = excluded.retry_at",
    )
    .bind(generation.interval_s)
    .bind(generation.frame_count)
    .bind(generation.file_id)
    .bind(generation.size)
    .bind(generation.mtime)
    .execute(&st.db)
    .await?;
    Ok(())
}

async fn remove_dir(path: &Path) -> Result<()> {
    match fs::remove_dir_all(path).await {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

async fn generate(
    st: &AppState,
    candidate: &Candidate,
    generation: Generation,
    staging: &Path,
) -> Result<bool> {
    ensure!(
        Path::new(&candidate.path).is_absolute(),
        "expected a local file"
    );
    let (hw, software_decode) = st.playback.hwaccel_for_file(candidate.file_id);
    // VAAPI can decode into software frames for the JPEG filter graph. QSV's playback path
    // keeps frames in hardware surfaces for its encoder and uses a different filter graph.
    if let (false, HwAccel::Vaapi { device, .. }) = (software_decode, hw) {
        match render(st, candidate, generation, staging, Some(&device)).await {
            Ok(done) => return Ok(done),
            Err(_) => {
                remove_dir(staging).await?;
                fs::create_dir(staging).await?;
            }
        }
    }
    render(st, candidate, generation, staging, None).await
}

async fn render(
    st: &AppState,
    candidate: &Candidate,
    generation: Generation,
    staging: &Path,
    vaapi_device: Option<&str>,
) -> Result<bool> {
    if !may_run(st).await? {
        return Ok(false);
    }
    let mut cmd = low_priority_command(&st.playback.config().ffmpeg_path);
    cmd.args(["-nostdin", "-v", "error", "-xerror", "-filter_threads", "1"]);
    if let Some(device) = vaapi_device {
        cmd.args(["-hwaccel", "vaapi", "-hwaccel_device", device]);
    }
    // Sample the preceding keyframe at each tick. Extend the last frame to the probed
    // duration when the final GOP runs past the last sampled keyframe.
    let filters = format!(
        "fps=1/{}:start_time=0:round=up,\
         scale={FRAME_WIDTH}:{FRAME_HEIGHT}:force_original_aspect_ratio=decrease:force_divisible_by=2,\
         pad={FRAME_WIDTH}:{FRAME_HEIGHT}:(ow-iw)/2:(oh-ih)/2,setsar=1,\
         tpad=stop_mode=clone:stop=-1,trim=end_frame={},tile={COLUMNS}x{ROWS}",
        generation.interval_s, generation.frame_count
    );
    let mut child = cmd
        .args([
            "-protocol_whitelist",
            "file",
            "-threads",
            "2",
            "-skip_frame",
            "nokey",
            "-i",
        ])
        .arg(&candidate.path)
        .args([
            "-map",
            "0:V:0",
            "-vf",
            &filters,
            "-threads",
            "1",
            "-q:v",
            "5",
            "-start_number",
            "1",
        ])
        .arg(staging.join("%d.jpg"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .context("could not start ffmpeg")?;
    let mut poll = tokio::time::interval(Duration::from_secs(1));
    poll.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let deadline = tokio::time::sleep(TIME_LIMIT);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            status = child.wait() => {
                let status = status?;
                ensure!(status.success(), "ffmpeg exited with {status}");
                for sheet in 1..=generation.sheets() {
                    let metadata = fs::metadata(staging.join(format!("{sheet}.jpg"))).await?;
                    ensure!(metadata.len() > 0, "empty sprite sheet");
                }
                return Ok(true);
            }
            _ = &mut deadline => {
                child.kill().await?;
                anyhow::bail!("ffmpeg timed out");
            }
            _ = poll.tick() => {
                if !may_run(st).await? {
                    child.kill().await?;
                    return Ok(false);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Router,
        body::Body,
        http::{Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use reel_auth::{AuthOptions, Device, NewUser, Role, password::HashParams};
    use tower::ServiceExt;

    async fn request(
        app: &Router,
        path: &str,
        token: Option<&str>,
        patch: bool,
    ) -> axum::response::Response {
        let mut req = Request::builder().uri(path);
        if let Some(token) = token {
            req = req.header("authorization", format!("Bearer {token}"));
        }
        let req = if patch {
            req.method("PATCH")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"enabled":false}"#))
        } else {
            req.body(Body::empty())
        };
        app.clone().oneshot(req.unwrap()).await.unwrap()
    }

    #[tokio::test]
    async fn backfills_tiled_sprites_enforces_access_and_cleans_deleted_files() {
        let tmp = tempfile::tempdir().unwrap();
        let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
        let st = AppState::new(
            db.clone(),
            reel_core::Config {
                data_dir: tmp.path().join("data"),
                require_admin_2fa: false,
                ..Default::default()
            },
        )
        .with_auth_options(AuthOptions {
            hash: HashParams {
                memory_kib: Some(1024),
                iterations: Some(1),
            },
            ..Default::default()
        });

        let source = tmp.path().join("video.mp4");
        let fixture = tokio::process::Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=160x90:r=2:d=251",
                "-c:v",
                "libx264",
                "-threads",
                "1",
                "-g",
                "4",
                "-preset",
                "ultrafast",
            ])
            .arg(&source)
            .status()
            .await
            .unwrap();
        assert!(fixture.success());
        sqlx::raw_sql(
            "INSERT INTO libraries (id, name, kind) VALUES (1, 'Movies', 'movies');
             INSERT INTO media_items (id, library_id, kind, title) VALUES (2, 1, 'movie', 'Test movie');",
        ).execute(&db).await.unwrap();
        sqlx::query(
            "INSERT INTO media_files (id, item_id, path, size, mtime, duration_s)
                     VALUES (3, 2, ?, 100, 1, 251)",
        )
        .bind(source.to_str().unwrap())
        .execute(&db)
        .await
        .unwrap();
        sqlx::query("INSERT INTO streams (file_id, idx, kind) VALUES (3, 0, 'video')")
            .execute(&db)
            .await
            .unwrap();

        let pw = "correct horse battery";
        st.auth.setup("admin", pw).await.unwrap();
        let user = st
            .auth
            .create_user(NewUser {
                username: "viewer".into(),
                password: pw.into(),
                role: Role::User,
                library_ids: vec![1],
                all_libraries: false,
                limits: Default::default(),
            })
            .await
            .unwrap();
        let admin = st.auth.login("admin", pw, Device::default()).await.unwrap();
        let viewer = st
            .auth
            .login("viewer", pw, Device::default())
            .await
            .unwrap();
        let app = crate::app(st.clone());
        let index = "/api/v1/playback/3/trickplay";
        let settings = "/api/v1/admin/trickplay";

        assert_eq!(
            request(&app, index, None, false).await.status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            request(&app, index, Some(&viewer.token), false)
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            request(&app, settings, Some(&viewer.token), true)
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
        work(&st, &root(&st)).await.unwrap();
        let response = request(&app, index, Some(&viewer.token), false).await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let index_json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let sheets = index_json["sheets"].as_array().unwrap();
        assert_eq!(index_json["frame_count"], 26);
        assert_eq!(sheets.len(), 2);

        let last = sheets[1].as_str().unwrap();
        let sprite = request(&app, last, None, false).await;
        assert_eq!(sprite.status(), StatusCode::OK);
        assert_eq!(sprite.headers()["content-type"], "image/jpeg");
        assert!(
            sprite
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .starts_with(&[0xff, 0xd8])
        );
        let tampered = last.replacen("/trickplay/2?", "/trickplay/1?", 1);
        assert_eq!(
            request(&app, &tampered, None, false).await.status(),
            StatusCode::UNAUTHORIZED
        );

        sqlx::query("DELETE FROM library_access WHERE user_id = ?")
            .bind(user.id)
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(
            request(&app, last, None, false).await.status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            request(&app, settings, Some(&admin.token), true)
                .await
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            request(&app, index, Some(&admin.token), false)
                .await
                .status(),
            StatusCode::NOT_FOUND
        );

        sqlx::query("DELETE FROM media_items WHERE id = 2")
            .execute(&db)
            .await
            .unwrap();
        cleanup(&st, &root(&st)).await.unwrap();
        assert!(
            fs::read_dir(root(&st))
                .await
                .unwrap()
                .next_entry()
                .await
                .unwrap()
                .is_none()
        );
    }
}
