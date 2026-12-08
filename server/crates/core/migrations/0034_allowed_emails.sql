-- Allowed email list for provider sign-in (#502).
--
-- An admin lists email addresses. A listed person who signs in with a provider that vouches for the
-- email gets an account made from the entry's access, limits and permissions, with no invite. The
-- account remembers the email it joined with: while that email is listed it can sign in, and once
-- the entry is removed it can't, until the email is listed again.
CREATE TABLE allowed_emails (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  library_ids   TEXT NOT NULL DEFAULT '[]',
  all_libraries INTEGER NOT NULL DEFAULT 0,
  limits_json   TEXT NOT NULL DEFAULT '{}',
  perms_json    TEXT
);

-- The listed email an account was made from; NULL for every other account.
ALTER TABLE users ADD COLUMN allowed_email TEXT COLLATE NOCASE;
CREATE UNIQUE INDEX idx_users_allowed_email ON users(allowed_email) WHERE allowed_email IS NOT NULL;

-- The provider confirms the email before signing anyone in, so a token without an
-- `email_verified` claim may still use the list. Off by default.
ALTER TABLE oidc_providers ADD COLUMN trusts_email INTEGER NOT NULL DEFAULT 0;
