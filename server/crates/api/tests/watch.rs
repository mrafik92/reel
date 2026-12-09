//! Watch together (#386): rooms API, the room socket, invites, limits and audit.
mod common;

use std::{net::SocketAddr, time::Duration};

use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode, header},
};
use futures_util::{SinkExt, StreamExt};
use http_body_util::BodyExt;
use reel_api::{AppState, app};
use reel_auth::{AuthOptions, Device, Limits, NewUser, Role, password::HashParams};
use serde_json::{Value, json};
use sqlx::SqlitePool;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tower::ServiceExt;

const PW: &str = "correct horse battery";

type Ws =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

struct Env {
    state: AppState,
    raw: Router,
    db: SqlitePool,
    addr: SocketAddr,
    admin: String,
    _dir: tempfile::TempDir,
}

/// Films (1): The Matrix (item 1, file 1). Series (2): Dark, season 1 with episodes 4 and 5
/// (files 2 and 3); episode 5 is filed under the Hidden library (3), so a user with only Series
/// can open episode 4 but not 5.
async fn env() -> Env {
    let dir = tempfile::tempdir().unwrap();
    let db = reel_core::db::connect_url("sqlite::memory:").await.unwrap();
    let cfg = reel_core::Config {
        data_dir: dir.path().join("data"),
        ws_recheck_secs: 1,
        ..Default::default()
    };
    let state = AppState::new(db.clone(), cfg).with_auth_options(AuthOptions {
        hash: HashParams {
            memory_kib: Some(1024),
            iterations: Some(1),
        },
        max_concurrent_hashes: 64,
        ..Default::default()
    });
    state.auth.setup("admin", PW).await.unwrap();
    let admin = state
        .auth
        .login("admin", PW, device("Living room TV"))
        .await
        .unwrap()
        .token;
    sqlx::raw_sql(
        "INSERT INTO libraries (id, name, kind) VALUES
            (1, 'Films', 'movies'), (2, 'Series', 'shows'), (3, 'Hidden', 'movies');
         INSERT INTO media_items (id, library_id, kind, parent_id, title, season_no, episode_no) VALUES
            (1, 1, 'movie', NULL, 'The Matrix', NULL, NULL),
            (2, 2, 'show', NULL, 'Dark', NULL, NULL),
            (3, 2, 'season', 2, 'Season 1', 1, NULL),
            (4, 2, 'episode', 3, 'Secrets', 1, 1),
            (5, 3, 'episode', 3, 'Lies', 1, 2);
         INSERT INTO media_files (id, item_id, path, size, mtime, duration_s) VALUES
            (1, 1, '/m/matrix.mkv', 1, 1, 8160), (2, 4, '/s/d1.mkv', 1, 1, 3000),
            (3, 5, '/s/d2.mkv', 1, 1, 3000);",
    )
    .execute(&db)
    .await
    .unwrap();
    let raw = app(state.clone());
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let r = raw.clone();
    tokio::spawn(async move { axum::serve(l, r).await.unwrap() });
    Env {
        state,
        raw,
        db,
        addr,
        admin,
        _dir: dir,
    }
}

fn device(name: &str) -> Device {
    Device {
        device_name: Some(name.into()),
        ..Default::default()
    }
}

/// A user with access to `libraries`; returns (token, user id).
async fn user(e: &Env, name: &str, libraries: Vec<i64>) -> (String, i64) {
    let u = e
        .state
        .auth
        .create_user(NewUser {
            username: name.into(),
            password: PW.into(),
            role: Role::User,
            limits: Limits::default(),
            library_ids: libraries,
            all_libraries: false,
        })
        .await
        .unwrap();
    let t = e
        .state
        .auth
        .login(name, PW, device(&format!("{name}'s laptop")))
        .await
        .unwrap()
        .token;
    (t, u.id)
}

async fn api(e: &Env, token: &str, m: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut r = Request::builder()
        .method(m)
        .uri(format!("/api/v1{uri}"))
        .header(header::AUTHORIZATION, format!("Bearer {token}"));
    let b = match body {
        Some(v) => {
            r = r.header(header::CONTENT_TYPE, "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    let res = e.raw.clone().oneshot(r.body(b).unwrap()).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn create(e: &Env, token: &str, body: Value) -> Value {
    let (s, v) = api(e, token, "POST", "/watch/rooms", Some(body)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn join_code(e: &Env, token: &str, code: &str) -> (StatusCode, Value) {
    api(
        e,
        token,
        "POST",
        "/watch/rooms/join",
        Some(json!({ "code": code })),
    )
    .await
}

async fn ticket(e: &Env, token: &str, room: &str) -> String {
    let (s, v) = api(
        e,
        token,
        "POST",
        &format!("/watch/rooms/{room}/ticket"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["ticket"].as_str().unwrap().to_string()
}

async fn connect(e: &Env, room: &str, ticket: &str) -> Result<Ws, WsError> {
    tokio_tungstenite::connect_async(format!(
        "ws://{}/api/v1/watch/rooms/{room}/socket?ticket={ticket}",
        e.addr
    ))
    .await
    .map(|(ws, _)| ws)
}

fn http_status(r: Result<Ws, WsError>) -> u16 {
    match r {
        Err(WsError::Http(res)) => res.status().as_u16(),
        Err(e) => panic!("{e:?}"),
        Ok(_) => 101,
    }
}

async fn send(ws: &mut Ws, v: Value) {
    ws.send(Message::text(v.to_string())).await.unwrap();
}

/// The next JSON frame whose `key` is `kind`, within 5 s.
async fn wait_for(ws: &mut Ws, key: &str, kind: &str) -> Value {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match ws.next().await {
                Some(Ok(Message::Text(t))) => {
                    let v: Value = serde_json::from_str(t.as_str()).unwrap();
                    if v[key] == kind {
                        return v;
                    }
                }
                Some(Ok(_)) => continue,
                other => panic!("socket ended while waiting for {kind}: {other:?}"),
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("no {kind} within 5 s"))
}

async fn msg(ws: &mut Ws, kind: &str) -> Value {
    wait_for(ws, "t", kind).await
}

/// Every frame with `key` == `kind` for `ms` milliseconds.
async fn collect(ws: &mut Ws, key: &str, kind: &str, ms: u64) -> Vec<Value> {
    let mut out = Vec::new();
    let _ = tokio::time::timeout(Duration::from_millis(ms), async {
        while let Some(Ok(m)) = ws.next().await {
            if let Message::Text(t) = m {
                let v: Value = serde_json::from_str(t.as_str()).unwrap();
                if v[key] == kind {
                    out.push(v);
                }
            }
        }
    })
    .await;
    out
}

/// The socket ends with `ended{reason}` (then closes).
async fn ended(ws: &mut Ws) -> String {
    let v = msg(ws, "ended").await;
    v["reason"].as_str().unwrap().to_string()
}

async fn events(e: &Env, token: &str) -> Ws {
    let (_, v) = api(e, token, "POST", "/auth/ws-ticket", None).await;
    let t = v["ticket"].as_str().unwrap();
    tokio_tungstenite::connect_async(format!("ws://{}/api/v1/events?ticket={t}", e.addr))
        .await
        .unwrap()
        .0
}

#[tokio::test]
async fn two_members_see_each_others_commands_in_rev_order() {
    let e = env().await;
    let (bob, bob_id) = user(&e, "bob", vec![1]).await;
    let room = create(&e, &e.admin, json!({ "file_id": 1, "position_s": 30.0 })).await;
    let id = room["room"]["id"].as_str().unwrap().to_string();
    let code = room["room"]["code"].as_str().unwrap().to_string();
    assert_eq!(id.len(), 32);
    assert_eq!(room["title"], "The Matrix");
    assert_eq!(room["room"]["position_s"], 30.0);
    assert_eq!(room["room"]["wait_for_buffering"], true);
    let mut a = connect(&e, &id, room["ticket"].as_str().unwrap())
        .await
        .unwrap();
    let hello = msg(&mut a, "hello").await;
    let me_a = hello["you"].as_str().unwrap().to_string();
    assert_eq!(hello["room"]["host"], me_a);
    assert_eq!(hello["members"][0]["device"], "Living room TV");
    assert_eq!(hello["activity"][0]["kind"], "join");

    // codes are typed with a dash and in any case
    let pretty = format!("{}-{}", &code[..3], &code[3..]).to_lowercase();
    let (s, j) = join_code(&e, &bob, &pretty).await;
    assert_eq!(s, StatusCode::OK, "{j}");
    let mut b = connect(&e, &id, j["ticket"].as_str().unwrap())
        .await
        .unwrap();
    let hello_b = msg(&mut b, "hello").await;
    let me_b = hello_b["you"].as_str().unwrap().to_string();
    assert_eq!(hello_b["members"].as_array().unwrap().len(), 2);
    assert_eq!(hello_b["members"][1]["user_id"], bob_id);
    assert_eq!(hello_b["members"][1]["name"], "bob");
    assert_eq!(hello_b["members"][1]["host"], false);
    assert_eq!(hello_b["members"][1]["device"], "bob's laptop");
    let join = msg(&mut a, "activity").await;
    assert_eq!(
        (join["entry"]["kind"].clone(), join["entry"]["from"].clone()),
        (json!("join"), json!(me_b))
    );

    // clock offset
    send(&mut b, json!({"t":"ping","c":42.5})).await;
    let pong = msg(&mut b, "pong").await;
    assert_eq!(pong["c"], 42.5);
    assert!(pong["s"].as_i64().unwrap() > 1_700_000_000_000);

    // A plays, B pauses, B seeks: both see the same states in rev order
    send(&mut a, json!({"t":"play"})).await;
    msg(&mut b, "state").await;
    send(&mut b, json!({"t":"pause"})).await;
    msg(&mut a, "state").await;
    send(&mut b, json!({"t":"seek","pos":120.0})).await;
    let mut finals = Vec::new();
    for ws in [&mut a, &mut b] {
        let states = collect(ws, "t", "state", 600).await;
        let revs: Vec<u64> = states
            .iter()
            .map(|s| s["room"]["rev"].as_u64().unwrap())
            .collect();
        assert!(revs.windows(2).all(|w| w[0] < w[1]), "{revs:?}");
        finals.push(states.last().unwrap()["room"].clone());
    }
    assert_eq!(finals[0], finals[1]);
    assert_eq!(finals[0]["state"], "paused");
    assert_eq!(finals[0]["position_s"], 120.0);

    // the activity log names who did what
    let (_, r) = api(&e, &bob, "GET", &format!("/watch/rooms/{id}"), None).await;
    let kinds: Vec<(String, String)> = r["activity"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            (
                a["kind"].as_str().unwrap().into(),
                a["name"].as_str().unwrap().into(),
            )
        })
        .collect();
    assert_eq!(
        kinds[2..],
        [
            ("play".into(), "admin".into()),
            ("pause".into(), "bob".into()),
            ("seek".into(), "bob".into())
        ]
    );

    // status reports turn into member statuses
    send(
        &mut a,
        json!({"t":"status","pos":120.0,"buffering":false,"ready":true}),
    )
    .await;
    send(
        &mut b,
        json!({"t":"status","pos":120.0,"buffering":true,"ready":true}),
    )
    .await;
    let mut seen = false;
    for m in collect(&mut a, "t", "members", 2_500).await {
        let st: Vec<&str> = m["members"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["status"].as_str().unwrap())
            .collect();
        if st == ["paused", "buffering"] {
            seen = true;
        }
    }
    assert!(seen, "members message with paused + buffering");

    // a restart ends every room for its members
    e.state.watch.shutdown();
    assert_eq!(ended(&mut a).await, "restart");
    assert_eq!(ended(&mut b).await, "restart");
    assert_eq!(e.state.watch.room_count(), 0);
}

#[tokio::test]
async fn restricted_users_learn_nothing_about_rooms_people_or_titles_they_cant_see() {
    let e = env().await;
    let (bob, bob_id) = user(&e, "bob", vec![1]).await;
    let (rita, rita_id) = user(&e, "rita", vec![2]).await;
    let room = create(
        &e,
        &e.admin,
        json!({ "file_id": 1, "invite": [rita_id, bob_id] }),
    )
    .await;
    // rita can't open the film: not invited
    assert_eq!(room["invited"], json!([bob_id]));
    let id = room["room"]["id"].as_str().unwrap();
    let code = room["room"]["code"].as_str().unwrap();
    for (m, uri, body) in [
        (
            "POST",
            "/watch/rooms/join".to_string(),
            Some(json!({ "code": code })),
        ),
        (
            "POST",
            "/watch/rooms/join".to_string(),
            Some(json!({ "room_id": id })),
        ),
        ("GET", format!("/watch/rooms/{id}"), None),
        ("POST", format!("/watch/rooms/{id}/ticket"), None),
        (
            "POST",
            format!("/watch/rooms/{id}/invite"),
            Some(json!({ "user_ids": [1] })),
        ),
        ("GET", "/watch/invitable?file_id=1".to_string(), None),
    ] {
        let (s, v) = api(&e, &rita, m, &uri, body).await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{m} {uri}: {v}");
    }
    // a general WebSocket ticket doesn't open a room she hasn't joined
    let (_, t) = api(&e, &rita, "POST", "/auth/ws-ticket", None).await;
    assert_eq!(
        http_status(connect(&e, id, t["ticket"].as_str().unwrap()).await),
        404
    );
    // nor can a stranger use a room id without an invite
    let (carl, _) = user(&e, "carl", vec![1]).await;
    let (s, _) = api(
        &e,
        &carl,
        "POST",
        "/watch/rooms/join",
        Some(json!({ "room_id": id })),
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = api(&e, &carl, "GET", &format!("/watch/rooms/{id}"), None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    // the invitable list only holds people who can open the title
    let (s, list) = api(&e, &bob, "GET", "/watch/invitable?file_id=1", None).await;
    assert_eq!(s, StatusCode::OK);
    let names: Vec<&str> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["admin", "carl"]);
    // a room can't be made on a title you can't see
    let (s, _) = api(
        &e,
        &rita,
        "POST",
        "/watch/rooms",
        Some(json!({ "file_id": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // bob was invited: joins by id, connects, then loses the library and is dropped
    let (s, j) = api(
        &e,
        &bob,
        "POST",
        "/watch/rooms/join",
        Some(json!({ "room_id": id })),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{j}");
    let mut b = connect(&e, id, j["ticket"].as_str().unwrap())
        .await
        .unwrap();
    msg(&mut b, "hello").await;
    // a ticket opens one socket only
    assert_eq!(
        http_status(connect(&e, id, j["ticket"].as_str().unwrap()).await),
        401
    );
    sqlx::query("DELETE FROM library_access WHERE user_id = ?")
        .bind(bob_id)
        .execute(&e.db)
        .await
        .unwrap();
    assert_eq!(ended(&mut b).await, "access");
}

#[tokio::test]
async fn next_episode_checks_access_and_drops_who_cant_follow() {
    let e = env().await;
    let (bob, _) = user(&e, "bob", vec![2]).await;
    let room = create(&e, &e.admin, json!({ "file_id": 2 })).await;
    assert_eq!(room["title"], "Dark · S1:E1 · Secrets");
    let id = room["room"]["id"].as_str().unwrap();
    let mut a = connect(&e, id, room["ticket"].as_str().unwrap())
        .await
        .unwrap();
    msg(&mut a, "hello").await;
    let (_, j) = join_code(&e, &bob, room["room"]["code"].as_str().unwrap()).await;
    let mut b = connect(&e, id, j["ticket"].as_str().unwrap())
        .await
        .unwrap();
    let hello = msg(&mut b, "hello").await;
    let rev = hello["room"]["rev"].as_u64().unwrap();
    // bob can't open episode 2: his `next` does nothing
    send(&mut b, json!({"t":"next"})).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (_, r) = api(&e, &e.admin, "GET", &format!("/watch/rooms/{id}"), None).await;
    assert_eq!(r["room"]["rev"].as_u64().unwrap(), rev);
    // the admin's does; bob is dropped with `access`
    send(&mut a, json!({"t":"next"})).await;
    let s = msg(&mut a, "state").await;
    assert_eq!(
        (s["room"]["file_id"].clone(), s["room"]["item_id"].clone()),
        (json!(3), json!(5))
    );
    assert_eq!(s["room"]["position_s"], 0.0);
    assert_eq!(s["room"]["state"], "waiting");
    assert_eq!(ended(&mut b).await, "access");
    let (s, _) = api(&e, &bob, "GET", &format!("/watch/rooms/{id}"), None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (_, r) = api(&e, &e.admin, "GET", &format!("/watch/rooms/{id}"), None).await;
    assert_eq!(r["title"], "Dark · S1:E2 · Lies");
    assert_eq!(r["members"].as_array().unwrap().len(), 1);
    // no episode after the last one
    send(&mut a, json!({"t":"next"})).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (_, r2) = api(&e, &e.admin, "GET", &format!("/watch/rooms/{id}"), None).await;
    assert_eq!(r2["room"]["item_id"], 5);
}

#[tokio::test]
async fn host_controls_kick_waiting_and_audit() {
    let e = env().await;
    let (bob, bob_id) = user(&e, "bob", vec![1]).await;
    let room = create(
        &e,
        &e.admin,
        json!({ "file_id": 1, "wait_for_buffering": false }),
    )
    .await;
    let id = room["room"]["id"].as_str().unwrap();
    let mut a = connect(&e, id, room["ticket"].as_str().unwrap())
        .await
        .unwrap();
    msg(&mut a, "hello").await;
    let (_, j) = join_code(&e, &bob, room["room"]["code"].as_str().unwrap()).await;
    let mut b = connect(&e, id, j["ticket"].as_str().unwrap())
        .await
        .unwrap();
    msg(&mut b, "hello").await;
    // only the host switches waiting and kicks
    let (s, _) = api(
        &e,
        &bob,
        "PATCH",
        &format!("/watch/rooms/{id}"),
        Some(json!({"wait_for_buffering": true})),
    )
    .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, v) = api(
        &e,
        &e.admin,
        "PATCH",
        &format!("/watch/rooms/{id}"),
        Some(json!({"wait_for_buffering": true})),
    )
    .await;
    assert_eq!(
        (s, v["wait_for_buffering"].clone()),
        (StatusCode::OK, json!(true))
    );
    assert_eq!(
        msg(&mut b, "state").await["room"]["wait_for_buffering"],
        true
    );
    let (s, _) = api(
        &e,
        &bob,
        "POST",
        &format!("/watch/rooms/{id}/kick"),
        Some(json!({"user_id": 1})),
    )
    .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = api(
        &e,
        &e.admin,
        "POST",
        &format!("/watch/rooms/{id}/kick"),
        Some(json!({"user_id": 1})),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = api(
        &e,
        &e.admin,
        "POST",
        &format!("/watch/rooms/{id}/kick"),
        Some(json!({"user_id": bob_id})),
    )
    .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert_eq!(ended(&mut b).await, "kicked");
    let kick = loop {
        let v = msg(&mut a, "activity").await;
        if v["entry"]["kind"] != "join" {
            break v;
        }
    };
    assert_eq!(
        (kick["entry"]["kind"].clone(), kick["entry"]["name"].clone()),
        (json!("kick"), json!("bob"))
    );
    // removed: no way back in by code until the host invites again
    let (s, _) = join_code(&e, &bob, room["room"]["code"].as_str().unwrap()).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (_, inv) = api(
        &e,
        &e.admin,
        "POST",
        &format!("/watch/rooms/{id}/invite"),
        Some(json!({"user_ids": [bob_id]})),
    )
    .await;
    assert_eq!(inv["invited"], json!([bob_id]));
    let (s, _) = api(
        &e,
        &bob,
        "POST",
        "/watch/rooms/join",
        Some(json!({ "room_id": id })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    // leaving
    let (s, _) = api(&e, &bob, "DELETE", &format!("/watch/rooms/{id}/me"), None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _) = api(&e, &bob, "GET", &format!("/watch/rooms/{id}"), None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    let actions: Vec<String> = sqlx::query_scalar(
        "SELECT action FROM audit_log WHERE action LIKE 'watch_room_%' ORDER BY id",
    )
    .fetch_all(&e.db)
    .await
    .unwrap();
    assert_eq!(
        actions,
        [
            "watch_room_create",
            "watch_room_join",
            "watch_room_kick",
            "watch_room_join"
        ]
    );
}

#[tokio::test]
async fn room_limits_and_rate_limits() {
    let e = env().await;
    let (bob, _) = user(&e, "bob", vec![1]).await;
    let (carl, _) = user(&e, "carl", vec![1]).await;
    // 2 rooms with people in them per host
    let room = create(&e, &e.admin, json!({ "file_id": 1 })).await;
    let mut first = connect(
        &e,
        room["room"]["id"].as_str().unwrap(),
        room["ticket"].as_str().unwrap(),
    )
    .await
    .unwrap();
    msg(&mut first, "hello").await;
    let other = create(&e, &e.admin, json!({ "file_id": 1 })).await;
    let mut second = connect(
        &e,
        other["room"]["id"].as_str().unwrap(),
        other["ticket"].as_str().unwrap(),
    )
    .await
    .unwrap();
    msg(&mut second, "hello").await;
    let (s, v) = api(
        &e,
        &e.admin,
        "POST",
        "/watch/rooms",
        Some(json!({ "file_id": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS);
    // the message says what to do
    assert!(
        v["error"]
            .as_str()
            .unwrap_or_default()
            .contains("Rooms page"),
        "{v}"
    );
    let id = room["room"]["id"].as_str().unwrap();
    let code = room["room"]["code"].as_str().unwrap();

    // 8 members: 4 sockets of the admin, 4 of bob; carl's join is refused
    let mut open = vec![first];
    for _ in 0..3 {
        let t = ticket(&e, &e.admin, id).await;
        open.push(connect(&e, id, &t).await.unwrap());
    }
    let (s, _) = join_code(&e, &bob, code).await;
    assert_eq!(s, StatusCode::OK);
    for _ in 0..4 {
        let t = ticket(&e, &bob, id).await;
        open.push(connect(&e, id, &t).await.unwrap());
    }
    for ws in open.iter_mut().skip(1) {
        msg(ws, "hello").await;
    }
    let (s, _) = join_code(&e, &carl, code).await;
    assert_eq!(s, StatusCode::CONFLICT);
    // a 9th socket of a joined member is refused too
    let t = ticket(&e, &bob, id).await;
    assert_eq!(http_status(connect(&e, id, &t).await), 409);

    // commands: 10 a second per member, the rest dropped
    let rev0 = {
        let (_, r) = api(&e, &e.admin, "GET", &format!("/watch/rooms/{id}"), None).await;
        r["room"]["rev"].as_u64().unwrap()
    };
    for i in 0..20 {
        send(&mut open[0], json!({"t":"seek","pos": i as f64})).await;
    }
    tokio::time::sleep(Duration::from_millis(400)).await;
    let (_, r) = api(&e, &e.admin, "GET", &format!("/watch/rooms/{id}"), None).await;
    assert_eq!(r["room"]["rev"].as_u64().unwrap() - rev0, 10);
    // dropped without leaving: both rooms wait for their people (and still count on the server)
    drop(open);
    drop(second);

    // code attempts: 10 a minute per user (the full room above was one), then 429
    for _ in 0..8 {
        let (s, _) = join_code(&e, &carl, "ZZZZZZ").await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }
    let (s, _) = join_code(&e, &carl, "ZZ").await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = join_code(&e, &carl, code).await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS);

    // 50 rooms on the server (one each: a host's second empty room would replace the first)
    for (made, n) in (2..).zip(0..) {
        let (t, _) = user(&e, &format!("host{n}"), vec![1]).await;
        let (s, v) = api(
            &e,
            &t,
            "POST",
            "/watch/rooms",
            Some(json!({ "file_id": 1 })),
        )
        .await;
        if made == 50 {
            assert_eq!(s, StatusCode::TOO_MANY_REQUESTS, "{v}");
            assert_eq!(e.state.watch.room_count(), 50);
            return;
        }
        assert_eq!(s, StatusCode::OK, "{v}");
    }
}

/// `f` becomes true within 2 s.
async fn eventually(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..40 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("not within 2 s: {what}");
}

/// The socket closes (any close frame or end of stream) within 5 s, with no `ended` before it.
async fn closes_quietly(ws: &mut Ws) {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match ws.next().await {
                Some(Ok(Message::Text(t))) => {
                    let v: Value = serde_json::from_str(t.as_str()).unwrap();
                    assert_ne!(v["t"], "ended", "{v}");
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return,
                Some(Ok(_)) => {}
            }
        }
    })
    .await
    .expect("socket still open");
}

#[tokio::test]
async fn a_room_everyone_left_ends_at_once_and_never_blocks_the_host() {
    let e = env().await;
    // start, leave, start again, five times in a row: never "2 rooms" (#418)
    for round in 0..5 {
        let room = create(&e, &e.admin, json!({ "file_id": 1 })).await;
        let id = room["room"]["id"].as_str().unwrap().to_string();
        let mut ws = connect(&e, &id, room["ticket"].as_str().unwrap())
            .await
            .unwrap();
        msg(&mut ws, "hello").await;
        if round % 2 == 0 {
            // closing the player: `leave`, then the socket closes
            send(&mut ws, json!({"t": "leave"})).await;
            closes_quietly(&mut ws).await;
        } else {
            // Leave room: on every device
            let (s, _) = api(
                &e,
                &e.admin,
                "DELETE",
                &format!("/watch/rooms/{id}/me"),
                None,
            )
            .await;
            assert_eq!(s, StatusCode::NO_CONTENT);
            closes_quietly(&mut ws).await;
        }
        eventually("the room ends", || e.state.watch.room_count() == 0).await;
        let (s, _) = api(&e, &e.admin, "GET", &format!("/watch/rooms/{id}"), None).await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }
    let ends: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM audit_log WHERE action = 'watch_room_end'")
            .fetch_one(&e.db)
            .await
            .unwrap();
    assert_eq!(ends, 5);
}

#[tokio::test]
async fn a_room_waits_for_people_who_dropped_off() {
    let e = env().await;
    let (bob, _) = user(&e, "bob", vec![1]).await;
    let room = create(&e, &e.admin, json!({ "file_id": 1 })).await;
    let id = room["room"]["id"].as_str().unwrap();
    let mut a = connect(&e, id, room["ticket"].as_str().unwrap())
        .await
        .unwrap();
    msg(&mut a, "hello").await;
    // the host's connection drops (reload, network, TV asleep): the room stays …
    a.close(None).await.unwrap();
    drop(a);
    eventually("the member is gone", || e.state.watch.room_count() == 1).await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(e.state.watch.room_count(), 1);
    // … and the host comes back with a fresh ticket
    let t = ticket(&e, &e.admin, id).await;
    let mut a = connect(&e, id, &t).await.unwrap();
    msg(&mut a, "hello").await;

    // bob drops off, then the host leaves on purpose: the room waits for bob
    let (_, j) = join_code(&e, &bob, room["room"]["code"].as_str().unwrap()).await;
    let mut b = connect(&e, id, j["ticket"].as_str().unwrap())
        .await
        .unwrap();
    msg(&mut b, "hello").await;
    drop(b);
    send(&mut a, json!({"t": "leave"})).await;
    closes_quietly(&mut a).await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(e.state.watch.room_count(), 1);
    let t = ticket(&e, &bob, id).await;
    let mut b = connect(&e, id, &t).await.unwrap();
    let hello = msg(&mut b, "hello").await;
    // bob is the only one there, so bob hosts now
    assert_eq!(hello["room"]["host"], hello["you"]);
    // and bob leaving on purpose ends it
    send(&mut b, json!({"t": "leave"})).await;
    closes_quietly(&mut b).await;
    eventually("the room ends", || e.state.watch.room_count() == 0).await;
}

#[tokio::test]
async fn starting_a_room_ends_the_hosts_own_empty_rooms() {
    let e = env().await;
    let (bob, _) = user(&e, "bob", vec![1]).await;
    // a room nobody connected to yet (Copy link, then nothing)
    let empty = create(&e, &e.admin, json!({ "file_id": 1 })).await;
    let empty_id = empty["room"]["id"].as_str().unwrap();
    // bob's empty room isn't the admin's to end
    let bobs = create(&e, &bob, json!({ "file_id": 1 })).await;
    let bobs_id = bobs["room"]["id"].as_str().unwrap();
    // a room with people in it, and one whose host dropped off
    let busy = create(&e, &e.admin, json!({ "file_id": 1 })).await;
    let busy_id = busy["room"]["id"].as_str().unwrap();
    let (s, _) = api(
        &e,
        &e.admin,
        "GET",
        &format!("/watch/rooms/{empty_id}"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND, "the empty room was replaced");
    let mut on = connect(&e, busy_id, busy["ticket"].as_str().unwrap())
        .await
        .unwrap();
    msg(&mut on, "hello").await;
    let away = create(&e, &e.admin, json!({ "file_id": 1 })).await;
    let away_id = away["room"]["id"].as_str().unwrap();
    let mut gone = connect(&e, away_id, away["ticket"].as_str().unwrap())
        .await
        .unwrap();
    msg(&mut gone, "hello").await;
    drop(gone);
    eventually("the host dropped off", || e.state.watch.room_count() == 3).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    // the dropped room is empty: it doesn't count, and the new room ends it
    let third = create(&e, &e.admin, json!({ "file_id": 1 })).await;
    let third_id = third["room"]["id"].as_str().unwrap();
    let (s, _) = api(
        &e,
        &e.admin,
        "GET",
        &format!("/watch/rooms/{away_id}"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = api(&e, &bob, "GET", &format!("/watch/rooms/{bobs_id}"), None).await;
    assert_eq!(s, StatusCode::OK, "someone else's empty room stays");
    let (s, _) = api(
        &e,
        &e.admin,
        "GET",
        &format!("/watch/rooms/{busy_id}"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    // two rooms with people in them: the limit applies
    let mut on3 = connect(&e, third_id, third["ticket"].as_str().unwrap())
        .await
        .unwrap();
    msg(&mut on3, "hello").await;
    let (s, _) = api(
        &e,
        &e.admin,
        "POST",
        "/watch/rooms",
        Some(json!({ "file_id": 1 })),
    )
    .await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS);
    let replaced: Vec<String> = sqlx::query_scalar(
        "SELECT target FROM audit_log WHERE action = 'watch_room_end' ORDER BY id",
    )
    .fetch_all(&e.db)
    .await
    .unwrap();
    assert_eq!(replaced, [empty_id, away_id]);
}

#[tokio::test]
async fn invites_reach_only_the_invited_user() {
    let e = env().await;
    let (bob, bob_id) = user(&e, "bob", vec![1]).await;
    let (carl, _) = user(&e, "carl", vec![1]).await;
    let (mia, mia_id) = user(&e, "mia", vec![1]).await;
    // mia muted invites (Settings → Playback)
    let (_, prefs) = api(&e, &mia, "GET", "/me/preferences", None).await;
    assert_eq!(prefs["mute_watch_invites"], false);
    let mut p = prefs.clone();
    p["mute_watch_invites"] = json!(true);
    let (s, saved) = api(&e, &mia, "PUT", "/me/preferences", Some(p)).await;
    assert_eq!(
        (s, saved["mute_watch_invites"].clone()),
        (StatusCode::OK, json!(true))
    );

    let mut ev_bob = events(&e, &bob).await;
    let mut ev_carl = events(&e, &carl).await;
    let mut ev_mia = events(&e, &mia).await;
    let mut ev_admin = events(&e, &e.admin).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let room = create(
        &e,
        &e.admin,
        json!({ "file_id": 1, "invite": [bob_id, mia_id], "position_s": 90.0 }),
    )
    .await;
    assert_eq!(room["invited"], json!([bob_id, mia_id]));
    let inv = wait_for(&mut ev_bob, "type", "watch_invite").await;
    assert_eq!(inv["user_id"], bob_id);
    assert_eq!(inv["room_id"], room["room"]["id"]);
    assert_eq!(inv["from"], "admin");
    assert_eq!(inv["title"], "The Matrix");
    assert_eq!(inv["item_id"], 1);
    assert_eq!(inv["position_s"], 90.0);
    assert!(inv["expires_at_ms"].as_i64().unwrap() > 0);
    for ws in [&mut ev_carl, &mut ev_mia, &mut ev_admin] {
        assert!(collect(ws, "type", "watch_invite", 800).await.is_empty());
    }
    // the invite lets bob in by id; carl has none
    let id = room["room"]["id"].as_str().unwrap();
    let (s, _) = api(
        &e,
        &carl,
        "POST",
        "/watch/rooms/join",
        Some(json!({ "room_id": id })),
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = api(
        &e,
        &bob,
        "POST",
        "/watch/rooms/join",
        Some(json!({ "room_id": id })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    // a member invites someone else
    let (s, v) = api(
        &e,
        &bob,
        "POST",
        &format!("/watch/rooms/{id}/invite"),
        Some(json!({"user_ids": [1, 999]})),
    )
    .await;
    assert_eq!((s, v["invited"].clone()), (StatusCode::OK, json!([1])));
    let inv = wait_for(&mut ev_admin, "type", "watch_invite").await;
    assert_eq!(inv["from"], "bob");
}

#[tokio::test]
async fn the_rooms_list_shows_only_your_rooms_and_the_host_ends_one() {
    let e = env().await;
    let (bob, bob_id) = user(&e, "bob", vec![1, 2]).await;
    let (carol, carol_id) = user(&e, "carol", vec![1]).await;
    let (dave, _) = user(&e, "dave", vec![1]).await;
    // the admin's room: the admin connected, bob joined by code (player still opening), carol invited
    let a = create(&e, &e.admin, json!({ "file_id": 1, "invite": [carol_id] })).await;
    let a_id = a["room"]["id"].as_str().unwrap().to_string();
    let a_code = a["room"]["code"].as_str().unwrap().to_string();
    let mut host = connect(&e, &a_id, a["ticket"].as_str().unwrap())
        .await
        .unwrap();
    msg(&mut host, "hello").await;
    let (s, _) = join_code(&e, &bob, &a_code).await;
    assert_eq!(s, StatusCode::OK);
    // bob's own room on an episode
    let b = create(&e, &bob, json!({ "file_id": 2 })).await;
    let b_id = b["room"]["id"].as_str().unwrap().to_string();

    let list = |t: String| {
        let e = &e;
        async move {
            let (s, v) = api(e, &t, "GET", "/watch/rooms", None).await;
            assert_eq!(s, StatusCode::OK, "{v}");
            v.as_array().unwrap().clone()
        }
    };
    let mine = list(e.admin.clone()).await;
    assert_eq!(mine.len(), 1);
    let r = &mine[0];
    assert_eq!(r["relation"], "host");
    assert_eq!(r["code"], a_code.as_str());
    assert_eq!(r["title"], "The Matrix");
    assert_eq!(r["host_name"], "admin");
    assert_eq!(r["state"], "paused");
    assert!(r["empty_since_ms"].is_null());
    // the admin is in it; bob is on the way (not connected yet)
    assert_eq!(
        r["members"],
        json!([
            {"user_id": 1, "name": "admin", "online": true},
            {"user_id": bob_id, "name": "bob", "online": false}
        ])
    );
    // bob: his room first, then the one he joined
    let bobs = list(bob.clone()).await;
    let rel: Vec<(&str, &str)> = bobs
        .iter()
        .map(|r| (r["id"].as_str().unwrap(), r["relation"].as_str().unwrap()))
        .collect();
    assert_eq!(rel, [(b_id.as_str(), "host"), (a_id.as_str(), "member")]);
    assert_eq!(bobs[0]["title"], "Dark · S1:E1 · Secrets");
    assert!(bobs[0]["empty_since_ms"].is_i64());
    // carol: an invitation, without the code
    let cs = list(carol.clone()).await;
    assert_eq!(cs.len(), 1);
    assert_eq!(cs[0]["relation"], "invited");
    assert!(cs[0]["code"].is_null());
    assert!(cs[0]["invite_expires_at_ms"].is_i64());
    // dave has no relation to any room: nothing
    assert!(list(dave.clone()).await.is_empty());
    // carol loses the film: the invitation disappears from her list
    sqlx::query("DELETE FROM library_access WHERE user_id = ?")
        .bind(carol_id)
        .execute(&e.db)
        .await
        .unwrap();
    assert!(list(carol.clone()).await.is_empty());

    // only the host ends a room; members hear `ended{closed}`
    let (s, _) = api(&e, &bob, "DELETE", &format!("/watch/rooms/{a_id}"), None).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = api(&e, &dave, "DELETE", &format!("/watch/rooms/{a_id}"), None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = api(
        &e,
        &e.admin,
        "DELETE",
        &format!("/watch/rooms/{a_id}"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert_eq!(ended(&mut host).await, "closed");
    assert!(list(e.admin.clone()).await.is_empty());
    let rel: Vec<String> = list(bob.clone())
        .await
        .iter()
        .map(|r| r["id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(rel, std::slice::from_ref(&b_id));
    let (s, _) = api(
        &e,
        &e.admin,
        "DELETE",
        &format!("/watch/rooms/{a_id}"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let why: Vec<String> = sqlx::query_scalar(
        "SELECT json_extract(detail, '$.why') FROM audit_log WHERE action = 'watch_room_end' AND target = ?",
    )
    .bind(&a_id)
    .fetch_all(&e.db)
    .await
    .unwrap();
    assert_eq!(why, ["ended_by_host"]);
}

/// The names in `GET /watch/invitable?file_id=` as `token` sees it.
async fn invitable_names(e: &Env, token: &str, file: i64) -> Vec<String> {
    let (s, list) = api(
        e,
        token,
        "GET",
        &format!("/watch/invitable?file_id={file}"),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{list}");
    list.as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn the_invite_list_uses_the_same_access_rule_as_opening_the_title() {
    let e = env().await;
    // per library (Films), All libraries (no `library_access` rows, A134), Series only, none
    let (bob, _) = user(&e, "bob", vec![1]).await;
    let all = e
        .state
        .auth
        .create_user(NewUser {
            username: "carol".into(),
            password: PW.into(),
            role: Role::User,
            limits: Limits::default(),
            library_ids: vec![],
            all_libraries: true,
        })
        .await
        .unwrap();
    let carol = e
        .state
        .auth
        .login("carol", PW, device("carol's phone"))
        .await
        .unwrap()
        .token;
    user(&e, "dave", vec![2]).await;
    let (erin, _) = user(&e, "erin", vec![]).await;
    let off = e
        .state
        .auth
        .create_user(NewUser {
            username: "fred".into(),
            password: PW.into(),
            role: Role::User,
            limits: Limits::default(),
            library_ids: vec![],
            all_libraries: true,
        })
        .await
        .unwrap();
    sqlx::query("UPDATE users SET disabled = 1 WHERE id = ?")
        .bind(off.id)
        .execute(&e.db)
        .await
        .unwrap();

    // the film (Films): admin, bob and carol can open it; dave, erin and the disabled fred can't
    assert_eq!(invitable_names(&e, &e.admin, 1).await, ["bob", "carol"]);
    assert_eq!(invitable_names(&e, &bob, 1).await, ["admin", "carol"]);
    assert_eq!(invitable_names(&e, &carol, 1).await, ["admin", "bob"]);
    // episode 4 (Series): carol and dave, not bob
    assert_eq!(invitable_names(&e, &carol, 2).await, ["admin", "dave"]);
    // no access, no list
    let (s, _) = api(&e, &erin, "GET", "/watch/invitable?file_id=1", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // online people first: carol has Reel open
    let mut ev = events(&e, &carol).await;
    let (_, list) = api(&e, &bob, "GET", "/watch/invitable?file_id=1", None).await;
    assert_eq!(list[0]["name"], "carol");
    assert_eq!(list[0]["online"], true);
    assert_eq!(list[1]["online"], false);
    assert!(list[0]["last_seen"].as_i64().is_some());

    // and the list matches who can really be invited: carol gets the invite
    let room = create(
        &e,
        &bob,
        json!({ "file_id": 1, "invite": [all.id, off.id, 1] }),
    )
    .await;
    assert_eq!(room["invited"], json!([all.id, 1]));
    let inv = wait_for(&mut ev, "type", "watch_invite").await;
    assert_eq!(inv["from"], "bob");
}

#[tokio::test]
async fn reactions_reach_everyone_and_are_rate_limited() {
    let e = env().await;
    let (bob, _) = user(&e, "bob", vec![1]).await;
    let room = create(&e, &e.admin, json!({ "file_id": 1 })).await;
    let id = room["room"]["id"].as_str().unwrap().to_string();
    let code = room["room"]["code"].as_str().unwrap().to_string();
    let mut a = connect(&e, &id, room["ticket"].as_str().unwrap())
        .await
        .unwrap();
    msg(&mut a, "hello").await;
    let (_, j) = join_code(&e, &bob, &code).await;
    let mut b = connect(&e, &id, j["ticket"].as_str().unwrap())
        .await
        .unwrap();
    let me_b = msg(&mut b, "hello").await["you"]
        .as_str()
        .unwrap()
        .to_string();

    // bob's reaction reaches both sockets, his own included, under his name
    send(&mut b, json!({"t":"react","e":"laugh"})).await;
    for ws in [&mut a, &mut b] {
        let r = msg(ws, "reaction").await;
        assert_eq!(r["from"], me_b);
        assert_eq!(r["name"], "bob");
        assert_eq!(r["e"], "laugh");
    }

    // an emoji outside the set is ignored; a burst gets 5 through in 2 s (one already used)
    send(&mut a, json!({"t":"react","e":"poop"})).await;
    for _ in 0..7 {
        send(&mut b, json!({"t":"react","e":"fire"})).await;
    }
    let got = collect(&mut a, "t", "reaction", 800).await;
    assert_eq!(got.len(), 4, "{got:?}");
    assert!(got.iter().all(|r| r["e"] == "fire"));

    // reactions are not stored in the activity list
    let (_, r) = api(&e, &bob, "GET", &format!("/watch/rooms/{id}"), None).await;
    assert!(
        r["activity"]
            .as_array()
            .unwrap()
            .iter()
            .all(|a| a["kind"] == "join"),
        "{r}"
    );
}
