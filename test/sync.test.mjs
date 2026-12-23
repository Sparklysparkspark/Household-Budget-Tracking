// Two budgets (two computers) and a phone sharing one household through the hosted service, with the
// service's own code running in this process on stand-ins for Cloudflare's database and file storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import worker from '../cloud/src/index.js';
import { D1Shim, R2Shim } from '../cloud/testkit/shims.js';

const require = createRequire(import.meta.url);
const D = require('../lib/db');
const R = require('../lib/receipts');
const DOC = require('../lib/documents');
const SYNC = require('../lib/sync');

const SERVICE = 'https://budget.test';
const env = { DB: new D1Shim(fileURLToPath(new URL('../cloud/schema.sql', import.meta.url))), FILES: new R2Shim(), KEY_WRAP_SECRET: 'test-secret-that-is-long-enough-0123456789', SITE_URL: SERVICE };
// emails are logged when no email service is set up: catch the links in them
const mail = [];
const fetchImpl = async (url, init = {}) => {
  const log = console.log; console.log = (...a) => mail.push(a.join(' '));
  try { return await worker.fetch(new Request(url, init), env); } finally { console.log = log; }
};
const link = (kind) => new RegExp(`/${kind}\\?token=([A-Za-z0-9_-]+)`).exec(mail.filter((m) => m.includes(`/${kind}?`)).at(-1))[1];
const api = async (p, body, token) => { const r = await fetchImpl(SERVICE + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };

function computer(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hb-sync-${name}-`));
  const db = D.open(dir);
  const receiptDir = R.init(db, dir), docDir = DOC.init(db, dir);
  SYNC.init(db);
  const actions = [];
  const eng = SYNC.engine(db, { docDir, receiptDir, fetchImpl, onAction: async (a) => actions.push(a) });
  db.prepare('INSERT INTO users (username, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?)').run(name, name, D.hashPassword('long-enough-pw'), D.now());
  const me = db.prepare('SELECT * FROM users WHERE username = ?').get(name);
  return { dir, db, docDir, receiptDir, eng, me, actions, close: () => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
async function account(email) {
  assert.equal((await api('/v1/signup', { email, password: 'correct horse battery', name: email.split('@')[0] })).status, 200);
  assert.equal((await api('/v1/verify', { token: link('verify') })).status, 200);
}
const txs = (c) => c.db.prepare('SELECT id, description, amount FROM transactions ORDER BY id').all();

test('two computers and a phone share one budget; the service only ever holds locked bytes', async () => {
  const A = computer('alex'), B = computer('sam');
  try {
    // Alex makes a household from their budget
    D.insertTx(A.db, { date: '2026-11-01', description: 'Groceries before sharing', amount: 42, kind: 'expense' }, A.me.id);
    await account('alex@example.com');
    await A.eng.signIn({ service: SERVICE, email: 'alex@example.com', password: 'correct horse battery', deviceName: 'Laptop' });
    const hh = await A.eng.create({ name: 'Home', userId: A.me.id });
    assert.ok(hh.slot >= 1);
    // a new row now gets an id that carries this device's slot
    const id = D.insertTx(A.db, { date: '2026-11-02', description: 'Coffee', amount: 4.5, kind: 'expense' }, A.me.id);
    assert.ok(id > 4096 && id % 4096 === hh.slot);
    const pdf = Buffer.from('%PDF-1.4\n% receipt\n%%EOF\n');
    const doc = DOC.create(A.db, A.docDir, pdf, { kind: 'warranty', title: 'Kettle', date: '2026-11-02' }, A.me.id);
    await A.eng.sync();
    assert.equal(A.eng.info().pending, 0);

    // nothing the service stores is readable
    for (const [k, v] of env.FILES.map) { const s = Buffer.from(v).toString("latin1"); assert.ok(!/Coffee|Kettle|Groceries/.test(s), k); }

    // Sam joins with an invite and gets Alex's whole budget, files included
    const tokA = SYNC.meta(A.db, 'token');
    await account('sam@example.com');
    assert.equal((await api('/v1/invites', { email: 'sam@example.com' }, tokA)).status, 200);
    await B.eng.signIn({ service: SERVICE, email: 'sam@example.com', password: 'correct horse battery', deviceName: 'Desktop' });
    assert.equal((await api('/v1/invites/accept', { token: link('invite') }, SYNC.meta(B.db, 'token'))).status, 200);
    await B.eng.signIn({ service: SERVICE, email: 'sam@example.com', password: 'correct horse battery', deviceName: 'Desktop' });
    await B.eng.join({ me: B.me });
    assert.deepEqual(txs(B).map((t) => t.description), txs(A).map((t) => t.description));
    const docB = B.db.prepare('SELECT file FROM documents WHERE id = ?').get(doc.id ?? doc);
    assert.ok(fs.readFileSync(path.join(B.docDir, docB.file)).equals(pdf));
    // Sam keeps their own sign-in in the shared budget, and it reaches Alex
    assert.ok(B.db.prepare("SELECT 1 FROM users WHERE username = 'sam'").get());
    await A.eng.sync();
    assert.ok(A.db.prepare("SELECT 1 FROM users WHERE username = 'sam'").get());

    // an edit on one computer shows up on the other; working offline at the same time, the later edit wins
    D.updateTx(B.db, id, { amount: 5 }, null, null);
    await B.eng.sync(); await A.eng.sync();
    assert.equal(A.db.prepare('SELECT amount FROM transactions WHERE id = ?').get(id).amount, 5);
    D.updateTx(A.db, id, { note: 'from Alex' }, null, null);
    await new Promise((r) => setTimeout(r, 5));
    D.updateTx(B.db, id, { note: 'from Sam, later' }, null, null);
    await A.eng.sync(); await B.eng.sync(); await A.eng.sync();
    assert.equal(A.db.prepare('SELECT note FROM transactions WHERE id = ?').get(id).note, 'from Sam, later');
    assert.equal(B.db.prepare('SELECT note FROM transactions WHERE id = ?').get(id).note, 'from Sam, later');
    // both add rows offline: no clashes
    const a2 = D.insertTx(A.db, { date: '2026-11-03', description: 'Alex offline', amount: 1, kind: 'expense' }, null);
    const b2 = D.insertTx(B.db, { date: '2026-11-03', description: 'Sam offline', amount: 2, kind: 'expense' }, null);
    assert.notEqual(a2, b2);
    await A.eng.sync(); await B.eng.sync(); await A.eng.sync();
    assert.deepEqual(txs(A), txs(B));
    // a delete travels too
    D.deleteTx(B.db, a2);
    await B.eng.sync(); await A.eng.sync();
    assert.equal(A.db.prepare('SELECT 1 FROM transactions WHERE id = ?').get(a2), undefined);

    // a phone posts a receipt as an action; any open computer acts on it
    const tokB = SYNC.meta(B.db, 'token');
    const key = Buffer.from(SYNC.meta(B.db, 'key'), 'base64');
    const box = SYNC.pack(key, { v: 1, device: 0, kind: 'changes', changes: [], actions: [{ type: 'receipt', id: 123 * 4096 + 9, body: { store: 'Bakery', total: 7 } }] });
    const r = await fetchImpl(`${SERVICE}/v1/entries`, { method: 'POST', headers: { Authorization: `Bearer ${tokB}`, 'X-Kind': 'changes' }, body: box });
    assert.equal(r.status, 200);
    await A.eng.sync(); await B.eng.sync();
    assert.equal(A.actions.length, 1); // any computer that's open saves it (B posted it, so B doesn't see it as new)
    // two computers saving the same phone receipt at once make the very same rows, so syncing doesn't double it
    const phone = { id: 125 * 4096 + 9, from_phone: true, store: 'Market', total: 5, items: [{ name: 'Bread', amount: 2 }, { name: 'Milk', amount: 3 }] };
    R.create(A.db, A.receiptDir, { ...phone }, null); R.create(B.db, B.receiptDir, { ...phone }, null);
    const itemIds = (c) => c.db.prepare('SELECT id FROM receipt_items WHERE receipt_id = ? ORDER BY id').all(phone.id).map((i) => i.id);
    assert.deepEqual(itemIds(A), itemIds(B));
    assert.ok(itemIds(A).every((i) => i % 4096 === 4095));
    await A.eng.sync(); await B.eng.sync(); await A.eng.sync();
    assert.equal(itemIds(A).length, 2);

    // the iPhone's way: the JSON not gzipped, and the photo as a separate locked file named by its hash
    const photo = Buffer.from('fake jpeg bytes');
    const sha = (await import('node:crypto')).createHash('sha256').update(photo).digest('hex');
    assert.equal((await fetchImpl(`${SERVICE}/v1/blobs/${sha}`, { method: 'PUT', headers: { Authorization: `Bearer ${tokB}` }, body: SYNC.seal(key, photo) })).status, 200);
    const plain = Buffer.from(JSON.stringify({ v: 1, device: 0, kind: 'changes', changes: [], actions: [{ type: 'receipt', id: 124 * 4096 + 9, image: sha, body: { store: 'Kiosk', total: 3 } }] }));
    assert.equal((await fetchImpl(`${SERVICE}/v1/entries`, { method: 'POST', headers: { Authorization: `Bearer ${tokB}`, 'X-Kind': 'changes' }, body: SYNC.seal(key, plain) })).status, 200);
    await A.eng.sync();
    assert.equal(A.actions.length, 2);
    assert.equal(A.actions[1].body.store, 'Kiosk');
    assert.ok((await A.eng.blob(A.actions[1].image)).equals(photo));

    // signing out stops syncing; the budget stays on the computer
    await B.eng.signOut();
    assert.equal(B.eng.info().syncing, false);
    assert.ok(txs(B).length > 0);
  } finally { A.close(); B.close(); }
});

test('an existing budget (on a computer or a NAS) adds hosted sync later; a paused plan keeps its changes until paid', async () => {
  const N = computer('nas'), L = computer('laptop');
  Object.assign(env, { PADDLE_API_KEY: 'k', PADDLE_PRICE_ID: 'p' }); // the service takes payments
  try {
    // years of budget already on this machine, then hosted sync added
    for (let i = 1; i <= 5; i++) D.insertTx(N.db, { date: `2026-0${i}-01`, description: `Before hosted ${i}`, amount: i, kind: 'expense' }, N.me.id);
    await account('nas@example.com');
    await N.eng.signIn({ service: SERVICE, email: 'nas@example.com', password: 'correct horse battery', deviceName: 'NAS' });
    await N.eng.create({ name: 'Home', userId: N.me.id });
    await N.eng.sync();
    assert.equal(N.eng.info().billing.state, 'trial');
    assert.equal(N.eng.info().accountUrl, `${SERVICE}/account`);
    // its own copy stays whole: hosted sync is a copy, not a move
    assert.equal(txs(N).length, 5);

    // the trial runs out: reading goes on, this machine's changes wait instead of being lost
    const hid = SYNC.meta(N.db, 'household');
    await env.DB.prepare('UPDATE households SET trial_ends_at = ? WHERE id = ?').bind(Date.now() - 1000, hid).run();
    D.insertTx(N.db, { date: '2026-12-01', description: 'While paused', amount: 7, kind: 'expense' }, N.me.id);
    await N.eng.sync();
    let info = N.eng.info();
    assert.equal(info.billing.state, 'paused');
    assert.equal(info.paused, true);
    assert.equal(info.lastError, null);
    assert.ok(info.pending > 0);

    // paid: the waiting change goes up and reaches a second device
    await env.DB.prepare('UPDATE households SET paid_until = ? WHERE id = ?').bind(Date.now() + 365 * 864e5, hid).run();
    await N.eng.sync();
    info = N.eng.info();
    assert.deepEqual([info.billing.state, info.paused, info.pending], ['paid', false, 0]);
    await L.eng.signIn({ service: SERVICE, email: 'nas@example.com', password: 'correct horse battery', deviceName: 'Laptop' });
    await L.eng.join({ me: L.me });
    assert.deepEqual(txs(L).map((t) => t.description), txs(N).map((t) => t.description));
    assert.ok(txs(L).some((t) => t.description === 'While paused'));
  } finally {
    delete env.PADDLE_API_KEY; delete env.PADDLE_PRICE_ID;
    N.close(); L.close();
  }
});
