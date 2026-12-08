//! Auth: Argon2id passwords, opaque hashed session tokens, invites, permissions, rate limiting
//! a second factor (TOTP, passkeys, recovery codes) and signed short-lived media URLs (SPEC §8).

mod error;
mod model;
pub mod oidc;
pub mod password;
pub mod ratelimit;
mod service;
pub mod signing;
pub mod totp;

pub use error::{AuthError, AuthResult};
pub use model::{
    AuditEntry, Device, Invite, InviteInfo, LibraryAccess, Limits, NewUser, Permissions, Role,
    SessionInfo, User, UserPatch,
};
pub use ratelimit::{LimiterConfig, RateLimiter};
pub use service::{
    AllowedEmail, AllowedEmailPatch, AuthOptions, AuthService, DevicePairing, LinkedIdentity,
    LoginOutcome, MfaChallenge, MfaProof, MfaStatus, NewOidcProvider, OidcProvider,
    OidcProviderPatch, PairingInfo, PasskeyInfo, TotpEnrollment, VerifiedIdentity, ip_bucket,
    load_or_create_signing_key, normalize_email,
};
pub use signing::UrlSigner;
