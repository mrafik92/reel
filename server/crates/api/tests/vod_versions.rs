//! One card per title with a version picker (#137), on a fixture catalog with messy provider names.
//! No provider or TMDB calls: rows are seeded as the catalog import stores them.

mod common;

use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use reel_api::{AppState, app};
use serde_json::Value;
use sqlx::SqlitePool;
use tower::ServiceExt;

async fn get(app: &Router, uri: &str) -> (StatusCode, Value) {
    let res = app
        .clone()
        .oneshot(Request::get(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn ids(v: &Value) -> Vec<i64> {
    v["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_i64().unwrap())
        .collect()
}

/// (provider name, category, TMDB id from the provider, year field)
const MOVIES: &[(&str, i64, Option<i64>, Option<i32>)] = &[
    ("EN - Dune Part Two (2024) 4K", 12, Some(693134), None),
    ("MULTI | Dune: Part Two [HEVC]", 10, None, Some(2024)),
    ("AR | Dune: Part Two (2024) FHD", 11, None, None),
    ("The Thing (1982)", 10, None, None),
    ("The Thing (2011)", 10, None, None),
    ("AR | The Thing", 11, None, None),
    ("Blade Runner (1982) Director's Cut", 10, None, None),
    ("Blade Runner (1982) [Theatrical]", 12, None, None),
];

/// Seed the catalog the way the import stores it: cleaned title + raw name, then group.
async fn seed(db: &SqlitePool) -> Vec<i64> {
    sqlx::query("INSERT INTO iptv_sources (id, name, kind, url) VALUES (1, 'Panel', 'xtream', 'http://127.0.0.1:9')")
        .execute(db).await.unwrap();
    for (id, name) in [(10, "EN | Movies"), (11, "AR | Movies"), (12, "4K | UHD")] {
        sqlx::query("INSERT INTO vod_categories (id, source_id, kind, ext_id, name) VALUES (?, 1, 'movie', ?, ?)")
            .bind(id).bind(id.to_string()).bind(name).execute(db).await.unwrap();
    }
    let mut out = vec![];
    for (n, (name, cat, tmdb, year)) in MOVIES.iter().enumerate() {
        let (clean, name_year) = reel_iptv::vod::clean_title(name);
        let parsed = reel_core::vod_title::parse(&clean);
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO vod_movies (source_id, stream_id, category_id, title, title_norm, year, tmdb_id, \
             name_raw, container, info_at, poster) VALUES (1, ?, ?, ?, ?, ?, ?, ?, 'mkv', unixepoch(), 'http://x/p.jpg') \
             RETURNING id",
        )
        .bind(n as i64 + 1)
        .bind(cat)
        .bind(parsed.title)
        .bind(reel_core::text::fold(parsed.title))
        .bind(year.or(name_year).or(parsed.year))
        .bind(tmdb)
        .bind(name)
        .fetch_one(db)
        .await
        .unwrap();
        out.push(id);
    }
    reel_iptv::grouping::refresh(db).await.unwrap();
    out
}

#[tokio::test]
async fn browse_shows_one_card_per_title_and_the_page_lists_every_version() {
    let dir = tempfile::tempdir().unwrap();
    let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
    let state = AppState::new(
        db.clone(),
        reel_core::Config {
            data_dir: dir.path().join("data"),
            ..Default::default()
        },
    );
    let api = common::authed(&state, app(state.clone())).await;
    let m = seed(&db).await;
    let (dune_4k, dune_multi, dune_ar) = (m[0], m[1], m[2]);
    let (thing_82, thing_11, thing_ar, br_dc, br_th) = (m[3], m[4], m[5], m[6], m[7]);

    // Everything: one Dune (its 4K version), one 1982 Thing, the remake and the yearless copy
    // separately, one Blade Runner.
    let (s, all) = get(&api, "/api/v1/vod/movies?sort=title&limit=50").await;
    assert_eq!(s, StatusCode::OK, "{all}");
    let mut got = ids(&all);
    got.sort();
    let br_first = br_dc.min(br_th);
    let mut want = vec![dune_4k, thing_82, thing_11, thing_ar, br_first];
    want.sort();
    assert_eq!(got, want, "{all}");
    // The card's title has no tags.
    let dune = all["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == dune_4k)
        .unwrap();
    assert_eq!(
        (dune["title"].as_str(), dune["year"].as_i64()),
        (Some("Dune Part Two"), Some(2024))
    );

    // Inside a category: the best version that category has.
    let (_, en) = get(&api, "/api/v1/vod/movies?category=10&limit=50").await;
    let mut en_ids = ids(&en);
    en_ids.sort();
    assert_eq!(en_ids, vec![dune_multi, thing_82, thing_11, br_dc]);
    let (_, ar) = get(&api, "/api/v1/vod/movies?category=11&limit=50").await;
    let mut ar_ids = ids(&ar);
    ar_ids.sort();
    assert_eq!(ar_ids, vec![dune_ar, thing_ar]);
    let (_, cats) = get(&api, "/api/v1/vod/categories?type=movie").await;
    let count = |name: &str| {
        cats.as_array()
            .unwrap()
            .iter()
            .find(|c| c["name"] == name)
            .unwrap()["count"]
            .as_i64()
    };
    assert_eq!(
        (count("EN | Movies"), count("AR | Movies")),
        (Some(4), Some(2))
    );

    // Search shows the title once.
    let (_, found) = get(&api, "/api/v1/search/all?q=dune%20part").await;
    let vod: Vec<i64> = found["vod"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_i64().unwrap())
        .collect();
    assert_eq!(vod, vec![dune_4k], "{found}");

    // The title page lists the versions best first, with labels read from the provider names.
    let (s, page) = get(&api, &format!("/api/v1/vod/movies/{dune_multi}")).await;
    assert_eq!(s, StatusCode::OK, "{page}");
    let versions = page["versions"].as_array().unwrap();
    let v_ids: Vec<i64> = versions.iter().map(|v| v["id"].as_i64().unwrap()).collect();
    assert_eq!(v_ids, vec![dune_4k, dune_ar, dune_multi]);
    assert_eq!(
        (
            versions[0]["quality"].as_str(),
            versions[0]["language"].as_str()
        ),
        (Some("4K"), Some("English"))
    );
    assert_eq!(
        (
            versions[1]["quality"].as_str(),
            versions[1]["language"].as_str()
        ),
        (Some("1080p"), Some("Arabic"))
    );
    assert_eq!(
        (
            versions[2]["codec"].as_str(),
            versions[2]["language"].as_str()
        ),
        (Some("HEVC"), Some("Multi-audio"))
    );
    assert_eq!(versions[2]["category"], "EN | Movies");
    assert!(page.get("preferred_version_id").is_none());

    let (_, cuts) = get(&api, &format!("/api/v1/vod/movies/{br_dc}")).await;
    let labels: Vec<&str> = cuts["versions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["cut"].as_str().unwrap())
        .collect();
    assert_eq!(labels, ["Director’s cut", "Theatrical cut"]);

    // A title listed once has no picker.
    let (_, single) = get(&api, &format!("/api/v1/vod/movies/{thing_11}")).await;
    assert!(single.get("versions").is_none(), "{single}");
}
