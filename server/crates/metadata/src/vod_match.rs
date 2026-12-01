//! Conservative TMDB title matching shared by IPTV catalog enrichment.

use reel_core::{text::fold, vod_title};

use crate::{Result, TmdbClient, tmdb::SearchResult};

/// Search only the requested media type. Skip multi-page results because unseen
/// exact results could make the match ambiguous.
pub async fn match_title(
    tmdb: &TmdbClient,
    tv: bool,
    name: &str,
    year: Option<i32>,
) -> Result<Option<i64>> {
    let parsed = vod_title::parse(name);
    let year = year.or(parsed.year);
    let normalized = parsed.normalized();
    if normalized.is_empty() {
        return Ok(None);
    }
    let results = if tv {
        tmdb.search_tv(parsed.title, year).await?
    } else {
        tmdb.search_movie(parsed.title, year).await?
    };
    Ok((results.total_pages <= 1)
        .then(|| exact_match(&normalized, year, &results.results))
        .flatten())
}

fn exact_match(title: &str, year: Option<i32>, results: &[SearchResult]) -> Option<i64> {
    let mut matches = results.iter().filter(|result| {
        result.id > 0
            && result
                .year()
                .is_some_and(|candidate| year.is_none_or(|year| candidate == year))
            && (fold(result.display_title()) == title
                || result
                    .original_display_title()
                    .is_some_and(|name| fold(name) == title))
    });
    let first = matches.next()?;
    matches
        .all(|result| result.id == first.id)
        .then_some(first.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_exact_title_and_rejects_ambiguous_remakes() {
        let hit = |id, date: &str| SearchResult {
            id,
            title: Some("The Thing".into()),
            release_date: Some(date.into()),
            ..Default::default()
        };
        let mut hits = vec![hit(1, "1982-06-25"), hit(2, "2011-10-14")];
        assert_eq!(exact_match("the thing", Some(1982), &hits), Some(1));
        assert_eq!(exact_match("thing", Some(1982), &hits), None);
        assert_eq!(exact_match("the thing", Some(1983), &hits), None);
        assert_eq!(exact_match("the thing", None, &hits), None);
        hits.push(hit(3, "1982-01-01"));
        assert_eq!(exact_match("the thing", Some(1982), &hits), None);
    }
}
