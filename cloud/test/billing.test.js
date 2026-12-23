// Billing tests: trial, paused sync, Paddle notifications, checkout, gift codes, the admin page and reminders.
// Run with `node --test` from cloud/. Paddle and the email API are stubbed; no network.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import worker, { remindTrials, resetAccessCache } from '../src/index.js';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { D1Shim, R2Shim } from '../testkit/shims.js';

const SCHEMA = fileURLToPath(new URL('../schema.sql', import.meta.url));
const ORIGIN = 'https://budget.test';
const PASSWORD = 'correct horse battery';
const SECRET = 'pdl_ntfset_test_secret';
const DAY = 24 * 3600e3;
const SHA = 'a'.repeat(64);

// a stand-in for Cloudflare Access's signing key
const { privateKey: ACCESS_PRIV, publicKey: ACCESS_PUB } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ACCESS_JWK = { ...ACCESS_PUB.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
const b64u = (b) => Buffer.from(b).toString('base64url');
function accessJwt(claims = {}, { key = ACCESS_PRIV, kid = 'k1' } = {}) {
  const t = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const p = b64u(JSON.stringify({ aud: ['aud-123'], iss: 'https://team.cloudflareaccess.com', email: 'boss@example.com', exp: t + 600, iat: t, ...claims }));
  return `${h}.${p}.${b64u(createSign('RSA-SHA256').update(`${h}.${p}`).sign(key))}`;
}
async function admin(env, method, path, { body, jwt = accessJwt(), csrf = true } = {}) {
  const h = new Headers();
  if (jwt) h.set('Cf-Access-Jwt-Assertion', jwt);
  if (csrf) h.set('X-Requested-With', 'admin');
  if (body !== undefined) h.set('Content-Type', 'application/json');
  const res = await worker.fetch(new Request('https://admin.budget.test' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  const type = res.headers.get('Content-Type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : null, headers: res.headers };
}

let outbox = [];
let paddleCalls = [];
let paddleReply = () => null; // (method, path, body) => { status, body } | null for the default
const realFetch = globalThis.fetch;
beforeEach(() => {
  outbox = [];
  paddleCalls = [];
  paddleReply = () => null;
  resetAccessCache();
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url === 'https://team.cloudflareaccess.com/cdn-cgi/access/certs') return new Response(JSON.stringify({ keys: [ACCESS_JWK] }), { status: 200 });
    if (url === 'https://api.resend.com/emails') {
      const b = JSON.parse(init.body);
      outbox.push({ to: b.to[0], subject: b.subject, text: b.text });
      return new Response(JSON.stringify({ id: 'x' }), { status: 200 });
    }
    assert.ok(url.startsWith('https://paddle.test/'), `unexpected fetch ${url}`);
    const path = url.slice('https://paddle.test'.length);
    const body = init.body ? JSON.parse(init.body) : null;
    paddleCalls.push({ method: init.method, path, body, auth: init.headers.Authorization });
    const custom = paddleReply(init.method, path, body);
    if (custom) return new Response(JSON.stringify(custom.body), { status: custom.status });
    if (path === '/customers') return new Response(JSON.stringify({ data: { id: 'ctm_new1' } }), { status: 201 });
    if (path === '/transactions') return new Response(JSON.stringify({ data: { id: 'txn_1', checkout: { url: 'https://budget.test/checkout?_ptxn=txn_1' } } }), { status: 201 });
    if (/^\/customers\/[^/]+\/portal-sessions$/.test(path)) return new Response(JSON.stringify({ data: { urls: { general: { overview: 'https://portal.test/x' } } } }), { status: 201 });
    if (/^\/subscriptions\/[^/]+\/cancel$/.test(path)) return new Response(JSON.stringify({ data: {} }), { status: 200 });
    return new Response(JSON.stringify({ error: { detail: 'not stubbed' } }), { status: 404 });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

function makeEnv(extra = {}) {
  return {
    DB: new D1Shim(SCHEMA),
    FILES: new R2Shim(),
    KEY_WRAP_SECRET: 'test-secret-that-is-long-enough-0123456789',
    EMAIL_API_KEY: 'test-key',
    SITE_URL: ORIGIN,
    PADDLE_API_KEY: 'pdl_test_key',
    PADDLE_API_URL: 'https://paddle.test',
    PADDLE_PRICE_ID: 'pri_test',
    PADDLE_CLIENT_TOKEN: 'test_client_token',
    PADDLE_WEBHOOK_SECRET: SECRET,
    ADMIN_EMAILS: 'boss@example.com',
    ADMIN_HOST: 'admin.budget.test',
    ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
    ACCESS_AUD: 'aud-123',
    ...extra,
  };
}

async function call(env, method, path, { body, token, headers = {}, raw } = {}) {
  const h = new Headers(headers);
  if (token) h.set('Authorization', `Bearer ${token}`);
  h.set('CF-Connecting-IP', '192.0.2.1');
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { payload = JSON.stringify(body); h.set('Content-Type', 'application/json'); }
  const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: h, body: payload }), env);
  const type = res.headers.get('Content-Type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : null };
}

async function user(env, email, { household = true } = {}) {
  assert.equal((await call(env, 'POST', '/v1/signup', { body: { email, password: PASSWORD, name: email.split('@')[0] } })).status, 200);
  const mail = [...outbox].reverse().find((m) => m.to === email);
  const token = /verify\?token=([A-Za-z0-9_-]+)/.exec(mail.text)[1];
  assert.equal((await call(env, 'POST', '/v1/verify', { body: { token } })).status, 200);
  const l = await call(env, 'POST', '/v1/login', { body: { email, password: PASSWORD, device: { name: 'Laptop', kind: 'desktop' } } });
  assert.equal(l.status, 200);
  let hh = null;
  if (household) {
    const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
    const r = await call(env, 'POST', '/v1/households', { token: l.data.token, body: { name: 'Home', key } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    hh = r.data.household;
  }
  return { token: l.data.token, household: hh };
}

const postEntry = (env, token) => call(env, 'POST', '/v1/entries', {
  token, raw: new Uint8Array([1, 2, 3]), headers: { 'X-Kind': 'changes', 'Content-Type': 'application/octet-stream' },
});
const setRow = (env, id, sql, ...args) => env.DB.prepare(`UPDATE households SET ${sql} WHERE id = ?`).bind(...args, id).run();

function signed(event, { secret = SECRET, ts = Math.floor(Date.now() / 1000) } = {}) {
  const text = JSON.stringify(event);
  const h1 = createHmac('sha256', secret).update(`${ts}:${text}`).digest('hex');
  return { raw: text, headers: { 'Paddle-Signature': `ts=${ts};h1=${h1}`, 'Content-Type': 'application/json' } };
}
let evN = 0;
const event = (type, data, occurred = new Date().toISOString()) => ({ event_id: `evt_${++evN}`, event_type: type, occurred_at: occurred, data });
const webhook = (env, ev, opts) => call(env, 'POST', '/v1/paddle/webhook', signed(ev, opts));

test('a new household is on a 30-day trial and can sync', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  const me = await call(env, 'GET', '/v1/me', { token: a.token });
  assert.equal(me.data.billing.state, 'trial');
  assert.ok(Math.abs(me.data.billing.trialEndsAt - (Date.now() + 30 * DAY)) < 60e3);
  assert.equal(me.data.billing.canManage, false);
  assert.equal((await postEntry(env, a.token)).status, 200);
  const list = await call(env, 'GET', '/v1/entries', { token: a.token });
  assert.equal(list.data.billing.state, 'trial');
});

test('after the trial, sync is paused: reading still works, sending does not', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  assert.equal((await postEntry(env, a.token)).status, 200);
  await setRow(env, a.household.id, 'trial_ends_at = ?', Date.now() - 1000);
  const blocked = await postEntry(env, a.token);
  assert.equal(blocked.status, 402);
  assert.match(blocked.data.error, /paused/);
  assert.doesNotMatch(blocked.data.error, /pay|subscri|website|\$/i, 'the message phones show must not point to paying');
  assert.equal((await call(env, 'PUT', `/v1/blobs/${SHA}`, { token: a.token, raw: new Uint8Array([9]) })).status, 402);
  const list = await call(env, 'GET', '/v1/entries', { token: a.token });
  assert.equal(list.status, 200);
  assert.equal(list.data.entries.length, 1);
  assert.equal(list.data.billing.state, 'paused');
  assert.equal((await call(env, 'GET', `/v1/entries/${list.data.entries[0].seq}`, { token: a.token })).status, 200);
});

test('with payments not set up there is no billing and nothing is blocked', async () => {
  const env = makeEnv({ PADDLE_API_KEY: undefined, PADDLE_PRICE_ID: undefined });
  const a = await user(env, 'a@example.com');
  await setRow(env, a.household.id, 'trial_ends_at = ?', Date.now() - 1000);
  assert.equal((await postEntry(env, a.token)).status, 200);
  const me = await call(env, 'GET', '/v1/me', { token: a.token });
  assert.equal(me.data.billing, undefined);
  assert.equal((await call(env, 'POST', '/v1/billing/checkout', { token: a.token })).status, 404);
  assert.deepEqual((await call(env, 'GET', '/v1/billing/config')).data.enabled, false);
});

test('checkout makes a Paddle customer and transaction for the household', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  const r = await call(env, 'POST', '/v1/billing/checkout', { token: a.token });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.url, 'https://budget.test/checkout?_ptxn=txn_1');
  const cust = paddleCalls.find((c) => c.path === '/customers');
  assert.equal(cust.body.email, 'a@example.com');
  assert.equal(cust.auth, 'Bearer pdl_test_key');
  const txn = paddleCalls.find((c) => c.path === '/transactions');
  assert.deepEqual(txn.body, { items: [{ price_id: 'pri_test', quantity: 1 }], custom_data: { household_id: a.household.id }, customer_id: 'ctm_new1' });
  // second time reuses the stored customer
  paddleCalls = [];
  assert.equal((await call(env, 'POST', '/v1/billing/checkout', { token: a.token })).status, 200);
  assert.equal(paddleCalls.filter((c) => c.path === '/customers').length, 0);
});

test('checkout uses the existing Paddle customer when the email bought before', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  paddleReply = (m, path) => (path === '/customers'
    ? { status: 409, body: { error: { code: 'customer_already_exists', detail: 'customer email conflicts with customer of id ctm_old9' } } }
    : null);
  assert.equal((await call(env, 'POST', '/v1/billing/checkout', { token: a.token })).status, 200);
  assert.equal(paddleCalls.find((c) => c.path === '/transactions').body.customer_id, 'ctm_old9');
});

test('checkout says payments are not open when Paddle gives no checkout link', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  paddleReply = (m, path) => (path === '/transactions' ? { status: 201, body: { data: { id: 'txn_2', checkout: { url: null } } } } : null);
  const r = await call(env, 'POST', '/v1/billing/checkout', { token: a.token });
  assert.equal(r.status, 503);
});

test('notifications: signature checked, payment extends paid-until, repeats ignored', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  const ends = new Date(Date.now() + 365 * DAY).toISOString();
  const ev = event('transaction.completed', {
    id: 'txn_1', customer_id: 'ctm_1', subscription_id: 'sub_1', custom_data: { household_id: a.household.id },
    billing_period: { starts_at: new Date().toISOString(), ends_at: ends },
  });
  assert.equal((await webhook(env, ev, { secret: 'wrong' })).status, 401);
  assert.equal((await webhook(env, ev, { ts: Math.floor(Date.now() / 1000) - 3600 })).status, 400);
  assert.equal((await call(env, 'POST', '/v1/paddle/webhook', { raw: JSON.stringify(ev) })).status, 400);
  assert.equal((await webhook(env, ev)).status, 200);
  let me = await call(env, 'GET', '/v1/me', { token: a.token });
  assert.equal(me.data.billing.state, 'paid');
  assert.equal(me.data.billing.paidUntil, Date.parse(ends));
  assert.equal(me.data.billing.canManage, true);
  // the same event again changes nothing (and is answered OK so Paddle stops retrying)
  await setRow(env, a.household.id, 'paid_until = ?', 5);
  assert.equal((await webhook(env, ev)).status, 200);
  me = await call(env, 'GET', '/v1/me', { token: a.token });
  assert.equal(me.data.billing.paidUntil, 5);
});

test('subscription events: renewing, cancelling at period end, cancelled now, out of order', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  const hid = a.household.id;
  const ends = new Date(Date.now() + 365 * DAY).toISOString();
  const sub = (status, extra = {}) => ({
    id: 'sub_1', status, customer_id: 'ctm_1', custom_data: { household_id: hid },
    current_billing_period: { starts_at: new Date().toISOString(), ends_at: ends }, scheduled_change: null, ...extra,
  });
  const t0 = Date.now();
  const at = (s) => new Date(t0 + s * 1000).toISOString();
  assert.equal((await webhook(env, event('subscription.created', sub('active'), at(1)))).status, 200);
  let b = (await call(env, 'GET', '/v1/me', { token: a.token })).data.billing;
  assert.deepEqual([b.state, b.renews], ['paid', true]);

  await webhook(env, event('subscription.updated', sub('active', { scheduled_change: { action: 'cancel', effective_at: ends } }), at(2)));
  b = (await call(env, 'GET', '/v1/me', { token: a.token })).data.billing;
  assert.deepEqual([b.state, b.renews], ['paid', false]);

  // an older event arriving late is ignored
  await webhook(env, event('subscription.updated', sub('active'), at(1.5)));
  b = (await call(env, 'GET', '/v1/me', { token: a.token })).data.billing;
  assert.equal(b.renews, false);

  // cancelled straight away (for example after a refund): paid-until becomes now, and the trial is long over
  await setRow(env, hid, 'trial_ends_at = ?', t0 - DAY);
  await webhook(env, event('subscription.canceled', sub('canceled', { canceled_at: new Date(t0).toISOString() }), at(3)));
  b = (await call(env, 'GET', '/v1/me', { token: a.token })).data.billing;
  assert.equal(b.state, 'paused');
  assert.equal((await postEntry(env, a.token)).status, 402);
});

test('a late renewal (card being retried) keeps syncing for a grace week', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  await setRow(env, a.household.id, 'trial_ends_at = ?, paid_until = ?, renews = 1, subscription_status = ?', Date.now() - 60 * DAY, Date.now() - 2 * DAY, 'past_due');
  assert.equal((await call(env, 'GET', '/v1/me', { token: a.token })).data.billing.state, 'paid');
  await setRow(env, a.household.id, 'paid_until = ?', Date.now() - 8 * DAY);
  assert.equal((await call(env, 'GET', '/v1/me', { token: a.token })).data.billing.state, 'paused');
});

test('manage billing opens the Paddle portal once there is a subscription', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  assert.equal((await call(env, 'POST', '/v1/billing/portal', { token: a.token })).status, 409);
  await setRow(env, a.household.id, "paddle_customer_id = 'ctm_1', paddle_subscription_id = 'sub_1'");
  const r = await call(env, 'POST', '/v1/billing/portal', { token: a.token });
  assert.equal(r.data.url, 'https://portal.test/x');
  assert.deepEqual(paddleCalls.at(-1), { method: 'POST', path: '/customers/ctm_1/portal-sessions', body: { subscription_ids: ['sub_1'] }, auth: 'Bearer pdl_test_key' });
});

test('trial reminder: owners are emailed once, a few days before the end', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  await remindTrials(env);
  assert.equal(outbox.filter((m) => /trial ends/.test(m.subject)).length, 0);
  await setRow(env, a.household.id, 'trial_ends_at = ?', Date.now() + 2 * DAY);
  await remindTrials(env);
  await remindTrials(env);
  const sent = outbox.filter((m) => /trial ends/.test(m.subject));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'a@example.com');
  assert.match(sent[0].text, /budget\.test\/account/);
});

test('deleting the last member stops a renewing subscription', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  await setRow(env, a.household.id, "paddle_customer_id = 'ctm_1', paddle_subscription_id = 'sub_9', renews = 1");
  assert.equal((await call(env, 'DELETE', '/v1/account', { token: a.token, body: { password: PASSWORD } })).status, 200);
  const cancel = paddleCalls.find((c) => c.path === '/subscriptions/sub_9/cancel');
  assert.deepEqual(cancel.body, { effective_from: 'next_billing_period' });
});

test('billing config is public and has the client token', async () => {
  const env = makeEnv();
  const r = await call(env, 'GET', '/v1/billing/config');
  assert.deepEqual(r.data, { enabled: true, clientToken: 'test_client_token', environment: 'production' });
});

test('admin site: only a valid Access sign-in on the allow list gets in', async () => {
  const env = makeEnv();
  assert.equal((await admin(env, 'GET', '/api/me')).data.email, 'boss@example.com');
  const { privateKey: other } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const t = Math.floor(Date.now() / 1000);
  for (const [why, jwt] of [
    ['none', null],
    ['junk', 'a.b.c'],
    ['wrong key', accessJwt({}, { key: other })],
    ['unknown key id', accessJwt({}, { kid: 'k9' })],
    ['wrong audience', accessJwt({ aud: ['someone-else'] })],
    ['wrong issuer', accessJwt({ iss: 'https://evil.cloudflareaccess.com' })],
    ['expired', accessJwt({ exp: t - 10 })],
    ['not on the list', accessJwt({ email: 'stranger@example.com' })],
  ]) {
    const r = await admin(env, 'GET', '/api/me', { jwt });
    assert.equal(r.status, 403, why);
  }
  // pages too, and nothing at all when Access isn't set up
  assert.equal((await admin(env, 'GET', '/', { jwt: null })).status, 403);
  assert.equal((await admin(makeEnv({ ACCESS_AUD: undefined }), 'GET', '/api/me')).status, 403);
  assert.equal((await admin(makeEnv({ ADMIN_EMAILS: '' }), 'GET', '/api/me')).status, 403);
  // changes need the page's own header (a form on another site can't send it)
  assert.equal((await admin(env, 'POST', '/api/gift-codes', { body: {}, csrf: false })).status, 403);
  const r = await admin(env, 'GET', '/api/me');
  assert.match(r.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.equal(r.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  // the old account-based admin is gone from the public API, and admin files aren't served on the public site
  const a = await user(env, 'a@example.com');
  assert.equal((await call(env, 'GET', '/v1/admin/households', { token: a.token })).status, 404);
  assert.equal((await call(env, 'GET', '/admin/admin.js')).status, 404);
  assert.equal((await call(env, 'GET', '/v1/me', { token: a.token })).data.admin, undefined);
});

test('admin site: households, free for life and back, gift codes used by a household', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  const b = await user(env, 'b@example.com');
  let list = await admin(env, 'GET', '/api/households');
  assert.equal(list.data.households.length, 2);
  const ha = list.data.households.find((h) => h.id === a.household.id);
  assert.deepEqual(ha.members, [{ name: 'a', email: 'a@example.com', role: 'owner' }]);
  assert.equal(ha.billing.state, 'trial');

  assert.equal((await admin(env, 'POST', `/api/households/${a.household.id}`, { body: { free: true, note: 'Family' } })).status, 200);
  list = await admin(env, 'GET', '/api/households');
  const fa = list.data.households.find((h) => h.id === a.household.id);
  assert.deepEqual([fa.billing.state, fa.freeNote], ['free', 'Family']);
  await setRow(env, a.household.id, 'trial_ends_at = ?', Date.now() - 86400e3);
  assert.equal((await postEntry(env, a.token)).status, 200);
  await admin(env, 'POST', `/api/households/${a.household.id}`, { body: { free: false } });
  assert.equal((await postEntry(env, a.token)).status, 402);
  assert.equal((await admin(env, 'POST', '/api/households/nope', { body: { free: true } })).status, 404);

  const made = await admin(env, 'POST', '/api/gift-codes', { body: { note: 'Mum and Dad' } });
  assert.match(made.data.code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal((await call(env, 'POST', '/v1/billing/redeem', { token: b.token, body: { code: 'NOPE-NOPE' } })).status, 404);
  const r = await call(env, 'POST', '/v1/billing/redeem', { token: b.token, body: { code: made.data.code.toLowerCase().replace('-', ' ') } });
  assert.equal(r.data.billing.state, 'free');
  assert.equal((await call(env, 'POST', '/v1/billing/redeem', { token: a.token, body: { code: made.data.code } })).status, 404, 'used up');
  assert.equal((await call(env, 'POST', '/v1/billing/checkout', { token: b.token })).status, 409, 'free households cannot check out');
  const codes = (await admin(env, 'GET', '/api/gift-codes')).data.codes;
  assert.deepEqual([codes[0].usesLeft, codes[0].note, codes[0].usedBy], [0, 'Mum and Dad', 'Home']);
  assert.equal((await admin(env, 'DELETE', `/api/gift-codes/${made.data.code}`)).status, 200);
  assert.equal((await admin(env, 'GET', '/api/gift-codes')).data.codes.length, 0);
});

test('admin site: orders from Paddle with household names; invoice; refund that also ends the subscription', async () => {
  const env = makeEnv();
  const a = await user(env, 'a@example.com');
  paddleReply = (m, path) => {
    if (m === 'GET' && path.startsWith('/transactions?')) {
      const q = new URLSearchParams(path.split('?')[1]);
      assert.equal(q.get('include'), 'customer,adjustments_totals');
      assert.equal(q.get('order_by'), 'created_at[DESC]');
      const page2 = q.get('after') === 'txn_2';
      return { status: 200, body: {
        data: page2 ? [] : [
          { id: 'txn_2', status: 'completed', origin: 'subscription_recurring', invoice_number: '325-10002', billed_at: '2027-12-01T00:00:00Z', created_at: '2027-12-01T00:00:00Z',
            details: { totals: { grand_total: '1575', tax: '75', currency_code: 'CAD' } }, customer: { email: 'a@example.com', name: 'A' }, subscription_id: 'sub_1',
            custom_data: { household_id: a.household.id }, adjustments_totals: { total: '0' } },
          { id: 'txn_1', status: 'completed', origin: 'web', invoice_number: '325-10001', billed_at: '2026-12-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z',
            details: { totals: { grand_total: '1575', tax: '75', currency_code: 'CAD' } }, customer: { email: 'a@example.com', name: 'A' }, subscription_id: 'sub_1',
            custom_data: { household_id: 'gone' }, adjustments_totals: { total: '1575' } },
        ],
        meta: { pagination: { has_more: !page2 } } } };
    }
    if (m === 'GET' && path === '/transactions/txn_2/invoice') return { status: 200, body: { data: { url: 'https://paddle.test/invoice.pdf' } } };
    if (m === 'POST' && path === '/adjustments') return { status: 201, body: { data: { id: 'adj_1', status: 'pending_approval' } } };
    return null;
  };
  const r = await admin(env, 'GET', '/api/orders');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.orders.length, 2);
  assert.deepEqual(r.data.orders[0].household, { id: a.household.id, name: 'Home' });
  assert.deepEqual(r.data.orders[1].household, { id: 'gone', name: null });
  assert.equal(r.data.orders[0].total, '1575');
  assert.equal(r.data.orders[0].refunded, null);
  assert.equal(r.data.orders[1].refunded, '1575');
  assert.equal(r.data.next, 'txn_1');
  assert.equal((await admin(env, 'GET', '/api/orders?after=txn_2')).data.next, null);
  assert.equal((await admin(env, 'GET', '/api/orders/txn_2/invoice')).data.url, 'https://paddle.test/invoice.pdf');

  const ref = await admin(env, 'POST', '/api/orders/txn_2/refund', { body: { reason: 'Changed their mind', stop: true, subscription: 'sub_1' } });
  assert.deepEqual(ref.data, { ok: true, status: 'pending_approval', stopped: true });
  assert.deepEqual(paddleCalls.find((c) => c.path === '/adjustments').body, { action: 'refund', type: 'full', transaction_id: 'txn_2', reason: 'Changed their mind' });
  assert.deepEqual(paddleCalls.find((c) => c.path === '/subscriptions/sub_1/cancel').body, { effective_from: 'immediately' });
  // payments off: no orders, no Paddle call
  paddleCalls = [];
  assert.deepEqual((await admin(makeEnv({ PADDLE_API_KEY: undefined }), 'GET', '/api/orders')).data, { billing: false, orders: [], next: null });
  assert.equal(paddleCalls.length, 0);
});

test('admin site: serves its page, script and styles from the site folder', async () => {
  const asked = [];
  const env = makeEnv({ ASSETS: { fetch: async (req) => { asked.push(new URL(req.url).pathname); return new Response('file', { status: 200 }); } } });
  for (const p of ['/', '/admin.js', '/admin.css', '/favicon.svg']) assert.equal((await admin(env, 'GET', p)).status, 200, p);
  assert.deepEqual(asked, ['/admin/', '/admin/admin.js', '/admin/admin.css', '/favicon.svg']);
  assert.equal((await admin(env, 'GET', '/index.html')).status, 404, 'nothing else from the public site');
  assert.equal((await admin(env, 'GET', '/admin.js', { jwt: null })).status, 403);
});
