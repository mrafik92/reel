use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::TryRng;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Row, SqlitePool, sqlite::SqliteRow};

use crate::{
    AuditEntry, AuthError, AuthResult, Device, Invite, InviteInfo, LibraryAccess, LimiterConfig,
    Limits, NewUser, Permissions, RateLimiter, Role, SessionInfo, User, UserPatch,
    password::{self, HashParams},
    signing::{UrlSigner, now_unix},
};

mod allowed;
mod device;
mod identity;
mod mfa;
pub use allowed::{AllowedEmail, AllowedEmailPatch, normalize_email};
pub use device::{DevicePairing, PairingInfo};
pub use identity::{
    LinkedIdentity, NewOidcProvider, OidcProvider, OidcProviderPatch, VerifiedIdentity,
};
pub use mfa::{MfaChallenge, MfaProof, MfaStatus, PasskeyInfo, TotpEnrollment};

/// Don't rewrite the session row more often than this.
const TOUCH_INTERVAL: i64 = 60;

#[derive(Debug, Clone)]
pub struct AuthOptions {
    /// Sliding session lifetime.
    pub session_ttl: Duration,
    pub hash: HashParams,
    pub limiter: LimiterConfig,
    /// Argon2 hashes/verifications running at once; more are refused (429) instead of queued.
    pub max_concurrent_hashes: usize,
    /// Sessions end this long after login no matter how often they are used.
    pub absolute_session_ttl: Duration,
    /// Public base URL; its host is the WebAuthn relying party. `None` turns passkeys off.
    pub public_url: Option<String>,
    /// How long a TV's sign-in code stays valid.
    pub device_code_ttl: Duration,
    /// Shortest time between a TV's polls.
    pub device_poll_interval: Duration,
}

impl Default for AuthOptions {
    fn default() -> Self {
        Self {
            session_ttl: Duration::from_secs(30 * 24 * 3600),
            hash: HashParams::default(),
            limiter: LimiterConfig::default(),
            max_concurrent_hashes: 4,
            absolute_session_ttl: Duration::from_secs(90 * 24 * 3600),
            public_url: None,
            device_code_ttl: Duration::from_secs(10 * 60),
            device_poll_interval: Duration::from_secs(4),
        }
    }
}

#[derive(Debug, Clone)]
pub struct LoginOutcome {
    /// Opaque bearer token; shown once, only its SHA-256 is stored.
    pub token: String,
    pub user: User,
    pub expires_at: i64,
    /// The password that just signed in wouldn't be accepted today (#148): nudge a change.
    pub password_weak: bool,
}

#[derive(Default)]
struct LoginAudit {
    seen: HashMap<String, Instant>,
    last_sweep: Option<Instant>,
}

#[derive(Clone)]
pub struct AuthService {
    pool: SqlitePool,
    key: Arc<[u8]>,
    limiter: Arc<RateLimiter>,
    opts: Arc<AuthOptions>,
    dummy: Arc<std::sync::OnceLock<String>>,
    hash_slots: Arc<tokio::sync::Semaphore>,
    /// Per-user signed-URL epochs (bumped to revoke every URL signed before).
    epochs: Arc<std::sync::RwLock<std::collections::HashMap<i64, i64>>>,
    /// One-time token printed at first boot: required for `/setup` from non-LAN clients.
    setup_token: Arc<std::sync::Mutex<Option<String>>>,
    login_audit: Arc<Mutex<LoginAudit>>,
    mfa: Arc<mfa::MfaState>,
    devices: Arc<device::DeviceState>,
}

/// Rate-limit bucket of a client address: IPv6 clients share a /64.
pub fn ip_bucket(ip: Option<&str>) -> String {
    let Some(raw) = ip else {
        return "unknown".into();
    };
    match raw.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V6(v6)) => {
            let s = v6.segments();
            format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
        }
        Ok(a) => a.to_string(),
        Err(_) => raw.chars().take(64).collect(),
    }
}

fn random_b64(n: usize) -> String {
    let mut b = vec![0u8; n];
    rand::rngs::SysRng
        .try_fill_bytes(&mut b)
        .expect("OS random number generator");
    URL_SAFE_NO_PAD.encode(b)
}

fn hash_token(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Load the HMAC signing key from `path` (hex), generating and persisting one if absent.
///
/// The key file is written atomically as `0600` (and its directory created `0700`), so it is never readable
/// by other users; an existing key with looser permissions is tightened (#14).
pub fn load_or_create_signing_key(path: &Path) -> Vec<u8> {
    if let Ok(s) = std::fs::read_to_string(path) {
        let hex = s.trim();
        let bytes: Option<Vec<u8>> = (0..hex.len() / 2)
            .map(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).ok())
            .collect();
        if let Some(b) = bytes.filter(|b| b.len() >= 32) {
            reel_core::fsperm::repair(path);
            return b;
        }
    }
    let mut key = vec![0u8; 32];
    rand::rngs::SysRng
        .try_fill_bytes(&mut key)
        .expect("OS random number generator");
    let hex: String = key.iter().map(|b| format!("{b:02x}")).collect();
    let write = || -> std::io::Result<()> {
        if let Some(d) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
            reel_core::fsperm::create_private_dir_all(d)?;
        }
        reel_core::fsperm::write_private(path, hex.as_bytes())
    };
    if let Err(e) = write() {
        tracing::warn!("cannot persist signing key at {}: {e}", path.display());
    }
    key
}

fn validate_username(u: &str) -> AuthResult<String> {
    let u = u.trim();
    let ok = (3..=32).contains(&u.chars().count())
        && u.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if ok {
        Ok(u.to_string())
    } else {
        Err(AuthError::BadRequest(
            "username must be 3-32 characters: letters, digits, '.', '_' or '-'".into(),
        ))
    }
}

const USER_SELECT: &str = "SELECT u.sign_epoch, u.id, u.username, u.role, u.disabled, u.created_at, \
    l.max_streams, l.max_transcodes, l.max_bitrate_kbps, l.request_quota_movies, \
    l.request_quota_tv, l.quota_window_days, l.auto_approve, \
    u.iptv_access, u.vod_access, u.can_request, u.can_cast, u.all_libraries, u.allowed_email \
    FROM users u LEFT JOIN user_limits l ON l.user_id = u.id";

fn user_from_row(r: &SqliteRow) -> User {
    User {
        id: r.get("id"),
        username: r.get("username"),
        role: Role::parse(&r.get::<String, _>("role")),
        disabled: r.get::<i64, _>("disabled") != 0,
        created_at: r.get("created_at"),
        limits: Limits {
            max_streams: r.get("max_streams"),
            max_transcodes: r.get("max_transcodes"),
            max_bitrate_kbps: r.get("max_bitrate_kbps"),
            request_quota_movies: r.get("request_quota_movies"),
            request_quota_tv: r.get("request_quota_tv"),
            quota_window_days: r.get::<Option<i64>, _>("quota_window_days").unwrap_or(7),
            auto_approve: r.get::<Option<i64>, _>("auto_approve").unwrap_or(0) != 0,
        },
        perms: Permissions {
            iptv_access: r.get::<i64, _>("iptv_access") != 0,
            vod_access: r.get::<i64, _>("vod_access") != 0,
            can_request: r.get::<i64, _>("can_request") != 0,
            can_cast: r.get::<i64, _>("can_cast") != 0,
        },
        all_libraries: r.get::<i64, _>("all_libraries") != 0,
        allowed_email: r.get("allowed_email"),
        admin_powers: false,
    }
}

fn session_from_row(r: &SqliteRow) -> SessionInfo {
    SessionInfo {
        id: r.get("id"),
        user_id: r.get("user_id"),
        device_id: r.get("device_id"),
        device_name: r.get("device_name"),
        client: r.get("client"),
        ip: r.get("ip"),
        last_seen: r.get("last_seen"),
        expires_at: r.get("expires_at"),
    }
}

fn is_unique(e: &sqlx::Error) -> bool {
    matches!(e, sqlx::Error::Database(d) if d.is_unique_violation())
}

impl AuthService {
    pub fn new(pool: SqlitePool, opts: AuthOptions, signing_key: Vec<u8>) -> Self {
        Self {
            pool,
            key: signing_key.into(),
            limiter: Arc::new(RateLimiter::new(opts.limiter.clone())),
            hash_slots: Arc::new(tokio::sync::Semaphore::new(
                opts.max_concurrent_hashes.max(1),
            )),
            mfa: Arc::new(mfa::MfaState::new(opts.public_url.as_deref())),
            devices: Arc::default(),
            opts: Arc::new(opts),
            dummy: Arc::default(),
            epochs: Arc::default(),
            setup_token: Arc::default(),
            login_audit: Arc::default(),
        }
    }

    pub fn limiter(&self) -> &RateLimiter {
        &self.limiter
    }

    pub fn signing_key(&self) -> &[u8] {
        &self.key
    }

    /// Current signed-URL epoch of a user (0 until it was ever bumped).
    pub fn epoch(&self, user_id: i64) -> i64 {
        self.epochs
            .read()
            .unwrap()
            .get(&user_id)
            .copied()
            .unwrap_or(0)
    }

    /// Load the persisted epochs (call once at startup).
    pub async fn load_epochs(&self) -> AuthResult<()> {
        let rows: Vec<(i64, i64)> =
            sqlx::query_as("SELECT id, sign_epoch FROM users WHERE sign_epoch != 0")
                .fetch_all(&self.pool)
                .await?;
        self.epochs.write().unwrap().extend(rows);
        Ok(())
    }

    /// Invalidate every signed URL issued to `user_id` so far.
    pub async fn bump_epoch(&self, user_id: i64) -> AuthResult<()> {
        let epoch: Option<i64> = sqlx::query_scalar(
            "UPDATE users SET sign_epoch = sign_epoch + 1 WHERE id = ? RETURNING sign_epoch",
        )
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?;
        if let Some(epoch) = epoch {
            self.remember_epoch(user_id, epoch);
        }
        Ok(())
    }

    fn remember_epoch(&self, user_id: i64, epoch: i64) {
        let mut epochs = self.epochs.write().unwrap();
        let current = epochs.entry(user_id).or_insert(0);
        *current = (*current).max(epoch);
    }

    /// URL signer for `user_id`. With `session`, the URLs stop working when that session is
    /// signed out or revoked; without it they last until they expire or the epoch is bumped.
    pub fn signer(&self, user_id: i64, session: Option<i64>) -> UrlSigner {
        UrlSigner::new(self.key.clone(), user_id, session, self.epoch(user_id))
    }

    /// Verify a `(scope, user, session, exp, sig)` capability and return the (enabled) user it
    /// names. A session-bound URL also needs its session to be signed in still.
    pub async fn verify_signature(
        &self,
        scope: &str,
        user_id: i64,
        session: Option<i64>,
        exp: i64,
        sig: &str,
    ) -> AuthResult<User> {
        let epoch = self.epoch(user_id);
        if !crate::signing::verify(
            &self.key,
            scope,
            user_id,
            session,
            epoch,
            exp,
            sig,
            now_unix(),
        ) {
            return Err(AuthError::Unauthorized);
        }
        if let Some(sid) = session
            && !self.session_valid(sid, user_id).await
        {
            return Err(AuthError::Unauthorized);
        }
        // A revocation transaction can commit just before its task updates the epoch cache.
        let row = sqlx::query(sqlx::AssertSqlSafe(format!("{USER_SELECT} WHERE u.id = ?")))
            .bind(user_id)
            .fetch_optional(&self.pool)
            .await?;
        match row {
            Some(row) if row.get::<i64, _>("sign_epoch") == epoch => {
                let user = user_from_row(&row);
                if user.disabled {
                    return Err(AuthError::Unauthorized);
                }
                Ok(user)
            }
            _ => Err(AuthError::Unauthorized),
        }
    }

    /// Take a hashing slot or fail at once (429): a flood of logins must not queue up memory-hard
    /// Argon2 work.
    fn hash_slot(&self) -> AuthResult<tokio::sync::OwnedSemaphorePermit> {
        self.hash_slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| AuthError::Locked(Duration::from_secs(2)))
    }

    async fn hash_pw(&self, password: &str) -> AuthResult<String> {
        let slot = self.hash_slot()?;
        let (p, params) = (password.to_string(), self.opts.hash);
        let r = tokio::task::spawn_blocking(move || password::hash(&p, params))
            .await
            .map_err(|e| AuthError::Internal(e.to_string()))?;
        drop(slot);
        r
    }

    async fn verify_pw(&self, password: &str, phc: &str) -> AuthResult<bool> {
        let slot = self.hash_slot()?;
        let (p, h) = (password.to_string(), phc.to_string());
        let r = tokio::task::spawn_blocking(move || password::verify(&p, &h))
            .await
            .unwrap_or(false);
        drop(slot);
        Ok(r)
    }

    /// Hash verified for unknown usernames (same cost as real ones).
    async fn dummy_hash(&self) -> String {
        if let Some(h) = self.dummy.get() {
            return h.clone();
        }
        let params = self.opts.hash;
        let h = tokio::task::spawn_blocking(move || password::hash("reel-dummy-password", params))
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or_default();
        self.dummy.get_or_init(|| h).clone()
    }

    // ───────────── setup ─────────────

    /// True until an account with a password exists (the seeded admin has none).
    pub async fn needs_setup(&self) -> AuthResult<bool> {
        let n: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE password_hash != '!'")
            .fetch_one(&self.pool)
            .await?;
        Ok(n == 0)
    }

    /// Claim the seeded admin account. Fails with `Conflict` once any password account exists.
    /// Generate (once) the setup token while setup is still pending; the caller logs it.
    pub async fn ensure_setup_token(&self) -> AuthResult<Option<String>> {
        if !self.needs_setup().await? {
            return Ok(None);
        }
        let mut g = self.setup_token.lock().unwrap();
        Ok(Some(g.get_or_insert_with(|| random_b64(18)).clone()))
    }

    /// Constant-time check of a presented setup token.
    pub fn setup_token_ok(&self, presented: Option<&str>) -> bool {
        let g = self.setup_token.lock().unwrap();
        match (g.as_deref(), presented) {
            (Some(t), Some(p)) => {
                let (a, b) = (Sha256::digest(t.as_bytes()), Sha256::digest(p.as_bytes()));
                a.iter()
                    .zip(b.iter())
                    .fold(0u8, |acc, (x, y)| acc | (x ^ y))
                    == 0
            }
            _ => false,
        }
    }

    pub async fn setup(&self, username: &str, password: &str) -> AuthResult<User> {
        // cheapest checks first: no Argon2 work once setup is done or for bad input
        if !self.needs_setup().await? {
            return Err(AuthError::Conflict("setup was already completed".into()));
        }
        let username = validate_username(username)?;
        password::check_policy(password, Some(&username))?;
        let hash = self.hash_pw(password).await?;
        let claimed = sqlx::query(
            "UPDATE users SET username = ?, password_hash = ?, role = 'admin', disabled = 0 \
             WHERE id = 1 AND password_hash = '!' \
             AND NOT EXISTS (SELECT 1 FROM users WHERE password_hash != '!')",
        )
        .bind(&username)
        .bind(&hash)
        .execute(&self.pool)
        .await?
        .rows_affected();
        let id = if claimed == 1 {
            1
        } else if self.needs_setup().await? {
            // No seeded row (custom DB): create the admin.
            sqlx::query("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')")
                .bind(&username)
                .bind(&hash)
                .execute(&self.pool)
                .await?
                .last_insert_rowid()
        } else {
            return Err(AuthError::Conflict("setup was already completed".into()));
        };
        *self.setup_token.lock().unwrap() = None;
        self.audit(Some(id), Some(&username), "setup", None, Value::Null, None)
            .await;
        self.get_user(id).await?.ok_or(AuthError::NotFound)
    }

    // ───────────── sessions ─────────────

    async fn create_session(&self, user_id: i64, dev: &Device) -> AuthResult<(String, i64)> {
        // Every sign-in path ends here: an account whose email was taken off the list stops (#502).
        if !self.allowed_to_sign_in(user_id).await? {
            return Err(AuthError::Unauthorized);
        }
        let token = random_b64(32);
        let now = now_unix();
        let abs = now + self.opts.absolute_session_ttl.as_secs() as i64;
        let expires = (now + self.opts.session_ttl.as_secs() as i64).min(abs);
        if let Some(d) = &dev.device_id {
            // One session per device: re-login replaces the previous token.
            sqlx::query("DELETE FROM sessions_auth WHERE user_id = ? AND device_id = ?")
                .bind(user_id)
                .bind(d)
                .execute(&self.pool)
                .await?;
        }
        sqlx::query(
            "INSERT INTO sessions_auth (user_id, token_hash, device_id, device_name, client, ip, \
             last_seen, expires_at, abs_expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(user_id)
        .bind(hash_token(&token))
        .bind(&dev.device_id)
        .bind(&dev.device_name)
        .bind(&dev.client)
        .bind(&dev.ip)
        .bind(now)
        .bind(expires)
        .bind(abs)
        .execute(&self.pool)
        .await?;
        Ok((token, expires))
    }

    /// Reserve one audit entry per key per minute. At capacity, drop new entries until
    /// existing keys expire, so eviction cannot reset an active sampling window.
    fn should_audit_login(&self, key: String) -> bool {
        let mut audit = self.login_audit.lock().unwrap();
        let now = Instant::now();
        let recent = |at| now.duration_since(at) < Duration::from_secs(60);
        if audit.last_sweep.is_none_or(|at| !recent(at)) {
            audit.seen.retain(|_, at| recent(*at));
            audit.last_sweep = Some(now);
        }
        if audit.seen.get(&key).is_some_and(|at| recent(*at)) || audit.seen.len() >= 20_000 {
            return false;
        }
        audit.seen.insert(key, now);
        true
    }

    /// Sample failed authentication attempts per action, username and IP bucket.
    async fn audit_failure(&self, action: &str, name: &str, ip: Option<&str>) {
        let key = format!("{action}|{}|{}", name.to_lowercase(), ip_bucket(ip));
        if self.should_audit_login(key) {
            self.audit(None, Some(name), action, None, Value::Null, ip)
                .await;
        }
    }

    pub async fn login(
        &self,
        username: &str,
        password: &str,
        dev: Device,
    ) -> AuthResult<LoginOutcome> {
        let bucket = ip_bucket(dev.ip.as_deref());
        let ip_key = format!("ip:{bucket}");
        let ip_max = self.opts.limiter.ip_max_failures;
        let user_max = self.opts.limiter.user_max_failures;
        // bounded inputs before anything is keyed, hashed or audited
        let name: String = username.trim().chars().take(32).collect();
        let lname = name.to_lowercase();
        if username.trim().chars().count() > 32 || password.len() > 256 {
            if let Err(wait) = self.limiter.reserve(&ip_key, ip_max) {
                return Err(AuthError::Locked(wait));
            }
            return Err(AuthError::InvalidCredentials);
        }
        // lock key = (username, ip): someone on the internet cannot keep the admin locked out
        let user_key = format!("user:{lname}|{bucket}");
        let global_key = format!("uname:{lname}");
        // check + count atomically BEFORE verifying: parallel guesses cannot exceed the window
        for (k, max) in [(&ip_key, ip_max), (&user_key, user_max)] {
            if let Err(wait) = self.limiter.reserve(k, max) {
                if k == &user_key {
                    self.limiter.refund(&ip_key, ip_max);
                }
                if self.should_audit_login(format!("locked|{bucket}")) {
                    self.audit(
                        None,
                        Some(&name),
                        "login_locked",
                        None,
                        json!({"retry_after_s": wait.as_secs()}),
                        dev.ip.as_deref(),
                    )
                    .await;
                }
                return Err(AuthError::Locked(wait));
            }
        }
        let give_back = || {
            self.limiter.refund(&ip_key, ip_max);
            self.limiter.refund(&user_key, user_max);
        };
        // soft global pressure on a username: a short delay, never a lock
        let pressure = self.limiter.failures(&global_key);
        if pressure >= 10 {
            tokio::time::sleep(Duration::from_millis(
                250 * u64::from((pressure - 9).min(8)),
            ))
            .await;
        }
        let row = sqlx::query(sqlx::AssertSqlSafe(format!(
            "{USER_SELECT} WHERE u.username = ?"
        )))
        .bind(name.as_str())
        .fetch_optional(&self.pool)
        .await?;
        let (user, phc) = match &row {
            Some(r) => (
                Some(user_from_row(r)),
                sqlx::query_scalar::<_, String>("SELECT password_hash FROM users WHERE id = ?")
                    .bind(r.get::<i64, _>("id"))
                    .fetch_one(&self.pool)
                    .await?,
            ),
            None => (None, self.dummy_hash().await),
        };
        // an account without a password costs the same as a wrong guess, and can never match
        let has_password = phc != password::NO_PASSWORD;
        let phc = if has_password {
            phc
        } else {
            self.dummy_hash().await
        };
        // Always verify (against a dummy hash for unknown users) to equalize timing.
        let ok = match self.verify_pw(password, &phc).await {
            Ok(v) => v,
            Err(e) => {
                // saturated: nothing was guessed
                give_back();
                return Err(e);
            }
        };
        match user {
            Some(u) if ok && has_password && !u.disabled => {
                give_back();
                let password_weak = password::check_policy(password, Some(&u.username)).is_err();
                if self.has_second_factor(u.id).await? {
                    // failure counters are cleared only once the second factor passes too
                    let c = self.issue_challenge(&u, &dev, password_weak).await?;
                    return Err(AuthError::SecondFactorRequired(c));
                }
                self.limiter.clear(&user_key);
                self.limiter.clear(&global_key);
                let (token, expires_at) = self.create_session(u.id, &dev).await?;
                Ok(LoginOutcome {
                    token,
                    user: u,
                    expires_at,
                    password_weak,
                })
            }
            _ => {
                // the attempt was already counted
                self.limiter.soft_fail(&global_key);
                self.audit_failure("login_failure", &name, dev.ip.as_deref())
                    .await;
                Err(AuthError::InvalidCredentials)
            }
        }
    }

    /// Resolve a bearer token; extends the session (sliding expiry).
    pub async fn authenticate(&self, token: &str) -> AuthResult<(User, SessionInfo)> {
        let row = sqlx::query(
            "SELECT id, user_id, device_id, device_name, client, ip, last_seen, expires_at, \
             abs_expires_at FROM sessions_auth WHERE token_hash = ?",
        )
        .bind(hash_token(token))
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AuthError::Unauthorized)?;
        let mut s = session_from_row(&row);
        let now = now_unix();
        let abs: Option<i64> = row.get("abs_expires_at");
        if s.expires_at.is_some_and(|e| e <= now) || abs.is_some_and(|a| a <= now) {
            let _ = sqlx::query("DELETE FROM sessions_auth WHERE id = ?")
                .bind(s.id)
                .execute(&self.pool)
                .await;
            return Err(AuthError::Unauthorized);
        }
        let user = match self.get_user(s.user_id).await? {
            Some(u) if !u.disabled => u,
            _ => return Err(AuthError::Unauthorized),
        };
        if now - s.last_seen >= TOUCH_INTERVAL {
            let mut expires = now + self.opts.session_ttl.as_secs() as i64;
            if let Some(a) = abs {
                expires = expires.min(a);
            }
            sqlx::query("UPDATE sessions_auth SET last_seen = ?, expires_at = ? WHERE id = ?")
                .bind(now)
                .bind(expires)
                .bind(s.id)
                .execute(&self.pool)
                .await?;
            s.last_seen = now;
            s.expires_at = Some(expires);
        }
        Ok((user, s))
    }

    /// Is this auth session still usable (not revoked / expired, user not disabled)? Used to cut
    /// long-lived sockets when access is withdrawn. Does not extend the session.
    pub async fn session_valid(&self, session_id: i64, user_id: i64) -> bool {
        let now = now_unix();
        let row: Option<(Option<i64>, Option<i64>, i64)> = sqlx::query_as(
            "SELECT s.expires_at, s.abs_expires_at, u.disabled FROM sessions_auth s \
             JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.user_id = ?",
        )
        .bind(session_id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await
        .ok()
        .flatten();
        matches!(row, Some((exp, abs, 0)) if exp.is_none_or(|e| e > now) && abs.is_none_or(|a| a > now))
    }

    pub async fn logout(&self, session_id: i64) -> AuthResult<()> {
        self.remove_session(session_id, None).await?;
        Ok(())
    }

    pub async fn list_sessions(&self, user_id: i64) -> AuthResult<Vec<SessionInfo>> {
        let rows = sqlx::query(
            "SELECT id, user_id, device_id, device_name, client, ip, last_seen, expires_at \
             FROM sessions_auth WHERE user_id = ? ORDER BY last_seen DESC, id DESC",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.iter().map(session_from_row).collect())
    }

    /// Revoke one of `user_id`'s sessions.
    pub async fn revoke_session(&self, user_id: i64, session_id: i64) -> AuthResult<()> {
        self.remove_session(session_id, Some(user_id))
            .await?
            .then_some(())
            .ok_or(AuthError::NotFound)
    }

    /// Delete a session; its session-bound signed URLs stop working with it (#128).
    async fn remove_session(&self, session_id: i64, owner: Option<i64>) -> AuthResult<bool> {
        let n =
            sqlx::query("DELETE FROM sessions_auth WHERE id = ? AND (? IS NULL OR user_id = ?)")
                .bind(session_id)
                .bind(owner)
                .bind(owner)
                .execute(&self.pool)
                .await?
                .rows_affected();
        Ok(n > 0)
    }

    /// Revoke every session of a user; returns how many.
    pub async fn revoke_all_sessions(&self, user_id: i64) -> AuthResult<u64> {
        let n = sqlx::query("DELETE FROM sessions_auth WHERE user_id = ?")
            .bind(user_id)
            .execute(&self.pool)
            .await?
            .rows_affected();
        self.drop_pending_logins(user_id);
        self.bump_epoch(user_id).await?;
        Ok(n)
    }

    pub async fn change_password(
        &self,
        user_id: i64,
        current: &str,
        new: &str,
        keep_session: Option<i64>,
    ) -> AuthResult<()> {
        let (username, phc): (String, String) =
            sqlx::query_as("SELECT username, password_hash FROM users WHERE id = ?")
                .bind(user_id)
                .fetch_optional(&self.pool)
                .await?
                .ok_or(AuthError::NotFound)?;
        if phc == password::NO_PASSWORD {
            return Err(AuthError::Conflict("this account has no password".into()));
        }
        password::check_policy(new, Some(&username))?;
        if !self.verify_pw(current, &phc).await? {
            return Err(AuthError::InvalidCredentials);
        }
        let hash = self.hash_pw(new).await?;
        sqlx::query("UPDATE users SET password_hash = ? WHERE id = ?")
            .bind(hash)
            .bind(user_id)
            .execute(&self.pool)
            .await?;
        sqlx::query("DELETE FROM sessions_auth WHERE user_id = ? AND id != ?")
            .bind(user_id)
            .bind(keep_session.unwrap_or(-1))
            .execute(&self.pool)
            .await?;
        self.drop_pending_logins(user_id);
        self.bump_epoch(user_id).await?;
        Ok(())
    }

    // ───────────── users ─────────────

    pub async fn get_user(&self, id: i64) -> AuthResult<Option<User>> {
        Ok(
            sqlx::query(sqlx::AssertSqlSafe(format!("{USER_SELECT} WHERE u.id = ?")))
                .bind(id)
                .fetch_optional(&self.pool)
                .await?
                .map(|r| user_from_row(&r)),
        )
    }

    /// Accounts that can sign in (excludes the unclaimed seeded admin).
    pub async fn list_users(&self) -> AuthResult<Vec<User>> {
        let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "{USER_SELECT} WHERE u.password_hash != '!' ORDER BY u.id"
        )))
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.iter().map(user_from_row).collect())
    }

    /// Library ids the user was granted explicitly (irrelevant for admins and accounts with all
    /// libraries).
    pub async fn library_ids(&self, user_id: i64) -> AuthResult<Vec<i64>> {
        Ok(sqlx::query_scalar(
            "SELECT library_id FROM library_access WHERE user_id = ? ORDER BY library_id",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?)
    }

    /// May `user` open titles in `library_id`? The one library rule (A134): admins and accounts
    /// with all libraries see every library, everyone else the libraries granted in
    /// `library_access`. `require_library` and the watch-together invite list (#419) both ask
    /// this, so the two can't drift apart.
    pub async fn sees_library(&self, user: &User, library_id: i64) -> AuthResult<bool> {
        if user.sees_all_libraries() {
            return Ok(true);
        }
        let ok: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM library_access WHERE user_id = ? AND library_id = ?")
                .bind(user.id)
                .bind(library_id)
                .fetch_optional(&self.pool)
                .await?;
        Ok(ok.is_some())
    }

    /// Enabled accounts that can open titles in `library_id` ([`Self::sees_library`]), by id.
    pub async fn users_seeing_library(&self, library_id: i64) -> AuthResult<Vec<User>> {
        let mut out = Vec::new();
        for u in self.list_users().await? {
            if !u.disabled && self.sees_library(&u, library_id).await? {
                out.push(u);
            }
        }
        Ok(out)
    }

    /// Libraries visible to `user`: `None` = all (admins and accounts with all libraries).
    pub async fn visible_libraries(&self, user: &User) -> AuthResult<Option<Vec<i64>>> {
        if user.sees_all_libraries() {
            return Ok(None);
        }
        Ok(Some(self.library_ids(user.id).await?))
    }

    async fn upsert_limits(
        tx: &mut sqlx::SqliteConnection,
        user_id: i64,
        l: &Limits,
    ) -> AuthResult<()> {
        sqlx::query(
            "INSERT INTO user_limits (user_id, max_streams, max_transcodes, max_bitrate_kbps, \
             request_quota_movies, request_quota_tv, quota_window_days, auto_approve) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?) \
             ON CONFLICT(user_id) DO UPDATE SET max_streams = excluded.max_streams, \
             max_transcodes = excluded.max_transcodes, max_bitrate_kbps = excluded.max_bitrate_kbps, \
             request_quota_movies = excluded.request_quota_movies, \
             request_quota_tv = excluded.request_quota_tv, \
             quota_window_days = excluded.quota_window_days, auto_approve = excluded.auto_approve",
        )
        .bind(user_id)
        .bind(l.max_streams)
        .bind(l.max_transcodes)
        .bind(l.max_bitrate_kbps)
        .bind(l.request_quota_movies)
        .bind(l.request_quota_tv)
        .bind(l.quota_window_days.max(1))
        .bind(i64::from(l.auto_approve))
        .execute(&mut *tx)
        .await?;
        Ok(())
    }

    /// Replaces the user's library access.
    async fn set_access(
        tx: &mut sqlx::SqliteConnection,
        user_id: i64,
        access: &LibraryAccess,
    ) -> AuthResult<()> {
        let (all, libs) = match access {
            LibraryAccess::All => (true, &[][..]),
            LibraryAccess::Only(ids) => (false, &ids[..]),
        };
        sqlx::query("UPDATE users SET all_libraries = ? WHERE id = ?")
            .bind(i64::from(all))
            .bind(user_id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM library_access WHERE user_id = ?")
            .bind(user_id)
            .execute(&mut *tx)
            .await?;
        for l in libs {
            let r = sqlx::query(
                "INSERT OR IGNORE INTO library_access (user_id, library_id) VALUES (?, ?)",
            )
            .bind(user_id)
            .bind(l)
            .execute(&mut *tx)
            .await;
            if matches!(&r, Err(sqlx::Error::Database(d)) if d.is_foreign_key_violation()) {
                return Err(AuthError::BadRequest(format!("library {l} does not exist")));
            }
            r?;
        }
        Ok(())
    }

    pub async fn create_user(&self, nu: NewUser) -> AuthResult<User> {
        let username = validate_username(&nu.username)?;
        password::check_policy(&nu.password, Some(&username))?;
        let hash = self.hash_pw(&nu.password).await?;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let id = self
            .insert_user(
                &mut tx,
                &username,
                &hash,
                nu.role,
                &nu.limits,
                &LibraryAccess::new(nu.all_libraries, nu.library_ids),
            )
            .await?;
        tx.commit().await?;
        self.get_user(id).await?.ok_or(AuthError::NotFound)
    }

    async fn insert_user(
        &self,
        tx: &mut sqlx::SqliteConnection,
        username: &str,
        hash: &str,
        role: Role,
        limits: &Limits,
        access: &LibraryAccess,
    ) -> AuthResult<i64> {
        let id = sqlx::query("INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)")
            .bind(username)
            .bind(hash)
            .bind(role.as_str())
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                if is_unique(&e) {
                    AuthError::Conflict("username is already taken".into())
                } else {
                    e.into()
                }
            })?
            .last_insert_rowid();
        Self::upsert_limits(tx, id, limits).await?;
        Self::set_access(tx, id, access).await?;
        Ok(id)
    }

    async fn other_enabled_admins(&self, except: i64) -> AuthResult<i64> {
        Ok(sqlx::query_scalar(
            "SELECT count(*) FROM users WHERE role = 'admin' AND disabled = 0 \
             AND password_hash != '!' AND id != ?",
        )
        .bind(except)
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn update_user(&self, id: i64, p: UserPatch) -> AuthResult<User> {
        let cur = self.get_user(id).await?.ok_or(AuthError::NotFound)?;
        let loses_admin = cur.has_admin_role()
            && !cur.disabled
            && (p.role == Some(Role::User) || p.disabled == Some(true));
        if loses_admin && self.other_enabled_admins(id).await? == 0 {
            return Err(AuthError::Conflict(
                "cannot demote or disable the last admin".into(),
            ));
        }
        let username = match &p.username {
            Some(u) => validate_username(u)?,
            None => cur.username.clone(),
        };
        let hash = match &p.password {
            Some(pw) => {
                if !self.has_password(id).await? {
                    return Err(AuthError::Conflict(
                        "this account signs in through its provider and has no password".into(),
                    ));
                }
                password::check_policy(pw, Some(&username))?;
                Some(self.hash_pw(pw).await?)
            }
            None => None,
        };
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query("UPDATE users SET username = ?, role = ?, disabled = ? WHERE id = ?")
            .bind(&username)
            .bind(p.role.unwrap_or(cur.role).as_str())
            .bind(i64::from(p.disabled.unwrap_or(cur.disabled)))
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|e| {
                if is_unique(&e) {
                    AuthError::Conflict("username is already taken".into())
                } else {
                    e.into()
                }
            })?;
        if let Some(h) = &hash {
            sqlx::query("UPDATE users SET password_hash = ? WHERE id = ?")
                .bind(h)
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        if let Some(l) = &p.limits {
            Self::upsert_limits(&mut tx, id, l).await?;
        }
        match (p.all_libraries, &p.library_ids) {
            (Some(true), _) => Self::set_access(&mut tx, id, &LibraryAccess::All).await?,
            (_, Some(libs)) => {
                Self::set_access(&mut tx, id, &LibraryAccess::Only(libs.clone())).await?
            }
            (Some(false), None) => {
                sqlx::query("UPDATE users SET all_libraries = 0 WHERE id = ?")
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
            }
            (None, None) => {}
        }
        if let Some(pm) = &p.perms {
            sqlx::query(
                "UPDATE users SET iptv_access = ?, vod_access = ?, can_request = ?, can_cast = ? \
                 WHERE id = ?",
            )
            .bind(i64::from(pm.iptv_access))
            .bind(i64::from(pm.vod_access))
            .bind(i64::from(pm.can_request))
            .bind(i64::from(pm.can_cast))
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
        if hash.is_some() || p.disabled == Some(true) {
            sqlx::query("DELETE FROM sessions_auth WHERE user_id = ?")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        let lost_perm = p.perms.is_some_and(|n| {
            (cur.perms.iptv_access && !n.iptv_access)
                || (cur.perms.vod_access && !n.vod_access)
                || (cur.perms.can_cast && !n.can_cast)
        });
        // links already handed out must not outlive the access they were issued under
        if hash.is_some() || p.disabled == Some(true) {
            self.drop_pending_logins(id);
        }
        if hash.is_some() || p.disabled == Some(true) || lost_perm {
            self.bump_epoch(id).await?;
        }
        self.get_user(id).await?.ok_or(AuthError::NotFound)
    }

    pub async fn delete_user(&self, id: i64) -> AuthResult<()> {
        let cur = self.get_user(id).await?.ok_or(AuthError::NotFound)?;
        if cur.has_admin_role() && !cur.disabled && self.other_enabled_admins(id).await? == 0 {
            return Err(AuthError::Conflict("cannot delete the last admin".into()));
        }
        sqlx::query("DELETE FROM users WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    // ───────────── invites ─────────────

    fn invite_from_row(r: &SqliteRow) -> Invite {
        Invite {
            id: r.get("id"),
            code: r.get("code"),
            created_by: r.get("created_by"),
            library_ids: serde_json::from_str(&r.get::<String, _>("library_ids"))
                .unwrap_or_default(),
            all_libraries: r.get::<i64, _>("all_libraries") != 0,
            limits: serde_json::from_str(&r.get::<String, _>("limits_json")).unwrap_or_default(),
            perms: r
                .get::<Option<String>, _>("perms_json")
                .and_then(|j| serde_json::from_str(&j).ok())
                .unwrap_or_default(),
            expires_at: r.get("expires_at"),
            used_by: r.get("used_by"),
            used_at: r.get("used_at"),
        }
    }

    pub async fn create_invite(
        &self,
        created_by: i64,
        library_ids: Vec<i64>,
        limits: Limits,
        ttl: Option<Duration>,
    ) -> AuthResult<Invite> {
        self.create_invite_with(
            created_by,
            LibraryAccess::Only(library_ids),
            limits,
            Permissions::default(),
            ttl,
        )
        .await
    }

    pub async fn create_invite_with(
        &self,
        created_by: i64,
        access: LibraryAccess,
        limits: Limits,
        perms: Permissions,
        ttl: Option<Duration>,
    ) -> AuthResult<Invite> {
        let (all_libraries, library_ids) = access.into_parts();
        self.check_library_ids(&library_ids).await?;
        let code = random_b64(18);
        let expires = ttl.map(|t| now_unix() + t.as_secs() as i64);
        let id = sqlx::query(
            "INSERT INTO invites (code, created_by, library_ids, all_libraries, limits_json, \
             expires_at, perms_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&code)
        .bind(created_by)
        .bind(serde_json::to_string(&library_ids).unwrap_or_default())
        .bind(i64::from(all_libraries))
        .bind(serde_json::to_string(&limits).unwrap_or_default())
        .bind(expires)
        .bind(serde_json::to_string(&perms).unwrap_or_default())
        .execute(&self.pool)
        .await?
        .last_insert_rowid();
        self.get_invite(id).await?.ok_or(AuthError::NotFound)
    }

    /// Every id names an existing library.
    async fn check_library_ids(&self, library_ids: &[i64]) -> AuthResult<()> {
        if library_ids.is_empty() {
            return Ok(());
        }
        let ids = serde_json::to_string(library_ids).unwrap_or_default();
        let n: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM libraries WHERE id IN (SELECT value FROM json_each(?))",
        )
        .bind(ids)
        .fetch_one(&self.pool)
        .await?;
        if n as usize
            != library_ids
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
        {
            return Err(AuthError::BadRequest("unknown library id".into()));
        }
        Ok(())
    }

    async fn get_invite(&self, id: i64) -> AuthResult<Option<Invite>> {
        Ok(sqlx::query("SELECT * FROM invites WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .map(|r| Self::invite_from_row(&r)))
    }

    pub async fn list_invites(&self) -> AuthResult<Vec<Invite>> {
        let rows = sqlx::query("SELECT * FROM invites ORDER BY id DESC")
            .fetch_all(&self.pool)
            .await?;
        Ok(rows.iter().map(Self::invite_from_row).collect())
    }

    pub async fn delete_invite(&self, id: i64) -> AuthResult<()> {
        let n = sqlx::query("DELETE FROM invites WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?
            .rows_affected();
        (n > 0).then_some(()).ok_or(AuthError::NotFound)
    }

    /// Public check used by the invite landing page.
    pub async fn invite_info(&self, code: &str) -> AuthResult<InviteInfo> {
        let row = sqlx::query("SELECT * FROM invites WHERE code = ?")
            .bind(code)
            .fetch_optional(&self.pool)
            .await?;
        let Some(inv) = row.as_ref().map(Self::invite_from_row) else {
            return Ok(InviteInfo {
                valid: false,
                expires_at: None,
                library_names: vec![],
            });
        };
        let valid = inv.used_by.is_none() && inv.expires_at.is_none_or(|e| e > now_unix());
        let names = if valid && inv.all_libraries {
            sqlx::query_scalar("SELECT name FROM libraries ORDER BY name")
                .fetch_all(&self.pool)
                .await?
        } else if valid {
            let ids = serde_json::to_string(&inv.library_ids).unwrap_or_default();
            sqlx::query_scalar(
                "SELECT name FROM libraries WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name",
            )
            .bind(ids)
            .fetch_all(&self.pool)
            .await?
        } else {
            vec![]
        };
        Ok(InviteInfo {
            valid,
            expires_at: inv.expires_at.filter(|_| valid),
            library_names: names,
        })
    }

    /// Consume an invite: create the account with the preset access + limits and sign it in.
    pub async fn accept_invite(
        &self,
        code: &str,
        username: &str,
        password: &str,
        dev: Device,
    ) -> AuthResult<LoginOutcome> {
        self.accept_invite_with(code, username, Some(password), dev, None)
            .await
    }

    /// [`Self::accept_invite`], also linking a verified provider sign-in to the new account (#149).
    pub async fn accept_invite_with(
        &self,
        code: &str,
        username: &str,
        password: Option<&str>,
        dev: Device,
        identity: Option<&VerifiedIdentity>,
    ) -> AuthResult<LoginOutcome> {
        let ip_key = format!("ip:{}", ip_bucket(dev.ip.as_deref()));
        if let Err(wait) = self.limiter.check(&ip_key) {
            return Err(AuthError::Locked(wait));
        }
        if code.len() > 128 {
            self.limiter.fail_ip(&ip_key);
            return Err(AuthError::NotFound);
        }
        let username = validate_username(username)?;
        // a provider sign-in means no password is stored at all (#287)
        let new_password = match (identity, password) {
            (Some(_), _) => None,
            (None, Some(p)) => {
                password::check_policy(p, Some(&username))?;
                Some(p)
            }
            (None, None) => return Err(AuthError::BadRequest("a password is required".into())),
        };
        let row = sqlx::query("SELECT * FROM invites WHERE code = ?")
            .bind(code)
            .fetch_optional(&self.pool)
            .await?;
        let inv = match row.as_ref().map(Self::invite_from_row) {
            Some(i) if i.used_by.is_none() && i.expires_at.is_none_or(|e| e > now_unix()) => i,
            _ => {
                self.limiter.fail_ip(&ip_key);
                return Err(AuthError::NotFound);
            }
        };
        let hash = match new_password {
            Some(p) => self.hash_pw(p).await?,
            None => password::NO_PASSWORD.to_string(),
        };
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let uid = self
            .insert_user(
                &mut tx,
                &username,
                &hash,
                Role::User,
                &inv.limits,
                &LibraryAccess::new(inv.all_libraries, inv.library_ids.clone()),
            )
            .await?;
        sqlx::query(
            "UPDATE users SET iptv_access = ?, vod_access = ?, can_request = ?, can_cast = ? WHERE id = ?",
        )
        .bind(i64::from(inv.perms.iptv_access))
        .bind(i64::from(inv.perms.vod_access))
        .bind(i64::from(inv.perms.can_request))
        .bind(i64::from(inv.perms.can_cast))
        .bind(uid)
        .execute(&mut *tx)
        .await?;
        if let Some(i) = identity {
            Self::insert_identity(&mut tx, uid, i).await?;
        }
        // Single use: only one concurrent accept can flip `used_by`.
        let claimed = sqlx::query(
            "UPDATE invites SET used_by = ?, used_at = ? WHERE id = ? AND used_by IS NULL \
             AND (expires_at IS NULL OR expires_at > ?)",
        )
        .bind(uid)
        .bind(now_unix())
        .bind(inv.id)
        .bind(now_unix())
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if claimed == 0 {
            tx.rollback().await?;
            return Err(AuthError::NotFound);
        }
        tx.commit().await?;
        self.audit(
            Some(uid),
            Some(&username),
            "invite_accept",
            Some(&inv.id.to_string()),
            Value::Null,
            dev.ip.as_deref(),
        )
        .await;
        let user = self.get_user(uid).await?.ok_or(AuthError::NotFound)?;
        let (token, expires_at) = self.create_session(uid, &dev).await?;
        Ok(LoginOutcome {
            token,
            user,
            expires_at,
            password_weak: false,
        })
    }

    // ───────────── audit ─────────────

    /// Append an audit entry; failures are logged, never propagated.
    pub async fn audit(
        &self,
        actor_id: Option<i64>,
        actor_name: Option<&str>,
        action: &str,
        target: Option<&str>,
        detail: Value,
        ip: Option<&str>,
    ) {
        let detail = (!detail.is_null()).then(|| detail.to_string());
        let r = sqlx::query(
            "INSERT INTO audit_log (ts, actor_id, actor_name, action, target, detail, ip) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(now_unix())
        .bind(actor_id)
        .bind(actor_name)
        .bind(action)
        .bind(target)
        .bind(detail)
        .bind(ip)
        .execute(&self.pool)
        .await;
        if let Err(e) = r {
            tracing::warn!("audit log write failed: {e}");
        }
    }

    /// Delete expired audit entries in batches to release SQLite's writer between deletes.
    pub async fn prune_audit(&self, retention_days: u32) -> AuthResult<()> {
        let cutoff = now_unix() - i64::from(retention_days.max(1)) * 86_400;
        loop {
            let removed = sqlx::query(
                "DELETE FROM audit_log WHERE id IN (SELECT id FROM audit_log WHERE ts < ? LIMIT 1000)",
            )
            .bind(cutoff)
            .execute(&self.pool)
            .await?
            .rows_affected();
            if removed < 1000 {
                return Ok(());
            }
        }
    }

    /// Newest first; `before` = id cursor.
    pub async fn list_audit(&self, limit: i64, before: Option<i64>) -> AuthResult<Vec<AuditEntry>> {
        let rows = sqlx::query(
            "SELECT id, ts, actor_id, actor_name, action, target, detail, ip FROM audit_log \
             WHERE (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?",
        )
        .bind(before)
        .bind(before)
        .bind(limit.clamp(1, 500))
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .iter()
            .map(|r| AuditEntry {
                id: r.get("id"),
                ts: r.get("ts"),
                actor_id: r.get("actor_id"),
                actor_name: r.get("actor_name"),
                action: r.get("action"),
                target: r.get("target"),
                detail: r
                    .get::<Option<String>, _>("detail")
                    .and_then(|d| serde_json::from_str(&d).ok()),
                ip: r.get("ip"),
            })
            .collect())
    }
}

#[cfg(all(test, unix))]
mod signing_key_tests {
    use std::os::unix::fs::PermissionsExt;

    use super::load_or_create_signing_key;

    fn mode(p: &std::path::Path) -> u32 {
        std::fs::metadata(p).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn new_key_is_0600_in_a_0700_dir() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("data/signing.key");
        let k = load_or_create_signing_key(&p);
        assert_eq!(k.len(), 32);
        assert_eq!(mode(&p), 0o600);
        assert_eq!(mode(&t.path().join("data")), 0o700);
        // persisted: the same key comes back
        assert_eq!(load_or_create_signing_key(&p), k);
    }

    #[test]
    fn existing_loose_key_is_kept_and_tightened() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("signing.key");
        std::fs::write(&p, "ab".repeat(32)).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(load_or_create_signing_key(&p), vec![0xab; 32]);
        assert_eq!(mode(&p), 0o600);
    }

    #[test]
    fn invalid_key_is_replaced_atomically_with_0600() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("signing.key");
        std::fs::write(&p, "short").unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644)).unwrap();
        let k = load_or_create_signing_key(&p);
        assert_eq!(k.len(), 32);
        assert_eq!(mode(&p), 0o600);
        assert_eq!(load_or_create_signing_key(&p), k);
    }
}
