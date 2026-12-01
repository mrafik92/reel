//! My List (#139): one list for library, IPTV and requestable titles, keyed by title identity.

mod common;

use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode, header},
};
use http_body_util::BodyExt;
use reel_api::{AppState, app};
use serde_json::{Value, json};
use sqlx::SqlitePool;
use tower::ServiceExt;

async fn send(app: &Router, m: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut r = Request::builder().method(m).uri(uri);
    let b = match body {
        Some(v) => {
            r = r.header(header::CONTENT_TYPE, "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    let res = app.clone().oneshot(r.body(b).unwrap()).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn get(app: &Router, uri: &str) -> (StatusCode, Value) {
    send(app, "GET", uri, None).await
}

async fn exec(db: &SqlitePool, sql: &'static str) {
    sqlx::raw_sql(sql).execute(db).await.unwrap();
}

/// Library: The Matrix (TMDB 603) and the show Dark (TMDB 70523). IPTV source 1: The Matrix
/// (TMDB 603), Amélie (no TMDB id, 2001) and Dark (TMDB 70523, 2 episodes, details fresh).
async fn env() -> (tempfile::TempDir, SqlitePool, Router) {
    let dir = tempfile::tempdir().unwrap();
    let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
    let config = reel_core::Config {
        data_dir: dir.path().into(),
        ..Default::default()
    };
    let st = AppState::new(db.clone(), config);
    let router = common::authed(&st, app(st.clone())).await;
    exec(
        &db,
        "INSERT INTO libraries (id, name, kind, paths_json) VALUES
            (1, 'Films', 'movies', '[]'), (2, 'Series', 'shows', '[]');
         INSERT INTO media_items (id, library_id, kind, title, year, tmdb_id) VALUES
            (1, 1, 'movie', 'The Matrix', 1999, 603), (2, 2, 'show', 'Dark', 2017, 70523);
         INSERT INTO iptv_sources (id, name, kind, url, enabled) VALUES
            (1, 'A', 'xtream', 'https://a.invalid', 1);
         INSERT INTO vod_movies (id, source_id, stream_id, title, title_norm, year, tmdb_id) VALUES
            (10, 1, 100, 'The Matrix', 'the matrix', 1999, 603),
            (11, 1, 101, 'Amélie', 'amelie', 2001, NULL);
         INSERT INTO vod_series (id, source_id, series_id, title, title_norm, year, tmdb_id, info_at, added_at)
            VALUES (20, 1, 200, 'Dark', 'dark', 2017, 70523, unixepoch(), 1000);
         INSERT INTO vod_episodes (series_pk, ext_id, season_no, episode_no, title) VALUES
            (20, 1, 1, 1, 'Secrets'), (20, 2, 1, 2, 'Lies');",
    )
    .await;
    (dir, db, router)
}

#[tokio::test]
async fn one_entry_per_title_across_library_and_iptv() {
    let (_dir, _db, app) = env().await;
    let (s, e) = send(
        &app,
        "POST",
        "/api/v1/my-list",
        Some(json!({"type": "movie", "vod_id": 10})),
    )
    .await;
    assert_eq!(s, 200, "{e}");
    assert_eq!(e["title"], "The Matrix");
    assert_eq!(e["vod"]["id"], 10);
    assert_eq!(e["library"]["id"], 1, "the same TMDB id in the library");

    // the library copy is the same title: already listed, adding it again is a no-op
    let (_, st) = get(&app, "/api/v1/my-list/status?item_id=1").await;
    assert_eq!(st["in_list"], true);
    let (s, again) = send(&app, "POST", "/api/v1/my-list", Some(json!({"item_id": 1}))).await;
    assert_eq!(s, 200);
    assert_eq!(again["id"], e["id"]);
    let (_, list) = get(&app, "/api/v1/my-list").await;
    assert_eq!(list.as_array().unwrap().len(), 1);

    // a title without a TMDB id: folded title + year
    let (s, a) = send(
        &app,
        "POST",
        "/api/v1/my-list",
        Some(json!({"type": "movie", "vod_id": 11})),
    )
    .await;
    assert_eq!(s, 200);
    assert_eq!(a["vod"]["id"], 11);
    assert!(a.get("library").is_none());

    // removing through the library reference removes the IPTV-added entry
    let (s, _) = send(&app, "DELETE", "/api/v1/my-list?item_id=1", None).await;
    assert_eq!(s, 204);
    let (_, list) = get(&app, "/api/v1/my-list?type=movie").await;
    let titles: Vec<&str> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, ["Amélie"]);
    let (_, st) = get(&app, "/api/v1/my-list/status?type=movie&vod_id=10").await;
    assert_eq!(st["in_list"], false);
}

#[tokio::test]
async fn requestable_titles_and_bad_references() {
    let (_dir, _db, app) = env().await;
    // TMDB isn't configured in tests: the caller's title and year are used
    let (s, e) = send(
        &app,
        "POST",
        "/api/v1/my-list",
        Some(json!({"type": "series", "tmdb_id": 1399, "title": "Game of Thrones", "year": 2011})),
    )
    .await;
    assert_eq!(s, 200, "{e}");
    assert_eq!(e["type"], "series");
    assert_eq!(e["tmdb_id"], 1399);
    assert!(e.get("vod").is_none() && e.get("library").is_none());
    let (_, st) = get(&app, "/api/v1/my-list/status?type=series&tmdb_id=1399").await;
    assert_eq!(st["in_list"], true);
    // TMDB movie and TV ids overlap: kinds never mix
    let (_, st) = get(&app, "/api/v1/my-list/status?type=movie&tmdb_id=1399").await;
    assert_eq!(st["in_list"], false);

    for body in [
        json!({}),
        json!({"vod_id": 10}),
        json!({"type": "movie", "tmdb_id": 5}),
    ] {
        let (s, _) = send(&app, "POST", "/api/v1/my-list", Some(body.clone())).await;
        assert_eq!(s, 400, "{body}");
    }
    let (s, _) = send(
        &app,
        "POST",
        "/api/v1/my-list",
        Some(json!({"type": "movie", "vod_id": 999})),
    )
    .await;
    assert_eq!(s, 404);
}

#[tokio::test]
async fn a_listed_series_flags_new_episodes_until_opened() {
    let (_dir, db, app) = env().await;
    let (s, _) = send(
        &app,
        "POST",
        "/api/v1/my-list",
        Some(json!({"type": "series", "vod_id": 20})),
    )
    .await;
    assert_eq!(s, 200);
    let (_, list) = get(&app, "/api/v1/my-list?type=series").await;
    assert_eq!(list[0]["new_episodes"], false);
    assert_eq!(list[0]["library"]["id"], 2);

    // the provider lists a new episode
    exec(
        &db,
        "INSERT INTO vod_episodes (series_pk, ext_id, season_no, episode_no, title) \
         VALUES (20, 3, 1, 3, 'Past and Present')",
    )
    .await;
    let (_, list) = get(&app, "/api/v1/my-list?type=series").await;
    assert_eq!(list[0]["new_episodes"], true);

    // opening the series page counts as seeing it
    let (s, _) = get(&app, "/api/v1/vod/series/20").await;
    assert_eq!(s, 200);
    let (_, list) = get(&app, "/api/v1/my-list?type=series").await;
    assert_eq!(list[0]["new_episodes"], false);

    // or the provider bumped the series' last_modified after the user last looked
    exec(
        &db,
        "UPDATE vod_series SET added_at = unixepoch() + 60 WHERE id = 20",
    )
    .await;
    let (_, list) = get(&app, "/api/v1/my-list?type=series").await;
    assert_eq!(list[0]["new_episodes"], true);
}

#[tokio::test]
async fn entries_follow_the_title_to_a_new_provider() {
    let (_dir, db, app) = env().await;
    for id in [10, 11] {
        send(
            &app,
            "POST",
            "/api/v1/my-list",
            Some(json!({"type": "movie", "vod_id": id})),
        )
        .await;
    }
    // provider A is replaced by B, which numbers its catalog differently and has no Amélie
    exec(
        &db,
        "DELETE FROM iptv_sources WHERE id = 1;
         INSERT INTO iptv_sources (id, name, kind, url, enabled) VALUES
            (2, 'B', 'xtream', 'https://b.invalid', 1);
         INSERT INTO vod_movies (id, source_id, stream_id, title, title_norm, year, tmdb_id) VALUES
            (30, 2, 9000, 'The Matrix', 'the matrix', 1999, 603);",
    )
    .await;
    let (_, list) = get(&app, "/api/v1/my-list?type=movie").await;
    let list = list.as_array().unwrap();
    assert_eq!(list.len(), 2, "nothing is dropped");
    let matrix = list.iter().find(|e| e["title"] == "The Matrix").unwrap();
    assert_eq!(matrix["vod"]["id"], 30, "re-attached to provider B's row");
    let amelie = list.iter().find(|e| e["title"] == "Amélie").unwrap();
    assert!(amelie.get("vod").is_none(), "kept, without a source");
    // disabled sources and #297 duplicates don't count as having the title
    exec(&db, "UPDATE iptv_sources SET enabled = 0 WHERE id = 2").await;
    let (_, list) = get(&app, "/api/v1/my-list?type=movie").await;
    assert!(
        list.as_array()
            .unwrap()
            .iter()
            .all(|e| e.get("vod").is_none())
    );
}
