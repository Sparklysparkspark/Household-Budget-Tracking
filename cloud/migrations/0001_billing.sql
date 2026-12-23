-- For a service created before billing: adds the hosted plan columns and tables. Run once:
--   npx wrangler d1 execute DB --remote --file migrations/0001_billing.sql
-- (schema.sql already has all of this for new services.)
ALTER TABLE households ADD COLUMN trial_ends_at INTEGER;
ALTER TABLE households ADD COLUMN paid_until INTEGER;
ALTER TABLE households ADD COLUMN free INTEGER NOT NULL DEFAULT 0;
ALTER TABLE households ADD COLUMN free_note TEXT;
ALTER TABLE households ADD COLUMN paddle_customer_id TEXT;
ALTER TABLE households ADD COLUMN paddle_subscription_id TEXT;
ALTER TABLE households ADD COLUMN subscription_status TEXT;
ALTER TABLE households ADD COLUMN renews INTEGER NOT NULL DEFAULT 0;
ALTER TABLE households ADD COLUMN billing_event_at TEXT;
ALTER TABLE households ADD COLUMN trial_reminded INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS gift_codes (
  code TEXT PRIMARY KEY, note TEXT, uses_left INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, used_by TEXT, used_at INTEGER
);
CREATE TABLE IF NOT EXISTS paddle_events (id TEXT PRIMARY KEY, type TEXT NOT NULL, at INTEGER NOT NULL);
