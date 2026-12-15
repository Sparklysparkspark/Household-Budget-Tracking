'use strict';
// Kept documents: donation tax receipts, warranties, invoices, tax slips, business contracts.
// Files live in DATA_DIR/documents, named by id; the database holds the details.
const fs = require('node:fs');
const path = require('node:path');
const D = require('./db');

const KINDS = ['donation', 'warranty', 'invoice', 'tax', 'receipt', 'contract', 'other'];
const TYPES = [
  ['pdf', 'application/pdf', (b) => b.subarray(0, 5).toString('latin1') === '%PDF-'],
  ['jpg', 'image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['png', 'image/png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['heic', 'image/heic', (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' && /^(heic|heix|mif1|msf1|hevc)$/.test(b.subarray(8, 12).toString('latin1'))],
];

function init(db, dataDir) {
  db.exec(`CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'other',
    title TEXT NOT NULL DEFAULT '',
    vendor TEXT NOT NULL DEFAULT '',
    date TEXT,
    amount REAL,
    expires TEXT,
    note TEXT NOT NULL DEFAULT '',
    tx_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
    person INTEGER,
    file TEXT, mime TEXT, size INTEGER, original_name TEXT,
    created_by INTEGER, created_at TEXT NOT NULL,
    updated_by INTEGER, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS documents_tx ON documents(tx_id);`);
  if (!db.prepare('PRAGMA table_info(documents)').all().some((c) => c.name === 'person')) db.exec('ALTER TABLE documents ADD COLUMN person INTEGER');
  // which business a contract belongs to
  if (!db.prepare('PRAGMA table_info(documents)').all().some((c) => c.name === 'entity')) db.exec('ALTER TABLE documents ADD COLUMN entity INTEGER');
  const dir = path.join(dataDir, 'documents');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
const money = (v) => { if (v === '' || v == null) return null; const n = Math.round(Number(v) * 100) / 100; if (!Number.isFinite(n)) throw bad('Amount must be a number'); return n; };

function clean(db, b, partial) {
  const d = {};
  if (!partial || 'kind' in b) { d.kind = KINDS.includes(b.kind) ? b.kind : 'other'; }
  if (!partial || 'title' in b) d.title = String(b.title || '').trim().slice(0, 160);
  if (!partial || 'vendor' in b) d.vendor = String(b.vendor || '').trim().slice(0, 120);
  if (!partial || 'date' in b) d.date = day(b.date);
  if (!partial || 'amount' in b) d.amount = money(b.amount);
  if (!partial || 'expires' in b) d.expires = day(b.expires);
  if (!partial || 'note' in b) d.note = String(b.note || '').slice(0, 1000);
  if (!partial || 'person' in b) d.person = b.person ? Number(b.person) : null;
  if (!partial || 'entity' in b) {
    d.entity = b.entity ? Number(b.entity) : null;
    if (d.entity != null && !db.prepare('SELECT 1 FROM biz_entities WHERE id = ?').get(d.entity)) throw bad('That business no longer exists');
  }
  if (!partial || 'tx_id' in b) {
    d.tx_id = b.tx_id == null || b.tx_id === '' ? null : Number(b.tx_id);
    if (d.tx_id != null && !db.prepare('SELECT 1 FROM transactions WHERE id = ?').get(d.tx_id)) throw bad('That transaction no longer exists');
  }
  return d;
}

const COLS = 'id, kind, title, vendor, date, amount, expires, note, tx_id, person, entity, mime, size, original_name, file IS NOT NULL has_file, created_by, created_at, updated_at';
const get = (db, id) => db.prepare(`SELECT ${COLS} FROM documents WHERE id = ?`).get(id);
const list = (db) => db.prepare(`SELECT ${COLS} FROM documents ORDER BY COALESCE(date, substr(created_at, 1, 10)) DESC, id DESC`).all();

/** buf: the file's bytes (or null for a details-only record); meta: its details. */
function create(db, dir, buf, meta, userId) {
  let type = null;
  if (buf && buf.length) {
    type = TYPES.find(([, , test]) => test(buf));
    if (!type) throw bad('Upload a PDF, JPEG, PNG or HEIC file.');
  }
  const d = clean(db, meta, false);
  if (!d.title) d.title = String(meta.original_name || '').replace(/\.[a-z0-9]+$/i, '').slice(0, 160) || 'Document';
  const stamp = D.now();
  const id = D.tx(db, () => {
    const id = Number(db.prepare(`INSERT INTO documents (kind, title, vendor, date, amount, expires, note, tx_id, person, entity, original_name, created_by, created_at, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(d.kind, d.title, d.vendor, d.date, d.amount, d.expires, d.note, d.tx_id, d.person, d.entity,
      meta.original_name ? String(meta.original_name).slice(0, 200) : null, userId, stamp, userId, stamp).lastInsertRowid);
    if (type) {
      const file = `${id}.${type[0]}`;
      fs.writeFileSync(path.join(dir, file), buf, { mode: 0o600 });
      db.prepare('UPDATE documents SET file = ?, mime = ?, size = ? WHERE id = ?').run(file, type[1], buf.length, id);
    }
    return id;
  });
  D.audit(db, userId, 'document add', { id, kind: d.kind });
  return get(db, id);
}

function update(db, id, b, userId) {
  if (!get(db, id)) throw bad('Not found', 404);
  const d = clean(db, b, true);
  const keys = Object.keys(d);
  if (keys.length) db.prepare(`UPDATE documents SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_by = ?, updated_at = ? WHERE id = ?`).run(...keys.map((k) => d[k]), userId, D.now(), id);
  D.audit(db, userId, 'document edit', { id, fields: keys });
  return get(db, id);
}

function remove(db, dir, id, userId) {
  const r = db.prepare('SELECT file FROM documents WHERE id = ?').get(id);
  if (!r) throw bad('Not found', 404);
  db.prepare('DELETE FROM documents WHERE id = ?').run(id);
  for (const t of ['biz_assets', 'tax_items']) { try { db.prepare(`UPDATE ${t} SET doc_id = NULL WHERE doc_id = ?`).run(id); } catch { /* table not there yet */ } }
  if (r.file) fs.rmSync(path.join(dir, path.basename(r.file)), { force: true });
  D.audit(db, userId, 'document delete', { id });
}

function file(db, dir, id) {
  const r = db.prepare('SELECT file, mime, title, original_name FROM documents WHERE id = ?').get(id);
  if (!r || !r.file) return null;
  const f = path.join(dir, path.basename(r.file));
  return fs.existsSync(f) ? { path: f, mime: r.mime, name: r.original_name || `${r.title}.${path.extname(r.file).slice(1)}` } : null;
}

module.exports = { init, create, update, remove, get, list, file, KINDS };
