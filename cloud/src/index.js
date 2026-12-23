// Household Budget hosted sync service (Cloudflare Worker).
//
// The service is a locked mailbox: devices post encrypted entries and blobs and read each other's back.
// D1 (env.DB) holds accounts and the entry index; R2 (env.FILES) holds the encrypted bytes.
// The website in ./site is served as static assets; this Worker answers /v1/*.
// Design and API contract: docs/hosted.md.

const MB = 1024 * 1024;
export const LIMITS = {
  entryBytes: 5 * MB,
  blobBytes: 25 * MB,
  householdBytes: 2 * 1024 * MB,
  jsonBytes: 64 * 1024,
  pageDefault: 200,
  pageMax: 1000,
};
const PBKDF2_ITERATIONS = 100000; // also the most Cloudflare Workers allow
const VERIFY_TTL = 48 * 3600e3;
const RESET_TTL = 3600e3;
const INVITE_TTL = 7 * 24 * 3600e3;
const PENDING_STALE = 10 * 60e3; // an entry still uncommitted after this is treated as failed
const SEEN_THROTTLE = 3600e3; // write last_seen_at at most hourly (saves D1 writes)
const RATE = {
  loginEmail: [10, 15 * 60e3],
  loginIp: [30, 15 * 60e3],
  forgotEmail: [3, 3600e3],
  forgotIp: [10, 3600e3],
  signupIp: [10, 3600e3],
  signupEmail: [3, 3600e3],
  invites: [20, 24 * 3600e3],
  gift: [10, 3600e3],
};

// ---------- small helpers ----------

class HttpError extends Error {
  constructor(status, message, headers) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}
const fail = (status, message, headers) => { throw new HttpError(status, message, headers); };

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};

function json(data, status = 200, extra) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...extra },
  });
}

const enc = new TextEncoder();
const now = () => Date.now();

function b64encode(bytes) {
  bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64decode(str) {
  const s = atob(String(str).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
const b64url = (bytes) => b64encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

export async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

// Constant-time comparison of two byte arrays (or strings).
export function timingSafeEqual(a, b) {
  if (typeof a === 'string') a = enc.encode(a);
  if (typeof b === 'string') b = enc.encode(b);
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i % a.length] ?? 0) ^ (b[i % b.length] ?? 0);
  return diff === 0;
}

// ---------- passwords and tokens ----------

async function pbkdf2(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, 256));
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64encode(salt)}$${b64encode(hash)}`;
}

// Used when the email doesn't exist, so a wrong email takes as long as a wrong password.
const DUMMY_HASH = `pbkdf2$${PBKDF2_ITERATIONS}$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=`;

export async function checkPassword(password, stored) {
  const [scheme, iter, salt, hash] = String(stored).split('$');
  if (scheme !== 'pbkdf2') return false;
  const got = await pbkdf2(password, b64decode(salt), Number(iter));
  return timingSafeEqual(got, b64decode(hash));
}

function newToken() {
  return b64url(randomBytes(32));
}

// ---------- household key wrapping (Recoverable mode) ----------

async function wrappingKey(env) {
  const secret = env.KEY_WRAP_SECRET;
  if (!secret || String(secret).length < 32) fail(500, 'The service is missing its KEY_WRAP_SECRET setting.');
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('household-budget-cloud'), info: enc.encode('household-key-wrap-v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

// The household id is bound in as additional data, so a wrapped key can't be moved to another household.
async function wrapHouseholdKey(env, householdId, rawKey) {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(`household:${householdId}`) }, await wrappingKey(env), rawKey,
  );
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv);
  out.set(new Uint8Array(ct), 12);
  return `v1.${b64encode(out)}`;
}

async function unwrapHouseholdKey(env, householdId, wrapped) {
  const bytes = b64decode(String(wrapped).replace(/^v1\./, ''));
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: enc.encode(`household:${householdId}`) },
    await wrappingKey(env), bytes.subarray(12),
  );
  return b64encode(plain);
}

// ---------- request parsing ----------

async function readBody(request, max) {
  const declared = Number(request.headers.get('Content-Length'));
  if (declared > max) fail(413, tooBig(max));
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      fail(413, tooBig(max));
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}
const tooBig = (max) => `That is too large. The limit is ${Math.round(max / MB)} MB.`;

async function readJson(request) {
  const bytes = await readBody(request, LIMITS.jsonBytes);
  if (bytes.length === 0) return {};
  try {
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  fail(400, 'The request body must be JSON.');
}

function str(value, field, { min = 1, max = 200 } = {}) {
  if (typeof value !== 'string') fail(400, `Please provide ${field}.`);
  const v = value.trim();
  if (v.length < min) fail(400, `Please provide ${field}.`);
  if (v.length > max) fail(400, `${field[0].toUpperCase()}${field.slice(1)} is too long.`);
  return v;
}

function email(value) {
  const v = str(value, 'an email address', { max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) fail(400, 'That email address does not look right.');
  return v;
}

function password(value) {
  if (typeof value !== 'string' || value.length < 8) fail(400, 'Passwords need at least 8 characters.');
  if (value.length > 200) fail(400, 'That password is too long.');
  return value;
}

const clientIp = (request) => request.headers.get('CF-Connecting-IP') || 'unknown';

// ---------- rate limits (fixed windows in D1) ----------

// Counts one attempt and returns true while the count is within the limit.
async function hit(env, key, [limit, windowMs]) {
  const t = now();
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start <= ?3 THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start <= ?3 THEN ?2 ELSE window_start END
     RETURNING count, window_start`,
  ).bind(key, t, t - windowMs).first();
  if (row.count <= limit) return true;
  const retry = Math.max(1, Math.ceil((row.window_start + windowMs - t) / 1000));
  return { retryAfter: retry };
}

async function limitOrFail(env, key, rule) {
  const r = await hit(env, key, rule);
  if (r !== true) fail(429, 'Too many attempts. Please wait a little and try again.', { 'Retry-After': String(r.retryAfter) });
}

// ---------- email ----------

function siteUrl(env, request) {
  return String(env.SITE_URL || new URL(request.url).origin).replace(/\/+$/, '');
}

async function sendEmail(env, to, subject, text) {
  if (!env.EMAIL_API_KEY) {
    console.log(`[email] to=${to} subject=${JSON.stringify(subject)}\n${text}`);
    return;
  }
  // One idempotency key for this email, reused on retries, so a retry after a lost reply never sends it twice.
  // Retries only network errors, 429 and 5xx (honouring Retry-After, capped); other errors won't fix themselves.
  const key = newToken();
  const body = JSON.stringify({ from: env.EMAIL_FROM || 'Household Budget <no-reply@example.com>', to: [to], subject, text });
  for (let attempt = 1; attempt <= 3; attempt++) {
    let wait = 500 * 3 ** (attempt - 1);
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.EMAIL_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body,
      });
      if (res.ok) {
        const sent = await res.json().catch(() => ({}));
        console.log(`[email] sent ${sent.id || '(no id)'}: ${JSON.stringify(subject)}`);
        return;
      }
      const detail = await res.text().catch(() => '');
      if (res.status !== 429 && res.status < 500) { console.error(`[email] send failed: ${res.status} ${detail}`); return; }
      const after = Number(res.headers.get('retry-after'));
      if (after > 0) wait = Math.min(after * 1000, 5000);
      console.error(`[email] attempt ${attempt} failed: ${res.status} ${detail}`);
    } catch (err) {
      console.error(`[email] attempt ${attempt} failed: ${err && err.message}`);
    }
    if (attempt < 3) await new Promise((r) => setTimeout(r, wait));
  }
}

async function createEmailToken(env, accountId, purpose, ttl) {
  const token = newToken();
  const t = now();
  await env.DB.prepare(
    'INSERT INTO email_tokens (token_hash, account_id, purpose, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
  ).bind(await sha256Hex(token), accountId, purpose, t, t + ttl).run();
  return token;
}

// Marks a link used and returns its account id, or null if it is unknown, used or expired.
async function consumeEmailToken(env, token, purpose) {
  const row = await env.DB.prepare(
    `UPDATE email_tokens SET used_at = ?1
     WHERE token_hash = ?2 AND purpose = ?3 AND used_at IS NULL AND expires_at > ?1
     RETURNING account_id`,
  ).bind(now(), await sha256Hex(token), purpose).first();
  return row ? row.account_id : null;
}

async function sendVerification(env, request, account) {
  const token = await createEmailToken(env, account.id, 'verify', VERIFY_TTL);
  const link = `${siteUrl(env, request)}/verify?token=${token}`;
  await sendEmail(env, account.email, 'Confirm your email for Household Budget',
    `Hi ${account.name},\n\nPlease confirm your email address by opening this link:\n\n${link}\n\n` +
    'The link works once and expires in 48 hours. If you did not sign up, you can ignore this email.\n');
}

// ---------- auth ----------

async function authenticate(env, request) {
  const header = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+(\S+)$/i.exec(header);
  if (!m) fail(401, 'Please sign in.');
  const row = await env.DB.prepare(
    `SELECT s.token_hash, s.last_seen_at AS session_seen,
            d.id AS device_id, d.household_id AS device_household, d.slot, d.name AS device_name, d.kind,
            d.approved, d.wrapped_key AS device_wrapped_key,
            a.id AS account_id, a.email, a.name, a.verified_at,
            m.household_id, m.role
     FROM sessions s
     JOIN devices d ON d.id = s.device_id
     JOIN accounts a ON a.id = s.account_id AND a.id = d.account_id
     LEFT JOIN members m ON m.account_id = a.id
     WHERE s.token_hash = ?`,
  ).bind(await sha256Hex(m[1])).first();
  if (!row) fail(401, 'Your sign-in has ended. Please sign in again.');
  const t = now();
  if (t - row.session_seen > SEEN_THROTTLE) {
    await env.DB.batch([
      env.DB.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').bind(t, row.token_hash),
      env.DB.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').bind(t, row.device_id),
    ]);
  }
  return {
    account: { id: row.account_id, email: row.email, name: row.name },
    device: {
      id: row.device_id, slot: row.slot, name: row.device_name, kind: row.kind,
      approved: !!row.approved, wrappedKey: row.device_wrapped_key, householdId: row.device_household,
    },
    // The household this call may touch. Both the membership and the device must agree on it.
    householdId: row.household_id && row.household_id === row.device_household ? row.household_id : null,
    role: row.role,
    tokenHash: row.token_hash,
  };
}

async function requireHousehold(env, auth) {
  if (!auth.householdId) fail(403, 'This device is not part of a household yet.');
  const hh = await env.DB.prepare('SELECT * FROM households WHERE id = ?').bind(auth.householdId).first();
  if (!hh) fail(403, 'This device is not part of a household yet.');
  return hh;
}

// Gives every device of the account that has no household a slot in this household.
async function attachDevices(env, accountId, hh) {
  const { results } = await env.DB.prepare(
    'SELECT id FROM devices WHERE account_id = ? AND household_id IS NULL',
  ).bind(accountId).all();
  for (const d of results) await assignSlot(env, hh, d.id);
}

async function assignSlot(env, hh, deviceId) {
  const approved = hh.mode === 'recoverable' ? 1 : 0;
  for (let attempt = 0; attempt < 5; attempt++) {
    let slot = (await env.DB.prepare(
      'UPDATE households SET next_slot = next_slot + 1 WHERE id = ? AND next_slot <= 4094 RETURNING next_slot - 1 AS slot',
    ).bind(hh.id).first())?.slot;
    if (slot == null) {
      // All 4094 slots have been handed out once (4095 is kept for the items of receipts phones send): reuse the lowest one no device holds now.
      slot = (await env.DB.prepare(
        `WITH RECURSIVE n(s) AS (SELECT 1 UNION ALL SELECT s + 1 FROM n WHERE s < 4094)
         SELECT s AS slot FROM n WHERE s NOT IN (SELECT slot FROM devices WHERE household_id = ? AND slot IS NOT NULL)
         LIMIT 1`,
      ).bind(hh.id).first())?.slot;
      if (slot == null) fail(409, 'This household has too many devices. Remove some and try again.');
    }
    try {
      await env.DB.prepare(
        'UPDATE devices SET household_id = ?, slot = ?, approved = ? WHERE id = ?',
      ).bind(hh.id, slot, approved, deviceId).run();
      return slot;
    } catch (err) {
      if (!/UNIQUE/i.test(String(err && err.message))) throw err;
    }
  }
  fail(503, 'Could not give this device a slot. Please try again.');
}

// Deletes devices and their sessions (not relying on foreign-key cascades alone).
function signOutDevices(env, where, value) {
  return env.DB.batch([
    env.DB.prepare(`DELETE FROM sessions WHERE device_id IN (SELECT id FROM devices WHERE ${where})`).bind(value),
    env.DB.prepare(`DELETE FROM devices WHERE ${where}`).bind(value),
  ]);
}

// ---------- R2 cleanup ----------

async function deletePrefix(env, prefix) {
  let cursor;
  do {
    const page = await env.FILES.list({ prefix, cursor, limit: 1000 });
    const keys = page.objects.map((o) => o.key);
    if (keys.length) await env.FILES.delete(keys);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

// Deletes everything a household stored. Safe to repeat if it was interrupted.
async function wipeHousehold(env, householdId) {
  await deletePrefix(env, `entries/${householdId}/`);
  await deletePrefix(env, `blobs/${householdId}/`);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM entries WHERE household_id = ?').bind(householdId),
    env.DB.prepare('DELETE FROM blobs WHERE household_id = ?').bind(householdId),
    env.DB.prepare('DELETE FROM invites WHERE household_id = ?').bind(householdId),
    env.DB.prepare('DELETE FROM sessions WHERE device_id IN (SELECT id FROM devices WHERE household_id = ?)').bind(householdId),
    env.DB.prepare('DELETE FROM devices WHERE household_id = ?').bind(householdId),
    env.DB.prepare('DELETE FROM members WHERE household_id = ?').bind(householdId),
    env.DB.prepare('DELETE FROM households WHERE id = ?').bind(householdId),
  ]);
}

// Atomically reserves storage, failing when the household would go over its limit.
async function reserveStorage(env, householdId, size) {
  const res = await env.DB.prepare(
    'UPDATE households SET storage_bytes = storage_bytes + ?1 WHERE id = ?2 AND storage_bytes + ?1 <= ?3',
  ).bind(size, householdId, LIMITS.householdBytes).run();
  if (!res.meta.changes) fail(413, 'This household has used all of its 2 GB of storage.');
}
const releaseStorage = (env, householdId, size) => env.DB.prepare(
  'UPDATE households SET storage_bytes = MAX(0, storage_bytes - ?) WHERE id = ?',
).bind(size, householdId).run();

// Removes entries whose upload never finished.
async function sweepPendingEntries(env, householdId) {
  const { results } = await env.DB.prepare(
    'SELECT seq, size FROM entries WHERE household_id = ? AND committed = 0 AND at < ?',
  ).bind(householdId, now() - PENDING_STALE).all();
  for (const e of results) {
    await env.FILES.delete(`entries/${householdId}/${e.seq}`);
    await env.DB.prepare('DELETE FROM entries WHERE seq = ? AND committed = 0').bind(e.seq).run();
    await releaseStorage(env, householdId, e.size);
  }
}

// ---------- shapes ----------

const householdOut = (hh) => hh && { id: hh.id, name: hh.name, mode: hh.mode, storageBytes: hh.storage_bytes };

// ---------- billing (the hosted plan) ----------
//
// Only when the service has payments set up (PADDLE_API_KEY and PADDLE_PRICE_ID); otherwise everyone syncs free and
// no billing is shown. A household is free for its first 30 days, then while it's paid for, or for good when it's
// free (a gift code, or set by the operator). When none of those holds, sync is paused: devices can still read and
// keep everything, but can't send new changes or files until it's paid. Payments go through Paddle; it tells this
// service about them at /v1/paddle/webhook.

const TRIAL = 30 * 24 * 3600e3;
const GRACE = 7 * 24 * 3600e3; // a renewal that's late (Paddle retrying a card) keeps syncing this long
const REMIND_BEFORE = 3 * 24 * 3600e3;
const PAUSED = 'Syncing is paused for this household. Everything already on your devices is kept.';
const billingOn = (env) => !!(env.PADDLE_API_KEY && env.PADDLE_PRICE_ID);

export function billingOf(env, hh, t = now()) {
  if (!hh || !billingOn(env)) return null;
  const trialEndsAt = hh.trial_ends_at ?? hh.created_at + TRIAL;
  const paidUntil = hh.paid_until || null;
  const grace = hh.renews ? GRACE : 0;
  let state = 'paused';
  if (hh.free) state = 'free';
  else if (paidUntil && paidUntil + grace > t) state = 'paid';
  else if (trialEndsAt > t) state = 'trial';
  return {
    state, trialEndsAt, paidUntil,
    renews: state === 'paid' && !!hh.renews,
    canManage: !!hh.paddle_subscription_id,
  };
}

function requireSyncing(env, hh) {
  const b = billingOf(env, hh);
  if (b && b.state === 'paused') fail(402, PAUSED);
}

async function paddleCall(env, method, path, body) {
  const base = String(env.PADDLE_API_URL || (env.PADDLE_ENV === 'sandbox' ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com')).replace(/\/+$/, '');
  let res;
  try {
    res = await fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${env.PADDLE_API_KEY}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    console.error(`[paddle] ${method} ${path}: ${err && err.message}`);
    fail(502, 'The payment service did not answer. Please try again in a minute.');
  }
  const j = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data: j.data, meta: j.meta, error: j.error };
}

async function paddle(env, method, path, body) {
  const r = await paddleCall(env, method, path, body);
  if (!r.ok) {
    console.error(`[paddle] ${method} ${path}: ${r.status} ${JSON.stringify(r.error || {})}`);
    fail(502, 'The payment service did not answer. Please try again in a minute.');
  }
  return r.data;
}

// The Paddle customer for this household, made from the paying person's email so checkout starts filled in.
async function paddleCustomer(env, hh, account) {
  if (hh.paddle_customer_id) return hh.paddle_customer_id;
  const r = await paddleCall(env, 'POST', '/customers', { email: account.email, name: account.name });
  let id = r.ok ? r.data && r.data.id : null;
  // Someone with this email already bought before: Paddle names the existing customer in the error.
  if (!id && r.status === 409) id = (/\bctm_[a-z0-9]+/i.exec(String(r.error && r.error.detail)) || [])[0] || null;
  if (!id) return null; // checkout still works; Paddle asks for the email instead
  await env.DB.prepare('UPDATE households SET paddle_customer_id = ? WHERE id = ? AND paddle_customer_id IS NULL').bind(id, hh.id).run();
  return id;
}

async function billingCheckout(env, request) {
  const auth = await authenticate(env, request);
  const hh = await requireHousehold(env, auth);
  if (!billingOn(env)) fail(404, 'Payments are not set up on this service.');
  const b = billingOf(env, hh);
  if (b.state === 'free') fail(409, 'This household is free. There is nothing to pay.');
  if (b.renews) fail(409, 'This household already has a subscription. Use "Manage billing" to change it.');
  const body = { items: [{ price_id: env.PADDLE_PRICE_ID, quantity: 1 }], custom_data: { household_id: hh.id } };
  const customer = await paddleCustomer(env, hh, auth.account);
  if (customer) body.customer_id = customer;
  const txn = await paddle(env, 'POST', '/transactions', body);
  const url = txn && txn.checkout && txn.checkout.url;
  if (!url) fail(503, 'Payments are not open yet. Please try again later.');
  return json({ url });
}

async function billingPortal(env, request) {
  const auth = await authenticate(env, request);
  const hh = await requireHousehold(env, auth);
  if (!billingOn(env)) fail(404, 'Payments are not set up on this service.');
  if (!hh.paddle_customer_id || !hh.paddle_subscription_id) fail(409, 'There is no subscription to manage yet.');
  const s = await paddle(env, 'POST', `/customers/${encodeURIComponent(hh.paddle_customer_id)}/portal-sessions`,
    { subscription_ids: [hh.paddle_subscription_id] });
  const url = s && s.urls && s.urls.general && s.urls.general.overview;
  if (!url) fail(502, 'The payment service did not answer. Please try again in a minute.');
  return json({ url });
}

// Public: what the website's checkout page needs to open Paddle (the client-side token is meant to be public).
function billingConfig(env) {
  return json({ enabled: billingOn(env), clientToken: env.PADDLE_CLIENT_TOKEN || null, environment: env.PADDLE_ENV || 'production' });
}

const GIFT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I
const giftNormal = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const giftShow = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;
function newGiftCode() {
  return [...randomBytes(8)].map((b) => GIFT_ALPHABET[b % GIFT_ALPHABET.length]).join('');
}

async function redeemGift(env, request) {
  const auth = await authenticate(env, request);
  const hh = await requireHousehold(env, auth);
  if (!billingOn(env)) fail(404, 'Payments are not set up on this service.');
  const body = await readJson(request);
  const code = giftNormal(body.code);
  if (code.length !== 8) fail(400, 'Gift codes look like ABCD-EFGH.');
  await limitOrFail(env, `gift:${auth.account.id}`, RATE.gift);
  if (hh.free) fail(409, 'This household is already free.');
  const row = await env.DB.prepare(
    'UPDATE gift_codes SET uses_left = uses_left - 1, used_by = ?, used_at = ? WHERE code = ? AND uses_left > 0 RETURNING note',
  ).bind(hh.id, now(), code).first();
  if (!row) fail(404, 'That gift code is not right, or it has already been used.');
  await env.DB.prepare('UPDATE households SET free = 1, free_note = ? WHERE id = ?')
    .bind(`Gift code ${giftShow(code)}${row.note ? `: ${row.note}` : ''}`, hh.id).run();
  const after = await env.DB.prepare('SELECT * FROM households WHERE id = ?').bind(hh.id).first();
  return json({
    billing: billingOf(env, after),
    note: hh.renews ? 'Your household also has a subscription. Cancel it in "Manage billing" so it does not renew.' : null,
  });
}

// ----- Paddle notifications -----

async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}

async function paddleWebhook(env, request) {
  if (!env.PADDLE_WEBHOOK_SECRET) fail(404, 'Not found.');
  const text = new TextDecoder().decode(await readBody(request, 512 * 1024));
  // Paddle-Signature: ts=<seconds>;h1=<hex HMAC-SHA256 of "<ts>:<body>">  (more than one h1 while a secret is rotated)
  let ts = null;
  const sigs = [];
  for (const part of String(request.headers.get('Paddle-Signature') || '').split(';')) {
    const [k, v] = part.split('=');
    if (k === 'ts') ts = Number(v);
    if (k === 'h1' && v) sigs.push(v.trim());
  }
  if (!ts || !sigs.length || Math.abs(now() / 1000 - ts) > 300) fail(400, 'Missing or old signature.');
  const expected = await hmacHex(env.PADDLE_WEBHOOK_SECRET, `${ts}:${text}`);
  if (!sigs.some((s) => timingSafeEqual(s, expected))) fail(401, 'Bad signature.');
  let ev;
  try { ev = JSON.parse(text); } catch { fail(400, 'The request body must be JSON.'); }
  if (!ev || !ev.event_id) fail(400, 'Not a Paddle notification.');
  if (await env.DB.prepare('SELECT 1 AS x FROM paddle_events WHERE id = ?').bind(ev.event_id).first()) return json({ ok: true });
  await applyPaddleEvent(env, ev);
  await env.DB.prepare('INSERT OR IGNORE INTO paddle_events (id, type, at) VALUES (?, ?, ?)').bind(ev.event_id, String(ev.event_type || ''), now()).run();
  return json({ ok: true });
}

export async function applyPaddleEvent(env, ev) {
  const d = ev.data || {};
  const type = String(ev.event_type || '');
  const isSub = type.startsWith('subscription.');
  if (!isSub && type !== 'transaction.completed' && type !== 'transaction.paid') return;
  const subId = isSub ? d.id : d.subscription_id;
  const hid = d.custom_data && d.custom_data.household_id;
  let hh = hid ? await env.DB.prepare('SELECT * FROM households WHERE id = ?').bind(String(hid)).first() : null;
  if (!hh && subId) hh = await env.DB.prepare('SELECT * FROM households WHERE paddle_subscription_id = ?').bind(subId).first();
  if (!hh) { console.log(`[paddle] ${type} ${ev.event_id}: no matching household`); return; }
  const ms = (iso) => (iso ? Date.parse(iso) || null : null);

  if (!isSub) {
    const ends = ms(d.billing_period && d.billing_period.ends_at);
    await env.DB.prepare(
      `UPDATE households SET paddle_customer_id = COALESCE(?, paddle_customer_id),
         paddle_subscription_id = COALESCE(?, paddle_subscription_id),
         paid_until = MAX(COALESCE(paid_until, 0), ?) WHERE id = ?`,
    ).bind(d.customer_id || null, subId || null, ends || 0, hh.id).run();
    return;
  }
  // Subscription events can arrive out of order: skip one older than the last applied.
  const at = String(ev.occurred_at || '');
  if (hh.billing_event_at && at && at < hh.billing_event_at) return;
  const status = String(d.status || '');
  const ends = ms(d.current_billing_period && d.current_billing_period.ends_at);
  const cancelling = !!(d.scheduled_change && d.scheduled_change.action === 'cancel');
  let paid = hh.paid_until || 0;
  if ((status === 'active' || status === 'past_due') && ends) paid = Math.max(paid, ends);
  if (status === 'canceled' || status === 'paused') {
    const end = ms(d.canceled_at || d.paused_at) || now();
    paid = paid ? Math.min(paid, end) : end;
  }
  const renews = (status === 'active' || status === 'past_due') && !cancelling ? 1 : 0;
  await env.DB.prepare(
    `UPDATE households SET paddle_customer_id = COALESCE(?, paddle_customer_id), paddle_subscription_id = ?,
       subscription_status = ?, renews = ?, paid_until = ?, billing_event_at = ? WHERE id = ?`,
  ).bind(d.customer_id || null, subId, status, renews, paid || null, at || null, hh.id).run();
}

// When the last member deletes their account, stop the subscription renewing (the year already paid isn't refunded
// automatically; refunds are done in Paddle).
async function stopRenewing(env, hh) {
  if (!billingOn(env) || !hh || !hh.paddle_subscription_id || !hh.renews) return;
  const r = await paddleCall(env, 'POST', `/subscriptions/${encodeURIComponent(hh.paddle_subscription_id)}/cancel`,
    { effective_from: 'next_billing_period' });
  if (!r.ok) console.error(`[paddle] cancel ${hh.paddle_subscription_id}: ${r.status} ${JSON.stringify(r.error || {})}`);
}

// ----- the operator's admin site (admin.<domain>, env.ADMIN_HOST) -----
// Cloudflare Access sits in front of it (an emailed code); every request is checked again here against Access's
// signed token, its audience and env.ADMIN_EMAILS, so a request that skipped Access is still refused. Not set up:
// nobody gets in.
// https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/

const b64urlBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
let accessCerts = null; // { team, keys, at }

async function accessKeys(team, fresh) {
  if (!fresh && accessCerts && accessCerts.team === team && now() - accessCerts.at < 3600e3) return accessCerts.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs: ${res.status}`);
  accessCerts = { team, keys: (await res.json()).keys || [], at: now() };
  return accessCerts.keys;
}
function resetAccessCache() { accessCerts = null; }

function adminList(env) { return String(env.ADMIN_EMAILS || '').toLowerCase().split(/[\s,]+/).filter(Boolean); }

/** The signed-in operator's email, or null. */
async function accessEmail(env, request) {
  const allow = adminList(env);
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !allow.length) return null;
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  const parts = token ? token.split('.') : [];
  if (parts.length !== 3) return null;
  try {
    const [h, pl, sig] = parts;
    const header = b64urlJson(h);
    const claims = b64urlJson(pl);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') return null;
    const team = String(env.ACCESS_TEAM_DOMAIN).replace(/^https?:\/\//, '').replace(/\/+$/, '');
    let jwk = (await accessKeys(team)).find((k) => k.kid === header.kid);
    if (!jwk) jwk = (await accessKeys(team, true)).find((k) => k.kid === header.kid); // Access rotates its keys
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(sig), new TextEncoder().encode(`${h}.${pl}`)))) return null;
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const secs = now() / 1000;
    if (!aud.includes(env.ACCESS_AUD) || claims.iss !== `https://${team}`) return null;
    if (typeof claims.exp !== 'number' || claims.exp < secs) return null;
    if (typeof claims.nbf === 'number' && claims.nbf > secs + 60) return null;
    const who = typeof claims.email === 'string' ? claims.email.toLowerCase() : '';
    return allow.includes(who) ? who : null;
  } catch {
    return null;
  }
}

async function adminHouseholds(env) {
  const { results: hhs } = await env.DB.prepare(
    `SELECT h.*, (SELECT COUNT(*) FROM devices d WHERE d.household_id = h.id) AS device_count
     FROM households h ORDER BY h.created_at DESC LIMIT 2000`,
  ).all();
  const { results: people } = await env.DB.prepare(
    'SELECT m.household_id, m.role, a.name, a.email FROM members m JOIN accounts a ON a.id = m.account_id ORDER BY m.joined_at',
  ).all();
  return json({
    billing: billingOn(env),
    households: hhs.map((h) => ({
      id: h.id, name: h.name, mode: h.mode, createdAt: h.created_at, storageBytes: h.storage_bytes, devices: h.device_count,
      members: people.filter((p) => p.household_id === h.id).map((p) => ({ name: p.name, email: p.email, role: p.role })),
      billing: billingOf(env, h), free: !!h.free, freeNote: h.free_note, subscriptionStatus: h.subscription_status,
      subscription: h.paddle_subscription_id, customer: h.paddle_customer_id,
    })),
  });
}

async function adminSetHousehold(env, request, id) {
  const body = await readJson(request);
  if (typeof body.free !== 'boolean') fail(400, 'Say whether the household is free (true or false).');
  const note = body.free ? (typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 200) : 'Free for life') : null;
  const res = await env.DB.prepare('UPDATE households SET free = ?, free_note = ? WHERE id = ?').bind(body.free ? 1 : 0, note, id).run();
  if (!res.meta.changes) fail(404, 'No household with that id.');
  return json({ ok: true });
}

async function adminGiftCodes(env) {
  const { results } = await env.DB.prepare('SELECT * FROM gift_codes ORDER BY created_at DESC LIMIT 1000').all();
  const names = new Map((await env.DB.prepare('SELECT id, name FROM households').all()).results.map((h) => [h.id, h.name]));
  return json({ codes: results.map((c) => ({ code: giftShow(c.code), note: c.note, usesLeft: c.uses_left, createdAt: c.created_at, usedAt: c.used_at, usedBy: c.used_by ? names.get(c.used_by) || 'a deleted household' : null })) });
}

async function adminCreateGift(env, request) {
  const body = await readJson(request);
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) || null : null;
  const uses = body.uses === undefined ? 1 : Math.floor(Number(body.uses));
  if (!(uses >= 1 && uses <= 100)) fail(400, 'A code can be used between 1 and 100 times.');
  for (let i = 0; i < 5; i++) {
    const code = newGiftCode();
    const r = await env.DB.prepare('INSERT OR IGNORE INTO gift_codes (code, note, uses_left, created_at) VALUES (?, ?, ?, ?)')
      .bind(code, note, uses, now()).run();
    if (r.meta.changes) return json({ code: giftShow(code), note, usesLeft: uses });
  }
  fail(503, 'Could not make a code. Please try again.');
}

async function adminDeleteGift(env, code) {
  await env.DB.prepare('DELETE FROM gift_codes WHERE code = ?').bind(giftNormal(code)).run();
  return json({ ok: true });
}

// Orders come straight from Paddle, so they always match what Paddle has (refunds included).
const ORDER_STATUSES = 'billed,paid,completed,past_due,canceled';
async function adminOrders(env, url) {
  if (!billingOn(env)) return json({ billing: false, orders: [], next: null });
  const q = new URLSearchParams({ status: ORDER_STATUSES, order_by: 'created_at[DESC]', per_page: '50', include: 'customer,adjustments_totals' });
  const after = url.searchParams.get('after');
  if (after && /^txn_[a-z0-9]{1,60}$/.test(after)) q.set('after', after);
  const r = await paddleCall(env, 'GET', `/transactions?${q}`);
  if (!r.ok) { console.error(`[paddle] list transactions: ${r.status} ${JSON.stringify(r.error || {})}`); fail(502, (r.error && r.error.detail) || 'Paddle did not answer.'); }
  const names = new Map((await env.DB.prepare('SELECT id, name FROM households').all()).results.map((h) => [h.id, h.name]));
  const list = r.data || [];
  const orders = list.map((t) => {
    const tot = (t.details && t.details.totals) || {};
    const adj = t.adjustments_totals || {};
    const hid = t.custom_data && t.custom_data.household_id;
    return {
      id: t.id, status: t.status, origin: t.origin, invoice: t.invoice_number || null,
      at: Date.parse(t.billed_at || t.created_at) || null,
      currency: tot.currency_code || t.currency_code, total: tot.grand_total ?? tot.total ?? null, tax: tot.tax ?? null,
      refunded: adj.total && Number(adj.total) ? adj.total : null,
      customer: t.customer ? { email: t.customer.email, name: t.customer.name } : null,
      subscription: t.subscription_id || null,
      household: hid ? { id: hid, name: names.get(hid) || null } : null,
    };
  });
  const more = r.meta && r.meta.pagination && r.meta.pagination.has_more;
  return json({ billing: true, orders, next: more && list.length ? list[list.length - 1].id : null });
}

async function adminInvoice(env, id) {
  const r = await paddleCall(env, 'GET', `/transactions/${id}/invoice`);
  if (!r.ok) fail(r.status === 404 ? 404 : 502, (r.error && r.error.detail) || 'Paddle has no invoice for that order.');
  return json({ url: r.data && r.data.url });
}

// A full refund. Paddle reviews refunds, so it shows as pending for a little while. With stop: true the
// subscription also ends now, so the household goes back to paused (or free, if it is).
async function adminRefund(env, request, id) {
  const body = await readJson(request);
  const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : 'Refund requested by the customer';
  const r = await paddleCall(env, 'POST', '/adjustments', { action: 'refund', type: 'full', transaction_id: id, reason });
  if (!r.ok) fail(400, (r.error && r.error.detail) || 'Paddle refused the refund.');
  let stopped = false;
  if (body.stop && typeof body.subscription === 'string' && /^sub_[a-z0-9]{1,60}$/.test(body.subscription)) {
    const c = await paddleCall(env, 'POST', `/subscriptions/${body.subscription}/cancel`, { effective_from: 'immediately' });
    if (!c.ok) console.error(`[paddle] cancel ${body.subscription}: ${c.status} ${JSON.stringify(c.error || {})}`);
    stopped = c.ok;
  }
  return json({ ok: true, status: r.data && r.data.status, stopped });
}

const ADMIN_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
};

// What the admin site serves, and where each file lives in the site folder.
const ADMIN_FILES = { '/': '/admin/', '/admin.js': '/admin/admin.js', '/admin.css': '/admin/admin.css', '/favicon.svg': '/favicon.svg' };

async function adminSite(request, env, url) {
  let res;
  const who = await accessEmail(env, request);
  const p = url.pathname;
  if (!who) {
    res = new Response('Not allowed. This site is only for the person running the service.', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  } else if (p.startsWith('/api/')) {
    const m = request.method;
    let r;
    try {
      if (m !== 'GET' && request.headers.get('X-Requested-With') !== 'admin') fail(403, 'Forbidden.');
      if (m === 'GET' && p === '/api/me') res = json({ email: who });
      else if (m === 'GET' && p === '/api/households') res = await adminHouseholds(env);
      else if (m === 'GET' && p === '/api/orders') res = await adminOrders(env, url);
      else if (m === 'GET' && p === '/api/gift-codes') res = await adminGiftCodes(env);
      else if (m === 'POST' && p === '/api/gift-codes') res = await adminCreateGift(env, request);
      else if ((r = /^\/api\/households\/([A-Za-z0-9-]{1,64})$/.exec(p)) && m === 'POST') res = await adminSetHousehold(env, request, r[1]);
      else if ((r = /^\/api\/gift-codes\/([A-Za-z0-9-]{1,20})$/.exec(p)) && m === 'DELETE') res = await adminDeleteGift(env, r[1]);
      else if ((r = /^\/api\/orders\/(txn_[a-z0-9]{1,60})\/invoice$/.exec(p)) && m === 'GET') res = await adminInvoice(env, r[1]);
      else if ((r = /^\/api\/orders\/(txn_[a-z0-9]{1,60})\/refund$/.exec(p)) && m === 'POST') res = await adminRefund(env, request, r[1]);
      else fail(404, 'Not found.');
    } catch (err) {
      if (err instanceof HttpError) res = json({ error: err.message }, err.status);
      else { console.error('[admin]', err && err.stack ? err.stack : err); res = json({ error: 'Something went wrong.' }, 500); }
    }
  } else if (env.ASSETS && ADMIN_FILES[p]) {
    res = await env.ASSETS.fetch(new Request(new URL(ADMIN_FILES[p], url), request));
  } else {
    res = new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(ADMIN_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

// Daily: a few days before a trial ends, email the household's owners once.
async function remindTrials(env) {
  if (!billingOn(env)) return;
  const t = now();
  const { results } = await env.DB.prepare(
    `SELECT id, name, COALESCE(trial_ends_at, created_at + ?1) AS ends FROM households
     WHERE free = 0 AND trial_reminded = 0 AND COALESCE(paid_until, 0) < ?2
       AND COALESCE(trial_ends_at, created_at + ?1) BETWEEN ?2 AND ?3`,
  ).bind(TRIAL, t, t + REMIND_BEFORE).all();
  const site = String(env.SITE_URL || '').replace(/\/+$/, '');
  for (const h of results) {
    const date = new Date(h.ends).toLocaleDateString('en-CA', { dateStyle: 'long', timeZone: 'UTC' });
    const { results: owners } = await env.DB.prepare(
      "SELECT a.email, a.name FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.household_id = ? AND m.role = 'owner'",
    ).bind(h.id).all();
    for (const o of owners) {
      await sendEmail(env, o.email, 'Your Household Budget trial ends soon',
        `Hi ${o.name},\n\nHosted sync for "${h.name}" is free until ${date}. To keep syncing after that, subscribe from ` +
        `Your account on the website${site ? `:\n\n${site}/account` : ''}\n\nOne subscription covers your whole household.\n\n` +
        "If you don't, nothing is lost: every computer keeps its full copy of the budget, and syncing picks up again " +
        'whenever you subscribe.\n');
    }
    await env.DB.prepare('UPDATE households SET trial_reminded = 1 WHERE id = ?').bind(h.id).run();
  }
}

// ---------- handlers ----------

async function signup(env, request) {
  const body = await readJson(request);
  const addr = email(body.email);
  const pass = password(body.password);
  const name = str(body.name, 'your name', { max: 100 });
  await limitOrFail(env, `signup:ip:${clientIp(request)}`, RATE.signupIp);

  const existing = await env.DB.prepare('SELECT id, email, name, verified_at FROM accounts WHERE email = ?').bind(addr).first();
  if (existing) {
    // Same answer either way, so sign-up doesn't reveal who has an account.
    if (!existing.verified_at && (await hit(env, `signup:email:${addr}`, RATE.signupEmail)) === true) {
      await sendVerification(env, request, existing);
    }
    return json({ ok: true });
  }
  const account = { id: crypto.randomUUID(), email: addr, name };
  try {
    await env.DB.prepare(
      'INSERT INTO accounts (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(account.id, addr, name, await hashPassword(pass), now()).run();
  } catch (err) {
    if (/UNIQUE/i.test(String(err && err.message))) return json({ ok: true });
    throw err;
  }
  await hit(env, `signup:email:${addr}`, RATE.signupEmail);
  await sendVerification(env, request, account);
  return json({ ok: true });
}

async function verify(env, request) {
  const body = await readJson(request);
  const accountId = await consumeEmailToken(env, str(body.token, 'the link token', { max: 100 }), 'verify');
  if (!accountId) fail(400, 'That link has expired or was already used.');
  await env.DB.prepare('UPDATE accounts SET verified_at = COALESCE(verified_at, ?) WHERE id = ?').bind(now(), accountId).run();
  return json({ ok: true });
}

async function login(env, request) {
  const body = await readJson(request);
  const addr = email(body.email);
  if (typeof body.password !== 'string' || !body.password) fail(400, 'Please provide your password.');
  const device = body.device || {};
  const deviceName = str(device.name, 'a device name', { max: 100 });
  if (device.kind !== 'desktop' && device.kind !== 'phone') fail(400, 'Device kind must be desktop or phone.');

  await limitOrFail(env, `login:ip:${clientIp(request)}`, RATE.loginIp);
  await limitOrFail(env, `login:email:${addr}`, RATE.loginEmail);

  const account = await env.DB.prepare(
    'SELECT id, email, name, password_hash, verified_at FROM accounts WHERE email = ?',
  ).bind(addr).first();
  const ok = await checkPassword(body.password.slice(0, 200), account ? account.password_hash : DUMMY_HASH);
  if (!account || !ok) fail(401, 'That email or password is not right.');
  if (!account.verified_at) fail(403, 'Please confirm your email first. Check your inbox for the link.');

  const member = await env.DB.prepare(
    'SELECT h.* FROM members m JOIN households h ON h.id = m.household_id WHERE m.account_id = ?',
  ).bind(account.id).first();

  const t = now();
  const deviceId = crypto.randomUUID();
  const token = newToken();
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO devices (id, account_id, name, kind, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(deviceId, account.id, deviceName, device.kind, t, t),
    env.DB.prepare(
      'INSERT INTO sessions (token_hash, device_id, account_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(await sha256Hex(token), deviceId, account.id, t, t),
  ]);
  let slot = null;
  let key;
  if (member) {
    slot = await assignSlot(env, member, deviceId);
    if (member.mode === 'recoverable') key = await unwrapHouseholdKey(env, member.id, member.wrapped_key);
  }
  const out = {
    token,
    account: { id: account.id, email: account.email, name: account.name },
    household: householdOut(member) || null,
    device: { id: deviceId, slot },
    mode: member ? member.mode : null,
  };
  if (key) out.key = key;
  return json(out);
}

async function logout(env, request) {
  const auth = await authenticate(env, request);
  await signOutDevices(env, 'id = ?', auth.device.id);
  return json({ ok: true });
}

async function forgot(env, request) {
  const body = await readJson(request);
  const addr = email(body.email);
  await limitOrFail(env, `forgot:ip:${clientIp(request)}`, RATE.forgotIp);
  // Over the per-email limit we still answer { ok }, so the answer never reveals anything.
  if ((await hit(env, `forgot:email:${addr}`, RATE.forgotEmail)) !== true) return json({ ok: true });
  const account = await env.DB.prepare('SELECT id, email, name FROM accounts WHERE email = ?').bind(addr).first();
  if (account) {
    const token = await createEmailToken(env, account.id, 'reset', RESET_TTL);
    const link = `${siteUrl(env, request)}/reset?token=${token}`;
    await sendEmail(env, account.email, 'Reset your Household Budget password',
      `Hi ${account.name},\n\nTo choose a new password, open this link:\n\n${link}\n\n` +
      'The link works once and expires in 1 hour. Resetting signs out all of your devices.\n' +
      'If you did not ask for this, you can ignore this email.\n');
  }
  return json({ ok: true });
}

async function reset(env, request) {
  const body = await readJson(request);
  const token = str(body.token, 'the link token', { max: 100 });
  const pass = password(body.password);
  const accountId = await consumeEmailToken(env, token, 'reset');
  if (!accountId) fail(400, 'That link has expired or was already used.');
  const t = now();
  await env.DB.batch([
    env.DB.prepare('UPDATE accounts SET password_hash = ?, verified_at = COALESCE(verified_at, ?) WHERE id = ?')
      .bind(await hashPassword(pass), t, accountId),
    // Sign out every device.
    env.DB.prepare('DELETE FROM sessions WHERE account_id = ?').bind(accountId),
    env.DB.prepare('DELETE FROM devices WHERE account_id = ?').bind(accountId),
    env.DB.prepare("UPDATE email_tokens SET used_at = ? WHERE account_id = ? AND purpose = 'reset' AND used_at IS NULL")
      .bind(t, accountId),
  ]);
  return json({ ok: true });
}

async function me(env, request) {
  const auth = await authenticate(env, request);
  const hh = auth.householdId
    ? await env.DB.prepare('SELECT * FROM households WHERE id = ?').bind(auth.householdId).first()
    : null;
  const deviceRows = hh
    ? await env.DB.prepare('SELECT * FROM devices WHERE household_id = ? ORDER BY created_at').bind(hh.id).all()
    : await env.DB.prepare('SELECT * FROM devices WHERE account_id = ? ORDER BY created_at').bind(auth.account.id).all();
  const memberRows = hh
    ? await env.DB.prepare(
      `SELECT a.id, a.name, a.email, m.role, m.joined_at FROM members m JOIN accounts a ON a.id = m.account_id
       WHERE m.household_id = ? ORDER BY m.joined_at`,
    ).bind(hh.id).all()
    : { results: [] };
  const out = {
    account: auth.account,
    household: householdOut(hh) || null,
    devices: deviceRows.results.map((d) => ({
      id: d.id, name: d.name, kind: d.kind, slot: d.slot, accountId: d.account_id,
      approved: !!d.approved, pending: !!(hh && hh.mode === 'private' && d.public_key && !d.approved),
      createdAt: d.created_at, lastSeenAt: d.last_seen_at, current: d.id === auth.device.id,
    })),
    members: memberRows.results.map((m) => ({ id: m.id, name: m.name, email: m.email, role: m.role, joinedAt: m.joined_at })),
    mode: hh ? hh.mode : null,
    billing: billingOf(env, hh) || undefined,
    // This device's own details. In Private mode a newly approved device reads its wrapped key here.
    device: { id: auth.device.id, slot: auth.device.slot, approved: auth.device.approved },
  };
  if (hh && hh.mode === 'private') {
    out.device.wrappedKey = auth.device.wrappedKey || null;
    out.recoveryWrappedKey = hh.recovery_wrapped_key;
  }
  return json(out);
}

async function createHousehold(env, request) {
  const auth = await authenticate(env, request);
  if (auth.householdId) fail(409, 'You are already in a household.');
  const body = await readJson(request);
  const name = str(body.name, 'a household name', { max: 100 });
  const mode = body.mode === undefined ? 'recoverable' : body.mode;
  if (mode !== 'recoverable' && mode !== 'private') fail(400, 'Mode must be recoverable or private.');
  const id = crypto.randomUUID();
  let wrapped = null;
  let recovery = null;
  let deviceKey = null;
  if (mode === 'recoverable') {
    let raw;
    try { raw = b64decode(body.key); } catch { raw = null; }
    if (!raw || raw.length !== 32) fail(400, 'Please provide the household key (32 bytes, base64).');
    wrapped = await wrapHouseholdKey(env, id, raw);
  } else {
    if (body.key !== undefined) fail(400, 'In Private mode the household key never goes to the service.');
    deviceKey = str(body.wrappedKey, 'the wrapped key', { max: 8192 });
    recovery = str(body.recoveryWrappedKey, 'the recovery-wrapped key', { max: 8192 });
  }
  const t = now();
  try {
    await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO households (id, name, mode, wrapped_key, recovery_wrapped_key, created_at, trial_ends_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(id, name, mode, wrapped, recovery, t, t + TRIAL),
      env.DB.prepare("INSERT INTO members (account_id, household_id, role, joined_at) VALUES (?, ?, 'owner', ?)")
        .bind(auth.account.id, id, t),
    ]);
  } catch (err) {
    if (/UNIQUE|PRIMARY/i.test(String(err && err.message))) fail(409, 'You are already in a household.');
    throw err;
  }
  const hh = await env.DB.prepare('SELECT * FROM households WHERE id = ?').bind(id).first();
  await attachDevices(env, auth.account.id, hh);
  if (deviceKey) {
    // The creating device made the key, so it is approved with its own wrapped copy.
    await env.DB.prepare('UPDATE devices SET approved = 1, wrapped_key = ? WHERE id = ?').bind(deviceKey, auth.device.id).run();
  }
  const slot = (await env.DB.prepare('SELECT slot FROM devices WHERE id = ?').bind(auth.device.id).first())?.slot ?? null;
  return json({ household: { ...householdOut(hh), slot }, billing: billingOf(env, hh) || undefined });
}

async function createInvite(env, request) {
  const auth = await authenticate(env, request);
  const hh = await requireHousehold(env, auth);
  const body = await readJson(request);
  const addr = email(body.email);
  if (addr === auth.account.email.toLowerCase()) fail(400, 'You are already in this household.');
  await limitOrFail(env, `invite:${auth.account.id}`, RATE.invites);
  const token = newToken();
  const t = now();
  await env.DB.prepare(
    'INSERT INTO invites (token_hash, household_id, email, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).bind(await sha256Hex(token), hh.id, addr, auth.account.id, t, t + INVITE_TTL).run();
  const link = `${siteUrl(env, request)}/invite?token=${token}`;
  await sendEmail(env, addr, `${auth.account.name} invited you to a household budget`,
    `Hi,\n\n${auth.account.name} invited you to share the household budget "${hh.name}".\n\n` +
    `To join, create an account (or sign in) with this email address, then open:\n\n${link}\n\n` +
    'The invite works once and expires in 7 days.\n');
  return json({ ok: true });
}

async function acceptInvite(env, request) {
  const auth = await authenticate(env, request);
  const body = await readJson(request);
  const tokenHash = await sha256Hex(str(body.token, 'the invite token', { max: 100 }));
  const t = now();
  const invite = await env.DB.prepare(
    'SELECT * FROM invites WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?',
  ).bind(tokenHash, t).first();
  if (!invite) fail(400, 'That invite has expired or was already used.');
  if (invite.email.toLowerCase() !== auth.account.email.toLowerCase()) {
    fail(403, 'This invite was sent to a different email address. Sign in with that address to accept it.');
  }
  if (auth.householdId || auth.role) fail(409, 'You are already in a household. Leave it before joining another.');
  const used = await env.DB.prepare(
    'UPDATE invites SET used_at = ? WHERE token_hash = ? AND used_at IS NULL RETURNING household_id',
  ).bind(t, tokenHash).first();
  if (!used) fail(400, 'That invite has expired or was already used.');
  const hh = await env.DB.prepare('SELECT * FROM households WHERE id = ?').bind(invite.household_id).first();
  if (!hh) fail(400, 'That household no longer exists.');
  try {
    await env.DB.prepare("INSERT INTO members (account_id, household_id, role, joined_at) VALUES (?, ?, 'member', ?)")
      .bind(auth.account.id, hh.id, t).run();
  } catch (err) {
    if (/UNIQUE|PRIMARY/i.test(String(err && err.message))) fail(409, 'You are already in a household.');
    throw err;
  }
  await attachDevices(env, auth.account.id, hh);
  const slot = (await env.DB.prepare('SELECT slot FROM devices WHERE id = ?').bind(auth.device.id).first())?.slot ?? null;
  const out = { household: { ...householdOut(hh), slot }, mode: hh.mode };
  if (hh.mode === 'recoverable') out.key = await unwrapHouseholdKey(env, hh.id, hh.wrapped_key);
  return json(out);
}

async function setPublicKey(env, request) {
  const auth = await authenticate(env, request);
  const body = await readJson(request);
  const publicKey = str(body.publicKey, 'a public key', { max: 8192 });
  if (auth.device.approved && auth.device.wrappedKey) fail(409, 'This device is already approved.');
  await env.DB.prepare('UPDATE devices SET public_key = ? WHERE id = ?').bind(publicKey, auth.device.id).run();
  return json({ ok: true });
}

async function pendingDevices(env, request) {
  const auth = await authenticate(env, request);
  const hh = await requireHousehold(env, auth);
  if (hh.mode !== 'private') return json([]);
  const { results } = await env.DB.prepare(
    `SELECT id, name, kind, public_key FROM devices
     WHERE household_id = ? AND approved = 0 AND public_key IS NOT NULL ORDER BY created_at`,
  ).bind(hh.id).all();
  return json(results.map((d) => ({ id: d.id, name: d.name, kind: d.kind, publicKey: d.public_key })));
}

async function approveDevice(env, request, id) {
  const auth = await authenticate(env, request);
  const hh = await requireHousehold(env, auth);
  if (hh.mode !== 'private') fail(400, 'Only Private households approve devices.');
  const body = await readJson(request);
  const wrappedKey = str(body.wrappedKey, 'the wrapped key', { max: 8192 });
  // A device that unlocked the key with the recovery key may approve itself.
  if (!auth.device.approved && id !== auth.device.id) fail(403, 'Only an approved device can approve others.');
  const res = await env.DB.prepare(
    `UPDATE devices SET approved = 1, wrapped_key = ?
     WHERE id = ? AND household_id = ? AND public_key IS NOT NULL AND approved = 0`,
  ).bind(wrappedKey, id, hh.id).run();
  if (!res.meta.changes) fail(404, 'No device is waiting for approval with that id.');
  return json({ ok: true });
}

async function deleteDevice(env, request, id) {
  const auth = await authenticate(env, request);
  // Allowed: any device in the caller's household, or one of the caller's own devices.
  const found = await env.DB.prepare(
    'SELECT id FROM devices WHERE id = ? AND ((household_id IS NOT NULL AND household_id = ?) OR account_id = ?)',
  ).bind(id, auth.householdId, auth.account.id).first();
  if (!found) fail(404, 'No device with that id.');
  await signOutDevices(env, 'id = ?', found.id);
  return json({ ok: true });
}

async function postEntry(env, request) {
  const auth = await authenticate(env, request);
  const hh = await requireHousehold(env, auth);
  const kind = request.headers.get('X-Kind');
  if (kind !== 'changes' && kind !== 'snapshot') fail(400, 'X-Kind must be changes or snapshot.');
  requireSyncing(env, hh);
  const bytes = await readBody(request, LIMITS.entryBytes);
  if (!bytes.length) fail(400, 'The entry is empty.');
  await sweepPendingEntries(env, hh.id);
  await reserveStorage(env, hh.id, bytes.length);
  const row = await env.DB.prepare(
    'INSERT INTO entries (household_id, kind, device_id, size, at) VALUES (?, ?, ?, ?, ?) RETURNING seq',
  ).bind(hh.id, kind, auth.device.id, bytes.length, now()).first();
  try {
    await env.FILES.put(`entries/${hh.id}/${row.seq}`, bytes);
  } catch (err) {
    await env.DB.prepare('DELETE FROM entries WHERE seq = ?').bind(row.seq).run();
    await releaseStorage(env, hh.id, bytes.length);
    throw err;
  }
  await env.DB.prepare('UPDATE entries SET committed = 1 WHERE seq = ?').bind(row.seq).run();
  return json({ seq: row.seq });
}

async function listEntries(env, request, url) {
  const auth = await authenticate(env, request);
  const hh = await requireHousehold(env, auth);
  const after = Math.max(0, Math.floor(Number(url.searchParams.get('after') || 0)) || 0);
  let limit = Math.floor(Number(url.searchParams.get('limit') || LIMITS.pageDefault)) || LIMITS.pageDefault;
  limit = Math.min(Math.max(limit, 1), LIMITS.pageMax);
  // Stop before any entry still being written, so a reader never moves past it and misses it.
  const pending = await env.DB.prepare(
    'SELECT MIN(seq) AS seq FROM entries WHERE household_id = ? AND committed = 0 AND at >= ?',
  ).bind(hh.id, now() - PENDING_STALE).first();
  const cap = pending && pending.seq != null ? pending.seq : Number.MAX_SAFE_INTEGER;
  const { results } = await env.DB.prepare(
    `SELECT seq, kind, device_id, size, at FROM entries
     WHERE household_id = ? AND committed = 1 AND seq > ? AND seq < ? ORDER BY seq LIMIT ?`,
  ).bind(hh.id, after, cap, limit).all();
  const snap = await env.DB.prepare(
    "SELECT MAX(seq) AS seq FROM entries WHERE household_id = ? AND committed = 1 AND kind = 'snapshot' AND seq < ?",
  ).bind(hh.id, cap).first();
  return json({
    entries: results.map((e) => ({ seq: e.seq, kind: e.kind, device: e.device_id, size: e.size, at: e.at })),
    snapshot: snap && snap.seq != null ? snap.seq : null,
    billing: billingOf(env, hh) || undefined,
  });
}

function rawResponse(obj) {
  return new Response(obj.body, {
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(obj.size) },
  });
}

async function getEntry(env, request, seq) {
  const auth = await authenticate(env, request);
  const hh = await requireHousehold(env, auth);
  if (!/^\d{1,15}$/.test(seq)) fail(404, 'No entry with that number.');
  const row = await env.DB.prepare(
    'SELECT seq FROM entries WHERE seq = ? AND household_id = ? AND committed = 1',
  ).bind(Number(seq), hh.id).first();
  if (!row) fail(404, 'No entry with that number.');
  const obj = await env.FILES.get(`entries/${hh.id}/${row.seq}`);
  if (!obj) fail(404, 'No entry with that number.');
  return rawResponse(obj);
}

const SHA_RE = /^[0-9a-f]{64}$/;

async function putBlob(env, request, sha) {
  const auth = await authenticate(env, request);
  const hh = await requireHousehold(env, auth);
  if (!SHA_RE.test(sha)) fail(400, 'Blob names are 64 lowercase hex characters (SHA-256).');
  requireSyncing(env, hh);
  const exists = await env.DB.prepare('SELECT 1 AS x FROM blobs WHERE household_id = ? AND sha256 = ?').bind(hh.id, sha).first();
  if (exists) {
    if (request.body) await request.body.cancel().catch(() => {});
    return json({ ok: true });
  }
  const bytes = await readBody(request, LIMITS.blobBytes);
  if (!bytes.length) fail(400, 'The file is empty.');
  await reserveStorage(env, hh.id, bytes.length);
  try {
    await env.FILES.put(`blobs/${hh.id}/${sha}`, bytes);
  } catch (err) {
    await releaseStorage(env, hh.id, bytes.length);
    throw err;
  }
  const res = await env.DB.prepare(
    'INSERT OR IGNORE INTO blobs (household_id, sha256, size, at) VALUES (?, ?, ?, ?)',
  ).bind(hh.id, sha, bytes.length, now()).run();
  if (!res.meta.changes) await releaseStorage(env, hh.id, bytes.length); // another upload won the race
  return json({ ok: true });
}

async function getBlob(env, request, sha) {
  const auth = await authenticate(env, request);
  const hh = await requireHousehold(env, auth);
  if (!SHA_RE.test(sha)) fail(404, 'No file with that name.');
  const row = await env.DB.prepare('SELECT 1 AS x FROM blobs WHERE household_id = ? AND sha256 = ?').bind(hh.id, sha).first();
  if (!row) fail(404, 'No file with that name.');
  const obj = await env.FILES.get(`blobs/${hh.id}/${sha}`);
  if (!obj) fail(404, 'No file with that name.');
  return rawResponse(obj);
}

async function deleteAccount(env, request) {
  const auth = await authenticate(env, request);
  const body = await readJson(request);
  if (typeof body.password !== 'string' || !body.password) fail(400, 'Please type your password to confirm.');
  const account = await env.DB.prepare('SELECT password_hash FROM accounts WHERE id = ?').bind(auth.account.id).first();
  if (!account || !(await checkPassword(body.password.slice(0, 200), account.password_hash))) {
    fail(401, 'That password is not right.');
  }
  const householdId = auth.role
    ? (await env.DB.prepare('SELECT household_id FROM members WHERE account_id = ?').bind(auth.account.id).first())?.household_id
    : null;
  // Removes the account with its sessions, devices, membership and email links.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM devices WHERE account_id = ?').bind(auth.account.id),
    env.DB.prepare('DELETE FROM sessions WHERE account_id = ?').bind(auth.account.id),
    env.DB.prepare('DELETE FROM email_tokens WHERE account_id = ?').bind(auth.account.id),
    env.DB.prepare('DELETE FROM members WHERE account_id = ?').bind(auth.account.id),
    env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(auth.account.id),
  ]);
  if (householdId) {
    const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM members WHERE household_id = ?').bind(householdId).first();
    if (!left.n) {
      try { await stopRenewing(env, await env.DB.prepare('SELECT * FROM households WHERE id = ?').bind(householdId).first()); }
      catch (err) { console.error(`[delete] stop renewing ${householdId}: ${err && err.message}`); }
      // If this is interrupted, the daily cleanup finishes it (the household has no members left).
      try { await wipeHousehold(env, householdId); } catch (err) { console.error(`[delete] wipe ${householdId} failed: ${err && err.message}`); }
    } else {
      // Promote someone so the household keeps an owner.
      await env.DB.prepare(
        `UPDATE members SET role = 'owner' WHERE account_id = (SELECT account_id FROM members WHERE household_id = ?
         ORDER BY joined_at LIMIT 1) AND NOT EXISTS (SELECT 1 FROM members WHERE household_id = ? AND role = 'owner')`,
      ).bind(householdId, householdId).run();
    }
  }
  return json({ ok: true });
}

// ---------- routing ----------

async function route(request, env, url) {
  const { pathname: p } = url;
  const m = request.method;
  if (m === 'POST' && p === '/v1/signup') return signup(env, request);
  if (m === 'POST' && p === '/v1/verify') return verify(env, request);
  if (m === 'POST' && p === '/v1/login') return login(env, request);
  if (m === 'POST' && p === '/v1/logout') return logout(env, request);
  if (m === 'POST' && p === '/v1/password/forgot') return forgot(env, request);
  if (m === 'POST' && p === '/v1/password/reset') return reset(env, request);
  if (m === 'GET' && p === '/v1/me') return me(env, request);
  if (m === 'POST' && p === '/v1/households') return createHousehold(env, request);
  if (m === 'POST' && p === '/v1/invites') return createInvite(env, request);
  if (m === 'POST' && p === '/v1/invites/accept') return acceptInvite(env, request);
  if (m === 'POST' && p === '/v1/devices/me/publickey') return setPublicKey(env, request);
  if (m === 'GET' && p === '/v1/devices/pending') return pendingDevices(env, request);
  if (m === 'POST' && p === '/v1/entries') return postEntry(env, request);
  if (m === 'GET' && p === '/v1/entries') return listEntries(env, request, url);
  if (m === 'DELETE' && p === '/v1/account') return deleteAccount(env, request);
  if (m === 'GET' && p === '/v1/billing/config') return billingConfig(env);
  if (m === 'POST' && p === '/v1/billing/checkout') return billingCheckout(env, request);
  if (m === 'POST' && p === '/v1/billing/portal') return billingPortal(env, request);
  if (m === 'POST' && p === '/v1/billing/redeem') return redeemGift(env, request);
  if (m === 'POST' && p === '/v1/paddle/webhook') return paddleWebhook(env, request);
  let r;
  if ((r = /^\/v1\/devices\/([A-Za-z0-9-]{1,64})\/approve$/.exec(p)) && m === 'POST') return approveDevice(env, request, r[1]);
  if ((r = /^\/v1\/devices\/([A-Za-z0-9-]{1,64})$/.exec(p)) && m === 'DELETE') return deleteDevice(env, request, r[1]);
  if ((r = /^\/v1\/entries\/([^/]+)$/.exec(p)) && m === 'GET') return getEntry(env, request, r[1]);
  if ((r = /^\/v1\/blobs\/([^/]+)$/.exec(p))) {
    if (m === 'PUT') return putBlob(env, request, r[1]);
    if (m === 'GET') return getBlob(env, request, r[1]);
  }
  fail(404, 'Not found.');
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  // Browsers: same origin only. Native apps send no Origin header.
  const origin = request.headers.get('Origin');
  const sameOrigin = !origin || origin === url.origin;
  const cors = origin && sameOrigin
    ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
    : {};
  let res;
  if (!sameOrigin) {
    res = json({ error: 'Requests from other websites are not allowed.' }, 403);
  } else if (request.method === 'OPTIONS') {
    res = new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Kind',
        'Access-Control-Max-Age': '600',
      },
    });
  } else {
    try {
      res = await route(request, env, url);
    } catch (err) {
      if (err instanceof HttpError) {
        res = json({ error: err.message }, err.status, err.headers);
      } else {
        console.error('[error]', err && err.stack ? err.stack : err);
        res = json({ error: 'Something went wrong on our side. Please try again.' }, 500);
      }
    }
  }
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, ...cors })) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

// Daily: finish household wipes that were interrupted, and drop expired rows.
async function cleanup(env) {
  const t = now();
  const { results } = await env.DB.prepare(
    'SELECT id FROM households h WHERE NOT EXISTS (SELECT 1 FROM members m WHERE m.household_id = h.id) AND created_at < ?',
  ).bind(t - 3600e3).all();
  for (const h of results) await wipeHousehold(env, h.id);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(t - 24 * 3600e3),
    env.DB.prepare('DELETE FROM email_tokens WHERE expires_at < ?').bind(t - 24 * 3600e3),
    env.DB.prepare('DELETE FROM invites WHERE expires_at < ?').bind(t - 24 * 3600e3),
    env.DB.prepare('DELETE FROM paddle_events WHERE at < ?').bind(t - 90 * 24 * 3600e3),
  ]);
  await remindTrials(env);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (env.ADMIN_HOST && url.hostname === env.ADMIN_HOST) return adminSite(request, env, url);
    if (url.pathname === '/v1' || url.pathname.startsWith('/v1/')) return handleApi(request, env);
    // the admin site's files are served only on its own address
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return new Response('Not found', { status: 404 });
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(cleanup(env));
  },
};

export { cleanup, remindTrials, resetAccessCache };
