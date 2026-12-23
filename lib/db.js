'use strict';
// SQLite storage (Node's built-in node:sqlite). One file: DATA_DIR/finance.db

const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
-- kind: expense | income
-- role (expense): spending | giving | tax       role (income): earned | reimbursement | other | transfer
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('expense','income')),
  role TEXT NOT NULL,
  budget REAL,
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  UNIQUE (name, kind)
);
-- amount is always money out for expenses / money in for income (a refund is a negative expense).
-- reimb_from: who pays this back (expense) or who paid you back (income in a reimbursement category).
-- reimb_amount: how much of an expense is being paid back (the rest is your own spending).
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  description TEXT NOT NULL,
  amount REAL NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('expense','income','transfer')),
  category_id INTEGER REFERENCES categories(id),
  note TEXT NOT NULL DEFAULT '',
  account TEXT NOT NULL DEFAULT '',
  reimb_from TEXT,
  reimb_amount REAL,
  reimb_suggested TEXT,
  one_off INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  import_id INTEGER,
  fingerprint TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER, created_at TEXT NOT NULL,
  updated_by INTEGER, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tx_date ON transactions(date);
CREATE INDEX IF NOT EXISTS tx_fp ON transactions(fingerprint);
CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY,
  filename TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  added INTEGER NOT NULL,
  skipped INTEGER NOT NULL,
  by_user INTEGER, at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS csv_mappings (
  signature TEXT PRIMARY KEY,
  mapping TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT NOT NULL
);
`;

const now = () => new Date().toISOString();
// An error the person can act on, sent back with this status instead of a server error.
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

function open(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'finance.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  // this device's own sync state (slot, service sign-in, how far it has read); never synced itself
  db.exec('CREATE TABLE IF NOT EXISTS sync_meta (k TEXT PRIMARY KEY, v TEXT)');
  // business purchases (for a contractor's taxes and expense reports)
  const cols = new Set(db.prepare('PRAGMA table_info(transactions)').all().map((c) => c.name));
  // businesses / entities you claim expenses under (each with the person who files for it)
  db.exec(`CREATE TABLE IF NOT EXISTS biz_entities (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, owner INTEGER REFERENCES users(id) ON DELETE SET NULL, sort INTEGER NOT NULL DEFAULT 0)`);
  addColumn(db, 'users', 'province', 'TEXT');
  // home office and other part-business costs: a share of a whole category (rent, internet…)
  // optional from/to dates, so the share can change (a move to a home with a bigger office, say)
  db.exec(`CREATE TABLE IF NOT EXISTS biz_shares (id INTEGER PRIMARY KEY, entity INTEGER, category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE, pct REAL NOT NULL, line TEXT NOT NULL, from_date TEXT, to_date TEXT)`);
  // personal tax items for a filer and tax year: FHSA/RRSP contributions, moving costs, instalments, where they lived
  // income from before the app's own records (e.g. past years of pay), month by month, for year-over-year comparisons only:
  // it never counts in budgets, tithe or tax, which use real transactions
  db.exec(`CREATE TABLE IF NOT EXISTS income_history (id INTEGER PRIMARY KEY, category_id INTEGER NOT NULL, month TEXT NOT NULL, amount REAL NOT NULL, source TEXT NOT NULL DEFAULT '', updated_by INTEGER, updated_at TEXT)`);
  // a big purchase (a phone, a monitor, a set of pots): roughly how many years it lasts. NULL: decided for you
  // (business equipment counts), 0: not a big purchase
  addColumn(db, 'transactions', 'life_years', 'REAL');
  // bought in another currency: what was paid there, in what, and the rate used (amount is in the budget's currency)
  addColumn(db, 'transactions', 'orig_amount', 'REAL');
  addColumn(db, 'transactions', 'orig_currency', 'TEXT');
  addColumn(db, 'transactions', 'fx_rate', 'REAL');
  // the currency a person's receipts are usually in (null = the budget's own)
  addColumn(db, 'users', 'currency', 'TEXT');
  // your own names for shops ("SDM 210" -> Shoppers Drug Mart), keyed by the importer's vendor key; the bank's text is never changed
  db.exec(`CREATE TABLE IF NOT EXISTS shop_names (key TEXT PRIMARY KEY, name TEXT NOT NULL, updated_by INTEGER, updated_at TEXT)`);
  // price book: what a receipt line at a store is (product), its size in the product's unit, or that it isn't a staple (ignore)
  db.exec(`CREATE TABLE IF NOT EXISTS price_items (store TEXT NOT NULL, item TEXT NOT NULL, product TEXT, unit TEXT, size REAL, ignore INTEGER NOT NULL DEFAULT 0, updated_by INTEGER, updated_at TEXT, PRIMARY KEY (store, item))`);
  db.exec(`CREATE TABLE IF NOT EXISTS tax_items (id INTEGER PRIMARY KEY, person INTEGER, year INTEGER NOT NULL, kind TEXT NOT NULL, amount REAL, date TEXT, province TEXT, km REAL, rate REAL, tx_id INTEGER, doc_id INTEGER, note TEXT NOT NULL DEFAULT '', updated_by INTEGER, updated_at TEXT)`);
  // equipment entered directly (bought before it was tracked here); claim_from = first tax year CCA is claimed on it
  db.exec(`CREATE TABLE IF NOT EXISTS biz_assets (id INTEGER PRIMARY KEY, entity INTEGER, name TEXT NOT NULL, date TEXT NOT NULL, cost REAL NOT NULL, pct REAL NOT NULL DEFAULT 100, cls TEXT NOT NULL, claim_from INTEGER, doc_id INTEGER, note TEXT NOT NULL DEFAULT '', updated_by INTEGER, updated_at TEXT)`);
  // loans (student loans, a car loan...): the balance from the lender's site on a date, its rate and monthly payment,
  // and the words that pick its payments out of bank imports ("NSLSC")
  db.exec(`CREATE TABLE IF NOT EXISTS loans (id INTEGER PRIMARY KEY, name TEXT NOT NULL, balance REAL NOT NULL, as_of TEXT NOT NULL, rate REAL NOT NULL DEFAULT 0,
    floating INTEGER NOT NULL DEFAULT 0, payment REAL NOT NULL DEFAULT 0, match TEXT NOT NULL DEFAULT '', original REAL, note TEXT NOT NULL DEFAULT '', closed INTEGER NOT NULL DEFAULT 0,
    updated_by INTEGER, updated_at TEXT)`);
  // whose loan it is (for their tax return) and whether it's a government student loan (its interest is a tax credit, line 31900)
  addColumn(db, 'loans', 'owner', 'INTEGER');
  addColumn(db, 'loans', 'student', 'INTEGER NOT NULL DEFAULT 0');
  // equipment list: a prepaid service plan (cls 'plan') is claimed over the months it covers
  addColumn(db, 'biz_assets', 'months', 'INTEGER');
  // GST paid on it, and (for things owned before GST registration) its value on the registration date
  addColumn(db, 'biz_assets', 'gst', 'REAL');
  addColumn(db, 'biz_assets', 'reg_value', 'REAL');
  if (!db.prepare('PRAGMA table_info(biz_shares)').all().some((c) => c.name === 'from_date')) {
    // older databases had one share per category (a UNIQUE rule); rebuild without it, keeping the rows
    tx(db, () => {
      db.exec(`CREATE TABLE biz_shares_new (id INTEGER PRIMARY KEY, entity INTEGER, category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE, pct REAL NOT NULL, line TEXT NOT NULL, from_date TEXT, to_date TEXT)`);
      db.exec('INSERT INTO biz_shares_new (id, entity, category_id, pct, line) SELECT id, entity, category_id, pct, line FROM biz_shares');
      db.exec('DROP TABLE biz_shares');
      db.exec('ALTER TABLE biz_shares_new RENAME TO biz_shares');
    });
  }
  // an allowance (e.g. a meal per diem) names the expense category it pays for
  addColumn(db, 'categories', 'covers', 'INTEGER');
  addColumn(db, 'categories', 'entity', 'INTEGER');
  addColumn(db, 'categories', 'business', 'INTEGER NOT NULL DEFAULT 0');
  // imported rows you deleted by hand: the next import of the same bank file skips them instead of bringing them back
  db.exec('CREATE TABLE IF NOT EXISTS deleted_fingerprints (fingerprint TEXT PRIMARY KEY)');
  for (const [c, type] of [['biz', 'TEXT'], ['biz_entity', 'INTEGER'], ['biz_pct', 'REAL'], ['biz_project', 'TEXT'], ['biz_tax', 'REAL'], ['biz_class', 'TEXT'], ['split_of', 'INTEGER']]) if (!cols.has(c)) db.exec(`ALTER TABLE transactions ADD COLUMN ${c} ${type}`);
  return db;
}

function tx(db, fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---------- passwords & sessions ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const key = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(keyHex, 'hex');
  return key.length === want.length && crypto.timingSafeEqual(key, want);
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function createSession(db, userId, days = 30) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(sha(token), userId, Date.now() + days * 864e5);
  return token;
}
function sessionUser(db, token) {
  if (!token) return null;
  return db.prepare(`SELECT u.id, u.username, u.display_name FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha(token), Date.now()) || null;
}
const endSession = (db, token) => token && db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));

// ---------- settings ----------
function getSettings(db) {
  const out = {};
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = JSON.parse(r.value);
  return { tithePct: 0.10, currency: 'CAD', treatPct: 0.10, groceryBudget: null, canadaTax: true, ...out };
}
function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

function audit(db, userId, action, detail) {
  db.prepare('INSERT INTO audit (at, user_id, action, detail) VALUES (?, ?, ?, ?)').run(now(), userId ?? null, action, typeof detail === 'string' ? detail : JSON.stringify(detail));
}

// ---------- categories ----------
function ensureCategory(db, name, kind, role) {
  name = String(name || '').trim();
  if (!name) return null;
  const row = db.prepare('SELECT id FROM categories WHERE name = ? AND kind = ?').get(name, kind);
  if (row) return row.id;
  const sort = (db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 s FROM categories WHERE kind = ?').get(kind)).s;
  return Number(db.prepare('INSERT INTO categories (id, name, kind, role, sort) VALUES (?, ?, ?, ?, ?)').run(newId(db), name, kind, role, sort).lastInsertRowid);
}

// ---------- transactions ----------
function fingerprint(t) {
  const desc = String(t.description).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  return sha(`${t.date}|${Math.round(t.amount * 100)}|${desc}|${t.kind}`).slice(0, 32);
}

// A category must exist and be of the same kind as the transaction (a transfer has none).
function checkCategory(db, kind, categoryId) {
  if (categoryId == null) return;
  const c = db.prepare('SELECT kind FROM categories WHERE id = ?').get(categoryId);
  if (!c) throw bad('That category no longer exists');
  if (c.kind !== kind) throw bad(kind === 'transfer' ? 'A transfer has no category' : `Pick an ${kind} category`);
}

const TX_FIELDS = ['date', 'description', 'amount', 'kind', 'category_id', 'note', 'account', 'reimb_from', 'reimb_amount', 'reimb_suggested', 'biz', 'biz_entity', 'biz_pct', 'biz_project', 'biz_tax', 'biz_class', 'life_years', 'orig_amount', 'orig_currency', 'fx_rate'];

function insertTx(db, t, userId) {
  const stamp = now();
  const fp = t.fingerprint || fingerprint(t);
  checkCategory(db, t.kind, t.category_id ?? null);
  const r = db.prepare(`INSERT INTO transactions (id, date, description, amount, kind, category_id, note, account, reimb_from, reimb_amount, reimb_suggested, source, import_id, fingerprint, created_by, created_at, updated_by, updated_at, biz, biz_pct, biz_project, biz_tax, biz_class, biz_entity, life_years, orig_amount, orig_currency, fx_rate)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    newId(db), t.date, t.description, t.amount, t.kind, t.category_id ?? null, t.note || '', t.account || '', t.reimb_from || null,
    t.reimb_amount ?? null, t.reimb_suggested || null, t.source || 'manual', t.import_id ?? null, fp,
    userId ?? null, stamp, userId ?? null, stamp, t.biz || null, t.biz_pct ?? null, t.biz_project || null, t.biz_tax ?? null, t.biz_class || null, t.biz_entity ?? null, t.life_years ?? null,
    t.orig_amount ?? null, t.orig_currency || null, t.fx_rate ?? null);
  return Number(r.lastInsertRowid);
}

function updateTx(db, id, patch, version, userId) {
  const cur = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  if (!cur) throw bad('Not found', 404);
  if (version != null && cur.version !== version) throw bad('Someone else changed this transaction a moment ago. Reload to see their change.', 409);
  if ('kind' in patch || 'category_id' in patch) checkCategory(db, patch.kind ?? cur.kind, 'category_id' in patch ? patch.category_id : cur.category_id);
  const sets = [], vals = [];
  for (const f of TX_FIELDS) if (f in patch) { sets.push(`${f} = ?`); vals.push(patch[f]); }
  if (!sets.length) return cur;
  sets.push('version = version + 1', 'updated_by = ?', 'updated_at = ?');
  vals.push(userId ?? null, now(), id);
  db.prepare(`UPDATE transactions SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  return db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
}

// Split one bank charge into parts. Each part becomes its own transaction (own category,
// own business settings) and the original keeps what is left, so the total never changes
// and a re-import still recognises the original by its fingerprint.
function splitTx(db, id, parts, version, userId) {
  const cur = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  if (!cur) throw bad('Not found', 404);
  if (cur.split_of) throw bad('This is already a part of a split. Split the original instead.');
  if (version != null && cur.version !== version) throw bad('Someone else changed this transaction a moment ago. Reload to see their change.', 409);
  const cents = (n) => Math.round(n * 100);
  const total = parts.reduce((a, p) => a + cents(p.amount), 0);
  if (cents(cur.amount) <= 0 || total >= cents(cur.amount)) throw bad('The parts must add up to less than the whole charge, so some of it stays on the original');
  const ids = [];
  tx(db, () => {
    parts.forEach((p, i) => {
      const t = { ...cur, note: '', biz: null, biz_entity: null, biz_pct: null, biz_project: null, biz_tax: null, biz_class: null, ...p, date: cur.date, description: cur.description, kind: cur.kind, account: cur.account, reimb_from: null, reimb_amount: null, reimb_suggested: null, source: 'split', import_id: null, fingerprint: `split:${id}:${Date.now()}:${i}` };
      // a purchase abroad: each part keeps the currency and rate, with its share of what was paid there
      if (cur.orig_currency) t.orig_amount = Math.round((t.amount / cur.fx_rate) * 100) / 100;
      const nid = insertTx(db, t, userId);
      db.prepare('UPDATE transactions SET split_of = ? WHERE id = ?').run(id, nid);
      ids.push(nid);
    });
    db.prepare('UPDATE transactions SET amount = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?').run((cents(cur.amount) - total) / 100, userId ?? null, now(), id);
    if (cur.orig_currency) db.prepare('UPDATE transactions SET orig_amount = ? WHERE id = ?').run(Math.round(((cents(cur.amount) - total) / 100 / cur.fx_rate) * 100) / 100, id);
  });
  return ids;
}

// Ids that two synced devices never both pick (docs/hosted.md): time in ms since 2025 times 4096, plus this
// device's slot from the hosted service. A budget that isn't synced has slot 0 and gets null: SQLite numbers
// its rows as it always has.
const ID_EPOCH = Date.UTC(2025, 0, 1);
const idState = new WeakMap();
function newId(db) {
  let st = idState.get(db);
  if (!st) {
    const row = db.prepare("SELECT v FROM sync_meta WHERE k = 'slot'").get();
    const slot = row ? Number(row.v) : 0;
    // carry on after the newest id this device made, even if the clock went back
    let last = 0;
    if (slot) for (const t of SYNC_ID_TABLES) {
      const r = db.prepare(`SELECT MAX(id) m FROM ${t} WHERE id >= 4096 AND id % 4096 = ?`).get(slot);
      if (r?.m) last = Math.max(last, Math.floor(r.m / 4096));
    }
    st = { slot, last };
    idState.set(db, st);
  }
  if (!st.slot) return null;
  st.last = Math.max(Date.now() - ID_EPOCH, st.last + 1);
  return st.last * 4096 + st.slot;
}
const forgetIdState = (db) => idState.delete(db);
const SYNC_ID_TABLES = ['transactions', 'categories', 'imports', 'biz_entities', 'biz_shares', 'income_history', 'tax_items', 'biz_assets', 'loans', 'receipts', 'receipt_items', 'item_buckets', 'documents', 'users'];

// Add a column to an older database if it isn't there yet.
function addColumn(db, table, col, type) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
}

// Delete a transaction. A part hands its money back to the original; an original takes its parts with it.
// An imported row's fingerprint is kept, so importing the same bank file again doesn't bring it back.
function deleteTx(db, id) {
  const cur = db.prepare('SELECT id, amount, split_of, import_id, fingerprint FROM transactions WHERE id = ?').get(id);
  if (!cur) return;
  tx(db, () => {
    if (cur.import_id != null && cur.fingerprint) db.prepare('INSERT OR IGNORE INTO deleted_fingerprints (fingerprint) VALUES (?)').run(cur.fingerprint);
    // tax items linked to this charge or any of its parts keep the amount before the link goes
    db.prepare('UPDATE tax_items SET amount = COALESCE(amount, (SELECT t.amount FROM transactions t WHERE t.id = tax_items.tx_id)), tx_id = NULL WHERE tx_id IN (SELECT id FROM transactions WHERE id = ? OR (split_of = ? AND ? IS NULL))').run(id, id, cur.split_of);
    if (cur.split_of) db.prepare('UPDATE transactions SET amount = ROUND(amount + ?, 2), version = version + 1 WHERE id = ?').run(cur.amount, cur.split_of);
    else db.prepare('DELETE FROM transactions WHERE split_of = ?').run(id);
    db.prepare('DELETE FROM transactions WHERE id = ?').run(id);
  });
}

// Undo an import: every transaction it added goes, by the same rules as deleteTx (all in one step).
// Receipts and documents linked to them stay, unlinked. Returns how many were removed.
// Their fingerprints are not kept, so importing the file again brings the rows back.
function removeImport(db, importId) {
  return tx(db, () => {
    const ids = db.prepare('SELECT id FROM transactions WHERE import_id = ?').all(importId).map((r) => r.id);
    if (!ids.length && !db.prepare('SELECT 1 FROM imports WHERE id = ?').get(importId)) return null;
    const list = `(${ids.map(Number).join(',') || 'NULL'})`;
    db.prepare(`UPDATE tax_items SET amount = COALESCE(amount, (SELECT t.amount FROM transactions t WHERE t.id = tax_items.tx_id)), tx_id = NULL
      WHERE tx_id IN (SELECT id FROM transactions WHERE id IN ${list} OR split_of IN ${list})`).run();
    // a part split off a charge that isn't in this import hands its money back to it
    for (const p of db.prepare(`SELECT amount, split_of FROM transactions WHERE id IN ${list} AND split_of IS NOT NULL AND split_of NOT IN ${list}`).all()) {
      db.prepare('UPDATE transactions SET amount = ROUND(amount + ?, 2), version = version + 1 WHERE id = ?').run(p.amount, p.split_of);
    }
    const parts = db.prepare(`DELETE FROM transactions WHERE split_of IN ${list} AND id NOT IN ${list}`).run().changes;
    const removed = db.prepare(`DELETE FROM transactions WHERE id IN ${list}`).run().changes;
    db.prepare('DELETE FROM imports WHERE id = ?').run(importId);
    return { removed, parts };
  });
}

module.exports = { newId, forgetIdState, SYNC_ID_TABLES, removeImport, addColumn, open, tx, hashPassword, checkPassword, createSession, sessionUser, endSession, getSettings, setSetting, audit, ensureCategory, insertTx, updateTx, fingerprint, now, splitTx, deleteTx, bad };
