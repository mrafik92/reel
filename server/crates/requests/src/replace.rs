//! Replace a bad library file through Radarr/Sonarr (#144): blocklist the release that produced
//! it, delete the file and search for another one. Reel only calls the Arr APIs; it never changes
//! Arr settings.

use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    ArrKind, Error, MediaType, Result,
    arr::{Radarr, Sonarr},
    models::ArrServer,
    shared::Shared,
};

/// What to replace: a movie, or one episode of a show (TMDB ids).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplaceTarget {
    pub media_type: MediaType,
    /// Movie or show TMDB id.
    pub tmdb_id: i64,
    pub season: Option<i64>,
    pub episode: Option<i64>,
}

/// What the Arr did.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ReplaceOutcome {
    pub server_id: i64,
    pub server_name: String,
    /// Radarr movie id / Sonarr series id (the request's `arr_item_id`).
    pub arr_item_id: i64,
    /// The grab was marked failed, which blocklists the release.
    pub blocklisted: bool,
    /// Arr file ids deleted.
    pub deleted_files: Vec<i64>,
    /// A new search was started.
    pub searched: bool,
    /// Episodes searched (Sonarr): more than one when the file held several episodes.
    pub searched_episodes: Vec<i64>,
    /// Plain-language notes for the report outcome and the audit log.
    pub notes: Vec<String>,
}

impl ReplaceOutcome {
    /// One line for the admin list.
    pub fn summary(&self) -> String {
        let mut parts = vec![if self.blocklisted {
            "Release blocklisted".to_string()
        } else {
            "Release not blocklisted".to_string()
        }];
        parts.push(match self.deleted_files.len() {
            0 => "no file to delete".into(),
            1 => "file deleted".into(),
            n => format!("{n} files deleted"),
        });
        parts.push(format!("new search started in {}", self.server_name));
        let mut s = parts.join(", ");
        s.push('.');
        for n in &self.notes {
            s.push(' ');
            s.push_str(n);
        }
        s
    }
}

/// History record (fields Reel uses). `eventType` is a camelCase string in v3 APIs.
#[derive(Debug, Clone, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HistoryRecord {
    pub id: i64,
    pub event_type: String,
    pub download_id: Option<String>,
    pub episode_id: Option<i64>,
    pub source_title: Option<String>,
    pub data: Value,
}

impl HistoryRecord {
    fn is(&self, kind: &str) -> bool {
        self.event_type.eq_ignore_ascii_case(kind)
    }
    fn download(&self) -> Option<&str> {
        self.download_id.as_deref().filter(|d| !d.is_empty())
    }
    /// Sonarr marks season-pack grabs with `data.fullSeason`.
    fn full_season(&self) -> bool {
        match self.data.get("fullSeason") {
            Some(Value::Bool(b)) => *b,
            Some(Value::String(s)) => s.eq_ignore_ascii_case("true"),
            _ => false,
        }
    }
}

/// Arr file resource (id only).
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct ArrFile {
    id: i64,
}

/// The grab that produced the current file: the newest import's download, else the newest grab.
fn grab_for(
    history: &[HistoryRecord],
    scope: impl Fn(&HistoryRecord) -> bool,
) -> Option<&HistoryRecord> {
    let newest = |kind: &str| {
        history
            .iter()
            .filter(|h| h.is(kind) && scope(h))
            .max_by_key(|h| h.id)
    };
    let imported = newest("downloadFolderImported").and_then(HistoryRecord::download);
    match imported {
        Some(d) => history
            .iter()
            .filter(|h| h.is("grabbed") && h.download() == Some(d))
            .max_by_key(|h| h.id)
            .or_else(|| newest("grabbed")),
        None => newest("grabbed"),
    }
}

impl Radarr {
    pub async fn history(&self, movie_id: i64) -> Result<Vec<HistoryRecord>> {
        self.0
            .get(
                "/api/v3/history/movie",
                &[("movieId", movie_id.to_string())],
            )
            .await
    }

    async fn files(&self, movie_id: i64) -> Result<Vec<ArrFile>> {
        self.0
            .get("/api/v3/moviefile", &[("movieId", movie_id.to_string())])
            .await
    }
}

impl Sonarr {
    pub async fn history(&self, series_id: i64, season: i64) -> Result<Vec<HistoryRecord>> {
        self.0
            .get(
                "/api/v3/history/series",
                &[
                    ("seriesId", series_id.to_string()),
                    ("seasonNumber", season.to_string()),
                ],
            )
            .await
    }

    pub async fn search_episodes(&self, ids: &[i64]) -> Result<crate::arr::Command> {
        self.0
            .run_command("EpisodeSearch", json!({ "episodeIds": ids }))
            .await
    }
}

impl Shared {
    /// Blocklist, delete and re-search. `out` records each step as it happens, so on an error
    /// the caller still knows (and audits) what was already done.
    pub async fn replace_file(&self, t: &ReplaceTarget, out: &mut ReplaceOutcome) -> Result<()> {
        let server = self.pick_server(t.media_type.arr_kind(), None).await?;
        out.server_id = server.id;
        out.server_name = server.name.clone();
        match server.kind {
            ArrKind::Radarr => replace_movie(&server, t.tmdb_id, out).await,
            ArrKind::Sonarr => {
                let (Some(season), Some(episode)) = (t.season, t.episode) else {
                    return Err(Error::InvalidState(
                        "only single episodes can be replaced".into(),
                    ));
                };
                let tvdb = self.tvdb_for(t.tmdb_id).await?;
                replace_episode(&server, tvdb, season, episode, out).await
            }
        }
    }
}

async fn replace_movie(server: &ArrServer, tmdb_id: i64, out: &mut ReplaceOutcome) -> Result<()> {
    let r = Radarr::new(&server.url, &server.api_key);
    let movie = r
        .movie_by_tmdb(tmdb_id)
        .await?
        .ok_or_else(|| Error::NotFound(format!("TMDB movie {tmdb_id} in {}", server.name)))?;
    out.arr_item_id = movie.id;
    let history = r.history(movie.id).await?;
    match grab_for(&history, |_| true) {
        Some(g) => {
            r.0.mark_failed(g.id).await?;
            out.blocklisted = true;
        }
        None => out.notes.push(format!(
            "{} has no grab for this file (it was imported by hand), so the same release could come back.",
            server.name
        )),
    }
    for f in r.files(movie.id).await? {
        r.0.delete(&format!("/api/v3/moviefile/{}", f.id)).await?;
        out.deleted_files.push(f.id);
    }
    r.search_movie(movie.id).await?;
    out.searched = true;
    Ok(())
}

async fn replace_episode(
    server: &ArrServer,
    tvdb_id: i64,
    season: i64,
    episode: i64,
    out: &mut ReplaceOutcome,
) -> Result<()> {
    let s = Sonarr::new(&server.url, &server.api_key);
    let series = s
        .series_by_tvdb(tvdb_id)
        .await?
        .ok_or_else(|| Error::NotFound(format!("TVDB series {tvdb_id} in {}", server.name)))?;
    let series_id = series
        .get("id")
        .and_then(Value::as_i64)
        .ok_or_else(|| Error::Parse("sonarr series without id".into()))?;
    out.arr_item_id = series_id;
    let episodes = s.episodes(series_id).await?;
    let ep = episodes
        .iter()
        .find(|e| e.season_number == season && e.episode_number == episode)
        .ok_or_else(|| Error::NotFound(format!("S{season:02}E{episode:02} in {}", server.name)))?;
    // A multi-episode file belongs to every episode it holds: they are all replaced together.
    let file_id = ep.episode_file_id.filter(|id| *id > 0);
    let mut targets: Vec<i64> = match file_id {
        Some(f) => episodes
            .iter()
            .filter(|e| e.episode_file_id == Some(f))
            .map(|e| e.id)
            .collect(),
        None => vec![],
    };
    if !targets.contains(&ep.id) {
        targets.push(ep.id);
    }
    if targets.len() > 1 {
        out.notes.push(format!(
            "The file held {} episodes; all of them are searched again.",
            targets.len()
        ));
    }

    let history = s.history(series_id, season).await?;
    match grab_for(&history, |h| h.episode_id == Some(ep.id)) {
        Some(g) => {
            // Episodes outside this file that came from the same download: a season pack.
            let pack = g.full_season()
                || history.iter().any(|h| {
                    h.is("grabbed")
                        && h.download().is_some()
                        && h.download() == g.download()
                        && h.episode_id.is_some_and(|e| !targets.contains(&e))
                });
            if pack {
                out.notes.push(
                    "It came from a season pack, so the pack was not blocklisted and the other episodes keep their files."
                        .into(),
                );
            } else {
                s.0.mark_failed(g.id).await?;
                out.blocklisted = true;
            }
        }
        None => out.notes.push(format!(
            "{} has no grab for this file (it was imported by hand), so the same release could come back.",
            server.name
        )),
    }
    if let Some(f) = file_id {
        s.0.delete(&format!("/api/v3/episodefile/{f}")).await?;
        out.deleted_files.push(f);
    }
    s.search_episodes(&targets).await?;
    out.searched = true;
    out.searched_episodes = targets;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(id: i64, kind: &str, dl: &str, ep: Option<i64>) -> HistoryRecord {
        HistoryRecord {
            id,
            event_type: kind.into(),
            download_id: Some(dl.into()),
            episode_id: ep,
            ..Default::default()
        }
    }

    #[test]
    fn grab_follows_the_newest_import() {
        let history = vec![
            h(1, "grabbed", "A", None),
            h(2, "downloadFolderImported", "A", None),
            h(3, "grabbed", "B", None), // a later grab that never imported
        ];
        assert_eq!(grab_for(&history, |_| true).map(|g| g.id), Some(1));
        let only_grabs = vec![h(1, "grabbed", "A", None), h(3, "grabbed", "B", None)];
        assert_eq!(grab_for(&only_grabs, |_| true).map(|g| g.id), Some(3));
        assert!(grab_for(&[], |_| true).is_none());
    }

    #[test]
    fn summary_reads_as_sentences() {
        let o = ReplaceOutcome {
            server_name: "Radarr".into(),
            blocklisted: true,
            deleted_files: vec![7],
            ..Default::default()
        };
        assert_eq!(
            o.summary(),
            "Release blocklisted, file deleted, new search started in Radarr."
        );
    }
}
