//! More like this (#397): the titles TMDB recommends for a title, or lists as similar to it, in
//! TMDB's order. Titles in the library or on IPTV come as the same cards as the Home rows; the
//! others, for users who may request, as Discover cards that open the request sheet.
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

use std::collections::HashSet;

use reel_metadata::tmdb::SearchResult;
use reel_requests::MediaType;

use super::{FeedTitle, FeedType, SourceFilter, hydrate};
use crate::{
    AppState,
    auth::AuthUser,
    error::{ApiError, ApiResult, ErrorBody},
    requests::{DiscoverCardDto, card_dto, scope_cards},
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

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SimilarTitles {
    /// 6 to 20 titles in TMDB's order, or none.
    pub items: Vec<SimilarItem>,
    /// TMDB's lists weren't cached yet and are loading: ask again in a few seconds.
    pub pending: bool,
}

/// One title of the row: exactly one of the two is set.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SimilarItem {
    /// In the library or on IPTV for this user: the Home rows' card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<FeedTitle>,
    /// Not on Reel yet (users who may request only): the Discover card, opening the request sheet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub discover: Option<DiscoverCardDto>,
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

/// A pick of the row: a catalog title, or a TMDB id to offer for request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pick {
    Title(u32),
    Ask(i64),
}

/// The row from TMDB's results `(tmdb id, has a poster)`, in order: each title once, never the
/// seed. A result in the catalog is the title when `sees` allows it and is left out otherwise; one
/// outside it is offered for request when `ask` and it has a poster. None below [`MIN_SIMILAR`].
fn pick(
    results: impl Iterator<Item = (i64, bool)>,
    lookup: impl Fn(i64) -> Option<u32>,
    seed: (Option<u32>, i64),
    sees: impl Fn(u32) -> bool,
    ask: bool,
) -> Vec<Pick> {
    let mut out: Vec<Pick> = Vec::new();
    let mut seen: HashSet<i64> = HashSet::new();
    for (id, poster) in results {
        if id == seed.1 || !seen.insert(id) {
            continue;
        }
        let p = match lookup(id) {
            Some(i) if Some(i) == seed.0 || !sees(i) => continue,
            Some(i) if out.contains(&Pick::Title(i)) => continue,
            Some(i) => Pick::Title(i),
            None if ask && poster => Pick::Ask(id),
            None => continue,
        };
        out.push(p);
        if out.len() == MAX_SIMILAR {
            break;
        }
    }
    if out.len() < MIN_SIMILAR {
        out.clear();
    }
    out
}

/// More like this: up to 20 titles TMDB recommends for this title or lists as similar,
/// recommendations first, each once. Library and IPTV titles come as the Home rows' cards
/// (`title`); for users who may request, the others come as Discover cards (`discover`).
///
/// Reads TMDB's cached lists only. On a miss they load in the background and `pending` is true.
/// Fewer than six titles return none. Restricted users only get titles they can open; a title in
/// a library they can't see is left out, not offered for request.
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
    let results: Vec<&SearchResult> = recs
        .iter()
        .chain(like.iter())
        .flat_map(|p| p.results.iter())
        .collect();
    let picks = pick(
        results.iter().map(|r| (r.id, r.poster_path.is_some())),
        |id| cat.by_tmdb(kind, id),
        (at, tmdb_id),
        |i| plan.access.sees(&cat.titles[i as usize]),
        u.user.can_request(),
    );
    let want: Vec<u32> = picks
        .iter()
        .filter_map(|p| match p {
            Pick::Title(i) => Some(*i),
            Pick::Ask(_) => None,
        })
        .collect();
    let titles = hydrate(&st, &u, &plan, &want).await?;
    let mut asks = discover_cards(&st, &u, tv, &picks, &results).await;
    let items = picks
        .iter()
        .filter_map(|p| match p {
            Pick::Title(i) => titles.get(i).map(|t| SimilarItem {
                title: Some(t.0.clone()),
                discover: None,
            }),
            Pick::Ask(id) => asks.remove(id).map(|c| SimilarItem {
                title: None,
                discover: Some(c),
            }),
        })
        .collect();
    let mut res = Json(SimilarTitles { items, pending }).into_response();
    res.extensions_mut().insert(crate::CompressJson);
    Ok(res)
}

/// The Discover cards for the titles offered for request, by TMDB id: availability, request state
/// and IPTV twins as on Discover, scoped to the user. None when the lookup fails.
async fn discover_cards(
    st: &AppState,
    u: &AuthUser,
    tv: bool,
    picks: &[Pick],
    results: &[&SearchResult],
) -> std::collections::HashMap<i64, DiscoverCardDto> {
    let ids: HashSet<i64> = picks
        .iter()
        .filter_map(|p| match p {
            Pick::Ask(id) => Some(*id),
            Pick::Title(_) => None,
        })
        .collect();
    if ids.is_empty() {
        return Default::default();
    }
    let mut seen = HashSet::new();
    let asked: Vec<SearchResult> = results
        .iter()
        .filter(|r| ids.contains(&r.id) && seen.insert(r.id))
        .map(|r| (*r).clone())
        .collect();
    let media = if tv { MediaType::Tv } else { MediaType::Movie };
    let cards = match st.requests.discovery().cards(asked, Some(media)).await {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!("more like this: discover cards unavailable: {e}");
            return Default::default();
        }
    };
    let sg = st.signer(u);
    let mut dtos: Vec<DiscoverCardDto> = cards.iter().map(|c| card_dto(c, &sg)).collect();
    if let Err(e) = scope_cards(st, &u.user, &sg, dtos.iter_mut()).await {
        tracing::warn!("more like this: discover cards unavailable: {e:?}");
        return Default::default();
    }
    dtos.into_iter().map(|c| (c.tmdb_id, c)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pick_keeps_tmdbs_order_dedupes_and_needs_six() {
        // TMDB ids 1..=5 are catalog titles 11..=15 (2 and 22 are the same title); 9 is the seed.
        let lookup = |id: i64| match id {
            1..=5 => Some(10 + id as u32),
            22 => Some(12),
            9 => Some(19),
            _ => None,
        };
        let results = [
            (1, true),
            (50, true),
            (2, true),
            (22, true),
            (9, true),
            (1, true),
            (51, false),
            (3, true),
            (52, true),
            (4, true),
        ];
        let all = |ask| pick(results.into_iter(), lookup, (Some(19), 9), |_| true, ask);
        use Pick::{Ask, Title};
        assert_eq!(
            all(true),
            [Title(11), Ask(50), Title(12), Title(13), Ask(52), Title(14)]
        );
        // without request rights only four titles are left: no row
        assert!(all(false).is_empty());
        // a title the user can't open is left out, not offered for request
        let hidden = pick(
            results.into_iter(),
            lookup,
            (Some(19), 9),
            |i| i != 13,
            true,
        );
        assert!(hidden.is_empty(), "{hidden:?}");
        let many = (100..140).map(|id| (id, true));
        assert_eq!(
            pick(many, |_| None, (None, 0), |_| true, true).len(),
            MAX_SIMILAR
        );
    }
}
