//! IPTV episode names, descriptions, lengths and stills from TMDB (#444), on fixture rows: the
//! provider is a local fake panel that only answers `get_series_info`, TMDB is a mock server.

mod common;

use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering::SeqCst},
};

use axum::{
    Router,
    body::Body,
    extract::{Query, State},
    http::{Request, StatusCode},
    routing::get as route_get,
};
use http_body_util::BodyExt;
use reel_api::{AppState, app};
use reel_metadata::TmdbClient;
use serde_json::{Value, json};
use sqlx::SqlitePool;
use tower::ServiceExt;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{method, path},
};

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

/// A panel that answers `get_series_info` with a refreshed episode 1 (a new file-style title
/// and a provider still) and counts the calls.
async fn fake_panel(calls: Arc<AtomicUsize>) -> String {
    async fn api(
        State(calls): State<Arc<AtomicUsize>>,
        Query(q): Query<std::collections::HashMap<String, String>>,
    ) -> axum::Json<Value> {
        assert_eq!(q.get("action").map(String::as_str), Some("get_series_info"));
        calls.fetch_add(1, SeqCst);
        axum::Json(json!({
            "info": {"name": "Shogun"},
            "episodes": {"1": [
                {"id": "1", "episode_num": 1, "title": "Shogun.2024.S01E01.1080p", "season": 1,
                 "container_extension": "mkv",
                 "info": {"plot": "", "movie_image": "http://panel.test/e1.jpg", "duration_secs": 4100}},
                {"id": "2", "episode_num": 2, "title": "Shogun.2024.S01E02", "season": 1,
                 "container_extension": "mkv", "info": {"plot": "Provider plot 2", "duration_secs": 3000,
                 "movie_image": "http://panel.test/e2.jpg"}},
                {"id": "4", "episode_num": 4, "title": "Shogun.2024.S01E04", "season": 1,
                 "container_extension": "mkv", "info": {}}
            ]}
        }))
    }
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    let router = Router::new()
        .route("/player_api.php", route_get(api))
        .with_state(calls);
    tokio::spawn(async move { axum::serve(l, router).await.unwrap() });
    base
}

async fn state(dir: &tempfile::TempDir, tmdb: Option<&MockServer>) -> (AppState, Router) {
    let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
    let mut state = AppState::new(
        db,
        reel_core::Config {
            data_dir: dir.path().join("data"),
            ..Default::default()
        },
    );
    if let Some(t) = tmdb {
        state = state.with_tmdb(TmdbClient::with_base_url("k", t.uri()));
    }
    let api = common::authed(&state, app(state.clone())).await;
    (state, api)
}

async fn source(db: &SqlitePool, url: &str) {
    sqlx::query(
        "INSERT INTO iptv_sources (id, name, kind, url, username, password) \
         VALUES (1, 'Panel', 'xtream', ?, 'u', 'p')",
    )
    .bind(url)
    .execute(db)
    .await
    .unwrap();
}

/// A series whose provider info was loaded just now, so opening it doesn't call the provider.
async fn series(db: &SqlitePool, series_id: i64, title: &str, tmdb: Option<i64>) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO vod_series (source_id, series_id, title, title_norm, tmdb_id, info_at, \
         backdrop) VALUES (1, ?, ?, ?, ?, unixepoch(), 'http://panel.test/b.jpg') RETURNING id",
    )
    .bind(series_id)
    .bind(title)
    .bind(reel_core::text::fold(title))
    .bind(tmdb)
    .fetch_one(db)
    .await
    .unwrap()
}

/// (ext id, season, episode, provider title, overview, still, runtime)
type Ep<'a> = (
    i64,
    i64,
    i64,
    &'a str,
    Option<&'a str>,
    Option<&'a str>,
    Option<i64>,
);

async fn episodes(db: &SqlitePool, series_pk: i64, eps: &[Ep<'_>]) {
    for (ext, s, e, title, overview, still, runtime) in eps {
        sqlx::query(
            "INSERT INTO vod_episodes (series_pk, ext_id, season_no, episode_no, title, overview, \
             still, runtime_s, container) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'mkv')",
        )
        .bind(series_pk)
        .bind(ext)
        .bind(s)
        .bind(e)
        .bind(title)
        .bind(overview)
        .bind(still)
        .bind(runtime)
        .execute(db)
        .await
        .unwrap();
    }
}

fn eps(detail: &Value) -> Vec<Value> {
    detail["seasons"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|s| s["episodes"].as_array().unwrap().clone())
        .collect()
}

fn still(ep: &Value) -> &str {
    ep["still_url"].as_str().unwrap_or("")
}

async fn season_requests(tmdb: &MockServer, p: &str) -> usize {
    tmdb.received_requests()
        .await
        .unwrap_or_default()
        .iter()
        .filter(|r| r.url.path() == p)
        .count()
}

#[tokio::test]
async fn tmdb_names_and_stills_are_shared_by_listings_and_survive_a_provider_refresh() {
    let dir = tempfile::tempdir().unwrap();
    let tmdb = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/tv/126308/season/1"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "season_number": 1,
            "episodes": [
                {"episode_number": 1, "name": "Anjin", "overview": "A ship runs aground.",
                 "air_date": "2024-02-27", "still_path": "/anjin.jpg", "runtime": 70},
                {"episode_number": 2, "name": "Servants of Two Masters", "overview": "TMDB plot 2",
                 "air_date": "2024-02-27", "runtime": 58}
            ]
        })))
        .mount(&tmdb)
        .await;
    let (state, api) = state(&dir, Some(&tmdb)).await;
    let db = &state.db;
    let calls = Arc::new(AtomicUsize::new(0));
    source(db, &fake_panel(calls.clone()).await).await;
    // Two listings of one show (e.g. a 4K copy): one TMDB id
    let a = series(db, 10, "Shogun", Some(126308)).await;
    let b = series(db, 11, "Shogun 4K", Some(126308)).await;
    episodes(
        db,
        a,
        &[
            (1, 1, 1, "Shogun.2024.S01E01", None, None, None),
            (
                2,
                1,
                2,
                "Shogun.2024.S01E02",
                Some("Provider plot 2"),
                Some("http://panel.test/e2.jpg"),
                Some(3000),
            ),
            (4, 1, 4, "Shogun.2024.S01E04", None, None, None),
        ],
    )
    .await;
    episodes(db, b, &[(1, 1, 1, "Shogun S01 E01", None, None, None)]).await;

    let (s, d) = get(&api, &format!("/api/v1/vod/series/{a}")).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let e = eps(&d);
    // TMDB's name, description, length and still
    assert_eq!(e[0]["title"], "Anjin");
    assert_eq!(e[0]["overview"], "A ship runs aground.");
    assert_eq!(e[0]["runtime_s"], 4200);
    assert!(
        still(&e[0]).contains("/images/tmdb/still?path=%2Fanjin.jpg&w=342"),
        "{}",
        e[0]
    );
    // TMDB has no still: the provider's; the provider's description and length come first
    assert_eq!(e[1]["title"], "Servants of Two Masters");
    assert!(
        still(&e[1]).contains("/vod/images/episode_still/"),
        "{}",
        e[1]
    );
    assert_eq!(e[1]["overview"], "Provider plot 2");
    assert_eq!(e[1]["runtime_s"], 3000);
    // TMDB doesn't know the episode and the provider's title is a file name
    assert_eq!(e[2]["title"], "Episode 4");
    assert!(e[2].get("still_url").is_none(), "{}", e[2]);
    // the series' wide picture is there for the client's fallback
    assert!(d["backdrop_url"].as_str().is_some(), "{d}");
    assert_eq!(
        calls.load(SeqCst),
        0,
        "fixture info is fresh: no provider call"
    );

    // the other listing reads the same answer: still one request
    let (_, d) = get(&api, &format!("/api/v1/vod/series/{b}")).await;
    assert_eq!(eps(&d)[0]["title"], "Anjin");
    assert!(still(&eps(&d)[0]).contains("anjin.jpg"));
    assert_eq!(season_requests(&tmdb, "/tv/126308/season/1").await, 1);

    // the provider's series info is reloaded (a day later): it rewrites its own rows only
    sqlx::query("UPDATE vod_series SET info_at = 0 WHERE id = ?")
        .bind(a)
        .execute(db)
        .await
        .unwrap();
    let (_, d) = get(&api, &format!("/api/v1/vod/series/{a}")).await;
    assert_eq!(calls.load(SeqCst), 1, "the provider was asked again");
    let stored: Option<String> =
        sqlx::query_scalar("SELECT still FROM vod_episodes WHERE series_pk = ? AND ext_id = 1")
            .bind(a)
            .fetch_one(db)
            .await
            .unwrap();
    assert_eq!(stored.as_deref(), Some("http://panel.test/e1.jpg"));
    let e = eps(&d);
    assert_eq!(e[0]["title"], "Anjin");
    assert!(
        still(&e[0]).contains("anjin.jpg"),
        "TMDB's still first: {}",
        e[0]
    );
    assert_eq!(
        e[0]["overview"], "A ship runs aground.",
        "the provider's is blank"
    );
    assert_eq!(
        e[0]["runtime_s"], 4100,
        "the provider's length is the file's"
    );
    assert_eq!(season_requests(&tmdb, "/tv/126308/season/1").await, 1);

    // the TMDB image route serves stills
    let (s, _) = get(&api, "/api/v1/images/tmdb/still?path=..%2Fx&w=342").await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "a known kind, a bad path");
    let (s, _) = get(&api, "/api/v1/images/tmdb/nope?path=%2Fx.jpg&w=342").await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn without_a_tmdb_id_or_with_tmdb_down_the_provider_values_show() {
    let dir = tempfile::tempdir().unwrap();
    let tmdb = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/tv/999/season/1"))
        .respond_with(ResponseTemplate::new(503))
        .mount(&tmdb)
        .await;
    let (state, api) = state(&dir, Some(&tmdb)).await;
    let db = &state.db;
    source(db, "http://127.0.0.1:9").await;
    // not matched to TMDB
    let plain = series(db, 20, "Ihtimal Hob", None).await;
    episodes(
        db,
        plain,
        &[
            (
                1,
                1,
                46,
                "Ihtimal.Hob.S01.E46",
                Some("Provider plot"),
                Some("http://panel.test/e46.jpg"),
                None,
            ),
            (2, 1, 47, "الحلقة 47", None, None, None),
            (3, 1, 3, "S01E03 - The Tomorrow Man", None, None, None),
        ],
    )
    .await;
    let (s, d) = get(&api, &format!("/api/v1/vod/series/{plain}")).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let e = eps(&d);
    let titles: Vec<&str> = e.iter().map(|e| e["title"].as_str().unwrap()).collect();
    assert_eq!(titles, ["The Tomorrow Man", "Episode 46", "الحلقة 47"]);
    assert!(still(&e[1]).contains("/vod/images/episode_still/"));
    assert_eq!(e[1]["overview"], "Provider plot");
    assert!(e[2].get("still_url").is_none());
    assert_eq!(
        tmdb.received_requests().await.unwrap_or_default().len(),
        0,
        "no TMDB id: TMDB isn't asked"
    );

    // matched, but TMDB fails: the page still answers, from the provider's values
    let down = series(db, 21, "Down Show", Some(999)).await;
    episodes(db, down, &[(1, 1, 1, "Down.Show.S01E01", None, None, None)]).await;
    let (s, d) = get(&api, &format!("/api/v1/vod/series/{down}")).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(eps(&d)[0]["title"], "Episode 1");
    let asked = season_requests(&tmdb, "/tv/999/season/1").await;
    assert_eq!(asked, 1);
    // the failure is remembered: the next open doesn't wait for TMDB again
    get(&api, &format!("/api/v1/vod/series/{down}")).await;
    assert_eq!(season_requests(&tmdb, "/tv/999/season/1").await, asked);
}

#[tokio::test]
async fn without_a_tmdb_key_the_page_works() {
    let dir = tempfile::tempdir().unwrap();
    let (state, api) = state(&dir, None).await;
    let db = &state.db;
    source(db, "http://127.0.0.1:9").await;
    let id = series(db, 30, "Shogun", Some(126308)).await;
    episodes(db, id, &[(1, 1, 1, "Shogun.2024.S01E01", None, None, None)]).await;
    let (s, d) = get(&api, &format!("/api/v1/vod/series/{id}")).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(eps(&d)[0]["title"], "Episode 1");
}
