//! Skip markers for local episodes. The periodic worker visits one changed season at a time.

use std::{path::Path as FsPath, time::Duration};

use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, SqlitePool, Transaction};
use utoipa::ToSchema;

use crate::{
    AppState,
    auth::AdminUser,
    error::{ApiError, ApiResult, ErrorBody},
    skip_audio::{self, Frame, HZ},
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema, sqlx::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
pub enum Kind {
    Intro,
    Credits,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema, sqlx::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
pub enum Source {
    Chapter,
    Audio,
    Manual,
}

#[derive(Clone, Copy, Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct Marker {
    pub kind: Kind,
    pub start_s: f64,
    pub end_s: f64,
    pub source: Source,
    pub confidence: f64,
}

pub async fn for_playback(
    db: &SqlitePool,
    file: i64,
    item: i64,
) -> Result<Vec<Marker>, sqlx::Error> {
    sqlx::query_as(
        "SELECT m.kind, m.start_s, m.end_s, m.source, m.confidence
         FROM skip_markers m JOIN media_files f ON f.id = m.file_id
         WHERE m.file_id = ?1 AND m.item_id = ?2 AND m.source != 'disabled' AND m.end_s <= f.duration_s
           AND (m.source = 'manual' OR (
                (SELECT enabled FROM skip_detection_settings WHERE id = 1)
                AND m.mtime = f.mtime AND m.size = f.size
                AND NOT EXISTS (SELECT 1 FROM media_file_links l WHERE l.file_id = f.id)
                AND NOT EXISTS (
                     SELECT 1 FROM skip_markers o WHERE o.file_id = m.file_id
                     AND o.item_id = m.item_id AND o.kind = m.kind AND o.source IN ('manual', 'disabled')
                )))",
    )
    .bind(file)
    .bind(item)
    .fetch_all(db)
    .await
}

#[derive(Deserialize, Serialize, ToSchema)]
pub struct DetectionSettings {
    pub enabled: bool,
}

async fn enabled(db: &SqlitePool) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT enabled FROM skip_detection_settings WHERE id = 1")
        .fetch_one(db)
        .await
}

#[utoipa::path(get, path = "/admin/skip-detection",
    responses((status = 200, body = DetectionSettings)))]
pub async fn get_settings(
    State(st): State<AppState>,
    _admin: AdminUser,
) -> ApiResult<Json<DetectionSettings>> {
    Ok(Json(DetectionSettings {
        enabled: enabled(&st.db).await?,
    }))
}

#[utoipa::path(put, path = "/admin/skip-detection", request_body = DetectionSettings,
    responses((status = 200, body = DetectionSettings)))]
pub async fn put_settings(
    State(st): State<AppState>,
    _admin: AdminUser,
    Json(body): Json<DetectionSettings>,
) -> ApiResult<Json<DetectionSettings>> {
    sqlx::query("UPDATE skip_detection_settings SET enabled = ? WHERE id = 1")
        .bind(body.enabled)
        .execute(&st.db)
        .await?;
    Ok(Json(body))
}

#[derive(Deserialize, ToSchema)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Override {
    Set { start_s: f64, end_s: f64 },
    Clear,
    Automatic,
}

#[utoipa::path(put, path = "/admin/skip-markers/{file_id}/{item_id}/{kind}",
    params(("file_id" = i64, Path), ("item_id" = i64, Path), ("kind" = Kind, Path)),
    request_body = Override, responses((status = 204), (status = 400, body = ErrorBody),
      (status = 404, body = ErrorBody)))]
pub async fn put_marker(
    State(st): State<AppState>,
    _admin: AdminUser,
    Path((file, item, kind)): Path<(i64, i64, Kind)>,
    Json(body): Json<Override>,
) -> ApiResult<StatusCode> {
    let mut tx = st.db.begin_with("BEGIN IMMEDIATE").await?;
    let duration: Option<f64> = sqlx::query_scalar(
        "SELECT f.duration_s FROM media_files f JOIN media_items i ON i.id = ?2 AND i.kind = 'episode'
         WHERE f.id = ?1 AND (f.item_id = i.id OR EXISTS (
             SELECT 1 FROM media_file_links l WHERE l.file_id = f.id AND l.item_id = i.id))",
    ).bind(file).bind(item).fetch_optional(&mut *tx).await?.ok_or(ApiError::NotFound)?;
    let (source, start, end) = match body {
        Override::Set { start_s, end_s } => {
            if !(start_s >= 0. && end_s > start_s && duration.is_some_and(|d| end_s <= d)) {
                return Err(ApiError::BadRequest(
                    "range must be inside the media duration".into(),
                ));
            }
            ("manual", Some(start_s), Some(end_s))
        }
        Override::Clear => ("disabled", None, None),
        Override::Automatic => ("", None, None),
    };
    sqlx::query(
        "DELETE FROM skip_markers WHERE file_id = ? AND item_id = ? AND kind = ?
                AND source IN ('manual', 'disabled')",
    )
    .bind(file)
    .bind(item)
    .bind(kind)
    .execute(&mut *tx)
    .await?;
    if !source.is_empty() {
        sqlx::query(
            "INSERT INTO skip_markers (file_id, item_id, kind, source, start_s, end_s, confidence)
                     VALUES (?, ?, ?, ?, ?, ?, 1)",
        )
        .bind(file)
        .bind(item)
        .bind(kind)
        .bind(source)
        .bind(start)
        .bind(end)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

const SEASON_FILES: &str =
    "SELECT i.parent_id AS season, i.id AS item, f.id AS id, f.path, f.size, f.mtime, f.duration_s AS duration
     FROM media_items i JOIN media_files f ON f.item_id = i.id
     WHERE i.kind = 'episode' AND i.parent_id IS NOT NULL AND f.duration_s > 0
       AND NOT EXISTS (SELECT 1 FROM media_file_links l WHERE l.file_id = f.id)";

#[derive(sqlx::FromRow)]
struct EpisodeFile {
    item: i64,
    id: i64,
    path: String,
    size: i64,
    mtime: i64,
    duration: f64,
}

#[derive(Default)]
struct Detected {
    marker: Option<Marker>,
    audio: Vec<Option<Frame>>,
    offset: f64,
}

fn chapter_kind(title: &str) -> Option<Kind> {
    let normalized = title.trim().to_ascii_lowercase();
    let mut words = normalized
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty());
    let first = words.next()?;
    let qualifier = words
        .next()
        .filter(|word| !word.bytes().all(|c| c.is_ascii_digit()));
    match (first, qualifier) {
        ("intro" | "opening" | "op", None | Some("theme" | "song")) => Some(Kind::Intro),
        ("credits" | "ending" | "ed", None | Some("theme" | "song" | "roll"))
        | ("end" | "closing", Some("credits")) => Some(Kind::Credits),
        _ => None,
    }
}

fn chapter_marker(
    chapters: &[reel_scanner::probe::Chapter],
    kind: Kind,
    duration: f64,
) -> Option<Marker> {
    let chapter = chapters
        .iter()
        .find(|c| chapter_kind(&c.title) == Some(kind) && c.start_s < duration)?;
    Some(Marker {
        kind,
        start_s: chapter.start_s,
        end_s: chapter.end_s.min(duration),
        source: Source::Chapter,
        confidence: 1.,
    })
}

fn audio_range(asset: &Detected, start: usize, len: usize, kind: Kind, confidence: f64) -> Marker {
    Marker {
        kind,
        start_s: asset.offset + start as f64 / HZ as f64,
        end_s: asset.offset + (start + len) as f64 / HZ as f64,
        source: Source::Audio,
        confidence,
    }
}

fn compare(files: &[EpisodeFile], detection: &mut [Detected], kind: Kind) {
    let mut matches: Vec<Option<(usize, Marker)>> = vec![None; files.len()];
    for (i, a) in detection.iter().enumerate() {
        for (j, b) in detection.iter().enumerate().skip(i + 1) {
            // Different encodes of the same episode aren't evidence of a shared segment.
            if files[i].item == files[j].item {
                continue;
            }
            let max_s = if kind == Kind::Intro { 180 } else { 210 };
            let Some(m) = skip_audio::longest(&a.audio, &b.audio, max_s) else {
                continue;
            };
            let a_range = audio_range(a, m.a, m.len, kind, m.confidence);
            let b_range = audio_range(b, m.b, m.len, kind, m.confidence);
            if kind == Kind::Credits
                && (files[i].duration - a_range.end_s > 100.
                    || files[j].duration - b_range.end_s > 100.)
            {
                continue;
            }
            for (index, range) in [(i, a_range), (j, b_range)] {
                if matches[index].is_none_or(|(len, _)| m.len > len) {
                    matches[index] = Some((m.len, range));
                }
            }
        }
    }
    for (entry, matched) in detection.iter_mut().zip(matches) {
        if entry.marker.is_none() {
            entry.marker = matched.map(|(_, m)| m);
        }
    }
}

fn busy(st: &AppState) -> bool {
    st.playback.has_transcodes()
}

pub fn spawn(st: AppState) {
    tokio::spawn(async move {
        loop {
            let delay = match process_next(&st).await {
                Ok(true) => Duration::from_secs(8),
                Ok(false) => Duration::from_secs(45),
                Err(error) => {
                    tracing::warn!(%error, "skip detection pass failed");
                    Duration::from_secs(60)
                }
            };
            tokio::time::sleep(delay).await;
        }
    });
}

async fn process_next(st: &AppState) -> Result<bool, sqlx::Error> {
    if busy(st) || !enabled(&st.db).await? {
        return Ok(false);
    }
    // Sort before concatenating so the signature is independent of SQLite's query plan.
    let candidate = format!(
        "WITH candidates AS (
           SELECT season, group_concat(id || ':' || item || ':' || size || ':' || mtime, ',') AS signature
           FROM ({SEASON_FILES} ORDER BY id LIMIT -1) GROUP BY season
         )
         SELECT c.season, c.signature FROM candidates c
         LEFT JOIN skip_detection_seasons s ON s.season_id = c.season
         WHERE s.signature IS NULL OR s.signature != c.signature ORDER BY c.season LIMIT 1"
    );
    let Some((season, signature)) =
        sqlx::query_as::<_, (i64, String)>(sqlx::AssertSqlSafe(candidate))
            .fetch_optional(&st.db)
            .await?
    else {
        return Ok(false);
    };
    let files: Vec<EpisodeFile> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT * FROM ({SEASON_FILES}) WHERE season = ? ORDER BY id"
    )))
    .bind(season)
    .fetch_all(&st.db)
    .await?;
    let mut intros = Vec::new();
    let mut credits = Vec::new();
    let have_peers = files
        .first()
        .is_some_and(|first| files.iter().any(|file| file.item != first.item));
    let ffprobe = &st.playback.config().ffprobe_path;
    let ffmpeg = &st.playback.config().ffmpeg_path;
    for file in &files {
        if busy(st) || !enabled(&st.db).await? {
            return Ok(false);
        }
        let chapters = reel_scanner::probe::chapters(ffprobe, FsPath::new(&file.path))
            .await
            .unwrap_or_default();
        intros.push(Detected {
            marker: chapter_marker(&chapters, Kind::Intro, file.duration),
            ..Default::default()
        });
        credits.push(Detected {
            marker: chapter_marker(&chapters, Kind::Credits, file.duration),
            ..Default::default()
        });
    }
    for (kind, detected) in [(Kind::Intro, &mut intros), (Kind::Credits, &mut credits)] {
        if !have_peers || detected.iter().all(|d| d.marker.is_some()) {
            continue;
        }
        for (file, entry) in files.iter().zip(detected.iter_mut()) {
            if busy(st) || !enabled(&st.db).await? {
                return Ok(false);
            }
            let half = file.duration / 2.;
            let (start, length) = match kind {
                Kind::Intro => (0., half.min(600.)),
                Kind::Credits => (file.duration - half.min(480.), half.min(480.)),
            };
            entry.offset = start;
            // Keep checking playback while FFmpeg is active; dropping the future stops its child.
            let decode = skip_audio::decode(ffmpeg, &file.path, start, length);
            tokio::pin!(decode);
            loop {
                tokio::select! {
                    audio = &mut decode => { entry.audio = audio.unwrap_or_default(); break; }
                    () = tokio::time::sleep(Duration::from_secs(1)) => {
                        if busy(st) || !enabled(&st.db).await? { return Ok(false); }
                    }
                }
            }
        }
        compare(&files, detected, kind);
    }
    let mut tx = st.db.begin_with("BEGIN IMMEDIATE").await?;
    // A rescan during analysis invalidates these results. Try the season again on a later pass.
    let current = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(format!(
        "SELECT group_concat(id || ':' || item || ':' || size || ':' || mtime, ',')
         FROM (SELECT * FROM ({SEASON_FILES}) WHERE season = ? ORDER BY id LIMIT -1)"
    )))
    .bind(season)
    .fetch_one(&mut *tx)
    .await?;
    if signature != current {
        return Ok(true);
    }
    for ((file, intro), credits) in files.iter().zip(intros).zip(credits) {
        save(&mut tx, file, [intro.marker, credits.marker]).await?;
    }
    sqlx::query(
        "INSERT INTO skip_detection_seasons VALUES (?, ?) ON CONFLICT(season_id)
                 DO UPDATE SET signature = excluded.signature",
    )
    .bind(season)
    .bind(signature)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}

async fn save(
    tx: &mut Transaction<'_, Sqlite>,
    file: &EpisodeFile,
    markers: [Option<Marker>; 2],
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM skip_markers WHERE file_id = ? AND item_id = ? AND source IN ('chapter', 'audio')")
        .bind(file.id).bind(file.item).execute(&mut **tx).await?;
    for m in markers.into_iter().flatten() {
        sqlx::query("INSERT INTO skip_markers (file_id, item_id, size, mtime, kind, source, start_s, end_s, confidence)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(file.id).bind(file.item).bind(file.size).bind(file.mtime)
            .bind(m.kind).bind(m.source).bind(m.start_s).bind(m.end_s).bind(m.confidence)
            .execute(&mut **tx).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::Write,
        process::{Command, Stdio},
    };

    #[test]
    fn recognises_chapter_titles_without_matching_plot_chapters() {
        for title in ["Intro", " Opening Theme ", "OP 1"] {
            // Numbered themes are as common as the unnumbered form.
            assert_eq!(chapter_kind(title), Some(Kind::Intro), "{title}");
        }
        for title in ["Credits", "End Credits", "Ending Song", "ED"] {
            assert_eq!(chapter_kind(title), Some(Kind::Credits), "{title}");
        }
        for title in [
            "Introduction to the case",
            "The Opening",
            "Post-credits",
            "Operations",
        ] {
            assert_eq!(chapter_kind(title), None, "{title}");
        }
    }

    fn media(path: &FsPath, before: usize, variation: usize, metadata: Option<&FsPath>) {
        let frequencies = [100., 160., 250., 400., 630., 990., 1300., 1680.];
        let mut ffmpeg = Command::new("ffmpeg");
        ffmpeg.args([
            "-v", "error", "-f", "s16le", "-ar", "4000", "-ac", "1", "-i", "pipe:0",
        ]);
        if let Some(meta) = metadata {
            ffmpeg
                .arg("-i")
                .arg(meta)
                .args(["-map_metadata", "1", "-map_chapters", "1"]);
        }
        let mut child = ffmpeg
            .args(["-c:a", "flac"])
            .arg(path)
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        let mut pcm = Vec::new();
        // 70 seconds, with a different lead-in and a common intro and ending at different offsets.
        for n in 0..70 * 4000 {
            let frame = n / 2000;
            let step = if (before..before + 30).contains(&frame) {
                frame - before
            } else if (104 - before..130 - before).contains(&frame) {
                7 + 3 * (frame - (104 - before))
            } else {
                23 + variation
            };
            let f = frequencies[(step * 5 + step / 7) % frequencies.len()];
            let g = frequencies[(step * 3 + step / 11 + 1) % frequencies.len()];
            let t = n as f64 / 4000.;
            let wave =
                (std::f64::consts::TAU * f * t).sin() + 0.6 * (std::f64::consts::TAU * g * t).sin();
            pcm.extend((((7000. - 800. * variation as f64) * wave).round() as i16).to_le_bytes());
        }
        child.stdin.take().unwrap().write_all(&pcm).unwrap();
        assert!(child.wait().unwrap().success());
    }

    #[tokio::test]
    async fn detects_a_season_from_audio_and_keeps_chapters_first() {
        let tmp = tempfile::tempdir().unwrap();
        let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            "INSERT INTO libraries (id, name, kind) VALUES (1, 'Test', 'shows');
             INSERT INTO media_items (id, library_id, kind, title) VALUES (1, 1, 'season', 'Season');
             INSERT INTO media_items (id, library_id, kind, parent_id, title, episode_no) VALUES
               (2, 1, 'episode', 1, 'One', 1), (3, 1, 'episode', 1, 'Two', 2),
               (4, 1, 'episode', 1, 'Three', 3);",
        ).execute(&db).await.unwrap();
        let metadata = tmp.path().join("chapters.txt");
        std::fs::write(
            &metadata,
            ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=2250\nEND=17300\ntitle=Opening",
        )
        .unwrap();
        for (index, before) in [5, 7, 9].into_iter().enumerate() {
            let path = tmp.path().join(format!("{index}.mka"));
            media(
                &path,
                before,
                index,
                (index == 0).then_some(metadata.as_path()),
            );
            let id = index as i64 + 2;
            sqlx::query(
                "INSERT INTO media_files (id, item_id, path, size, mtime, duration_s)
                         VALUES (?1, ?1, ?2, 1, 1, 70)",
            )
            .bind(id)
            .bind(path.to_str().unwrap())
            .execute(&db)
            .await
            .unwrap();
        }
        let st = AppState::new(
            db.clone(),
            reel_core::Config {
                data_dir: tmp.path().join("data"),
                ..Default::default()
            },
        );
        assert!(process_next(&st).await.unwrap());
        assert!(!process_next(&st).await.unwrap());
        for (id, before) in [(2, 2.5), (3, 3.5), (4, 4.5)] {
            let markers = for_playback(&db, id, id).await.unwrap();
            let intro = markers
                .iter()
                .find(|m| m.kind == Kind::Intro)
                .expect("intro");
            let credits = markers
                .iter()
                .find(|m| m.kind == Kind::Credits)
                .expect("credits");
            assert_eq!(
                intro.source,
                if id == 2 {
                    Source::Chapter
                } else {
                    Source::Audio
                }
            );
            assert_eq!(credits.source, Source::Audio);
            assert!((intro.start_s - before).abs() <= 0.5, "{intro:?}");
            assert!((intro.end_s - (before + 15.)).abs() <= 0.5, "{intro:?}");
            assert!(
                (credits.start_s - (52. - before)).abs() <= 0.5,
                "{credits:?}"
            );
            assert!((credits.end_s - (65. - before)).abs() <= 0.5, "{credits:?}");
        }
        // Losing a peer changes the signature and removes audio-backed ranges.
        sqlx::query("DELETE FROM media_files WHERE id IN (3, 4)")
            .execute(&db)
            .await
            .unwrap();
        assert!(process_next(&st).await.unwrap());
        assert_eq!(for_playback(&db, 2, 2).await.unwrap().len(), 1);
    }
}
