//! Home feed (#175): one feed of library and IPTV titles, each title once.

mod common;

use std::time::{Duration, Instant};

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
use sqlx::SqlitePool;
use tower::ServiceExt;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{method, path},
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

async fn get(app: &Router, uri: &str) -> (StatusCode, Value) {
    send(app, "GET", uri, None).await
}

struct Env {
    state: AppState,
    admin: Router,
    db: SqlitePool,
    _dir: tempfile::TempDir,
}

/// Library: The Matrix (TMDB 603, Films), Dark (show, TMDB 70523, two episodes with files),
/// eight dramas (TMDB 501–508) and, in the Hidden library, Secret Film (TMDB 999).
/// IPTV: The Matrix (603), Amélie (no TMDB id), Secret Film (999), six comedies, Dark (70523)
/// and Babylon Berlin (IPTV only, two episodes).
async fn env(tmdb: Option<&MockServer>) -> Env {
    let dir = tempfile::tempdir().unwrap();
    let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
    let cfg = reel_core::Config {
        data_dir: dir.path().join("data"),
        ..Default::default()
    };
    let mut state = AppState::new(db.clone(), cfg);
    if let Some(t) = tmdb {
        state = state.with_tmdb(TmdbClient::with_base_url("k", t.uri()));
    }
    let admin = common::authed(&state, app(state.clone())).await;
    sqlx::raw_sql(
        "INSERT INTO libraries (id, name, kind) VALUES
            (1, 'Films', 'movies'), (2, 'Series', 'shows'), (3, 'Hidden', 'movies');
         INSERT INTO media_items (id, library_id, kind, parent_id, title, year, tmdb_id, rating,
            runtime_s, overview, content_rating, poster, backdrop, season_no, episode_no, added_at) VALUES
            (1, 1, 'movie', NULL, 'The Matrix', 1999, 603, 8.2, 8160, 'A hacker learns the truth.',
             'R', '/m.jpg', '/mb.jpg', NULL, NULL, unixepoch() - 100),
            (2, 2, 'show', NULL, 'Dark', 2017, 70523, 8.4, NULL, 'A missing child.', 'TV-MA',
             '/d.jpg', '/db.jpg', NULL, NULL, unixepoch() - 200),
            (3, 2, 'season', 2, 'Season 1', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1, NULL,
             unixepoch() - 200),
            (4, 2, 'episode', 3, 'Secrets', NULL, NULL, NULL, 3000, NULL, NULL, NULL, NULL, 1, 1,
             unixepoch() - 200),
            (5, 2, 'episode', 3, 'Lies', NULL, NULL, NULL, 3000, NULL, NULL, NULL, NULL, 1, 2,
             unixepoch() - 200),
            (90, 3, 'movie', NULL, 'Secret Film', 2020, 999, 7.0, 6000, NULL, NULL, '/s.jpg', NULL,
             NULL, NULL, unixepoch() - 300);
         INSERT INTO media_files (item_id, path, size, mtime, duration_s) VALUES
            (1, '/m/matrix.mkv', 1, 1, 8160), (4, '/s/d1.mkv', 1, 1, 3000), (5, '/s/d2.mkv', 1, 1, 3000);
         INSERT INTO genres (id, name) VALUES (1, 'Science Fiction'), (2, 'Drama');
         INSERT INTO item_genres VALUES (1, 1), (2, 2), (2, 1);
         INSERT INTO iptv_sources (id, name, kind, url, enabled) VALUES
            (1, 'P', 'xtream', 'https://p.invalid', 1);
         INSERT INTO vod_movies (id, source_id, stream_id, title, title_norm, year, tmdb_id, genres,
            overview, poster, added_at, runtime_s) VALUES
            (10, 1, 100, 'The Matrix', 'the matrix', 1999, 603, 'Sci-Fi', 'Provider text.', 'http://i/m',
             unixepoch() - 5000, 8160),
            (11, 1, 101, 'Amélie', 'amelie', 2001, NULL, 'Comedy, Romance', 'A shy waitress.',
             'http://i/a', unixepoch() - 50, 7200),
            (15, 1, 105, 'Secret Film', 'secret film', 2020, 999, NULL, NULL, 'http://i/s',
             unixepoch() - 6000, 6000);
         INSERT INTO vod_series (id, source_id, series_id, title, title_norm, year, tmdb_id, genres,
            poster, added_at) VALUES
            (20, 1, 200, 'Dark', 'dark', 2017, 70523, 'Drama', 'http://i/d', unixepoch() - 7000),
            (21, 1, 201, 'Babylon Berlin', 'babylon berlin', 2017, NULL, 'Drama, Crime', 'http://i/b',
             unixepoch() - 10);
         INSERT INTO vod_episodes (id, series_pk, ext_id, season_no, episode_no, title, runtime_s) VALUES
            (40, 21, 1, 1, 1, 'Episode 1', 2700), (41, 21, 2, 1, 2, 'Episode 2', 2700);",
    )
    .execute(&db)
    .await
    .unwrap();
    for n in 0..8i64 {
        sqlx::query(
            "INSERT INTO media_items (id, library_id, kind, title, year, tmdb_id, rating, poster, \
             added_at) VALUES (?, 1, 'movie', ?, 2010, ?, ?, '/p.jpg', unixepoch() - 1000 - ?)",
        )
        .bind(30 + n)
        .bind(format!("Drama {n}"))
        .bind(501 + n)
        .bind(6.0 + n as f64 / 4.0)
        .bind(n)
        .execute(&db)
        .await
        .unwrap();
        sqlx::query("INSERT INTO item_genres VALUES (?, 2)")
            .bind(30 + n)
            .execute(&db)
            .await
            .unwrap();
    }
    for n in 0..6i64 {
        sqlx::query(
            "INSERT INTO vod_movies (id, source_id, stream_id, title, title_norm, year, genres, \
             poster, added_at) VALUES (?, 1, ?, ?, ?, 2015, 'comedies', 'http://i/c', unixepoch() - 9000)",
        )
        .bind(60 + n)
        .bind(600 + n)
        .bind(format!("Comedy {n}"))
        .bind(format!("comedy {n}"))
        .execute(&db)
        .await
        .unwrap();
    }
    Env {
        state,
        admin,
        db,
        _dir: dir,
    }
}

/// Every page of a feed.
async fn all_pages(app: &Router, query: &str) -> Vec<Value> {
    let mut pages = vec![];
    let mut cursor: Option<String> = None;
    loop {
        let uri = match &cursor {
            Some(c) => format!("/api/v1/home/feed?{query}&cursor={c}"),
            None => format!("/api/v1/home/feed?{query}"),
        };
        let (s, v) = get(app, &uri).await;
        assert_eq!(s, 200, "{uri}: {v}");
        cursor = v["next"].as_str().map(str::to_string);
        pages.push(v);
        if cursor.is_none() {
            return pages;
        }
    }
}

fn rows(pages: &[Value]) -> Vec<Value> {
    pages
        .iter()
        .flat_map(|p| p["rows"].as_array().unwrap().clone())
        .collect()
}

fn row<'a>(rows: &'a [Value], id: &str) -> Option<&'a Value> {
    rows.iter().find(|r| r["id"] == id)
}

fn titles(pages: &[Value]) -> Vec<Value> {
    let mut out: Vec<Value> = pages
        .iter()
        .flat_map(|p| p["billboard"].as_array().unwrap().clone())
        .collect();
    for r in rows(pages) {
        out.extend(r["items"].as_array().unwrap().clone());
    }
    out
}

fn find(pages: &[Value], title: &str) -> Option<Value> {
    titles(pages).into_iter().find(|t| t["title"] == title)
}

async fn user(e: &Env, name: &str, libraries: Vec<i64>, vod: bool) -> Router {
    e.state
        .auth
        .create_user(NewUser {
            username: name.into(),
            password: "another long password".into(),
            role: Role::User,
            limits: Limits::default(),
            library_ids: libraries,
            all_libraries: false,
        })
        .await
        .unwrap();
    sqlx::query("UPDATE users SET vod_access = ? WHERE username = ?")
        .bind(i64::from(vod))
        .bind(name)
        .execute(&e.db)
        .await
        .unwrap();
    let t = e
        .state
        .auth
        .login(name, "another long password", Default::default())
        .await
        .unwrap()
        .token;
    common::with_token(app(e.state.clone()), &t)
}

#[tokio::test]
async fn library_and_iptv_titles_show_once() {
    let e = env(None).await;
    sqlx::query(
        "INSERT INTO title_artwork (kind, tmdb_id, logo_path, tagline, backdrop_path, fetched_at) \
         VALUES ('movie', 603, '/matrix-logo.png', 'Free your mind.', '/mx.jpg', unixepoch())",
    )
    .execute(&e.db)
    .await
    .unwrap();
    let pages = all_pages(&e.admin, "type=all").await;
    for r in rows(&pages) {
        let keys: Vec<&Value> = r["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| &t["key"])
            .collect();
        let mut dedup = keys.clone();
        dedup.dedup();
        assert_eq!(keys.len(), dedup.len(), "a title twice in {}", r["id"]);
    }
    let matrix = find(&pages, "The Matrix").expect("matrix listed");
    assert_eq!(matrix["key"], "movie:tmdb:603");
    assert_eq!(matrix["source"], "both");
    assert_eq!(
        (matrix["item_id"].clone(), matrix["vod_id"].clone()),
        (json!(1), json!(10))
    );
    assert_eq!(matrix["play"], json!({"source": "library", "id": 1}));
    assert_eq!(
        matrix["alt_play"],
        json!({"source": "iptv", "id": 10, "vod_kind": "movie"})
    );
    assert_eq!(
        matrix["overview"], "A hacker learns the truth.",
        "library text first"
    );
    assert_eq!(
        matrix["genres"],
        json!(["Science Fiction"]),
        "Sci-Fi merged"
    );
    assert_eq!(matrix["runtime_s"], 8160);
    assert_eq!(matrix["content_rating"], "R");
    assert_eq!(matrix["rating"], 8.2);
    assert_eq!(matrix["in_list"], false);
    assert_eq!(
        matrix["badges"],
        json!([{"kind": "new", "label": "Recently added"}, {"kind": "top_rated", "label": "Top rated"}])
    );
    assert!(
        matrix["poster_url"]
            .as_str()
            .unwrap()
            .contains("/api/v1/images/poster/1")
    );
    // artwork (#350): logo art and tagline from title_artwork
    assert!(
        matrix["logo_url"]
            .as_str()
            .unwrap()
            .contains("/images/tmdb/logo?path=%2Fmatrix-logo.png"),
        "{matrix}"
    );
    assert_eq!(matrix["tagline"], "Free your mind.");
    // titles shown without artwork yet are queued for the paced worker
    let wanted: Vec<(String, i64)> = sqlx::query_as(
        "SELECT kind, tmdb_id FROM title_artwork WHERE fetched_at IS NULL ORDER BY tmdb_id",
    )
    .fetch_all(&e.db)
    .await
    .unwrap();
    assert!(wanted.contains(&("series".into(), 70523)), "{wanted:?}");
    assert!(wanted.contains(&("movie".into(), 501)), "{wanted:?}");

    let amelie = find(&pages, "Amélie").unwrap();
    assert_eq!(amelie["source"], "iptv");
    assert!(amelie.get("item_id").is_none());
    assert!(
        amelie["poster_url"]
            .as_str()
            .unwrap()
            .contains("/vod/images/movie_poster/11")
    );
    assert_eq!(
        amelie["play"],
        json!({"source": "iptv", "id": 11, "vod_kind": "movie"})
    );

    let dark = find(&pages, "Dark").unwrap();
    assert_eq!(
        (dark["kind"].clone(), dark["source"].clone()),
        (json!("show"), json!("both"))
    );
    assert_eq!(dark["seasons"], 1);
    assert_eq!(
        dark["play"],
        json!({"source": "library", "id": 4}),
        "first episode"
    );
    assert!(
        dark.get("alt_play").is_none(),
        "no IPTV episodes listed yet"
    );
    assert_eq!(dark["genres"], json!(["Science Fiction", "Drama"]));

    let berlin = find(&pages, "Babylon Berlin").unwrap();
    assert_eq!(
        berlin["play"],
        json!({"source": "iptv", "id": 40, "vod_kind": "episode", "series_id": 21})
    );
    // admins see every library: Secret Film is in Hidden and on IPTV
    assert_eq!(find(&pages, "Secret Film").unwrap()["source"], "both");

    // `GET /home` is unchanged
    let (s, home) = get(&e.admin, "/api/v1/home").await;
    assert_eq!(s, 200);
    assert!(home["continue_watching"].is_array() && home["rows"].is_array());
}

/// #416: an IPTV title shows TMDB's backdrop when one is known; the provider's picture only when
/// it is the only one. Library images stay first.
#[tokio::test]
async fn backdrops_prefer_tmdb_over_the_provider() {
    let e = env(None).await;
    sqlx::raw_sql(
        "INSERT INTO vod_movies (id, source_id, stream_id, title, title_norm, year, tmdb_id, genres,
            poster, backdrop, added_at) VALUES
            (70, 1, 700, 'Heat', 'heat', 1995, 949, 'Crime', 'http://i/h', 'http://i/hb', unixepoch() - 1),
            (71, 1, 701, 'Ronin', 'ronin', 1998, 8195, 'Crime', 'http://i/r', 'http://i/rb', unixepoch() - 2),
            (72, 1, 702, 'Thief', 'thief', 1981, NULL, 'Crime', 'http://i/t', 'http://i/tb', unixepoch() - 3);
         UPDATE vod_movies SET backdrop = 'http://i/mb' WHERE id = 10;
         INSERT INTO vod_tmdb_ratings (kind, tmdb_id, score, details_json, fetched_at) VALUES
            ('movie', 949, 7.9, '{\"backdrop\": \"/heat-details.jpg\"}', unixepoch());
         INSERT INTO title_artwork (kind, tmdb_id, backdrop_path, fetched_at) VALUES
            ('movie', 949, '/heat-art.jpg', unixepoch()),
            ('movie', 8195, '/ronin-art.jpg', unixepoch()),
            ('movie', 603, '/matrix-art.jpg', unixepoch());",
    )
    .execute(&e.db)
    .await
    .unwrap();
    // (the billboard's copy of a title comes first, at its own width, so widths aren't checked here)
    let pages = all_pages(&e.admin, "type=all").await;
    let art = |title: &str| {
        find(&pages, title).unwrap_or_else(|| panic!("{title} listed"))["backdrop_url"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    };
    let heat = art("Heat");
    assert!(
        heat.contains("/images/tmdb/backdrop?path=%2Fheat-details.jpg&w="),
        "{heat}"
    );
    let ronin = art("Ronin");
    assert!(
        ronin.contains("/images/tmdb/backdrop?path=%2Fronin-art.jpg&w="),
        "{ronin}"
    );
    let thief = art("Thief");
    assert!(thief.contains("/vod/images/movie_backdrop/72"), "{thief}");
    // in the library and on IPTV: the library's image
    let matrix = art("The Matrix");
    assert!(matrix.contains("/api/v1/images/backdrop/1?w="), "{matrix}");
}

/// #429: a title whose only backdrop is in `title_artwork` can be featured on the billboard, with
/// that backdrop; without one it can't.
#[tokio::test]
async fn billboard_features_titles_with_only_an_artwork_backdrop() {
    let e = env(None).await;
    sqlx::raw_sql(
        "INSERT INTO vod_movies (id, source_id, stream_id, title, title_norm, year, tmdb_id, genres,
            poster, added_at) VALUES
            (70, 1, 700, 'Heat', 'heat', 1995, 949, 'Crime', 'http://i/h', unixepoch() - 1);
         INSERT INTO title_artwork (kind, tmdb_id, backdrop_path, fetched_at) VALUES
            ('movie', 949, '/heat-art.jpg', unixepoch()),
            ('movie', 501, '/drama0-art.jpg', unixepoch()),
            ('movie', 502, '', unixepoch());",
    )
    .execute(&e.db)
    .await
    .unwrap();
    let (s, first) = get(&e.admin, "/api/v1/home/feed").await;
    assert_eq!(s, 200, "{first}");
    let billboard = first["billboard"].as_array().unwrap();
    let names: Vec<&str> = billboard
        .iter()
        .map(|t| t["title"].as_str().unwrap())
        .collect();
    // the pool is small here, so every candidate is featured
    for (title, path) in [("Heat", "heat-art"), ("Drama 0", "drama0-art")] {
        let t = billboard
            .iter()
            .find(|t| t["title"] == title)
            .unwrap_or_else(|| panic!("{title} featured: {names:?}"));
        let url = t["backdrop_url"].as_str().unwrap();
        assert!(
            url.contains(&format!("/images/tmdb/backdrop?path=%2F{path}.jpg&w=1920")),
            "{url}"
        );
    }
    // a blank artwork path is no backdrop, and titles without one aren't featured
    for title in ["Drama 1", "Drama 2", "Amélie"] {
        assert!(!names.contains(&title), "{title} featured: {names:?}");
    }
}

/// #436: a title whose only picture is the provider's (often a few hundred pixels wide) is never
/// featured; rows still show it. With no other candidate there is no billboard at all.
#[tokio::test]
async fn billboard_never_features_a_provider_only_picture() {
    let e = env(None).await;
    sqlx::raw_sql(
        "INSERT INTO vod_series (id, source_id, series_id, title, title_norm, year, tmdb_id, genres,
            poster, backdrop, rating, added_at) VALUES
            (80, 1, 800, 'Small Picture', 'small picture', 2025, 4242, 'Drama', 'http://i/sp',
             'http://i/spb', 9.5, unixepoch() - 1);
         INSERT INTO vod_movies (id, source_id, stream_id, title, title_norm, year, tmdb_id, genres,
            poster, backdrop, rating, added_at) VALUES
            (81, 1, 801, 'Tiny Backdrop', 'tiny backdrop', 2025, NULL, 'Drama', 'http://i/tb',
             'http://i/tbb', 9.4, unixepoch() - 2),
            (82, 1, 802, 'Blank Details', 'blank details', 2025, 5151, 'Drama', 'http://i/bd',
             'http://i/bdb', 9.3, unixepoch() - 3),
            (83, 1, 803, 'Wide Picture', 'wide picture', 2025, 6161, 'Drama', 'http://i/wp',
             'http://i/wpb', 9.2, unixepoch() - 4);
         INSERT INTO vod_tmdb_ratings (kind, tmdb_id, score, details_json, fetched_at) VALUES
            ('movie', 5151, 9.3, '{\"backdrop\": \" \"}', unixepoch()),
            ('movie', 6161, 9.2, '{\"backdrop\": \"/wide.jpg\"}', unixepoch());",
    )
    .execute(&e.db)
    .await
    .unwrap();
    let provider_only = ["Small Picture", "Tiny Backdrop", "Blank Details"];
    for q in ["type=all", "type=movie", "type=show"] {
        let (s, first) = get(&e.admin, &format!("/api/v1/home/feed?{q}")).await;
        assert_eq!(s, 200, "{first}");
        for t in first["billboard"].as_array().unwrap() {
            assert!(
                !provider_only.contains(&t["title"].as_str().unwrap()),
                "{q}: {} featured",
                t["title"]
            );
            let url = t["backdrop_url"].as_str().unwrap();
            assert!(!url.contains("/vod/images/"), "{q}: {url}");
        }
    }
    // the small pool here features every candidate: TMDB's backdrop qualifies
    let (_, first) = get(&e.admin, "/api/v1/home/feed?type=movie").await;
    let names: Vec<&str> = first["billboard"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["title"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"Wide Picture"), "{names:?}");
    // rows keep the provider's pictures
    let pages = all_pages(&e.admin, "type=all").await;
    let small = rows(&pages)
        .iter()
        .flat_map(|r| r["items"].as_array().unwrap().clone())
        .find(|t| t["title"] == "Small Picture")
        .expect("Small Picture in a row");
    assert!(
        small["backdrop_url"]
            .as_str()
            .unwrap()
            .contains("/vod/images/series_backdrop/80"),
        "{small}"
    );

    // An IPTV-only account where every title has only the provider's picture: no billboard,
    // and the rows are still there.
    sqlx::query("DELETE FROM vod_tmdb_ratings WHERE tmdb_id = 6161")
        .execute(&e.db)
        .await
        .unwrap();
    let iptv = user(&e, "iptv-only", vec![], true).await;
    let (s, first) = get(&iptv, "/api/v1/home/feed").await;
    assert_eq!(s, 200, "{first}");
    assert_eq!(first["billboard"], json!([]), "{}", first["billboard"]);
    assert!(!first["rows"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn rows_and_paging() {
    let e = env(None).await;
    // Matrix in progress (library), Babylon Berlin episode 1 started later (IPTV), Amélie listed
    sqlx::raw_sql(
        "INSERT INTO watch_state (user_id, item_id, position_s, played, last_played_at)
            VALUES (1, 1, 2160, 0, unixepoch() - 60);
         INSERT INTO vod_watch (user_id, kind, item_id, position_s, duration_s, played, last_played_at)
            VALUES (1, 'episode', 40, 700, 2700, 0, unixepoch() - 10);",
    )
    .execute(&e.db)
    .await
    .unwrap();
    let (s, _) = send(
        &e.admin,
        "POST",
        "/api/v1/my-list",
        Some(json!({"type": "movie", "vod_id": 11})),
    )
    .await;
    assert_eq!(s, 200);

    let (s, first) = get(&e.admin, "/api/v1/home/feed").await;
    assert_eq!(s, 200, "{first}");
    let ids: Vec<&str> = first["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["continue", "my-list", "new", "genre-drama"]);
    // tiles (#351): only New on Reel has enough titles in this small catalog
    assert_eq!(
        first["tiles"],
        json!([{"slug": "new", "label": "New on Reel", "style": "two"}])
    );
    let billboard = first["billboard"].as_array().unwrap();
    assert!(!billboard.is_empty() && billboard.len() <= 5);
    for t in billboard {
        assert!(
            t["backdrop_url"].as_str().unwrap().contains("w=1920"),
            "{t}"
        );
        assert_ne!(t["title"], "The Matrix", "started titles aren't featured");
    }

    let cont = &first["rows"][0]["items"];
    assert_eq!(cont[0]["title"], "Babylon Berlin", "newest activity first");
    assert_eq!(
        cont[0]["play"],
        json!({"source": "iptv", "id": 40, "vod_kind": "episode", "series_id": 21,
               "position_s": 700.0, "season_no": 1, "episode_no": 1, "episode_title": "Episode 1"})
    );
    assert_eq!(cont[0]["remaining_s"], 2000);
    assert_eq!(cont[1]["title"], "The Matrix");
    assert_eq!(cont[1]["play"]["position_s"], 2160.0);
    assert_eq!(cont[1]["remaining_s"], 6000);
    assert!((cont[1]["progress"].as_f64().unwrap() - 2160.0 / 8160.0).abs() < 1e-6);

    let list = &first["rows"][1];
    assert_eq!(list["items"][0]["title"], "Amélie");
    assert_eq!(list["items"][0]["in_list"], true);
    assert_eq!(
        first["rows"][2]["see_all"],
        json!({"to": "category", "slug": "new"})
    );
    assert_eq!(first["rows"][3]["title"], "Drama");
    assert_eq!(
        first["rows"][3]["see_all"],
        json!({"to": "category", "slug": "drama"})
    );

    // the rest is paged
    assert_eq!(first["next"], "4");
    let (s, second) = get(&e.admin, "/api/v1/home/feed?cursor=4").await;
    assert_eq!(s, 200);
    assert_eq!(second["billboard"], json!([]));
    assert_eq!(
        second["rows"][0]["id"], "genre-comedy",
        "'comedies' is Comedy"
    );
    assert_eq!(second["rows"][0]["items"].as_array().unwrap().len(), 7);
    assert!(second.get("next").is_none());
    // a progress anywhere else follows the title
    let matrix = find(std::slice::from_ref(&first), "The Matrix").unwrap();
    assert_eq!(matrix["play"]["position_s"], 2160.0);

    assert_eq!(get(&e.admin, "/api/v1/home/feed?cursor=x").await.0, 400);
    assert_eq!(get(&e.admin, "/api/v1/home/feed?type=music").await.0, 400);
}

#[tokio::test]
async fn type_filter() {
    let e = env(None).await;
    for (q, kind) in [("type=movie", "movie"), ("type=show", "show")] {
        let pages = all_pages(&e.admin, q).await;
        let all = titles(&pages);
        assert!(!all.is_empty(), "{q}");
        assert!(all.iter().all(|t| t["kind"] == kind), "{q}");
    }
}

#[tokio::test]
async fn cached_per_user_and_dropped_on_changes() {
    let e = env(None).await;
    let first = all_pages(&e.admin, "type=all").await;
    assert!(row(&rows(&first), "my-list").is_none());
    // A change made behind the API's back waits for the 60 s cache…
    sqlx::query(
        "INSERT INTO watchlist (user_id, kind, tmdb_id, title, title_norm, year) \
         VALUES (1, 'series', 70523, 'Dark', 'dark', 2017)",
    )
    .execute(&e.db)
    .await
    .unwrap();
    let cached = all_pages(&e.admin, "type=all").await;
    assert!(
        row(&rows(&cached), "my-list").is_none(),
        "served from the cache"
    );
    // …a My List change through the API shows at once (and the direct row comes along).
    let (s, _) = send(
        &e.admin,
        "POST",
        "/api/v1/my-list",
        Some(json!({"item_id": 1})),
    )
    .await;
    assert_eq!(s, 200);
    let after = all_pages(&e.admin, "type=all").await;
    let after = rows(&after);
    let list = row(&after, "my-list").expect("My List row");
    let names: Vec<&str> = list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["title"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["The Matrix", "Dark"]);

    // watch state: marking a started film played takes it out of Continue watching
    sqlx::query(
        "INSERT INTO watch_state (user_id, item_id, position_s, played, last_played_at) \
         VALUES (1, 1, 100, 0, unixepoch())",
    )
    .execute(&e.db)
    .await
    .unwrap();
    let (s, _) = send(&e.admin, "DELETE", "/api/v1/my-list?item_id=1", None).await;
    assert_eq!(s, 204);
    let started = all_pages(&e.admin, "type=all").await;
    assert_eq!(
        row(&rows(&started), "continue").unwrap()["items"][0]["title"],
        "The Matrix"
    );
    assert_eq!(
        send(&e.admin, "POST", "/api/v1/items/1/played", None)
            .await
            .0,
        204
    );
    let done = all_pages(&e.admin, "type=all").await;
    assert!(row(&rows(&done), "continue").is_none());
}

#[tokio::test]
async fn restricted_users_see_only_their_libraries_and_iptv_access() {
    let e = env(None).await;
    // no Hidden library, no VOD access
    let kim = user(&e, "kim", vec![1, 2], false).await;
    let pages = all_pages(&kim, "type=all").await;
    let all = titles(&pages);
    assert!(!all.is_empty());
    for t in &all {
        assert_eq!(t["source"], "library", "{t}");
        assert!(
            t.get("vod_id").is_none() && t.get("alt_play").is_none(),
            "{t}"
        );
    }
    assert!(find(&pages, "Secret Film").is_none());
    assert!(find(&pages, "Amélie").is_none());
    // the same libraries with VOD access: Secret Film comes from IPTV only
    let lee = user(&e, "lee", vec![1, 2], true).await;
    let pages = all_pages(&lee, "type=all").await;
    let secret = find(&pages, "Secret Film").expect("IPTV copy");
    assert_eq!(secret["source"], "iptv");
    assert!(secret.get("item_id").is_none());
    assert_eq!(find(&pages, "The Matrix").unwrap()["source"], "both");
    // another user's progress and list don't leak
    sqlx::query(
        "INSERT INTO watch_state (user_id, item_id, position_s, played, last_played_at) \
         VALUES (1, 1, 100, 0, unixepoch())",
    )
    .execute(&e.db)
    .await
    .unwrap();
    e.state.feed.invalidate(1);
    let (_, admin_list) = send(
        &e.admin,
        "POST",
        "/api/v1/my-list",
        Some(json!({"item_id": 1})),
    )
    .await;
    assert_eq!(admin_list["title"], "The Matrix");
    let pages = all_pages(&lee, "type=all").await;
    assert!(row(&rows(&pages), "continue").is_none());
    assert!(row(&rows(&pages), "my-list").is_none());
    assert_eq!(get(&app(e.state.clone()), "/api/v1/home/feed").await.0, 401);
}

#[tokio::test]
async fn because_you_watched_uses_cached_recommendations() {
    let tmdb = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/movie/603/recommendations"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "page": 1,
            "results": [{"id": 501}, {"id": 999999}, {"id": 502}, {"id": 503}, {"id": 504},
                        {"id": 603}]
        })))
        .expect(1)
        .mount(&tmdb)
        .await;
    let e = env(Some(&tmdb)).await;
    assert_eq!(
        send(&e.admin, "POST", "/api/v1/items/1/played", None)
            .await
            .0,
        204
    );
    // The first feed doesn't wait for TMDB; it warms the cache in the background.
    let started = Instant::now();
    let first = all_pages(&e.admin, "type=all").await;
    assert!(row(&rows(&first), "because-movie:tmdb:603").is_none());
    let mut found = None;
    while started.elapsed() < Duration::from_secs(5) {
        tokio::time::sleep(Duration::from_millis(20)).await;
        e.state.feed.invalidate(1);
        let pages = all_pages(&e.admin, "type=all").await;
        if let Some(r) = row(&rows(&pages), "because-movie:tmdb:603") {
            found = Some(r.clone());
            break;
        }
    }
    let r = found.expect("Because you watched row");
    assert_eq!(r["title"], "Because you watched The Matrix");
    let names: Vec<&str> = r["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["title"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        ["Drama 0", "Drama 1", "Drama 2", "Drama 3"],
        "catalog titles only, not the seed"
    );
    assert!(
        r["items"][0]["badges"]
            .as_array()
            .unwrap()
            .contains(&json!({"kind": "because", "label": "Because you watched The Matrix"})),
        "{}",
        r["items"][0]
    );
}

#[tokio::test]
async fn feed_is_gzipped() {
    let e = env(None).await;
    let res = e
        .admin
        .clone()
        .oneshot(
            Request::get("/api/v1/home/feed")
                .header(header::ACCEPT_ENCODING, "gzip")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()[header::CONTENT_ENCODING], "gzip");
    // other JSON stays as it was
    let res = e
        .admin
        .clone()
        .oneshot(
            Request::get("/api/v1/home")
                .header(header::ACCEPT_ENCODING, "gzip")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(res.headers().get(header::CONTENT_ENCODING).is_none());
}

/// Science fiction: 7 library films (genre "Science Fiction", 1970s–2020s, 95 min) and 9 IPTV
/// films tagged "Sci-Fi", six of them also "Action"; 12 IPTV westerns (rated 8.5, 200 votes).
async fn seed_categories(e: &Env) {
    for n in 0..7i64 {
        sqlx::query(
            "INSERT INTO media_items (id, library_id, kind, title, year, rating, runtime_s, poster, \
             added_at) VALUES (?, 1, 'movie', ?, ?, 7.0, 5700, '/p.jpg', unixepoch() - 86400 * 90)",
        )
        .bind(100 + n)
        .bind(format!("Space {n}"))
        .bind(1975 + n * 8)
        .execute(&e.db)
        .await
        .unwrap();
        sqlx::query("INSERT INTO item_genres VALUES (?, 1)")
            .bind(100 + n)
            .execute(&e.db)
            .await
            .unwrap();
    }
    for n in 0..9i64 {
        sqlx::query(
            "INSERT INTO vod_movies (id, source_id, stream_id, title, title_norm, year, genres, \
             poster, rating, added_at) VALUES (?, 1, ?, ?, ?, 2001, ?, 'http://i/x', 6.5, \
             unixepoch() - 86400 * 90)",
        )
        .bind(300 + n)
        .bind(3000 + n)
        .bind(format!("Orbit {n}"))
        .bind(format!("orbit {n}"))
        .bind(if n < 6 { "Sci-Fi, Action" } else { "Sci-Fi" })
        .execute(&e.db)
        .await
        .unwrap();
    }
    for n in 0..12i64 {
        sqlx::query(
            "INSERT INTO vod_movies (id, source_id, stream_id, title, title_norm, year, genres, \
             poster, rating, added_at, tmdb_id) VALUES (?, 1, ?, ?, ?, 1960, 'Western', 'http://i/w', \
             8.5, unixepoch() - 86400 * 90, ?)",
        )
        .bind(400 + n)
        .bind(4000 + n)
        .bind(format!("Dust {n}"))
        .bind(format!("dust {n}"))
        .bind(7000 + n)
        .execute(&e.db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO vod_tmdb_ratings (kind, tmdb_id, score, vote_count, fetched_at) \
             VALUES ('movie', ?, 8.5, 200, unixepoch())",
        )
        .bind(7000 + n)
        .execute(&e.db)
        .await
        .unwrap();
    }
}

fn slugs(v: &Value) -> Vec<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|t| t["slug"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn category_tiles_merge_genres_and_follow_what_you_watch() {
    let e = env(None).await;
    seed_categories(&e).await;
    let (s, tiles) = get(&e.admin, "/api/v1/categories").await;
    assert_eq!(s, 200, "{tiles}");
    // Science Fiction: 7 + 9 + The Matrix + Dark; Western 12; the collections after the first three genres
    assert_eq!(
        slugs(&tiles),
        [
            "science-fiction",
            "western",
            "quick-watch",
            "top-rated",
            "new"
        ]
    );
    assert_eq!(
        tiles[0],
        json!({"slug": "science-fiction", "label": "Science Fiction", "style": "italic"})
    );
    // the feed carries the same tiles
    let (_, feed) = get(&e.admin, "/api/v1/home/feed").await;
    assert_eq!(feed["tiles"], tiles);
    // watching a western puts westerns first
    sqlx::query(
        "INSERT INTO vod_watch (user_id, kind, item_id, position_s, played, last_played_at) \
         VALUES (1, 'movie', 400, 0, 1, unixepoch())",
    )
    .execute(&e.db)
    .await
    .unwrap();
    e.state.feed.invalidate(1);
    let (_, tiles) = get(&e.admin, "/api/v1/categories").await;
    assert_eq!(slugs(&tiles)[..2], ["western", "science-fiction"]);
    // shows only: no genre has enough series
    let (_, tiles) = get(&e.admin, "/api/v1/categories?type=show").await;
    assert!(!slugs(&tiles).contains(&"science-fiction".to_string()));
}

#[tokio::test]
async fn category_rows_have_6_to_20_titles_and_repeat_a_title_at_most_twice() {
    let e = env(None).await;
    seed_categories(&e).await;
    let mut rows_seen: Vec<Value> = vec![];
    let mut cursor: Option<String> = None;
    loop {
        let uri = match &cursor {
            Some(c) => format!("/api/v1/categories/science-fiction/rows?cursor={c}"),
            None => "/api/v1/categories/science-fiction/rows".into(),
        };
        let (s, page) = get(&e.admin, &uri).await;
        assert_eq!(s, 200, "{page}");
        assert_eq!(page["label"], "Science Fiction");
        assert_eq!(page["style"], "italic");
        rows_seen.extend(page["rows"].as_array().unwrap().clone());
        cursor = page["next"].as_str().map(str::to_string);
        if cursor.is_none() {
            break;
        }
    }
    let ids: Vec<&str> = rows_seen
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids[..2], ["films", "pair-action"], "{ids:?}");
    assert_eq!(rows_seen[0]["title"], "Sci-fi films");
    assert_eq!(rows_seen[1]["title"], "Sci-fi action");
    assert!(
        ids.contains(&"new")
            || ids.contains(&"top-rated")
            || ids.iter().any(|i| i.starts_with("decade-"))
    );
    let mut count: std::collections::HashMap<String, usize> = Default::default();
    for r in &rows_seen {
        assert_eq!(r["kind"], "category");
        let n = r["items"].as_array().unwrap().len();
        assert!((6..=20).contains(&n), "{}: {n} titles", r["id"]);
        for t in r["items"].as_array().unwrap() {
            *count.entry(t["key"].to_string()).or_default() += 1;
        }
    }
    assert!(count.values().all(|n| *n <= 2), "{count:?}");
    // library and IPTV titles together, merged by name
    let films = rows_seen[0]["items"].as_array().unwrap();
    assert!(films.iter().any(|t| t["source"] == "library"));
    assert!(films.iter().any(|t| t["source"] == "iptv"));

    // collections and unknown slugs
    let (s, quick) = get(&e.admin, "/api/v1/categories/quick-watch/rows").await;
    assert_eq!(s, 200, "{quick}");
    for r in quick["rows"].as_array().unwrap() {
        for t in r["items"].as_array().unwrap() {
            assert_eq!(t["kind"], "movie");
            assert!(t["runtime_s"].as_i64().unwrap() <= 6000, "{t}");
        }
    }
    let (s, top) = get(&e.admin, "/api/v1/categories/top-rated/rows").await;
    assert_eq!(s, 200);
    assert!(
        top["rows"][0]["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["rating"].as_f64().unwrap() >= 8.0)
    );
    assert_eq!(get(&e.admin, "/api/v1/categories/nope/rows").await.0, 404);
    assert_eq!(
        get(&e.admin, "/api/v1/categories/western/rows?cursor=x")
            .await
            .0,
        400
    );
}

#[tokio::test]
async fn categories_respect_restricted_users() {
    let e = env(None).await;
    seed_categories(&e).await;
    let kim = user(&e, "kim", vec![1, 2], false).await;
    let (s, tiles) = get(&kim, "/api/v1/categories").await;
    assert_eq!(s, 200);
    // IPTV westerns and sci-fi are out: no genre has 12 library titles
    assert!(
        !slugs(&tiles)
            .iter()
            .any(|s| s == "western" || s == "science-fiction")
    );
    let (s, page) = get(&kim, "/api/v1/categories/science-fiction/rows").await;
    assert_eq!(s, 200, "{page}");
    for r in page["rows"].as_array().unwrap() {
        for t in r["items"].as_array().unwrap() {
            assert_eq!(t["source"], "library", "{t}");
        }
    }
    assert_eq!(get(&kim, "/api/v1/categories/western/rows").await.0, 404);
    assert_eq!(
        get(&app(e.state.clone()), "/api/v1/categories").await.0,
        401
    );
}

async fn viewers(e: &Env, n: i64) {
    for id in 2..2 + n {
        sqlx::query("INSERT INTO users (id, username, password_hash) VALUES (?, ?, '!')")
            .bind(id)
            .bind(format!("viewer{id}"))
            .execute(&e.db)
            .await
            .unwrap();
    }
}

fn badge_labels(t: &Value) -> Vec<String> {
    t["badges"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["label"].as_str().unwrap().to_string())
        .collect()
}

fn top10(pages: &[Value]) -> Vec<String> {
    row(&rows(pages), "top10")
        .map(|r| {
            r["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| t["title"].as_str().unwrap().to_string())
                .collect()
        })
        .unwrap_or_default()
}

#[tokio::test]
async fn top_10_ranks_this_weeks_viewers_then_fills_from_trending() {
    let tmdb = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/trending/movie/week"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "page": 1, "results": [{"id": 504}, {"id": 603}, {"id": 424242}, {"id": 505}]
        })))
        .expect(1)
        .mount(&tmdb)
        .await;
    Mock::given(method("GET"))
        .and(path("/trending/tv/week"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"page": 1, "results": []})))
        .expect(1)
        .mount(&tmdb)
        .await;
    let e = env(Some(&tmdb)).await;
    viewers(&e, 3).await;
    // This week: The Matrix 3 viewers; Dark 2 viewers / 3 plays (episodes); Drama 0 2 viewers / 2
    // plays; Amélie (IPTV) 1 viewer. Drama 1: 4 viewers, but 8 days ago.
    sqlx::raw_sql(
        "INSERT INTO watch_state (user_id, item_id, position_s, played, last_played_at) VALUES
            (1, 1, 0, 1, unixepoch() - 3600), (2, 1, 100, 0, unixepoch()), (3, 1, 0, 1, unixepoch()),
            (2, 4, 0, 1, unixepoch()), (2, 5, 0, 1, unixepoch()), (3, 4, 0, 1, unixepoch()),
            (2, 30, 0, 1, unixepoch()), (3, 30, 0, 1, unixepoch()),
            (1, 31, 0, 1, unixepoch() - 8 * 86400), (2, 31, 0, 1, unixepoch() - 8 * 86400),
            (3, 31, 0, 1, unixepoch() - 8 * 86400), (4, 31, 0, 1, unixepoch() - 8 * 86400);
         INSERT INTO vod_watch (user_id, kind, item_id, position_s, played, last_played_at)
            VALUES (4, 'movie', 11, 0, 1, unixepoch());",
    )
    .execute(&e.db)
    .await
    .unwrap();
    let first = all_pages(&e.admin, "type=all").await;
    assert_eq!(top10(&first), ["The Matrix", "Dark", "Drama 0", "Amélie"]);
    assert_eq!(
        row(&rows(&first), "top10").unwrap()["title"],
        "Top 10 on Reel this week"
    );
    // Trending was fetched in the background: it fills the list on a later feed.
    let mut filled = vec![];
    for _ in 0..100 {
        tokio::time::sleep(Duration::from_millis(20)).await;
        e.state.feed.invalidate(1);
        filled = top10(&all_pages(&e.admin, "type=all").await);
        if filled.len() > 4 {
            break;
        }
    }
    assert_eq!(
        filled,
        [
            "The Matrix",
            "Dark",
            "Drama 0",
            "Amélie",
            "Drama 3",
            "Drama 4"
        ]
    );
    // per kind, with the rank badge wherever the title appears
    let movies = all_pages(&e.admin, "type=movie").await;
    assert_eq!(
        top10(&movies),
        ["The Matrix", "Drama 0", "Amélie", "Drama 3", "Drama 4"]
    );
    assert_eq!(
        row(&rows(&movies), "top10").unwrap()["title"],
        "Top 10 movies on Reel this week"
    );
    let shows = all_pages(&e.admin, "type=show").await;
    assert!(top10(&shows).is_empty(), "one show is too few for a row");
    let all = all_pages(&e.admin, "type=all").await;
    assert_eq!(
        badge_labels(&find(&all, "Drama 0").unwrap())[0],
        "#2 in Movies"
    );
    assert_eq!(badge_labels(&find(&all, "Dark").unwrap())[0], "#1 in Shows");
    assert_eq!(
        badge_labels(&find(&all, "The Matrix").unwrap()),
        ["#1 in Movies", "Recently added", "Top rated"],
        "three at most"
    );
    // a restricted user ranks only what they can see
    let kim = user(&e, "kim", vec![1, 2], false).await;
    let pages = all_pages(&kim, "type=movie").await;
    assert!(!top10(&pages).contains(&"Amélie".to_string()));
}

#[tokio::test]
async fn rating_and_new_episode_badges() {
    let e = env(None).await;
    sqlx::raw_sql(
        "UPDATE media_items SET added_at = unixepoch() - 60 * 86400, rating = 7.86 WHERE id = 37;
         UPDATE media_items SET added_at = unixepoch() - 30 * 86400 WHERE id IN (2, 3, 4, 5);
         INSERT INTO media_items (id, library_id, kind, parent_id, title, season_no, episode_no, added_at)
            VALUES (6, 2, 'episode', 3, 'Truths', 1, 3, unixepoch() - 3600);
         INSERT INTO media_files (item_id, path, size, mtime, duration_s)
            VALUES (6, '/s/d3.mkv', 1, 1, 3000);
         UPDATE vod_movies SET rating = 6.0, added_at = unixepoch() - 60 * 86400 WHERE id = 60;
         -- Babylon Berlin: watched a week ago, the provider changed it yesterday
         INSERT INTO vod_watch (user_id, kind, item_id, position_s, played, last_played_at)
            VALUES (1, 'episode', 40, 0, 1, unixepoch() - 7 * 86400);
         UPDATE vod_series SET added_at = unixepoch() - 86400 WHERE id = 21;",
    )
    .execute(&e.db)
    .await
    .unwrap();
    let pages = all_pages(&e.admin, "type=all").await;
    assert_eq!(
        badge_labels(&find(&pages, "Drama 7").unwrap()),
        ["★ 7.9 on TMDB"]
    );
    assert_eq!(
        badge_labels(&find(&pages, "Comedy 0").unwrap()),
        ["★ 6.0"],
        "provider score"
    );
    assert_eq!(
        badge_labels(&find(&pages, "Dark").unwrap()),
        ["Top rated", "New episodes"],
        "an episode added after the show"
    );
    let berlin = badge_labels(&find(&pages, "Babylon Berlin").unwrap());
    assert!(berlin.contains(&"New episodes".to_string()), "{berlin:?}");
    // watching the new episode clears it
    sqlx::query(
        "INSERT INTO watch_state (user_id, item_id, position_s, played, last_played_at) \
         VALUES (1, 6, 0, 1, unixepoch())",
    )
    .execute(&e.db)
    .await
    .unwrap();
    e.state.feed.invalidate(1);
    let pages = all_pages(&e.admin, "type=all").await;
    assert!(!badge_labels(&find(&pages, "Dark").unwrap()).contains(&"New episodes".to_string()));
}

// ───────────────────────── source filter (#434) ─────────────────────────

fn sources_of(pages: &[Value]) -> Vec<String> {
    titles(pages)
        .iter()
        .map(|t| t["source"].as_str().unwrap().to_string())
        .collect()
}

/// `source=library` keeps titles with a library copy and shows and plays that copy; `source=iptv`
/// the IPTV copy. A title in both appears under both; `all` is unchanged.
#[tokio::test]
async fn source_filter_keeps_one_source_and_plays_its_copy() {
    let e = env(None).await;
    // A TMDB backdrop lets the IPTV copy of Dark (the only IPTV show with one) on the billboard.
    sqlx::query(
        "INSERT INTO title_artwork (kind, tmdb_id, backdrop_path, fetched_at) \
         VALUES ('series', 70523, '/dark.jpg', unixepoch())",
    )
    .execute(&e.db)
    .await
    .unwrap();
    for ty in ["all", "movie", "show"] {
        // library: every title is a library copy, without the IPTV one
        let lib = all_pages(&e.admin, &format!("type={ty}&source=library")).await;
        assert!(!titles(&lib).is_empty(), "{ty}");
        for t in titles(&lib) {
            assert_eq!(t["source"], "library", "{ty}: {t}");
            assert!(
                t.get("vod_id").is_none() && t.get("alt_play").is_none(),
                "{t}"
            );
            if let Some(p) = t.get("play") {
                assert_eq!(p["source"], "library", "{t}");
            }
        }
        // iptv: every title is an IPTV copy, without the library one
        let iptv = all_pages(&e.admin, &format!("type={ty}&source=iptv")).await;
        assert!(!titles(&iptv).is_empty(), "{ty}");
        for t in titles(&iptv) {
            assert_eq!(t["source"], "iptv", "{ty}: {t}");
            assert!(
                t.get("item_id").is_none() && t.get("alt_play").is_none(),
                "{t}"
            );
            if let Some(p) = t.get("play") {
                assert_eq!(p["source"], "iptv", "{t}");
            }
        }
    }
    let lib = all_pages(&e.admin, "type=movie&source=library").await;
    let iptv = all_pages(&e.admin, "type=movie&source=iptv").await;
    // The Matrix is in both: the library copy here…
    let m = find(&lib, "The Matrix").expect("library Matrix");
    assert_eq!(m["play"], json!({"source": "library", "id": 1}));
    assert!(
        m["poster_url"]
            .as_str()
            .unwrap()
            .contains("/api/v1/images/poster/1")
    );
    assert_eq!(m["overview"], "A hacker learns the truth.");
    // …and the IPTV copy there, with the provider's poster and text
    let m = find(&iptv, "The Matrix").expect("IPTV Matrix");
    assert_eq!(
        m["play"],
        json!({"source": "iptv", "id": 10, "vod_kind": "movie"})
    );
    assert!(
        m["poster_url"]
            .as_str()
            .unwrap()
            .contains("/vod/images/movie_poster/10")
    );
    assert_eq!(m["overview"], "Provider text.");
    assert!(
        m.get("content_rating").is_none(),
        "the library's rating stays out"
    );
    // one source's titles only
    assert!(find(&lib, "Amélie").is_none() && find(&lib, "Drama 7").is_some());
    assert!(find(&iptv, "Drama 7").is_none() && find(&iptv, "Amélie").is_some());
    // all: unchanged
    let all = all_pages(&e.admin, "type=movie&source=all").await;
    assert_eq!(find(&all, "The Matrix").unwrap()["source"], "both");
    assert_eq!(
        all,
        all_pages(&e.admin, "type=movie").await,
        "all is the default"
    );
    // a show in both, IPTV side: no IPTV episode listed yet, so no play target
    let shows = all_pages(&e.admin, "type=show&source=iptv").await;
    let dark = find(&shows, "Dark").expect("IPTV Dark");
    assert_eq!(
        (dark["vod_id"].clone(), dark.get("play")),
        (json!(20), None)
    );

    // anything else is a 400, on every endpoint
    for uri in [
        "/api/v1/home/feed?source=both",
        "/api/v1/categories?source=Library",
        "/api/v1/categories/drama/rows?source=vod",
    ] {
        assert_eq!(get(&e.admin, uri).await.0, 400, "{uri}");
    }
}

/// Continue watching follows the source: a title started on both plays the chosen source's copy,
/// and progress on the other source doesn't count.
#[tokio::test]
async fn source_filter_continue_watching() {
    let e = env(None).await;
    // The Matrix: started in the library (newest) and on IPTV (older)
    sqlx::raw_sql(
        "INSERT INTO watch_state (user_id, item_id, position_s, played, last_played_at)            VALUES (1, 1, 100, 0, unixepoch() - 10);
         INSERT INTO vod_watch (user_id, kind, item_id, position_s, duration_s, played, last_played_at)            VALUES (1, 'movie', 10, 900, 8160, 0, unixepoch() - 1000),
                  (1, 'movie', 11, 600, 7200, 0, unixepoch() - 2000);",
    )
    .execute(&e.db)
    .await
    .unwrap();
    let names = |pages: &[Value]| -> Vec<String> {
        row(&rows(pages), "continue")
            .map(|r| {
                r["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|t| t["title"].as_str().unwrap().to_string())
                    .collect()
            })
            .unwrap_or_default()
    };
    let all = all_pages(&e.admin, "type=movie").await;
    assert_eq!(names(&all), ["The Matrix", "Amélie"]);
    let first = |pages: &[Value]| row(&rows(pages), "continue").unwrap()["items"][0].clone();
    assert_eq!(first(&all)["play"]["source"], "library", "newest progress");

    let lib = all_pages(&e.admin, "type=movie&source=library").await;
    assert_eq!(names(&lib), ["The Matrix"]);
    assert_eq!(
        first(&lib)["play"],
        json!({"source": "library", "id": 1, "position_s": 100.0})
    );

    let iptv = all_pages(&e.admin, "type=movie&source=iptv").await;
    assert_eq!(names(&iptv), ["The Matrix", "Amélie"]);
    assert_eq!(
        first(&iptv)["play"],
        json!({"source": "iptv", "id": 10, "vod_kind": "movie", "position_s": 900.0})
    );
    // the billboard never features a title the user started, whatever the source
    for pages in [&lib, &iptv] {
        assert!(
            pages[0]["billboard"]
                .as_array()
                .unwrap()
                .iter()
                .all(|t| t["title"] != "The Matrix")
        );
    }
}

/// Continue watching names the episode it resumes and carries its synopsis (#456): the library
/// item's, the IPTV provider's, else TMDB's cached episode.
#[tokio::test]
async fn continue_watching_episode_details() {
    let e = env(None).await;
    sqlx::raw_sql(
        "UPDATE media_items SET overview = 'Jonas finds a door.' WHERE id = 4;
         UPDATE vod_episodes SET overview = 'Gereon arrives.' WHERE id = 40;
         INSERT INTO vod_episodes (id, series_pk, ext_id, season_no, episode_no, title, runtime_s)
            VALUES (42, 20, 3, 1, 1, 'Dark S01E01', 3000);
         INSERT INTO tmdb_episodes (tmdb_id, season_no, episode_no, name, overview)
            VALUES (70523, 1, 1, 'Secrets', 'A boy goes missing.');
         INSERT INTO watch_state (user_id, item_id, position_s, played, last_played_at)
            VALUES (1, 4, 600, 0, unixepoch() - 10);
         INSERT INTO vod_watch (user_id, kind, item_id, position_s, duration_s, played, last_played_at)
            VALUES (1, 'episode', 40, 300, 2700, 0, unixepoch() - 20),
                   (1, 'episode', 42, 300, 3000, 0, unixepoch() - 30);",
    )
    .execute(&e.db)
    .await
    .unwrap();
    let items = |pages: &[Value]| -> Vec<Value> {
        row(&rows(pages), "continue").unwrap()["items"]
            .as_array()
            .unwrap()
            .clone()
    };

    let lib = items(&all_pages(&e.admin, "type=show&source=library").await);
    assert_eq!(lib[0]["title"], "Dark");
    assert_eq!(lib[0]["play"]["episode_title"], "Secrets");
    assert_eq!(lib[0]["play"]["episode_overview"], "Jonas finds a door.");

    let iptv = items(&all_pages(&e.admin, "type=show&source=iptv").await);
    let by = |name: &str| iptv.iter().find(|t| t["title"] == name).unwrap()["play"].clone();
    let babylon = by("Babylon Berlin");
    assert_eq!(babylon["episode_title"], "Episode 1");
    assert_eq!(babylon["episode_overview"], "Gereon arrives.");
    // a file-style provider title and no provider synopsis: TMDB's cached episode
    let dark = by("Dark");
    assert_eq!(dark["episode_title"], "Secrets");
    assert_eq!(dark["episode_overview"], "A boy goes missing.");

    // a film has neither
    let films = all_pages(&e.admin, "type=movie").await;
    assert!(row(&rows(&films), "continue").is_none());
}

/// Tiles count the filtered titles (12 for a genre tile), and category pages keep to the source.
#[tokio::test]
async fn source_filter_categories() {
    let e = env(None).await;
    seed_categories(&e).await;
    // Science Fiction: 18 titles in all, 9 with a library copy, 11 with an IPTV copy
    let (s, all) = get(&e.admin, "/api/v1/categories?type=all").await;
    assert_eq!(s, 200);
    assert!(slugs(&all).contains(&"science-fiction".to_string()));
    let (_, lib) = get(&e.admin, "/api/v1/categories?source=library").await;
    let (_, iptv) = get(&e.admin, "/api/v1/categories?source=iptv").await;
    assert!(
        !slugs(&lib).contains(&"science-fiction".to_string()),
        "{lib}"
    );
    assert!(
        !slugs(&iptv).contains(&"science-fiction".to_string()),
        "{iptv}"
    );
    // westerns are IPTV only
    assert!(!slugs(&lib).contains(&"western".to_string()));
    assert!(slugs(&iptv).contains(&"western".to_string()));
    // the feed's tiles are the same
    let (_, feed) = get(&e.admin, "/api/v1/home/feed?source=iptv").await;
    assert_eq!(feed["tiles"], iptv);

    for (src, want) in [("library", "library"), ("iptv", "iptv")] {
        let (s, page) = get(
            &e.admin,
            &format!("/api/v1/categories/science-fiction/rows?source={src}"),
        )
        .await;
        assert_eq!(s, 200, "{page}");
        let items: Vec<&Value> = page["rows"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|r| r["items"].as_array().unwrap())
            .collect();
        assert!(!items.is_empty(), "{src}");
        assert!(items.iter().all(|t| t["source"] == want), "{src}: {page}");
    }
    // a category with nothing from the source is an empty page, not an error…
    let (s, page) = get(&e.admin, "/api/v1/categories/western/rows?source=library").await;
    assert_eq!(s, 200, "{page}");
    assert_eq!(page["label"], "Western");
    assert_eq!(page["rows"], json!([]));
    assert!(page.get("next").is_none());
    // …but one the user can't see at all stays a 404
    let kim = user(&e, "kim", vec![1, 2], false).await;
    assert_eq!(
        get(&kim, "/api/v1/categories/western/rows?source=library")
            .await
            .0,
        404
    );
}

/// A user with one source asking for the other gets nothing, not an error.
#[tokio::test]
async fn source_filter_for_users_with_one_source() {
    let e = env(None).await;
    seed_categories(&e).await;
    let empty = |pages: &[Value]| pages.len() == 1 && titles(pages).is_empty();
    // libraries, no IPTV access
    let kim = user(&e, "kim", vec![1, 2], false).await;
    let iptv = all_pages(&kim, "type=all&source=iptv").await;
    assert!(empty(&iptv), "{iptv:?}");
    assert_eq!(iptv[0]["tiles"], json!([]));
    assert_eq!(
        get(&kim, "/api/v1/categories?source=iptv").await.1,
        json!([])
    );
    let (s, page) = get(&kim, "/api/v1/categories/science-fiction/rows?source=iptv").await;
    assert_eq!((s, page["rows"].clone()), (StatusCode::OK, json!([])));
    // library: what they had before
    assert_eq!(
        all_pages(&kim, "type=all&source=library").await,
        all_pages(&kim, "type=all").await
    );
    // IPTV, no libraries
    let ivy = user(&e, "ivy", vec![], true).await;
    let lib = all_pages(&ivy, "type=all&source=library").await;
    assert!(empty(&lib), "{lib:?}");
    assert_eq!(
        get(&ivy, "/api/v1/categories?source=library").await.1,
        json!([])
    );
    let iptv = all_pages(&ivy, "type=all&source=iptv").await;
    assert!(sources_of(&iptv).iter().all(|s| s == "iptv"));
    assert!(find(&iptv, "The Matrix").is_some());
    assert!(find(&iptv, "Drama 3").is_none());
}

/// Budget check against a large catalog (the ticket: first page under 300 ms and 60 KB gzipped
/// on the server). Run with
/// `cargo test --release -p reel-api --test feed -- --ignored --nocapture large_catalog`.
#[tokio::test]
#[ignore]
async fn large_catalog_budget() {
    use std::io::Write;
    let e = env(None).await;
    let started = Instant::now();
    let mut tx = e.db.begin().await.unwrap();
    let genres = [
        "Drama",
        "Comedy",
        "Action",
        "Thriller",
        "Horror",
        "Romance",
        "Sci-Fi",
        "Crime",
        "Documentary",
        "Animation",
        "Family",
        "Fantasy",
    ];
    for n in 0..60_000i64 {
        let g = format!(
            "{}, {}",
            genres[(n % 12) as usize],
            genres[((n / 12) % 12) as usize]
        );
        sqlx::query(
            "INSERT INTO vod_movies (id, source_id, stream_id, title, title_norm, year, tmdb_id, \
             genres, overview, poster, backdrop, rating, added_at, runtime_s) \
             VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, 'http://i/p', 'http://i/b', ?, unixepoch() - ?, 6000)",
        )
        .bind(100_000 + n)
        .bind(100_000 + n)
        .bind(format!("Provider Movie {n}"))
        .bind(format!("provider movie {n}"))
        .bind(1950 + n % 75)
        .bind((n % 3 != 0).then_some(1_000_000 + n))
        .bind(g)
        .bind("A long provider synopsis that goes on for a while. ".repeat(8))
        .bind((n % 90) as f64 / 10.0)
        .bind(n * 60)
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    for n in 0..15_000i64 {
        sqlx::query(
            "INSERT INTO vod_series (id, source_id, series_id, title, title_norm, year, genres, \
             poster, rating, added_at) VALUES (?, 1, ?, ?, ?, 2010, ?, 'http://i/p', 7.5, unixepoch() - ?)",
        )
        .bind(200_000 + n)
        .bind(200_000 + n)
        .bind(format!("Provider Show {n}"))
        .bind(format!("provider show {n}"))
        .bind(genres[(n % 12) as usize])
        .bind(n * 90)
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    for n in 0..3_000i64 {
        sqlx::query(
            "INSERT INTO media_items (id, library_id, kind, title, year, tmdb_id, rating, poster, \
             backdrop, overview, added_at) VALUES (?, 1, 'movie', ?, 2000, ?, 7.0, '/p', '/b', ?, unixepoch() - ?)",
        )
        .bind(10_000 + n)
        .bind(format!("Library Movie {n}"))
        .bind(1_000_000 + n * 3 + 1)
        .bind("Library synopsis. ".repeat(20))
        .bind(n * 300)
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    tx.commit().await.unwrap();
    println!("seeded in {:?}", started.elapsed());

    let gz = |v: &[u8]| {
        let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(v).unwrap();
        enc.finish().unwrap().len()
    };
    for (label, uri) in [
        ("feed, cold", "/api/v1/home/feed?type=all"),
        ("feed, warm catalog", "/api/v1/home/feed?type=movie"),
        ("feed, cached", "/api/v1/home/feed?type=movie"),
        ("categories", "/api/v1/categories?type=show"),
        ("drama rows", "/api/v1/categories/drama/rows"),
        (
            "drama rows, page 2",
            "/api/v1/categories/drama/rows?cursor=4",
        ),
        ("new rows", "/api/v1/categories/new/rows"),
    ] {
        let t = Instant::now();
        let res = e
            .admin
            .clone()
            .oneshot(Request::get(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let body = res.into_body().collect().await.unwrap().to_bytes();
        let ms = t.elapsed().as_millis();
        let v: Value = serde_json::from_slice(&body).unwrap();
        println!(
            "{label}: {ms} ms, {} KB raw, {} KB gzip, {} rows",
            body.len() / 1024,
            gz(&body) / 1024,
            v["rows"].as_array().map_or(0, Vec::len)
        );
        assert!(gz(&body) < 60 * 1024);
    }
}

/// Mounts TMDB's lists for The Matrix (603): recommendations, then similar.
async fn matrix_lists(tmdb: &MockServer) {
    let results = |ids: &[i64]| json!({"page": 1, "results": ids.iter().map(|id| json!({"id": id})).collect::<Vec<_>>()});
    Mock::given(method("GET"))
        .and(path("/movie/603/recommendations"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(results(&[501, 999999, 502, 503, 603, 504])),
        )
        .expect(1)
        .mount(tmdb)
        .await;
    Mock::given(method("GET"))
        .and(path("/movie/603/similar"))
        .respond_with(ResponseTemplate::new(200).set_body_json(results(&[502, 505, 506, 999])))
        .expect(1)
        .mount(tmdb)
        .await;
}

/// `GET /titles/similar?{query}` once the lists are cached: the titles' names, `+Name` for a
/// title offered for request.
async fn similar_names(app: &Router, query: &str) -> Vec<String> {
    let started = Instant::now();
    loop {
        let (s, v) = get(app, &format!("/api/v1/titles/similar?{query}")).await;
        assert_eq!(s, 200, "{query}: {v}");
        if v["pending"] == false {
            return v["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| match (t.get("title"), t.get("discover")) {
                    (Some(t), None) => t["title"].as_str().unwrap().to_string(),
                    (None, Some(d)) => format!("+{}", d["title"].as_str().unwrap()),
                    _ => panic!("one of title / discover: {t}"),
                })
                .collect();
        }
        assert!(v["items"].as_array().unwrap().is_empty(), "{v}");
        assert!(started.elapsed() < Duration::from_secs(5), "still pending");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn more_like_this_maps_cached_tmdb_lists_to_the_catalog() {
    let tmdb = MockServer::start().await;
    matrix_lists(&tmdb).await;
    let e = env(Some(&tmdb)).await;
    // The first answer doesn't wait for TMDB: nothing yet, and the lists warm in the background.
    let (s, first) = get(&e.admin, "/api/v1/titles/similar?item_id=1").await;
    assert_eq!(s, 200);
    assert_eq!(first, json!({"items": [], "pending": true}));
    let all = [
        "Drama 0",
        "Drama 1",
        "Drama 2",
        "Drama 3",
        "Drama 4",
        "Drama 5",
        "Secret Film",
    ];
    // Recommendations first, then similar; each once, never the title itself or unknown ids.
    assert_eq!(similar_names(&e.admin, "item_id=1").await, all);
    // The IPTV copy and the TMDB id (Discover) give the same row, from the cache (`expect(1)`).
    assert_eq!(
        similar_names(&e.admin, "vod_kind=movie&vod_id=10").await,
        all
    );
    assert_eq!(similar_names(&e.admin, "kind=movie&tmdb_id=603").await, all);
    // The same cards as the Home rows.
    let (_, v) = get(&e.admin, "/api/v1/titles/similar?item_id=1").await;
    let secret = &v["items"][6]["title"];
    assert_eq!(secret["source"], "both");
    assert_eq!(secret["item_id"], 90);
    assert_eq!(secret["vod_id"], 15);
    assert!(secret["play"].is_object(), "{secret}");
}

#[tokio::test]
async fn more_like_this_respects_restricted_users() {
    let tmdb = MockServer::start().await;
    matrix_lists(&tmdb).await;
    let e = env(Some(&tmdb)).await;
    let dramas: Vec<String> = (0..6).map(|n| format!("Drama {n}")).collect();
    // no Hidden library, no VOD access: no Secret Film
    let kim = user(&e, "kim", vec![1, 2], false).await;
    assert_eq!(similar_names(&kim, "item_id=1").await, dramas);
    assert_eq!(
        get(&kim, "/api/v1/titles/similar?vod_kind=movie&vod_id=10")
            .await
            .0,
        404,
        "an IPTV title without VOD access"
    );
    // VOD access: Secret Film from IPTV
    let lee = user(&e, "lee", vec![1, 2], true).await;
    let (_, v) = get(&lee, "/api/v1/titles/similar?item_id=1").await;
    let secret = &v["items"][6]["title"];
    assert_eq!(secret["title"], "Secret Film");
    assert_eq!(secret["source"], "iptv");
    assert!(secret.get("item_id").is_none(), "{secret}");
    // Only the Series library: The Matrix is out of reach, and fewer than six matches show nothing.
    let ana = user(&e, "ana", vec![2], false).await;
    assert_eq!(get(&ana, "/api/v1/titles/similar?item_id=1").await.0, 404);
    assert!(
        similar_names(&ana, "kind=movie&tmdb_id=603")
            .await
            .is_empty()
    );
}

#[tokio::test]
async fn more_like_this_needs_six_matches_and_one_title() {
    let tmdb = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/tv/70523/recommendations"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            json!({"page": 1, "results": [{"id": 501}, {"id": 502}, {"id": 70523}]}),
        ))
        .mount(&tmdb)
        .await;
    Mock::given(method("GET"))
        .and(path("/tv/70523/similar"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"page": 1, "results": []})))
        .mount(&tmdb)
        .await;
    let e = env(Some(&tmdb)).await;
    // Dark: TMDB's movie ids don't match shows, and fewer than six titles show no row.
    assert!(similar_names(&e.admin, "item_id=2").await.is_empty());
    // A title without a TMDB id has no row, and nothing waits.
    let (s, v) = get(&e.admin, "/api/v1/titles/similar?vod_kind=movie&vod_id=11").await;
    assert_eq!(
        (s, v),
        (StatusCode::OK, json!({"items": [], "pending": false}))
    );
    for bad in [
        "",
        "item_id=1&vod_kind=movie&vod_id=10",
        "vod_id=10",
        "vod_kind=film&vod_id=10",
        "tmdb_id=603",
    ] {
        let (s, _) = get(&e.admin, &format!("/api/v1/titles/similar?{bad}")).await;
        assert_eq!(s, 400, "{bad}");
    }
    assert_eq!(
        get(&e.admin, "/api/v1/titles/similar?item_id=4242").await.0,
        404
    );
}

#[tokio::test]
async fn more_like_this_offers_missing_titles_to_users_who_may_request() {
    let tmdb = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/movie/501/recommendations"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"page": 1, "results": [
            {"id": 777, "title": "Not Here", "release_date": "2019-05-01", "poster_path": "/n.jpg"},
            {"id": 502}, {"id": 503},
            {"id": 778, "title": "No Poster"},
            {"id": 504}, {"id": 501}, {"id": 505}, {"id": 506}
        ]})))
        .mount(&tmdb)
        .await;
    Mock::given(method("GET"))
        .and(path("/movie/501/similar"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            json!({"page": 1, "results": [{"id": 777, "title": "Not Here", "poster_path": "/n.jpg"}]}),
        ))
        .mount(&tmdb)
        .await;
    let e = env(Some(&tmdb)).await;
    // TMDB's order; the missing title once, and only with a poster; never the title itself.
    let want = [
        "+Not Here",
        "Drama 1",
        "Drama 2",
        "Drama 3",
        "Drama 4",
        "Drama 5",
    ];
    assert_eq!(similar_names(&e.admin, "item_id=30").await, want);
    let (_, v) = get(&e.admin, "/api/v1/titles/similar?item_id=30").await;
    let card = &v["items"][0]["discover"];
    assert_eq!(card["tmdb_id"], 777);
    assert_eq!(card["media_type"], "movie");
    assert_eq!(card["year"], 2019);
    assert_eq!(card["status"], "none");
    assert!(
        card["poster_url"].as_str().unwrap().contains("n.jpg"),
        "{card}"
    );
    // An account that may not request gets only what it can play: five titles, so no row.
    let kim = user(&e, "kim", vec![1, 2], false).await;
    assert_eq!(similar_names(&kim, "item_id=30").await, want);
    sqlx::query("UPDATE users SET can_request = 0 WHERE username = 'kim'")
        .execute(&e.db)
        .await
        .unwrap();
    let kim = common::with_token(
        app(e.state.clone()),
        &e.state
            .auth
            .login("kim", "another long password", Default::default())
            .await
            .unwrap()
            .token,
    );
    assert!(similar_names(&kim, "item_id=30").await.is_empty());
}
