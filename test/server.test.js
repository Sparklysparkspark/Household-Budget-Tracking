'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-test-'));
process.env.DATA_DIR = dir;
const quiet = console.log; console.log = () => {};
const { server, db, _setupCode } = require('../server');
console.log = quiet;

let base, cookie = '';
const req = async (p, { method = 'GET', body, headers = {}, raw } = {}) => {
  const res = await fetch(base + p, { method, headers: { ...(method !== 'GET' ? { 'X-Requested-With': 'hf' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return { status: res.status, body: await res.json().catch(() => null) };
};

test.before(() => new Promise((r) => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
test.after(() => { server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('first account needs the setup code from the logs', async () => {
  assert.equal((await req('/api/session')).body.needsSetup, true);
  assert.equal((await req('/api/setup', { method: 'POST', body: { setupCode: 'WRONG123', username: 'a', password: 'long-enough-pw' } })).status, 403);
  assert.equal((await req('/api/setup', { method: 'POST', body: { setupCode: _setupCode(), username: 'alex', displayName: 'Alex', password: 'long-enough-pw' } })).status, 200);
  assert.equal((await req('/api/session')).body.user.username, 'alex');
  // setup can't be used again
  assert.equal((await req('/api/setup', { method: 'POST', body: { setupCode: 'X', username: 'b', password: 'long-enough-pw' } })).status, 403);
});

test('data needs a session, and writes need the app header and same origin', async () => {
  const saved = cookie; cookie = '';
  assert.equal((await req('/api/data')).status, 401);
  cookie = saved;
  assert.equal((await req('/api/data')).status, 200);
  assert.equal((await req('/api/settings', { method: 'POST', body: {}, headers: { 'X-Requested-With': '' } })).status, 403);
  assert.equal((await req('/api/settings', { method: 'POST', body: {}, headers: { Origin: 'https://evil.example' } })).status, 403);
});

test('wrong passwords are throttled', async () => {
  const saved = cookie;
  for (let i = 0; i < 8; i++) await req('/api/login', { method: 'POST', body: { username: 'nobody', password: 'nope' } });
  assert.equal((await req('/api/login', { method: 'POST', body: { username: 'nobody', password: 'nope' } })).status, 429);
  cookie = saved;
});

test('a receipt links itself to the one expense that matches', async () => {
  const cat = await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Groceries' } });
  await req('/api/transactions', { method: 'POST', body: { date: '2026-11-03', description: 'DP COSTCO WHOLESALE W158', amount: 104.37, kind: 'expense', category_id: cat.body.id } });
  await req('/api/transactions', { method: 'POST', body: { date: '2026-11-03', description: 'SAVE ON FOODS', amount: 42.1, kind: 'expense', category_id: cat.body.id } });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const r = await req('/api/receipts', { method: 'POST', body: { image: png, store: 'COSTCO', date: '2026-11-02', total: 104.37, items: [{ name: 'ORG BANANAS', amount: 2.49 }, { name: 'KS PAPER TOWEL', amount: 22.99 }, { name: 'GRND BEEF', amount: 18.4 }] } });
  assert.equal(r.status, 200);
  assert.equal(r.body.autoLinked, true);
  assert.deepEqual(r.body.receipt.items.map((i) => i.subcategory), ['Produce', 'Household', 'Meat & seafood']);
  const img = await fetch(`${base}/api/receipts/${r.body.receipt.id}/image`, { headers: { Cookie: cookie } });
  assert.equal(img.headers.get('content-type'), 'image/png');
  // a sub-category you correct is remembered
  const items = r.body.receipt.items.map((i) => ({ ...i, subcategory: i.name === 'GRND BEEF' ? 'Pantry' : i.subcategory }));
  await req(`/api/receipts/${r.body.receipt.id}`, { method: 'PATCH', body: { items } });
  const r2 = await req('/api/receipts', { method: 'POST', body: { store: 'X', items: [{ name: 'GRND BEEF', amount: 5 }] } });
  assert.equal(r2.body.receipt.items[0].subcategory, 'Pantry');
  // non-images are refused
  assert.equal((await req('/api/receipts', { method: 'POST', body: { image: Buffer.from('hello').toString('base64') } })).status, 400);
});
