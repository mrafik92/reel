//! HMAC-SHA256 signed, expiring URL capabilities for media endpoints.
//!
//! A signature covers `(scope, user, session, expiry)`. A URL handed to a signed-in device names
//! that device's session (`ses=`; `s=` is the playback session on direct-play URLs), so signing
//! out or revoking that session ends its URLs too (#128). `scope` names the resource
//! (`direct:12`, `stream:<session>`, `subs:7`, `img:poster:3`), so one signature also covers
//! sub-resources such as HLS segments, and survives changes of non-security parameters
//! (e.g. the image width).

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

pub fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn mac(
    key: &[u8],
    scope: &str,
    user: i64,
    session: Option<i64>,
    epoch: i64,
    exp: i64,
) -> HmacSha256 {
    let mut m = HmacSha256::new_from_slice(key).expect("hmac accepts any key length");
    m.update(scope.as_bytes());
    m.update(b"\n");
    m.update(&user.to_be_bytes());
    // bumped on password change / reset / revoke-all / disable: invalidates every URL signed before
    m.update(&epoch.to_be_bytes());
    m.update(&exp.to_be_bytes());
    // a session-bound URL has 8 more bytes, so `ses=` can't be stripped or swapped without the key
    if let Some(s) = session {
        m.update(&s.to_be_bytes());
    }
    m
}

/// Signature (base64url) for `(scope, user, session, epoch, exp)`.
pub fn sign(
    key: &[u8],
    scope: &str,
    user: i64,
    session: Option<i64>,
    epoch: i64,
    exp: i64,
) -> String {
    URL_SAFE_NO_PAD.encode(
        mac(key, scope, user, session, epoch, exp)
            .finalize()
            .into_bytes(),
    )
}

/// Constant-time verification including expiry. Whether `session` is still signed in is the
/// caller's check.
#[allow(clippy::too_many_arguments)]
pub fn verify(
    key: &[u8],
    scope: &str,
    user: i64,
    session: Option<i64>,
    epoch: i64,
    exp: i64,
    sig: &str,
    now: i64,
) -> bool {
    if exp < now {
        return false;
    }
    let Ok(raw) = URL_SAFE_NO_PAD.decode(sig) else {
        return false;
    };
    mac(key, scope, user, session, epoch, exp)
        .verify_slice(&raw)
        .is_ok()
}

/// Signs URLs for one user, normally bound to the session that asked for them.
#[derive(Clone)]
pub struct UrlSigner {
    key: std::sync::Arc<[u8]>,
    user: i64,
    session: Option<i64>,
    epoch: i64,
}

impl UrlSigner {
    pub fn new(key: std::sync::Arc<[u8]>, user: i64, session: Option<i64>, epoch: i64) -> Self {
        Self {
            key,
            user,
            session,
            epoch,
        }
    }

    /// Query string (`exp=…&u=…&ses=…&sig=…`) valid for `ttl` seconds. `exp` is rounded up to a
    /// multiple of `quantum` seconds so repeated calls yield identical (cacheable) URLs.
    pub fn query(&self, scope: &str, ttl: i64, quantum: i64) -> String {
        let now = now_unix();
        let q = quantum.max(1);
        let exp = ((now + ttl + q - 1) / q) * q;
        let sig = sign(&self.key, scope, self.user, self.session, self.epoch, exp);
        match self.session {
            Some(s) => format!("exp={exp}&u={}&ses={s}&sig={sig}", self.user),
            None => format!("exp={exp}&u={}&sig={sig}", self.user),
        }
    }

    /// `url` with the signature query appended.
    pub fn url(&self, url: &str, scope: &str, ttl: i64, quantum: i64) -> String {
        let sep = if url.contains('?') { '&' } else { '?' };
        format!("{url}{sep}{}", self.query(scope, ttl, quantum))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sign_verify_tamper_expiry() {
        let key = b"k".repeat(32);
        let now = 1_000;
        let v = |scope: &str, user, session, epoch, exp, sig: &str, now| {
            verify(&key, scope, user, session, epoch, exp, sig, now)
        };
        let sig = sign(&key, "direct:1", 7, None, 0, 2_000);
        assert!(v("direct:1", 7, None, 0, 2_000, &sig, now));
        assert!(!v("direct:2", 7, None, 0, 2_000, &sig, now), "scope");
        assert!(!v("direct:1", 8, None, 0, 2_000, &sig, now), "user");
        assert!(!v("direct:1", 7, None, 0, 2_001, &sig, now), "exp");
        assert!(!v("direct:1", 7, None, 0, 2_000, &sig, 2_001), "expired");
        assert!(!v("direct:1", 7, None, 1, 2_000, &sig, now), "epoch bumped");
        assert!(!v("direct:1", 7, None, 0, 2_000, "AAAA", now));
        assert!(!verify(
            b"other-key-other-key-other-key-00",
            "direct:1",
            7,
            None,
            0,
            2_000,
            &sig,
            now
        ));
    }

    #[test]
    fn the_session_is_part_of_the_signature() {
        let key = b"k".repeat(32);
        let bound = sign(&key, "direct:1", 7, Some(42), 0, 2_000);
        assert!(verify(
            &key,
            "direct:1",
            7,
            Some(42),
            0,
            2_000,
            &bound,
            1_000
        ));
        // dropping `ses=` or naming another session doesn't verify
        assert!(!verify(&key, "direct:1", 7, None, 0, 2_000, &bound, 1_000));
        assert!(!verify(
            &key,
            "direct:1",
            7,
            Some(43),
            0,
            2_000,
            &bound,
            1_000
        ));
        let unbound = sign(&key, "direct:1", 7, None, 0, 2_000);
        assert!(!verify(
            &key,
            "direct:1",
            7,
            Some(42),
            0,
            2_000,
            &unbound,
            1_000
        ));
    }

    #[test]
    fn quantized_urls_are_stable() {
        let s = UrlSigner::new(vec![1u8; 32].into(), 3, Some(9), 0);
        assert_eq!(
            s.query("img:poster:1", 3600, 86_400),
            s.query("img:poster:1", 3600, 86_400)
        );
        assert!(
            s.query("img:poster:1", 3600, 86_400)
                .contains("&u=3&ses=9&sig=")
        );
        assert!(s.url("/x?w=1", "a", 60, 1).contains("?w=1&exp="));
    }
}
