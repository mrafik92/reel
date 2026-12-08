//! Home feed (#175): one server-built feed for the new Home and the Shows / Movies tabs (epic
//! #349, design doc §7.2), with library and IPTV titles together.
//!
//! A feed is built in two steps:
//!
//! 1. **Plan** (per user and type, cached 60 s): which titles go in the billboard and in which
//!    rows, from the shared [`catalog::Catalog`] (one entry per title across libraries and IPTV)
//!    and the user's state (progress, history, My List). A watch-state or My List change drops the
//!    user's plans ([`FeedCache::invalidate`]).
//! 2. **Page** (per request): the display fields of the titles on the requested page (synopsis,
//!    artwork URLs signed for the caller's session, progress), read in a few batched queries.
//!
//! Titles carry ids, not paths: `item_id` / `vod_id` + `kind` for the title page and a
//! [`FeedPlay`] for the player, the same ids the web client's link builders already take.

pub(crate) mod badges;
pub(crate) mod catalog;
pub(crate) mod categories;
pub(crate) mod similar;

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Json,
    extract::{Query, State},
    response::{IntoResponse, Response},
};
use reel_core::identity::{TitleId, TitleKind};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use utoipa::{IntoParams, ToSchema};

use crate::{
    AppState,
    auth::{AuthUser, vis_json},
    browse::unit,
    error::{ApiError, ApiResult, ErrorBody},
    requests::tmdb_image,
    routes::{image_url, library_continuation_at, logo_url},
    vod::{continuation::continuation_rows, vod_image},
};
use catalog::{CatTitle, Catalog};

/// How long a user's feed plan is reused.
const PLAN_TTL: Duration = Duration::from_secs(60);
/// The shared catalog is rebuilt at least this often…
const CATALOG_MAX_AGE: Duration = Duration::from_secs(600);
/// …and when its fingerprint changed, checked at most this often.
const CATALOG_CHECK: Duration = Duration::from_secs(15);
const ROW_ITEMS: usize = 20;
/// Rows per page; the first page also carries the billboard and the tiles.
const PAGE_ROWS: usize = 4;
const BILLBOARD: usize = 5;
/// Billboard candidates the daily pick chooses from.
const BILLBOARD_POOL: usize = 25;
const MIN_ROW: usize = 4;
const MIN_GENRE_ROW: usize = 6;
const MAX_GENRE_ROWS: usize = 12;
const MAX_BECAUSE_ROWS: usize = 2;
/// A title appears in at most this many computed rows (Continue watching and My List aside).
const MAX_ROWS_PER_TITLE: u8 = 2;
const OVERVIEW_CHARS: usize = 240;
/// TMDB recommendation lookups warming in the background at once.
const MAX_WARMING: usize = 8;

// ───────────────────────── DTOs ─────────────────────────

/// Where a title can be played from, for this user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum FeedSource {
    Library,
    Iptv,
    /// In a library and on IPTV; plays the library copy.
    Both,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum FeedKind {
    Movie,
    Show,
}

impl From<TitleKind> for FeedKind {
    fn from(k: TitleKind) -> Self {
        match k {
            TitleKind::Movie => FeedKind::Movie,
            TitleKind::Series => FeedKind::Show,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PlaySource {
    Library,
    Iptv,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum VodPlayKind {
    Movie,
    Episode,
}

/// What Play starts. Library: the movie or episode item (`/play/{id}`). IPTV: `/vod/play/{vod_kind}/{id}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct FeedPlay {
    pub source: PlaySource,
    /// Library item id, or IPTV movie / episode id.
    pub id: i64,
    /// IPTV only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vod_kind: Option<VodPlayKind>,
    /// IPTV episode: its series (`vod_series.id`), for the player's way back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_id: Option<i64>,
    /// Resume position in seconds, when there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position_s: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub season_no: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_no: Option<i64>,
    /// An episode in Continue watching: its name (#456).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_title: Option<String>,
    /// An episode in Continue watching: its synopsis, up to 240 characters (#456).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_overview: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum BadgeKind {
    /// "#2 in Movies"
    Rank,
    /// "Recently added"
    New,
    /// "Because you watched …"
    Because,
    TopRated,
    /// "★ 7.9 on TMDB"
    Rating,
    NewEpisodes,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct FeedBadge {
    pub kind: BadgeKind,
    pub label: String,
}

/// Everything a card, the focus card and the billboard show for one title: focusing a card needs
/// no other request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct FeedTitle {
    /// Stable per title: `movie:tmdb:603`, else `movie:item:12` / `show:vod:55`.
    pub key: String,
    pub source: FeedSource,
    /// The library movie / show (title page `/item/{item_id}`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_id: Option<i64>,
    /// The IPTV movie / series (title page `/vod/{movie|series}/{vod_id}`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vod_id: Option<i64>,
    pub kind: FeedKind,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub year: Option<i64>,
    /// Up to two.
    pub genres: Vec<String>,
    /// Movies.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_s: Option<i64>,
    /// Shows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seasons: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_rating: Option<String>,
    /// 0–10.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rating: Option<f64>,
    /// Up to 240 characters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overview: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tagline: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub poster_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backdrop_url: Option<String>,
    /// Transparent title art (#350).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logo_url: Option<String>,
    /// 0..1, while in progress.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<f64>,
    /// Seconds left of what Play resumes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remaining_s: Option<i64>,
    pub in_list: bool,
    /// At most three, most important first (#352).
    pub badges: Vec<FeedBadge>,
    /// Absent when there is nothing to start yet (an IPTV series whose episodes were never
    /// listed): open the title instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub play: Option<FeedPlay>,
    /// The other source's copy (`source: both`), offered as an alternative.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_play: Option<FeedPlay>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum FeedRowKind {
    ContinueWatching,
    MyList,
    Because,
    Top10,
    New,
    Genre,
    /// A row of a category page (#351).
    Category,
}

/// Where a row's "See all" card leads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(tag = "to", rename_all = "snake_case")]
pub enum FeedSeeAll {
    /// A category page (`GET /categories/{slug}/rows`, #351).
    Category {
        slug: String,
    },
    MyList,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct FeedRow {
    /// Stable within a feed: `continue`, `my-list`, `because-<key>`, `new`, `genre-<slug>`.
    pub id: String,
    pub kind: FeedRowKind,
    pub title: String,
    /// At most 20.
    pub items: Vec<FeedTitle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub see_all: Option<FeedSeeAll>,
}

/// A category tile (#351): the client owns the lettering CSS for each `style`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct FeedTile {
    pub slug: String,
    pub label: String,
    /// `wide`, `cond`, `ext`, `stack`, `script`, `two`, `italic`, `serif` or `mono`.
    pub style: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Feed {
    /// Up to five featured titles (first page only).
    pub billboard: Vec<FeedTitle>,
    /// Category tiles (first page only).
    pub tiles: Vec<FeedTile>,
    /// Four rows per page.
    pub rows: Vec<FeedRow>,
    /// Pass as `cursor` for the next rows; absent on the last page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct FeedQuery {
    /// `all` (default), `movie` or `show`.
    #[serde(rename = "type")]
    pub kind: Option<String>,
    /// `all` (default), `library` or `iptv` (#434): only titles with a copy from that source, which
    /// is the copy they play and show.
    pub source: Option<String>,
    /// `next` of the previous page.
    pub cursor: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum FeedType {
    All,
    Movie,
    Show,
}

impl FeedType {
    fn parse(s: Option<&str>) -> ApiResult<Self> {
        match s.unwrap_or("all") {
            "" | "all" => Ok(FeedType::All),
            "movie" | "movies" => Ok(FeedType::Movie),
            "show" | "shows" | "series" | "tv" => Ok(FeedType::Show),
            o => Err(ApiError::BadRequest(format!(
                "unknown type '{o}' (all | movie | show)"
            ))),
        }
    }

    fn kind(self) -> Option<TitleKind> {
        match self {
            FeedType::All => None,
            FeedType::Movie => Some(TitleKind::Movie),
            FeedType::Show => Some(TitleKind::Series),
        }
    }
}

/// Which copies a feed may use (#434): the Shows and Movies tabs' All · My library · IPTV switch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum SourceFilter {
    All,
    /// Only titles with a library copy the user can see, shown and played from it.
    Library,
    /// Only titles with an IPTV copy the user may open, shown and played from it.
    Iptv,
}

impl SourceFilter {
    pub(crate) fn parse(s: Option<&str>) -> ApiResult<Self> {
        match s.unwrap_or("all") {
            "" | "all" => Ok(SourceFilter::All),
            "library" => Ok(SourceFilter::Library),
            "iptv" => Ok(SourceFilter::Iptv),
            o => Err(ApiError::BadRequest(format!(
                "unknown source '{o}' (all | library | iptv)"
            ))),
        }
    }
}

// ───────────────────────── cache ─────────────────────────

#[derive(Default)]
struct CatalogSlot {
    cat: Option<Arc<Catalog>>,
    built: Option<Instant>,
    checked: Option<Instant>,
    fingerprint: String,
}

#[derive(Default)]
struct Plans {
    /// Keyed by everything a plan is built from: user, type and source.
    map: HashMap<(i64, FeedType, SourceFilter), (Instant, Arc<Plan>)>,
    /// Bumped by [`FeedCache::invalidate`], so a plan built from older state isn't stored.
    generation: HashMap<i64, u64>,
}

/// The shared catalog and the per-user feed plans (in [`AppState::feed`]).
#[derive(Default)]
pub struct FeedCache {
    catalog: tokio::sync::Mutex<CatalogSlot>,
    plans: Mutex<Plans>,
    /// TMDB recommendation lookups running in the background: `(tv, tmdb id)`.
    warming: Mutex<HashSet<(bool, i64)>>,
}

impl FeedCache {
    /// Drop `uid`'s feeds: their progress, history or My List changed.
    pub fn invalidate(&self, uid: i64) {
        let mut p = self.plans.lock().unwrap_or_else(|e| e.into_inner());
        p.map.retain(|k, _| k.0 != uid);
        *p.generation.entry(uid).or_default() += 1;
    }

    /// The merged catalog, rebuilt when it is old or what it was built from changed. Concurrent
    /// callers wait for one rebuild.
    pub(crate) async fn catalog(&self, db: &sqlx::SqlitePool) -> ApiResult<Arc<Catalog>> {
        let mut slot = self.catalog.lock().await;
        if let (Some(cat), Some(built)) = (&slot.cat, slot.built)
            && built.elapsed() < CATALOG_MAX_AGE
        {
            if slot.checked.is_some_and(|c| c.elapsed() < CATALOG_CHECK) {
                return Ok(cat.clone());
            }
            let cat = cat.clone();
            let fp = catalog::fingerprint(db).await?;
            slot.checked = Some(Instant::now());
            if fp == slot.fingerprint {
                return Ok(cat);
            }
        }
        let started = Instant::now();
        let fingerprint = catalog::fingerprint(db).await?;
        let cat = Arc::new(Catalog::load(db).await?);
        tracing::debug!(
            titles = cat.titles.len(),
            ms = started.elapsed().as_millis() as u64,
            "feed catalog built"
        );
        *slot = CatalogSlot {
            cat: Some(cat.clone()),
            built: Some(Instant::now()),
            checked: Some(Instant::now()),
            fingerprint,
        };
        Ok(cat)
    }

    async fn plan(
        &self,
        st: &AppState,
        u: &AuthUser,
        ft: FeedType,
        src: SourceFilter,
    ) -> ApiResult<Arc<Plan>> {
        let key = (u.id(), ft, src);
        let generation = {
            let p = self.plans.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((at, plan)) = p.map.get(&key)
                && at.elapsed() < PLAN_TTL
            {
                return Ok(plan.clone());
            }
            p.generation.get(&u.id()).copied().unwrap_or(0)
        };
        let plan = Arc::new(build_plan(st, u, ft, src).await?);
        let mut p = self.plans.lock().unwrap_or_else(|e| e.into_inner());
        if p.generation.get(&u.id()).copied().unwrap_or(0) == generation {
            if p.map.len() >= 1000 {
                p.map.retain(|_, (at, _)| at.elapsed() < PLAN_TTL);
            }
            p.map.insert(key, (Instant::now(), plan.clone()));
        }
        Ok(plan)
    }

    /// Run a TMDB lookup in the background, so a later feed finds it in the client's cache.
    /// `key` dedupes lookups already running: `(tv, tmdb id)`, or `(tv, 0)` for trending.
    fn warm<F>(self: &Arc<Self>, key: (bool, i64), lookup: F)
    where
        F: std::future::Future<Output = reel_metadata::Result<()>> + Send + 'static,
    {
        {
            let mut w = self.warming.lock().unwrap_or_else(|e| e.into_inner());
            if w.len() >= MAX_WARMING || !w.insert(key) {
                return;
            }
        }
        let me = self.clone();
        tokio::spawn(async move {
            if let Err(e) = lookup.await {
                tracing::debug!("feed: TMDB lookup {key:?} unavailable: {e}");
            }
            me.warming
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&key);
        });
    }

    fn warm_recommendations(self: &Arc<Self>, tmdb: &reel_metadata::TmdbClient, tv: bool, id: i64) {
        let tmdb = tmdb.clone();
        self.warm((tv, id), async move {
            tmdb.recommendations(tv, id).await.map(drop)
        });
    }

    /// More like this (#397): TMDB's recommendations and similar titles, under the same key as
    /// [`Self::warm_recommendations`].
    fn warm_similar(self: &Arc<Self>, tmdb: &reel_metadata::TmdbClient, tv: bool, id: i64) {
        let tmdb = tmdb.clone();
        self.warm((tv, id), async move {
            let (recs, like) = tokio::join!(tmdb.recommendations(tv, id), tmdb.similar(tv, id));
            recs.and(like).map(drop)
        });
    }

    fn warm_trending(self: &Arc<Self>, tmdb: &reel_metadata::TmdbClient, tv: bool) {
        let tmdb = tmdb.clone();
        self.warm((tv, 0), async move {
            tmdb.trending_week_cached(tv).await.map(drop)
        });
    }
}

// ───────────────────────── plan ─────────────────────────

/// What the user may see of a catalog entry, and which copies the feed's source filter keeps.
struct Access {
    /// Visible libraries (`None` = all).
    libraries: Option<HashSet<i64>>,
    /// IPTV VOD access.
    vod: bool,
    kind: Option<TitleKind>,
    /// The feed's source (#434). A copy it leaves out counts as absent everywhere: visibility,
    /// rows, ranks, hydration and what Play starts.
    source: SourceFilter,
}

impl Access {
    /// The library copies are in this feed.
    fn library_on(&self) -> bool {
        self.source != SourceFilter::Iptv
    }

    /// The IPTV copies are in this feed and the user may open them.
    fn vod_on(&self) -> bool {
        self.vod && self.source != SourceFilter::Library
    }

    /// The user's library copy, whatever the source filter.
    fn any_item(&self, t: &CatTitle) -> Option<i64> {
        t.lib
            .iter()
            .find(|c| {
                self.libraries
                    .as_ref()
                    .is_none_or(|v| v.contains(&c.library_id))
            })
            .map(|c| c.item_id)
    }

    fn item(&self, t: &CatTitle) -> Option<i64> {
        self.any_item(t).filter(|_| self.library_on())
    }

    fn vod(&self, t: &CatTitle) -> Option<i64> {
        t.vod.filter(|_| self.vod_on())
    }

    /// [`Self::sees`] from any source the user can open: a title watched on one source still names
    /// a "Because you watched" row of the other, and a category page exists for them.
    fn sees_any_source(&self, t: &CatTitle) -> bool {
        self.kind.is_none_or(|k| k == t.kind)
            && (self.any_item(t).is_some() || t.vod.is_some() && self.vod)
    }

    fn sees(&self, t: &CatTitle) -> bool {
        self.kind.is_none_or(|k| k == t.kind) && self.sees_any_kind(t)
    }

    /// [`Self::sees`] without the feed's type filter (Top 10 ranks are per kind).
    fn sees_any_kind(&self, t: &CatTitle) -> bool {
        self.item(t).is_some() || self.vod(t).is_some()
    }
}

/// Continue watching state of a title: what Play resumes.
#[derive(Debug, Clone)]
struct Cont {
    play: FeedPlay,
    progress: Option<f64>,
    remaining_s: Option<i64>,
}

struct PlanRow {
    id: String,
    kind: FeedRowKind,
    title: String,
    items: Vec<u32>,
    see_all: Option<FeedSeeAll>,
}

pub(crate) struct Plan {
    cat: Arc<Catalog>,
    access: Access,
    billboard: Vec<u32>,
    tiles: Vec<FeedTile>,
    rows: Vec<PlanRow>,
    cont: HashMap<u32, Cont>,
    in_list: HashSet<u32>,
    /// Films the user finished (they sink in category rows).
    watched: HashSet<u32>,
    /// Top 10 position per title, in its kind's list (#352).
    ranks: HashMap<u32, (usize, TitleKind)>,
    /// Titles recommended because of a finished title: that title's name.
    because_of: HashMap<u32, String>,
    /// When the user last watched each title they watched.
    last_seen: HashMap<u32, i64>,
}

/// A title the user played or started, and the latest activity.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Seen {
    /// The film played to the end, or an episode of the series did.
    pub finished: bool,
    pub last: i64,
}

fn now_s() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

/// Category slug of a genre name: folded, words joined with `-`.
pub(crate) fn genre_slug(name: &str) -> String {
    reel_core::text::fold(name)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
}

async fn build_plan(
    st: &AppState,
    u: &AuthUser,
    ft: FeedType,
    src: SourceFilter,
) -> ApiResult<Plan> {
    let started = Instant::now();
    let cat = st.feed.catalog(&st.db).await?;
    let visible = st.visible(&u.user).await?;
    let vis = vis_json(&visible);
    let access = Access {
        libraries: visible.map(|v| v.into_iter().collect()),
        vod: u.user.can_vod(),
        kind: ft.kind(),
        source: src,
    };
    let sees = |i: u32| access.sees(&cat.titles[i as usize]);

    let cont = continuation(st, u, &cat, &access, &vis).await?;
    let seen = history(st, u.id(), &cat).await?;
    let list = my_list(st, u.id(), &cat).await?;

    let mut rows: Vec<PlanRow> = Vec::new();
    let mut used: HashMap<u32, u8> = HashMap::new();

    // Continue watching / Next up (#135)
    let cont_ids: Vec<u32> = cont.iter().map(|(i, _)| *i).filter(|&i| sees(i)).collect();
    if !cont_ids.is_empty() {
        rows.push(PlanRow {
            id: "continue".into(),
            kind: FeedRowKind::ContinueWatching,
            title: "Continue watching".into(),
            items: cont_ids.into_iter().take(ROW_ITEMS).collect(),
            see_all: None,
        });
    }
    // My List (#139)
    let list_ids: Vec<u32> = list.iter().copied().filter(|&i| sees(i)).collect();
    if !list_ids.is_empty() {
        rows.push(PlanRow {
            id: "my-list".into(),
            kind: FeedRowKind::MyList,
            title: "My List".into(),
            see_all: (list_ids.len() > ROW_ITEMS).then_some(FeedSeeAll::MyList),
            items: list_ids.into_iter().take(ROW_ITEMS).collect(),
        });
    }

    // Because you watched … (TMDB recommendations, from the cache only)
    let mut because_of: HashMap<u32, String> = HashMap::new();
    if let Some(tmdb) = &st.tmdb {
        let mut seeds: Vec<(u32, Seen)> = seen
            .iter()
            .filter(|(i, s)| {
                let t = &cat.titles[**i as usize];
                s.finished && t.tmdb_id.is_some() && access.sees_any_source(t)
            })
            .map(|(i, s)| (*i, *s))
            .collect();
        seeds.sort_by(|a, b| b.1.last.cmp(&a.1.last).then(a.0.cmp(&b.0)));
        let mut because = 0;
        for (seed, _) in seeds.into_iter().take(6) {
            if because >= MAX_BECAUSE_ROWS {
                break;
            }
            let t = &cat.titles[seed as usize];
            let (tv, tmdb_id) = (t.kind == TitleKind::Series, t.tmdb_id.unwrap_or_default());
            let Some(recs) = tmdb.recommendations_if_cached(tv, tmdb_id) else {
                st.feed.warm_recommendations(tmdb, tv, tmdb_id);
                continue;
            };
            let mut picked: Vec<u32> = Vec::new();
            for r in &recs.results {
                if let Some(i) = cat.by_tmdb(t.kind, r.id)
                    && i != seed
                    && sees(i)
                    && !seen.contains_key(&i)
                    && !picked.contains(&i)
                {
                    picked.push(i);
                }
            }
            if picked.len() >= MIN_ROW {
                picked.truncate(ROW_ITEMS);
                for i in &picked {
                    *used.entry(*i).or_default() += 1;
                    because_of.entry(*i).or_insert_with(|| t.title.clone());
                }
                rows.push(PlanRow {
                    id: format!("because-{}", title_key(t)),
                    kind: FeedRowKind::Because,
                    title: format!("Because you watched {}", t.title),
                    items: picked,
                    see_all: None,
                });
                because += 1;
            }
        }
    }

    // Top 10 this week (#352): per kind for the rank badges; the row follows the feed's type.
    let activity = badges::weekly_activity(&st.db, &cat).await?;
    let trending = |tv: bool, kind: TitleKind| -> Vec<u32> {
        let Some(tmdb) = &st.tmdb else {
            return Vec::new();
        };
        match tmdb.trending_week_if_cached(tv) {
            Some(p) => p
                .results
                .iter()
                .filter_map(|r| cat.by_tmdb(kind, r.id))
                .collect(),
            None => {
                st.feed.warm_trending(tmdb, tv);
                Vec::new()
            }
        }
    };
    let (trend_movies, trend_shows) = (
        trending(false, TitleKind::Movie),
        trending(true, TitleKind::Series),
    );
    let (catr, accr) = (&*cat, &access);
    let of_kind = |k: TitleKind| {
        move |i: u32| {
            let t = &catr.titles[i as usize];
            t.kind == k && accr.sees_any_kind(t)
        }
    };
    let top_movies = badges::rank(&activity, &trend_movies, of_kind(TitleKind::Movie));
    let top_shows = badges::rank(&activity, &trend_shows, of_kind(TitleKind::Series));
    let mut ranks: HashMap<u32, (usize, TitleKind)> = HashMap::new();
    for (list, kind) in [
        (&top_movies, TitleKind::Movie),
        (&top_shows, TitleKind::Series),
    ] {
        for (n, i) in list.iter().enumerate() {
            ranks.insert(*i, (n + 1, kind));
        }
    }
    let (top, top_title) = match ft {
        FeedType::Movie => (top_movies.clone(), "Top 10 movies on Reel this week"),
        FeedType::Show => (top_shows.clone(), "Top 10 shows on Reel this week"),
        FeedType::All => (
            badges::rank(
                &activity,
                &badges::interleave(&trend_movies, &trend_shows),
                |i| access.sees_any_kind(&cat.titles[i as usize]),
            ),
            "Top 10 on Reel this week",
        ),
    };
    if top.len() >= MIN_ROW {
        for i in &top {
            *used.entry(*i).or_default() += 1;
        }
        rows.push(PlanRow {
            id: "top10".into(),
            kind: FeedRowKind::Top10,
            title: top_title.into(),
            items: top,
            see_all: None,
        });
    }

    let visible_ids: Vec<u32> = (0..cat.titles.len() as u32).filter(|&i| sees(i)).collect();
    // A watched film sinks in the rows below; a series with a watched episode doesn't.
    let played = |i: u32| {
        cat.titles[i as usize].kind == TitleKind::Movie && seen.get(&i).is_some_and(|s| s.finished)
    };

    // New on Reel
    let mut newest = visible_ids.clone();
    newest.sort_by(|a, b| {
        let (ta, tb) = (&cat.titles[*a as usize], &cat.titles[*b as usize]);
        tb.added_at.cmp(&ta.added_at).then(a.cmp(b))
    });
    let new_items = take_row(&newest, &mut used, |i| !played(i));
    if new_items.len() >= MIN_ROW {
        rows.push(PlanRow {
            id: "new".into(),
            kind: FeedRowKind::New,
            title: "New on Reel".into(),
            items: new_items,
            see_all: Some(FeedSeeAll::Category { slug: "new".into() }),
        });
    }

    // Genre rows: the user's most watched genres first, then the biggest.
    let mut by_genre: HashMap<u16, Vec<u32>> = HashMap::new();
    for &i in &visible_ids {
        for &g in &cat.titles[i as usize].genres {
            by_genre.entry(g).or_default().push(i);
        }
    }
    let mut affinity: HashMap<u16, usize> = HashMap::new();
    for i in seen.keys() {
        for &g in &cat.titles[*i as usize].genres {
            *affinity.entry(g).or_default() += 1;
        }
    }
    let mut genres: Vec<(u16, Vec<u32>)> = by_genre
        .into_iter()
        .filter(|(_, v)| v.len() >= MIN_GENRE_ROW)
        .collect();
    genres.sort_by(|a, b| {
        let (fa, fb) = (
            affinity.get(&a.0).copied().unwrap_or(0),
            affinity.get(&b.0).copied().unwrap_or(0),
        );
        fb.cmp(&fa)
            .then(b.1.len().cmp(&a.1.len()))
            .then(cat.genre_name(a.0).cmp(cat.genre_name(b.0)))
    });
    let day = (now_s() / 86_400) as u64;
    for (g, mut titles) in genres.into_iter().take(MAX_GENRE_ROWS) {
        let name = cat.genre_name(g).to_string();
        let seed = day ^ (u.id() as u64).rotate_left(17) ^ ((g as u64) << 40);
        // Rated first with a light daily shuffle; unwatched before watched; posters first.
        let score = |i: u32| {
            let t = &cat.titles[i as usize];
            t.rating.unwrap_or(5.0) + unit(seed, i64::from(i)) * 2.0
                - if played(i) { 20.0 } else { 0.0 }
                - if t.poster { 0.0 } else { 10.0 }
        };
        let keep = (ROW_ITEMS * 4).min(titles.len());
        if keep < titles.len() {
            titles.select_nth_unstable_by(keep, |a, b| score(*b).total_cmp(&score(*a)));
            titles.truncate(keep);
        }
        titles.sort_by(|a, b| score(*b).total_cmp(&score(*a)).then(a.cmp(b)));
        let items = take_row(&titles, &mut used, |_| true);
        if items.len() >= MIN_GENRE_ROW {
            let slug = genre_slug(&name);
            rows.push(PlanRow {
                id: format!("genre-{slug}"),
                kind: FeedRowKind::Genre,
                title: name,
                items,
                see_all: Some(FeedSeeAll::Category { slug }),
            });
        }
    }

    let tiles = categories::tiles(&cat, &visible_ids, &affinity);
    let watched: HashSet<u32> = visible_ids.iter().copied().filter(|&i| played(i)).collect();

    // Billboard: fresh and well rated, with artwork that can fill the card (a library or TMDB
    // backdrop, #436); not something already started. Fewer candidates mean a shorter billboard,
    // none means no billboard.
    let fresh_after = now_s() - 30 * 86_400;
    let mut pool: Vec<u32> = visible_ids
        .iter()
        .copied()
        .filter(|&i| {
            let t = &cat.titles[i as usize];
            t.wide_backdrop && t.poster && !seen.contains_key(&i) && !cont.iter().any(|c| c.0 == i)
        })
        .collect();
    let rank = |i: u32| {
        let t = &cat.titles[i as usize];
        (t.added_at >= fresh_after, t.rating.unwrap_or(5.0))
    };
    pool.sort_by(|a, b| {
        let (ra, rb) = (rank(*a), rank(*b));
        rb.0.cmp(&ra.0).then(rb.1.total_cmp(&ra.1)).then(a.cmp(b))
    });
    pool.truncate(BILLBOARD_POOL);
    let seed = day ^ (u.id() as u64).wrapping_mul(0x9E37_79B9);
    pool.sort_by(|a, b| unit(seed, i64::from(*a)).total_cmp(&unit(seed, i64::from(*b))));
    pool.truncate(BILLBOARD);

    tracing::debug!(
        user = u.id(),
        rows = rows.len(),
        ms = started.elapsed().as_millis() as u64,
        "feed planned"
    );
    Ok(Plan {
        cat: cat.clone(),
        access,
        billboard: pool,
        tiles,
        rows,
        cont: cont.into_iter().collect(),
        in_list: list.into_iter().collect(),
        watched,
        ranks,
        because_of,
        last_seen: seen.iter().map(|(i, s)| (*i, s.last)).collect(),
    })
}

/// Up to [`ROW_ITEMS`] titles from `ordered` that pass `ok` and aren't in
/// [`MAX_ROWS_PER_TITLE`] rows yet; counts them as used.
fn take_row(ordered: &[u32], used: &mut HashMap<u32, u8>, ok: impl Fn(u32) -> bool) -> Vec<u32> {
    let mut out = Vec::new();
    for &i in ordered {
        if out.len() >= ROW_ITEMS {
            break;
        }
        if ok(i) && used.get(&i).copied().unwrap_or(0) < MAX_ROWS_PER_TITLE {
            out.push(i);
        }
    }
    for i in &out {
        *used.entry(*i).or_default() += 1;
    }
    out
}

fn title_key(t: &CatTitle) -> String {
    let kind = match t.kind {
        TitleKind::Movie => "movie",
        TitleKind::Series => "show",
    };
    match (t.tmdb_id, t.lib.first(), t.vod) {
        (Some(tmdb), _, _) => format!("{kind}:tmdb:{tmdb}"),
        (None, Some(c), _) => format!("{kind}:item:{}", c.item_id),
        (None, None, Some(v)) => format!("{kind}:vod:{v}"),
        _ => format!("{kind}:none"),
    }
}

/// Library and IPTV Continue watching / Next up (A104), newest first, one entry per title.
async fn continuation(
    st: &AppState,
    u: &AuthUser,
    cat: &Catalog,
    access: &Access,
    vis: &Option<String>,
) -> ApiResult<Vec<(u32, Cont)>> {
    let mut all: Vec<(i64, u32, Cont)> = Vec::new();
    // With a source filter only that source's progress counts: a title in both plays the copy of
    // the chosen source (#434).
    let library = if access.library_on() {
        library_continuation_at(st, u, vis, None).await?
    } else {
        Vec::new()
    };
    for (item, at) in library {
        let top = item.series.as_ref().map_or(item.id, |s| s.id);
        let Some(idx) = cat.by_item(top) else {
            continue;
        };
        let remaining_s = match (item.runtime_s, item.resume_s) {
            (Some(d), Some(p)) if (d as f64) > p => Some((d as f64 - p).round() as i64),
            (Some(d), None) => Some(d),
            _ => None,
        };
        all.push((
            at.unwrap_or(0),
            idx,
            Cont {
                play: FeedPlay {
                    source: PlaySource::Library,
                    id: item.id,
                    vod_kind: None,
                    series_id: None,
                    position_s: item.resume_s,
                    season_no: item.season_no,
                    episode_no: item.episode_no,
                    episode_title: None,
                    episode_overview: None,
                },
                progress: item.progress.filter(|_| item.resume_s.is_some()),
                remaining_s,
            },
        ));
    }
    if access.vod_on() {
        for row in continuation_rows(st, u.id(), None).await? {
            if row.get::<i64, _>("recent") != 0 {
                continue;
            }
            let series = row.get::<String, _>("kind") == "series";
            let kind = if series {
                TitleKind::Series
            } else {
                TitleKind::Movie
            };
            let id: i64 = row.get("id");
            let Some(idx) = cat.by_vod(kind, id) else {
                continue;
            };
            let pos = row.get::<Option<f64>, _>("pos").filter(|p| *p > 0.0);
            let dur = row.get::<Option<f64>, _>("dur").filter(|d| *d > 0.0);
            all.push((
                row.get::<Option<i64>, _>("last_played_at").unwrap_or(0),
                idx,
                Cont {
                    play: FeedPlay {
                        source: PlaySource::Iptv,
                        id: row.get("play_id"),
                        vod_kind: Some(if series {
                            VodPlayKind::Episode
                        } else {
                            VodPlayKind::Movie
                        }),
                        series_id: series.then_some(id),
                        position_s: pos,
                        season_no: row.get("season_no"),
                        episode_no: row.get("episode_no"),
                        episode_title: None,
                        episode_overview: None,
                    },
                    progress: pos.zip(dur).map(|(p, d)| (p / d).clamp(0.0, 1.0)),
                    remaining_s: dur.map(|d| (d - pos.unwrap_or(0.0)).max(0.0).round() as i64),
                },
            ));
        }
    }
    all.sort_by_key(|a| std::cmp::Reverse(a.0));
    let mut out: Vec<(u32, Cont)> = Vec::new();
    for (_, idx, c) in all {
        if !out.iter().any(|o| o.0 == idx) {
            out.push((idx, c));
        }
    }
    episode_details(st, &mut out).await?;
    Ok(out)
}

/// The name and synopsis of each episode Continue watching resumes (#456), from stored data
/// only: the library item, else the IPTV episode with TMDB's cached episode (#444) as fallback.
async fn episode_details(st: &AppState, out: &mut [(u32, Cont)]) -> ApiResult<()> {
    let ids = |source: PlaySource| -> String {
        let ids: Vec<i64> = out
            .iter()
            .map(|(_, c)| &c.play)
            .filter(|p| p.source == source && p.episode_no.is_some())
            .map(|p| p.id)
            .collect();
        serde_json::to_string(&ids).unwrap_or_else(|_| "[]".into())
    };
    let (lib_ids, vod_ids) = (ids(PlaySource::Library), ids(PlaySource::Iptv));
    let mut found: HashMap<(PlaySource, i64), (String, Option<String>)> = HashMap::new();
    if lib_ids != "[]" {
        let rows = sqlx::query(
            "SELECT id, title, overview FROM media_items \
             WHERE id IN (SELECT value FROM json_each(?1))",
        )
        .bind(&lib_ids)
        .fetch_all(&st.db)
        .await?;
        for r in rows {
            found.insert(
                (PlaySource::Library, r.get("id")),
                (r.get("title"), r.get("overview")),
            );
        }
    }
    if vod_ids != "[]" {
        let rows = sqlx::query(
            "SELECT e.id, e.title, e.overview, e.episode_no, te.name AS tmdb_name, \
               te.overview AS tmdb_overview \
             FROM vod_episodes e JOIN vod_series s ON s.id = e.series_pk \
             LEFT JOIN tmdb_episodes te ON te.tmdb_id = s.tmdb_id \
               AND te.season_no = e.season_no AND te.episode_no = e.episode_no AND e.episode_no > 0 \
             WHERE e.id IN (SELECT value FROM json_each(?1))",
        )
        .bind(&vod_ids)
        .fetch_all(&st.db)
        .await?;
        for r in rows {
            let provider: String = r.get("title");
            let title = reel_core::episode_title::display(
                r.get::<Option<String>, _>("tmdb_name").as_deref(),
                &provider,
                r.get("episode_no"),
            );
            // The provider's synopsis first, as on the series page.
            let overview = r
                .get::<Option<String>, _>("overview")
                .filter(|o| !o.trim().is_empty())
                .or_else(|| r.get("tmdb_overview"));
            found.insert((PlaySource::Iptv, r.get("id")), (title, overview));
        }
    }
    for (_, c) in out.iter_mut() {
        if c.play.episode_no.is_none() {
            continue;
        }
        if let Some((title, overview)) = found.remove(&(c.play.source, c.play.id)) {
            c.play.episode_title = Some(title).filter(|t| !t.trim().is_empty());
            c.play.episode_overview = overview
                .filter(|o| !o.trim().is_empty())
                .map(|o| short_overview(&o));
        }
    }
    Ok(())
}

/// Titles the user played or started (library and IPTV), with the latest activity.
pub(crate) async fn history(
    st: &AppState,
    uid: i64,
    cat: &Catalog,
) -> ApiResult<HashMap<u32, Seen>> {
    let mut seen: HashMap<u32, Seen> = HashMap::new();
    let mut note = |idx: u32, finished: bool, last: i64| {
        let s = seen.entry(idx).or_default();
        s.finished |= finished;
        s.last = s.last.max(last);
    };
    let lib: Vec<(i64, i64, i64)> = sqlx::query_as(
        "SELECT CASE WHEN i.kind = 'episode' THEN COALESCE( \
             (SELECT p.parent_id FROM media_items p WHERE p.id = i.parent_id AND p.kind = 'season'), \
             i.parent_id) ELSE i.id END AS top, \
           max(w.played), max(COALESCE(w.last_played_at, 0)) \
         FROM watch_state w JOIN media_items i ON i.id = w.item_id \
         WHERE w.user_id = ? AND i.kind IN ('movie', 'episode') \
           AND (w.played = 1 OR w.position_s > 0) GROUP BY top",
    )
    .bind(uid)
    .fetch_all(&st.db)
    .await?;
    for (top, played, last) in lib {
        if let Some(idx) = cat.by_item(top) {
            note(idx, played != 0, last);
        }
    }
    let vod: Vec<(String, Option<i64>, i64, i64)> = sqlx::query_as(
        "SELECT w.kind, CASE WHEN w.kind = 'movie' THEN w.item_id ELSE e.series_pk END AS id, \
           max(w.played), max(COALESCE(w.last_played_at, 0)) \
         FROM vod_watch w LEFT JOIN vod_episodes e ON w.kind = 'episode' AND e.id = w.item_id \
         WHERE w.user_id = ? AND (w.played = 1 OR w.position_s > 0) GROUP BY 1, 2",
    )
    .bind(uid)
    .fetch_all(&st.db)
    .await?;
    for (kind, id, played, last) in vod {
        let kind = if kind == "movie" {
            TitleKind::Movie
        } else {
            TitleKind::Series
        };
        if let Some(idx) = id.and_then(|id| cat.by_vod(kind, id)) {
            note(idx, played != 0, last);
        }
    }
    Ok(seen)
}

/// My List entries (newest first) that are in the catalog, by remembered library item or by title
/// identity (A105).
async fn my_list(st: &AppState, uid: i64, cat: &Catalog) -> ApiResult<Vec<u32>> {
    type Entry = (String, Option<i64>, String, Option<i64>, Option<i64>);
    let rows: Vec<Entry> = sqlx::query_as(
        "SELECT kind, tmdb_id, title_norm, year, item_id FROM watchlist WHERE user_id = ? \
         ORDER BY added_at DESC, id DESC LIMIT 500",
    )
    .bind(uid)
    .fetch_all(&st.db)
    .await?;
    let mut out: Vec<u32> = Vec::new();
    for (kind, tmdb, norm, year, item) in rows {
        let Some(kind) = TitleKind::parse(&kind) else {
            continue;
        };
        let idx = item
            .and_then(|i| cat.by_item(i))
            .or_else(|| cat.find(&TitleId::new(kind, tmdb, &norm, year)));
        if let Some(idx) = idx
            && !out.contains(&idx)
        {
            out.push(idx);
        }
    }
    Ok(out)
}

// ───────────────────────── page ─────────────────────────

/// Display fields of one library or IPTV copy.
#[derive(Debug, Default)]
struct CopyRow {
    overview: Option<String>,
    content_rating: Option<String>,
    poster: bool,
    backdrop: bool,
    tmdb_backdrop: Option<String>,
    position_s: Option<f64>,
    duration_s: Option<f64>,
    played: bool,
    seasons: Option<i64>,
    first_episode: Option<i64>,
}

fn copy_from(r: &sqlx::sqlite::SqliteRow) -> CopyRow {
    CopyRow {
        overview: r
            .get::<Option<String>, _>("overview")
            .filter(|o| !o.trim().is_empty()),
        content_rating: r
            .get::<Option<String>, _>("content_rating")
            .filter(|c| !c.trim().is_empty()),
        poster: r.get("has_poster"),
        backdrop: r.get("has_backdrop"),
        tmdb_backdrop: r.get("tmdb_backdrop"),
        position_s: r.get::<Option<f64>, _>("position_s").filter(|p| *p > 0.0),
        duration_s: r.get::<Option<f64>, _>("duration_s").filter(|d| *d > 0.0),
        played: r.get::<i64, _>("played") != 0,
        seasons: r.get::<Option<i64>, _>("seasons").filter(|s| *s > 0),
        first_episode: r.get("first_ep"),
    }
}

fn ids_json(ids: &[i64]) -> String {
    serde_json::to_string(ids).unwrap_or_else(|_| "[]".into())
}

/// Library rows for `ids` (movies and shows).
async fn library_copies(st: &AppState, uid: i64, ids: &[i64]) -> ApiResult<HashMap<i64, CopyRow>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query(
        "SELECT i.id, i.overview, i.content_rating, i.poster IS NOT NULL AS has_poster, \
           i.backdrop IS NOT NULL AS has_backdrop, NULL AS tmdb_backdrop, \
           w.position_s, NULL AS duration_s, COALESCE(w.played, 0) AS played, \
           CASE WHEN i.kind = 'show' THEN (SELECT count(*) FROM media_items s \
             WHERE s.parent_id = i.id AND s.kind = 'season' AND COALESCE(s.season_no, 0) > 0) END AS seasons, \
           CASE WHEN i.kind = 'show' THEN (SELECT e.id FROM media_items e WHERE e.kind = 'episode' \
             AND (e.parent_id = i.id OR e.parent_id IN (SELECT s.id FROM media_items s \
               WHERE s.parent_id = i.id AND s.kind = 'season')) \
             AND (EXISTS (SELECT 1 FROM media_files f WHERE f.item_id = e.id) \
               OR EXISTS (SELECT 1 FROM media_file_links f WHERE f.item_id = e.id)) \
             ORDER BY COALESCE(e.season_no, 0) = 0, e.season_no, e.episode_no, e.id LIMIT 1) END AS first_ep \
         FROM media_items i LEFT JOIN watch_state w ON w.item_id = i.id AND w.user_id = ?1 \
         WHERE i.id IN (SELECT value FROM json_each(?2))",
    )
    .bind(uid)
    .bind(ids_json(ids))
    .fetch_all(&st.db)
    .await?;
    Ok(rows.iter().map(|r| (r.get("id"), copy_from(r))).collect())
}

/// IPTV rows for `ids` of one kind.
async fn vod_copies(
    st: &AppState,
    uid: i64,
    kind: TitleKind,
    ids: &[i64],
) -> ApiResult<HashMap<i64, CopyRow>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let common = "m.id, COALESCE(NULLIF(m.overview, ''), json_extract(r.details_json, '$.overview')) AS overview, \
         NULL AS content_rating, m.poster IS NOT NULL AS has_poster, m.backdrop IS NOT NULL AS has_backdrop, \
         json_extract(r.details_json, '$.backdrop') AS tmdb_backdrop";
    let sql = match kind {
        TitleKind::Movie => format!(
            "SELECT {common}, w.position_s, w.duration_s, COALESCE(w.played, 0) AS played, \
               NULL AS seasons, NULL AS first_ep \
             FROM vod_movies m LEFT JOIN vod_tmdb_ratings r ON r.kind = 'movie' AND r.tmdb_id = m.tmdb_id \
             LEFT JOIN vod_watch w ON w.user_id = ?1 AND w.kind = 'movie' AND w.item_id = m.id \
             WHERE m.id IN (SELECT value FROM json_each(?2))"
        ),
        TitleKind::Series => format!(
            "SELECT {common}, NULL AS position_s, NULL AS duration_s, 0 AS played, \
               COALESCE(NULLIF((SELECT count(DISTINCT e.season_no) FROM vod_episodes e \
                 WHERE e.series_pk = m.id AND e.season_no > 0), 0), \
                 (SELECT count(*) FROM vod_seasons s WHERE s.series_pk = m.id AND s.season_no > 0)) AS seasons, \
               (SELECT e.id FROM vod_episodes e WHERE e.series_pk = m.id \
                 ORDER BY e.season_no = 0, e.season_no, e.episode_no, e.id LIMIT 1) AS first_ep \
             FROM vod_series m LEFT JOIN vod_tmdb_ratings r ON r.kind = 'series' AND r.tmdb_id = m.tmdb_id \
             WHERE ?1 IS NOT NULL AND m.id IN (SELECT value FROM json_each(?2))"
        ),
    };
    // Fixed column lists and table names; the user id and ids are bound (A22).
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(uid)
        .bind(ids_json(ids))
        .fetch_all(&st.db)
        .await?;
    Ok(rows.iter().map(|r| (r.get("id"), copy_from(r))).collect())
}

/// Title artwork (#350, A107) of one title: signed logo URL, tagline, TMDB backdrop path.
#[derive(Debug, Clone, Default)]
struct Art {
    logo_url: Option<String>,
    tagline: Option<String>,
    backdrop_path: Option<String>,
}

/// How often a page view re-marks a title's artwork as wanted (it keeps the worker re-asking
/// TMDB for a missing logo while the title is still shown).
const ARTWORK_WANT_EVERY: i64 = 86_400;

/// Artwork of the titles on a page, from `title_artwork`, in one query. Titles with no row yet,
/// or not wanted for a day, are passed to `reel_metadata::artwork::want` so the paced worker
/// fetches them; the rest cost no write.
async fn artwork(
    st: &AppState,
    sg: &reel_auth::UrlSigner,
    titles: &[(TitleKind, i64)],
) -> ApiResult<HashMap<(TitleKind, i64), Art>> {
    if titles.is_empty() {
        return Ok(HashMap::new());
    }
    let keys: Vec<(&str, i64)> = titles.iter().map(|(k, id)| (k.as_str(), *id)).collect();
    type ArtRow = (
        String,
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
        i64,
    );
    let rows: Vec<ArtRow> = sqlx::query_as(
        "SELECT a.kind, a.tmdb_id, a.logo_path, a.tagline, a.backdrop_path, a.wanted_at \
         FROM json_each(?) j JOIN title_artwork a \
           ON a.kind = json_extract(j.value, '$[0]') AND a.tmdb_id = json_extract(j.value, '$[1]')",
    )
    .bind(serde_json::to_string(&keys).unwrap_or_else(|_| "[]".into()))
    .fetch_all(&st.db)
    .await?;
    let now = now_s();
    let mut out: HashMap<(TitleKind, i64), Art> = HashMap::new();
    let mut fresh: HashSet<(TitleKind, i64)> = HashSet::new();
    for (kind, id, logo, tagline, backdrop, wanted_at) in rows {
        let Some(kind) = TitleKind::parse(&kind) else {
            continue;
        };
        if wanted_at > now - ARTWORK_WANT_EVERY {
            fresh.insert((kind, id));
        }
        out.insert(
            (kind, id),
            Art {
                logo_url: logo_url(sg, &logo),
                tagline: tagline.filter(|t| !t.trim().is_empty()),
                backdrop_path: backdrop,
            },
        );
    }
    let want: Vec<(TitleKind, i64)> = titles
        .iter()
        .copied()
        .filter(|t| !fresh.contains(t))
        .collect();
    if let Err(e) = reel_metadata::artwork::want(&st.db, &want).await {
        tracing::debug!("feed: could not mark artwork wanted: {e}");
    }
    Ok(out)
}

/// Shorten to [`OVERVIEW_CHARS`] at a word boundary.
fn short_overview(s: &str) -> String {
    let s = s.trim();
    if s.chars().count() <= OVERVIEW_CHARS {
        return s.to_string();
    }
    let cut: String = s.chars().take(OVERVIEW_CHARS - 1).collect();
    let cut = match cut.rfind(char::is_whitespace) {
        Some(i) if i > OVERVIEW_CHARS / 2 => &cut[..i],
        _ => cut.as_str(),
    };
    format!(
        "{}…",
        cut.trim_end_matches(|c: char| c.is_whitespace() || c == ',' || c == '.')
    )
}

/// Width of the billboard's backdrop in the feed: the step for a 1920×1080 TV, whose card is about
/// 1780 px wide (#416). The web client picks its own step from the card's drawn width.
const BILLBOARD_W: u32 = 1920;
/// Width of every other backdrop in the feed (the TV focus card, 32 rem = 768 px).
const CARD_BACKDROP_W: u32 = 780;

/// Which backdrop a title has, so the billboard can ask for a wider one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Backdrop {
    Library(i64),
    Vod(TitleKind, i64),
    Tmdb(String),
}

/// The best backdrop known for a title (#416): the library copy's image, then TMDB's, and the
/// provider's picture only when nothing else is known. TMDB backdrops come in any width from the
/// image cache; the provider's are often small and are served as they are. Used by the feed (rows,
/// billboard, category rows) and the IPTV title pages (#429), so a title shows the same picture.
///
/// `library`: the library copy, when it has an image. `tmdb`: TMDB backdrop paths, best first
/// (the IPTV copy's TMDB details, then `title_artwork`). `provider`: the IPTV copy, when the
/// provider has a picture.
pub(crate) fn pick_backdrop(
    library: Option<i64>,
    tmdb: &[Option<&str>],
    provider: Option<(TitleKind, i64)>,
) -> Option<Backdrop> {
    if let Some(id) = library {
        return Some(Backdrop::Library(id));
    }
    let path = tmdb
        .iter()
        .flatten()
        .map(|p| p.trim())
        .find(|p| !p.is_empty());
    if let Some(p) = path {
        return Some(Backdrop::Tmdb(p.to_string()));
    }
    provider.map(|(kind, id)| Backdrop::Vod(kind, id))
}

impl Backdrop {
    /// Big enough for the billboard (#436): the library's image or TMDB's, which come in any
    /// width from the image cache. The provider's pictures are served as they are, often small.
    pub(crate) fn fills_billboard(&self) -> bool {
        !matches!(self, Backdrop::Vod(..))
    }

    pub(crate) fn url(&self, sg: &reel_auth::UrlSigner, w: u32) -> String {
        match self {
            Backdrop::Library(id) => image_url(sg, "backdrop", *id, w),
            Backdrop::Vod(TitleKind::Movie, id) => vod_image(sg, "movie_backdrop", *id),
            Backdrop::Vod(TitleKind::Series, id) => vod_image(sg, "series_backdrop", *id),
            Backdrop::Tmdb(path) => {
                tmdb_image(sg, "backdrop", &Some(path.clone()), w).unwrap_or_default()
            }
        }
    }
}

fn vod_play(kind: TitleKind, id: i64, copy: &CopyRow) -> Option<FeedPlay> {
    match kind {
        TitleKind::Movie => Some(FeedPlay {
            source: PlaySource::Iptv,
            id,
            vod_kind: Some(VodPlayKind::Movie),
            series_id: None,
            position_s: copy.position_s.filter(|_| !copy.played),
            season_no: None,
            episode_no: None,
            episode_title: None,
            episode_overview: None,
        }),
        TitleKind::Series => copy.first_episode.map(|e| FeedPlay {
            source: PlaySource::Iptv,
            id: e,
            vod_kind: Some(VodPlayKind::Episode),
            series_id: Some(id),
            position_s: None,
            season_no: None,
            episode_no: None,
            episode_title: None,
            episode_overview: None,
        }),
    }
}

fn library_play(kind: TitleKind, id: i64, copy: &CopyRow) -> Option<FeedPlay> {
    let target = match kind {
        TitleKind::Movie => Some(id),
        TitleKind::Series => copy.first_episode,
    }?;
    Some(FeedPlay {
        source: PlaySource::Library,
        id: target,
        vod_kind: None,
        series_id: None,
        position_s: copy
            .position_s
            .filter(|_| kind == TitleKind::Movie && !copy.played),
        season_no: None,
        episode_no: None,
        episode_title: None,
        episode_overview: None,
    })
}

/// Display fields of `want` for this user: the title objects, and each one's backdrop (the
/// billboard asks for a wider one).
type Hydrated = HashMap<u32, (FeedTitle, Option<Backdrop>)>;

async fn hydrate(st: &AppState, u: &AuthUser, plan: &Plan, want: &[u32]) -> ApiResult<Hydrated> {
    let cat = &plan.cat;
    let mut lib_ids = Vec::new();
    let mut vod_ids: HashMap<TitleKind, Vec<i64>> = HashMap::new();
    for &i in want {
        let t = &cat.titles[i as usize];
        if let Some(item) = plan.access.item(t) {
            lib_ids.push(item);
        }
        if let Some(v) = plan.access.vod(t) {
            vod_ids.entry(t.kind).or_default().push(v);
        }
    }
    let lib = library_copies(st, u.id(), &lib_ids).await?;
    let mut vod: HashMap<(TitleKind, i64), CopyRow> = HashMap::new();
    for (kind, ids) in &vod_ids {
        for (id, c) in vod_copies(st, u.id(), *kind, ids).await? {
            vod.insert((*kind, id), c);
        }
    }
    let sg = st.signer(u);
    let tmdb_titles: Vec<(TitleKind, i64)> = want
        .iter()
        .filter_map(|&i| {
            let t = &cat.titles[i as usize];
            t.tmdb_id.map(|id| (t.kind, id))
        })
        .collect();
    let arts = artwork(st, &sg, &tmdb_titles).await?;
    // New episodes (#352): library shows and IPTV series on this page.
    let (mut lib_shows, mut vod_series) = (Vec::new(), Vec::new());
    for &i in want {
        let t = &cat.titles[i as usize];
        if t.kind == TitleKind::Series {
            if let Some(item) = plan.access.item(t) {
                lib_shows.push(item);
            }
            if let (Some(v), Some(last)) = (plan.access.vod(t), plan.last_seen.get(&i)) {
                vod_series.push((v, *last));
            }
        }
    }
    let new_lib = badges::library_new_episodes(&st.db, u.id(), &lib_shows).await?;
    let new_vod = badges::vod_new_episodes(&st.db, &vod_series).await?;
    let recent_after = now_s() - badges::RECENT_DAYS * 86_400;
    let none = CopyRow::default();
    let mut titles: HashMap<u32, (FeedTitle, Option<Backdrop>)> = HashMap::new();
    for &i in want {
        let t = &cat.titles[i as usize];
        let art = t
            .tmdb_id
            .and_then(|id| arts.get(&(t.kind, id)))
            .cloned()
            .unwrap_or_default();
        let item = plan.access.item(t);
        let vod_id = plan.access.vod(t);
        let lc = item.and_then(|id| lib.get(&id));
        let vc = vod_id.and_then(|id| vod.get(&(t.kind, id)));
        let source = match (item, vod_id) {
            (Some(_), Some(_)) => FeedSource::Both,
            (Some(_), None) => FeedSource::Library,
            _ => FeedSource::Iptv,
        };
        let vod_kind = match t.kind {
            TitleKind::Movie => "movie",
            TitleKind::Series => "series",
        };
        let poster_url = match (item.zip(lc), vod_id.zip(vc)) {
            (Some((id, c)), _) if c.poster => Some(image_url(&sg, "poster", id, 342)),
            (_, Some((id, c))) if c.poster => {
                Some(vod_image(&sg, &format!("{vod_kind}_poster"), id))
            }
            _ => None,
        };
        let backdrop = pick_backdrop(
            item.zip(lc).filter(|(_, c)| c.backdrop).map(|(id, _)| id),
            &[
                vc.and_then(|c| c.tmdb_backdrop.as_deref()),
                art.backdrop_path.as_deref(),
            ],
            vod_id
                .zip(vc)
                .filter(|(_, c)| c.backdrop)
                .map(|(id, _)| (t.kind, id)),
        );
        let overview = lc
            .and_then(|c| c.overview.as_deref())
            .or_else(|| vc.and_then(|c| c.overview.as_deref()))
            .map(short_overview);
        let seasons = lc.and_then(|c| c.seasons).or(vc.and_then(|c| c.seasons));
        // Play: where the user left off; else the library copy; else IPTV.
        let lib_play = item.and_then(|id| library_play(t.kind, id, lc.unwrap_or(&none)));
        let vod_play = vod_id.and_then(|id| vod_play(t.kind, id, vc.unwrap_or(&none)));
        let cont = plan.cont.get(&i);
        let play = cont
            .map(|c| c.play.clone())
            .or_else(|| lib_play.clone())
            .or_else(|| vod_play.clone());
        let alt_play = match play.as_ref().map(|p| p.source) {
            Some(PlaySource::Library) => vod_play,
            Some(PlaySource::Iptv) if source == FeedSource::Both => lib_play,
            _ => None,
        };
        // Progress: Continue watching's, else a started movie's.
        let (progress, remaining_s) = match cont {
            Some(c) => (c.progress, c.remaining_s),
            None => [lc, vc]
                .into_iter()
                .flatten()
                .filter(|c| !c.played && t.kind == TitleKind::Movie)
                .find_map(|c| {
                    let pos = c.position_s?;
                    let dur = c.duration_s.or(t.runtime_s.map(|r| r as f64))?;
                    Some((
                        Some((pos / dur).clamp(0.0, 1.0)),
                        Some((dur - pos).max(0.0).round() as i64),
                    ))
                })
                .unwrap_or((None, None)),
        };
        let Art {
            logo_url, tagline, ..
        } = art;
        let title = FeedTitle {
            key: title_key(t),
            source,
            item_id: item,
            vod_id,
            kind: t.kind.into(),
            title: t.title.clone(),
            year: t.year,
            genres: t
                .genres
                .iter()
                .take(2)
                .map(|g| cat.genre_name(*g).to_string())
                .collect(),
            runtime_s: t.runtime_s.filter(|_| t.kind == TitleKind::Movie),
            seasons: seasons.filter(|_| t.kind == TitleKind::Series),
            content_rating: lc.and_then(|c| c.content_rating.clone()),
            rating: t.rating.map(|r| (r * 10.0).round() / 10.0),
            overview,
            tagline,
            poster_url,
            backdrop_url: backdrop.as_ref().map(|b| b.url(&sg, CARD_BACKDROP_W)),
            logo_url,
            progress,
            remaining_s,
            in_list: plan.in_list.contains(&i),
            badges: badges::badges(&badges::Facts {
                rank: plan.ranks.get(&i).copied(),
                recently_added: t.added_at >= recent_after,
                because: plan.because_of.get(&i).cloned(),
                top_rated: categories::is_top_rated(t),
                rating: t.rating.map(|r| (r, t.rating_tmdb)),
                new_episodes: t.kind == TitleKind::Series
                    && (item.is_some_and(|id| new_lib.contains(&id))
                        || vod_id.is_some_and(|id| new_vod.contains(&id))),
            }),
            play,
            alt_play,
        };
        titles.insert(i, (title, backdrop));
    }
    Ok(titles)
}

/// Rows with their hydrated titles.
fn rows_out(rows: &[PlanRow], titles: &Hydrated) -> Vec<FeedRow> {
    rows.iter()
        .map(|r| FeedRow {
            id: r.id.clone(),
            kind: r.kind,
            title: r.title.clone(),
            items: r
                .items
                .iter()
                .filter_map(|i| titles.get(i).map(|t| t.0.clone()))
                .collect(),
            see_all: r.see_all.clone(),
        })
        .collect()
}

async fn page(st: &AppState, u: &AuthUser, plan: &Plan, offset: usize) -> ApiResult<Feed> {
    let first = offset == 0;
    let end = (offset + PAGE_ROWS).min(plan.rows.len());
    let rows = &plan.rows[offset.min(end)..end];
    let mut want: Vec<u32> = Vec::new();
    for &i in rows
        .iter()
        .flat_map(|r| r.items.iter())
        .chain(plan.billboard.iter().filter(|_| first))
    {
        if !want.contains(&i) {
            want.push(i);
        }
    }
    let titles = hydrate(st, u, plan, &want).await?;
    let sg = st.signer(u);
    let billboard = if first {
        plan.billboard
            .iter()
            .filter_map(|i| titles.get(i))
            // What this user sees of the title may still be only the provider's picture (a
            // library copy in a library they can't open): never stretch that across the card.
            .filter(|(_, b)| b.as_ref().is_some_and(Backdrop::fills_billboard))
            .map(|(t, b)| {
                let mut t = t.clone();
                t.backdrop_url = b.as_ref().map(|b| b.url(&sg, BILLBOARD_W));
                t
            })
            .collect()
    } else {
        Vec::new()
    };
    Ok(Feed {
        billboard,
        tiles: if first {
            plan.tiles.clone()
        } else {
            Vec::new()
        },
        rows: rows_out(rows, &titles),
        next: (end < plan.rows.len()).then(|| end.to_string()),
    })
}

/// A page cursor: the offset of its first row.
fn parse_cursor(c: Option<&str>) -> ApiResult<usize> {
    match c {
        None | Some("") => Ok(0),
        Some(c) => c
            .parse::<usize>()
            .ok()
            .filter(|n| *n > 0)
            .ok_or_else(|| ApiError::BadRequest("invalid cursor".into())),
    }
}

/// The Home feed: billboard, category tiles and rows of library and IPTV titles together.
///
/// The first page carries the billboard, the tiles and four rows; pass `next` as `cursor` for
/// the following rows. Cached per user for 60 s; progress and My List changes show at once.
#[utoipa::path(
    get,
    path = "/home/feed",
    params(FeedQuery),
    responses((status = 200, body = Feed), (status = 400, body = ErrorBody))
)]
pub async fn home_feed(
    State(st): State<AppState>,
    u: AuthUser,
    Query(q): Query<FeedQuery>,
) -> ApiResult<Response> {
    let ft = FeedType::parse(q.kind.as_deref())?;
    let src = SourceFilter::parse(q.source.as_deref())?;
    let offset = parse_cursor(q.cursor.as_deref())?;
    let plan = st.feed.plan(&st, &u, ft, src).await?;
    let feed = page(&st, &u, &plan, offset).await?;
    let mut res = Json(feed).into_response();
    res.extensions_mut().insert(crate::CompressJson);
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overview_is_cut_at_a_word() {
        assert_eq!(short_overview("  Short.  "), "Short.");
        let long = "word ".repeat(100);
        let s = short_overview(&long);
        assert!(s.chars().count() <= OVERVIEW_CHARS, "{}", s.chars().count());
        assert!(s.ends_with("word…"), "{s}");
        let one = "x".repeat(400);
        assert_eq!(short_overview(&one).chars().count(), OVERVIEW_CHARS);
    }

    #[test]
    fn backdrop_prefers_library_then_tmdb_then_the_provider() {
        let (m, tv) = (TitleKind::Movie, TitleKind::Series);
        let tmdb = |p: &str| Some(Backdrop::Tmdb(p.into()));
        // a library copy's own image wins over everything
        assert_eq!(
            pick_backdrop(Some(1), &[Some("/vt.jpg"), Some("/a.jpg")], Some((m, 10))),
            Some(Backdrop::Library(1))
        );
        // IPTV with a provider picture and TMDB's: TMDB's (details first, then title_artwork)
        assert_eq!(
            pick_backdrop(None, &[Some("/vt.jpg"), Some("/a.jpg")], Some((m, 10))),
            tmdb("/vt.jpg")
        );
        assert_eq!(
            pick_backdrop(None, &[None, Some("/a.jpg")], Some((m, 10))),
            tmdb("/a.jpg")
        );
        assert_eq!(
            pick_backdrop(None, &[Some("/vt.jpg")], None),
            tmdb("/vt.jpg")
        );
        // a blank path counts as none
        assert_eq!(
            pick_backdrop(None, &[Some("  "), Some("/a.jpg")], Some((m, 10))),
            tmdb("/a.jpg")
        );
        // the provider's picture only when TMDB knows none
        assert_eq!(
            pick_backdrop(None, &[None, None], Some((tv, 20))),
            Some(Backdrop::Vod(tv, 20))
        );
        assert_eq!(
            pick_backdrop(None, &[Some(" ")], Some((m, 10))),
            Some(Backdrop::Vod(m, 10))
        );
        assert_eq!(pick_backdrop(None, &[None, None], None), None);
        assert_eq!(pick_backdrop(None, &[], None), None);
    }

    #[test]
    fn only_library_and_tmdb_backdrops_fill_the_billboard() {
        assert!(Backdrop::Library(1).fills_billboard());
        assert!(Backdrop::Tmdb("/a.jpg".into()).fills_billboard());
        assert!(!Backdrop::Vod(TitleKind::Series, 20).fills_billboard());
    }

    #[test]
    fn slugs() {
        assert_eq!(genre_slug("Science Fiction"), "science-fiction");
        assert_eq!(genre_slug("Film-Noir"), "film-noir");
        assert_eq!(genre_slug("Comédie"), "comedie");
    }

    #[test]
    fn take_row_caps_reuse() {
        let mut used = HashMap::new();
        let a = take_row(&[1, 2, 3], &mut used, |_| true);
        let b = take_row(&[1, 2, 3], &mut used, |i| i != 3);
        let c = take_row(&[1, 2, 3, 4], &mut used, |_| true);
        assert_eq!((a, b, c), (vec![1, 2, 3], vec![1, 2], vec![3, 4]));
    }

    #[test]
    fn types() {
        assert_eq!(FeedType::parse(None).unwrap(), FeedType::All);
        assert_eq!(FeedType::parse(Some("series")).unwrap(), FeedType::Show);
        assert!(FeedType::parse(Some("music")).is_err());
    }

    #[test]
    fn sources() {
        assert_eq!(SourceFilter::parse(None).unwrap(), SourceFilter::All);
        assert_eq!(SourceFilter::parse(Some("")).unwrap(), SourceFilter::All);
        assert_eq!(
            SourceFilter::parse(Some("library")).unwrap(),
            SourceFilter::Library
        );
        assert_eq!(
            SourceFilter::parse(Some("iptv")).unwrap(),
            SourceFilter::Iptv
        );
        assert!(SourceFilter::parse(Some("both")).is_err());
        assert!(SourceFilter::parse(Some("IPTV")).is_err());
    }
}
