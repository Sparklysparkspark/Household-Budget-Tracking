# Hosted sync (design)

The budget keeps running on computers: the desktop app (or a home server such as a NAS) holds the full
database and does all the work. The hosted service is a locked mailbox: computers and phones post
encrypted changes to it and read each other's changes back. The service stores bytes it cannot read,
except in Recoverable mode (below), where it can hand the household key back after a password reset.

Three ways to keep a budget, all supported:

1. On this computer only (desktop app, no account).
2. On your own server (Docker image on a NAS or similar).
3. Hosted: any number of computers and phones share one household through the service.

Switching between them is "Download everything" on one side and "Import" on the other.

## Pieces

- `cloud/`: a Cloudflare Worker (API + website). D1 holds accounts and the entry index; R2 holds the
  encrypted bytes. Built to fit Cloudflare's free plan: the Worker does almost no computing.
- `cloud/site/`: the public website (home, download, privacy, terms) and account pages (sign in, reset
  password, verify email, accept invite, delete account). Plain HTML/CSS/JS, served as Worker static assets.
- `lib/sync.js` in the budget server: records changes, encrypts, uploads, downloads and applies.
- Phones: post receipts as changes; read a published snapshot of the budget for their Budget tab.

## Ids that don't clash

Synced rows get ids made from time and a device slot, so two computers working offline never pick the
same id, and ids still sort roughly by age:

    id = max(nowMs - EPOCH, lastMs + 1) * 4096 + slot     (EPOCH = 2025-01-01T00:00:00Z)

`slot` is 0 for a budget that isn't synced, and 1 to 4095 when the service assigns one to the device.
This stays under 2^53 (safe in JavaScript, Swift and Kotlin) for about 69 years. Rows made before sync
keep their small ids.

## Change log

SQLite triggers on every synced table write a row to `sync_changes` (table, key, full row as JSON or
null for a delete, hybrid logical clock time). Triggers are generated at startup from the table's columns,
so the existing queries don't change. Local-only tables (sessions, devices, audit, pair codes) and
local-only columns (password hashes) are left out. Changes being applied from the service don't record
new changes.

Applying a remote change: upsert by key (`INSERT ... ON CONFLICT DO UPDATE`, never REPLACE, which would
cascade deletes), or delete by key. A change only wins if its clock time is later than the row's last
change, so the later edit wins everywhere. Applied in clock order inside one transaction with foreign keys
deferred.

Files (documents, receipt photos) are uploaded once as blobs named by the SHA-256 of their plain bytes;
the row that points at a file carries that hash, and a device fetches missing blobs when it applies the row.

## Encryption

One random 256-bit household key. Every entry and blob is AES-256-GCM:

    byte 0: format version (1) | bytes 1-12: nonce | rest: ciphertext + 16-byte tag

Entry plaintext is gzip(JSON), or the JSON as it is (phones; a reader tells them apart by the gzip magic bytes):

    { "v": 1, "device": <device id>, "kind": "changes", "changes": [ { "t": table, "k": key, "ts": clock, "d": row or null } ] }
    { "v": 1, "device": <device id>, "kind": "snapshot", "upTo": <last seq included>, "tables": { table: [rows] } }

A phone doesn't change tables itself: it posts actions, which whichever of the household's computers is open carries out (two doing it at once make identical rows)
(and whose results then sync as ordinary changes). A receipt:

    { "v": 1, "device": <device id>, "kind": "changes", "changes": [],
      "actions": [ { "type": "receipt", "id": <id from the phone's slot>, "account": <account id>,
                     "image": <sha256 of the photo blob, optional>, "body": <the same JSON as POST /api/receipts, without the image> } ] }

### Key modes

- **Recoverable (default).** The service stores the household key wrapped (AES-GCM) with a secret only
  the Worker knows (`KEY_WRAP_SECRET`). Signing in on any device returns the key. A password reset by
  email gets everything back even if every device is lost. The service operator could technically read
  the data.
- **Private.** The service never sees the key. A new device creates a key pair and asks to be approved;
  an existing device wraps the household key for it. A recovery key (shown once, savable to a password
  manager) unwraps a copy stored on the service. Lose every device and the recovery key and the hosted
  copy is gone (each computer still has its own full copy).

## Service API (v1)

JSON unless noted. `Authorization: Bearer <token>` on everything but sign-up, sign-in and the email-link
endpoints. Errors: `{ "error": "Plain English message" }` with a 4xx/5xx status.

| Method and path | Body | Returns |
|---|---|---|
| POST /v1/signup | email, password, name | { ok } and sends a verification email |
| POST /v1/verify | token | { ok } |
| POST /v1/login | email, password, device: { name, kind: desktop or phone } | { token, account, household or null, device: { id, slot }, key (Recoverable only, base64), mode } |
| POST /v1/logout | | { ok } |
| POST /v1/password/forgot | email | { ok } always (doesn't reveal whether the email exists) |
| POST /v1/password/reset | token, password | { ok } (signs out every device) |
| GET /v1/me | | { account, household, devices, members, mode } |
| POST /v1/households | name, mode, key (Recoverable) or wrappedKey + recoveryWrappedKey (Private) | { household } |
| POST /v1/invites | email | { ok } and sends an invite email |
| POST /v1/invites/accept | token | { household, key (Recoverable) } |
| POST /v1/devices/me/publickey | publicKey | { ok } (Private: ask to be approved) |
| GET /v1/devices/pending | | [ { id, name, kind, publicKey } ] |
| POST /v1/devices/:id/approve | wrappedKey | { ok } |
| DELETE /v1/devices/:id | | { ok } (signs that device out) |
| POST /v1/entries | raw encrypted bytes; header X-Kind: changes or snapshot | { seq } |
| GET /v1/entries?after=N&limit=200 | | { entries: [ { seq, kind, device, size, at } ], snapshot: latest snapshot seq or null } |
| GET /v1/entries/:seq | | raw bytes |
| PUT /v1/blobs/:sha256 | raw encrypted bytes | { ok } (idempotent) |
| GET /v1/blobs/:sha256 | | raw bytes |
| DELETE /v1/account | password | { ok } (removes the household and all its data when the last member leaves) |

Limits: sign-in attempts rate-limited per email and IP; 25 MB per blob, 5 MB per entry, 2 GB per
household. Passwords: PBKDF2-SHA256, 100,000 iterations, 16-byte salt. Tokens: 32 random bytes, stored
as SHA-256. Email is sent through an HTTP email API when `EMAIL_API_KEY` is set; otherwise the message is
logged (local development).

### Details settled while building the service

- `GET /v1/me` also returns `device: { id, slot, approved }` (plus `wrappedKey` once a Private device is
  approved) and, in Private mode, `recoveryWrappedKey`. Creating a household and accepting an invite return
  the caller's `slot`; accepting also returns `mode`.
- An invite can only be accepted by an account with the invited email address.
- Entries are written in two steps (row, then bytes); listings stop before the oldest unfinished one, so a
  device never pages past an entry that lands late. Unfinished entries older than 10 minutes are removed.
- Each sign-in is a new device with its own slot; signing out removes it. In Private mode a device that
  signs in again needs approving again (or the recovery key).
- Still open: entries before the latest snapshot are never pruned, so storage grows toward the household
  limit; PBKDF2 at 100,000 rounds may exceed the free plan's CPU time per request on sign-in.

## Billing

Each household has a plan, worked out on every request from its row (`billingOf` in `cloud/src/index.js`):

- **trial**: 30 days from when the household is made (`trial_ends_at`).
- **paid**: `paid_until` is in the future. A renewing subscription whose card is being retried keeps syncing for 7 more days.
- **free**: set from the admin site, or by a gift code. Free for life.
- **paused**: none of the above. Reading still works; sending changes and files gets `402` with a neutral message (no link to pay, so the phone apps stay within App Store rules). The computer app keeps its changes and sends them once the plan is paid; the phones keep queued receipts and try again every 10 minutes.

With no `PADDLE_API_KEY` and `PADDLE_PRICE_ID`, billing is off: nothing is blocked and no plan is shown (self-hosted services).

Paying happens only on the website (`account.html` > Subscribe > `/checkout`, Paddle's overlay). Paddle is the Merchant of Record. Paddle tells the service about payments at `POST /v1/paddle/webhook` (signed with `PADDLE_WEBHOOK_SECRET`, events kept 90 days to ignore repeats): `transaction.completed`/`paid` move `paid_until` to the end of the billing period; `subscription.*` events keep `renews` and `paid_until` in step, and older events arriving late are skipped. A trial reminder is emailed to owners 3 days before the end. When the last member deletes their account, the subscription stops renewing.

Settings: secrets `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`; vars `PADDLE_PRICE_ID`, `PADDLE_CLIENT_TOKEN`, `PADDLE_ENV` (`sandbox` for testing). Live database changes: `cloud/migrations/0001_billing.sql`.

## Admin site

`admin.<domain>` (`ADMIN_HOST`) runs on the same Worker: orders straight from Paddle (with invoice and refund), households (make one free for life, or undo), and gift codes. It shows names, emails and plans, never budget contents.

It is locked by Cloudflare Access, and the Worker checks Access's signed token on every request too (audience `ACCESS_AUD`, team `ACCESS_TEAM_DOMAIN`, and the email must be in `ADMIN_EMAILS`). Until all three are set, it refuses everyone. Its files live in `cloud/site/admin/` and are not served on the public site.

To set it up: in Cloudflare Zero Trust, **Access > Applications > Add an application > Self-hosted**, domain `admin.<domain>`, a policy that allows only your email, login method One-time PIN. Copy the application's **Audience (AUD) tag** into `ACCESS_AUD`, set `ACCESS_TEAM_DOMAIN` (like `yourteam.cloudflareaccess.com`) and `ADMIN_EMAILS`, add `{ pattern = "admin.<domain>", custom_domain = true }` to `routes`, and deploy.
