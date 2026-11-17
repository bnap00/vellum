-- Vellum schema. The server never sees plaintext: `items.data` and blobs are
-- AES-256-GCM ciphertext produced in the browser.

CREATE TABLE IF NOT EXISTS users (
  id              TEXT PRIMARY KEY,
  email           TEXT NOT NULL UNIQUE,
  auth_hash       TEXT NOT NULL,          -- PBKDF2(client authHash, auth_salt)
  auth_salt       TEXT NOT NULL,
  kdf_salt        TEXT NOT NULL,          -- client-side KDF salt (public)
  kdf_iterations  INTEGER NOT NULL,
  wrapped_key     TEXT NOT NULL,          -- vault key encrypted with password-derived key
  seq             INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,           -- SHA-256 of the session token
  user_id     TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  user_agent  TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS items (
  user_id     TEXT NOT NULL,
  id          TEXT NOT NULL,
  version     INTEGER NOT NULL,
  seq         INTEGER NOT NULL,
  deleted     INTEGER NOT NULL DEFAULT 0,
  data        TEXT NOT NULL,
  size        INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS items_seq ON items(user_id, seq);

CREATE TABLE IF NOT EXISTS blobs (
  user_id     TEXT NOT NULL,
  id          TEXT NOT NULL,
  size        INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key       TEXT PRIMARY KEY,
  count     INTEGER NOT NULL,
  reset_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS kv (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
