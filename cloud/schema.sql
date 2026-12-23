-- Household Budget hosted sync: D1 schema.
-- Apply locally:  npx wrangler d1 execute DB --local --file schema.sql
-- Apply live:     npx wrangler d1 execute DB --remote --file schema.sql
-- Times are milliseconds since 1970 (UTC). Safe to run more than once.

CREATE TABLE IF NOT EXISTS accounts (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,              -- pbkdf2$<iterations>$<salt b64>$<hash b64>
  verified_at   INTEGER,                    -- null until the email link is used
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS households (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  mode                 TEXT NOT NULL CHECK (mode IN ('recoverable', 'private')),
  wrapped_key          TEXT,                -- Recoverable: household key wrapped with KEY_WRAP_SECRET
  recovery_wrapped_key TEXT,                -- Private: household key wrapped with the recovery key (client side)
  storage_bytes        INTEGER NOT NULL DEFAULT 0,
  next_slot            INTEGER NOT NULL DEFAULT 1,
  created_at           INTEGER NOT NULL,
  -- Hosted plan (only used when the service has payments set up; see docs/hosted.md, "Billing").
  trial_ends_at          INTEGER,           -- free until then (null: created_at + 30 days)
  paid_until             INTEGER,           -- end of the period paid for
  free                   INTEGER NOT NULL DEFAULT 0,  -- 1: never pays (gift code, or set by the operator)
  free_note              TEXT,
  paddle_customer_id     TEXT,
  paddle_subscription_id TEXT,
  subscription_status    TEXT,              -- Paddle's: active, past_due, paused, canceled
  renews                 INTEGER NOT NULL DEFAULT 0,  -- 1: the subscription renews (not cancelled)
  billing_event_at       TEXT,              -- occurred_at of the last subscription event applied
  trial_reminded         INTEGER NOT NULL DEFAULT 0
);

-- One household per account.
CREATE TABLE IF NOT EXISTS members (
  account_id   TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  joined_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS members_household ON members(household_id);

-- A device is one signed-in app (one login). Signing out deletes it.
CREATE TABLE IF NOT EXISTS devices (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  household_id TEXT REFERENCES households(id) ON DELETE CASCADE,
  slot         INTEGER CHECK (slot BETWEEN 1 AND 4095),
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('desktop', 'phone')),
  public_key   TEXT,                        -- Private: key pair the device asks to be approved with
  approved     INTEGER NOT NULL DEFAULT 0,
  wrapped_key  TEXT,                        -- Private: household key wrapped for this device's public key
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  UNIQUE (household_id, slot)
);
CREATE INDEX IF NOT EXISTS devices_account ON devices(account_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT PRIMARY KEY,            -- SHA-256 (hex) of the bearer token
  device_id    TEXT NOT NULL UNIQUE REFERENCES devices(id) ON DELETE CASCADE,
  account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS invites (
  token_hash   TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  email        TEXT NOT NULL COLLATE NOCASE,
  invited_by   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  used_at      INTEGER
);
CREATE INDEX IF NOT EXISTS invites_household ON invites(household_id);

-- Email verification and password reset links. Single use, expiring.
CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER
);
CREATE INDEX IF NOT EXISTS email_tokens_account ON email_tokens(account_id);

-- Index of encrypted entries; the bytes live in R2 at entries/<household>/<seq>.
-- committed = 0 while the bytes are being written, so readers never skip past an unfinished entry.
CREATE TABLE IF NOT EXISTS entries (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('changes', 'snapshot')),
  device_id    TEXT NOT NULL,
  size         INTEGER NOT NULL,
  at           INTEGER NOT NULL,
  committed    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS entries_household_seq ON entries(household_id, seq);
CREATE INDEX IF NOT EXISTS entries_pending ON entries(household_id, seq) WHERE committed = 0;

-- Encrypted files; the bytes live in R2 at blobs/<household>/<sha256>.
CREATE TABLE IF NOT EXISTS blobs (
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  sha256       TEXT NOT NULL,
  size         INTEGER NOT NULL,
  at           INTEGER NOT NULL,
  PRIMARY KEY (household_id, sha256)
);

-- Fixed-window counters for sign-in, forgot-password, sign-up and invite limits.
CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL
);

-- Gift codes: each makes one household free for good. Codes are stored without the dash.
CREATE TABLE IF NOT EXISTS gift_codes (
  code       TEXT PRIMARY KEY,
  note       TEXT,
  uses_left  INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  used_by    TEXT,                          -- the last household that used it
  used_at    INTEGER
);

-- Payment notifications already handled (Paddle may send one more than once).
CREATE TABLE IF NOT EXISTS paddle_events (
  id   TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  at   INTEGER NOT NULL
);
