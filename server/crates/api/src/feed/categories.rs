//! Categories (#351): genre and collection tiles, and the rows of a category page, for library and
//! IPTV titles together (design doc §3.3, §3.6, §7.3).
//!
//! A category is a canonical genre of the merged catalog ([`super::catalog`], so "Sci-Fi" and
//! "Science Fiction" are one) or one of three computed collections: Quick watch (films up to 100
//! minutes), Top rated and New on Reel (added in the last 30 days). Its slug is stable: the
//! folded genre name joined with `-`, or `quick-watch`, `top-rated`, `new`.

use std::collections::HashMap;

use axum::{
    Json,
    extract::{Path, Query, State},
    response::{IntoResponse, Response},
};
use reel_core::identity::TitleKind;
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use super::{
    Access, FeedRow, FeedRowKind, FeedTile, FeedType, MIN_GENRE_ROW, PAGE_ROWS, PlanRow,
    SourceFilter,
    catalog::{CatTitle, Catalog},
    genre_slug, hydrate, now_s, parse_cursor, rows_out, take_row,
};
use crate::{
    AppState,
    auth::AuthUser,
    browse::unit,
    error::{ApiError, ApiResult, ErrorBody},
};

/// Quick watch: films up to this long.
const QUICK_WATCH_S: i64 = 100 * 60;
/// New on Reel: added within this many days.
const NEW_DAYS: i64 = 30;
/// Top rated: at least this score…
pub(super) const TOP_RATED: f64 = 8.0;
/// …with at least this many TMDB votes, when the vote count is known.
pub(super) const TOP_RATED_VOTES: i64 = 50;
/// A genre needs this many titles for a tile (two rows' worth).
const MIN_TILE: usize = 2 * MIN_GENRE_ROW;
const MAX_TILES: usize = 24;
/// The user's leading genres come before the three collections, as in the mockup.
const LEAD_GENRES: usize = 3;
const MAX_PAIRS: usize = 4;
const MAX_DECADES: usize = 4;
/// "Top rated you haven't seen" in a category page.
const PAGE_TOP_RATED: f64 = 7.5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Category {
    Genre(u16),
    QuickWatch,
    TopRated,
    New,
}

const COLLECTIONS: [(Category, &str, &str); 3] = [
    (Category::QuickWatch, "quick-watch", "Quick watch"),
    (Category::TopRated, "top-rated", "Top rated"),
    (Category::New, "new", "New on Reel"),
];

pub(super) fn is_top_rated(t: &CatTitle) -> bool {
    t.rating.is_some_and(|r| r >= TOP_RATED) && t.votes.is_none_or(|v| v >= TOP_RATED_VOTES)
}

fn contains(c: Category, t: &CatTitle, new_after: i64) -> bool {
    match c {
        Category::Genre(g) => t.genres.contains(&g),
        Category::QuickWatch => {
            t.kind == TitleKind::Movie && t.runtime_s.is_some_and(|r| r > 0 && r <= QUICK_WATCH_S)
        }
        Category::TopRated => is_top_rated(t),
        Category::New => t.added_at >= new_after,
    }
}

/// The lettering style of a tile. Well-known genres and the collections have a fixed one (as in
/// the mockups); any other genre gets one from a stable hash of its slug. `stack` and `two` set a
/// small second word and are kept for Quick watch and New on Reel.
pub(super) fn style(slug: &str) -> &'static str {
    match slug {
        "romance" | "animation" | "western" | "kids" => "wide",
        "comedy" | "horror" | "war" => "cond",
        "action" | "crime" | "adventure" => "ext",
        "quick-watch" => "stack",
        "top-rated" | "fantasy" | "music" => "script",
        "new" => "two",
        "science-fiction" | "thriller" | "mystery" => "italic",
        "drama" | "family" | "history" => "serif",
        "documentary" | "news" => "mono",
        other => {
            const ANY: [&str; 7] = ["wide", "cond", "ext", "script", "italic", "serif", "mono"];
            // FNV-1a: stable across builds and platforms, unlike the std hasher.
            let h = other.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| {
                (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
            });
            ANY[(h % ANY.len() as u64) as usize]
        }
    }
}

fn tile(slug: String, label: String) -> FeedTile {
    FeedTile {
        style: style(&slug).to_string(),
        slug,
        label,
    }
}

/// Tiles for the titles a user sees (already filtered by type): genres with enough titles, the
/// user's most watched first and then the biggest; the three collections after the first
/// [`LEAD_GENRES`] genres.
pub(super) fn tiles(
    cat: &Catalog,
    visible: &[u32],
    affinity: &HashMap<u16, usize>,
) -> Vec<FeedTile> {
    let mut count: HashMap<u16, usize> = HashMap::new();
    for &i in visible {
        for &g in &cat.titles[i as usize].genres {
            *count.entry(g).or_default() += 1;
        }
    }
    let mut genres: Vec<(u16, usize)> = count.into_iter().filter(|(_, n)| *n >= MIN_TILE).collect();
    genres.sort_by(|a, b| {
        let (fa, fb) = (
            affinity.get(&a.0).copied().unwrap_or(0),
            affinity.get(&b.0).copied().unwrap_or(0),
        );
        fb.cmp(&fa)
            .then(b.1.cmp(&a.1))
            .then(cat.genre_name(a.0).cmp(cat.genre_name(b.0)))
    });
    let new_after = now_s() - NEW_DAYS * 86_400;
    let collections: Vec<FeedTile> = COLLECTIONS
        .iter()
        .filter(|(c, ..)| {
            visible
                .iter()
                .filter(|&&i| contains(*c, &cat.titles[i as usize], new_after))
                .take(MIN_GENRE_ROW)
                .count()
                >= MIN_GENRE_ROW
        })
        .map(|(_, slug, label)| tile(slug.to_string(), label.to_string()))
        .collect();
    let mut out: Vec<FeedTile> = Vec::new();
    let genre_tile = |g: u16| {
        let name = cat.genre_name(g);
        tile(genre_slug(name), name.to_string())
    };
    out.extend(genres.iter().take(LEAD_GENRES).map(|(g, _)| genre_tile(*g)));
    out.extend(collections);
    out.extend(genres.iter().skip(LEAD_GENRES).map(|(g, _)| genre_tile(*g)));
    out.truncate(MAX_TILES);
    out
}

/// The category a slug names, and its label.
fn resolve(cat: &Catalog, slug: &str) -> Option<(Category, String)> {
    if let Some((c, _, label)) = COLLECTIONS.iter().find(|(_, s, _)| *s == slug) {
        return Some((*c, label.to_string()));
    }
    (0..cat.genres.len() as u16)
        .find(|&g| genre_slug(cat.genre_name(g)) == slug)
        .map(|g| (Category::Genre(g), cat.genre_name(g).to_string()))
}

/// "Romantic films" for Romance; `{Genre} films` otherwise.
fn films_of(genre: &str) -> String {
    match genre {
        "Romance" => "Romantic films".into(),
        "Drama" => "Dramas".into(),
        "Thriller" => "Thrillers".into(),
        "Mystery" => "Mysteries".into(),
        "Western" => "Westerns".into(),
        "Documentary" => "Documentaries".into(),
        "Animation" => "Animated films".into(),
        "Science Fiction" => "Sci-fi films".into(),
        g => format!("{g} films"),
    }
}

fn series_of(genre: &str) -> String {
    match genre {
        "Science Fiction" => "Sci-fi series".into(),
        "Documentary" => "Documentary series".into(),
        g => format!("{g} series"),
    }
}

/// The name of a row of titles in both genres: "Romantic comedies", else "Drama & Crime".
fn pair_name(a: &str, b: &str) -> String {
    let known = |x: &str, y: &str| -> Option<&'static str> {
        Some(match (x, y) {
            ("Romance", "Comedy") => "Romantic comedies",
            ("Romance", "Drama") => "Bittersweet romance",
            ("Crime", "Drama") => "Crime dramas",
            ("Action", "Comedy") => "Action comedies",
            ("Comedy", "Drama") => "Comedy dramas",
            ("Horror", "Comedy") => "Horror comedies",
            ("Action", "Thriller") => "Action thrillers",
            ("Science Fiction", "Action") => "Sci-fi action",
            ("Science Fiction", "Horror") => "Sci-fi horror",
            ("Crime", "Thriller") => "Crime thrillers",
            ("Mystery", "Thriller") => "Mystery thrillers",
            ("Animation", "Family") => "Animated family films",
            ("Fantasy", "Adventure") => "Fantasy adventures",
            ("Comedy", "Family") => "Family comedies",
            ("History", "Drama") => "Historical dramas",
            ("War", "Drama") => "War dramas",
            ("Music", "Documentary") => "Music documentaries",
            _ => return None,
        })
    };
    known(a, b)
        .or_else(|| known(b, a))
        .map(str::to_string)
        .unwrap_or_else(|| format!("{a} & {b}"))
}

/// The user has a title in category `c` from any source (#434).
fn exists_for(cat: &Catalog, access: &Access, c: Category) -> bool {
    let new_after = now_s() - NEW_DAYS * 86_400;
    cat.titles
        .iter()
        .any(|t| access.sees_any_source(t) && contains(c, t, new_after))
}

/// The rows of a category page for one user: every row has 6 to 20 titles, and a title is in at
/// most two rows of the page.
fn rows(
    cat: &Catalog,
    access: &Access,
    c: Category,
    label: &str,
    played: impl Fn(u32) -> bool,
    seed: u64,
) -> Vec<PlanRow> {
    let new_after = now_s() - NEW_DAYS * 86_400;
    let titles: Vec<u32> = (0..cat.titles.len() as u32)
        .filter(|&i| {
            let t = &cat.titles[i as usize];
            access.sees(t) && contains(c, t, new_after)
        })
        .collect();
    // Rated first with a light daily shuffle; watched films and titles without a poster last.
    let score = |i: u32| {
        let t = &cat.titles[i as usize];
        t.rating.unwrap_or(5.0) + unit(seed, i64::from(i)) * 2.0
            - if played(i) { 20.0 } else { 0.0 }
            - if t.poster { 0.0 } else { 10.0 }
    };
    let mut ranked = titles.clone();
    ranked.sort_by(|a, b| score(*b).total_cmp(&score(*a)).then(a.cmp(b)));
    let of_kind = |k: TitleKind| -> Vec<u32> {
        ranked
            .iter()
            .copied()
            .filter(|&i| cat.titles[i as usize].kind == k)
            .collect()
    };
    let genre = match c {
        Category::Genre(g) => Some(g),
        _ => None,
    };
    let mut used: HashMap<u32, u8> = HashMap::new();
    let mut out: Vec<PlanRow> = Vec::new();
    let mut push = |out: &mut Vec<PlanRow>, id: String, title: String, ordered: &[u32]| {
        let items = take_row(ordered, &mut used, |_| true);
        if items.len() >= MIN_GENRE_ROW {
            out.push(PlanRow {
                id,
                kind: FeedRowKind::Category,
                title,
                items,
                see_all: None,
            });
        } else {
            // Not shown: give the titles back to later rows.
            for i in items {
                if let Some(n) = used.get_mut(&i) {
                    *n -= 1;
                }
            }
        }
    };

    // Pairs with another genre (genre pages), or the biggest genres (collections).
    let mut pairs: Vec<(u16, Vec<u32>)> = {
        let mut by: HashMap<u16, Vec<u32>> = HashMap::new();
        for &i in &ranked {
            for &h in &cat.titles[i as usize].genres {
                if Some(h) != genre {
                    by.entry(h).or_default().push(i);
                }
            }
        }
        by.into_iter()
            .filter(|(_, v)| v.len() >= MIN_GENRE_ROW)
            .collect()
    };
    pairs.sort_by(|a, b| {
        b.1.len()
            .cmp(&a.1.len())
            .then(cat.genre_name(a.0).cmp(cat.genre_name(b.0)))
    });
    pairs.truncate(MAX_PAIRS);
    let pair_row = |h: u16| -> (String, String) {
        let other = cat.genre_name(h);
        match genre {
            Some(g) => (
                format!("pair-{}", genre_slug(other)),
                pair_name(cat.genre_name(g), other),
            ),
            None => (format!("genre-{}", genre_slug(other)), other.to_string()),
        }
    };
    let (films_title, series_title) = match genre {
        Some(g) => (films_of(cat.genre_name(g)), series_of(cat.genre_name(g))),
        None => (format!("{label}: films"), format!("{label}: series")),
    };

    // Films, the first pair, series, top rated unwatched, new, other pairs, decades.
    push(
        &mut out,
        "films".into(),
        films_title,
        &of_kind(TitleKind::Movie),
    );
    let mut pairs = pairs.into_iter();
    if let Some((h, v)) = pairs.next() {
        let (id, title) = pair_row(h);
        push(&mut out, id, title, &v);
    }
    push(
        &mut out,
        "series".into(),
        series_title,
        &of_kind(TitleKind::Series),
    );
    if c != Category::TopRated {
        let mut top: Vec<u32> = titles
            .iter()
            .copied()
            .filter(|&i| {
                !played(i)
                    && cat.titles[i as usize]
                        .rating
                        .is_some_and(|r| r >= PAGE_TOP_RATED)
            })
            .collect();
        top.sort_by(|a, b| {
            let (ra, rb) = (
                cat.titles[*a as usize].rating,
                cat.titles[*b as usize].rating,
            );
            rb.unwrap_or(0.0)
                .total_cmp(&ra.unwrap_or(0.0))
                .then(a.cmp(b))
        });
        push(
            &mut out,
            "top-rated".into(),
            "Top rated you haven't seen".into(),
            &top,
        );
    }
    if c != Category::New {
        let mut new: Vec<u32> = titles.clone();
        new.sort_by(|a, b| {
            let (ta, tb) = (&cat.titles[*a as usize], &cat.titles[*b as usize]);
            tb.added_at.cmp(&ta.added_at).then(a.cmp(b))
        });
        push(&mut out, "new".into(), "New on Reel".into(), &new);
    }
    for (h, v) in pairs {
        let (id, title) = pair_row(h);
        push(&mut out, id, title, &v);
    }
    let mut decades: HashMap<i64, Vec<u32>> = HashMap::new();
    for &i in &ranked {
        if let Some(y) = cat.titles[i as usize].year.filter(|y| *y > 1900) {
            decades.entry(y / 10 * 10).or_default().push(i);
        }
    }
    let mut decades: Vec<(i64, Vec<u32>)> = decades
        .into_iter()
        .filter(|(_, v)| v.len() >= MIN_GENRE_ROW)
        .collect();
    decades.sort_by(|a, b| b.1.len().cmp(&a.1.len()).then(b.0.cmp(&a.0)));
    for (d, v) in decades.into_iter().take(MAX_DECADES) {
        push(&mut out, format!("decade-{d}"), format!("{d}s"), &v);
    }
    // A small category still gets one row.
    if out.is_empty() {
        push(&mut out, "all".into(), label.to_string(), &ranked);
    }
    out
}

// ───────────────────────── routes ─────────────────────────

#[derive(Debug, Deserialize, IntoParams)]
pub struct CategoriesQuery {
    /// `all` (default), `movie` or `show`.
    #[serde(rename = "type")]
    pub kind: Option<String>,
    /// `all` (default), `library` or `iptv` (#434): only titles with a copy from that source.
    pub source: Option<String>,
    /// `next` of the previous page (rows only).
    pub cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct CategoryPage {
    pub slug: String,
    pub label: String,
    pub style: String,
    /// Four rows per page, each with 6 to 20 titles; a title is in at most two rows of a page.
    pub rows: Vec<FeedRow>,
    /// Pass as `cursor` for the next rows; absent on the last page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
}

/// Category tiles in order: the genres you watch most, then the biggest, with Quick watch, Top
/// rated and New on Reel after the first three. Library and IPTV genres are merged by name.
#[utoipa::path(
    get,
    path = "/categories",
    params(CategoriesQuery),
    responses((status = 200, body = Vec<FeedTile>), (status = 400, body = ErrorBody))
)]
pub async fn categories(
    State(st): State<AppState>,
    u: AuthUser,
    Query(q): Query<CategoriesQuery>,
) -> ApiResult<Json<Vec<FeedTile>>> {
    let ft = FeedType::parse(q.kind.as_deref())?;
    let src = SourceFilter::parse(q.source.as_deref())?;
    let plan = st.feed.plan(&st, &u, ft, src).await?;
    Ok(Json(plan.tiles.clone()))
}

/// The rows of a category page: films, series, pairs with other genres ("Romantic comedies"),
/// top rated, new and decades, library and IPTV titles together.
#[utoipa::path(
    get,
    path = "/categories/{slug}/rows",
    params(("slug" = String, Path, description = "Tile slug"), CategoriesQuery),
    responses((status = 200, body = CategoryPage), (status = 400, body = ErrorBody), (status = 404, body = ErrorBody))
)]
pub async fn category_rows(
    State(st): State<AppState>,
    u: AuthUser,
    Path(slug): Path<String>,
    Query(q): Query<CategoriesQuery>,
) -> ApiResult<Response> {
    let ft = FeedType::parse(q.kind.as_deref())?;
    let src = SourceFilter::parse(q.source.as_deref())?;
    let offset = parse_cursor(q.cursor.as_deref())?;
    let plan = st.feed.plan(&st, &u, ft, src).await?;
    let (c, label) = resolve(&plan.cat, &slug).ok_or(ApiError::NotFound)?;
    let day = (now_s() / 86_400) as u64;
    let seed = day ^ (u.id() as u64).rotate_left(23) ^ slug.len() as u64;
    let all = rows(
        &plan.cat,
        &plan.access,
        c,
        &label,
        |i| plan.watched.contains(&i),
        seed,
    );
    // A category the user has titles in, but none from the chosen source (#434), is an empty
    // page: the client offers the way back to All. One they can't see at all stays a 404.
    if all.is_empty() && (src == SourceFilter::All || !exists_for(&plan.cat, &plan.access, c)) {
        return Err(ApiError::NotFound);
    }
    let end = (offset + PAGE_ROWS).min(all.len());
    let page = &all[offset.min(end)..end];
    let mut want: Vec<u32> = Vec::new();
    for &i in page.iter().flat_map(|r| r.items.iter()) {
        if !want.contains(&i) {
            want.push(i);
        }
    }
    let titles = hydrate(&st, &u, &plan, &want).await?;
    let mut res = Json(CategoryPage {
        style: style(&slug).to_string(),
        slug,
        label,
        rows: rows_out(page, &titles),
        next: (end < all.len()).then(|| end.to_string()),
    })
    .into_response();
    res.extensions_mut().insert(crate::CompressJson);
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn styles_are_fixed_or_stable() {
        assert_eq!(style("romance"), "wide");
        assert_eq!(style("quick-watch"), "stack");
        assert_eq!(style("new"), "two");
        let s = style("film-noir");
        assert_eq!(s, style("film-noir"));
        assert!(!["stack", "two"].contains(&s));
    }

    #[test]
    fn pair_names() {
        assert_eq!(pair_name("Comedy", "Romance"), "Romantic comedies");
        assert_eq!(pair_name("Romance", "Comedy"), "Romantic comedies");
        assert_eq!(pair_name("Drama", "Western"), "Drama & Western");
    }
}
