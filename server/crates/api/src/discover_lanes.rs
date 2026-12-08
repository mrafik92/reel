//! `GET /discover/lanes` (#474): the Discover page's lanes in one call. TMDB lists, Trakt, the
//! IPTV catalog and the viewer's own history, in a fixed order, each title shown once.
//!
//! Every source is cached (TMDB and Trakt responses for one to 24 hours), so a page load costs a
//! handful of database queries once the caches are warm. A lane whose source fails, times out or
//! isn't configured is left out; the page only fails when TMDB itself isn't configured.

use std::{collections::HashSet, future::Future, pin::Pin, time::Duration};

use axum::{Json, extract::State};
use futures_util::future::join_all;
use reel_core::identity::TitleKind;
use reel_metadata::{TmdbClient, tmdb::SearchResult};
use reel_requests::{MediaType, reviews::TraktClient};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult, ErrorBody},
    requests::{Availability, DiscoverCardDto, card_dto, scope_cards},
};

/// Where a lane's titles come from (the small tag next to its heading).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LaneSource {
    Tmdb,
    Trakt,
    Iptv,
    /// Built from the viewer's own watching.
    ForYou,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DiscoverLaneDto {
    /// Stable id, e.g. `trending-week`, `service-netflix`, `because-movie-603`.
    pub id: String,
    pub title: String,
    pub source: LaneSource,
    pub cards: Vec<DiscoverCardDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DiscoverLanesDto {
    pub lanes: Vec<DiscoverLaneDto>,
}

/// Cards per lane, and the fewest a lane keeps after earlier lanes took their titles.
const LANE_MAX: usize = 20;
const LANE_MIN: usize = 6;
/// A source slower than this is left out of this page load (its cache still fills).
const LANE_TIMEOUT: Duration = Duration::from_secs(8);
const HOUR: u64 = 3600;

/// Streaming services with a *New on …* lane: config key, label, TMDB watch provider ids
/// (`|` = any of them; the same service has different ids in some regions). Checked against
/// TMDB's `/watch/providers/movie` on 2026-12-06.
const SERVICES: &[(&str, &str, &str)] = &[
    ("netflix", "Netflix", "8"),
    ("apple", "Apple TV+", "350"),
    ("disney", "Disney+", "337"),
    ("prime", "Prime Video", "9|119"),
    ("max", "HBO Max", "1899|384"),
    ("hbo", "HBO Max", "1899|384"),
    ("hulu", "Hulu", "15"),
    ("paramount", "Paramount+", "2303|2616|531"),
    ("peacock", "Peacock", "386|387"),
];

/// Movie genres *Hidden gems* rotates through, one a day.
const GEM_GENRES: &[(i64, &str)] = &[
    (53, "Thriller"),
    (35, "Comedy"),
    (878, "Science fiction"),
    (18, "Drama"),
    (80, "Crime"),
    (16, "Animation"),
    (9648, "Mystery"),
    (12, "Adventure"),
    (27, "Horror"),
    (10749, "Romance"),
    (28, "Action"),
    (99, "Documentary"),
    (14, "Fantasy"),
    (36, "History"),
];

type Fetch<'a> = Pin<Box<dyn Future<Output = Result<Vec<SearchResult>, String>> + Send + 'a>>;

struct Plan<'a> {
    id: String,
    title: String,
    source: LaneSource,
    fetch: Fetch<'a>,
}

/// One configured `REEL_DISCOVER_SERVICES` entry: a known key, or `Label:id[|id]`.
pub(crate) fn service(entry: &str) -> Option<(String, String, String)> {
    let entry = entry.trim();
    if let Some((label, ids)) = entry.split_once(':') {
        let ok = !label.trim().is_empty()
            && !ids.is_empty()
            && ids
                .split('|')
                .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
        return ok.then(|| {
            let label = label.trim().to_string();
            (slug(&label), label, ids.to_string())
        });
    }
    let key = entry.to_ascii_lowercase();
    SERVICES
        .iter()
        .find(|(k, ..)| *k == key)
        .map(|(k, label, ids)| (k.to_string(), label.to_string(), ids.to_string()))
}

fn slug(s: &str) -> String {
    reel_core::text::fold(s)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
}

fn now_s() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

/// `YYYY-MM-DD`, `days` from today (UTC).
fn day(days: i64) -> String {
    reel_iptv::xmltv::fmt_date(now_s() + days * 86_400)
}

fn tag(mut v: Vec<SearchResult>, media: &str) -> Vec<SearchResult> {
    for r in &mut v {
        if r.media_type.is_none() {
            r.media_type = Some(media.into());
        }
    }
    v
}

fn by_popularity(a: &SearchResult, b: &SearchResult) -> std::cmp::Ordering {
    b.popularity
        .unwrap_or(0.0)
        .partial_cmp(&a.popularity.unwrap_or(0.0))
        .unwrap_or(std::cmp::Ordering::Equal)
}

/// A cached TMDB list; items without a type get `media`.
fn list<'a>(
    tmdb: &'a TmdbClient,
    path: String,
    params: Vec<(&'static str, String)>,
    ttl_h: u64,
    media: &'static str,
) -> Fetch<'a> {
    Box::pin(async move {
        let p = tmdb
            .list_cached(&path, &params, Duration::from_secs(ttl_h * HOUR))
            .await
            .map_err(|e| e.to_string())?;
        Ok(tag(p.results, media))
    })
}

/// Films and series of the same query, merged most popular first.
fn both<'a>(
    tmdb: &'a TmdbClient,
    movie: Vec<(&'static str, String)>,
    tv: Vec<(&'static str, String)>,
    ttl_h: u64,
) -> Fetch<'a> {
    Box::pin(async move {
        let (m, t) = tokio::join!(
            list(tmdb, "/discover/movie".into(), movie, ttl_h, "movie"),
            list(tmdb, "/discover/tv".into(), tv, ttl_h, "tv"),
        );
        let mut out = m?;
        out.extend(t?);
        out.sort_by(by_popularity);
        Ok(out)
    })
}

/// TMDB basics for `(media, tmdb_id)` pairs, in order; titles TMDB can't find are skipped.
async fn titles(tmdb: &TmdbClient, ids: Vec<(MediaType, i64)>) -> Vec<SearchResult> {
    join_all(
        ids.into_iter()
            .map(|(m, id)| tmdb.title_cached(m == MediaType::Tv, id)),
    )
    .await
    .into_iter()
    .filter_map(Result::ok)
    .collect()
}

/// A Trakt list, films and shows alternating.
fn trakt<'a>(
    tmdb: &'a TmdbClient,
    trakt: &'a TraktClient,
    which: &'static str,
    ttl_h: u64,
) -> Fetch<'a> {
    Box::pin(async move {
        let ttl = Duration::from_secs(ttl_h * HOUR);
        let (m, t) = tokio::join!(
            trakt.list(MediaType::Movie, which, 12, ttl),
            trakt.list(MediaType::Tv, which, 12, ttl),
        );
        let (m, t) = (m.map_err(|e| e.to_string())?, t.map_err(|e| e.to_string())?);
        let mut ids = Vec::new();
        for i in 0..m.len().max(t.len()) {
            if let Some(id) = m.get(i) {
                ids.push((MediaType::Movie, *id));
            }
            if let Some(id) = t.get(i) {
                ids.push((MediaType::Tv, *id));
            }
        }
        Ok(titles(tmdb, ids).await)
    })
}

/// The IPTV provider's newest films and series that TMDB knows, newest first.
fn iptv<'a>(st: &'a AppState, tmdb: &'a TmdbClient) -> Fetch<'a> {
    Box::pin(async move {
        let rows: Vec<(String, i64, i64)> = sqlx::query_as(
            "SELECT kind, tmdb_id, added FROM ( \
               SELECT 'movie' AS kind, tmdb_id, max(added_at) AS added FROM vod_movies \
                 WHERE missing = 0 AND duplicate = 0 AND tmdb_id > 0 AND added_at IS NOT NULL \
                 GROUP BY tmdb_id ORDER BY added DESC LIMIT ?1) \
             UNION ALL SELECT kind, tmdb_id, added FROM ( \
               SELECT 'tv' AS kind, tmdb_id, max(added_at) AS added FROM vod_series \
                 WHERE missing = 0 AND duplicate = 0 AND tmdb_id > 0 AND added_at IS NOT NULL \
                 GROUP BY tmdb_id ORDER BY added DESC LIMIT ?1) \
             ORDER BY added DESC, tmdb_id LIMIT ?1",
        )
        .bind((LANE_MAX * 2) as i64)
        .fetch_all(&st.db)
        .await
        .map_err(|e| e.to_string())?;
        let ids = rows
            .into_iter()
            .filter_map(|(k, id, _)| MediaType::parse(&k).map(|m| (m, id)))
            .collect();
        Ok(titles(tmdb, ids).await)
    })
}

/// TMDB recommendations for one title the viewer finished.
fn because<'a>(tmdb: &'a TmdbClient, tv: bool, id: i64) -> Fetch<'a> {
    Box::pin(async move {
        let p = tmdb
            .recommendations(tv, id)
            .await
            .map_err(|e| e.to_string())?;
        Ok(tag(p.results, if tv { "tv" } else { "movie" }))
    })
}

/// The lanes, in order, for this viewer.
async fn plan<'a>(
    st: &'a AppState,
    u: &AuthUser,
    tmdb: &'a TmdbClient,
) -> ApiResult<Vec<Plan<'a>>> {
    let region = st.config.discover_region.trim().to_ascii_uppercase();
    let region = if region.len() == 2 {
        region
    } else {
        "US".into()
    };
    let r = || ("region", region.clone());
    let mut out: Vec<Plan<'a>> = Vec::new();
    let mut push = |id: &str, title: String, source: LaneSource, fetch: Fetch<'a>| {
        out.push(Plan {
            id: id.into(),
            title,
            source,
            fetch,
        });
    };

    push(
        "trending-week",
        "Trending this week".into(),
        LaneSource::Tmdb,
        list(tmdb, "/trending/all/week".into(), vec![], 3, "movie"),
    );
    push(
        "trending-day",
        "Trending today".into(),
        LaneSource::Tmdb,
        list(tmdb, "/trending/all/day".into(), vec![], 1, "movie"),
    );
    if let Some(t) = &st.trakt {
        push(
            "trakt-trending",
            "Hot right now".into(),
            LaneSource::Trakt,
            trakt(tmdb, t, "trending", 1),
        );
    }
    for entry in &st.config.discover_services {
        let Some((key, label, ids)) = service(entry) else {
            tracing::warn!(entry, "unknown REEL_DISCOVER_SERVICES entry");
            continue;
        };
        let common = |date_gte: &'static str, date_lte: &'static str, back: i64| {
            vec![
                ("with_watch_providers", ids.clone()),
                ("watch_region", region.clone()),
                ("with_watch_monetization_types", "flatrate".into()),
                ("sort_by", "popularity.desc".into()),
                (date_gte, day(-back)),
                (date_lte, day(0)),
            ]
        };
        // Films released lately, and series with an episode out lately (new seasons count).
        let fetch = both(
            tmdb,
            common("primary_release_date.gte", "primary_release_date.lte", 90),
            common("air_date.gte", "air_date.lte", 45),
            6,
        );
        push(
            &format!("service-{key}"),
            format!("New on {label}"),
            LaneSource::Tmdb,
            fetch,
        );
    }
    if u.user.can_vod() {
        push(
            "iptv-new",
            "New on IPTV".into(),
            LaneSource::Iptv,
            iptv(st, tmdb),
        );
    }
    push(
        "digital",
        "Out this week · digital".into(),
        LaneSource::Tmdb,
        list(
            tmdb,
            "/discover/movie".into(),
            vec![
                ("with_release_type", "4".into()),
                ("release_date.gte", day(-14)),
                ("release_date.lte", day(0)),
                ("sort_by", "popularity.desc".into()),
                r(),
            ],
            6,
            "movie",
        ),
    );
    push(
        "new-episodes",
        "New episodes this week".into(),
        LaneSource::Tmdb,
        list(tmdb, "/tv/on_the_air".into(), vec![], 6, "tv"),
    );

    // Because you watched … (up to two of the viewer's latest finished titles)
    let cat = st.feed.catalog(&st.db).await?;
    let seen = crate::feed::history(st, u.user.id, &cat).await?;
    let mut seeds: Vec<(u32, i64)> = seen
        .iter()
        .filter(|(i, s)| s.finished && cat.titles[**i as usize].tmdb_id.is_some())
        .map(|(i, s)| (*i, s.last))
        .collect();
    seeds.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    for (idx, _) in seeds.into_iter().take(2) {
        let t = &cat.titles[idx as usize];
        let tv = t.kind == TitleKind::Series;
        let id = t.tmdb_id.unwrap_or_default();
        push(
            &format!("because-{}-{id}", if tv { "tv" } else { "movie" }),
            format!("Because you watched {}", t.title),
            LaneSource::ForYou,
            because(tmdb, tv, id),
        );
    }

    if let Some(t) = &st.trakt {
        push(
            "trakt-anticipated",
            "Most anticipated".into(),
            LaneSource::Trakt,
            trakt(tmdb, t, "anticipated", 6),
        );
    }
    push(
        "in-cinemas",
        "In cinemas now".into(),
        LaneSource::Tmdb,
        list(tmdb, "/movie/now_playing".into(), vec![r()], 6, "movie"),
    );
    let (gid, gname) = GEM_GENRES[(now_s() / 86_400) as usize % GEM_GENRES.len()];
    push(
        "hidden-gems",
        format!("Hidden gems · {gname}"),
        LaneSource::Tmdb,
        list(
            tmdb,
            "/discover/movie".into(),
            vec![
                ("with_genres", gid.to_string()),
                ("vote_average.gte", "7.4".into()),
                ("vote_count.gte", "150".into()),
                ("vote_count.lte", "2500".into()),
                ("primary_release_date.gte", "1985-01-01".into()),
                ("sort_by", "vote_average.desc".into()),
            ],
            24,
            "movie",
        ),
    );
    push(
        "coming-soon",
        "Coming soon".into(),
        LaneSource::Tmdb,
        list(tmdb, "/movie/upcoming".into(), vec![r()], 6, "movie"),
    );
    Ok(out)
}

/// Posters fetched at once by [`warm_posters`]; the rest of the download slots stay free for
/// the images the viewer's screen asks for.
const WARM_AT_ONCE: usize = 3;
/// The width Discover cards ask for (`DiscoverCard`'s `<Img width>`).
const CARD_POSTER_W: u32 = 342;

/// Cache every card's poster in the background, in lane order (#497): Discover's titles change
/// daily, so most of them aren't in the image cache yet when the page asks. Cached ones cost a
/// file check; one the page asks for meanwhile joins the same download.
fn warm_posters(st: &AppState, posters: Vec<String>) {
    use futures_util::StreamExt;
    let images = st.images.clone();
    tokio::spawn(async move {
        futures_util::stream::iter(posters)
            .for_each_concurrent(WARM_AT_ONCE, |p| {
                let images = images.clone();
                async move {
                    let _ = images
                        .get(reel_metadata::ImageKind::Poster, &p, CARD_POSTER_W)
                        .await;
                }
            })
            .await;
    });
}

/// Discover's lanes for this viewer, in order, each title once.
#[utoipa::path(
    get,
    path = "/discover/lanes",
    responses(
        (status = 200, body = DiscoverLanesDto),
        (status = 424, description = "TMDB not configured", body = ErrorBody)
    )
)]
pub async fn discover_lanes(
    State(st): State<AppState>,
    u: AuthUser,
) -> ApiResult<Json<DiscoverLanesDto>> {
    let Some(tmdb) = st.tmdb.as_ref() else {
        return Err(reel_requests::Error::NotConfigured("TMDB is not configured".into()).into());
    };
    let plans = plan(&st, &u, tmdb).await?;
    let (heads, fetches): (Vec<_>, Vec<_>) = plans
        .into_iter()
        .map(|p| ((p.id, p.title, p.source), p.fetch))
        .unzip();
    let results = join_all(
        fetches
            .into_iter()
            .map(|f| tokio::time::timeout(LANE_TIMEOUT, f)),
    )
    .await;

    // Each title once, in lane order.
    let mut used: HashSet<(String, i64)> = HashSet::new();
    let mut lanes: Vec<((String, String, LaneSource), Vec<SearchResult>)> = Vec::new();
    for (head, res) in heads.into_iter().zip(results) {
        let items = match res {
            Ok(Ok(v)) => v,
            Ok(Err(e)) => {
                tracing::warn!(lane = head.0, error = %e, "Discover lane failed");
                continue;
            }
            Err(_) => {
                tracing::warn!(lane = head.0, "Discover lane timed out");
                continue;
            }
        };
        let mut picked = Vec::new();
        for r in items {
            let Some(m) = r.media_type.clone().filter(|m| m == "movie" || m == "tv") else {
                continue; // people in `trending/all`
            };
            if r.poster_path.is_none() || !used.insert((m, r.id)) {
                continue;
            }
            picked.push(r);
            if picked.len() == LANE_MAX {
                break;
            }
        }
        lanes.push((head, picked));
    }

    // One availability / progress / IPTV-twin pass over every card.
    let lens: Vec<usize> = lanes.iter().map(|l| l.1.len()).collect();
    let all: Vec<SearchResult> = lanes
        .iter_mut()
        .flat_map(|l| std::mem::take(&mut l.1))
        .collect();
    if tmdb.is_public() {
        warm_posters(
            &st,
            all.iter().filter_map(|r| r.poster_path.clone()).collect(),
        );
    }
    let cards = st.requests.discovery().cards(all, None).await?;
    if cards.len() != lens.iter().sum::<usize>() {
        return Err(ApiError::Internal("discover lanes lost cards".into()));
    }
    let sg = st.signer(&u);
    let mut dtos: Vec<DiscoverCardDto> = cards.iter().map(|c| card_dto(c, &sg)).collect();
    scope_cards(&st, &u.user, &sg, dtos.iter_mut()).await?;

    let mut it = dtos.into_iter();
    let mut out = Vec::new();
    for ((id, title, source), n) in lanes.into_iter().map(|l| l.0).zip(lens) {
        let mut cards: Vec<DiscoverCardDto> = it.by_ref().take(n).collect();
        if source == LaneSource::Iptv {
            // What the library already has isn't news.
            cards.retain(|c| !matches!(c.status, Availability::Available));
        }
        // Trending this week always shows; later lanes need enough left after the earlier ones.
        if cards.is_empty() || (id != "trending-week" && cards.len() < LANE_MIN) {
            continue;
        }
        out.push(DiscoverLaneDto {
            id,
            title,
            source,
            cards,
        });
    }
    Ok(Json(DiscoverLanesDto { lanes: out }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn services_by_key_or_label_and_id() {
        assert_eq!(
            service("Netflix"),
            Some(("netflix".into(), "Netflix".into(), "8".into()))
        );
        assert_eq!(
            service(" max "),
            Some(("max".into(), "HBO Max".into(), "1899|384".into()))
        );
        assert_eq!(
            service("Shahid VIP:1715"),
            Some(("shahid-vip".into(), "Shahid VIP".into(), "1715".into()))
        );
        assert_eq!(service("Shahid:abc"), None);
        assert_eq!(service(":8"), None);
        assert_eq!(service("nope"), None);
    }

    #[test]
    fn days_are_iso_dates() {
        let d = day(0);
        assert_eq!(d.len(), 10);
        assert_eq!(&d[4..5], "-");
        assert!(day(-1) < d && d < day(1));
    }
}
