'use strict';
// Hosted sync (docs/hosted.md): this budget records its own changes, encrypts them with the household key and
// posts them to the hosted service; it reads the other devices' changes back and applies them. The service only
// stores locked bytes. Everything here is off until the person signs in to the service in Settings.
const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const D = require('./db');
const FILES = require('./files');

// Tables that sync, with their keys. Everything else (sign-ins, paired phones, the audit list, this device's own
// sync state) stays on this machine.
const TABLES = {
  users: ['id'], categories: ['id'], transactions: ['id'], imports: ['id'], csv_mappings: ['signature'], settings: ['key'],
  biz_entities: ['id'], biz_shares: ['id'], income_history: ['id'], shop_names: ['key'], price_items: ['store', 'item'],
  tax_items: ['id'], biz_assets: ['id'], loans: ['id'], deleted_fingerprints: ['fingerprint'], receipts: ['id'],
  receipt_items: ['id'], item_buckets: ['id'], item_rules: ['key'], documents: ['id'],
};
// settings that describe this machine, not the budget
// The hosted service the apps use unless another is typed under "Use a different service".
const DEFAULT_SERVICE = 'https://householdbudget.app';
const LOCAL_SETTINGS = ['reachedAt', 'fxRates'];
// rows that point at a file on disk: the file travels as an encrypted blob named by the SHA-256 of its bytes
const FILE_COLS = { documents: 'file', receipts: 'image' };
const EPOCH = Date.UTC(2025, 0, 1);

// ---------- this device's sync state ----------
const meta = (db, k) => db.prepare('SELECT v FROM sync_meta WHERE k = ?').get(k)?.v ?? null;
const setMeta = (db, k, v) => (v == null ? db.prepare('DELETE FROM sync_meta WHERE k = ?').run(k)
  : db.prepare('INSERT INTO sync_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v)));

function init(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS sync_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, pk TEXT NOT NULL, row TEXT, ts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sync_rowver (tbl TEXT NOT NULL, pk TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (tbl, pk));
    CREATE TABLE IF NOT EXISTS sync_blobs (sha TEXT PRIMARY KEY);`);
  D.addColumn(db, 'users', 'cloud_account', 'TEXT'); // which hosted-service account is this person
  if (meta(db, 'slot')) installTriggers(db); else dropTriggers(db);
}

// ---------- change log: triggers write every change to a synced table into sync_changes ----------
const cols = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
// the change's time: ms since 2025 times 4096 plus the slot, so two devices never tie
const TS_SQL = `(CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) - ${EPOCH}) * 4096 + COALESCE((SELECT CAST(v AS INTEGER) FROM sync_meta WHERE k = 'slot'), 0)`;

function dropTriggers(db) {
  for (const r of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'sync\\_%' ESCAPE '\\'").all()) db.exec(`DROP TRIGGER IF EXISTS "${r.name}"`);
}
function installTriggers(db) {
  dropTriggers(db);
  for (const [t, keys] of Object.entries(TABLES)) {
    const c = cols(db, t);
    if (!c.length) continue;
    const row = (ref) => `json_object(${c.map((x) => `'${x}', ${ref}.${x}`).join(', ')})`;
    const pk = (ref) => `json_array(${keys.map((k) => `${ref}.${k}`).join(', ')})`;
    const skip = (ref) => (t === 'settings' ? ` AND ${ref}.key NOT IN (${LOCAL_SETTINGS.map((k) => `'${k}'`).join(', ')})` : '');
    const when = (ref) => `WHEN NOT EXISTS (SELECT 1 FROM sync_meta WHERE k = 'applying')${skip(ref)}`;
    const body = (ref, data) => `BEGIN
      INSERT INTO sync_changes (tbl, pk, row, ts) VALUES ('${t}', ${pk(ref)}, ${data}, ${TS_SQL});
      INSERT INTO sync_rowver (tbl, pk, ts) VALUES ('${t}', ${pk(ref)}, ${TS_SQL}) ON CONFLICT(tbl, pk) DO UPDATE SET ts = excluded.ts;
    END`;
    db.exec(`CREATE TRIGGER sync_${t}_ins AFTER INSERT ON ${t} ${when('NEW')} ${body('NEW', row('NEW'))}`);
    db.exec(`CREATE TRIGGER sync_${t}_upd AFTER UPDATE ON ${t} ${when('NEW')} ${body('NEW', row('NEW'))}`);
    db.exec(`CREATE TRIGGER sync_${t}_del AFTER DELETE ON ${t} ${when('OLD')} ${body('OLD', 'NULL')}`);
  }
}

// ---------- encryption: AES-256-GCM, byte 0 = format 1, then a 12-byte nonce, then ciphertext + 16-byte tag ----------
function seal(key, plain) {
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
  return Buffer.concat([Buffer.from([1]), nonce, c.update(plain), c.final(), c.getAuthTag()]);
}
function open(key, box) {
  if (box.length < 29 || box[0] !== 1) throw new Error('Unknown format');
  const d = crypto.createDecipheriv('aes-256-gcm', key, box.subarray(1, 13));
  d.setAuthTag(box.subarray(box.length - 16));
  return Buffer.concat([d.update(box.subarray(13, box.length - 16)), d.final()]);
}
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const pack = (key, obj) => seal(key, zlib.gzipSync(Buffer.from(JSON.stringify(obj))));
// computers gzip entries; phones may send the JSON as it is (iOS has no gzip built in)
const unpack = (key, box) => { const p = open(key, box); return JSON.parse((p[0] === 0x1f && p[1] === 0x8b ? zlib.gunzipSync(p) : p).toString('utf8')); };

// ---------- the service ----------
function client(db, fetchImpl = fetch) {
  const base = () => (meta(db, 'service') || '').replace(/\/+$/, '');
  return async (p, { method = 'GET', json, body, headers = {}, raw = false } = {}) => {
    if (!base()) throw D.bad('Not signed in to the hosted service');
    const token = meta(db, 'token');
    const res = await fetchImpl(base() + p, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: json ? JSON.stringify(json) : body,
      signal: AbortSignal.timeout(60000),
    });
    if (raw && res.ok) return Buffer.from(await res.arrayBuffer());
    const j = await res.json().catch(() => ({}));
    // the service ended this sign-in (a password reset signs out every device): sign in again to carry on
    if (res.status === 401 && p !== '/v1/login') setMeta(db, 'token', null);
    if (!res.ok) throw Object.assign(D.bad(j.error || `The hosted service answered ${res.status}`, res.status < 500 ? 400 : 502), { remote: res.status }); // never 401: that would sign the person out of this budget
    return j;
  };
}

// ---------- applying changes from other devices ----------
function upsert(db, t, row) {
  const have = new Set(cols(db, t));
  const c = Object.keys(row).filter((k) => have.has(k));
  const keys = TABLES[t];
  const sets = c.filter((k) => !keys.includes(k)).map((k) => `${k} = excluded.${k}`);
  db.prepare(`INSERT INTO ${t} (${c.join(', ')}) VALUES (${c.map(() => '?').join(', ')}) ON CONFLICT(${keys.join(', ')}) ${sets.length ? `DO UPDATE SET ${sets.join(', ')}` : 'DO NOTHING'}`)
    .run(...c.map((k) => row[k]));
}
function remove(db, t, pk) {
  const keys = TABLES[t];
  db.prepare(`DELETE FROM ${t} WHERE ${keys.map((k) => `${k} = ?`).join(' AND ')}`).run(...pk);
}

/**
 * Apply other devices' changes: the later change to a row wins (each change carries its time). Foreign keys are
 * off while applying: the other device kept them, and its cascades arrive as changes of their own.
 * Returns the rows that point at files, so the caller can fetch any it doesn't have.
 */
function apply(db, changes) {
  const sorted = [...changes].filter((c) => TABLES[c.t]).sort((a, b) => a.ts - b.ts);
  const files = [];
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    D.tx(db, () => {
      setMeta(db, 'applying', 1);
      const ver = db.prepare('SELECT ts FROM sync_rowver WHERE tbl = ? AND pk = ?');
      const setVer = db.prepare('INSERT INTO sync_rowver (tbl, pk, ts) VALUES (?, ?, ?) ON CONFLICT(tbl, pk) DO UPDATE SET ts = excluded.ts');
      for (const c of sorted) {
        const pkJson = JSON.stringify(c.k);
        const mine = ver.get(c.t, pkJson);
        if (mine && mine.ts >= c.ts) continue; // this device changed it later
        try {
          if (c.d == null) remove(db, c.t, c.k); else { upsert(db, c.t, c.d); if (FILE_COLS[c.t] && c.d[FILE_COLS[c.t]]) files.push({ t: c.t, row: c.d }); }
          setVer.run(c.t, pkJson, c.ts);
        } catch (e) {
          // e.g. two devices each added a business with the same name: keep going, say so in the log
          console.warn(`sync: skipped a change to ${c.t} ${pkJson}: ${e.message}`);
        }
      }
      setMeta(db, 'applying', null);
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  return files;
}

// ---------- the sync engine ----------
function engine(db, { docDir, receiptDir, dirs, fetchImpl, onAction, log = () => {} } = {}) {
  // dirs(): the folders as they are now (they can be changed in Settings while the app runs)
  const cur = () => (dirs ? dirs() : { docDir, receiptDir });
  const call = client(db, fetchImpl);
  const keyOf = () => { const k = meta(db, 'key'); if (!k) throw D.bad('This device has no household key yet'); return Buffer.from(k, 'base64'); };
  const dirOf = (t) => (t === 'documents' ? cur().docDir : cur().receiptDir);
  const fileOf = (t, row) => row && row[FILE_COLS[t]] ? path.join(dirOf(t), path.basename(row[FILE_COLS[t]])) : null;
  const status = { lastSync: null, lastError: null, busy: false, paused: false };
  const billing = () => { try { return JSON.parse(meta(db, 'billing') || 'null'); } catch { return null; } };

  async function uploadFile(t, row) {
    const p = fileOf(t, row);
    if (!p || !fs.existsSync(p)) return null;
    const bytes = fs.readFileSync(p);
    const sha = sha256(bytes);
    if (!db.prepare('SELECT 1 FROM sync_blobs WHERE sha = ?').get(sha)) {
      await call(`/v1/blobs/${sha}`, { method: 'PUT', body: seal(keyOf(), bytes), headers: { 'Content-Type': 'application/octet-stream' } });
      db.prepare('INSERT OR IGNORE INTO sync_blobs (sha) VALUES (?)').run(sha);
    }
    return sha;
  }
  async function fetchFiles(list, shas) {
    for (const { t, row } of list) {
      const p = fileOf(t, row), sha = shas?.[`${t}:${row.id}`];
      if (!p || !sha || fs.existsSync(p)) continue;
      try {
        const bytes = open(keyOf(), await call(`/v1/blobs/${sha}`, { raw: true }));
        if (sha256(bytes) !== sha) throw new Error('the file changed on the way');
        fs.writeFileSync(p, bytes, { mode: 0o600 });
        db.prepare('INSERT OR IGNORE INTO sync_blobs (sha) VALUES (?)').run(sha);
      } catch (e) { log(`sync: couldn't fetch the file for ${t} ${row.id}: ${e.message}`); }
    }
  }

  /** Send this device's changes, newest version of each row only. */
  async function push() {
    const rows = db.prepare('SELECT * FROM sync_changes ORDER BY seq LIMIT 2000').all();
    if (!rows.length) return 0;
    const last = new Map();
    for (const r of rows) last.set(`${r.tbl}|${r.pk}`, r);
    const changes = [], files = {};
    for (const r of last.values()) {
      const d = r.row == null ? null : JSON.parse(r.row);
      changes.push({ t: r.tbl, k: JSON.parse(r.pk), ts: r.ts, d });
      if (d && FILE_COLS[r.tbl]) { const sha = await uploadFile(r.tbl, d); if (sha) files[`${r.tbl}:${d.id}`] = sha; }
    }
    await call('/v1/entries', { method: 'POST', body: pack(keyOf(), { v: 1, device: Number(meta(db, 'device')), kind: 'changes', changes, files }), headers: { 'X-Kind': 'changes', 'Content-Type': 'application/octet-stream' } });
    db.prepare('DELETE FROM sync_changes WHERE seq <= ?').run(rows.at(-1).seq);
    return changes.length;
  }

  /** Read and apply everything other devices posted since last time. */
  async function pull() {
    let after = Number(meta(db, 'seq') || 0), n = 0;
    const me = Number(meta(db, 'device'));
    for (let first = true; ; first = false) {
      const page = await call(`/v1/entries?after=${after}&limit=200`);
      // the household's hosted plan rides along with every sync (absent when the service has no payments)
      if (first) setMeta(db, 'billing', page.billing ? JSON.stringify(page.billing) : null);
      if (!page.entries.length) break;
      for (const e of page.entries) {
        if (e.device !== me && e.kind === 'changes') {
          const body = unpack(keyOf(), await call(`/v1/entries/${e.seq}`, { raw: true }));
          const list = apply(db, body.changes || []);
          await fetchFiles(list, body.files);
          for (const a of body.actions || []) if (onAction) { // any computer: a receipt saved twice makes the same rows
            try { await onAction(a, body); } catch (x) { log(`sync: a phone's ${a.type} couldn't be saved: ${x.message}`); }
          }
          n += (body.changes || []).length;
        }
        after = e.seq;
        setMeta(db, 'seq', after);
      }
    }
    return n;
  }

  // one sync at a time; asking while one runs waits for it and then runs again, so nothing just changed is missed
  let queue = Promise.resolve();
  function sync() {
    queue = queue.then(async () => {
      if (!meta(db, 'slot') || !meta(db, 'token')) return;
      status.busy = true;
      try {
        await pull();
        // paused (the household's plan): keep this computer's changes and send them once it's paid; reading goes on
        let paused = billing()?.state === 'paused';
        if (!paused) {
          try { await push(); } catch (e) { if (e.remote !== 402) throw e; paused = true; }
          await pull();
        }
        status.paused = paused; status.lastSync = new Date().toISOString(); status.lastError = null;
      } catch (e) { status.lastError = e.message; log(`sync: ${e.message}`); }
      finally { status.busy = false; }
    });
    return queue;
  }

  /** Everything synced, as one snapshot entry (when a household is made, so other devices can start from it). */
  async function snapshot() {
    const tables = {}, files = {};
    for (const t of Object.keys(TABLES)) {
      let rows = db.prepare(`SELECT * FROM ${t}`).all();
      if (t === 'settings') rows = rows.filter((r) => !LOCAL_SETTINGS.includes(r.key));
      tables[t] = rows;
      if (FILE_COLS[t]) for (const r of rows) { const sha = await uploadFile(t, r); if (sha) files[`${t}:${r.id}`] = sha; }
    }
    const res = await call('/v1/entries', { method: 'POST', body: pack(keyOf(), { v: 1, device: Number(meta(db, 'device')), kind: 'snapshot', tables, files }), headers: { 'X-Kind': 'snapshot', 'Content-Type': 'application/octet-stream' } });
    // what's in the snapshot doesn't need sending again as changes
    db.prepare('DELETE FROM sync_changes').run();
    setMeta(db, 'seq', res.seq);
    return res.seq;
  }

  /** Replace this budget with the household's latest snapshot and the changes after it (joining a household). */
  async function adopt() {
    const oldFiles = FILES.known(db); // the only files that may go: the budget's own, not others in a chosen folder
    const page = await call('/v1/entries?after=0&limit=1');
    if (!page.snapshot) throw D.bad("That household's first computer hasn't finished uploading its budget yet. Try again in a minute.");
    const body = unpack(keyOf(), await call(`/v1/entries/${page.snapshot}`, { raw: true }));
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      D.tx(db, () => {
        setMeta(db, 'applying', 1);
        db.exec('DELETE FROM sessions; DELETE FROM sync_changes; DELETE FROM sync_rowver;');
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'devices'").get()) db.exec('DELETE FROM devices'); // paired phones
        for (const t of Object.keys(TABLES)) {
          if (t === 'settings') db.prepare(`DELETE FROM settings WHERE key NOT IN (${LOCAL_SETTINGS.map(() => '?').join(', ')})`).run(...LOCAL_SETTINGS);
          else db.exec(`DELETE FROM ${t}`);
          for (const row of body.tables?.[t] || []) upsert(db, t, row);
        }
        setMeta(db, 'applying', null);
      });
    } finally { db.exec('PRAGMA foreign_keys = ON'); }
    for (const k of Object.keys(oldFiles)) for (const f of oldFiles[k]) fs.rmSync(path.join(k === 'documents' ? cur().docDir : cur().receiptDir, f), { force: true });
    await fetchFiles(Object.keys(FILE_COLS).flatMap((t) => (body.tables?.[t] || []).map((row) => ({ t, row }))), body.files);
    setMeta(db, 'seq', page.snapshot);
    await pull();
  }

  /** A file another device uploaded (a phone's receipt photo), checked against its name. */
  async function blob(sha) {
    const bytes = open(keyOf(), await call(`/v1/blobs/${sha}`, { raw: true }));
    if (sha256(bytes) !== sha) throw new Error('the file changed on the way');
    return bytes;
  }

  // ---------- the account ----------
  const remember = (r, service) => {
    setMeta(db, 'service', service); setMeta(db, 'token', r.token); setMeta(db, 'device', r.device.id);
    setMeta(db, 'account', r.account.id); setMeta(db, 'email', r.account.email);
    setMeta(db, 'household', r.household?.id ?? null); setMeta(db, 'householdName', r.household?.name ?? null);
    setMeta(db, 'mode', r.mode ?? null);
    if (r.key) setMeta(db, 'key', r.key);
  };
  const serviceOf = (given) => {
    const s = String(given || meta(db, 'service') || DEFAULT_SERVICE).trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^/\s]+$/.test(s)) throw D.bad(s ? 'The service address starts with https://' : 'Type the address of the service to use.');
    return s;
  };
  /** Make an account on the service. It sends a link to confirm the email before it can be used. */
  async function signUp({ service, email, password, name }) {
    service = serviceOf(service);
    setMeta(db, 'service', service); setMeta(db, 'token', null);
    return call('/v1/signup', { method: 'POST', json: { email, password, name } });
  }
  /** Sign in to the hosted service. Nothing syncs until a household is made or joined. */
  async function signIn({ service, email, password, deviceName }) {
    service = serviceOf(service);
    setMeta(db, 'service', service.replace(/\/+$/, ''));
    setMeta(db, 'token', null);
    const r = await call('/v1/login', { method: 'POST', json: { email, password, device: { name: String(deviceName || 'Computer').slice(0, 60), kind: 'desktop' } } });
    remember(r, service.replace(/\/+$/, ''));
    return r;
  }
  // the person signed in here is this account's person in the budget
  const claimPerson = (userId) => db.prepare('UPDATE users SET cloud_account = ? WHERE id = ?').run(meta(db, 'account'), userId);
  const start = (slot, main) => {
    setMeta(db, 'slot', slot); setMeta(db, 'main', main ? 1 : null);
    D.forgetIdState(db); installTriggers(db);
  };
  /** Make a household from this budget: it becomes the copy everyone else starts from. */
  async function create({ name, userId }) {
    if (meta(db, 'slot')) throw D.bad('This budget is already shared');
    const key = crypto.randomBytes(32).toString('base64');
    const r = await call('/v1/households', { method: 'POST', json: { name: String(name || 'Our budget').slice(0, 80), mode: 'recoverable', key } });
    setMeta(db, 'key', key); setMeta(db, 'household', r.household.id); setMeta(db, 'householdName', r.household.name); setMeta(db, 'mode', 'recoverable');
    start(r.household.slot, true);
    claimPerson(userId);
    await snapshot();
    return r.household;
  }
  /**
   * Join the household this account belongs to: this budget is replaced by the household's (the caller makes a
   * backup first). The person signed in here keeps their username and password in the shared budget.
   */
  async function join({ me }) {
    if (meta(db, 'slot')) throw D.bad('This budget is already shared');
    const info = await call('/v1/me');
    if (!info.household) throw D.bad("This account isn't in a household yet. Accept the invite email first, or make a household here.");
    if (!meta(db, 'key')) throw D.bad("This household keeps its key on its devices only (Private). Approving a new device isn't in this version yet.");
    setMeta(db, 'household', info.household.id); setMeta(db, 'householdName', info.household.name);
    await adopt();
    start(info.device.slot, false);
    const acct = meta(db, 'account');
    const mine = db.prepare('SELECT id FROM users WHERE cloud_account = ?').get(acct);
    // the household may already have this person (added before they joined): same username, same person.
    // They keep the password they just signed in with here.
    const named = !mine && db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(me.username);
    if (mine) claimPerson(mine.id);
    else if (named) { claimPerson(named.id); db.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').run(me.pw_hash, named.id); }
    else db.prepare('INSERT INTO users (id, username, display_name, pw_hash, created_at, cloud_account) VALUES (?, ?, ?, ?, ?, ?)')
      .run(D.newId(db), me.username, me.display_name, me.pw_hash, D.now(), acct);
    await sync();
    return info.household;
  }
  /** Stop syncing on this computer. The budget stays here as it is. */
  async function signOut() {
    try { if (meta(db, 'token')) await call('/v1/logout', { method: 'POST', json: {} }); } catch { /* signed out here either way */ }
    for (const k of ['token', 'slot', 'key', 'device', 'seq', 'household', 'householdName', 'main', 'mode', 'account', 'email', 'billing']) setMeta(db, k, null);
    dropTriggers(db); D.forgetIdState(db);
    db.exec('DELETE FROM sync_changes; DELETE FROM sync_rowver; DELETE FROM sync_blobs;');
  }
  const info = () => ({
    service: meta(db, 'service'), email: meta(db, 'email'), signedIn: !!meta(db, 'token'),
    household: meta(db, 'household') ? { id: meta(db, 'household'), name: meta(db, 'householdName') } : null,
    syncing: !!meta(db, 'slot'), needsSignIn: !!meta(db, 'slot') && !meta(db, 'token'), mode: meta(db, 'mode'), defaultService: DEFAULT_SERVICE,
    pending: db.prepare('SELECT COUNT(*) n FROM sync_changes').get().n, ...status,
    billing: billing(), accountUrl: meta(db, 'service') ? `${String(meta(db, 'service')).replace(/\/+$/, '')}/account` : null,
  });

  /**
   * Whether this is the account's current password (it may have been reset by email on another device). Returns the
   * account id it belongs to, or null. The short sign-in it takes is ended at once.
   */
  async function passwordAccount(email, password) {
    const base = meta(db, 'service'); if (!base) return null;
    const f = fetchImpl || fetch;
    try {
      const res = await f(`${base}/v1/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, device: { name: 'Password check', kind: 'desktop' } }) });
      if (!res.ok) return null;
      const j = await res.json();
      await f(`${base}/v1/logout`, { method: 'POST', headers: { Authorization: `Bearer ${j.token}`, 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
      return j.account?.id != null ? String(j.account.id) : null;
    } catch { return null; }
  }

  /**
   * Sign in again after the service ended this computer's sign-in (a password reset, or removed on the website).
   * The computer comes back as a new device with a new slot, so its new rows can't clash with whoever gets the old
   * one. Returns the account id, or null when the password isn't the account's.
   */
  async function reconnect(password, deviceName) {
    const email = meta(db, 'email'), slot = meta(db, 'slot');
    if (!email || !slot) return null;
    let r;
    try { r = await signIn({ email, password, deviceName }); } catch { return null; }
    if (!r.device?.slot) return null;
    setMeta(db, 'slot', r.device.slot); D.forgetIdState(db); installTriggers(db);
    sync();
    return String(r.account.id);
  }

  return { push, pull, sync, snapshot, adopt, blob, signUp, signIn, passwordAccount, reconnect, create, join, signOut, info, status, call };
}

module.exports = { DEFAULT_SERVICE, init, installTriggers, dropTriggers, engine, apply, seal, open, pack, unpack, sha256, meta, setMeta, TABLES, LOCAL_SETTINGS };
