//! Keep a user's IPTV state when the provider changes (#140).
//!
//! VOD progress (`vod_watch`) and channel favourites point at catalog rows, and those rows go
//! away when a source is deleted, or turn `missing` when the provider renumbers its catalog. Each
//! row of per-user state also stores what it was recorded on:
//!
//! - VOD progress: the title identity ([`reel_core::identity`]: TMDB id, else folded title +
//!   year) of the movie, or of the episode's series plus season and episode number;
//! - favourites: the channel's XMLTV id, tvg-id and normalised name ([`crate::epg::norm_name`]).
//!
//! [`reattach`] moves state whose row is gone, missing or on a disabled source to the same title
//! or channel on an enabled source (never a #297 duplicate row; those are [`crate::dedup`]'s).
//! State nothing matches stays as it is: it reappears when a source has the title again, and
//! Continue watching lists it as unavailable meanwhile. Nothing here calls the provider.

use std::collections::HashMap;

use reel_core::identity::match_sql;
use sqlx::{Row, SqliteConnection, SqlitePool};
use tracing::info;

use crate::{Result, epg::norm_name};

/// What [`reattach`] moved.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ReattachReport {
    pub movies: u64,
    pub episodes: u64,
    pub favorites: u64,
}

/// A movie row the user can see: enabled source, not missing.
const MOVIE_LIVE: &str = "SELECT 1 FROM vod_movies m JOIN iptv_sources src ON src.id = m.source_id \
    WHERE m.id = w.item_id AND m.missing = 0 AND src.enabled = 1";
const EPISODE_LIVE: &str = "SELECT 1 FROM vod_episodes e JOIN vod_series s ON s.id = e.series_pk \
    JOIN iptv_sources src ON src.id = s.source_id \
    WHERE e.id = w.item_id AND s.missing = 0 AND src.enabled = 1";

/// Keep the newer progress when the target already has some.
const WATCH_UPSERT: &str = "ON CONFLICT (user_id, kind, item_id) DO UPDATE SET \
    position_s = excluded.position_s, duration_s = excluded.duration_s, \
    played = excluded.played, last_played_at = excluded.last_played_at \
    WHERE COALESCE(excluded.last_played_at, 0) > COALESCE(vod_watch.last_played_at, 0)";

const FILL_MOVIES: &str = "UPDATE vod_watch SET (tmdb_id, title, title_norm, year) = \
      (SELECT m.tmdb_id, m.title, m.title_norm, m.year FROM vod_movies m \
       WHERE m.id = vod_watch.item_id) \
    WHERE kind = 'movie' AND title_norm IS NULL \
      AND EXISTS (SELECT 1 FROM vod_movies m WHERE m.id = vod_watch.item_id)";
const FILL_EPISODES: &str = "UPDATE vod_watch SET (tmdb_id, title, title_norm, year, season_no, episode_no) = \
      (SELECT s.tmdb_id, s.title, s.title_norm, s.year, e.season_no, e.episode_no \
       FROM vod_episodes e JOIN vod_series s ON s.id = e.series_pk WHERE e.id = vod_watch.item_id) \
    WHERE kind = 'episode' AND title_norm IS NULL \
      AND EXISTS (SELECT 1 FROM vod_episodes e WHERE e.id = vod_watch.item_id)";

/// Fill in the identity of progress recorded on a row that still exists (rows written before
/// #140, or by a path that only knew the row id).
pub async fn fill_identity(conn: &mut SqliteConnection) -> Result<()> {
    sqlx::query(FILL_MOVIES).execute(&mut *conn).await?;
    sqlx::query(FILL_EPISODES).execute(&mut *conn).await?;
    Ok(())
}

/// [`fill_identity`] for one user's progress on one movie or episode (after recording it).
pub async fn stamp_watch(pool: &SqlitePool, user_id: i64, kind: &str, item_id: i64) -> Result<()> {
    let fill = if kind == "movie" {
        FILL_MOVIES
    } else {
        FILL_EPISODES
    };
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "{fill} AND user_id = ? AND item_id = ?"
    )))
    .bind(user_id)
    .bind(item_id)
    .execute(pool)
    .await?;
    Ok(())
}

/// Move detached progress and favourites to the same title or channel on an enabled source.
/// Cheap when nothing is detached; run after catalog refreshes, source changes, start-up and
/// when a series' episode list is fetched.
pub async fn reattach(pool: &SqlitePool) -> Result<ReattachReport> {
    let mut rep = ReattachReport::default();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    fill_identity(&mut tx).await?;

    // An exact TMDB match first, else the oldest row that matches by title. (The bundled SQLite
    // doesn't resolve outer columns in a subquery's ORDER BY, hence two lookups.)
    let movie_live = format!(
        "SELECT m.id FROM vod_movies m JOIN iptv_sources src ON src.id = m.source_id \
         WHERE src.enabled = 1 AND m.missing = 0 AND m.duplicate = 0 AND {}",
        match_sql("m", "w")
    );
    let movie_target = format!(
        "COALESCE(({movie_live} AND m.tmdb_id = w.tmdb_id ORDER BY m.id LIMIT 1), \
                  ({movie_live} ORDER BY m.id LIMIT 1))"
    );
    let episode_live = format!(
        "SELECT e.id FROM vod_series s JOIN iptv_sources src ON src.id = s.source_id \
         JOIN vod_episodes e ON e.series_pk = s.id \
           AND e.season_no = w.season_no AND e.episode_no = w.episode_no \
         WHERE src.enabled = 1 AND s.missing = 0 AND s.duplicate = 0 AND {}",
        match_sql("s", "w")
    );
    let episode_target = format!(
        "COALESCE(({episode_live} AND s.tmdb_id = w.tmdb_id ORDER BY s.id, e.id LIMIT 1), \
                  ({episode_live} ORDER BY s.id, e.id LIMIT 1))"
    );
    for (kind, live, target) in [
        ("movie", MOVIE_LIVE, movie_target),
        ("episode", EPISODE_LIVE, episode_target),
    ] {
        let moves: Vec<(i64, i64, i64)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT user_id, item_id, target FROM \
               (SELECT w.user_id, w.item_id, {target} AS target FROM vod_watch w \
                WHERE w.kind = ?1 AND w.title_norm IS NOT NULL AND NOT EXISTS ({live})) \
             WHERE target IS NOT NULL AND target <> item_id"
        )))
        .bind(kind)
        .fetch_all(&mut *tx)
        .await?;
        for (user, from, to) in moves {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "INSERT INTO vod_watch (user_id, kind, item_id, position_s, duration_s, played, \
                   last_played_at, tmdb_id, title, title_norm, year, season_no, episode_no) \
                 SELECT user_id, kind, ?4, position_s, duration_s, played, last_played_at, \
                   tmdb_id, title, title_norm, year, season_no, episode_no \
                 FROM vod_watch WHERE user_id = ?1 AND kind = ?2 AND item_id = ?3 \
                 {WATCH_UPSERT}"
            )))
            .bind(user)
            .bind(kind)
            .bind(from)
            .bind(to)
            .execute(&mut *tx)
            .await?;
            sqlx::query("DELETE FROM vod_watch WHERE user_id = ? AND kind = ? AND item_id = ?")
                .bind(user)
                .bind(kind)
                .bind(from)
                .execute(&mut *tx)
                .await?;
            match kind {
                "movie" => rep.movies += 1,
                _ => rep.episodes += 1,
            }
        }
    }
    rep.favorites = reattach_favorites(&mut tx).await?;
    tx.commit().await?;
    if rep != ReattachReport::default() {
        info!(
            ?rep,
            "IPTV history and favourites moved to the current source"
        );
    }
    Ok(rep)
}

async fn reattach_favorites(conn: &mut SqliteConnection) -> Result<u64> {
    // Remember how to find each favourite again while its channel still exists.
    let unnamed = sqlx::query(
        "SELECT f.rowid AS rid, c.name, c.epg_channel_id, c.tvg_id FROM user_channel_favorites f \
         JOIN channels c ON c.id = f.channel_id WHERE f.name_norm IS NULL",
    )
    .fetch_all(&mut *conn)
    .await?;
    for r in unnamed {
        let name: String = r.get("name");
        sqlx::query(
            "UPDATE user_channel_favorites SET name = ?, name_norm = ?, epg_id = ?, tvg_id = ? \
             WHERE rowid = ?",
        )
        .bind(&name)
        .bind(norm_name(&name))
        .bind(r.get::<Option<String>, _>("epg_channel_id"))
        .bind(r.get::<Option<String>, _>("tvg_id"))
        .bind(r.get::<i64, _>("rid"))
        .execute(&mut *conn)
        .await?;
    }

    // Detached: the channel was deleted, vanished from its source, or its source is disabled.
    let detached = sqlx::query(
        "SELECT f.rowid AS rid, f.user_id, f.name_norm, f.epg_id, f.tvg_id \
         FROM user_channel_favorites f LEFT JOIN channels c ON c.id = f.channel_id \
         LEFT JOIN iptv_sources s ON s.id = c.source_id \
         WHERE c.id IS NULL OR c.missing = 1 OR s.enabled = 0",
    )
    .fetch_all(&mut *conn)
    .await?;
    if detached.is_empty() {
        return Ok(0);
    }
    let live = sqlx::query(
        "SELECT c.id, c.name, c.epg_channel_id, c.tvg_id FROM channels c \
         JOIN iptv_sources s ON s.id = c.source_id \
         WHERE c.enabled = 1 AND c.missing = 0 AND c.duplicate = 0 AND s.enabled = 1 \
         ORDER BY c.id",
    )
    .fetch_all(&mut *conn)
    .await?;
    let (mut by_epg, mut by_tvg, mut by_name) = (HashMap::new(), HashMap::new(), HashMap::new());
    for c in &live {
        let id: i64 = c.get("id");
        let keys = [
            (&mut by_epg, c.get::<Option<String>, _>("epg_channel_id")),
            (&mut by_tvg, c.get::<Option<String>, _>("tvg_id")),
            (&mut by_name, Some(norm_name(&c.get::<String, _>("name")))),
        ];
        for (map, key) in keys {
            if let Some(k) = key.filter(|k| !k.trim().is_empty()) {
                map.entry(k).or_insert(id);
            }
        }
    }
    let mut moved = 0;
    for f in detached {
        let pick = |map: &HashMap<String, i64>, col: &str| {
            f.get::<Option<String>, _>(col)
                .filter(|k| !k.trim().is_empty())
                .and_then(|k| map.get(&k).copied())
        };
        let Some(to) = pick(&by_epg, "epg_id")
            .or_else(|| pick(&by_tvg, "tvg_id"))
            .or_else(|| pick(&by_name, "name_norm"))
        else {
            continue;
        };
        let rid: i64 = f.get("rid");
        // The user may already have the new channel as a favourite.
        let done = sqlx::query(
            "UPDATE OR IGNORE user_channel_favorites SET channel_id = ? WHERE rowid = ?",
        )
        .bind(to)
        .bind(rid)
        .execute(&mut *conn)
        .await?
        .rows_affected();
        if done == 0 {
            sqlx::query("DELETE FROM user_channel_favorites WHERE rowid = ?")
                .bind(rid)
                .execute(&mut *conn)
                .await?;
        }
        moved += 1;
    }
    Ok(moved)
}
