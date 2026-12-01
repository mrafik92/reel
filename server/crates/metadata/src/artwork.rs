//! Title artwork for the TV interface (#350): a title's transparent logo art, its tagline and a
//! backdrop, from TMDB.
//!
//! One row per TMDB title in `title_artwork` (kind + TMDB id), so the library, IPTV and Discover
//! read the same row. Library titles get theirs during enrichment, from the same TMDB request
//! (`append_to_response=images`, [`store`]). Everything else is filled by a paced worker
//! ([`spawn`]): at most one TMDB request per second, and only for titles something asked for
//! ([`want`]): library titles, My List, IPTV Continue watching ([`want_defaults`]) and whatever the
//! Home feed shows. It never walks the IPTV catalog. A title TMDB had no logo for is asked again
//! after [`RECHECK_DAYS`], while it is still wanted.

use std::time::{Duration, Instant};

use reel_core::identity::TitleKind;
use sqlx::SqlitePool;

use crate::{
    Error, Result, TmdbClient,
    tmdb::{ArtworkDetails, ImageEntry, MovieDetails, TvDetails},
};

/// TMDB answers in this language (Reel sends no `language`, so TMDB uses `en-US`). Logos are
/// chosen in this language first, then English, then logos without text.
pub const METADATA_LANGUAGE: &str = "en";
/// Titles without a logo are asked again after this many days (TMDB editors add logos late).
pub const RECHECK_DAYS: i64 = 30;
/// Logos outside this width / height ratio are skipped: square marks and thin strips don't fit
/// the billboard's logo slot.
pub const MIN_LOGO_RATIO: f64 = 1.2;
pub const MAX_LOGO_RATIO: f64 = 7.0;
/// How far back an IPTV title in someone's watch history still counts as Continue watching.
const CONTINUE_WINDOW_DAYS: i64 = 180;
/// The worker's pause between two TMDB requests.
const SPACING: Duration = Duration::from_secs(1);
/// How often the worker refreshes [`want_defaults`].
const DEFAULTS_EVERY: Duration = Duration::from_secs(600);
/// Idle pause: a title the feed just asked for waits at most this long.
const IDLE: Duration = Duration::from_secs(60);

/// What TMDB has for one title. `None` fields mean TMDB had nothing.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Artwork {
    pub logo_path: Option<String>,
    pub tagline: Option<String>,
    pub backdrop_path: Option<String>,
}

impl Artwork {
    fn new(tagline: Option<&str>, backdrop: Option<&str>, logos: Option<&[ImageEntry]>) -> Self {
        Self {
            logo_path: logos.and_then(|l| pick_logo(l, METADATA_LANGUAGE)),
            tagline: tagline
                .map(str::trim)
                .filter(|t| !t.is_empty())
                .map(str::to_string),
            backdrop_path: backdrop.filter(|p| is_tmdb_path(p)).map(str::to_string),
        }
    }

    pub fn from_movie(d: &MovieDetails) -> Self {
        Self::new(
            d.tagline.as_deref(),
            d.backdrop_path.as_deref(),
            d.images.as_ref().map(|i| i.logos.as_slice()),
        )
    }

    pub fn from_tv(d: &TvDetails) -> Self {
        Self::new(
            d.tagline.as_deref(),
            d.backdrop_path.as_deref(),
            d.images.as_ref().map(|i| i.logos.as_slice()),
        )
    }

    pub fn from_details(d: &ArtworkDetails) -> Self {
        Self::new(
            d.tagline.as_deref(),
            d.backdrop_path.as_deref(),
            d.images.as_ref().map(|i| i.logos.as_slice()),
        )
    }
}

/// A TMDB image path the image route accepts: `/` then `[A-Za-z0-9._-]`, under 100 characters.
pub fn is_tmdb_path(p: &str) -> bool {
    p.len() > 1
        && p.len() < 100
        && p.starts_with('/')
        && p[1..]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Choose the title's logo: the metadata language `lang`, then English, then logos without
/// text (other languages are never used); PNG before SVG; then the best voted (average, then
/// count, then the widest). Logos with an aspect ratio outside [`MIN_LOGO_RATIO`] to
/// [`MAX_LOGO_RATIO`] are skipped.
///
/// The image cache only stores raster images, so an SVG logo is returned as its `.png` path,
/// which TMDB serves as a PNG rendering of the same logo.
pub fn pick_logo(logos: &[ImageEntry], lang: &str) -> Option<String> {
    logos
        .iter()
        .filter_map(|l| {
            let path = l.file_path.as_str();
            if !is_tmdb_path(path) {
                return None;
            }
            let lower = path.to_ascii_lowercase();
            let format = if lower.ends_with(".png") {
                0
            } else if lower.ends_with(".svg") {
                1
            } else {
                return None;
            };
            let ratio =
                l.aspect_ratio
                    .filter(|r| *r > 0.0)
                    .or_else(|| match (l.width, l.height) {
                        (Some(w), Some(h)) if h > 0 => Some(f64::from(w) / f64::from(h)),
                        _ => None,
                    })?;
            if !(MIN_LOGO_RATIO..=MAX_LOGO_RATIO).contains(&ratio) {
                return None;
            }
            let language = match l.iso_639_1.as_deref().filter(|c| !c.is_empty()) {
                Some(c) if c == lang => 0,
                Some("en") => 1,
                None => 2,
                Some(_) => return None,
            };
            Some(((language, format), l))
        })
        .min_by(|(a, x), (b, y)| {
            a.cmp(b).then_with(|| {
                let votes =
                    |e: &ImageEntry| (e.vote_average.unwrap_or(0.0), e.vote_count.unwrap_or(0));
                let (va, ca) = votes(x);
                let (vb, cb) = votes(y);
                vb.total_cmp(&va)
                    .then(cb.cmp(&ca))
                    .then(y.width.unwrap_or(0).cmp(&x.width.unwrap_or(0)))
            })
        })
        .map(|(_, l)| match l.file_path.strip_suffix(".svg") {
            Some(stem) => format!("{stem}.png"),
            None => l.file_path.clone(),
        })
}

/// Record TMDB's answer for one title and the time of the check. A value TMDB no longer has
/// never clears one already stored.
pub async fn store(pool: &SqlitePool, kind: TitleKind, tmdb_id: i64, art: &Artwork) -> Result<()> {
    sqlx::query(
        "INSERT INTO title_artwork (kind, tmdb_id, logo_path, tagline, backdrop_path, fetched_at)
         VALUES (?1, ?2, ?3, ?4, ?5, unixepoch())
         ON CONFLICT (kind, tmdb_id) DO UPDATE SET
           logo_path = COALESCE(excluded.logo_path, logo_path),
           tagline = COALESCE(excluded.tagline, tagline),
           backdrop_path = COALESCE(excluded.backdrop_path, backdrop_path),
           fetched_at = excluded.fetched_at",
    )
    .bind(kind.as_str())
    .bind(tmdb_id)
    .bind(&art.logo_path)
    .bind(&art.tagline)
    .bind(&art.backdrop_path)
    .execute(pool)
    .await?;
    Ok(())
}

/// Ask for these titles' artwork. The worker fetches titles it has never asked TMDB about,
/// most recently wanted first, and keeps re-asking a title without a logo every
/// [`RECHECK_DAYS`] only while something still wants it. Cheap to call on every feed build: a
/// title already wanted in the last hour is not written again.
pub async fn want(pool: &SqlitePool, titles: &[(TitleKind, i64)]) -> Result<()> {
    let titles: Vec<(&str, i64)> = titles
        .iter()
        .filter(|(_, id)| *id > 0)
        .map(|(k, id)| (k.as_str(), *id))
        .collect();
    if titles.is_empty() {
        return Ok(());
    }
    let json = serde_json::to_string(&titles).map_err(|e| Error::Other(e.to_string()))?;
    sqlx::query(
        "INSERT INTO title_artwork (kind, tmdb_id, wanted_at)
         SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), unixepoch()
         FROM json_each(?) WHERE true
         ON CONFLICT (kind, tmdb_id) DO UPDATE SET wanted_at = excluded.wanted_at
         WHERE title_artwork.wanted_at < excluded.wanted_at - 3600",
    )
    .bind(json)
    .execute(pool)
    .await?;
    Ok(())
}

/// Want what every user can see without the feed: library movies and shows, My List, and IPTV
/// titles in someone's Continue watching. Returns the rows added or refreshed.
pub async fn want_defaults(pool: &SqlitePool) -> Result<u64> {
    let done = sqlx::query(
        "INSERT INTO title_artwork (kind, tmdb_id, wanted_at)
         SELECT DISTINCT k, t, unixepoch() FROM (
           SELECT CASE kind WHEN 'show' THEN 'series' ELSE 'movie' END AS k, tmdb_id AS t
             FROM media_items WHERE kind IN ('movie', 'show') AND tmdb_id > 0
           UNION SELECT kind, tmdb_id FROM watchlist WHERE tmdb_id > 0
           UNION SELECT CASE kind WHEN 'episode' THEN 'series' ELSE 'movie' END, tmdb_id
             FROM vod_watch WHERE tmdb_id > 0 AND last_played_at > unixepoch() - ?1 * 86400
         ) WHERE true
         ON CONFLICT (kind, tmdb_id) DO UPDATE SET wanted_at = excluded.wanted_at
         WHERE title_artwork.wanted_at < excluded.wanted_at - 3600",
    )
    .bind(CONTINUE_WINDOW_DAYS)
    .execute(pool)
    .await?;
    Ok(done.rows_affected())
}

/// Run the worker forever: [`want_defaults`] every 10 minutes, then one title per second while
/// there is work, else a check every minute.
pub fn spawn(pool: SqlitePool, tmdb: TmdbClient) {
    tokio::spawn(async move {
        let mut defaults_at: Option<Instant> = None;
        loop {
            if defaults_at.is_none_or(|t| t.elapsed() >= DEFAULTS_EVERY) {
                match want_defaults(&pool).await {
                    Ok(_) => defaults_at = Some(Instant::now()),
                    Err(e) => {
                        tracing::debug!(error = %e, "title artwork: listing wanted titles failed")
                    }
                }
            }
            let delay = match backfill_one(&pool, &tmdb).await {
                Ok(true) => SPACING,
                Ok(false) => IDLE,
                Err(e) => {
                    tracing::debug!(error = %e, "title artwork backfill will retry");
                    IDLE
                }
            };
            tokio::time::sleep(delay).await;
        }
    });
}

/// Ask TMDB about one wanted title: one never asked, most recently wanted first, else one
/// without a logo whose last check is older than [`RECHECK_DAYS`] and that was wanted since.
/// `Ok(false)` when there is nothing to do.
pub async fn backfill_one(pool: &SqlitePool, tmdb: &TmdbClient) -> Result<bool> {
    let Some((kind, tmdb_id)) = sqlx::query_as::<_, (String, i64)>(
        "SELECT kind, tmdb_id FROM title_artwork
         WHERE fetched_at IS NULL
            OR (logo_path IS NULL AND fetched_at < unixepoch() - ?1 * 86400
                AND wanted_at > unixepoch() - ?1 * 86400)
         ORDER BY fetched_at IS NOT NULL, wanted_at DESC, fetched_at
         LIMIT 1",
    )
    .bind(RECHECK_DAYS)
    .fetch_optional(pool)
    .await?
    else {
        return Ok(false);
    };
    let kind = TitleKind::parse(&kind).unwrap_or(TitleKind::Movie);
    let art = match tmdb.artwork(kind == TitleKind::Series, tmdb_id).await {
        Ok(d) => Artwork::from_details(&d),
        // The title is gone from TMDB: record the check, ask again later.
        Err(Error::Status(404)) => Artwork::default(),
        Err(e) => return Err(e),
    };
    store(pool, kind, tmdb_id, &art).await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{method, path, query_param},
    };

    fn logo(path: &str, lang: Option<&str>, ratio: f64, votes: f64) -> ImageEntry {
        ImageEntry {
            file_path: path.into(),
            iso_639_1: lang.map(str::to_string),
            aspect_ratio: Some(ratio),
            width: Some(1000),
            height: Some((1000.0 / ratio) as u32),
            vote_average: Some(votes),
            vote_count: Some(3),
        }
    }

    #[test]
    fn logo_prefers_language_then_png_then_votes() {
        let logos = [
            logo("/none.png", None, 3.0, 9.0),
            logo("/en-svg.svg", Some("en"), 3.0, 9.0),
            logo("/en-low.png", Some("en"), 3.0, 4.0),
            logo("/en-high.png", Some("en"), 3.0, 5.5),
            logo("/de.png", Some("de"), 3.0, 10.0),
        ];
        assert_eq!(pick_logo(&logos, "en").as_deref(), Some("/en-high.png"));
        // the metadata language comes before English
        assert_eq!(pick_logo(&logos, "de").as_deref(), Some("/de.png"));
        // no English PNG: the English SVG, as its PNG rendering
        assert_eq!(pick_logo(&logos[..2], "en").as_deref(), Some("/en-svg.png"));
        // no English logo at all: the one without text; another language never
        assert_eq!(
            pick_logo(&[logos[0].clone(), logos[4].clone()], "en").as_deref(),
            Some("/none.png")
        );
        assert_eq!(pick_logo(&logos[4..], "en"), None);
    }

    #[test]
    fn logo_skips_extreme_shapes_and_bad_paths() {
        let logos = [
            logo("/square.png", Some("en"), 1.0, 10.0),
            logo("/strip.png", Some("en"), 9.0, 10.0),
            logo("/../etc.png", Some("en"), 3.0, 10.0),
            logo("/photo.jpg", Some("en"), 3.0, 10.0),
            logo("/ok.png", None, 1.2, 1.0),
        ];
        assert_eq!(pick_logo(&logos, "en").as_deref(), Some("/ok.png"));
        // the ratio comes from the size when TMDB leaves it out
        let mut sized = logo("/sized.png", Some("en"), 0.0, 1.0);
        sized.aspect_ratio = None;
        sized.height = Some(1000);
        assert_eq!(pick_logo(&[sized], "en"), None);
        assert_eq!(pick_logo(&[], "en"), None);
    }

    async fn db() -> SqlitePool {
        let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
        sqlx::query("INSERT INTO libraries (id, name, kind) VALUES (1, 'L', 'movies')")
            .execute(&db)
            .await
            .unwrap();
        db
    }

    type Row = (Option<String>, Option<String>, Option<String>, bool);

    async fn row(db: &SqlitePool, kind: &str, id: i64) -> Option<Row> {
        sqlx::query_as(
            "SELECT logo_path, tagline, backdrop_path, fetched_at IS NOT NULL
             FROM title_artwork WHERE kind = ? AND tmdb_id = ?",
        )
        .bind(kind)
        .bind(id)
        .fetch_optional(db)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn store_keeps_what_a_later_answer_lacks() {
        let db = db().await;
        let art = Artwork {
            logo_path: Some("/l.png".into()),
            tagline: Some("Fear is the mind-killer.".into()),
            backdrop_path: Some("/b.jpg".into()),
        };
        store(&db, TitleKind::Movie, 7, &art).await.unwrap();
        store(&db, TitleKind::Movie, 7, &Artwork::default())
            .await
            .unwrap();
        assert_eq!(
            row(&db, "movie", 7).await,
            Some((
                Some("/l.png".into()),
                Some("Fear is the mind-killer.".into()),
                Some("/b.jpg".into()),
                true
            ))
        );
        // movie and TV ids overlap: the kind keeps them apart
        assert_eq!(row(&db, "series", 7).await, None);
    }

    #[tokio::test]
    async fn worker_fetches_wanted_titles_only_and_asks_again_after_a_month() {
        let db = db().await;
        // a library movie (wanted by default), and an IPTV series nobody asked for
        sqlx::query("INSERT INTO media_items (id, library_id, kind, title, tmdb_id) VALUES (1, 1, 'movie', 'Dune', 10)")
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO media_items (id, library_id, kind, title, tmdb_id) VALUES (2, 1, 'season', 'S1', 99)")
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO iptv_sources (id, name, kind, url) VALUES (1, 'P', 'm3u', 'x')")
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO vod_series (source_id, series_id, title, title_norm, tmdb_id) VALUES (1, 5, 'Andor', 'andor', 30)",
        )
        .execute(&db)
        .await
        .unwrap();

        let s = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/movie/10"))
            .and(query_param("append_to_response", "images"))
            .and(query_param("include_image_language", "en,null"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "tagline": "Beyond fear, destiny awaits.",
                "backdrop_path": "/dune-b.jpg",
                "images": {"logos": [
                    {"file_path": "/dune.png", "iso_639_1": "en", "aspect_ratio": 4.2, "vote_average": 5.3},
                    {"file_path": "/dune-sq.png", "iso_639_1": "en", "aspect_ratio": 1.0, "vote_average": 9.0}
                ]}
            })))
            .expect(1)
            .mount(&s)
            .await;
        Mock::given(method("GET"))
            .and(path("/tv/20"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"tagline": "", "images": {"logos": []}})),
            )
            .expect(2)
            .mount(&s)
            .await;
        Mock::given(method("GET"))
            .and(path("/tv/30"))
            .respond_with(ResponseTemplate::new(404))
            .expect(0)
            .mount(&s)
            .await;
        let tmdb = TmdbClient::with_base_url("k", s.uri());

        // only the library title is wanted; seasons and the IPTV catalog are not
        assert!(want_defaults(&db).await.unwrap() >= 1);
        assert!(backfill_one(&db, &tmdb).await.unwrap());
        assert!(!backfill_one(&db, &tmdb).await.unwrap());
        assert_eq!(
            row(&db, "movie", 10).await,
            Some((
                Some("/dune.png".into()),
                Some("Beyond fear, destiny awaits.".into()),
                Some("/dune-b.jpg".into()),
                true
            ))
        );
        assert_eq!(row(&db, "movie", 99).await, None);
        assert_eq!(row(&db, "series", 30).await, None);

        // the feed asks for an IPTV series: TMDB has nothing for it
        want(&db, &[(TitleKind::Series, 20)]).await.unwrap();
        assert!(backfill_one(&db, &tmdb).await.unwrap());
        assert!(!backfill_one(&db, &tmdb).await.unwrap());
        assert_eq!(row(&db, "series", 20).await, Some((None, None, None, true)));

        // a month later it is asked again while still wanted; the found logo is never re-asked
        sqlx::query("UPDATE title_artwork SET fetched_at = unixepoch() - 31 * 86400")
            .execute(&db)
            .await
            .unwrap();
        assert!(backfill_one(&db, &tmdb).await.unwrap());
        assert!(!backfill_one(&db, &tmdb).await.unwrap());

        // nobody wants it any more: no more checks
        sqlx::query("UPDATE title_artwork SET fetched_at = unixepoch() - 31 * 86400, wanted_at = unixepoch() - 40 * 86400")
            .execute(&db)
            .await
            .unwrap();
        assert!(!backfill_one(&db, &tmdb).await.unwrap());
    }

    #[tokio::test]
    async fn defaults_cover_my_list_and_iptv_continue_watching() {
        let db = db().await;
        let uid: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, password_hash) VALUES ('artwork', 'x') RETURNING id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO watchlist (user_id, kind, tmdb_id, title, title_norm) VALUES (?, 'series', 40, 'X', 'x')",
        )
        .bind(uid)
        .execute(&db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO vod_watch (user_id, kind, item_id, tmdb_id, last_played_at) VALUES
             (?1, 'episode', 1, 50, unixepoch()), (?1, 'movie', 2, 60, unixepoch() - 400 * 86400)",
        )
        .bind(uid)
        .execute(&db)
        .await
        .unwrap();
        want_defaults(&db).await.unwrap();
        let wanted: Vec<(String, i64)> =
            sqlx::query_as("SELECT kind, tmdb_id FROM title_artwork ORDER BY tmdb_id")
                .fetch_all(&db)
                .await
                .unwrap();
        assert_eq!(wanted, vec![("series".into(), 40), ("series".into(), 50)]);
    }
}
