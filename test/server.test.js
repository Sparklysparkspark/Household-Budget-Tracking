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
  assert.deepEqual(r.body.receipt.items.map((i) => i.subcategory), ['Produce', 'Household supplies', 'Meat & seafood']);
  const img = await fetch(`${base}/api/receipts/${r.body.receipt.id}/image`, { headers: { Cookie: cookie } });
  assert.equal(img.headers.get('content-type'), 'image/png');
  // a sub-category you correct is remembered
  const items = r.body.receipt.items.map((i) => ({ ...i, subcategory: i.name === 'GRND BEEF' ? 'Pantry' : i.subcategory }));
  await req(`/api/receipts/${r.body.receipt.id}`, { method: 'PATCH', body: { items } });
  const r2 = await req('/api/receipts', { method: 'POST', body: { store: 'X', items: [{ name: 'GRND BEEF', amount: 5 }] } });
  assert.equal(r2.body.receipt.items[0].subcategory, 'Pantry');
  // the phone's suggestion is used when nothing was learned...
  const r3 = await req('/api/receipts', { method: 'POST', body: { store: 'Costco', items: [{ name: 'TOBLERON 750', code: '348200', amount: 18.99, subcategory: 'Snacks & sweets' }, { name: 'MYSTERY', amount: 1, subcategory: 'Not a bucket' }, { name: 'DEPOSIT CL', amount: 0.1, subcategory: 'Household supplies' }] } });
  assert.deepEqual(r3.body.receipt.items.map((i) => [i.code, i.subcategory]), [['348200', 'Snacks & sweets'], [null, 'Other'], [null, 'Other']]);
  // ...but a correction wins, and is remembered by the store's item number too
  await req(`/api/receipts/${r3.body.receipt.id}`, { method: 'PATCH', body: { items: r3.body.receipt.items.map((i) => ({ ...i, subcategory: i.code ? 'Pantry' : i.subcategory })) } });
  const r4 = await req('/api/receipts', { method: 'POST', body: { items: [{ name: 'TOBLERONE 750G', code: '348200', amount: 18.99, subcategory: 'Snacks & sweets' }] } });
  assert.equal(r4.body.receipt.items[0].subcategory, 'Pantry');
  // picked by hand on the phone: used and remembered
  const r5 = await req('/api/receipts', { method: 'POST', body: { items: [{ name: 'WOMENS GLOV', code: '1601706', amount: 18.99, subcategory: 'Personal care', chosen: true }] } });
  assert.equal(r5.body.receipt.items[0].subcategory, 'Personal care');
  const r6 = await req('/api/receipts', { method: 'POST', body: { items: [{ name: 'GLOVES', code: '1601706', amount: 18.99 }] } });
  assert.equal(r6.body.receipt.items[0].subcategory, 'Personal care');
  // non-images are refused
  assert.equal((await req('/api/receipts', { method: 'POST', body: { image: Buffer.from('hello').toString('base64') } })).status, 400);
});

test('a receipt\'s GST fills the GST box of the business purchase it matches, never what was typed', async () => {
  const cat = await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Office supplies' } });
  const add = (description, amount, extra = {}) => req('/api/transactions', { method: 'POST', body: { date: '2026-10-12', description, amount, kind: 'expense', category_id: cat.body.id, ...extra } });
  const biz = (await add('STAPLES 123', 21.0, { biz: 'expense' })).body.id;
  const typed = (await add('BEST BUY 9', 52.5, { biz: 'expense', biz_tax: 1.11 })).body.id;
  const later = (await add('LONDON DRUGS 4', 10.5)).body.id;
  const send = (store, total, taxes, extra = {}) => req('/api/receipts', { method: 'POST', body: { store, date: '2026-10-12', total, items: [{ name: 'THING', amount: total - 1 }], taxes, ...extra } });
  // GST and PST printed: only the GST can be claimed back
  const r1 = await send('STAPLES', 21.0, [{ name: 'GST 5%', amount: 1.0 }, { name: 'PST 7%', amount: 1.4 }]);
  assert.equal(r1.body.receipt.tx_id, biz);
  assert.equal(r1.body.receipt.gst, 1.0);
  assert.deepEqual(r1.body.receipt.taxes.map((t) => t.name), ['GST 5%', 'PST 7%']);
  await send('BEST BUY', 52.5, [{ name: 'GST', amount: 2.5 }]);
  await send('LONDON DRUGS', 10.5, [{ name: 'HST 13%', amount: 0.5 }]);
  let data = (await req('/api/data')).body;
  const tx = (id) => data.transactions.find((t) => t.id === id);
  assert.equal(tx(biz).biz_tax, 1.0);
  assert.equal(tx(typed).biz_tax, 1.11, 'typed by hand: kept');
  assert.equal(tx(later).biz_tax, null, 'not a business purchase: left alone');
  assert.equal(tx(later).receipt_gst, 0.5, 'but the form can offer it');
  // marked as business afterwards (all at once from the list): filled in then
  await req('/api/transactions/bulk', { method: 'POST', body: { ids: [later], patch: { biz: 'expense' } } });
  data = (await req('/api/data')).body;
  assert.equal(tx(later).biz_tax, 0.5);
  // only QST: nothing to claim as GST
  const q = await send('PHARMAPRIX', 11.5, [{ name: 'TPS', amount: 0.5 }, { name: 'TVQ', amount: 1.0 }], { date: '2026-10-13' });
  assert.equal(q.body.receipt.gst, 0.5);
});

test('grocery buckets can be added, renamed, budgeted, reordered and removed', async () => {
  let b = (await req('/api/buckets')).body;
  assert.equal(b[b.length - 1].name, 'Other');
  const add = await req('/api/buckets', { method: 'POST', body: { name: 'Costco bulk' } });
  assert.equal(add.status, 200);
  assert.equal((await req('/api/buckets', { method: 'POST', body: { name: 'costco BULK' } })).status, 400);
  b = (await req('/api/buckets')).body;
  assert.deepEqual(b.slice(-2).map((x) => x.name), ['Costco bulk', 'Other']);
  // renaming carries the receipt items along
  await req('/api/receipts', { method: 'POST', body: { items: [{ name: 'DORITOS', amount: 5, subcategory: 'Snacks & sweets', chosen: true }] } });
  const snacks = b.find((x) => x.name === 'Snacks & sweets');
  await req(`/api/buckets/${snacks.id}`, { method: 'PATCH', body: { name: 'Treats', budget: 80 } });
  const items = (await req('/api/receipts')).body.flatMap((r) => r.items).map((i) => i.subcategory);
  assert.ok(items.includes('Treats') && !items.includes('Snacks & sweets'));
  b = (await req('/api/buckets')).body;
  assert.equal(b.find((x) => x.name === 'Treats').budget, 80);
  await req(`/api/buckets/${add.body.id}`, { method: 'PATCH', body: { move: -1 } });
  b = (await req('/api/buckets')).body;
  assert.deepEqual(b.slice(-3).map((x) => x.name), ['Costco bulk', 'Pet', 'Other']);
  assert.equal(b[b.length - 1].name, 'Other');
  // removing moves its items to Other; Other itself stays
  await req(`/api/buckets/${b.find((x) => x.name === 'Treats').id}`, { method: 'DELETE' });
  const after = (await req('/api/receipts')).body.flatMap((r) => r.items).map((i) => i.subcategory);
  assert.ok(!after.includes('Treats'));
  const other = b.find((x) => x.name === 'Other');
  assert.equal((await req(`/api/buckets/${other.id}`, { method: 'DELETE' })).status, 400);
});

test('transactions can be marked as business purchases', async () => {
  const cat = await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Electronics' } });
  const add = await req('/api/transactions', { method: 'POST', body: { date: '2026-06-01', description: 'MONITOR', amount: 300, kind: 'expense', category_id: cat.body.id, biz: 'capital', biz_class: '50', biz_pct: 100, biz_project: 'ACME', biz_tax: 15 } });
  assert.equal(add.status, 200);
  let t = (await req('/api/data')).body.transactions.find((x) => x.id === add.body.id);
  assert.deepEqual([t.biz, t.biz_class, t.biz_pct, t.biz_project, t.biz_tax], ['capital', '50', 100, 'ACME', 15]);
  assert.equal((await req(`/api/transactions/${t.id}`, { method: 'PATCH', body: { patch: { biz: 'nonsense' } } })).status, 400);
  assert.equal((await req(`/api/transactions/${t.id}`, { method: 'PATCH', body: { patch: { biz: null } } })).status, 200);
  t = (await req('/api/data')).body.transactions.find((x) => x.id === add.body.id);
  assert.equal(t.biz, null);
  // income categories can be marked as business income
  const inc = await req('/api/categories', { method: 'POST', body: { kind: 'income', name: 'Contract' } });
  await req(`/api/categories/${inc.body.id}`, { method: 'PATCH', body: { business: true } });
  assert.equal((await req('/api/data')).body.categories.find((c) => c.id === inc.body.id).business, 1);
  // receipt items can be marked too
  const r = await req('/api/receipts', { method: 'POST', body: { items: [{ name: 'MONITOR', amount: 199.99, biz: 'capital:50' }, { name: 'MILK', amount: 5, biz: 'bogus' }] } });
  assert.deepEqual(r.body.receipt.items.map((i) => i.biz), ['capital:50', null]);
});

test('documents: upload, link, download, refuse other files, delete', async () => {
  const tx = await req('/api/transactions', { method: 'POST', body: { date: '2026-07-01', description: 'Local food bank', amount: 250, kind: 'expense' } });
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  const meta = encodeURIComponent(JSON.stringify({ kind: 'donation', vendor: 'Food Bank', date: '2026-12-31', amount: 250, tx_id: tx.body.id, original_name: 'receipt 2026.pdf' }));
  const up = await req('/api/documents', { method: 'POST', raw: pdf, headers: { 'X-Meta': meta } });
  assert.equal(up.status, 200);
  assert.equal(up.body.title, 'receipt 2026');           // title from the file name
  assert.equal(up.body.mime, 'application/pdf');
  assert.equal(up.body.tx_id, tx.body.id);
  const data = (await req('/api/data')).body;
  assert.equal(data.documents.length, 1);
  const res = await fetch(`${base}/api/documents/${up.body.id}/file?download=1`, { headers: { Cookie: cookie } });
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.match(res.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''receipt%202026\.pdf/);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), pdf);
  // not a PDF or photo
  assert.equal((await req('/api/documents', { method: 'POST', raw: Buffer.from('<html><script>alert(1)</script>'), headers: { 'X-Meta': '%7B%7D' } })).status, 400);
  // the file needs this app's own page and a session
  assert.equal((await fetch(`${base}/api/documents/${up.body.id}/file`)).status, 401);
  // warranty details, edits
  const w = await req(`/api/documents/${up.body.id}`, { method: 'PATCH', body: { kind: 'warranty', expires: '2028-07-01', title: 'Monitor' } });
  assert.deepEqual([w.body.kind, w.body.expires, w.body.title], ['warranty', '2028-07-01', 'Monitor']);
  // deleting the transaction keeps the document, unlinked
  await req(`/api/transactions/${tx.body.id}`, { method: 'DELETE' });
  assert.equal((await req('/api/data')).body.documents[0].tx_id, null);
  assert.equal((await req(`/api/documents/${up.body.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(`${base}/api/documents/${up.body.id}/file`, { headers: { Cookie: cookie } })).status, 404);
});

test('businesses, province, part-business shares', async () => {
  const e = await req('/api/entities', { method: 'POST', body: { name: 'Contracting' } });
  assert.equal(e.status, 200);
  assert.equal((await req('/api/entities', { method: 'POST', body: { name: 'contracting' } })).status, 400);
  const cat = await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Rent' } });
  const t = await req('/api/transactions', { method: 'POST', body: { date: '2026-08-01', description: 'Desk', amount: 200, kind: 'expense', biz: 'capital', biz_class: '8', biz_entity: e.body.id } });
  assert.equal((await req('/api/transactions', { method: 'POST', body: { date: '2026-08-01', description: 'X', amount: 1, kind: 'expense', biz: 'expense', biz_entity: 9999 } })).status, 400);
  assert.equal((await req('/api/shares', { method: 'POST', body: { entity: e.body.id, category_id: cat.body.id, pct: 10, line: '9945' } })).status, 200);
  assert.equal((await req('/api/shares', { method: 'POST', body: { entity: e.body.id, category_id: cat.body.id, pct: 12, line: '9945' } })).status, 200); // updates
  assert.equal((await req('/api/shares', { method: 'POST', body: { category_id: cat.body.id, pct: 150, line: '9945' } })).status, 400);
  assert.equal((await req('/api/me', { method: 'PATCH', body: { province: 'AB' } })).status, 200);
  assert.equal((await req('/api/me', { method: 'PATCH', body: { province: 'XX' } })).status, 400);
  let d = (await req('/api/data')).body;
  assert.deepEqual(d.shares.map((s) => s.pct), [12]);
  assert.equal(d.users[0].province, 'AB');
  assert.equal(d.transactions.find((x) => x.id === t.body.id).biz_entity, e.body.id);
  // deleting the business unhooks its purchases and shares
  await req(`/api/entities/${e.body.id}`, { method: 'DELETE' });
  d = (await req('/api/data')).body;
  assert.equal(d.transactions.find((x) => x.id === t.body.id).biz_entity, null);
  assert.equal(d.shares.length, 0);
});

test('a kept receipt is matched when its transaction arrives, or marked as cash', async () => {
  const r = await req('/api/receipts', { method: 'POST', body: { store: 'HARDWARE HUT', date: '2026-09-03', total: 77.77, items: [{ name: 'HAMMER', amount: 77.77 }] } });
  assert.equal(r.body.receipt.tx_id, null);
  const t = await req('/api/transactions', { method: 'POST', body: { date: '2026-09-04', description: 'HARDWARE HUT #12', amount: 77.77, kind: 'expense' } });
  assert.equal((await req(`/api/receipts/${r.body.receipt.id}`)).body.tx_id, t.body.id);
  const c = await req('/api/receipts', { method: 'POST', body: { store: 'FARMERS MARKET', date: '2026-09-05', total: 12.5, items: [{ name: 'EGGS', amount: 12.5 }] } });
  const cash = await req(`/api/receipts/${c.body.receipt.id}/cash`, { method: 'POST', body: {} });
  assert.equal(cash.status, 200);
  const ct = (await req('/api/data')).body.transactions.find((x) => x.id === cash.body.txId);
  assert.deepEqual([ct.amount, ct.account, ct.date, ct.description], [12.5, 'Cash', '2026-09-05', 'FARMERS MARKET']);
  assert.equal((await req(`/api/receipts/${c.body.receipt.id}/cash`, { method: 'POST', body: {} })).status, 409);
});

test('receipt items can go to a normal spending category, and it is remembered', async () => {
  const clothing = await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Clothing' } });
  const r = await req('/api/receipts', { method: 'POST', body: { store: 'COSTCO', items: [{ name: "WOMEN'S GLOV", code: '1555555', amount: 18.99, category_id: clothing.body.id, chosen: true }, { name: 'MILK 2%', amount: 5.81 }] } });
  assert.deepEqual(r.body.receipt.items.map((i) => i.category_id), [clothing.body.id, null]);
  // next time the same item (by store item number) goes to Clothing on its own
  const r2 = await req('/api/receipts', { method: 'POST', body: { store: 'COSTCO', items: [{ name: 'WOMENS GLOVES', code: '1555555', amount: 18.99 }] } });
  assert.equal(r2.body.receipt.items[0].category_id, clothing.body.id);
  // moving it back to a grocery bucket on the website clears the category
  const e = await req(`/api/receipts/${r2.body.receipt.id}`, { method: 'PATCH', body: { items: [{ name: 'WOMENS GLOVES', code: '1555555', amount: 18.99, subcategory: 'Other', category_id: null }] } });
  assert.equal(e.body.items[0].category_id, null);
  // not an expense category: ignored
  const inc = await req('/api/categories', { method: 'POST', body: { kind: 'income', name: 'Bonus' } });
  const r3 = await req('/api/receipts', { method: 'POST', body: { items: [{ name: 'THING', amount: 1, category_id: inc.body.id, chosen: true }] } });
  assert.equal(r3.body.receipt.items[0].category_id, null);
  const cats = (await req('/api/categories')).body;
  assert.ok(cats.some((c) => c.name === 'Clothing') && !cats.some((c) => c.name === 'Bonus'));
});

test('a return receipt matches the refund', async () => {
  const t = await req('/api/transactions', { method: 'POST', body: { date: '2026-11-21', description: 'COSTCO WHOLESALE W158', amount: -19.94, kind: 'expense' } });
  const r = await req('/api/receipts', { method: 'POST', body: { store: 'COSTCO WHOLESALE', date: '2026-11-20', total: -19.94, items: [{ name: 'WOMENS GLOV', amount: -18.99 }] } });
  assert.equal(r.body.receipt.total, -19.94);
  assert.equal(r.body.receipt.tx_id, t.body.id);
});

test('items left in Other can be sorted again, but hand-picked Other stays', async () => {
  const r = await req('/api/receipts', { method: 'POST', body: { store: 'COSTCO', items: [{ name: 'MYSTERY THING', amount: 5 }, { name: 'KS HOUSE', amount: 23.99, subcategory: 'Other', chosen: true }] } });
  // pretend these were saved under older rules: push a sortable item into Other
  const id = r.body.receipt.id;
  await req(`/api/receipts/${id}`, { method: 'PATCH', body: { items: [{ name: 'MYSTERY THING', amount: 5, subcategory: 'Other' }, { name: 'KS HOUSE', amount: 23.99, subcategory: 'Other' }, { name: 'EYE OF ROUND', amount: 55.58, subcategory: 'Other' }] } });
  const res = await req('/api/receipts/resort', { method: 'POST', body: {} });
  assert.equal(res.status, 200);
  const items = (await req(`/api/receipts/${id}`)).body.items;
  assert.deepEqual(items.map((i) => i.subcategory), ['Other', 'Other', 'Meat & seafood']);
});

test('sorting learns from similar items you sorted before', async () => {
  // you put dish pacs in Household supplies and some gloves in Clothing, by hand
  const clothing = (await req('/api/data')).body.categories.find((c) => c.name === 'Clothing');
  await req('/api/receipts', { method: 'POST', body: { store: 'COSTCO', items: [
    { name: 'KS DISH PACS', amount: 15.99, subcategory: 'Household supplies', chosen: true },
    { name: 'MENS WOOL SOCKS', amount: 19.99, category_id: clothing.id, chosen: true },
    { name: 'VEGGIE LASAGNA', amount: 14.99, subcategory: 'Frozen', chosen: true },
  ] } });
  // later: different brands and sizes of the same kinds of things
  const r = await req('/api/receipts', { method: 'POST', body: { store: 'COSTCO', items: [
    { name: 'CASCADE DISH PACS 90CT', amount: 24.99 },
    { name: 'KIDS WOOL SOCKS', amount: 12.99 },
    { name: 'KS LASAGNA', amount: 16.99, subcategory: 'Pantry' },                // your history beats the phone's guess
    { name: 'XYZZY', amount: 1 },                                              // never seen: falls through to Other
  ] } });
  const items = r.body.receipt.items;
  assert.equal(items[0].subcategory, 'Household supplies');
  assert.equal(items[1].category_id, clothing.id);
  assert.equal(items[2].subcategory, 'Frozen');
  assert.equal(items[3].subcategory, 'Other');
});

test('deposits and eco fees go with the item above them', async () => {
  const r = await req('/api/receipts', { method: 'POST', body: { store: 'COSTCO', items: [
    { name: 'MILK 2%', amount: 5.81 }, { name: 'ENVIRO FEE C', amount: 0.07 }, { name: 'DEPOSIT CL', amount: 0.1 },
    { name: 'XYZZY THING', amount: 3 }, { name: 'DEPOSIT', amount: 0.1 },
  ] } });
  assert.deepEqual(r.body.receipt.items.map((i) => i.subcategory), ['Dairy & eggs', 'Dairy & eggs', 'Dairy & eggs', 'Other', 'Other']);
  // older receipts: the re-sort fixes fees left in Other
  const id = r.body.receipt.id;
  await req(`/api/receipts/${id}`, { method: 'PATCH', body: { items: [{ name: 'BUTTER 454G', amount: 5.79, subcategory: 'Other' }, { name: 'DEPOSIT CL', amount: 0.1, subcategory: 'Other' }] } });
  await req('/api/receipts/resort', { method: 'POST', body: {} });
  assert.deepEqual((await req(`/api/receipts/${id}`)).body.items.map((i) => i.subcategory), ['Dairy & eggs', 'Dairy & eggs']);
});

test('a receipt can become a labelled transaction (not just cash)', async () => {
  const groceries = await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Groceries' } });
  const r = await req('/api/receipts', { method: 'POST', body: { store: 'SAVE ON FOODS', date: '2026-12-01', total: 64.2, items: [{ name: 'BREAD', amount: 64.2 }] } });
  const t = await req(`/api/receipts/${r.body.receipt.id}/cash`, { method: 'POST', body: { account: 'Visa', category_id: groceries.body.id, date: '2026-11-30', description: 'Save-On weekly shop', note: 'for the party' } });
  assert.equal(t.status, 200);
  const tx = (await req('/api/data')).body.transactions.find((x) => x.id === t.body.txId);
  assert.deepEqual([tx.account, tx.category_id, tx.date, tx.description, tx.note, tx.amount], ['Visa', groceries.body.id, '2026-11-30', 'Save-On weekly shop', 'for the party', 64.2]);
  assert.equal(t.body.receipt.tx_id, tx.id);
});

test('store tax codes are ignored and staples land in the right bucket', async () => {
  const items = [
    ['NN SPAGHETTI MRJ', 'Pantry'], ['NN KIDNEY BEANS MRJ', 'Pantry'], ['NN CANOLA OIL MRJ', 'Pantry'], ['ROGERS SUGAR MRJ', 'Pantry'],
    ['THCK EGG NDLES MRJ', 'Pantry'], ['RED TEA MRJ', 'Drinks'], ['KS CSTL CHD', 'Dairy & eggs'], ['OPIC KREMA HONEY', 'Dairy & eggs'],
    ['MELONS HONEYDEW', 'Produce'], ['RASPBERY JAM', 'Pantry'], ['750ML REDON BORDEAUX', 'Alcohol'], ['SRDGH BAGUET', 'Bakery & bread'],
    ['B/S BREAST', 'Meat & seafood'], ['CH MONTRL STEAK MRJ', 'Pantry'], ['PC THYME 28G MRJ', 'Produce'],
  ];
  // a store's tax code on lots of produce mustn't make everything with that code produce
  await req('/api/receipts', { method: 'POST', body: { store: 'SUPERSTORE', items: ['BANANA MRJ', 'ZUCCHINI MRJ', 'CELERY MRJ'].map((name) => ({ name, amount: 2 })) } });
  const r = await req('/api/receipts', { method: 'POST', body: { store: 'SUPERSTORE', items: items.map(([name]) => ({ name, amount: 3 })) } });
  assert.deepEqual(r.body.receipt.items.map((i) => [i.name, i.subcategory]), items);
});

test('cheese-and-crackers items go to Charcuterie; everyday cheese stays in Dairy', async () => {
  const names = (await req('/api/buckets')).body.map((b) => b.name);
  assert.ok(names.includes('Charcuterie'));
  const items = [
    ['PANINI PACK', 'Meat & seafood'],
    ['PRSDNT BRIE', 'Charcuterie'], ['SMKD GOUDA', 'Charcuterie'], ['Wt Sig Herb Goat Chs', 'Charcuterie'], ['PC CRANBERRY CHS MRJ', 'Charcuterie'],
    ['CHR TRIS SMOGOUD MRJ', 'Charcuterie'], ['ALTIUS CRACKERS', 'Charcuterie'], ['SALAMI STICK', 'Charcuterie'], ['SD PRCUTTO MRJ', 'Charcuterie'],
    ['OLD CHEDDAR', 'Dairy & eggs'], ['KS MOZZA 1.1', 'Dairy & eggs'], ['PARMESAN', 'Dairy & eggs'], ['FETA 1.1KG', 'Dairy & eggs'], ['OLIVE OIL', 'Pantry'], ['CHORIZO', 'Meat & seafood'],
  ];
  const r = await req('/api/receipts', { method: 'POST', body: { store: 'COSTCO', items: items.map(([name]) => ({ name, amount: 9 })) } });
  assert.deepEqual(r.body.receipt.items.map((i) => [i.name, i.subcategory]), items);
});

test('one charge can be split into parts with their own category and business setting', async () => {
  const shop = await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Shopping' } });
  const phone = await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Phone gear' } });
  const t = await req('/api/transactions', { method: 'POST', body: { date: '2026-06-19', description: 'AMZN Mktp CA', amount: 86.21, kind: 'expense', category_id: shop.body.id } });
  const all = async () => (await req('/api/data')).body.transactions;
  const v = (await all()).find((x) => x.id === t.body.id).version;
  // parts can't take the whole charge
  assert.equal((await req(`/api/transactions/${t.body.id}/split`, { method: 'POST', body: { parts: [{ amount: 86.21 }] } })).status, 400);
  const s = await req(`/api/transactions/${t.body.id}/split`, { method: 'POST', body: { version: v, parts: [{ amount: 11.19, category_id: phone.body.id, note: 'iPhone screen protector', biz: 'expense' }, { amount: 13.43, note: 'Pixel protector' }] } });
  assert.equal(s.status, 200);
  let txs = await all();
  const orig = txs.find((x) => x.id === t.body.id), parts = txs.filter((x) => x.split_of === t.body.id);
  assert.equal(orig.amount, 61.59);
  assert.equal(parts.length, 2);
  assert.equal(Math.round((orig.amount + parts.reduce((a, x) => a + x.amount, 0)) * 100), 8621);
  const pp = parts.find((x) => x.amount === 11.19);
  assert.deepEqual([pp.category_id, pp.biz, pp.date, pp.description], [phone.body.id, 'expense', '2026-06-19', 'AMZN Mktp CA']);
  // changing a part's amount moves the difference to the original
  const pix = parts.find((x) => x.amount === 13.43);
  assert.equal((await req(`/api/transactions/${pix.id}`, { method: 'PATCH', body: { patch: { amount: 15 }, version: pix.version } })).status, 200);
  assert.equal((await all()).find((x) => x.id === t.body.id).amount, 60.02);
  assert.equal((await req(`/api/transactions/${pix.id}`, { method: 'PATCH', body: { patch: { amount: 80 } } })).status, 400);
  await req(`/api/transactions/${pix.id}`, { method: 'PATCH', body: { patch: { amount: 13.43 } } });
  // a part can't be split again
  assert.equal((await req(`/api/transactions/${pp.id}/split`, { method: 'POST', body: { parts: [{ amount: 1 }] } })).status, 400);
  // removing a part hands its money back
  await req(`/api/transactions/${pp.id}`, { method: 'DELETE' });
  txs = await all();
  assert.equal(txs.find((x) => x.id === t.body.id).amount, 72.78);
  // deleting the original takes its parts with it
  await req(`/api/transactions/${t.body.id}`, { method: 'DELETE' });
  txs = await all();
  assert.equal(txs.filter((x) => x.id === t.body.id || x.split_of === t.body.id).length, 0);
});

test('a business contract keeps its business, start and end dates', async () => {
  const e = await req('/api/entities', { method: 'POST', body: { name: 'Contract test co' } });
  const meta = { kind: 'contract', title: 'Consulting agreement', vendor: 'Client LLC', date: '2026-03-19', expires: '2027-03-19', entity: e.body.id, note: '12 months, two weeks notice' };
  const pdf = Buffer.from('%PDF-1.4\n%test\n');
  const r = await req('/api/documents', { method: 'POST', raw: pdf, headers: { 'Content-Type': 'application/pdf', 'X-Meta': encodeURIComponent(JSON.stringify(meta)) } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.kind, r.body.entity, r.body.date, r.body.expires], ['contract', e.body.id, '2026-03-19', '2027-03-19']);
  // removing the business unlinks the contract but keeps it
  await req(`/api/entities/${e.body.id}`, { method: 'DELETE' });
  const doc = (await req('/api/data')).body.documents.find((d) => d.id === r.body.id);
  assert.equal(doc.entity, null);
});

test('settle-up dates are saved per person and can be cleared', async () => {
  assert.equal((await req('/api/settings', { method: 'POST', body: { settle: { name: 'Dad', through: '2026-11-03' } } })).status, 200);
  await req('/api/settings', { method: 'POST', body: { settle: { name: 'Sam', through: '2026-05-01' } } });
  assert.equal((await req('/api/settings', { method: 'POST', body: { settle: { name: 'Sam', through: 'soon' } } })).status, 400);
  assert.deepEqual((await req('/api/data')).body.settings.settledThrough, { Dad: '2026-11-03', Sam: '2026-05-01' });
  await req('/api/settings', { method: 'POST', body: { settle: { name: 'Sam', through: null } } });
  assert.deepEqual((await req('/api/data')).body.settings.settledThrough, { Dad: '2026-11-03' });
});

test('tithing is optional: a new budget starts with it off, and Settings turns it on', async () => {
  assert.equal((await req('/api/data')).body.settings.titheOn, false);
  assert.equal((await req('/api/settings', { method: 'POST', body: { titheOn: true } })).status, 200);
  assert.equal((await req('/api/data')).body.settings.titheOn, true);
});

test('US tax help: the country, a state, filing settings and US personal items', async () => {
  const me = (await req('/api/data')).body.users[0].id;
  assert.equal((await req('/api/settings', { method: 'POST', body: { taxCountry: 'MX' } })).status, 400);
  assert.equal((await req('/api/settings', { method: 'POST', body: { taxCountry: 'US' } })).status, 200);
  assert.equal((await req('/api/me', { method: 'PATCH', body: { province: 'TX' } })).status, 200);
  assert.equal((await req('/api/me', { method: 'PATCH', body: { province: 'ZZ' } })).status, 400);
  assert.equal((await req('/api/settings', { method: 'POST', body: { usTax: { person: me, status: 'married_joint', children: 2, local: 0.0125 } } })).status, 200);
  assert.equal((await req('/api/settings', { method: 'POST', body: { usTax: { person: me, status: 'widowed' } } })).status, 400);
  assert.equal((await req('/api/settings', { method: 'POST', body: { usTax: { person: me, spouse: me } } })).status, 400);
  assert.equal((await req('/api/settings', { method: 'POST', body: { usTax: { person: me, local: 0.5 } } })).status, 400);
  const d = (await req('/api/data')).body;
  assert.equal(d.settings.taxCountry, 'US');
  assert.deepEqual(d.settings.usTax[me], { status: 'married_joint', children: 2, local: 0.0125 });
  assert.equal(d.users[0].province, 'TX');
  assert.equal((await req('/api/tax-items', { method: 'POST', body: { person: me, year: 2026, kind: 'sep', amount: 5000 } })).status, 200);
  assert.equal((await req('/api/tax-items', { method: 'POST', body: { person: me, kind: 'residence', date: '2026-06-01', province: 'CA' } })).status, 200);
  // off, then back to Canada
  await req('/api/settings', { method: 'POST', body: { taxCountry: '' } });
  assert.equal((await req('/api/data')).body.settings.canadaTax, false);
  await req('/api/settings', { method: 'POST', body: { taxCountry: 'CA' } });
  await req('/api/me', { method: 'PATCH', body: { province: 'BC' } });
  const after = (await req('/api/data')).body.settings;
  assert.deepEqual([after.canadaTax, after.taxCountry], [true, 'CA']);
});

test('part-business shares can have dates, and overlapping ones are refused', async () => {
  const cat = await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Home rent' } });
  const add = (b) => req('/api/shares', { method: 'POST', body: { category_id: cat.body.id, line: '9945', ...b } });
  assert.equal((await add({ pct: 10, to_date: '2026-04-30' })).status, 200);
  assert.equal((await add({ pct: 19, from_date: '2026-04-15' })).status, 400);   // overlaps the old one
  assert.equal((await add({ pct: 19, from_date: '2026-05-01' })).status, 200);
  assert.equal((await add({ pct: 20, from_date: '2026-05-01' })).status, 200);   // same dates: updates
  assert.equal((await add({ pct: 5, from_date: '2026-06-01', to_date: '2026-05-01' })).status, 400);
  const mine = (await req('/api/data')).body.shares.filter((s) => s.category_id === cat.body.id).map((s) => [s.pct, s.from_date, s.to_date]);
  assert.deepEqual(mine, [[10, null, '2026-04-30'], [20, '2026-05-01', null]]);
});

test('the equipment list: add, check, edit, remove', async () => {
  const e = await req('/api/entities', { method: 'POST', body: { name: 'Gear Co' } });
  const add = (b) => req('/api/assets', { method: 'POST', body: { entity: e.body.id, name: 'Chair', date: '2025-11-05', cost: 500, cls: '8', claim_from: 2026, ...b } });
  const r = await add({});
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.cost, r.body.pct, r.body.cls, r.body.claim_from], [500, 100, '8', 2026]);
  assert.equal((await add({ cost: 0 })).status, 400);
  assert.equal((await add({ cls: '99' })).status, 400);
  assert.equal((await add({ claim_from: 2024 })).status, 400);  // before it was bought
  assert.equal((await add({ date: 'last year' })).status, 400);
  assert.equal((await add({ doc_id: 99999 })).status, 400);
  assert.equal((await add({ claim_from: 2025 })).body.claim_from, null); // same year as bought: the normal rule
  assert.equal((await add({ cls: 'plan' })).status, 400); // a service plan needs its months
  const plan = await add({ cls: 'plan', months: 36 });
  assert.deepEqual([plan.body.cls, plan.body.months], ['plan', 36]);
  assert.equal((await add({ months: 36 })).body.months, null); // only plans keep months
  const g = await add({ gst: 37.5, reg_value: 400 });
  assert.deepEqual([g.body.gst, g.body.reg_value], [37.5, 400]);
  assert.equal((await add({ gst: -1 })).status, 400);
  const p = await req(`/api/assets/${r.body.id}`, { method: 'PATCH', body: { pct: 90, note: 'Office chair' } });
  assert.deepEqual([p.body.pct, p.body.note, p.body.name], [90, 'Office chair', 'Chair']);
  assert.ok((await req('/api/data')).body.assets.some((a) => a.id === r.body.id));
  await req(`/api/entities/${e.body.id}`, { method: 'DELETE' });
  assert.equal((await req('/api/data')).body.assets.find((a) => a.id === r.body.id).entity, null);
  await req(`/api/assets/${r.body.id}`, { method: 'DELETE' });
  assert.ok(!(await req('/api/data')).body.assets.some((a) => a.id === r.body.id));
});

test('GST registration settings', async () => {
  const me = (await req('/api/data')).body.me.id;
  assert.equal((await req('/api/settings', { method: 'POST', body: { gst: { person: me, from: 'May' } } })).status, 400);
  assert.equal((await req('/api/settings', { method: 'POST', body: { gst: { person: 9999, from: '2025-05-01' } } })).status, 400);
  await req('/api/settings', { method: 'POST', body: { gst: { person: me, from: '2025-05-01', zeroRated: true } } });
  await req('/api/settings', { method: 'POST', body: { gst: { person: me, sales: { 2025: '20000.5' } } } });
  assert.deepEqual((await req('/api/data')).body.settings.gst[me], { sales: { 2025: 20000.5 }, from: '2025-05-01', zeroRated: true });
  await req('/api/settings', { method: 'POST', body: { gst: { person: me, from: null } } });
  assert.equal((await req('/api/data')).body.settings.gst[me], undefined);
});

test('personal tax items: add, check, edit, remove', async () => {
  const add = (b) => req('/api/tax-items', { method: 'POST', body: { kind: 'fhsa', date: '2026-12-15', amount: 16000, ...b } });
  const r = await add({});
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.year, r.body.amount, r.body.kind], [2026, 16000, 'fhsa']);
  assert.ok(r.body.person);                                    // defaults to whoever added it
  assert.equal((await add({ kind: 'lottery' })).status, 400);
  assert.equal((await add({ amount: -5 })).status, 400);
  assert.equal((await add({ amount: null })).status, 400);    // needs an amount or a transaction
  assert.equal((await add({ kind: 'residence', date: null, province: 'BC' })).status, 400);
  assert.equal((await add({ kind: 'residence', province: 'XX' })).status, 400);
  const car = await add({ kind: 'moving_vehicle', amount: null, km: 730, rate: 0.6 });
  assert.equal(car.body.amount, 438);                          // km × rate
  assert.equal((await add({ kind: 'moving_vehicle', amount: null, km: 730, rate: 0.565 })).body.amount, 412.45); // rates go to a tenth of a cent
  const p = await req(`/api/tax-items/${r.body.id}`, { method: 'PATCH', body: { date: '2027-01-10' } });
  assert.equal(p.body.year, 2027);                             // a new date moves it to that year
  await req(`/api/tax-items/${r.body.id}`, { method: 'DELETE' });
  await req(`/api/tax-items/${car.body.id}`, { method: 'DELETE' });
  assert.ok(!(await req('/api/data')).body.taxItems.some((i) => i.id === r.body.id));
});

test('shop names: set, shown by key on every matching charge, cleared', async () => {
  await req('/api/transactions', { method: 'POST', body: { date: '2026-11-02', description: 'C-IDP PURCHASE-4587 · SDM 210', amount: 18.89, kind: 'expense' } });
  await req('/api/transactions', { method: 'POST', body: { date: '2026-11-09', description: 'C-IDP PURCHASE-1111 · SDM 334', amount: 4.5, kind: 'expense' } });
  let d = (await req('/api/data')).body;
  const mine = d.transactions.filter((t) => /SDM/.test(t.description));
  assert.equal(mine.length, 2);
  assert.ok(mine.every((t) => t.shop_key === 'SDM'));                        // both shops share one key
  assert.equal((await req('/api/shop-names', { method: 'PUT', body: { key: '', name: 'x' } })).status, 400);
  assert.equal((await req('/api/shop-names', { method: 'PUT', body: { key: 'SDM', name: ' Shoppers ' } })).status, 200);
  d = (await req('/api/data')).body;
  assert.deepEqual(d.shopNames.find((s) => s.key === 'SDM'), { key: 'SDM', name: 'Shoppers' });
  assert.ok(d.transactions.some((t) => t.description === 'C-IDP PURCHASE-1111 · SDM 334'));  // the bank's text is untouched
  await req('/api/shop-names', { method: 'PUT', body: { key: 'SDM', name: '' } });   // blank clears it
  assert.ok(!(await req('/api/data')).body.shopNames.some((s) => s.key === 'SDM'));
});

test('the same receipt saved twice is refused, unless asked for on purpose', async () => {
  const body = { store: 'Corner Market', date: '2026-10-18', total: 232.47, items: [{ name: 'APPLES', amount: 4.99 }] };
  assert.equal((await req('/api/receipts', { method: 'POST', body })).status, 200);
  const again = await req('/api/receipts', { method: 'POST', body: { ...body, store: ' corner market ' } });
  assert.equal(again.status, 409);
  assert.match(again.body.error, /already saved/);
  assert.equal((await req('/api/receipts', { method: 'POST', body: { ...body, total: 232.48 } })).status, 200);   // a different total is a different receipt
  assert.equal((await req('/api/receipts', { method: 'POST', body: { ...body, allow_duplicate: true } })).status, 200);
});

test('deleting a split charge keeps the amount of a tax item linked to one of its parts', async () => {
  const r = await req('/api/transactions', { method: 'POST', body: { date: '2026-06-01', description: 'BANK DEPOSIT', amount: 900, kind: 'expense' } });
  const t = (await req('/api/data')).body.transactions.find((x) => x.id === r.body.id);
  await req(`/api/transactions/${t.id}/split`, { method: 'POST', body: { parts: [{ amount: 500, note: 'RRSP' }], version: t.version } });
  const part = (await req('/api/data')).body.transactions.find((x) => x.split_of === t.id);
  const item = (await req('/api/tax-items', { method: 'POST', body: { kind: 'rrsp', date: '2026-06-01', amount: null, tx_id: part.id } })).body;
  const fresh = (await req('/api/data')).body.transactions.find((x) => x.id === t.id);
  assert.equal((await req(`/api/transactions/${t.id}?version=${fresh.version}`, { method: 'DELETE' })).status, 200);
  const after = (await req('/api/data')).body.taxItems.find((x) => x.id === item.id);
  assert.equal(after.amount, 500);
  assert.equal(after.tx_id, null);
});

test('importing the same bank file twice adds nothing the second time; two identical coffees both count', async () => {
  const csv = 'Date,Description,Amount\n2026-07-01,CORNER CAFE,-4.50\n2026-07-01,CORNER CAFE,-4.50\n2026-07-02,BOOKSHOP,-20.00\n';
  const once = async () => { const p = (await req('/api/import/csv/preview', { method: 'POST', body: { text: csv } })).body;
    return (await req('/api/import/csv/commit', { method: 'POST', body: { filename: 'x.csv', account: 'Test', signature: p.signature, mapping: p.mapping, rows: p.rows } })).body; };
  assert.equal((await once()).added, 3);
  const again = (await req('/api/import/csv/preview', { method: 'POST', body: { text: csv } })).body;
  assert.ok(again.rows.every((r) => r.exact && !r.include));          // all three marked already imported
  assert.equal((await once()).added, 0);
});

test('a retried upload of the same scan returns the receipt it already made', async () => {
  const body = { store: 'Bakery', date: '2026-09-09', total: 7.25, client_id: 'scan-abc-123', items: [{ name: 'BREAD', amount: 7.25 }] };
  const a = await req('/api/receipts', { method: 'POST', body });
  const b = await req('/api/receipts', { method: 'POST', body });          // the reply to the first got lost, so the phone sends it again
  assert.equal(b.status, 200);
  assert.equal(b.body.receipt.id, a.body.receipt.id);
  assert.equal((await req('/api/data')).body.receipts.filter((r) => r.store === 'Bakery').length, 1);
});

test('income history: saved per category and source, replaced on re-import, checked', async () => {
  const cat = (await req('/api/categories', { method: 'POST', body: { kind: 'income', name: 'Old contract' } })).body.id;
  const put = (rows, extra = {}) => req('/api/income-history', { method: 'PUT', body: { category_id: cat, source: 'Pay sheets', rows, ...extra } });
  assert.equal((await put([{ month: '2024-04', amount: 1000.555 }, { month: '2024-05', amount: 2000 }])).status, 200);
  assert.equal((await put([{ month: '2024-04', amount: 1500 }])).status, 200);                 // a re-import replaces, never doubles
  let h = (await req('/api/data')).body.incomeHistory.filter((r) => r.category_id === cat);
  assert.deepEqual(h.map((r) => [r.month, r.amount]), [['2024-04', 1500]]);
  assert.equal((await put([{ month: '2024-13', amount: 5 }])).status, 400);
  assert.equal((await put([{ month: '2024-04', amount: 'lots' }])).status, 400);
  assert.equal((await put([], { source: '' })).status, 400);
  const exp = (await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Not income' } })).body.id;
  assert.equal((await req('/api/income-history', { method: 'PUT', body: { category_id: exp, source: 'x', rows: [] } })).status, 400);
  await put([]);                                                                              // empty clears it
  assert.equal((await req('/api/data')).body.incomeHistory.filter((r) => r.category_id === cat).length, 0);
});

test('receipt matching: a day/month mix-up still finds the charge; same amount further away is offered, never linked', async () => {
  const cat = await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Fixings' } });
  const add = (date, description, amount) => req('/api/transactions', { method: 'POST', body: { date, description, amount, kind: 'expense', category_id: cat.body.id } });
  await add('2026-06-08', 'THE HARDWARE BARN #7', 72.22);
  // printed 08/06/26 (day first), read as August 6: the June 8 charge is the same store and amount, so it links
  const r = await req('/api/receipts', { method: 'POST', body: { store: 'Hardware Barn', date: '2026-08-06', total: 72.22, items: [{ name: 'WASHER', amount: 64.49 }] } });
  assert.equal(r.body.autoLinked, true);
  // nothing near the date, but a charge for exactly the total months away: offered, marked far, not linked
  const t2 = await add('2026-02-14', 'CORNER SHOP', 33.33);
  const r2 = await req('/api/receipts', { method: 'POST', body: { store: 'Elsewhere', date: '2026-09-20', total: 33.33, items: [{ name: 'THING', amount: 33.33 }] } });
  assert.equal(r2.body.autoLinked, false);
  const c = (await req(`/api/receipts/${r2.body.receipt.id}/candidates`)).body;
  assert.equal(c[0].id, t2.body.id);
  assert.equal(c[0].far, true);
  // a different amount far away is not offered at all
  assert.ok(!c.some((x) => Math.abs(x.amount - 72.22) < 0.01));
});

test('big purchase: years it lasts is saved, checked, and cleared back to "decide for me"', async () => {
  const cat = await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Kitchen' } });
  const t = (await req('/api/transactions', { method: 'POST', body: { date: '2026-05-01', description: 'POTS AND PANS', amount: 480, kind: 'expense', category_id: cat.body.id, life_years: 10 } })).body.id;
  const get = async () => (await req('/api/data')).body.transactions.find((x) => x.id === t);
  assert.equal((await get()).life_years, 10);
  assert.equal((await req(`/api/transactions/${t}`, { method: 'PATCH', body: { patch: { life_years: 99 }, version: 1 } })).status, 400);
  assert.equal((await req(`/api/transactions/${t}`, { method: 'PATCH', body: { patch: { life_years: null }, version: 1 } })).status, 200);
  assert.equal((await get()).life_years, null);
});

test('an expense category can be marked as income tax payments', async () => {
  const c = await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Income tax', role: 'tax' } });
  const all = (await req('/api/data')).body.categories;
  assert.equal(all.find((x) => x.id === c.body.id).role, 'tax');
});

test('price book choices are saved per store and item, and can be cleared', async () => {
  const put = (b) => req('/api/price-items', { method: 'PUT', body: b });
  assert.equal((await put({ store: 'Costco', item: 'MILK 2%', product: 'Milk 2%', unit: 'L', size: 4 })).status, 200);
  let rows = (await req('/api/data')).body.priceItems;
  assert.deepEqual(rows.map((r) => [r.store, r.item, r.product, r.unit, r.size, r.ignore]), [['costco', 'MILK 2%', 'Milk 2%', 'L', 4, 0]]);
  assert.equal((await put({ store: 'Costco', item: 'MILK 2%', product: 'Milk 2%', unit: 'gallons', size: 4 })).status, 400);
  assert.equal((await put({ store: 'Costco', item: 'MILK 2%' })).status, 200);
  rows = (await req('/api/data')).body.priceItems;
  assert.equal(rows.length, 0);
});

test('a phone pairs with a one-time code and gets its own sign-in, which can be removed', async () => {
  const { _pairCode, _clearThrottle } = require('../server');
  _clearThrottle(); // the throttling test above used up this address's tries
  const made = await req('/api/pair-codes', { method: 'POST', body: {} });
  assert.equal(made.status, 200);
  const pl = made.body.payload;
  assert.equal(pl.kind, 'household-budget');
  assert.match(pl.code, /^\d{6}$/);
  assert.ok(pl.addresses.length >= 1 && pl.addresses.length <= 8);
  assert.match(made.body.qr, /^<svg/);
  const desk = cookie; cookie = '';
  const phone = (body, headers = {}) => req('/api/pair', { method: 'POST', body, headers });
  // a web page can't pair, and a wrong code doesn't work
  assert.equal((await phone({ code: pl.code }, { Origin: base })).status, 403);
  assert.equal((await phone({ code: pl.code === '000000' ? '111111' : '000000' })).status, 401);
  const ok = await phone({ code: pl.code, device: 'Test Phone' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.username, 'alex');
  const phoneCookie = cookie;
  assert.equal((await req('/api/data')).status, 200);
  // the code worked once
  cookie = '';
  assert.equal((await phone({ code: pl.code })).status, 400);
  cookie = desk;
  const list = (await req('/api/devices')).body;
  assert.equal(list.devices.length, 1);
  assert.equal(list.devices[0].name, 'Test Phone');
  assert.equal(list.pairing, false);
  // removing it on the computer signs the phone out
  assert.equal((await req(`/api/devices/${list.devices[0].id}`, { method: 'DELETE' })).status, 200);
  cookie = phoneCookie;
  assert.equal((await req('/api/data')).status, 401);
  cookie = desk;
  // five wrong guesses end a code
  await req('/api/pair-codes', { method: 'POST', body: {} });
  const real = _pairCode(); cookie = '';
  for (let i = 0; i < 5; i++) await phone({ code: real === '999999' ? '999998' : '999999' });
  assert.equal((await phone({ code: real })).status, 400);
  cookie = desk;
});

test('loans are saved, checked, updated and deleted', async () => {
  const bad = await req('/api/loans', { method: 'POST', body: { name: 'X', balance: 'lots', as_of: '2030-01-01' } });
  assert.equal(bad.status, 400);
  const made = await req('/api/loans', { method: 'POST', body: { name: 'Student loan', balance: 1000, as_of: '2030-01-01', rate: 4.95, payment: 100, match: 'STUDENT LN', floating: true } });
  assert.equal(made.status, 200);
  assert.equal(made.body.floating, 1);
  const up = await req(`/api/loans/${made.body.id}`, { method: 'PUT', body: { balance: 900, as_of: '2030-02-01' } });
  assert.equal(up.body.balance, 900);
  assert.equal(up.body.rate, 4.95);
  assert.ok((await req('/api/data')).body.loans.some((l) => l.id === made.body.id));
  assert.ok(made.body.owner > 0, 'the person adding it owns it');
  assert.equal((await req(`/api/loans/${made.body.id}`, { method: 'PUT', body: { owner: 99999 } })).status, 400);
  assert.equal((await req(`/api/loans/${made.body.id}`, { method: 'PUT', body: { student: true } })).body.student, 1);
  assert.equal((await req(`/api/loans/${made.body.id}`, { method: 'DELETE' })).status, 200);
  assert.ok(!(await req('/api/data')).body.loans.some((l) => l.id === made.body.id));
});

test('adding a business links the income category with the same name', async () => {
  const c = await req('/api/categories', { method: 'POST', body: { name: 'Acme Client', kind: 'income', role: 'earned' } });
  const e = await req('/api/entities', { method: 'POST', body: { name: 'ACME CLIENT' } });
  assert.equal(e.body.linked, 1);
  const cat = (await req('/api/data')).body.categories.find((x) => x.id === c.body.id);
  assert.equal(cat.entity, e.body.id);
  assert.equal(cat.business, 1);
  await req(`/api/entities/${e.body.id}`, { method: 'DELETE' });
});

test('instalment reminders are for the signed-in person, and only with a business of their own', async () => {
  const year = new Date().getFullYear();
  await req('/api/categories', { method: 'POST', body: { name: 'Reminder Client', kind: 'income', role: 'earned' } });
  const e = await req('/api/entities', { method: 'POST', body: { name: 'REMINDER CLIENT' } });
  const cat = (await req('/api/data')).body.categories.find((c) => c.entity === e.body.id);
  await req('/api/transactions', { method: 'POST', body: { date: `${year}-01-10`, description: 'Client pay', amount: 90000, kind: 'income', category_id: cat.id } });
  for (const y of [year - 1, year - 2]) assert.equal((await req('/api/tax-items', { method: 'POST', body: { kind: 'tax_owing', year: y, amount: 6000 } })).status, 200);
  const r = (await req('/api/reminders')).body.reminders;
  assert.ok(r.length > 0);
  const today = new Date().toLocaleDateString('en-CA');
  for (const x of r) { assert.ok(x.due >= today); assert.match(x.title, /^Tax instalment due /); assert.ok(x.minimum >= 0); }
  // someone else signed in gets none
  const saved = cookie;
  await req('/api/users', { method: 'POST', body: { username: 'second', displayName: 'Second', password: 'long-enough-pw' } });
  cookie = '';
  await req('/api/login', { method: 'POST', body: { username: 'second', password: 'long-enough-pw' } });
  assert.deepEqual((await req('/api/reminders')).body.reminders, []);
  cookie = saved;
  await req(`/api/entities/${e.body.id}`, { method: 'DELETE' });
});

test('the accountant package has the summary, spreadsheets and the files behind the numbers', async () => {
  const { readZip } = require('../lib/zip');
  await req('/api/categories', { method: 'POST', body: { name: 'Zip Client', kind: 'income', role: 'earned' } });
  const e = await req('/api/entities', { method: 'POST', body: { name: 'ZIP CLIENT' } });
  const data = (await req('/api/data')).body;
  const cat = data.categories.find((c) => c.entity === e.body.id);
  await req('/api/transactions', { method: 'POST', body: { date: '2025-03-10', description: 'Client pay', amount: 5000, kind: 'income', category_id: cat.id } });
  const tx = await req('/api/transactions', { method: 'POST', body: { date: '2025-04-02', description: 'PAPER SHOP', amount: 52.5, kind: 'expense', biz: 'expense', biz_entity: e.body.id, biz_class: '8811' } });
  const txId = tx.body.id ?? tx.body.transaction?.id;
  const pdf = Buffer.from('%PDF-1.4\n% invoice\n');
  const upload = (meta) => fetch(`${base}/api/documents`, { method: 'POST', headers: { Cookie: cookie, 'X-Requested-With': 'hf', 'X-Meta': encodeURIComponent(JSON.stringify(meta)) }, body: pdf });
  assert.equal((await upload({ kind: 'invoice', title: 'Paper invoice', date: '2025-04-02', tx_id: txId })).status, 200);
  assert.equal((await upload({ kind: 'donation', title: 'Church receipt', vendor: 'A Church', date: '2025-12-20', amount: 300 })).status, 200);
  assert.equal((await upload({ kind: 'invoice', title: 'Another year', date: '2023-01-01' })).status, 200);

  const me = data.me;
  const res = await fetch(`${base}/api/accountant.zip?person=${me.id}&year=2025`, { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  assert.match(res.headers.get('content-disposition'), /attachment; filename="alex-taxes-2025\.zip"/);
  const files = readZip(Buffer.from(await res.arrayBuffer()));
  const names = files.map((f) => f.name);
  const folder = names[0].split('/')[0];
  assert.equal(folder, 'Alex taxes 2025');
  assert.ok(names.includes(`${folder}/Summary.pdf`));
  assert.ok(names.includes(`${folder}/Documents/Receipts and invoices/2025-04-02 Paper invoice.pdf`));
  assert.ok(names.includes(`${folder}/Documents/Donation receipts/2025-12-20 Church receipt.pdf`));
  assert.ok(!names.some((n) => n.includes('Another year')), 'documents from other years stay out');
  assert.ok(files.find((f) => f.name.endsWith('Summary.pdf')).data.subarray(0, 5).equals(Buffer.from('%PDF-')));
  const expenses = files.find((f) => f.name.endsWith('Business expenses.csv')).data.toString('utf8');
  assert.match(expenses, /"PAPER SHOP".*8811.*Documents\/Receipts and invoices\/2025-04-02 Paper invoice\.pdf/);
  assert.match(files.find((f) => f.name.endsWith('Business income.csv')).data.toString('utf8'), /"ZIP CLIENT","2025-03-10","Client pay","Zip Client",5000/);
  assert.equal((await fetch(`${base}/api/accountant.zip?person=999&year=2025`, { headers: { Cookie: cookie } })).status, 404);
  await req(`/api/entities/${e.body.id}`, { method: 'DELETE' });
});

test('removing an import takes away the transactions it added, and only those', async () => {
  const csv = 'Date,Description,Amount\n2026-10-01,UNDO SHOP ONE,-12.50\n2026-10-02,UNDO SHOP TWO,-30.00\n';
  const prev = await req('/api/import/csv/preview', { method: 'POST', body: { filename: 'undo.csv', text: csv, account: 'Visa' } });
  assert.equal(prev.status, 200);
  assert.ok(prev.body.rows.every((r) => r.shop_key), 'each row has its shop key');
  const keep = await req('/api/transactions', { method: 'POST', body: { date: '2026-10-03', description: 'NOT IMPORTED', amount: 5, kind: 'expense' } });
  const done = await req('/api/import/csv/commit', { method: 'POST', body: { filename: 'undo.csv', account: 'Visa', signature: prev.body.signature, mapping: prev.body.mapping, rows: prev.body.rows } });
  assert.equal(done.body.added, 2);
  let data = (await req('/api/data')).body;
  const imp = data.imports.find((i) => i.filename === 'undo.csv');
  const mine = data.transactions.filter((t) => t.import_id === imp.id), ids = mine.map((t) => t.id);
  const one = mine.find((t) => t.description === 'UNDO SHOP ONE'), two = mine.find((t) => t.description === 'UNDO SHOP TWO');
  // a split part and a tax item on imported charges
  assert.equal((await req(`/api/transactions/${one.id}/split`, { method: 'POST', body: { parts: [{ amount: 2.5 }] } })).status, 200);
  assert.ok((await req('/api/data')).body.transactions.some((t) => t.split_of === one.id));
  const ti = await req('/api/tax-items', { method: 'POST', body: { kind: 'moving_other', year: 2026, tx_id: two.id } });
  const r = await req(`/api/imports/${imp.id}`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.equal(r.body.removed, 2);
  data = (await req('/api/data')).body;
  assert.ok(!data.transactions.some((t) => ids.includes(t.id) || t.split_of === one.id || /UNDO SHOP/.test(t.description)));
  assert.ok(data.transactions.some((t) => t.description === 'NOT IMPORTED'));
  assert.ok(!data.imports.some((i) => i.id === imp.id));
  const item = data.taxItems.find((i) => i.id === ti.body.id);
  if (item) { assert.equal(item.tx_id, null); assert.equal(item.amount, 30); }
  assert.equal((await req(`/api/imports/${imp.id}`, { method: 'DELETE' })).status, 404);
  await req(`/api/transactions/${keep.body.id}`, { method: 'DELETE' });
});

test('categories keep the order you set, per kind', async () => {
  const ids = [];
  for (const name of ['Order A', 'Order B', 'Order C']) ids.push((await req('/api/categories', { method: 'POST', body: { kind: 'income', name } })).body.id);
  const exp = (await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Order X' } })).body.id;
  assert.equal((await req('/api/categories/order', { method: 'POST', body: { kind: 'income', ids: [ids[2], ids[0], ids[1]] } })).status, 200);
  const order = (await req('/api/data')).body.categories.filter((c) => c.kind === 'income').map((c) => c.id);
  assert.deepEqual(order.slice(0, 3), [ids[2], ids[0], ids[1]]); // the ones given come first, the rest keep their order after
  assert.equal(order.length, new Set(order).size);
  assert.equal((await req('/api/categories/order', { method: 'POST', body: { kind: 'income', ids: [exp] } })).status, 400);
  assert.equal((await req('/api/categories/order', { method: 'POST', body: { kind: 'nope', ids: [] } })).status, 400);
});

test('the server remembers the addresses it was reached at and lists them for the phone apps', async () => {
  const http = require('http');
  const port = new URL(base).port;
  const get = (host) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/api/addresses', headers: { Host: host, Cookie: cookie } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b || '{}') })); });
    r.on('error', reject); r.end();
  });
  await get('192.168.50.7:30080');
  const r = await get('budget-nas.example.ts.net:30080');
  assert.equal(r.status, 200);
  assert.equal(r.body.addresses[0], 'budget-nas.example.ts.net:30080'); // the one asked at comes first
  assert.ok(r.body.addresses.includes('192.168.50.7:30080'), 'and the one reached before is remembered');
  // going back to an address already known only reorders the list in memory: nothing new to save
  const stored = () => require('../lib/db').getSettings(db).reachedAt;
  const before = stored();
  assert.equal((await get('192.168.50.7:30080')).body.addresses[0], '192.168.50.7:30080');
  assert.deepEqual(stored(), before);
  // junk in the Host header isn't kept
  const j = await get('evil.example/<script>');
  assert.ok(!j.body.addresses.some((a) => a.includes('<')));
  // signed out: nothing
  const saved = cookie; cookie = '';
  assert.equal((await get('192.168.50.7:30080')).status, 401);
  cookie = saved;
});

test('a password change signs phones out and takes them off the Phones list', async () => {
  const { _pairCode, _clearThrottle } = require('../server');
  _clearThrottle();
  await req('/api/pair-codes', { method: 'POST', body: {} });
  const desk = cookie; cookie = '';
  assert.equal((await req('/api/pair', { method: 'POST', body: { code: _pairCode(), device: 'Old Phone' } })).status, 200);
  const phoneCookie = cookie; cookie = desk;
  assert.equal((await req('/api/devices')).body.devices.length, 1);
  assert.equal((await req('/api/password', { method: 'POST', body: { current: 'long-enough-pw', next: 'another-long-pw' } })).status, 200);
  const after = cookie;
  cookie = phoneCookie;
  assert.equal((await req('/api/data')).status, 401);
  cookie = after;
  assert.equal((await req('/api/devices')).body.devices.length, 0);
  assert.equal((await req('/api/password', { method: 'POST', body: { current: 'another-long-pw', next: 'long-enough-pw' } })).status, 200);
});

test('a category must exist and match the kind; bulk edit only changes what the list sets', async () => {
  const exp = (await req('/api/categories', { method: 'POST', body: { kind: 'expense', name: 'Kind Check Spend' } })).body.id;
  const inc = (await req('/api/categories', { method: 'POST', body: { kind: 'income', name: 'Kind Check Pay' } })).body.id;
  assert.equal((await req('/api/transactions', { method: 'POST', body: { date: '2026-09-01', description: 'X', amount: 1, kind: 'expense', category_id: inc } })).status, 400);
  assert.equal((await req('/api/transactions', { method: 'POST', body: { date: '2026-09-01', description: 'X', amount: 1, kind: 'expense', category_id: 999999 } })).status, 400);
  const a = (await req('/api/transactions', { method: 'POST', body: { date: '2026-09-01', description: 'KIND A', amount: 10, kind: 'expense' } })).body.id;
  const b = (await req('/api/transactions', { method: 'POST', body: { date: '2026-09-01', description: 'KIND B', amount: 20, kind: 'income' } })).body.id;
  assert.equal((await req(`/api/transactions/${a}`, { method: 'PATCH', body: { patch: { category_id: inc } } })).status, 400);
  // one income row in the selection refuses the whole change, and nothing is half done
  assert.equal((await req('/api/transactions/bulk', { method: 'POST', body: { ids: [a, b], patch: { category_id: exp } } })).status, 400);
  assert.equal((await req('/api/data')).body.transactions.find((t) => t.id === a).category_id, null);
  assert.equal((await req('/api/transactions/bulk', { method: 'POST', body: { ids: [a], patch: { category_id: exp } } })).status, 200);
  assert.equal((await req('/api/transactions/bulk', { method: 'POST', body: { ids: [a], patch: { amount: 1 } } })).status, 400);
  assert.equal((await req('/api/transactions/bulk', { method: 'POST', body: { ids: [a, b], patch: { kind: 'transfer', category_id: null } } })).status, 200);
  for (const id of [a, b]) await req(`/api/transactions/${id}`, { method: 'DELETE' });
});

test('an imported row you delete stays deleted on the next import; removing the import brings rows back', async () => {
  const csv = 'Date,Description,Amount\n2026-08-01,GONE SHOP,-7.00\n2026-08-02,KEPT SHOP,-8.00\n';
  const preview = async () => (await req('/api/import/csv/preview', { method: 'POST', body: { text: csv } })).body;
  const p = await preview();
  await req('/api/import/csv/commit', { method: 'POST', body: { filename: 'gone.csv', signature: p.signature, mapping: p.mapping, rows: p.rows } });
  const gone = (await req('/api/data')).body.transactions.find((t) => t.description === 'GONE SHOP');
  await req(`/api/transactions/${gone.id}`, { method: 'DELETE' });
  const again = await preview();
  assert.ok(again.rows.every((r) => r.exact && !r.include), 'the deleted row is not offered again');
  const imp = (await req('/api/data')).body.imports.find((i) => i.filename === 'gone.csv');
  await req(`/api/imports/${imp.id}`, { method: 'DELETE' });
  const back = await preview();
  assert.equal(back.rows.find((r) => r.description === 'KEPT SHOP').exact, false);
});

test('receipt item business lines are kept; bad input gets a 400 or 403, not a server error', async () => {
  const r = await req('/api/receipts', { method: 'POST', body: { store: 'Office shop', tx_id: 999999, items: [{ name: 'PAPER', amount: 9, biz: 'expense:8811' }, { name: 'LAPTOP', amount: 900, biz: 'capital:50' }, { name: 'PEN', amount: 2, biz: 'expense:88' }] } });
  assert.equal(r.status, 200); // a charge that doesn't exist: saved, not linked
  assert.equal(r.body.receipt.tx_id, null);
  assert.deepEqual(r.body.receipt.items.map((i) => i.biz), ['expense:8811', 'capital:50', null]);
  assert.equal((await req('/api/settings', { method: 'POST', body: {}, headers: { Origin: 'null' } })).status, 403);
  assert.equal((await req('/api/import/workbook', { method: 'POST', raw: 'x', headers: { 'X-Filename': '%E0' } })).status, 400);
  assert.equal((await req('/api/entities', { method: 'POST', body: { name: 'Nobody Owns This', owner: 999999 } })).status, 400);
  const t = (await req('/api/transactions', { method: 'POST', body: { date: '2026-09-02', description: 'SPLIT ME', amount: 50, kind: 'expense' } })).body.id;
  assert.equal((await req(`/api/transactions/${t}/split`, { method: 'POST', body: { parts: [{ amount: -5 }] } })).status, 400);
  assert.equal((await req(`/api/transactions/${t}/split`, { method: 'POST', body: { parts: [{ amount: 10, reimb_from: 'Sam', reimb_amount: 20 }] } })).status, 400);
  await req(`/api/transactions/${t}`, { method: 'DELETE' });
});

test('purchases in another currency, currency settings, tax switch', async () => {
  const t = await req('/api/transactions', { method: 'POST', body: { date: '2026-10-01', description: 'Cairo market', amount: 0, kind: 'expense', orig_currency: 'EGP', orig_amount: 1000, fx_rate: 0.028 } });
  assert.equal(t.status, 200);
  let row = (await req('/api/data')).body.transactions.find((x) => x.id === t.body.id);
  assert.deepEqual([row.amount, row.orig_amount, row.orig_currency, row.fx_rate], [28, 1000, 'EGP', 0.028]);
  // splitting keeps the currency, each part with its share of what was paid there
  const sp = await req(`/api/transactions/${t.body.id}/split`, { method: 'POST', body: { parts: [{ amount: 7 }] } });
  assert.equal(sp.status, 200);
  const d = (await req('/api/data')).body.transactions;
  assert.deepEqual([d.find((x) => x.id === t.body.id).orig_amount, d.find((x) => x.split_of === t.body.id).orig_amount], [750, 250]);
  // back to the budget's own currency clears the foreign details
  const v = d.find((x) => x.id === t.body.id).version;
  assert.equal((await req(`/api/transactions/${t.body.id}`, { method: 'PATCH', body: { patch: { amount: 21, orig_currency: null }, version: v } })).status, 200);
  row = (await req('/api/data')).body.transactions.find((x) => x.id === t.body.id);
  assert.deepEqual([row.amount, row.orig_currency, row.orig_amount], [21, null, null]);
  assert.equal((await req('/api/transactions', { method: 'POST', body: { date: '2026-10-01', description: 'X', amount: 1, kind: 'expense', orig_currency: 'egp', orig_amount: 5, fx_rate: 1 } })).status, 400);
  assert.equal((await req('/api/transactions', { method: 'POST', body: { date: '2026-10-01', description: 'X', amount: 1, kind: 'expense', orig_currency: 'EGP', orig_amount: 5, fx_rate: 0 } })).status, 400);
  assert.equal((await req('/api/me', { method: 'PATCH', body: { currency: 'EGP' } })).status, 200);
  assert.equal((await req('/api/me', { method: 'PATCH', body: { currency: 'pounds' } })).status, 400);
  assert.equal((await req('/api/settings', { method: 'POST', body: { canadaTax: false } })).status, 200);
  let data = (await req('/api/data')).body;
  assert.equal(data.settings.canadaTax, false);
  assert.equal(data.users[0].currency, 'EGP');
  assert.equal(data.settings.fxRates, undefined);
  await req('/api/settings', { method: 'POST', body: { canadaTax: true } });
  await req('/api/me', { method: 'PATCH', body: { currency: null } });
  for (const x of (await req('/api/data')).body.transactions.filter((x) => x.description === 'Cairo market' && x.split_of)) await req(`/api/transactions/${x.id}`, { method: 'DELETE' });
  await req(`/api/transactions/${t.body.id}`, { method: 'DELETE' });
});

test('a receipt from abroad is converted, and paying cash keeps the original', async () => {
  const r = await req('/api/receipts', { method: 'POST', body: { store: 'Cairo bakery', date: '2026-10-03', total: 500, currency: 'EGP', fx_rate: 0.028, items: [{ name: 'BREAD', amount: 200 }, { name: 'CHEESE', amount: 300 }] } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.receipt.total, r.body.receipt.orig_total, r.body.receipt.currency, r.body.receipt.items.map((i) => i.amount)], [14, 500, 'EGP', [5.6, 8.4]]);
  const cash = await req(`/api/receipts/${r.body.receipt.id}/cash`, { method: 'POST', body: {} });
  assert.equal(cash.status, 200);
  const t = (await req('/api/data')).body.transactions.find((x) => x.id === cash.body.txId);
  assert.deepEqual([t.amount, t.orig_amount, t.orig_currency], [14, 500, 'EGP']);
  assert.equal((await req('/api/receipts', { method: 'POST', body: { store: 'X', total: 5, currency: 'pounds' } })).status, 400);
  await req(`/api/transactions/${t.id}`, { method: 'DELETE' });
  await req(`/api/receipts/${r.body.receipt.id}`, { method: 'DELETE' });
});

test('exchange rates: cached for a day, used offline, typed when there are none', async () => {
  const FX = require('../lib/fx');
  let store = null, calls = 0;
  const fetchImpl = async () => { calls++; return { ok: true, json: async () => ({ result: 'success', time_last_update_unix: 1797638400, rates: { USD: 1, CAD: 1.4, EGP: 50 } }) }; };
  const io = { get: () => store, set: (v) => { store = v; }, fetchImpl };
  const r = await FX.rate({ from: 'EGP', to: 'CAD', ...io });
  assert.equal(r.rate, 0.028);
  await FX.rate({ from: 'CAD', to: 'EGP', ...io });
  assert.equal(calls, 1); // the list is kept
  const offline = { ...io, fetchImpl: async () => { throw new Error('offline'); }, now: Date.now() + 2 * 864e5 };
  assert.equal((await FX.rate({ from: 'EGP', to: 'CAD', ...offline })).stale, true);
  store = null;
  await assert.rejects(FX.rate({ from: 'EGP', to: 'CAD', ...offline }), (e) => e.status === 503);
  await assert.rejects(FX.rate({ from: 'egp', to: 'CAD', ...io }), (e) => e.status === 400);
  assert.equal((await FX.rate({ from: 'CAD', to: 'CAD', ...io })).rate, 1);
});

test('photos and PDFs go into a zip as they are', () => {
  const { makeZip, readZip } = require('../lib/zip');
  const data = Buffer.alloc(5000, 7);
  const z = makeZip([{ name: 'a.jpg', data }, { name: 'a.txt', data }]);
  assert.ok(z.length > 5000 && z.length < 5300); // the photo stored, the text squeezed
  assert.deepEqual(readZip(z).map((f) => f.data.equals(data)), [true, true]);
});

test('download everything, then import it back: nothing lost, old database kept, everyone signs in again', async () => {
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  const doc = await req('/api/documents', { method: 'POST', raw: pdf, headers: { 'X-Meta': encodeURIComponent(JSON.stringify({ kind: 'warranty', vendor: 'Shop', title: 'Fridge warranty', date: '2026-05-01' })) } });
  assert.equal(doc.status, 200);
  const before = (await req('/api/data')).body;
  const res = await fetch(`${base}/api/export.zip`, { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  const zip = Buffer.from(await res.arrayBuffer());
  const { readZip } = require('../lib/zip');
  const names = readZip(zip).map((f) => f.name);
  for (const n of ['README.txt', 'budget.json', 'budget.xlsx', 'spreadsheets/transactions.csv', 'spreadsheets/users.csv']) assert.ok(names.includes(n), n);
  assert.ok(names.some((n) => /^files\/documents\/\d+ Fridge warranty\.pdf$/.test(n)));
  const users = readZip(zip).find((f) => f.name === 'spreadsheets/users.csv').data.toString();
  assert.ok(!/scrypt|\$/.test(users.split('\n')[1])); // no password hashes in the spreadsheets
  assert.ok(!names.some((n) => /sessions|devices/.test(n)));
  // not a budget export: refused, nothing changed
  assert.equal((await req('/api/import/everything', { method: 'POST', raw: Buffer.from('nope') })).status, 400);
  const imp = await req('/api/import/everything', { method: 'POST', raw: zip });
  assert.equal(imp.status, 200);
  assert.match(imp.body.backup, /^finance\.before-import-.*\.db$/);
  assert.ok(fs.existsSync(path.join(dir, imp.body.backup)));
  assert.equal((await req('/api/data')).status, 401); // sessions went with the old budget
  assert.equal((await req('/api/login', { method: 'POST', body: { username: 'alex', password: 'long-enough-pw' } })).status, 200);
  const after = (await req('/api/data')).body;
  assert.equal(after.transactions.length, before.transactions.length);
  assert.deepEqual(after.categories.map((c) => c.name), before.categories.map((c) => c.name));
  const back = await fetch(`${base}/api/documents/${doc.body.id}/file`, { headers: { Cookie: cookie } });
  assert.ok(Buffer.from(await back.arrayBuffer()).equals(pdf));
});

test('US items: a capital loss can be negative, other amounts can\'t', async () => {
  const me = (await req('/api/data')).body.users[0].id;
  assert.equal((await req('/api/tax-items', { method: 'POST', body: { person: me, year: 2026, kind: 'us_gain_long', amount: -2500 } })).status, 200);
  assert.equal((await req('/api/tax-items', { method: 'POST', body: { person: me, year: 2026, kind: 'us_mortgage', amount: -5 } })).status, 400);
  assert.equal((await req('/api/settings', { method: 'POST', body: { usTax: { person: me, senior: true } } })).status, 200);
  assert.equal((await req('/api/data')).body.settings.usTax[me].senior, true);
});

test('you can only change your own US filing settings', async () => {
  const d = (await req('/api/data')).body, myId = (await req('/api/session')).body.user.id;
  const other = d.users.find((u) => u.id !== myId);
  if (other) assert.equal((await req('/api/settings', { method: 'POST', body: { usTax: { person: other.id, status: 'single' } } })).status, 403);
});

test('joint returns: an invitation until the other person accepts, and leaving unlinks both', async () => {
  const me = (await req('/api/session')).body.user.id, mine = cookie;
  await req('/api/users', { method: 'POST', body: { username: 'joint-b', displayName: 'Joint B', password: 'long-enough-pw' } });
  const b = (await req('/api/data')).body.users.find((u) => u.username === 'joint-b').id;
  cookie = ''; await req('/api/login', { method: 'POST', body: { username: 'joint-b', password: 'long-enough-pw' } });
  const theirs = cookie;
  const as = async (c, body) => { cookie = c; const r = await req('/api/settings', { method: 'POST', body: { usTax: body } }); cookie = mine; return r.status; };
  const us = async () => (await req('/api/data')).body.settings.usTax;
  // picking someone doesn't change their settings
  assert.equal(await as(mine, { person: me, spouse: b, children: 3 }), 200);
  assert.equal((await us())[b], undefined);
  // they accept by picking back, and the return takes the inviter's dependents
  assert.equal(await as(theirs, { person: b, spouse: me }), 200);
  let t = await us();
  assert.equal(t[b].spouse, me); assert.equal(t[b].children, 3);
  // a shared number changed by one is changed for both
  assert.equal(await as(theirs, { person: b, children: 4 }), 200);
  assert.equal((await us())[me].children, 4);
  // picking Single (the dropdown also sends spouse: null) leaves the return, and unlinks the other person too
  assert.equal(await as(mine, { person: me, status: 'single', spouse: null }), 200);
  t = await us();
  assert.equal(t[me].status, 'single'); assert.equal(t[me].spouse, undefined);
  assert.equal(t[b].spouse, undefined); assert.equal(t[b].status, undefined);
});
