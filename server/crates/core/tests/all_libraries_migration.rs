//! Migration 0031 (#412): the web app saved "All libraries" as an empty grant set, which the
//! server read as no library. Existing accounts and open invites without grants become "all".

use std::{borrow::Cow, str::FromStr};

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

#[tokio::test]
async fn empty_grants_become_all_libraries() {
    let opts = SqliteConnectOptions::from_str("sqlite::memory:")
        .unwrap()
        .foreign_keys(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(opts)
        .await
        .unwrap();
    let full = sqlx::migrate!("./migrations");
    let mut before = sqlx::migrate!("./migrations");
    before.migrations = Cow::Owned(
        full.migrations
            .iter()
            .filter(|m| m.version < 31)
            .cloned()
            .collect(),
    );
    before.run(&pool).await.unwrap();

    for q in [
        "INSERT INTO users (id, username, password_hash, role) VALUES \
         (10, 'all', 'h', 'user'), (11, 'some', 'h', 'user')",
        "INSERT INTO libraries (id, name, kind) VALUES (1, 'Movies', 'movies')",
        "INSERT INTO library_access (user_id, library_id) VALUES (11, 1)",
        "INSERT INTO invites (code, created_by, library_ids, used_by) VALUES \
         ('open-all', 10, '[]', NULL), ('open-some', 10, '[1]', NULL), ('used', 10, '[]', 11)",
    ] {
        sqlx::query(q).execute(&pool).await.unwrap();
    }

    full.run(&pool).await.unwrap();

    let users: Vec<(String, i64)> =
        sqlx::query_as("SELECT username, all_libraries FROM users WHERE id >= 10 ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(users, [("all".into(), 1), ("some".into(), 0)]);
    let invites: Vec<(String, i64)> =
        sqlx::query_as("SELECT code, all_libraries FROM invites ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        invites,
        [
            ("open-all".into(), 1),
            ("open-some".into(), 0),
            ("used".into(), 0)
        ]
    );
}
