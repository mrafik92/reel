//! Replacing the IPTV provider keeps watch history and favourites (#140).
//!
//! Provider A is imported and used, then replaced by provider B, whose catalog has the same
//! titles and channels under different stream ids (and spellings), plus gaps.

use std::collections::HashMap;

use axum::{Router, extract::Query, http::header, response::IntoResponse, routing::get};
use reel_iptv::{dedup, ingest::Ingest, portable, store};
use serde_json::json;
use sqlx::SqlitePool;

fn panel_a(action: &str) -> serde_json::Value {
    match action {
        "get_live_categories" => json!([{"category_id":"1","category_name":"News"}]),
        "get_live_streams" => json!([
            {"num":1,"name":"BBC One HD","stream_id":11,"epg_channel_id":"bbc1.uk","category_id":"1"},
            {"num":2,"name":"Al Jazeera","stream_id":12,"epg_channel_id":"","category_id":"1"},
            {"num":3,"name":"Local TV","stream_id":13,"epg_channel_id":"","category_id":"1"}
        ]),
        "get_vod_categories" => json!([{"category_id":"10","category_name":"Films"}]),
        "get_vod_streams" => json!([
            {"name":"The Matrix (1999)","stream_id":100,"tmdb":"603","category_id":"10","container_extension":"mkv"},
            {"name":"Amélie (2001)","stream_id":101,"category_id":"10","container_extension":"mp4"},
            {"name":"Only On A (2010)","stream_id":102,"category_id":"10","container_extension":"mp4"}
        ]),
        "get_series_categories" => json!([{"category_id":"20","category_name":"Shows"}]),
        "get_series" => {
            json!([{"series_id":200,"name":"Dark (2017)","tmdb":"70523","category_id":"20"}])
        }
        "get_series_info" => json!({"info":{"name":"Dark"},"episodes":{"1":[
            {"id":"300","episode_num":1,"title":"Secrets","container_extension":"mkv","season":1,"info":{}},
            {"id":"301","episode_num":2,"title":"Lies","container_extension":"mkv","season":1,"info":{}}
        ]}}),
        _ => {
            json!({"user_info":{"auth":1,"status":"Active","max_connections":"1","active_cons":"0"},
                    "server_info":{"url":"x"}})
        }
    }
}

/// Same titles, new ids: TMDB on The Matrix, Amélie without accent or TMDB, Dark renumbered,
/// BBC by tvg-id under another name, Al Jazeera by name only. No "Only On A", no "Local TV".
fn panel_b(action: &str) -> serde_json::Value {
    match action {
        "get_live_streams" => json!([
            {"num":7,"name":"UK: BBC 1","stream_id":9011,"epg_channel_id":"bbc1.uk","category_id":"1"},
            {"num":8,"name":"AL JAZEERA HD","stream_id":9012,"epg_channel_id":"","category_id":"1"}
        ]),
        "get_vod_streams" => json!([
            {"name":"Matrix","stream_id":7000,"tmdb":"603","category_id":"10","container_extension":"mkv"},
            {"name":"Amelie (2001)","stream_id":7001,"category_id":"10","container_extension":"mp4"}
        ]),
        "get_series" => json!([{"series_id":8800,"name":"Dark","tmdb":"70523","category_id":"20"}]),
        "get_series_info" => json!({"info":{"name":"Dark"},"episodes":{"1":[
            {"id":"9300","episode_num":1,"title":"Secrets","container_extension":"mkv","season":1,"info":{}},
            {"id":"9301","episode_num":2,"title":"Lies","container_extension":"mkv","season":1,"info":{}}
        ]}}),
        other => panel_a(other),
    }
}

async fn serve(panel: fn(&str) -> serde_json::Value) -> String {
    let app = Router::new().route(
        "/player_api.php",
        get(move |Query(q): Query<HashMap<String, String>>| async move {
            let body = panel(q.get("action").map(String::as_str).unwrap_or(""));
            (
                [(header::CONTENT_TYPE, "application/json")],
                body.to_string(),
            )
                .into_response()
        }),
    );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    format!("http://{addr}")
}

async fn add_source(pool: &SqlitePool, name: &str, url: &str) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO iptv_sources (name, kind, url, username, password) \
         VALUES (?, 'xtream', ?, 'u', 'pw') RETURNING id",
    )
    .bind(name)
    .bind(url)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn id_of(pool: &SqlitePool, sql: &'static str, source: i64) -> i64 {
    sqlx::query_scalar(sql)
        .bind(source)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn movie_id(pool: &SqlitePool, source: i64, title: &str) -> i64 {
    sqlx::query_scalar("SELECT id FROM vod_movies WHERE source_id = ? AND title = ?")
        .bind(source)
        .bind(title)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn channel_id(pool: &SqlitePool, source: i64, ext: &str) -> i64 {
    sqlx::query_scalar("SELECT id FROM channels WHERE source_id = ? AND ext_id = ?")
        .bind(source)
        .bind(ext)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn history_and_favourites_follow_titles_to_a_new_provider() {
    let dir = tempfile::tempdir().unwrap();
    let pool = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
    let ing = Ingest {
        pool: pool.clone(),
        http: reqwest::Client::new(),
        work_dir: dir.path().join("tmp"),
        epg_back_secs: 86_400,
        epg_fwd_secs: 86_400,
        allow_private: true,
        gates: reel_iptv::gate::Gates::new(Default::default()),
    };
    sqlx::query("INSERT INTO users (id, username, password_hash) VALUES (7, 'viewer', 'x')")
        .execute(&pool)
        .await
        .unwrap();

    // ---- provider A: watch, finish and favourite things
    let a = add_source(&pool, "A", &serve(panel_a).await).await;
    ing.refresh_source(&store::get_source(&pool, a).await.unwrap())
        .await
        .unwrap();
    let (matrix, amelie, only_a) = (
        movie_id(&pool, a, "The Matrix").await,
        movie_id(&pool, a, "Amélie").await,
        movie_id(&pool, a, "Only On A").await,
    );
    let dark_a = id_of(&pool, "SELECT id FROM vod_series WHERE source_id = ?", a).await;
    ing.ensure_series_info(dark_a).await.unwrap();
    let ep2_a = id_of(
        &pool,
        "SELECT e.id FROM vod_episodes e JOIN vod_series s ON s.id = e.series_pk \
         WHERE s.source_id = ? AND e.episode_no = 2",
        a,
    )
    .await;
    sqlx::query(
        "INSERT INTO vod_watch (user_id, kind, item_id, position_s, duration_s, played, last_played_at) \
         VALUES (7, 'movie', ?1, 1800, 8160, 0, 100), (7, 'movie', ?2, 0, 7000, 1, 200), \
                (7, 'movie', ?3, 60, 5000, 0, 300), (7, 'episode', ?4, 900, 3000, 0, 400)",
    )
    .bind(matrix)
    .bind(amelie)
    .bind(only_a)
    .bind(ep2_a)
    .execute(&pool)
    .await
    .unwrap();
    for ext in ["11", "12", "13"] {
        let id = channel_id(&pool, a, ext).await;
        store::set_favorite(&pool, 7, id, true).await.unwrap();
    }
    // history recorded before #140 has no identity yet: the next pass fills it in
    dedup::refresh(&pool).await.unwrap();
    let missing: i64 =
        sqlx::query_scalar("SELECT count(*) FROM vod_watch WHERE title_norm IS NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(missing, 0, "every row knows its title");

    // ---- A is replaced by B
    sqlx::query("DELETE FROM iptv_sources WHERE id = ?")
        .bind(a)
        .execute(&pool)
        .await
        .unwrap();
    let b = add_source(&pool, "B", &serve(panel_b).await).await;
    ing.refresh_source(&store::get_source(&pool, b).await.unwrap())
        .await
        .unwrap();

    let watch: Vec<(String, i64, f64, i64)> = sqlx::query_as(
        "SELECT w.kind, w.item_id, w.position_s, w.played FROM vod_watch w \
         WHERE w.user_id = 7 ORDER BY w.last_played_at",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let matrix_b = id_of(
        &pool,
        "SELECT id FROM vod_movies WHERE source_id = ? AND stream_id = 7000",
        b,
    )
    .await;
    let amelie_b = id_of(
        &pool,
        "SELECT id FROM vod_movies WHERE source_id = ? AND stream_id = 7001",
        b,
    )
    .await;
    assert_eq!(
        watch[0],
        ("movie".into(), matrix_b, 1800.0, 0),
        "by TMDB id"
    );
    assert_eq!(
        watch[1],
        ("movie".into(), amelie_b, 0.0, 1),
        "by title + year, played kept"
    );
    assert_eq!(
        watch[2],
        ("movie".into(), only_a, 60.0, 0),
        "B doesn't have it: kept as it was"
    );
    // B's episodes aren't fetched yet (they load lazily); the episode waits for them
    assert_eq!(watch[3].1, ep2_a);
    let dark_b = id_of(&pool, "SELECT id FROM vod_series WHERE source_id = ?", b).await;
    ing.ensure_series_info(dark_b).await.unwrap();
    portable::reattach(&pool).await.unwrap();
    let ep2_b = id_of(
        &pool,
        "SELECT e.id FROM vod_episodes e JOIN vod_series s ON s.id = e.series_pk \
         WHERE s.source_id = ? AND e.episode_no = 2",
        b,
    )
    .await;
    let (item, pos): (i64, f64) = sqlx::query_as(
        "SELECT item_id, position_s FROM vod_watch WHERE user_id = 7 AND kind = 'episode'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((item, pos), (ep2_b, 900.0), "S1E2 of the same series on B");

    // favourites: BBC by tvg-id, Al Jazeera by name; Local TV kept without a channel
    let favs: Vec<(Option<i64>, String)> = sqlx::query_as(
        "SELECT channel_id, name FROM user_channel_favorites WHERE user_id = 7 ORDER BY rank",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        favs,
        [
            (
                Some(channel_id(&pool, b, "9011").await),
                "BBC One HD".into()
            ),
            (
                Some(channel_id(&pool, b, "9012").await),
                "Al Jazeera".into()
            ),
            (None, "Local TV".into()),
        ]
    );
    let listed: Vec<i64> = store::list_channels(
        &pool,
        &store::ChannelFilter {
            user_id: Some(7),
            ..Default::default()
        },
    )
    .await
    .unwrap()
    .into_iter()
    .filter(|c| c.favorite)
    .map(|c| c.id)
    .collect();
    assert_eq!(listed.len(), 2, "Live TV shows both as favourites");

    // a later re-import is a no-op
    assert_eq!(
        portable::reattach(&pool).await.unwrap(),
        portable::ReattachReport::default()
    );
}

#[tokio::test]
async fn a_disabled_source_hands_history_to_the_enabled_one() {
    let dir = tempfile::tempdir().unwrap();
    let pool = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
    let ing = Ingest {
        pool: pool.clone(),
        http: reqwest::Client::new(),
        work_dir: dir.path().join("tmp"),
        epg_back_secs: 86_400,
        epg_fwd_secs: 86_400,
        allow_private: true,
        gates: reel_iptv::gate::Gates::new(Default::default()),
    };
    sqlx::query("INSERT INTO users (id, username, password_hash) VALUES (7, 'viewer', 'x')")
        .execute(&pool)
        .await
        .unwrap();
    let a = add_source(&pool, "A", &serve(panel_a).await).await;
    let b = add_source(&pool, "B", &serve(panel_b).await).await;
    for s in [a, b] {
        ing.refresh_source(&store::get_source(&pool, s).await.unwrap())
            .await
            .unwrap();
    }
    let matrix_a = id_of(
        &pool,
        "SELECT id FROM vod_movies WHERE source_id = ? AND stream_id = 100",
        a,
    )
    .await;
    sqlx::query(
        "INSERT INTO vod_watch (user_id, kind, item_id, position_s, played, last_played_at) \
         VALUES (7, 'movie', ?, 42, 0, 1)",
    )
    .bind(matrix_a)
    .execute(&pool)
    .await
    .unwrap();
    // while A is enabled its row is fine: nothing moves
    dedup::refresh(&pool).await.unwrap();
    let item: i64 = sqlx::query_scalar("SELECT item_id FROM vod_watch WHERE user_id = 7")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(item, matrix_a);

    sqlx::query("UPDATE iptv_sources SET enabled = 0 WHERE id = ?")
        .bind(a)
        .execute(&pool)
        .await
        .unwrap();
    dedup::refresh(&pool).await.unwrap();
    let (item, pos): (i64, f64) =
        sqlx::query_as("SELECT item_id, position_s FROM vod_watch WHERE user_id = 7")
            .fetch_one(&pool)
            .await
            .unwrap();
    let matrix_b = id_of(
        &pool,
        "SELECT id FROM vod_movies WHERE source_id = ? AND stream_id = 7000",
        b,
    )
    .await;
    assert_eq!((item, pos), (matrix_b, 42.0));
}
