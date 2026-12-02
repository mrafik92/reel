//! "Report a problem" (#144): permissions, dedup, rate limit, Arr replacement with mocked
//! Radarr/Sonarr, audit log, fix match.
mod common;

use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode, header},
};
use http_body_util::BodyExt;
use reel_api::{AppState, app};
use reel_auth::{Limits, NewUser, Role};
use reel_metadata::TmdbClient;
use serde_json::{Value, json};
use tower::ServiceExt;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{body_partial_json, method, path, query_param},
};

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

struct Env {
    state: AppState,
    admin: Router,
    user: Router,
    _dir: tempfile::TempDir,
}

async fn env(tmdb: &MockServer) -> Env {
    let dir = tempfile::tempdir().unwrap();
    let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
    let cfg = reel_core::Config {
        data_dir: dir.path().join("data"),
        ..Default::default()
    };
    let state = AppState::new(db, cfg).with_tmdb(TmdbClient::with_base_url("k", tmdb.uri()));
    let admin = common::authed(&state, app(state.clone())).await;
    for sql in [
        "INSERT INTO libraries (id, name, kind) VALUES (1, 'Movies', 'movies'), (2, 'Shows', 'shows')",
        "INSERT INTO media_items (id, library_id, kind, title, year, tmdb_id) VALUES (1, 1, 'movie', 'The Odyssey', 2026, 603)",
        "INSERT INTO media_files (id, item_id, path, size, mtime) VALUES (10, 1, '/m/The Odyssey (2026).mkv', 1, 1)",
        "INSERT INTO media_items (id, library_id, kind, title, tmdb_id) VALUES (20, 2, 'show', 'Severance', 95396)",
        "INSERT INTO media_items (id, library_id, kind, parent_id, title, season_no) VALUES (21, 2, 'season', 20, 'Season 1', 1)",
        "INSERT INTO media_items (id, library_id, kind, parent_id, title, season_no, episode_no) VALUES (22, 2, 'episode', 21, 'Good News About Hell', 1, 1)",
        "INSERT INTO media_files (id, item_id, path, size, mtime) VALUES (30, 22, '/tv/Severance/S01E01.mkv', 1, 1)",
    ] {
        sqlx::query(sql).execute(&state.db).await.unwrap();
    }
    state
        .auth
        .create_user(NewUser {
            username: "zed".into(),
            password: "another long password".into(),
            role: Role::User,
            limits: Limits::default(),
            library_ids: vec![1, 2],
            all_libraries: false,
        })
        .await
        .unwrap();
    let t = state
        .auth
        .login("zed", "another long password", Default::default())
        .await
        .unwrap()
        .token;
    let user = common::with_token(app(state.clone()), &t);
    Env {
        state,
        admin,
        user,
        _dir: dir,
    }
}

async fn add_arr(app: &Router, kind: &str, url: &str) {
    let (s, v) = send(
        app,
        "POST",
        "/api/v1/admin/arr-servers",
        Some(json!({"kind": kind, "name": if kind == "radarr" { "Radarr" } else { "Sonarr" },
                    "url": url, "api_key": "supersecretkey", "default_profile": 4, "default_root": "/data"})),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
}

/// Radarr for TMDB 603: one grab (11) imported as file 21. `times` = replacements expected.
async fn mock_radarr(s: &MockServer, times: u64) {
    Mock::given(method("GET"))
        .and(path("/api/v3/system/status"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"appName":"Radarr"})))
        .mount(s)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/v3/movie"))
        .and(query_param("tmdbId", "603"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            json!([{"id": 7, "title": "The Odyssey", "tmdbId": 603, "monitored": true, "hasFile": true}]),
        ))
        .mount(s)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/v3/history/movie"))
        .and(query_param("movieId", "7"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([
            {"id": 11, "eventType": "grabbed", "downloadId": "ABC", "sourceTitle": "The.Odyssey.2026.CAM"},
            {"id": 12, "eventType": "downloadFolderImported", "downloadId": "ABC"},
            {"id": 13, "eventType": "grabbed", "downloadId": "OLD"}
        ])))
        .mount(s)
        .await;
    Mock::given(method("POST"))
        .and(path("/api/v3/history/failed/11"))
        .respond_with(ResponseTemplate::new(200))
        .expect(times)
        .mount(s)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/v3/moviefile"))
        .and(query_param("movieId", "7"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([{"id": 21}])))
        .mount(s)
        .await;
    Mock::given(method("DELETE"))
        .and(path("/api/v3/moviefile/21"))
        .respond_with(ResponseTemplate::new(200))
        .expect(times)
        .mount(s)
        .await;
    Mock::given(method("POST"))
        .and(path("/api/v3/command"))
        .and(body_partial_json(json!({"name": "MoviesSearch", "movieIds": [7]})))
        .respond_with(ResponseTemplate::new(201).set_body_json(
            json!({"id": 99, "name": "MoviesSearch", "status": "queued", "body": {"movieIds": [7]}}),
        ))
        .expect(times)
        .mount(s)
        .await;
}

async fn audit_actions(app: &Router) -> Vec<String> {
    let (s, v) = send(app, "GET", "/api/v1/admin/audit?limit=100", None).await;
    assert_eq!(s, 200, "{v}");
    v.as_array()
        .unwrap()
        .iter()
        .map(|e| e["action"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn user_report_waits_for_admin_then_replaces_through_radarr() {
    let tmdb = MockServer::start().await;
    let radarr = MockServer::start().await;
    mock_radarr(&radarr, 1).await;
    let e = env(&tmdb).await;
    add_arr(&e.admin, "radarr", &radarr.uri()).await;

    // A regular user only files the report: nothing is deleted yet.
    let (s, v) = send(
        &e.user,
        "POST",
        "/api/v1/items/1/reports",
        Some(json!({"reason": "broken", "message": "stops at 20 minutes"})),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    assert_eq!(v["duplicate"], false);
    assert_eq!(v["report"]["status"], "open");
    assert_eq!(v["report"]["item_title"], "The Odyssey (2026)");
    assert_eq!(v["report"]["mine"], true);
    let id = v["report"]["id"].as_i64().unwrap();

    // Same title and reason again: the open report comes back, no second row.
    let (s, v) = send(
        &e.user,
        "POST",
        "/api/v1/items/1/reports",
        Some(json!({"reason": "broken"})),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["duplicate"], true);
    assert_eq!(v["report"]["id"], id);

    // Users can't approve.
    let (s, _) = send(
        &e.user,
        "POST",
        &format!("/api/v1/admin/reports/{id}/replace"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // The admin sees it with its outcome, approves, and the Arr steps run once each.
    let (s, v) = send(&e.admin, "GET", "/api/v1/admin/reports?status=open", None).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v.as_array().unwrap().len(), 1);
    assert_eq!(v[0]["username"], "zed");
    assert_eq!(v[0]["message"], "stops at 20 minutes");
    let (s, v) = send(
        &e.admin,
        "POST",
        &format!("/api/v1/admin/reports/{id}/replace"),
        None,
    )
    .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["status"], "replacing");
    assert_eq!(
        v["outcome"],
        "Release blocklisted, file deleted, new search started in Radarr."
    );
    let rid = v["request_id"].as_i64().expect("replacement request");
    let (status, arr_item, owner): (String, Option<i64>, String) = sqlx::query_as(
        "SELECT r.status, r.arr_item_id, u.username FROM requests r JOIN users u ON u.id = r.user_id WHERE r.id = ?",
    )
    .bind(rid)
    .fetch_one(&e.state.db)
    .await
    .unwrap();
    assert_eq!((status.as_str(), arr_item), ("searching", Some(7)));
    assert_eq!(owner, "zed", "the reporter follows the replacement");
    let actions = audit_actions(&e.admin).await;
    for a in [
        "report_create",
        "report_approve",
        "arr_blocklist",
        "arr_file_delete",
        "arr_search",
    ] {
        assert!(
            actions.iter().any(|x| x == a),
            "{a} missing from {actions:?}"
        );
    }

    // The title page shows the replacement; other users don't see the reporter's words.
    let (_, v) = send(&e.admin, "GET", "/api/v1/items/1/reports", None).await;
    assert_eq!(v[0]["status"], "replacing");
    let (s, _) = send(
        &e.admin,
        "POST",
        &format!("/api/v1/admin/reports/{id}/replace"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::CONFLICT, "already handled");

    // The Arr removes the old file and imports a new one on the same item: resolved.
    sqlx::query("DELETE FROM media_files WHERE id = 10")
        .execute(&e.state.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO media_files (id, item_id, path, size, mtime) VALUES (11, 1, '/m/The Odyssey (2026) WEB.mkv', 1, 2)")
        .execute(&e.state.db)
        .await
        .unwrap();
    let (_, v) = send(&e.user, "GET", "/api/v1/items/1/reports", None).await;
    assert_eq!(v, json!([]), "resolved reports drop off the title page");
    let (_, v) = send(&e.admin, "GET", "/api/v1/admin/reports", None).await;
    assert_eq!(v[0]["status"], "resolved");
}

#[tokio::test]
async fn admin_report_replaces_at_once_and_subtitles_only_notify() {
    let tmdb = MockServer::start().await;
    let radarr = MockServer::start().await;
    mock_radarr(&radarr, 1).await;
    let e = env(&tmdb).await;
    add_arr(&e.admin, "radarr", &radarr.uri()).await;

    let (s, v) = send(
        &e.admin,
        "POST",
        "/api/v1/items/1/reports",
        Some(json!({"reason": "wrong_file", "message": "a different film"})),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    assert_eq!(v["report"]["status"], "replacing", "{v}");

    // Subtitles: recorded for the admin; no Arr call (the mocks above expect exactly one run).
    let (s, v) = send(
        &e.admin,
        "POST",
        "/api/v1/items/1/reports",
        Some(json!({"reason": "subtitles", "language": "Arabic"})),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    assert_eq!(v["report"]["status"], "open");
    assert_eq!(v["report"]["language"], "Arabic");

    // "Other" needs words; shows and seasons can't be reported.
    let (s, _) = send(
        &e.user,
        "POST",
        "/api/v1/items/1/reports",
        Some(json!({"reason": "other"})),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = send(
        &e.user,
        "POST",
        "/api/v1/items/20/reports",
        Some(json!({"reason": "broken"})),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn reports_are_rate_limited_per_user() {
    let tmdb = MockServer::start().await;
    let e = env(&tmdb).await;
    let zed: i64 = sqlx::query_scalar("SELECT id FROM users WHERE username = 'zed'")
        .fetch_one(&e.state.db)
        .await
        .unwrap();
    for _ in 0..reel_api::reports::REPORTS_PER_DAY {
        sqlx::query("INSERT INTO item_reports (user_id, item_id, item_title, item_kind, reason, status) VALUES (?, 1, 'x', 'movie', 'other', 'dismissed')")
            .bind(zed)
            .execute(&e.state.db)
            .await
            .unwrap();
    }
    let (s, v) = send(
        &e.user,
        "POST",
        "/api/v1/items/22/reports",
        Some(json!({"reason": "broken"})),
    )
    .await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS, "{v}");
    // Admins aren't limited.
    let (s, v) = send(
        &e.admin,
        "POST",
        "/api/v1/items/22/reports",
        Some(json!({"reason": "subtitles"})),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
}

#[tokio::test]
async fn episode_from_a_season_pack_keeps_the_pack() {
    let tmdb = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/tv/95396"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            json!({"id": 95396, "name": "Severance", "external_ids": {"tvdb_id": 371980}}),
        ))
        .mount(&tmdb)
        .await;
    let sonarr = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v3/system/status"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"appName":"Sonarr"})))
        .mount(&sonarr)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/v3/series"))
        .and(query_param("tvdbId", "371980"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!([{"id": 5, "tvdbId": 371980, "title": "Severance"}])),
        )
        .mount(&sonarr)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/v3/episode"))
        .and(query_param("seriesId", "5"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([
            {"id": 501, "seriesId": 5, "seasonNumber": 1, "episodeNumber": 1, "episodeFileId": 901, "hasFile": true},
            {"id": 502, "seriesId": 5, "seasonNumber": 1, "episodeNumber": 2, "episodeFileId": 902, "hasFile": true}
        ])))
        .mount(&sonarr)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/v3/history/series"))
        .and(query_param("seriesId", "5"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([
            {"id": 1, "eventType": "grabbed", "downloadId": "PACK", "episodeId": 501, "data": {"fullSeason": "True"}},
            {"id": 2, "eventType": "grabbed", "downloadId": "PACK", "episodeId": 502, "data": {"fullSeason": "True"}},
            {"id": 3, "eventType": "downloadFolderImported", "downloadId": "PACK", "episodeId": 501}
        ])))
        .mount(&sonarr)
        .await;
    Mock::given(method("POST"))
        .and(path("/api/v3/history/failed/1"))
        .respond_with(ResponseTemplate::new(200))
        .expect(0)
        .mount(&sonarr)
        .await;
    Mock::given(method("DELETE"))
        .and(path("/api/v3/episodefile/901"))
        .respond_with(ResponseTemplate::new(200))
        .expect(1)
        .mount(&sonarr)
        .await;
    Mock::given(method("DELETE"))
        .and(path("/api/v3/episodefile/902"))
        .respond_with(ResponseTemplate::new(200))
        .expect(0)
        .mount(&sonarr)
        .await;
    Mock::given(method("POST"))
        .and(path("/api/v3/command"))
        .and(body_partial_json(
            json!({"name": "EpisodeSearch", "episodeIds": [501]}),
        ))
        .respond_with(
            ResponseTemplate::new(201)
                .set_body_json(json!({"id": 7, "name": "EpisodeSearch", "status": "queued"})),
        )
        .expect(1)
        .mount(&sonarr)
        .await;
    let e = env(&tmdb).await;
    add_arr(&e.admin, "sonarr", &sonarr.uri()).await;

    let (s, v) = send(
        &e.admin,
        "POST",
        "/api/v1/items/22/reports",
        Some(json!({"reason": "broken"})),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let r = &v["report"];
    assert_eq!(r["status"], "replacing", "{v}");
    assert_eq!(r["item_title"], "Severance · S01E01 · Good News About Hell");
    let outcome = r["outcome"].as_str().unwrap();
    assert!(
        outcome.starts_with("Release not blocklisted, file deleted"),
        "{outcome}"
    );
    assert!(outcome.contains("season pack"), "{outcome}");
    let seasons: Option<String> =
        sqlx::query_scalar("SELECT seasons_json FROM requests WHERE id = ?")
            .bind(r["request_id"].as_i64().unwrap())
            .fetch_one(&e.state.db)
            .await
            .unwrap();
    assert_eq!(seasons.as_deref(), Some("[1]"));
}

#[tokio::test]
async fn arr_failure_is_recorded_on_the_report() {
    let tmdb = MockServer::start().await;
    let radarr = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v3/system/status"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"appName":"Radarr"})))
        .mount(&radarr)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/v3/movie"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!([])))
        .mount(&radarr)
        .await;
    let e = env(&tmdb).await;
    add_arr(&e.admin, "radarr", &radarr.uri()).await;
    let (s, v) = send(
        &e.admin,
        "POST",
        "/api/v1/items/1/reports",
        Some(json!({"reason": "broken"})),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_GATEWAY, "{v}");
    let (_, v) = send(&e.admin, "GET", "/api/v1/admin/reports", None).await;
    assert_eq!(v[0]["status"], "failed");
    assert!(
        v[0]["outcome"].as_str().unwrap().contains("not found"),
        "{v}"
    );
    // Closing it is an admin action.
    let id = v[0]["id"].as_i64().unwrap();
    let (s, v) = send(
        &e.admin,
        "POST",
        &format!("/api/v1/admin/reports/{id}/close"),
        Some(json!({"status": "dismissed", "note": "Fine on a second look."})),
    )
    .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["status"], "dismissed");
    assert!(
        audit_actions(&e.admin)
            .await
            .iter()
            .any(|a| a == "report_dismiss")
    );
}

#[tokio::test]
async fn fix_match_changes_tmdb_without_touching_files() {
    let tmdb = MockServer::start().await;
    let e = env(&tmdb).await;
    let (s, v) = send(
        &e.user,
        "POST",
        "/api/v1/items/22/reports",
        Some(json!({"reason": "wrong_match"})),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let (s, _) = send(
        &e.user,
        "POST",
        "/api/v1/admin/items/22/match",
        Some(json!({"tmdb_id": 1})),
    )
    .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // An episode's match is its show's.
    let (s, v) = send(
        &e.admin,
        "POST",
        "/api/v1/admin/items/22/match",
        Some(json!({"tmdb_id": 1399})),
    )
    .await;
    assert_eq!(s, StatusCode::NO_CONTENT, "{v}");
    let tmdb_id: i64 = sqlx::query_scalar("SELECT tmdb_id FROM media_items WHERE id = 20")
        .fetch_one(&e.state.db)
        .await
        .unwrap();
    assert_eq!(tmdb_id, 1399);
    let files: i64 = sqlx::query_scalar("SELECT count(*) FROM media_files")
        .fetch_one(&e.state.db)
        .await
        .unwrap();
    assert_eq!(files, 2);
    let (_, v) = send(&e.admin, "GET", "/api/v1/admin/reports", None).await;
    assert_eq!(v[0]["status"], "resolved");
    assert!(
        audit_actions(&e.admin)
            .await
            .iter()
            .any(|a| a == "item_fix_match")
    );
}
