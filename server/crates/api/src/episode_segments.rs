//! Per-episode offsets inside multi-episode files (`S01E02E03`, #25).
//!
//! Every position on the wire stays on the file's clock. Each episode of a shared file owns a
//! segment of it; `watch_state.position_s` for such an episode is relative to its segment, so
//! progress bars, Continue watching and "played" work per episode.

use std::path::Path as FsPath;

use axum::{
    Json,
    extract::{Path, State},
};
use reel_scanner::probe::Chapter;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use utoipa::ToSchema;

use crate::{
    AppState,
    auth::AdminUser,
    error::{ApiError, ApiResult, ErrorBody},
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema, sqlx::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
pub enum SegmentSource {
    /// Chapter starts named after the episodes, one chapter per episode, or snapped split points.
    Chapter,
    /// The file divided by the episodes' runtimes, or into equal parts.
    Split,
    /// Set by an admin.
    Manual,
}

/// Where one episode of a multi-episode file starts and ends, in seconds of the file.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema, sqlx::FromRow, PartialEq)]
pub struct EpisodeSegment {
    pub item_id: i64,
    pub start_s: f64,
    pub end_s: f64,
    pub source: SegmentSource,
}

#[derive(Clone, Copy, Debug)]
struct Episode {
    item: i64,
    number: Option<i64>,
    runtime_s: Option<f64>,
}

/// A split point may move this far to land on a chapter start.
const SNAP_S: f64 = 120.;

/// The episode number a chapter title names: "Episode 3", "Ep. 3", "E03", "S01E03" or "Part 2"
/// (`Part` counts episodes in the file from 1, the others are episode numbers).
fn chapter_number(title: &str) -> Option<(bool, i64)> {
    let lower = title.to_ascii_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    let number = |w: &str| w.parse::<i64>().ok();
    for (i, w) in words.iter().enumerate() {
        let next = words.get(i + 1).and_then(|n| number(n));
        match *w {
            "episode" | "ep" if next.is_some() => return next.map(|n| (false, n)),
            "part" | "pt" if next.is_some() => return next.map(|n| (true, n)),
            _ => {}
        }
        // E03, S01E03
        let tail = match w.split_once('e') {
            Some((season, ep))
                if season.is_empty()
                    || season
                        .strip_prefix('s')
                        .is_some_and(|s| number(s).is_some()) =>
            {
                ep
            }
            _ => continue,
        };
        if let Some(n) = number(tail) {
            return Some((false, n));
        }
    }
    None
}

fn segments(
    starts: &[f64],
    eps: &[Episode],
    duration: f64,
    source: SegmentSource,
) -> Vec<EpisodeSegment> {
    eps.iter()
        .enumerate()
        .map(|(k, ep)| EpisodeSegment {
            item_id: ep.item,
            start_s: starts[k],
            end_s: starts.get(k + 1).copied().unwrap_or(duration),
            source,
        })
        .collect()
}

/// Usable starts: the first at 0, then strictly increasing, each episode at least a second long.
fn sane(starts: &[f64], duration: f64) -> bool {
    starts.windows(2).all(|w| w[1] - w[0] >= 1.)
        && starts.last().is_some_and(|&s| duration - s >= 1.)
}

/// Split `duration` between `eps` (in episode order). Chapters named after the episodes win, then
/// exactly one chapter per episode, then split points from the episodes' runtimes (when they add
/// up to roughly the file) or equal parts, each moved to a chapter start within two minutes.
fn plan(duration: f64, eps: &[Episode], chapters: &[Chapter]) -> Vec<EpisodeSegment> {
    let n = eps.len();
    if n < 2 || duration.is_nan() || duration < n as f64 {
        return Vec::new();
    }
    let mut chapters: Vec<&Chapter> = chapters.iter().filter(|c| c.start_s < duration).collect();
    chapters.sort_by(|a, b| a.start_s.total_cmp(&b.start_s));

    // Chapters that name their episode.
    let mut named = vec![None; n];
    for c in &chapters {
        let Some((is_part, k)) = chapter_number(&c.title) else {
            continue;
        };
        let by_number = (!is_part)
            .then(|| eps.iter().position(|e| e.number == Some(k)))
            .flatten();
        let index = by_number.or_else(|| usize::try_from(k - 1).ok().filter(|&i| i < n));
        if let Some(i) = index {
            named[i].get_or_insert(c.start_s);
        }
    }
    if let Some(mut starts) = named.into_iter().collect::<Option<Vec<f64>>>() {
        starts[0] = 0.;
        if sane(&starts, duration) {
            return segments(&starts, eps, duration, SegmentSource::Chapter);
        }
    }

    if chapters.len() == n {
        let mut starts: Vec<f64> = chapters.iter().map(|c| c.start_s).collect();
        starts[0] = 0.;
        if sane(&starts, duration) {
            return segments(&starts, eps, duration, SegmentSource::Chapter);
        }
    }

    let runtimes: Option<Vec<f64>> = eps
        .iter()
        .map(|e| e.runtime_s.filter(|&r| r > 0.))
        .collect();
    let weights = runtimes
        .filter(|r| (0.75..=1.25).contains(&(r.iter().sum::<f64>() / duration)))
        .unwrap_or_else(|| vec![1.; n]);
    let total: f64 = weights.iter().sum();
    let mut starts = vec![0.];
    let mut snapped = 0;
    let mut cumulative = 0.;
    for w in &weights[..n - 1] {
        cumulative += w;
        let estimate = duration * cumulative / total;
        let previous = *starts.last().unwrap_or(&0.);
        let near = chapters
            .iter()
            .map(|c| c.start_s)
            .filter(|&s| s > previous + 1. && (s - estimate).abs() <= SNAP_S)
            .min_by(|a, b| (a - estimate).abs().total_cmp(&(b - estimate).abs()));
        if near.is_some() {
            snapped += 1;
        }
        starts.push(near.unwrap_or(estimate));
    }
    if !sane(&starts, duration) {
        starts = (0..n).map(|k| duration * k as f64 / n as f64).collect();
        snapped = 0;
    }
    let source = if snapped == n - 1 {
        SegmentSource::Chapter
    } else {
        SegmentSource::Split
    };
    segments(&starts, eps, duration, source)
}

async fn episodes(db: &SqlitePool, file: i64) -> Result<Vec<Episode>, sqlx::Error> {
    let rows: Vec<(i64, Option<i64>, Option<f64>)> = sqlx::query_as(
        "SELECT m.id, m.episode_no, CAST(m.runtime_s AS REAL) FROM media_items m
         WHERE m.kind = 'episode' AND m.id IN (SELECT item_id FROM media_files WHERE id = ?1
               UNION SELECT item_id FROM media_file_links WHERE file_id = ?1)
         ORDER BY m.episode_no, m.id",
    )
    .bind(file)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(item, number, runtime_s)| Episode {
            item,
            number,
            runtime_s,
        })
        .collect())
}

/// The stored segments of a file, in order (empty for ordinary files).
pub async fn stored(db: &SqlitePool, file: i64) -> Result<Vec<EpisodeSegment>, sqlx::Error> {
    sqlx::query_as(
        "SELECT item_id, start_s, end_s, source FROM media_file_segments WHERE file_id = ?
         ORDER BY start_s",
    )
    .bind(file)
    .fetch_all(db)
    .await
}

/// The segments of a multi-episode file, computed and stored the first time they're needed and
/// again after the file or its episodes change. Manual segments stay until their episodes change.
/// Empty for ordinary files.
pub async fn ensure(st: &AppState, file: i64) -> Result<Vec<EpisodeSegment>, sqlx::Error> {
    let linked: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM media_file_links WHERE file_id = ?)")
            .bind(file)
            .fetch_one(&st.db)
            .await?;
    if !linked {
        return Ok(Vec::new());
    }
    let Some((path, size, mtime, duration)) = sqlx::query_as::<_, (String, i64, i64, Option<f64>)>(
        "SELECT path, size, mtime, duration_s FROM media_files WHERE id = ?",
    )
    .bind(file)
    .fetch_optional(&st.db)
    .await?
    else {
        return Ok(Vec::new());
    };
    let eps = episodes(&st.db, file).await?;
    let fresh: Vec<(i64, SegmentSource, Option<i64>, Option<i64>)> = sqlx::query_as(
        "SELECT item_id, source, size, mtime FROM media_file_segments WHERE file_id = ?",
    )
    .bind(file)
    .fetch_all(&st.db)
    .await?;
    let same_episodes =
        fresh.len() == eps.len() && eps.iter().all(|e| fresh.iter().any(|f| f.0 == e.item));
    if same_episodes
        && fresh
            .iter()
            .all(|f| f.1 == SegmentSource::Manual || (f.2 == Some(size) && f.3 == Some(mtime)))
    {
        return stored(&st.db, file).await;
    }
    let chapters =
        reel_scanner::probe::chapters(&st.playback.config().ffprobe_path, FsPath::new(&path))
            .await
            .unwrap_or_default();
    let planned = plan(duration.unwrap_or(0.), &eps, &chapters);
    save(&st.db, file, &planned, Some((size, mtime))).await?;
    Ok(planned)
}

async fn save(
    db: &SqlitePool,
    file: i64,
    segments: &[EpisodeSegment],
    version: Option<(i64, i64)>,
) -> Result<(), sqlx::Error> {
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::query("DELETE FROM media_file_segments WHERE file_id = ?")
        .bind(file)
        .execute(&mut *tx)
        .await?;
    for s in segments {
        sqlx::query(
            "INSERT INTO media_file_segments (file_id, item_id, start_s, end_s, source, size, mtime)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(file)
        .bind(s.item_id)
        .bind(s.start_s)
        .bind(s.end_s)
        .bind(s.source)
        .bind(version.map(|v| v.0))
        .bind(version.map(|v| v.1))
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await
}

/// What a progress report at `pos` (seconds of the file) means for each episode, for a session
/// started on `session_item`: the episode playing now with its position inside the episode and
/// whether it's finished, plus the episodes played through since the session's start.
pub fn credit(segments: &[EpisodeSegment], session_item: i64, pos: f64) -> Credit {
    let from = segments
        .iter()
        .find(|s| s.item_id == session_item)
        .map_or(0., |s| s.start_s);
    let current = segments
        .iter()
        .rev()
        .find(|s| pos >= s.start_s)
        .or(segments.first())
        .copied();
    let (item, position_s, finished) = match current {
        Some(s) => {
            let len = s.end_s - s.start_s;
            let rel = (pos - s.start_s).clamp(0., len);
            (
                s.item_id,
                rel,
                crate::watched::finished(rel, Some(len), None),
            )
        }
        None => (session_item, pos, false),
    };
    let passed = segments
        .iter()
        .filter(|s| s.start_s >= from && s.end_s <= pos && s.item_id != item)
        .map(|s| s.item_id)
        .collect();
    Credit {
        item,
        position_s,
        finished,
        passed,
    }
}

#[derive(Debug, PartialEq)]
pub struct Credit {
    pub item: i64,
    pub position_s: f64,
    pub finished: bool,
    pub passed: Vec<i64>,
}

#[derive(Deserialize, Serialize, ToSchema)]
pub struct EpisodeStart {
    pub item_id: i64,
    pub start_s: f64,
}

/// Where each episode starts; `null` goes back to automatic detection.
#[derive(Deserialize, ToSchema)]
pub struct EpisodeStarts {
    pub starts: Option<Vec<EpisodeStart>>,
}

/// Set where each episode of a multi-episode file starts (seconds of the file), or go back to
/// automatic offsets with `{"starts": null}`. Every episode of the file must be listed once.
#[utoipa::path(put, path = "/admin/files/{file_id}/episode-starts",
    params(("file_id" = i64, Path)), request_body = EpisodeStarts,
    responses((status = 200, body = Vec<EpisodeSegment>), (status = 400, body = ErrorBody),
      (status = 404, body = ErrorBody)))]
pub async fn put_episode_starts(
    State(st): State<AppState>,
    _admin: AdminUser,
    Path(file): Path<i64>,
    Json(body): Json<EpisodeStarts>,
) -> ApiResult<Json<Vec<EpisodeSegment>>> {
    let duration: Option<f64> =
        sqlx::query_scalar("SELECT duration_s FROM media_files WHERE id = ?")
            .bind(file)
            .fetch_optional(&st.db)
            .await?
            .ok_or(ApiError::NotFound)?;
    let eps = episodes(&st.db, file).await?;
    if eps.len() < 2 {
        return Err(ApiError::BadRequest("not a multi-episode file".into()));
    }
    let Some(mut starts) = body.starts else {
        sqlx::query("DELETE FROM media_file_segments WHERE file_id = ?")
            .bind(file)
            .execute(&st.db)
            .await?;
        return Ok(Json(ensure(&st, file).await?));
    };
    starts.sort_by(|a, b| a.start_s.total_cmp(&b.start_s));
    let duration = duration.unwrap_or(0.);
    let listed_once = starts.len() == eps.len()
        && eps
            .iter()
            .all(|e| starts.iter().filter(|s| s.item_id == e.item).count() == 1);
    let times: Vec<f64> = starts.iter().map(|s| s.start_s).collect();
    if !listed_once || times[0] != 0. || !sane(&times, duration) {
        return Err(ApiError::BadRequest(
            "list every episode of the file once; the first starts at 0, each lasts at least a second and starts before the end".into(),
        ));
    }
    let segments: Vec<EpisodeSegment> = starts
        .iter()
        .enumerate()
        .map(|(k, s)| EpisodeSegment {
            item_id: s.item_id,
            start_s: s.start_s,
            end_s: starts.get(k + 1).map_or(duration, |n| n.start_s),
            source: SegmentSource::Manual,
        })
        .collect();
    save(&st.db, file, &segments, None).await?;
    Ok(Json(segments))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn eps(runtimes: &[Option<f64>]) -> Vec<Episode> {
        runtimes
            .iter()
            .enumerate()
            .map(|(k, &runtime_s)| Episode {
                item: 10 + k as i64,
                number: Some(2 + k as i64),
                runtime_s,
            })
            .collect()
    }

    fn chapter(start_s: f64, end_s: f64, title: &str) -> Chapter {
        Chapter {
            start_s,
            end_s,
            title: title.into(),
        }
    }

    fn starts(s: &[EpisodeSegment]) -> Vec<f64> {
        s.iter().map(|s| s.start_s).collect()
    }

    #[test]
    fn reads_episode_numbers_from_chapter_titles() {
        for (title, want) in [
            ("Episode 3", Some((false, 3))),
            ("Ep. 12 - The Return", Some((false, 12))),
            ("S01E03", Some((false, 3))),
            ("e04", Some((false, 4))),
            ("Part 2", Some((true, 2))),
            ("Opening", None),
            ("Chapter 2", None),
            ("Endgame", None),
        ] {
            assert_eq!(chapter_number(title), want, "{title}");
        }
    }

    #[test]
    fn named_chapters_place_each_episode() {
        let chapters = [
            chapter(0., 60., "Recap"),
            chapter(60., 1300., "Episode 2"),
            chapter(1300., 1400., "Credits"),
            chapter(1400., 2700., "Episode 3"),
        ];
        let s = plan(2700., &eps(&[None, None]), &chapters);
        assert_eq!(starts(&s), [0., 1400.]);
        assert_eq!(s[1].end_s, 2700.);
        assert!(s.iter().all(|s| s.source == SegmentSource::Chapter));
    }

    #[test]
    fn one_chapter_per_episode() {
        let chapters = [
            chapter(0.5, 1300., "Chapter 1"),
            chapter(1300., 2600., "Chapter 2"),
        ];
        let s = plan(2600., &eps(&[None, None]), &chapters);
        assert_eq!(starts(&s), [0., 1300.]);
        assert_eq!(s[0].source, SegmentSource::Chapter);
    }

    #[test]
    fn split_by_runtime_and_snap_to_a_nearby_chapter() {
        // 20 + 40 minute episodes in an hour-long file.
        let e = eps(&[Some(1200.), Some(2400.)]);
        let s = plan(3600., &e, &[]);
        assert_eq!(starts(&s), [0., 1200.]);
        assert_eq!(s[0].source, SegmentSource::Split);
        let chapters = [
            chapter(0., 300., "A"),
            chapter(300., 1250., "B"),
            chapter(1250., 2000., "C"),
            chapter(2000., 3600., "D"),
        ];
        let s = plan(3600., &e, &chapters);
        assert_eq!(starts(&s), [0., 1250.]);
        assert_eq!(s[1].source, SegmentSource::Chapter);
    }

    #[test]
    fn equal_parts_when_runtimes_dont_fit_the_file() {
        // The scanner's runtime hint gives the first episode the whole file.
        let s = plan(3000., &eps(&[Some(3000.), Some(1500.), None]), &[]);
        assert_eq!(starts(&s), [0., 1000., 2000.]);
        assert_eq!(s[2].end_s, 3000.);
        assert!(
            plan(1., &eps(&[None, None]), &[]).is_empty(),
            "too short to split"
        );
    }

    #[test]
    fn credit_follows_the_position_through_the_file() {
        let segs = [
            EpisodeSegment {
                item_id: 1,
                start_s: 0.,
                end_s: 100.,
                source: SegmentSource::Split,
            },
            EpisodeSegment {
                item_id: 2,
                start_s: 100.,
                end_s: 200.,
                source: SegmentSource::Split,
            },
            EpisodeSegment {
                item_id: 3,
                start_s: 200.,
                end_s: 300.,
                source: SegmentSource::Split,
            },
        ];
        let c = credit(&segs, 2, 150.);
        assert_eq!(
            c,
            Credit {
                item: 2,
                position_s: 50.,
                finished: false,
                passed: vec![]
            }
        );
        assert!(credit(&segs, 2, 195.).finished);
        // Played on into episode 3: episode 2 is done, episode 1 (before the start) isn't.
        let c = credit(&segs, 2, 210.);
        assert_eq!((c.item, c.passed), (3, vec![2]));
        // Watched from the top: both earlier episodes count.
        assert_eq!(credit(&segs, 1, 299.).passed, vec![1, 2]);
    }
}
