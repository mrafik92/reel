//! The admin's allowed-email list for provider sign-in (#502).
//!
//! A listed email that a provider vouches for may make an account on its first sign-in, or join the
//! account already made from that entry with a second provider. After that, sign-in goes through
//! the linked `(issuer, subject)` as for every other account. The account keeps the email it joined
//! with, and can only start sessions while that email is listed.

use super::*;

/// One entry of the list, with the account made from it, if any.
#[derive(Debug, Clone)]
pub struct AllowedEmail {
    pub id: i64,
    pub email: String,
    pub created_at: i64,
    pub library_ids: Vec<i64>,
    pub all_libraries: bool,
    pub limits: Limits,
    pub perms: Permissions,
    /// The account made from this entry.
    pub user_id: Option<i64>,
    pub username: Option<String>,
    /// Names of the providers that account signs in with.
    pub providers: Vec<String>,
    /// When the account last signed in through a provider.
    pub last_used_at: Option<i64>,
}

/// Changes to an entry. They apply to the account made next, not to one that already exists.
#[derive(Debug, Clone, Default)]
pub struct AllowedEmailPatch {
    pub access: Option<LibraryAccess>,
    pub limits: Option<Limits>,
    pub perms: Option<Permissions>,
}

/// Trimmed and lower-cased, or an error if it doesn't look like an address.
pub fn normalize_email(raw: &str) -> AuthResult<String> {
    let e = raw.trim().to_lowercase();
    let bad = || AuthError::BadRequest("that isn't an email address".into());
    if e.chars().count() > 254 || e.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(bad());
    }
    let (local, domain) = e.split_once('@').ok_or_else(bad)?;
    if local.is_empty()
        || domain.contains('@')
        || !domain.contains('.')
        || domain.starts_with('.')
        || domain.ends_with('.')
    {
        return Err(bad());
    }
    Ok(e)
}

/// A free username from an email's local part: `maya.k@x.com` → `maya.k`, then `maya.k-2`, …
fn username_base(email: &str) -> String {
    let local = email.split('@').next().unwrap_or_default();
    let mut u: String = local
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .take(28)
        .collect();
    u = u.trim_matches(|c| matches!(c, '.' | '_' | '-')).to_string();
    if u.chars().count() < 3 {
        u = format!("user{u}");
    }
    u
}

const ENTRY_SELECT: &str = "SELECT a.id, a.email, a.created_at, a.library_ids, a.all_libraries, \
    a.limits_json, a.perms_json, u.id AS user_id, u.username, \
    (SELECT group_concat(DISTINCT p.name) FROM user_identities i \
        JOIN oidc_providers p ON p.id = i.provider_id WHERE i.user_id = u.id) AS providers, \
    (SELECT max(i.last_used_at) FROM user_identities i WHERE i.user_id = u.id) AS last_used_at \
    FROM allowed_emails a LEFT JOIN users u ON u.allowed_email = a.email";

fn entry_from_row(r: &SqliteRow) -> AllowedEmail {
    AllowedEmail {
        id: r.get("id"),
        email: r.get("email"),
        created_at: r.get("created_at"),
        library_ids: serde_json::from_str(&r.get::<String, _>("library_ids")).unwrap_or_default(),
        all_libraries: r.get::<i64, _>("all_libraries") != 0,
        limits: serde_json::from_str(&r.get::<String, _>("limits_json")).unwrap_or_default(),
        perms: r
            .get::<Option<String>, _>("perms_json")
            .and_then(|j| serde_json::from_str(&j).ok())
            .unwrap_or_default(),
        user_id: r.get("user_id"),
        username: r.get("username"),
        providers: r
            .get::<Option<String>, _>("providers")
            .map(|s| s.split(',').map(str::to_string).collect())
            .unwrap_or_default(),
        last_used_at: r.get("last_used_at"),
    }
}

impl AuthService {
    pub async fn list_allowed_emails(&self) -> AuthResult<Vec<AllowedEmail>> {
        let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "{ENTRY_SELECT} ORDER BY a.email"
        )))
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.iter().map(entry_from_row).collect())
    }

    pub async fn allowed_email(&self, id: i64) -> AuthResult<AllowedEmail> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "{ENTRY_SELECT} WHERE a.id = ?"
        )))
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .map(|r| entry_from_row(&r))
        .ok_or(AuthError::NotFound)
    }

    pub async fn add_allowed_email(
        &self,
        created_by: i64,
        email: &str,
        access: LibraryAccess,
        limits: Limits,
        perms: Permissions,
    ) -> AuthResult<AllowedEmail> {
        let email = normalize_email(email)?;
        let (all, ids) = access.into_parts();
        self.check_library_ids(&ids).await?;
        let id = sqlx::query(
            "INSERT INTO allowed_emails (email, created_by, library_ids, all_libraries, \
             limits_json, perms_json) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(&email)
        .bind(created_by)
        .bind(serde_json::to_string(&ids).unwrap_or_default())
        .bind(i64::from(all))
        .bind(serde_json::to_string(&limits).unwrap_or_default())
        .bind(serde_json::to_string(&perms).unwrap_or_default())
        .execute(&self.pool)
        .await
        .map_err(|e| {
            if is_unique(&e) {
                AuthError::Conflict("that email is already on the list".into())
            } else {
                e.into()
            }
        })?
        .last_insert_rowid();
        self.allowed_email(id).await
    }

    pub async fn update_allowed_email(
        &self,
        id: i64,
        p: AllowedEmailPatch,
    ) -> AuthResult<AllowedEmail> {
        let cur = self.allowed_email(id).await?;
        let (all, ids) = p
            .access
            .unwrap_or(LibraryAccess::new(cur.all_libraries, cur.library_ids))
            .into_parts();
        self.check_library_ids(&ids).await?;
        sqlx::query(
            "UPDATE allowed_emails SET library_ids = ?, all_libraries = ?, limits_json = ?, \
             perms_json = ? WHERE id = ?",
        )
        .bind(serde_json::to_string(&ids).unwrap_or_default())
        .bind(i64::from(all))
        .bind(serde_json::to_string(&p.limits.unwrap_or(cur.limits)).unwrap_or_default())
        .bind(serde_json::to_string(&p.perms.unwrap_or(cur.perms)).unwrap_or_default())
        .bind(id)
        .execute(&self.pool)
        .await?;
        self.allowed_email(id).await
    }

    /// Take an email off the list. The account made from it is signed out everywhere and can't
    /// sign in again until the email is listed again; it isn't deleted. Returns that account.
    pub async fn remove_allowed_email(&self, id: i64) -> AuthResult<Option<i64>> {
        let entry = self.allowed_email(id).await?;
        sqlx::query("DELETE FROM allowed_emails WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        if let Some(uid) = entry.user_id {
            self.revoke_all_sessions(uid).await?;
        }
        Ok(entry.user_id)
    }

    /// An account made from the list may only sign in while its email is listed. Every other
    /// account passes.
    pub(super) async fn allowed_to_sign_in(&self, user_id: i64) -> AuthResult<bool> {
        Ok(sqlx::query_scalar(
            "SELECT u.allowed_email IS NULL \
             OR EXISTS(SELECT 1 FROM allowed_emails a WHERE a.email = u.allowed_email) \
             FROM users u WHERE u.id = ?",
        )
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?
        .unwrap_or(false))
    }

    /// A provider sign-in that isn't linked yet: if the provider vouches for a listed email, link
    /// it to the account made from that entry, or make that account now. `None` when the list
    /// doesn't apply.
    pub async fn join_by_allowed_email(&self, id: &VerifiedIdentity) -> AuthResult<Option<i64>> {
        if !id.email_verified {
            return Ok(None);
        }
        let Some(email) = id.label.as_deref().and_then(|e| normalize_email(e).ok()) else {
            return Ok(None);
        };
        let row = sqlx::query("SELECT * FROM allowed_emails WHERE email = ?")
            .bind(&email)
            .fetch_optional(&self.pool)
            .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let entry_id: i64 = row.get("id");
        let all = row.get::<i64, _>("all_libraries") != 0;
        let ids: Vec<i64> =
            serde_json::from_str(&row.get::<String, _>("library_ids")).unwrap_or_default();
        let limits: Limits =
            serde_json::from_str(&row.get::<String, _>("limits_json")).unwrap_or_default();
        let perms: Permissions = row
            .get::<Option<String>, _>("perms_json")
            .and_then(|j| serde_json::from_str(&j).ok())
            .unwrap_or_default();

        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let existing: Option<(i64, String)> =
            sqlx::query_as("SELECT id, username FROM users WHERE allowed_email = ?")
                .bind(&email)
                .fetch_optional(&mut *tx)
                .await?;
        let (uid, username, action) = match existing {
            Some((uid, username)) => (uid, username, "allowed_email_link"),
            None => {
                let username = Self::free_username(&mut tx, &username_base(&email)).await?;
                let uid = self
                    .insert_user(
                        &mut tx,
                        &username,
                        password::NO_PASSWORD,
                        Role::User,
                        &limits,
                        &LibraryAccess::new(all, ids),
                    )
                    .await?;
                sqlx::query(
                    "UPDATE users SET iptv_access = ?, vod_access = ?, can_request = ?, \
                     can_cast = ?, allowed_email = ? WHERE id = ?",
                )
                .bind(i64::from(perms.iptv_access))
                .bind(i64::from(perms.vod_access))
                .bind(i64::from(perms.can_request))
                .bind(i64::from(perms.can_cast))
                .bind(&email)
                .bind(uid)
                .execute(&mut *tx)
                .await?;
                (uid, username, "allowed_email_join")
            }
        };
        Self::insert_identity(&mut tx, uid, id).await?;
        tx.commit().await?;
        self.audit(
            Some(uid),
            Some(&username),
            action,
            Some(&entry_id.to_string()),
            json!({"provider_id": id.provider_id}),
            None,
        )
        .await;
        Ok(Some(uid))
    }

    async fn free_username(conn: &mut sqlx::SqliteConnection, base: &str) -> AuthResult<String> {
        for n in 1..=99 {
            let candidate = if n == 1 {
                base.to_string()
            } else {
                format!("{base}-{n}")
            };
            let taken: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM users WHERE username = ? COLLATE NOCASE)",
            )
            .bind(&candidate)
            .fetch_one(&mut *conn)
            .await?;
            if !taken {
                return Ok(candidate);
            }
        }
        Err(AuthError::Conflict(
            "no free username for this email".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emails_are_trimmed_lowercased_and_checked() {
        assert_eq!(
            normalize_email("  Maya.K@Gmail.COM ").unwrap(),
            "maya.k@gmail.com"
        );
        for bad in [
            "",
            "maya",
            "@gmail.com",
            "maya@",
            "maya@gmail",
            "a b@x.com",
            "a@b@x.com",
            "a@.x",
            "a@x.",
        ] {
            assert!(normalize_email(bad).is_err(), "{bad:?} was accepted");
        }
    }

    #[test]
    fn usernames_come_from_the_local_part() {
        assert_eq!(username_base("maya.k@gmail.com"), "maya.k");
        assert_eq!(username_base("o+tag@x.com"), "otag");
        assert_eq!(username_base("ab@x.com"), "userab");
        assert_eq!(username_base("._x_.@x.com"), "userx");
        assert_eq!(
            username_base(&format!("{}@x.com", "a".repeat(60))).len(),
            28
        );
    }
}
