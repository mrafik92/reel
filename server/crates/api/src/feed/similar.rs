//! More like this (#397): the library and IPTV titles TMDB recommends for a title, or lists as
//! similar to it, as the same cards as the Home rows.
//!
//! Read from the TMDB client's cache only: a title page never waits on TMDB. On a miss the lookups
//! warm in the background and the answer says `pending`, so the client can ask once more.

use axum::{
    Json,
    extract::{Query, State},
    response::{IntoResponse, Response},
};
use reel_core::identity::TitleKind;
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use super::{FeedTitle, FeedType, SourceFilter, hydrate};
use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult, ErrorBody},
};

/// Fewer matches than this show no row.
const MIN_SIMILAR: usize = 6;
const MAX_SIMILAR: usize = 20;

#[derive(Debug, Deserialize, IntoParams)]
pub struct SimilarQuery {
    /// A library movie or show.
    pub item_id: Option<i64>,
    /// An IPTV title: `movie` or `series`, with `vod_id`.
    pub vod_kind: Option<String>,
    pub vod_id: Option<i64>,
    /// A TMDB title (Discover): `movie` or `show`, with `tmdb_id`.
    pub kind: Option<String>,
    pub tmdb_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct SimilarTitles {
    /// 6 to 20 titles, or none.
    pub items: Vec<FeedTitle>,
    /// TMDB's lists weren't cached yet and are loading: ask again in a few seconds.
    pub pending: bool,
}

/// Which title the row is for.
enum Seed {
    Item(i64),
    Vod(TitleKind, i64),
    Tmdb(TitleKind, i64),
}

impl SimilarQuery {
    fn seed(&self) -> ApiResult<Seed> {
        let bad = |m: &str| Err(ApiError::BadRequest(m.into()));
        match (self.item_id, self.vod_id, self.tmdb_id) {
            (Some(id), None, None) => Ok(Seed::Item(id)),
            (None, Some(id), None) => match self.vod_kind.as_deref() {
                Some("movie") => Ok(Seed::Vod(TitleKind::Movie, id)),
                Some("series") => Ok(Seed::Vod(TitleKind::Series, id)),
                _ => bad("vod_kind must be movie or series"),
            },
            (None, None, Some(id)) => match self.kind.as_deref() {
                Some("movie") => Ok(Seed::Tmdb(TitleKind::Movie, id)),
                Some("show" | "tv" | "series") => Ok(Seed::Tmdb(TitleKind::Series, id)),
                _ => bad("kind must be movie or show"),
            },
            _ => bad("give one of item_id, vod_kind + vod_id, kind + tmdb_id"),
        }
    }
}

/// Picks the catalog titles for TMDB's ids, in order: each once, never the seed, only what
/// `sees` allows; none when there are fewer than [`MIN_SIMILAR`].
fn pick(
    ids: impl Iterator<Item = Option<u32>>,
    seed: Option<u32>,
    sees: impl Fn(u32) -> bool,
) -> Vec<u32> {
    let mut out: Vec<u32> = Vec::new();
    for i in ids.flatten() {
        if Some(i) != seed && !out.contains(&i) && sees(i) {
            out.push(i);
            if out.len() == MAX_SIMILAR {
                break;
            }
        }
    }
    if out.len() < MIN_SIMILAR {
        out.clear();
    }
    out
}

/// More like this: up to 20 library and IPTV titles TMDB recommends for this title or lists as
/// similar, recommendations first, each once, the same cards as the Home rows.
///
/// Reads TMDB's cached lists only. On a miss they load in the background and `pending` is true.
/// Fewer than six matches return no titles. Restricted users only get titles they can open.
#[utoipa::path(
    get,
    path = "/titles/similar",
    params(SimilarQuery),
    responses(
        (status = 200, body = SimilarTitles),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody)
    )
)]
pub async fn similar_titles(
    State(st): State<AppState>,
    u: AuthUser,
    Query(q): Query<SimilarQuery>,
) -> ApiResult<Response> {
    let seed = q.seed()?;
    let plan = st
        .feed
        .plan(&st, &u, FeedType::All, SourceFilter::All)
        .await?;
    let cat = &plan.cat;
    // The title the row is for, and its TMDB identity.
    let (at, kind, tmdb_id) = match seed {
        Seed::Item(id) => {
            let i = cat.by_item(id).ok_or(ApiError::NotFound)?;
            (Some(i), cat.titles[i as usize].kind, None)
        }
        Seed::Vod(kind, id) => {
            // The IPTV title's page needs VOD access, whatever other copies it has.
            let i = cat
                .by_vod(kind, id)
                .filter(|_| plan.access.vod)
                .ok_or(ApiError::NotFound)?;
            (Some(i), kind, None)
        }
        Seed::Tmdb(kind, id) => (cat.by_tmdb(kind, id), kind, Some(id)),
    };
    if let Some(i) = at
        && tmdb_id.is_none()
        && !plan.access.sees_any_source(&cat.titles[i as usize])
    {
        return Err(ApiError::NotFound);
    }
    let tmdb_id = tmdb_id.or_else(|| at.and_then(|i| cat.titles[i as usize].tmdb_id));
    let empty = SimilarTitles {
        items: Vec::new(),
        pending: false,
    };
    let (Some(tmdb), Some(tmdb_id)) = (&st.tmdb, tmdb_id) else {
        return Ok(Json(empty).into_response());
    };
    let tv = kind == TitleKind::Series;
    let recs = tmdb.recommendations_if_cached(tv, tmdb_id);
    let like = tmdb.similar_if_cached(tv, tmdb_id);
    let pending = recs.is_none() || like.is_none();
    if pending {
        st.feed.warm_similar(tmdb, tv, tmdb_id);
    }
    let ids = recs
        .iter()
        .chain(like.iter())
        .flat_map(|p| p.results.iter())
        .map(|r| cat.by_tmdb(kind, r.id));
    let want = pick(ids, at, |i| plan.access.sees(&cat.titles[i as usize]));
    let titles = hydrate(&st, &u, &plan, &want).await?;
    let items = want
        .iter()
        .filter_map(|i| titles.get(i).map(|t| t.0.clone()))
        .collect();
    let mut res = Json(SimilarTitles { items, pending }).into_response();
    res.extensions_mut().insert(crate::CompressJson);
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pick_dedupes_skips_the_seed_and_needs_six() {
        let ids = [1, 2, 2, 9, 3, 4, 5, 6].map(Some).into_iter().chain([None]);
        assert_eq!(pick(ids.clone(), Some(9), |_| true), [1, 2, 3, 4, 5, 6]);
        assert!(pick(ids.clone(), Some(9), |i| i != 6).is_empty());
        let many = (0..40).map(Some);
        assert_eq!(pick(many, None, |_| true).len(), MAX_SIMILAR);
    }
}
