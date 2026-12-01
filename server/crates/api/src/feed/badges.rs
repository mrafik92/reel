//! Badges and Top 10 (#352, design doc §3.2, §3.5, §7.4): computed here and nowhere else.
//!
//! **Top 10** ranks titles by distinct viewers, then plays, on this server over the last 7 days,
//! library and IPTV watch state together (an episode counts for its series). With fewer than ten
//! watched titles, TMDB's weekly trending titles that are in the catalog fill the list; trending
//! is read from the TMDB client's cache (kept a day) and fetched in the background, so a feed never
//! waits on it.
//!
//! **Badges**, at most three per title, in this order: `rank` ("#2 in Movies"), `new` ("Recently
//! added", the last 14 days), `because` ("Because you watched …"), `top_rated` (8.0 or more, at
//! least 50 votes when the count is known), `rating` ("★ 7.9 on TMDB", only when none of the
//! four before applies) and `new_episodes` (a series with unwatched episodes added in the last 14
//! days).

use std::collections::{HashMap, HashSet};

use reel_core::identity::TitleKind;
use sqlx::SqlitePool;

use super::{BadgeKind, FeedBadge, catalog::Catalog, ids_json, now_s};
use crate::error::ApiResult;

pub(super) const TOP_N: usize = 10;
const WINDOW_DAYS: i64 = 7;
/// "Recently added" and "New episodes": within this many days.
pub(super) const RECENT_DAYS: i64 = 14;
const MAX_BADGES: usize = 3;

/// Distinct viewers and plays per title over the last [`WINDOW_DAYS`].
#[derive(Debug, Default, Clone)]
pub(super) struct Activity {
    viewers: HashSet<i64>,
    plays: i64,
}

/// This week's watch activity across all users, per catalog title.
pub(super) async fn weekly_activity(
    db: &SqlitePool,
    cat: &Catalog,
) -> ApiResult<HashMap<u32, Activity>> {
    let since = now_s() - WINDOW_DAYS * 86_400;
    let mut out: HashMap<u32, Activity> = HashMap::new();
    let mut add = |idx: u32, user: i64, plays: i64| {
        let a = out.entry(idx).or_default();
        a.viewers.insert(user);
        a.plays += plays;
    };
    let lib: Vec<(i64, i64, i64)> = sqlx::query_as(
        "SELECT CASE WHEN i.kind = 'episode' THEN COALESCE( \
             (SELECT p.parent_id FROM media_items p WHERE p.id = i.parent_id AND p.kind = 'season'), \
             i.parent_id) ELSE i.id END AS top, w.user_id, count(*) \
         FROM watch_state w JOIN media_items i ON i.id = w.item_id \
         WHERE w.last_played_at >= ? AND i.kind IN ('movie', 'episode') GROUP BY top, w.user_id",
    )
    .bind(since)
    .fetch_all(db)
    .await?;
    for (top, user, plays) in lib {
        if let Some(idx) = cat.by_item(top) {
            add(idx, user, plays);
        }
    }
    let vod: Vec<(String, Option<i64>, i64, i64)> = sqlx::query_as(
        "SELECT w.kind, CASE WHEN w.kind = 'movie' THEN w.item_id ELSE e.series_pk END AS id, \
           w.user_id, count(*) \
         FROM vod_watch w LEFT JOIN vod_episodes e ON w.kind = 'episode' AND e.id = w.item_id \
         WHERE w.last_played_at >= ? GROUP BY 1, 2, 3",
    )
    .bind(since)
    .fetch_all(db)
    .await?;
    for (kind, id, user, plays) in vod {
        let kind = if kind == "movie" {
            TitleKind::Movie
        } else {
            TitleKind::Series
        };
        if let Some(idx) = id.and_then(|id| cat.by_vod(kind, id)) {
            add(idx, user, plays);
        }
    }
    Ok(out)
}

/// The Top 10 among the titles `keep` accepts: watched titles by viewers, then plays; then
/// `trending` (catalog titles, TMDB's order) until there are ten.
pub(super) fn rank(
    activity: &HashMap<u32, Activity>,
    trending: &[u32],
    keep: impl Fn(u32) -> bool,
) -> Vec<u32> {
    let mut watched: Vec<(u32, usize, i64)> = activity
        .iter()
        .filter(|(i, _)| keep(**i))
        .map(|(i, a)| (*i, a.viewers.len(), a.plays))
        .collect();
    watched.sort_by(|a, b| b.1.cmp(&a.1).then(b.2.cmp(&a.2)).then(a.0.cmp(&b.0)));
    let mut out: Vec<u32> = watched.into_iter().map(|w| w.0).take(TOP_N).collect();
    for &i in trending {
        if out.len() >= TOP_N {
            break;
        }
        if keep(i) && !out.contains(&i) {
            out.push(i);
        }
    }
    out
}

/// Two trending lists taken in turn (movies and shows for the mixed Home row).
pub(super) fn interleave(a: &[u32], b: &[u32]) -> Vec<u32> {
    let mut out = Vec::with_capacity(a.len() + b.len());
    for n in 0..a.len().max(b.len()) {
        out.extend(a.get(n));
        out.extend(b.get(n));
    }
    out
}

/// What is known about one title for one user; [`badges`] turns it into chips.
#[derive(Debug, Default, Clone)]
pub(super) struct Facts {
    /// 1-based position in the Top 10 of its kind.
    pub rank: Option<(usize, TitleKind)>,
    pub recently_added: bool,
    /// The title the recommendation came from.
    pub because: Option<String>,
    pub top_rated: bool,
    /// The rating, and whether it is TMDB's.
    pub rating: Option<(f64, bool)>,
    pub new_episodes: bool,
}

/// At most [`MAX_BADGES`] badges in the fixed order of §7.4.
pub(super) fn badges(f: &Facts) -> Vec<FeedBadge> {
    let mut out = Vec::new();
    let mut add = |kind: BadgeKind, label: String| out.push(FeedBadge { kind, label });
    if let Some((n, kind)) = f.rank {
        let what = match kind {
            TitleKind::Movie => "Movies",
            TitleKind::Series => "Shows",
        };
        add(BadgeKind::Rank, format!("#{n} in {what}"));
    }
    if f.recently_added {
        add(BadgeKind::New, "Recently added".into());
    }
    if let Some(seed) = &f.because {
        add(BadgeKind::Because, format!("Because you watched {seed}"));
    }
    if f.top_rated {
        add(BadgeKind::TopRated, "Top rated".into());
    }
    let any_above = f.rank.is_some() || f.recently_added || f.because.is_some() || f.top_rated;
    if !any_above && let Some((r, tmdb)) = f.rating {
        let r = (r * 10.0).round() / 10.0;
        add(
            BadgeKind::Rating,
            if tmdb {
                format!("★ {r:.1} on TMDB")
            } else {
                format!("★ {r:.1}")
            },
        );
    }
    if f.new_episodes {
        add(BadgeKind::NewEpisodes, "New episodes".into());
    }
    out.truncate(MAX_BADGES);
    out
}

/// Library shows among `shows` with an episode the user hasn't finished that was added in the
/// last [`RECENT_DAYS`], at least a day after the show itself (a new show is "Recently added").
pub(super) async fn library_new_episodes(
    db: &SqlitePool,
    uid: i64,
    shows: &[i64],
) -> ApiResult<HashSet<i64>> {
    if shows.is_empty() {
        return Ok(HashSet::new());
    }
    let ids: Vec<i64> = sqlx::query_scalar(
        "SELECT s.id FROM media_items s WHERE s.id IN (SELECT value FROM json_each(?2)) \
         AND s.kind = 'show' AND EXISTS (SELECT 1 FROM media_items e WHERE e.kind = 'episode' \
           AND (e.parent_id = s.id OR e.parent_id IN \
             (SELECT x.id FROM media_items x WHERE x.parent_id = s.id AND x.kind = 'season')) \
           AND e.added_at >= ?3 AND e.added_at > s.added_at + 86400 \
           AND NOT EXISTS (SELECT 1 FROM watch_state w WHERE w.user_id = ?1 AND w.item_id = e.id \
             AND w.played = 1))",
    )
    .bind(uid)
    .bind(ids_json(shows))
    .bind(now_s() - RECENT_DAYS * 86_400)
    .fetch_all(db)
    .await?;
    Ok(ids.into_iter().collect())
}

/// IPTV series among `series` (id, when the user last watched it) that the provider changed in
/// the last [`RECENT_DAYS`] and after that viewing. Xtream bumps a series' `last_modified` (our
/// `added_at`) when it adds episodes; episode lists themselves load only when a series is opened.
pub(super) async fn vod_new_episodes(
    db: &SqlitePool,
    series: &[(i64, i64)],
) -> ApiResult<HashSet<i64>> {
    if series.is_empty() {
        return Ok(HashSet::new());
    }
    let ids: Vec<i64> = series.iter().map(|s| s.0).collect();
    let rows: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT id, COALESCE(added_at, 0) FROM vod_series \
         WHERE id IN (SELECT value FROM json_each(?)) AND COALESCE(added_at, 0) >= ?",
    )
    .bind(ids_json(&ids))
    .bind(now_s() - RECENT_DAYS * 86_400)
    .fetch_all(db)
    .await?;
    let changed: HashMap<i64, i64> = rows.into_iter().collect();
    Ok(series
        .iter()
        .filter(|(id, last)| changed.get(id).is_some_and(|at| at > last))
        .map(|s| s.0)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn labels(f: &Facts) -> Vec<String> {
        badges(f).into_iter().map(|b| b.label).collect()
    }

    #[test]
    fn badge_priority_and_limit() {
        let all = Facts {
            rank: Some((2, TitleKind::Movie)),
            recently_added: true,
            because: Some("Dune".into()),
            top_rated: true,
            rating: Some((8.44, true)),
            new_episodes: true,
        };
        assert_eq!(
            labels(&all),
            ["#2 in Movies", "Recently added", "Because you watched Dune"]
        );
        let show = Facts {
            rank: Some((1, TitleKind::Series)),
            top_rated: true,
            new_episodes: true,
            ..Default::default()
        };
        assert_eq!(labels(&show), ["#1 in Shows", "Top rated", "New episodes"]);
        // the rating is the default badge only
        let plain = Facts {
            rating: Some((7.86, true)),
            new_episodes: true,
            ..Default::default()
        };
        assert_eq!(labels(&plain), ["★ 7.9 on TMDB", "New episodes"]);
        let provider = Facts {
            rating: Some((6.0, false)),
            ..Default::default()
        };
        assert_eq!(labels(&provider), ["★ 6.0"]);
        assert!(badges(&Facts::default()).is_empty());
    }

    #[test]
    fn ranking_and_trending_fill() {
        let act = |users: &[i64], plays| Activity {
            viewers: users.iter().copied().collect(),
            plays,
        };
        let activity: HashMap<u32, Activity> = [
            (1, act(&[1, 2], 2)),
            (2, act(&[1, 2], 5)),
            (3, act(&[1, 2, 3], 3)),
            (4, act(&[1], 9)),
        ]
        .into_iter()
        .collect();
        assert_eq!(rank(&activity, &[9, 2, 8], |_| true), [3, 2, 1, 4, 9, 8]);
        assert_eq!(rank(&activity, &[9], |i| i != 2), [3, 1, 4, 9]);
        let many: Vec<u32> = (100..120).collect();
        assert_eq!(rank(&HashMap::new(), &many, |_| true).len(), TOP_N);
        assert_eq!(interleave(&[1, 2, 3], &[7]), [1, 7, 2, 3]);
    }
}
