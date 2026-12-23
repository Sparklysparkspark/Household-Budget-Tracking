// API tests: run with `node --test` from cloud/. No Cloudflare account needed.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import worker, { LIMITS, cleanup } from '../src/index.js';
import { D1Shim, R2Shim } from '../testkit/shims.js';

const SCHEMA = fileURLToPath(new URL('../schema.sql', import.meta.url));
const ORIGIN = 'https://budget.test';
const PASSWORD = 'correct horse battery';

// Emails are captured by stubbing fetch to the email API.
let outbox = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  outbox = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.resend.com/emails');
    const body = JSON.parse(init.body);
    outbox.push({ to: body.to[0], subject: body.subject, text: body.text, from: body.from });
    return new Response(JSON.stringify({ id: 'x' }), { status: 200 });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

function makeEnv(extra = {}) {
  return {
    DB: new D1Shim(SCHEMA),
    FILES: new R2Shim(),
    KEY_WRAP_SECRET: 'test-secret-that-is-long-enough-0123456789',
    EMAIL_API_KEY: 'test-key',
    EMAIL_FROM: 'Household Budget <no-reply@example.com>',
    SITE_URL: ORIGIN,
    ...extra,
  };
}

async function call(env, method, path, { body, token, headers = {}, ip = '192.0.2.1', raw } = {}) {
  const h = new Headers(headers);
  if (token) h.set('Authorization', `Bearer ${token}`);
  if (ip) h.set('CF-Connecting-IP', ip);
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { payload = JSON.stringify(body); h.set('Content-Type', 'application/json'); }
  const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: h, body: payload }), env);
  const type = res.headers.get('Content-Type') || '';
  const data = type.includes('json') ? await res.json() : new Uint8Array(await res.arrayBuffer());
  return { status: res.status, data, headers: res.headers };
}

function linkToken(to, path) {
  const mail = [...outbox].reverse().find((m) => m.to === to && m.text.includes(path));
  assert.ok(mail, `expected an email to ${to} with ${path}`);
  return new RegExp(`${path}\\?token=([A-Za-z0-9_-]+)`).exec(mail.text)[1];
}

const randomKey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');

async function signupVerified(env, email, name = 'Test Person') {
  assert.equal((await call(env, 'POST', '/v1/signup', { body: { email, password: PASSWORD, name } })).status, 200);
  const r = await call(env, 'POST', '/v1/verify', { body: { token: linkToken(email, '/verify') } });
  assert.equal(r.status, 200);
}

async function login(env, email, { password = PASSWORD, kind = 'desktop', name = 'Laptop', ip } = {}) {
  return call(env, 'POST', '/v1/login', { body: { email, password, device: { name, kind } }, ip });
}

// A user with a Recoverable household and one signed-in device.
async function householdUser(env, email, { mode = 'recoverable' } = {}) {
  await signupVerified(env, email);
  const l = await login(env, email);
  assert.equal(l.status, 200);
  const key = randomKey();
  const body = mode === 'recoverable'
    ? { name: 'Home', mode, key }
    : { name: 'Home', mode, wrappedKey: 'wrapped-for-device-1', recoveryWrappedKey: 'wrapped-for-recovery' };
  const h = await call(env, 'POST', '/v1/households', { token: l.data.token, body });
  assert.equal(h.status, 200, JSON.stringify(h.data));
  return { token: l.data.token, deviceId: l.data.device.id, household: h.data.household, key };
}

const bytes = (n, fill = 7) => new Uint8Array(n).fill(fill);
const postEntry = (env, token, data, kind = 'changes') =>
  call(env, 'POST', '/v1/entries', { token, raw: data, headers: { 'X-Kind': kind } });
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

// ---------- accounts ----------

test('signup, verify, login', async () => {
  const env = makeEnv();
  const email = 'person@example.com';
  const s = await call(env, 'POST', '/v1/signup', { body: { email, password: PASSWORD, name: 'Pat' } });
  assert.deepEqual(s.data, { ok: true });
  assert.equal(outbox.length, 1);
  assert.match(outbox[0].text, /https:\/\/budget\.test\/verify\?token=/);

  const early = await login(env, email);
  assert.equal(early.status, 403, 'must confirm email before signing in');

  const token = linkToken(email, '/verify');
  assert.equal((await call(env, 'POST', '/v1/verify', { body: { token } })).status, 200);
  assert.equal((await call(env, 'POST', '/v1/verify', { body: { token } })).status, 400, 'link is single use');

  const l = await login(env, 'Person@Example.com');
  assert.equal(l.status, 200);
  assert.ok(l.data.token);
  assert.equal(l.data.household, null);
  assert.equal(l.data.mode, null);
  assert.equal(l.data.device.slot, null);
  assert.equal(l.data.key, undefined);
  assert.equal(l.data.account.email, email);

  const me = await call(env, 'GET', '/v1/me', { token: l.data.token });
  assert.equal(me.status, 200);
  assert.equal(me.data.account.name, 'Pat');
  assert.equal(me.data.devices.length, 1);

  // Stored values are hashes, never the secrets themselves.
  const acct = env.DB.q('SELECT password_hash FROM accounts')[0];
  assert.match(acct.password_hash, /^pbkdf2\$100000\$/);
  assert.ok(!acct.password_hash.includes(PASSWORD));
  const sess = env.DB.q('SELECT token_hash FROM sessions')[0];
  assert.match(sess.token_hash, /^[0-9a-f]{64}$/);
  assert.notEqual(sess.token_hash, l.data.token);

  assert.equal((await call(env, 'POST', '/v1/logout', { token: l.data.token })).status, 200);
  assert.equal((await call(env, 'GET', '/v1/me', { token: l.data.token })).status, 401);
  assert.equal(env.DB.q('SELECT * FROM devices').length, 0);
});

test('duplicate signup answers the same and does not change the password', async () => {
  const env = makeEnv();
  await signupVerified(env, 'dup@example.com');
  const again = await call(env, 'POST', '/v1/signup', { body: { email: 'dup@example.com', password: 'another password', name: 'X' } });
  assert.deepEqual(again.data, { ok: true });
  assert.equal((await login(env, 'dup@example.com')).status, 200);
  assert.equal((await login(env, 'dup@example.com', { password: 'another password' })).status, 401);
});

test('wrong password and unknown email look the same', async () => {
  const env = makeEnv();
  await signupVerified(env, 'a@example.com');
  const wrong = await login(env, 'a@example.com', { password: 'nope nope nope' });
  const unknown = await login(env, 'nobody@example.com');
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrong.data.error, unknown.data.error);
  assert.equal((await call(env, 'GET', '/v1/me')).status, 401);
  assert.equal((await call(env, 'GET', '/v1/me', { token: 'made-up' })).status, 401);
});

test('sign-in is rate limited per email and per IP', async () => {
  const env = makeEnv();
  await signupVerified(env, 'a@example.com');
  for (let i = 0; i < 10; i++) {
    assert.equal((await login(env, 'a@example.com', { password: 'wrong password', ip: `198.51.100.${i}` })).status, 401);
  }
  const blocked = await login(env, 'a@example.com', { ip: '198.51.100.99' });
  assert.equal(blocked.status, 429, 'even the right password is refused once the email is over the limit');
  assert.ok(Number(blocked.headers.get('Retry-After')) > 0);

  // Per IP: 30 attempts across different emails from one address.
  const env2 = makeEnv();
  for (let i = 0; i < 30; i++) await login(env2, `x${i}@example.com`, { ip: '203.0.113.5' });
  assert.equal((await login(env2, 'y@example.com', { ip: '203.0.113.5' })).status, 429);
  assert.equal((await login(env2, 'y@example.com', { ip: '203.0.113.6' })).status, 401);
});

test('forgot password is rate limited and never reveals whether the email exists', async () => {
  const env = makeEnv();
  await signupVerified(env, 'a@example.com');
  outbox = [];
  const unknown = await call(env, 'POST', '/v1/password/forgot', { body: { email: 'nobody@example.com' } });
  assert.deepEqual(unknown.data, { ok: true });
  assert.equal(outbox.length, 0);
  for (let i = 0; i < 5; i++) {
    const r = await call(env, 'POST', '/v1/password/forgot', { body: { email: 'a@example.com' }, ip: `198.51.100.${i}` });
    assert.deepEqual(r.data, { ok: true });
  }
  assert.equal(outbox.length, 3, 'only 3 reset emails per hour per address');
  for (let i = 0; i < 10; i++) await call(env, 'POST', '/v1/password/forgot', { body: { email: `z${i}@example.com` }, ip: '203.0.113.9' });
  assert.equal((await call(env, 'POST', '/v1/password/forgot', { body: { email: 'q@example.com' }, ip: '203.0.113.9' })).status, 429);
});

test('password reset signs out every device', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  const phone = await login(env, 'a@example.com', { kind: 'phone', name: 'Phone' });
  await call(env, 'POST', '/v1/password/forgot', { body: { email: 'a@example.com' } });
  const token = linkToken('a@example.com', '/reset');
  assert.equal((await call(env, 'POST', '/v1/password/reset', { body: { token, password: 'short' } })).status, 400);
  assert.equal((await call(env, 'POST', '/v1/password/reset', { body: { token, password: 'a brand new password' } })).status, 200);
  assert.equal((await call(env, 'POST', '/v1/password/reset', { body: { token, password: 'again again again' } })).status, 400);
  assert.equal((await call(env, 'GET', '/v1/me', { token: a.token })).status, 401);
  assert.equal((await call(env, 'GET', '/v1/me', { token: phone.data.token })).status, 401);
  assert.equal(env.DB.q('SELECT * FROM sessions').length, 0);
  assert.equal((await login(env, 'a@example.com')).status, 401);
  const l = await login(env, 'a@example.com', { password: 'a brand new password' });
  assert.equal(l.status, 200);
  assert.equal(l.data.key, a.key, 'Recoverable: the key comes back after a reset');
});

// ---------- key modes ----------

test('Recoverable login returns the household key; it is stored wrapped', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  assert.equal(a.household.mode, 'recoverable');
  assert.equal(a.household.slot, 1);
  const stored = env.DB.q('SELECT wrapped_key FROM households')[0].wrapped_key;
  assert.ok(stored.startsWith('v1.'));
  assert.ok(!stored.includes(a.key));
  const l = await login(env, 'a@example.com', { kind: 'phone' });
  assert.equal(l.data.mode, 'recoverable');
  assert.equal(l.data.key, a.key);
  assert.equal(l.data.device.slot, 2);

  // A wrapped key copied onto another household cannot be unwrapped there.
  const b = await householdUser(env, 'b@example.com');
  env.DB.q('UPDATE households SET wrapped_key = ? WHERE id = ?', stored, b.household.id);
  assert.equal((await login(env, 'b@example.com')).status, 500);
});

test('Private mode never returns the key; device approve flow', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com', { mode: 'private' });
  assert.equal(a.household.mode, 'private');
  assert.equal(env.DB.q('SELECT wrapped_key FROM households')[0].wrapped_key, null);

  const second = await login(env, 'a@example.com', { kind: 'phone', name: 'Phone' });
  assert.equal(second.status, 200);
  assert.equal(second.data.mode, 'private');
  assert.equal('key' in second.data, false);
  assert.equal(second.data.device.slot, 2);

  let me = await call(env, 'GET', '/v1/me', { token: second.data.token });
  assert.equal(me.data.device.approved, false);
  assert.equal(me.data.device.wrappedKey, null);
  assert.equal(me.data.recoveryWrappedKey, 'wrapped-for-recovery');

  const first = await call(env, 'GET', '/v1/me', { token: a.token });
  assert.equal(first.data.device.approved, true);
  assert.equal(first.data.device.wrappedKey, 'wrapped-for-device-1');

  assert.deepEqual((await call(env, 'GET', '/v1/devices/pending', { token: a.token })).data, []);
  assert.equal((await call(env, 'POST', '/v1/devices/me/publickey', { token: second.data.token, body: { publicKey: 'PUB-2' } })).status, 200);
  const pending = await call(env, 'GET', '/v1/devices/pending', { token: a.token });
  assert.deepEqual(pending.data, [{ id: second.data.device.id, name: 'Phone', kind: 'phone', publicKey: 'PUB-2' }]);

  // An unapproved device cannot approve another.
  const third = await login(env, 'a@example.com', { name: 'Tablet' });
  await call(env, 'POST', '/v1/devices/me/publickey', { token: third.data.token, body: { publicKey: 'PUB-3' } });
  const bad = await call(env, 'POST', `/v1/devices/${second.data.device.id}/approve`, { token: third.data.token, body: { wrappedKey: 'evil' } });
  assert.equal(bad.status, 403);

  const ok = await call(env, 'POST', `/v1/devices/${second.data.device.id}/approve`, { token: a.token, body: { wrappedKey: 'wrapped-for-device-2' } });
  assert.equal(ok.status, 200);
  me = await call(env, 'GET', '/v1/me', { token: second.data.token });
  assert.equal(me.data.device.approved, true);
  assert.equal(me.data.device.wrappedKey, 'wrapped-for-device-2');
  const again = await call(env, 'POST', `/v1/devices/${second.data.device.id}/approve`, { token: a.token, body: { wrappedKey: 'x' } });
  assert.equal(again.status, 404, 'already approved');

  // Logging in again never returns a key in Private mode.
  const l = await login(env, 'a@example.com');
  assert.equal('key' in l.data, false);

  // Recovery path: a device that unlocked the key itself may approve itself.
  const self = await call(env, 'POST', `/v1/devices/${third.data.device.id}/approve`, { token: third.data.token, body: { wrappedKey: 'self' } });
  assert.equal(self.status, 200);

  // Private households refuse a raw key.
  await signupVerified(env, 'c@example.com');
  const c = await login(env, 'c@example.com');
  const r = await call(env, 'POST', '/v1/households', { token: c.data.token, body: { name: 'H', mode: 'private', key: randomKey(), wrappedKey: 'w', recoveryWrappedKey: 'r' } });
  assert.equal(r.status, 400);
});

test('household creation checks', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  const again = await call(env, 'POST', '/v1/households', { token: a.token, body: { name: 'Two', mode: 'recoverable', key: randomKey() } });
  assert.equal(again.status, 409);
  await signupVerified(env, 'b@example.com');
  const b = await login(env, 'b@example.com');
  const badKey = await call(env, 'POST', '/v1/households', { token: b.data.token, body: { name: 'H', mode: 'recoverable', key: 'c2hvcnQ=' } });
  assert.equal(badKey.status, 400);
  const badMode = await call(env, 'POST', '/v1/households', { token: b.data.token, body: { name: 'H', mode: 'open', key: randomKey() } });
  assert.equal(badMode.status, 400);
  const noSecret = makeEnv({ KEY_WRAP_SECRET: undefined });
  await signupVerified(noSecret, 'c@example.com');
  const c = await login(noSecret, 'c@example.com');
  assert.equal((await call(noSecret, 'POST', '/v1/households', { token: c.data.token, body: { name: 'H', mode: 'recoverable', key: randomKey() } })).status, 500);
});

// ---------- slots ----------

test('slots are unique per household and start at 1 in each', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  const slots = [a.household.slot];
  for (let i = 0; i < 4; i++) slots.push((await login(env, 'a@example.com', { name: `D${i}` })).data.device.slot);
  assert.deepEqual(slots, [1, 2, 3, 4, 5]);
  const b = await householdUser(env, 'b@example.com');
  assert.equal(b.household.slot, 1);

  // Devices signed in before the household existed get slots when it is created.
  await signupVerified(env, 'c@example.com');
  const c1 = await login(env, 'c@example.com');
  const c2 = await login(env, 'c@example.com');
  await call(env, 'POST', '/v1/households', { token: c1.data.token, body: { name: 'C', mode: 'recoverable', key: randomKey() } });
  const me = await call(env, 'GET', '/v1/me', { token: c2.data.token });
  assert.deepEqual(me.data.devices.map((d) => d.slot).sort(), [1, 2]);

  // After all 4095 have been handed out once, the lowest free slot is reused.
  await call(env, 'DELETE', `/v1/devices/${a.deviceId}`, { token: (await login(env, 'a@example.com')).data.token });
  env.DB.q('UPDATE households SET next_slot = 4096 WHERE id = ?', a.household.id);
  assert.equal((await login(env, 'a@example.com')).data.device.slot, 1);

  // The database itself refuses a duplicate slot in one household.
  assert.throws(() => env.DB.q("UPDATE devices SET slot = 2 WHERE household_id = ? AND slot = 3", a.household.id), /UNIQUE/);
});

// ---------- entries and blobs ----------

test('entries: after=N paging, limit, snapshot pointer, raw bytes', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  const seqs = [];
  for (let i = 1; i <= 5; i++) {
    const r = await postEntry(env, a.token, bytes(10 + i, i), i === 3 ? 'snapshot' : 'changes');
    assert.equal(r.status, 200);
    seqs.push(r.data.seq);
  }
  const all = await call(env, 'GET', '/v1/entries?after=0', { token: a.token });
  assert.deepEqual(all.data.entries.map((e) => e.seq), seqs);
  assert.equal(all.data.snapshot, seqs[2]);
  assert.deepEqual(Object.keys(all.data.entries[0]).sort(), ['at', 'device', 'kind', 'seq', 'size']);
  assert.equal(all.data.entries[0].device, a.deviceId);
  assert.equal(all.data.entries[2].kind, 'snapshot');
  assert.equal(all.data.entries[4].size, 15);

  const p1 = await call(env, 'GET', '/v1/entries?after=0&limit=2', { token: a.token });
  assert.deepEqual(p1.data.entries.map((e) => e.seq), seqs.slice(0, 2));
  const p2 = await call(env, 'GET', `/v1/entries?after=${seqs[1]}&limit=2`, { token: a.token });
  assert.deepEqual(p2.data.entries.map((e) => e.seq), seqs.slice(2, 4));
  const p3 = await call(env, 'GET', `/v1/entries?after=${seqs[4]}`, { token: a.token });
  assert.deepEqual(p3.data.entries, []);

  const one = await call(env, 'GET', `/v1/entries/${seqs[3]}`, { token: a.token });
  assert.equal(one.status, 200);
  assert.equal(one.headers.get('Content-Type'), 'application/octet-stream');
  assert.deepEqual(one.data, bytes(14, 4));
  assert.ok(env.FILES.keys(`entries/${a.household.id}/`).includes(`entries/${a.household.id}/${seqs[3]}`));
  assert.equal((await call(env, 'GET', '/v1/entries/999999', { token: a.token })).status, 404);

  assert.equal((await postEntry(env, a.token, bytes(5), 'other')).status, 400);
  assert.equal((await postEntry(env, a.token, new Uint8Array(0))).status, 400);
});

test('entries: readers stop before an entry that is still being written', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  const s1 = (await postEntry(env, a.token, bytes(4))).data.seq;
  env.DB.q("INSERT INTO entries (household_id, kind, device_id, size, at, committed) VALUES (?, 'changes', 'x', 4, ?, 0)", a.household.id, Date.now());
  const s3 = (await postEntry(env, a.token, bytes(4))).data.seq;
  let list = await call(env, 'GET', '/v1/entries?after=0', { token: a.token });
  assert.deepEqual(list.data.entries.map((e) => e.seq), [s1]);
  // Once it is old enough to count as failed, it is skipped and later swept.
  env.DB.q('UPDATE entries SET at = ? WHERE committed = 0', Date.now() - 3600e3);
  list = await call(env, 'GET', '/v1/entries?after=0', { token: a.token });
  assert.deepEqual(list.data.entries.map((e) => e.seq), [s1, s3]);
  await postEntry(env, a.token, bytes(4));
  assert.equal(env.DB.q('SELECT * FROM entries WHERE committed = 0').length, 0);
});

test('size limits: 5 MB per entry, 25 MB per blob, 2 GB per household', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  assert.equal((await postEntry(env, a.token, bytes(LIMITS.entryBytes))).status, 200);
  assert.equal((await postEntry(env, a.token, bytes(LIMITS.entryBytes + 1))).status, 413);
  assert.equal((await call(env, 'PUT', `/v1/blobs/${SHA_A}`, { token: a.token, raw: bytes(LIMITS.blobBytes + 1) })).status, 413);
  assert.equal((await call(env, 'PUT', `/v1/blobs/${SHA_A}`, { token: a.token, raw: bytes(LIMITS.blobBytes) })).status, 200);
  const used = env.DB.q('SELECT storage_bytes FROM households')[0].storage_bytes;
  assert.equal(used, LIMITS.entryBytes + LIMITS.blobBytes);

  env.DB.q('UPDATE households SET storage_bytes = ?', LIMITS.householdBytes - 10);
  assert.equal((await postEntry(env, a.token, bytes(10))).status, 200);
  const full = await postEntry(env, a.token, bytes(1));
  assert.equal(full.status, 413);
  assert.match(full.data.error, /2 GB/);
  assert.equal((await call(env, 'PUT', `/v1/blobs/${SHA_B}`, { token: a.token, raw: bytes(1) })).status, 413);
});

test('blobs: idempotent put, counted once, bad names refused', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  const put1 = await call(env, 'PUT', `/v1/blobs/${SHA_A}`, { token: a.token, raw: bytes(100, 1) });
  assert.deepEqual(put1.data, { ok: true });
  const put2 = await call(env, 'PUT', `/v1/blobs/${SHA_A}`, { token: a.token, raw: bytes(100, 1) });
  assert.deepEqual(put2.data, { ok: true });
  const me = await call(env, 'GET', '/v1/me', { token: a.token });
  assert.equal(me.data.household.storageBytes, 100);
  const got = await call(env, 'GET', `/v1/blobs/${SHA_A}`, { token: a.token });
  assert.deepEqual(got.data, bytes(100, 1));
  assert.equal((await call(env, 'GET', `/v1/blobs/${SHA_B}`, { token: a.token })).status, 404);
  assert.equal((await call(env, 'PUT', '/v1/blobs/ABC', { token: a.token, raw: bytes(1) })).status, 400);
  assert.equal((await call(env, 'PUT', `/v1/blobs/${'A'.repeat(64)}`, { token: a.token, raw: bytes(1) })).status, 400);
  assert.equal((await call(env, 'GET', '/v1/blobs/..%2F..%2Fx', { token: a.token })).status, 404);
});

// ---------- isolation ----------

test('two households cannot see or touch each other', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  const b = await householdUser(env, 'b@example.com');
  const aPhone = await login(env, 'a@example.com', { kind: 'phone', name: 'A phone' });

  const aSeq = (await postEntry(env, a.token, bytes(8, 0xaa))).data.seq;
  await postEntry(env, a.token, bytes(8, 0xab), 'snapshot');
  await call(env, 'PUT', `/v1/blobs/${SHA_A}`, { token: a.token, raw: bytes(8, 0xaa) });

  // Entries: B's list is empty and A's numbers are not found for B.
  const list = await call(env, 'GET', '/v1/entries?after=0', { token: b.token });
  assert.deepEqual(list.data, { entries: [], snapshot: null });
  assert.equal((await call(env, 'GET', `/v1/entries/${aSeq}`, { token: b.token })).status, 404);
  assert.equal((await call(env, 'GET', `/v1/entries/${aSeq + 1}`, { token: b.token })).status, 404);

  // Blobs: B cannot read A's, and B putting the same name makes B's own copy without touching A's.
  assert.equal((await call(env, 'GET', `/v1/blobs/${SHA_A}`, { token: b.token })).status, 404);
  assert.equal((await call(env, 'PUT', `/v1/blobs/${SHA_A}`, { token: b.token, raw: bytes(8, 0xbb) })).status, 200);
  assert.deepEqual((await call(env, 'GET', `/v1/blobs/${SHA_A}`, { token: a.token })).data, bytes(8, 0xaa));
  assert.deepEqual((await call(env, 'GET', `/v1/blobs/${SHA_A}`, { token: b.token })).data, bytes(8, 0xbb));

  // B's entries never show up for A either.
  const bSeq = (await postEntry(env, b.token, bytes(3, 0xbb))).data.seq;
  const aList = await call(env, 'GET', '/v1/entries?after=0', { token: a.token });
  assert.ok(!aList.data.entries.some((e) => e.seq === bSeq));
  assert.equal((await call(env, 'GET', `/v1/entries/${bSeq}`, { token: a.token })).status, 404);

  // Devices and members: /me only lists your own household.
  const meB = await call(env, 'GET', '/v1/me', { token: b.token });
  assert.deepEqual(meB.data.devices.map((d) => d.id), [b.deviceId]);
  assert.deepEqual(meB.data.members.map((m) => m.email), ['b@example.com']);
  assert.equal(meB.data.household.id, b.household.id);

  // B cannot remove or approve A's devices.
  assert.equal((await call(env, 'DELETE', `/v1/devices/${aPhone.data.device.id}`, { token: b.token })).status, 404);
  assert.equal((await call(env, 'GET', '/v1/me', { token: aPhone.data.token })).status, 200, 'A phone still signed in');
  assert.equal((await call(env, 'POST', `/v1/devices/${aPhone.data.device.id}/approve`, { token: b.token, body: { wrappedKey: 'x' } })).status, 400);

  // Same in Private mode: pending lists and approvals stay inside the household.
  const p = await householdUser(env, 'p@example.com', { mode: 'private' });
  const q = await householdUser(env, 'q@example.com', { mode: 'private' });
  const pNew = await login(env, 'p@example.com', { name: 'P new' });
  await call(env, 'POST', '/v1/devices/me/publickey', { token: pNew.data.token, body: { publicKey: 'PUB-P' } });
  assert.deepEqual((await call(env, 'GET', '/v1/devices/pending', { token: q.token })).data, []);
  assert.equal((await call(env, 'POST', `/v1/devices/${pNew.data.device.id}/approve`, { token: q.token, body: { wrappedKey: 'evil' } })).status, 404);
  assert.equal(env.DB.q('SELECT approved FROM devices WHERE id = ?', pNew.data.device.id)[0].approved, 0);
  assert.equal((await call(env, 'DELETE', `/v1/devices/${p.deviceId}`, { token: q.token })).status, 404);

  // Invites: A's invite to someone else cannot be used by B (wrong email), nor by anyone already in a household.
  await call(env, 'POST', '/v1/invites', { token: a.token, body: { email: 'b@example.com' } });
  const inv = linkToken('b@example.com', '/invite');
  const acc = await call(env, 'POST', '/v1/invites/accept', { token: b.token, body: { token: inv } });
  assert.equal(acc.status, 409);
  await call(env, 'POST', '/v1/invites', { token: a.token, body: { email: 'friend@example.com' } });
  const inv2 = linkToken('friend@example.com', '/invite');
  assert.equal((await call(env, 'POST', '/v1/invites/accept', { token: q.token, body: { token: inv2 } })).status, 403);

  // A signed-in account without a household gets nothing.
  await signupVerified(env, 'lonely@example.com');
  const lonely = (await login(env, 'lonely@example.com')).data.token;
  assert.equal((await call(env, 'GET', '/v1/entries?after=0', { token: lonely })).status, 403);
  assert.equal((await call(env, 'GET', `/v1/entries/${aSeq}`, { token: lonely })).status, 403);
  assert.equal((await postEntry(env, lonely, bytes(3))).status, 403);
  assert.equal((await call(env, 'GET', `/v1/blobs/${SHA_A}`, { token: lonely })).status, 403);
  assert.equal((await call(env, 'PUT', `/v1/blobs/${SHA_B}`, { token: lonely, raw: bytes(1) })).status, 403);
  assert.equal((await call(env, 'GET', '/v1/devices/pending', { token: lonely })).status, 403);
  assert.equal((await call(env, 'POST', '/v1/invites', { token: lonely, body: { email: 'x@example.com' } })).status, 403);
  assert.equal((await call(env, 'DELETE', `/v1/devices/${a.deviceId}`, { token: lonely })).status, 404);

  // A device whose household row disagrees with its membership is refused (defence in depth).
  env.DB.q('UPDATE devices SET household_id = ?, slot = 999 WHERE id = ?', a.household.id, b.deviceId);
  assert.equal((await call(env, 'GET', '/v1/entries?after=0', { token: b.token })).status, 403);
  assert.equal((await call(env, 'GET', `/v1/entries/${aSeq}`, { token: b.token })).status, 403);
});

// ---------- invites ----------

test('invite accept joins the household and returns the key', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  const aSeq = (await postEntry(env, a.token, bytes(6, 9))).data.seq;
  const inv = await call(env, 'POST', '/v1/invites', { token: a.token, body: { email: 'Partner@Example.com' } });
  assert.deepEqual(inv.data, { ok: true });
  const token = linkToken('partner@example.com', '/invite');

  await signupVerified(env, 'partner@example.com', 'Partner');
  const p = await login(env, 'partner@example.com', { kind: 'phone' });
  assert.equal(p.data.household, null);
  const acc = await call(env, 'POST', '/v1/invites/accept', { token: p.data.token, body: { token } });
  assert.equal(acc.status, 200, JSON.stringify(acc.data));
  assert.equal(acc.data.household.id, a.household.id);
  assert.equal(acc.data.key, a.key);
  assert.equal(acc.data.household.slot, 2);

  const entry = await call(env, 'GET', `/v1/entries/${aSeq}`, { token: p.data.token });
  assert.deepEqual(entry.data, bytes(6, 9));
  const me = await call(env, 'GET', '/v1/me', { token: a.token });
  assert.deepEqual(me.data.members.map((m) => [m.email, m.role]), [['a@example.com', 'owner'], ['partner@example.com', 'member']]);

  // Single use.
  assert.equal((await call(env, 'POST', '/v1/invites/accept', { token: p.data.token, body: { token } })).status, 400);
  // Later logins return the key too.
  assert.equal((await login(env, 'partner@example.com')).data.key, a.key);
});

test('emails are logged when no email API key is set', async () => {
  const env = makeEnv({ EMAIL_API_KEY: undefined });
  const logs = [];
  const orig = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    await call(env, 'POST', '/v1/signup', { body: { email: 'log@example.com', password: PASSWORD, name: 'L' } });
  } finally {
    console.log = orig;
  }
  assert.equal(outbox.length, 0);
  assert.ok(logs.some((l) => l.includes('to=log@example.com') && l.includes(`${ORIGIN}/verify?token=`)));
});

// ---------- account deletion ----------

test('deleting the last member wipes the household from D1 and R2', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  const b = await householdUser(env, 'b@example.com');
  await login(env, 'a@example.com', { kind: 'phone' });
  for (let i = 0; i < 3; i++) await postEntry(env, a.token, bytes(5, i));
  await call(env, 'PUT', `/v1/blobs/${SHA_A}`, { token: a.token, raw: bytes(5) });
  await call(env, 'POST', '/v1/invites', { token: a.token, body: { email: 'someone@example.com' } });
  await postEntry(env, b.token, bytes(5));
  await call(env, 'PUT', `/v1/blobs/${SHA_A}`, { token: b.token, raw: bytes(5) });

  assert.equal((await call(env, 'DELETE', '/v1/account', { token: a.token, body: { password: 'wrong wrong' } })).status, 401);
  assert.equal((await call(env, 'DELETE', '/v1/account', { token: a.token, body: {} })).status, 400);
  const del = await call(env, 'DELETE', '/v1/account', { token: a.token, body: { password: PASSWORD } });
  assert.deepEqual(del.data, { ok: true });

  const hid = a.household.id;
  assert.deepEqual(env.FILES.keys(`entries/${hid}/`), []);
  assert.deepEqual(env.FILES.keys(`blobs/${hid}/`), []);
  for (const table of ['entries', 'blobs', 'invites', 'devices', 'members']) {
    assert.equal(env.DB.q(`SELECT COUNT(*) AS n FROM ${table} WHERE household_id = ?`, hid)[0].n, 0, table);
  }
  assert.equal(env.DB.q('SELECT COUNT(*) AS n FROM households WHERE id = ?', hid)[0].n, 0);
  assert.equal(env.DB.q("SELECT COUNT(*) AS n FROM accounts WHERE email = 'a@example.com'")[0].n, 0);
  assert.equal(env.DB.q('SELECT COUNT(*) AS n FROM sessions s JOIN devices d ON d.id = s.device_id WHERE d.household_id = ?', hid)[0].n, 0);
  assert.equal((await call(env, 'GET', '/v1/me', { token: a.token })).status, 401);
  assert.equal((await login(env, 'a@example.com')).status, 401);

  // The other household is untouched.
  assert.equal(env.FILES.keys(`entries/${b.household.id}/`).length, 1);
  assert.equal(env.FILES.keys(`blobs/${b.household.id}/`).length, 1);
  assert.equal((await call(env, 'GET', '/v1/entries?after=0', { token: b.token })).data.entries.length, 1);
});

test('deleting one of two members keeps the household and hands over ownership', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  await postEntry(env, a.token, bytes(5));
  await call(env, 'POST', '/v1/invites', { token: a.token, body: { email: 'p@example.com' } });
  const token = linkToken('p@example.com', '/invite');
  await signupVerified(env, 'p@example.com');
  const p = await login(env, 'p@example.com');
  await call(env, 'POST', '/v1/invites/accept', { token: p.data.token, body: { token } });

  assert.equal((await call(env, 'DELETE', '/v1/account', { token: a.token, body: { password: PASSWORD } })).status, 200);
  const me = await call(env, 'GET', '/v1/me', { token: p.data.token });
  assert.equal(me.data.household.id, a.household.id);
  assert.deepEqual(me.data.members.map((m) => [m.email, m.role]), [['p@example.com', 'owner']]);
  assert.equal(me.data.devices.length, 1, 'the deleted account\'s devices are gone');
  assert.equal(env.FILES.keys(`entries/${a.household.id}/`).length, 1);
});

test('daily cleanup finishes an interrupted household wipe', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  await postEntry(env, a.token, bytes(5));
  // Simulate a deletion that stopped after removing the member.
  env.DB.q('DELETE FROM members');
  env.DB.q('UPDATE households SET created_at = 0');
  await cleanup(env);
  assert.equal(env.DB.q('SELECT COUNT(*) AS n FROM households')[0].n, 0);
  assert.deepEqual(env.FILES.keys('entries/'), []);
});

// ---------- device removal ----------

test('removing a device signs it out', async () => {
  const env = makeEnv();
  const a = await householdUser(env, 'a@example.com');
  const phone = await login(env, 'a@example.com', { kind: 'phone' });
  assert.equal((await call(env, 'DELETE', `/v1/devices/${phone.data.device.id}`, { token: a.token })).status, 200);
  assert.equal((await call(env, 'GET', '/v1/me', { token: phone.data.token })).status, 401);
  assert.equal(env.DB.q('SELECT COUNT(*) AS n FROM sessions')[0].n, 1);
});

// ---------- HTTP behaviour ----------

test('CORS: same origin and native apps only; security headers; JSON errors', async () => {
  const env = makeEnv();
  const other = await worker.fetch(new Request(`${ORIGIN}/v1/me`, { headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(other.status, 403);
  assert.equal(other.headers.get('Access-Control-Allow-Origin'), null);

  const pre = await worker.fetch(new Request(`${ORIGIN}/v1/login`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(pre.status, 403);
  const preOk = await worker.fetch(new Request(`${ORIGIN}/v1/login`, { method: 'OPTIONS', headers: { Origin: ORIGIN } }), env);
  assert.equal(preOk.status, 204);
  assert.equal(preOk.headers.get('Access-Control-Allow-Origin'), ORIGIN);

  const same = await worker.fetch(new Request(`${ORIGIN}/v1/me`, { headers: { Origin: ORIGIN } }), env);
  assert.equal(same.status, 401);
  assert.equal(same.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(same.headers.get('Cache-Control'), 'no-store');
  assert.equal(same.headers.get('X-Frame-Options'), 'DENY');
  assert.ok(same.headers.get('Content-Security-Policy'));
  assert.ok((await same.json()).error);

  const notFound = await call(env, 'GET', '/v1/nothing');
  assert.equal(notFound.status, 404);
  assert.ok(notFound.data.error);
  const badJson = await call(env, 'POST', '/v1/login', { raw: '{nope', headers: { 'Content-Type': 'application/json' } });
  assert.equal(badJson.status, 400);

  // Non-API paths go to the static site.
  const site = await worker.fetch(new Request(`${ORIGIN}/`), { ...env, ASSETS: { fetch: async () => new Response('site') } });
  assert.equal(await site.text(), 'site');
});
