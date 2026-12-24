'use strict';
// Household Finance server. Runs on the NAS (or any computer) and serves the
// app to browsers on your Tailscale network. Data: DATA_DIR/finance.db

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const QR = require('qrcode');
const D = require('./lib/db');
const I = require('./lib/importers');
const R = require('./lib/receipts');
const DOC = require('./lib/documents');
const FX = require('./lib/fx');
const EXPORT = require('./lib/export');
const SYNC = require('./lib/sync');
const FILES = require('./lib/files');
const PROVINCE_CODES = ['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'];
// US states and DC, for US tax help (no codes in common with the provinces)
const STATE_CODES = ['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY'];
const REGION_CODES = [...PROVINCE_CODES, ...STATE_CODES];
const { bad } = D;

const PORT = +process.env.PORT || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ROOT = __dirname;
const db = D.open(DATA_DIR);
// e.g. "1.1.0 · 2026-12-14 · 0927e89" (build date and code version are filled in by the GitHub build)
const VERSION = [require('./package.json').version, (process.env.BUILD_DATE || '').slice(0, 10), (process.env.BUILD_SHA || '').slice(0, 7)].filter(Boolean).join(' · ');
R.init(db, DATA_DIR); DOC.init(db, DATA_DIR);
// receipt photos and documents: in the data folder, or a folder chosen in Settings (kept on this computer only)
let RECEIPT_DIR, DOC_DIR;
const filesBase = () => SYNC.meta(db, 'filesDir') || DATA_DIR;
function useFiles() { const d = FILES.dirsOf(filesBase()); for (const x of Object.values(d)) fs.mkdirSync(x, { recursive: true }); RECEIPT_DIR = d.receipts; DOC_DIR = d.documents; }

// Hosted sync (lib/sync.js): off until someone signs in to the service in Settings. Any computer that's open saves
// receipts that phones send through the service.
SYNC.init(db);
useFiles();
const sync = SYNC.engine(db, {
  dirs: () => ({ docDir: DOC_DIR, receiptDir: RECEIPT_DIR }), log: (m) => console.log(m),
  onAction: async (a) => {
    if (a.type !== 'receipt' || !a.body || !Number.isSafeInteger(a.id)) return;
    if (db.prepare('SELECT 1 FROM receipts WHERE id = ?').get(a.id)) return; // already saved
    const b = { ...a.body, id: a.id, from_phone: true };
    if (a.image) b.image = (await sync.blob(a.image)).toString('base64');
    await convertReceipt(b);
    const who = a.account ? db.prepare('SELECT id FROM users WHERE cloud_account = ?').get(String(a.account))?.id ?? null : null;
    R.create(db, RECEIPT_DIR, b, who);
  },
});
let syncTimer = null;
// soon after a change here, and every 30 seconds anyway
const kickSync = () => { if (!SYNC.meta(db, 'slot')) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => sync.sync(), 2000); };
setInterval(() => sync.sync(), 30000).unref();

// First-run code: needed to create the first account, shown in the app's logs.
let setupCode = null;
// First run: only someone with the setup code (printed in the logs; the desktop app fills it in) may set up the budget.
function checkSetupCode(b, ip) {
  if (!setupCode) throw bad('Setup is already done.', 403);
  if (throttled(`ip:${ip}`)) throw bad('Too many tries. Wait 15 minutes.', 429);
  const given = String(b.setupCode || '').trim().toUpperCase();
  if (given.length !== setupCode.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(setupCode))) { noteFail(`ip:${ip}`); throw bad('Setup code is wrong. It is printed in the app\'s logs.', 403); }
}

function refreshSetupCode() {
  const users = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  if (users === 0 && !setupCode) {
    setupCode = crypto.randomBytes(4).toString('hex').toUpperCase();
    console.log(`\n  No accounts yet. Open the app and use this setup code to create the first one: ${setupCode}\n`);
  }
  if (users > 0) setupCode = null;
}
refreshSetupCode();

// Running inside the desktop app: its own window may be handed the setup code, since only this computer can ask.
const DESKTOP = process.env.HF_DESKTOP === '1';
// Hooks the desktop app sets: it lets phones in (listens on the network) only while one is paired or being paired.
const hooks = { pairingOpened: async () => {}, devicesChanged: () => {}, port: null };

// ---------- phone pairing ----------
// A phone scans a QR code holding this computer's addresses and a 6-digit code that works once, for 5 minutes,
// and gets its own long-lived sign-in in return (listed under Settings > Phones, removable there).
db.exec(`CREATE TABLE IF NOT EXISTS devices (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_seen TEXT)`);
const PAIR_MS = 5 * 60e3;
let pairing = null; // { code, userId, expires, wrong }
const tokenHash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const isLoopback = (h) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?$/i.test(h || '');
// Where a phone might reach this server: the address the page was opened at (unless it's this computer only),
// any set in PAIR_ADDRESSES, the computer's own network addresses (home network first, then Tailscale), then
// the other ways people have reached it. Its own addresses come before the remembered ones, so old remembered
// addresses can't push them out of the 8.
function pairAddresses(req) {
  const out = [];
  const add = (a) => { if (a && !out.includes(a)) out.push(a); };
  const host = String(req.headers.host || '').toLowerCase();
  if (!isLoopback(host) && ADDRESS_RE.test(host)) add(host);
  for (const a of (process.env.PAIR_ADDRESSES || '').split(',')) add(a.trim());
  if (!fs.existsSync('/.dockerenv')) { // in a container its own addresses mean nothing to a phone
    const port = hooks.port || server.address()?.port;
    const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')).map((i) => i.address);
    const tailscale = (ip) => { const [a, b] = ip.split('.').map(Number); return a === 100 && b >= 64 && b <= 127; };
    for (const ip of [...ips.filter((i) => !tailscale(i)), ...ips.filter(tailscale)]) add(`${ip}:${port}`);
  }
  for (const a of reachedAt) add(a); // the other ways people have reached it (home network, Tailscale)
  return out.slice(0, 8);
}
// Every address this server has been reached at by someone signed in (the home network's IP, a Tailscale
// name…), newest first. In a container the server can't see its own addresses, so this is how the phone apps
// learn the other ways to reach it, and switch between home and Tailscale on their own.
const ADDRESS_RE = /^(\[[0-9a-f:]+\]|[a-z0-9.-]{1,253})(:\d{1,5})?$/i;
let reachedAt = D.getSettings(db).reachedAt || [];
function noteAddress(req) {
  const h = String(req.headers.host || '').toLowerCase();
  if (!h || isLoopback(h) || !ADDRESS_RE.test(h) || reachedAt[0] === h) return;
  const known = reachedAt.includes(h);
  reachedAt = [h, ...reachedAt.filter((a) => a !== h)].slice(0, 8);
  // saved only when a new address joins the list: two phones taking turns just reorder it in memory
  if (!known) D.setSetting(db, 'reachedAt', reachedAt);
}
// a phone whose sign-in is gone (password changed, signed out) can't come back, so it leaves the Phones list
function forgetSignedOutPhones() {
  if (db.prepare('DELETE FROM devices WHERE token_hash NOT IN (SELECT token_hash FROM sessions)').run().changes) hooks.devicesChanged();
}
const seen = new Map();
function noteDeviceSeen(token) {
  if (!token) return;
  const h = tokenHash(token), t = Date.now();
  if (t - (seen.get(h) || 0) < 60e3) return;
  seen.set(h, t);
  db.prepare('UPDATE devices SET last_seen = ? WHERE token_hash = ?').run(D.now(), h);
}

// ---------- helpers ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const SEC_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

function send(res, status, body, type = 'application/json', extra = {}) {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SEC_HEADERS, ...extra });
  res.end(data);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(bad('Too large', 413)); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const json = async (req, limit = 2e6) => { const b = await readBody(req, limit); try { return JSON.parse(b.toString('utf8') || '{}'); } catch { throw bad('Bad JSON'); } };
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const isHttps = (req) => req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
const sessionCookie = (req, token, maxAge) => `hf_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;

// Login throttling: 8 failures per 15 minutes per address and per username.
const fails = new Map();
function throttled(key) { const f = fails.get(key); return f && f.n >= 8 && Date.now() - f.t < 15 * 60e3; }
function noteFail(key) { const f = fails.get(key); if (!f || Date.now() - f.t > 15 * 60e3) fails.set(key, { n: 1, t: Date.now() }); else f.n++; }

// A loan as typed in: a name, the balance owing on a date (from the lender's site), the yearly rate and monthly payment.
function cleanLoan(b) {
  const num = (v, lo, hi, what) => { const n = Number(v); if (v === '' || v == null || !Number.isFinite(n) || n < lo || n > hi) throw bad(`${what} doesn't look right`); return Math.round(n * 1e4) / 1e4; };
  const name = String(b.name || '').trim().slice(0, 80);
  if (!name) throw bad('Give the loan a name');
  const as_of = String(b.as_of || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(as_of)) throw bad('Which date is that balance from?');
  return {
    name, as_of,
    balance: num(b.balance, 0, 1e8, 'Balance'),
    rate: num(b.rate ?? 0, 0, 60, 'Interest rate'),
    floating: b.floating ? 1 : 0,
    payment: num(b.payment ?? 0, 0, 1e7, 'Monthly payment'),
    match: String(b.match || '').trim().slice(0, 120),
    original: b.original === '' || b.original == null ? null : num(b.original, 0, 1e8, 'Original amount'),
    note: String(b.note || '').trim().slice(0, 500),
    closed: b.closed ? 1 : 0,
    owner: b.owner === '' || b.owner == null ? null : Number.isInteger(+b.owner) && db.prepare('SELECT 1 FROM users WHERE id = ?').get(+b.owner) ? +b.owner : (() => { throw bad('Whose loan is it?'); })(),
    student: b.student ? 1 : 0,
  };
}

const validPassword = (pw) => typeof pw === 'string' && pw.length >= 10 && pw.length <= 200;

const TAX_KINDS = ['fhsa', 'rrsp', 'moving_transport', 'moving_vehicle', 'moving_meals', 'moving_lodging', 'moving_other', 'instalment', 'residence', 'tuition_carry', 'tax_owing',
  'sep', 'ira', 'hsa', 'health_ins', 'us_wages', 'us_withheld', 'us_agi', 'us_instalment', 'us_tax_owing',
  'us_interest', 'us_dividends', 'us_qualified', 'us_gain_long', 'us_gain_short', 'us_other_income', 'us_mortgage', 'us_property_tax', 'us_medical', 'us_charity',
  'us_childcare', 'us_aotc', 'us_llc'];
const SIGNED_KINDS = ['us_gain_long', 'us_gain_short', 'us_other_income'];   // a capital loss is a negative amount
function cleanTaxItem(b) {
  const kind = String(b.kind || '');
  if (!TAX_KINDS.includes(kind)) throw bad('Pick what kind of item it is');
  const date = b.date == null || b.date === '' ? null : String(b.date);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw bad('Dates must be YYYY-MM-DD');
  if (kind === 'residence' && !date) throw bad('Enter the date you started living there');
  const year = b.year == null || b.year === '' ? (date ? +date.slice(0, 4) : NaN) : Number(b.year);
  if (!(Number.isInteger(year) && year >= 2000 && year <= 2100)) throw bad('Pick the tax year');
  const province = kind === 'residence' ? String(b.province || '') : null;
  if (kind === 'residence' && !REGION_CODES.includes(province)) throw bad('Pick a province, territory or state');
  const num = (v, what, dp = 2, signed = false) => { if (v == null || v === '') return null; const n = Math.round(Number(v) * 10 ** dp) / 10 ** dp; if (!Number.isFinite(n) || (!signed && !(n >= 0))) throw bad(`${what} must be a positive number`); return n; };
  const km = kind === 'moving_vehicle' ? num(b.km, 'Distance') : null, rate = kind === 'moving_vehicle' ? num(b.rate, 'Rate per km', 4) : null;
  let amount = kind === 'residence' ? null : num(b.amount, 'Amount', 2, SIGNED_KINDS.includes(kind));
  if (kind === 'moving_vehicle' && km != null && rate != null) amount = Math.round(km * rate * 100) / 100;
  const tx_id = b.tx_id == null || b.tx_id === '' ? null : Number(b.tx_id);
  if (tx_id != null && !db.prepare('SELECT 1 FROM transactions WHERE id = ?').get(tx_id)) throw bad('That transaction no longer exists');
  if (kind !== 'residence' && amount == null && tx_id == null) throw bad('Enter the amount');
  const doc_id = b.doc_id == null || b.doc_id === '' ? null : Number(b.doc_id);
  if (doc_id != null && !db.prepare('SELECT 1 FROM documents WHERE id = ?').get(doc_id)) throw bad('That document no longer exists');
  const person = b.person == null || b.person === '' ? null : Number(b.person);
  if (person != null && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(person)) throw bad('Pick who it belongs to');
  return { person, year, kind, amount, date, province, km, rate, tx_id, doc_id, note: String(b.note || '').slice(0, 1000) };
}
const ASSET_CLASSES = ['50', '8', '12', '10', '46', 'plan'];
function cleanAsset(b) {
  const name = String(b.name || '').trim().slice(0, 160);
  if (!name) throw bad('Say what it is');
  const date = String(b.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw bad('Enter the date it was bought');
  const cost = Math.round(Number(b.cost) * 100) / 100;
  if (!(cost > 0)) throw bad('Enter what it cost');
  const pct = b.pct == null || b.pct === '' ? 100 : Number(b.pct);
  if (!(pct > 0 && pct <= 100)) throw bad('The business share must be between 1 and 100%');
  const cls = String(b.cls || '');
  if (!ASSET_CLASSES.includes(cls)) throw bad('Pick a CCA class');
  const months = cls === 'plan' ? Number(b.months) : null;
  if (cls === 'plan' && !(Number.isInteger(months) && months >= 1 && months <= 120)) throw bad('Enter how many months the plan covers');
  const num = (v, what) => { if (v == null || v === '') return null; const n = Math.round(Number(v) * 100) / 100; if (!(n >= 0 && n < 1e7)) throw bad(`${what} must be a number`); return n; };
  const gst = num(b.gst, 'GST paid'), reg_value = num(b.reg_value, 'Its value when GST registration started');
  const bought = +date.slice(0, 4);
  const claim_from = b.claim_from == null || b.claim_from === '' ? null : Number(b.claim_from);
  if (claim_from != null && !(Number.isInteger(claim_from) && claim_from >= bought && claim_from <= bought + 50)) throw bad("The first year claimed can't be before the year it was bought");
  const entity = b.entity == null || b.entity === '' ? null : Number(b.entity);
  if (entity != null && !db.prepare('SELECT 1 FROM biz_entities WHERE id = ?').get(entity)) throw bad('That business no longer exists');
  const doc_id = b.doc_id == null || b.doc_id === '' ? null : Number(b.doc_id);
  if (doc_id != null && !db.prepare('SELECT 1 FROM documents WHERE id = ?').get(doc_id)) throw bad('That document no longer exists');
  return { name, date, cost, pct, cls, months, gst, reg_value, claim_from: claim_from === bought ? null : claim_from, entity, doc_id, note: String(b.note || '').slice(0, 1000) };
}

// the instalment rules live with the website's tax code, so the page and the reminders always agree
let instalmentsLoad = null;
const instalmentsModule = () => (instalmentsLoad ||= import(require('url').pathToFileURL(path.join(ROOT, 'public', 'instalments.js')).href));
let accountantLoad = null;
const accountantModule = () => (accountantLoad ||= import(require('url').pathToFileURL(path.join(ROOT, 'lib', 'accountant.mjs')).href));

// ---------- data ----------
// each transaction carries the key its shop name is stored under (same matching as the category guesses)
const withShopKey = (rows) => { for (const t of rows) t.shop_key = I.vendorKey(t.description); return rows; };
function loadAll(user) {
  return {
    desktop: DESKTOP,
    me: user,
    version: VERSION,
    users: db.prepare('SELECT id, username, display_name, province, currency FROM users ORDER BY id').all(),
    shares: db.prepare('SELECT * FROM biz_shares ORDER BY id').all(),
    assets: db.prepare('SELECT * FROM biz_assets ORDER BY date, id').all(),
    taxItems: db.prepare('SELECT * FROM tax_items ORDER BY year, date, id').all(),
    settings: (({ fxRates, ...s }) => s)(D.getSettings(db)),
    categories: db.prepare('SELECT * FROM categories ORDER BY kind, sort, name').all(),
    transactions: withShopKey(db.prepare('SELECT id, date, description, amount, kind, category_id, note, account, reimb_from, reimb_amount, reimb_suggested, biz, biz_entity, biz_pct, biz_project, biz_tax, biz_class, life_years, orig_amount, orig_currency, fx_rate, split_of, source, import_id, version, created_by, updated_by, updated_at, (SELECT r.gst FROM receipts r WHERE r.tx_id = transactions.id AND r.gst IS NOT NULL ORDER BY r.id LIMIT 1) receipt_gst FROM transactions ORDER BY date DESC, id DESC').all()),
    shopNames: db.prepare('SELECT key, name FROM shop_names ORDER BY key').all(),
    loans: db.prepare('SELECT * FROM loans ORDER BY closed, id').all(),
    priceItems: db.prepare('SELECT store, item, product, unit, size, ignore FROM price_items').all(),
    incomeHistory: db.prepare('SELECT category_id, month, amount, source FROM income_history ORDER BY month').all(),
    receipts: R.list(db),
    documents: DOC.list(db),
    entities: db.prepare('SELECT * FROM biz_entities ORDER BY sort, name').all(),
    buckets: R.buckets(db),
    imports: db.prepare('SELECT i.*, u.display_name by_name FROM imports i LEFT JOIN users u ON u.id = i.by_user ORDER BY i.id DESC LIMIT 50').all(),
  };
}

// A receipt from abroad: amounts are converted to the budget's currency, and the originals kept in b.fx.
async function convertReceipt(b) {
  const home = D.getSettings(db).currency;
  if (!b.currency || b.currency === home) { delete b.fx; return; }
  if (!FX.isCode(b.currency)) throw bad('Currencies are three-letter codes, like CAD or EGP');
  let rate = Number(b.fx_rate);
  if (!(rate > 0)) rate = (await FX.rate({ from: b.currency, to: home, get: () => D.getSettings(db).fxRates || null, set: (v) => D.setSetting(db, 'fxRates', v) })).rate;
  const conv = (n) => (n == null || n === '' || !Number.isFinite(Number(n)) ? n : Math.round(Number(n) * rate * 100) / 100);
  const orig = b.total == null || b.total === '' ? null : Math.round(Number(b.total) * 100) / 100;
  b.fx = { currency: b.currency, orig_total: Number.isFinite(orig) ? orig : null, rate };
  b.total = conv(b.total);
  if (Array.isArray(b.items)) b.items = b.items.map((i) => ({ ...i, amount: conv(i.amount) }));
}

function cleanTx(b, partial) {
  const t = {};
  if (!partial || 'date' in b) { if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) throw bad('Date must be YYYY-MM-DD'); t.date = b.date; }
  if (!partial || 'description' in b) { t.description = String(b.description || '').trim().slice(0, 300); if (!t.description) throw bad('Description is required'); }
  if (!partial || 'amount' in b) { t.amount = Math.round(Number(b.amount) * 100) / 100; if (!Number.isFinite(t.amount)) throw bad('Amount must be a number'); }
  if (!partial || 'kind' in b) { if (!['expense', 'income', 'transfer'].includes(b.kind)) throw bad('Kind must be expense, income or transfer'); t.kind = b.kind; }
  if ('category_id' in b) t.category_id = b.category_id == null || b.category_id === '' ? null : Number(b.category_id);
  if ('note' in b) t.note = String(b.note || '').slice(0, 500);
  if ('account' in b) t.account = String(b.account || '').slice(0, 60);
  if ('reimb_from' in b) t.reimb_from = b.reimb_from ? String(b.reimb_from).trim().slice(0, 60) : null;
  if ('reimb_amount' in b) t.reimb_amount = b.reimb_amount == null || b.reimb_amount === '' ? null : Math.round(Number(b.reimb_amount) * 100) / 100;
  if ('reimb_suggested' in b) t.reimb_suggested = b.reimb_suggested ? String(b.reimb_suggested).slice(0, 60) : null;
  // business purchase: 'expense' (deductible cost) or 'capital' (equipment, depreciated by CCA class)
  if ('biz' in b) { if (b.biz && !['expense', 'capital'].includes(b.biz)) throw bad('Business type must be expense or capital'); t.biz = b.biz || null; }
  if ('biz_pct' in b) { const v = b.biz_pct === '' || b.biz_pct == null ? null : Number(b.biz_pct); if (v != null && !(v > 0 && v <= 100)) throw bad('Business use must be between 1 and 100%'); t.biz_pct = v; }
  if ('biz_project' in b) t.biz_project = b.biz_project ? String(b.biz_project).trim().slice(0, 80) : null;
  if ('biz_tax' in b) { const v = b.biz_tax === '' || b.biz_tax == null ? null : Math.round(Number(b.biz_tax) * 100) / 100; if (v != null && !Number.isFinite(v)) throw bad('GST/HST must be a number'); t.biz_tax = v; }
  if ('biz_entity' in b) {
    t.biz_entity = b.biz_entity == null || b.biz_entity === '' ? null : Number(b.biz_entity);
    if (t.biz_entity != null && !db.prepare('SELECT 1 FROM biz_entities WHERE id = ?').get(t.biz_entity)) throw bad('That business no longer exists');
  }
  if ('biz_class' in b) t.biz_class = b.biz_class ? String(b.biz_class).slice(0, 10) : null;
  if ('life_years' in b) { const v = b.life_years === '' || b.life_years == null ? null : Number(b.life_years); if (v != null && !(v >= 0 && v <= 50)) throw bad('Years it lasts must be between 0 and 50'); t.life_years = v; }
  // paid in another currency: the budget amount is worked out here from what was paid and the rate, so they always agree
  if ('orig_currency' in b) {
    const home = D.getSettings(db).currency;
    if (!b.orig_currency || b.orig_currency === home) { t.orig_currency = null; t.orig_amount = null; t.fx_rate = null; }
    else {
      if (!FX.isCode(b.orig_currency)) throw bad('Currencies are three-letter codes, like CAD or EGP');
      const amt = Math.round(Number(b.orig_amount) * 100) / 100, fx = Number(b.fx_rate);
      if (!Number.isFinite(amt)) throw bad(`Amount in ${b.orig_currency} must be a number`);
      if (!(fx > 0 && fx < 1e6)) throw bad('The exchange rate must be a positive number');
      Object.assign(t, { orig_currency: b.orig_currency, orig_amount: amt, fx_rate: fx, amount: Math.round(amt * fx * 100) / 100 });
    }
  }
  return t;
}

// fingerprint with an occurrence counter so two identical coffees on one day both import once
function withOccurrence(rows) {
  const seen = new Map();
  for (const r of rows) {
    const base = D.fingerprint(r);
    const k = seen.get(base) || 0; seen.set(base, k + 1);
    r.fingerprint = k ? `${base}#${k}` : base;
  }
  return rows;
}
// already imported, or imported once and deleted by hand since
const fpExists = db.prepare('SELECT 1 WHERE EXISTS (SELECT 1 FROM transactions WHERE fingerprint = ?1) OR EXISTS (SELECT 1 FROM deleted_fingerprints WHERE fingerprint = ?1)');

async function importWorkbook(buf, filename, user) {
  const wb = await I.readBudgetWorkbook(buf);
  return D.tx(db, () => {
    const catId = {};
    for (const name of wb.categories.expense) catId[`expense|${name}`] = D.ensureCategory(db, name, 'expense', I.EXPENSE_ROLE(name));
    for (const name of wb.categories.income) catId[`income|${name}`] = D.ensureCategory(db, name, 'income', I.INCOME_ROLE(name));
    D.ensureCategory(db, 'Tithe', 'expense', 'giving');
    for (const [name, b] of Object.entries(wb.budgets)) db.prepare('UPDATE categories SET budget = ? WHERE name = ? AND kind = ? AND budget IS NULL').run(b, name, 'expense');

    const imp = Number(db.prepare('INSERT INTO imports (id, filename, kind, added, skipped, by_user, at) VALUES (?, ?, ?, 0, 0, ?, ?)').run(D.newId(db), filename, 'workbook', user.id, D.now()).lastInsertRowid);
    let added = 0, skipped = 0, flagged = 0, suggested = 0;
    const rows = withOccurrence([...wb.expenses, ...wb.income]);
    const people = new Set();
    for (const r of wb.expenses) { const f = I.detectFlowThrough(r); r._flow = f; if (f && f.from !== 'Unknown') people.add(f.from); }
    for (const r of rows) {
      if (fpExists.get(r.fingerprint)) { skipped++; continue; }
      const kind = r.kind;
      const cid = r.category ? (catId[`${kind}|${r.category}`] || D.ensureCategory(db, r.category, kind, kind === 'income' ? I.INCOME_ROLE(r.category) : I.EXPENSE_ROLE(r.category))) : null;
      const t = { date: r.date, description: r.description, amount: r.amount, kind, category_id: cid, note: r.note, source: 'workbook', import_id: imp, fingerprint: r.fingerprint };
      if (kind === 'expense' && r._flow) {
        if (r._flow.sure) { t.reimb_from = r._flow.from; t.reimb_amount = r._flow.amount; flagged++; } else { t.reimb_suggested = r._flow.from; suggested++; }
      }
      if (kind === 'income' && /reimburs/i.test(r.category)) {
        t.reimb_from = I.matchPerson(r.note, [...people]) || I.matchPerson(r.description, [...people]) || I.personFrom(r.note) || 'Unknown';
      }
      D.insertTx(db, t, user.id); added++;
    }
    db.prepare('UPDATE imports SET added = ?, skipped = ? WHERE id = ?').run(added, skipped, imp);
    D.audit(db, user.id, 'import-workbook', { filename, added, skipped });
    return { added, skipped, flagged, suggested };
  });
}

function csvPreview(body) {
  const rows = I.parseCSV(body.text || '');
  if (!rows.length) throw bad('That file has no rows.');
  const signature = I.signatureOf(rows);
  const saved = db.prepare('SELECT mapping FROM csv_mappings WHERE signature = ?').get(signature);
  const guessed = I.guessMapping(rows);
  const mapping = body.mapping || (saved ? { ...guessed, ...JSON.parse(saved.mapping), headers: guessed.headers } : guessed);
  const { rows: parsed, errors } = I.applyMapping(rows, mapping);
  const history = db.prepare('SELECT kind, description, category_id FROM transactions WHERE category_id IS NOT NULL').all();
  const suggest = I.categorySuggester(history);
  const near = db.prepare(`SELECT id, date, description, amount FROM transactions WHERE kind = ? AND ABS(amount - ?) < 0.005 AND date BETWEEN date(?, '-3 day') AND date(?, '+3 day') LIMIT 1`);
  const out = withOccurrence(parsed.map((r) => ({ ...r, kind: r.amount < 0 ? 'expense' : 'income', amount: Math.abs(r.amount) })));
  for (const r of out) {
    if (I.TRANSFER_RE.test(r.description)) r.kind = 'transfer';
    r.category_id = r.kind === 'transfer' ? null : suggest(r.kind, r.description);
    r.shop_key = I.vendorKey(r.description); // the screen fills in the rest of a shop's rows as you pick one
    r.exact = !!fpExists.get(r.fingerprint);
    const n = !r.exact && r.kind !== 'transfer' ? near.get(r.kind, r.amount, r.date, r.date) : null;
    r.possibleDuplicate = n ? `${n.date} ${n.description}` : null;
    r.include = !r.exact && !r.possibleDuplicate;
  }
  return { signature, savedMapping: !!saved, mapping, headers: mapping.headers, sample: rows.slice(0, 6), rows: out, errors };
}

function csvCommit(body, user) {
  const rows = Array.isArray(body.rows) ? body.rows.filter((r) => r.include) : [];
  const account = String(body.account || '').slice(0, 60);
  return D.tx(db, () => {
    if (body.signature && body.mapping) {
      const { headers, ...m } = body.mapping;
      db.prepare('INSERT INTO csv_mappings (signature, mapping) VALUES (?, ?) ON CONFLICT(signature) DO UPDATE SET mapping = excluded.mapping').run(String(body.signature), JSON.stringify(m));
    }
    const imp = Number(db.prepare('INSERT INTO imports (id, filename, account, kind, added, skipped, by_user, at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)').run(D.newId(db), String(body.filename || 'bank.csv').slice(0, 200), account, 'csv', user.id, D.now()).lastInsertRowid);
    let added = 0, skipped = 0;
    for (const r of rows) {
      const t = cleanTx({ ...r, account: (typeof r.account === 'string' && r.account) || account }, false);
      t.fingerprint = typeof r.fingerprint === 'string' ? r.fingerprint.slice(0, 40) : D.fingerprint(t);
      if (fpExists.get(t.fingerprint)) { skipped++; continue; }
      D.insertTx(db, { ...t, source: 'csv', import_id: imp }, user.id); added++;
    }
    db.prepare('UPDATE imports SET added = ?, skipped = ? WHERE id = ?').run(added, skipped, imp);
    D.audit(db, user.id, 'import-csv', { filename: body.filename, account, added, skipped });
    return { added, skipped, receiptsMatched: added ? R.autoLink(db, user.id) : 0 };
  });
}

function exportCSV() {
  const cats = new Map(db.prepare('SELECT id, name FROM categories').all().map((c) => [c.id, c.name]));
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = ['date,kind,description,amount,category,note,account,paid_back_by,paid_back_amount'];
  for (const t of db.prepare('SELECT * FROM transactions ORDER BY date, id').all()) lines.push([t.date, t.kind, q(t.description), t.amount, q(cats.get(t.category_id)), q(t.note), q(t.account), q(t.reimb_from), t.reimb_amount ?? ''].join(','));
  return lines.join('\n');
}

// ---------- routes ----------
async function api(req, res, p, user) {
  if (p === '/api/pair-codes' && req.method === 'POST') {
    pairing = { code: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), userId: user.id, expires: Date.now() + PAIR_MS, wrong: 0 };
    await hooks.pairingOpened();
    const payload = { v: 1, kind: 'household-budget', name: os.hostname().split('.')[0].slice(0, 40), addresses: pairAddresses(req), code: pairing.code };
    const qr = await QR.toString(JSON.stringify(payload), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return send(res, 200, { payload, qr, expires: pairing.expires });
  }
  if (p === '/api/pair-codes' && req.method === 'DELETE') { pairing = null; hooks.devicesChanged(); return send(res, 200, { ok: true }); }
  if (p === '/api/devices' && req.method === 'GET') {
    const devices = db.prepare('SELECT d.id, d.name, d.created_at, d.last_seen, u.display_name person FROM devices d JOIN users u ON u.id = d.user_id ORDER BY d.created_at').all();
    return send(res, 200, { devices, pairing: !!pairing && pairing.expires > Date.now(), desktop: DESKTOP });
  }
  const dm = /^\/api\/devices\/(\d+)$/.exec(p);
  if (dm && req.method === 'DELETE') {
    const d = db.prepare('SELECT * FROM devices WHERE id = ?').get(+dm[1]);
    if (!d) throw bad('Not found', 404);
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(d.token_hash);
    db.prepare('DELETE FROM devices WHERE id = ?').run(d.id);
    D.audit(db, user.id, 'unpair', d.name);
    hooks.devicesChanged();
    return send(res, 200, { ok: true });
  }
  const m = req.method;
  if (p === '/api/data' && m === 'GET') return send(res, 200, loadAll(user));
  // the addresses this server can be reached at, for the phone apps to try when one stops answering
  if (p === '/api/addresses' && m === 'GET') return send(res, 200, { addresses: pairAddresses(req) });
  // tax instalment reminders for whoever is signed in (the phone apps schedule them as notifications)
  if (p === '/api/reminders' && m === 'GET') {
    const { upcomingInstalments } = await instalmentsModule();
    return send(res, 200, { reminders: upcomingInstalments(loadAll(user), { person: user.id, today: new Date().toLocaleDateString('en-CA'), push: true }) });
  }

  if (p === '/api/transactions' && m === 'POST') {
    const b = await json(req);
    const id = D.insertTx(db, cleanTx(b, false), user.id);
    D.audit(db, user.id, 'add', { id });
    R.autoLink(db, user.id);
    return send(res, 200, { ok: true, id });
  }
  if (p === '/api/transactions/bulk' && m === 'POST') {
    const b = await json(req);
    const ids = (b.ids || []).map(Number).filter(Boolean).slice(0, 5000);
    // only what the list's bulk actions set; amounts and dates are edited one at a time (a split's parts must add up)
    const extra = Object.keys(b.patch || {}).filter((k) => !['category_id', 'biz', 'biz_entity', 'kind'].includes(k));
    if (extra.length) throw bad(`These can't be changed for many transactions at once: ${extra.join(', ')}`);
    const patch = cleanTx(b.patch || {}, true);
    D.tx(db, () => { for (const id of ids) D.updateTx(db, id, patch, null, user.id); if (patch.biz) R.fillGstForTx(db, ids); });
    D.audit(db, user.id, 'bulk-edit', { ids: ids.length, fields: Object.keys(patch) });
    return send(res, 200, { ok: true, count: ids.length });
  }
  let mm = p.match(/^\/api\/transactions\/(\d+)\/split$/);
  if (mm && m === 'POST') {
    const b = await json(req);
    if (!Array.isArray(b.parts) || !b.parts.length || b.parts.length > 50) throw bad('Add at least one part');
    const parts = b.parts.map((x) => {
      const t = cleanTx({ ...x, date: '2000-01-01', description: 'part', kind: 'expense' }, true);
      if (!(t.amount > 0)) throw bad('Each part needs an amount above zero');
      if (t.reimb_amount != null && !(t.reimb_amount >= 0 && t.reimb_amount <= t.amount)) throw bad('The amount paid back must be between zero and the part\'s amount');
      delete t.date; delete t.description; delete t.kind;
      return t;
    });
    const ids = D.splitTx(db, +mm[1], parts, b.version ?? null, user.id);
    D.audit(db, user.id, 'split', { id: +mm[1], parts: ids });
    return send(res, 200, { ok: true, ids });
  }
  mm = p.match(/^\/api\/transactions\/(\d+)$/);
  if (mm && m === 'PATCH') {
    const b = await json(req);
    const t = cleanTx(b.patch || {}, true);
    const cur = db.prepare('SELECT amount, split_of FROM transactions WHERE id = ?').get(+mm[1]);
    if (cur?.split_of && 'amount' in t && !(t.amount > 0)) throw bad('Each part needs an amount above zero');
    // a split part's amount comes out of (or goes back to) its original, so the bank total holds
    const delta = cur?.split_of && 'amount' in t ? Math.round((t.amount - cur.amount) * 100) : 0;
    const row = D.tx(db, () => {
      if (delta) {
        const o = db.prepare('SELECT amount FROM transactions WHERE id = ?').get(cur.split_of);
        if (Math.round(o.amount * 100) - delta <= 0) throw bad('That is more than is left on the original charge');
        db.prepare('UPDATE transactions SET amount = ?, version = version + 1 WHERE id = ?').run((Math.round(o.amount * 100) - delta) / 100, cur.split_of);
      }
      return D.updateTx(db, +mm[1], t, b.version ?? null, user.id);
    });
    D.audit(db, user.id, 'edit', { id: +mm[1], fields: Object.keys(b.patch || {}) });
    return send(res, 200, { ok: true, version: row.version });
  }
  if (mm && m === 'DELETE') {
    const t = db.prepare('SELECT date, description, amount FROM transactions WHERE id = ?').get(+mm[1]);
    D.deleteTx(db, +mm[1]);
    D.audit(db, user.id, 'delete', { id: +mm[1], ...t });
    return send(res, 200, { ok: true });
  }

  if (p === '/api/categories' && m === 'POST') {
    const b = await json(req);
    if (!['expense', 'income'].includes(b.kind)) throw bad('Kind must be expense or income');
    const role = b.kind === 'expense' ? (['giving', 'tax'].includes(b.role) ? b.role : 'spending') : (['earned', 'reimbursement', 'other', 'allowance'].includes(b.role) ? b.role : 'earned');
    const id = D.ensureCategory(db, String(b.name || '').slice(0, 60), b.kind, role);
    if (!id) throw bad('Name is required');
    return send(res, 200, { ok: true, id });
  }
  // first run: the budget groups (categories) picked from the starter list, with monthly amounts. Skipping saves nothing.
  if (p === '/api/categories/starter' && m === 'POST') {
    const b = await json(req);
    const list = Array.isArray(b.groups) ? b.groups.slice(0, 60) : [];
    D.tx(db, () => {
      for (const g of list) {
        const kind = g.kind === 'income' ? 'income' : 'expense';
        const role = kind === 'expense' ? (g.role === 'giving' ? 'giving' : 'spending') : (['earned', 'reimbursement', 'other'].includes(g.role) ? g.role : 'earned');
        const id = D.ensureCategory(db, String(g.name || '').trim().slice(0, 60), kind, role);
        const budget = Number(g.budget);
        if (id && kind === 'expense' && budget > 0) db.prepare('UPDATE categories SET budget = ? WHERE id = ?').run(Math.round(budget * 100) / 100, id);
      }
      D.setSetting(db, 'groupsSetUp', true);
    });
    D.audit(db, user.id, 'starter groups', { count: list.length });
    return send(res, 200, { ok: true });
  }
  // the order categories are listed in: ids of one kind, first to last
  if (p === '/api/categories/order' && m === 'POST') {
    const b = await json(req);
    if (!['expense', 'income'].includes(b.kind) || !Array.isArray(b.ids)) throw bad('Give the kind and the categories in order');
    const all = db.prepare('SELECT id FROM categories WHERE kind = ? ORDER BY sort, name').all(b.kind).map((c) => c.id);
    const ids = [...new Set(b.ids.map(Number))];
    if (ids.some((id) => !all.includes(id))) throw bad('That list has a category of another kind');
    const order = [...ids, ...all.filter((id) => !ids.includes(id))]; // any left out keep their place at the end
    D.tx(db, () => order.forEach((id, i) => db.prepare('UPDATE categories SET sort = ? WHERE id = ?').run(i + 1, id)));
    D.audit(db, user.id, 'category order', { kind: b.kind, ids: order });
    return send(res, 200, { ok: true });
  }
  mm = p.match(/^\/api\/categories\/(\d+)$/);
  if (mm && m === 'PATCH') {
    const b = await json(req);
    const c = db.prepare('SELECT * FROM categories WHERE id = ?').get(+mm[1]);
    if (!c) throw bad('Not found', 404);
    const roles = c.kind === 'expense' ? ['spending', 'giving', 'tax'] : ['earned', 'reimbursement', 'other', 'allowance'];
    const next = {
      name: 'name' in b ? String(b.name || '').trim().slice(0, 60) || c.name : c.name,
      role: 'role' in b && roles.includes(b.role) ? b.role : c.role,
      budget: 'budget' in b ? (b.budget === '' || b.budget == null ? null : Math.max(0, Number(b.budget) || 0)) : c.budget,
      archived: 'archived' in b ? (b.archived ? 1 : 0) : c.archived,
      business: 'business' in b ? (b.business ? 1 : 0) : c.business,
      entity: 'entity' in b ? (b.entity ? Number(b.entity) : null) : c.entity,
      covers: 'covers' in b ? (b.covers ? Number(b.covers) : null) : c.covers,
    };
    if (next.covers != null && !db.prepare("SELECT 1 FROM categories WHERE id = ? AND kind = 'expense'").get(next.covers)) throw bad('Pick an expense category');
    if ('entity' in b) next.business = next.entity ? 1 : 0;
    db.prepare('UPDATE categories SET name = ?, role = ?, budget = ?, archived = ?, business = ?, entity = ?, covers = ? WHERE id = ?').run(next.name, next.role, next.budget, next.archived, next.business, next.entity, next.covers, c.id);
    D.audit(db, user.id, 'category', { id: c.id, ...next });
    return send(res, 200, { ok: true });
  }

  // today's exchange rate between two currencies, for a purchase made abroad
  if (p === '/api/fx' && m === 'GET') {
    try {
      return send(res, 200, await FX.rate({ from: new URL(req.url, 'http://x').searchParams.get('from'), to: new URL(req.url, 'http://x').searchParams.get('to') || D.getSettings(db).currency,
        get: () => D.getSettings(db).fxRates || null, set: (v) => D.setSetting(db, 'fxRates', v) }));
    } catch (e) { return send(res, e.status || 500, { error: e.message }); }
  }
  if (p === '/api/settings' && m === 'POST') {
    const b = await json(req);
    if ('titheOn' in b) D.setSetting(db, 'titheOn', !!b.titheOn);
    if ('tithePct' in b) { const v = Number(b.tithePct); if (!(v >= 0 && v <= 1)) throw bad('Tithe must be between 0 and 100%'); D.setSetting(db, 'tithePct', v); }
    if ('groceryBudget' in b) { const v = b.groceryBudget === null || b.groceryBudget === '' ? null : Number(b.groceryBudget); if (v !== null && !(v >= 0 && v < 1e6)) throw bad('Grocery budget must be a positive number'); D.setSetting(db, 'groceryBudget', v); }
    if ('currency' in b) { if (!FX.isCode(b.currency)) throw bad('Currencies are three-letter codes, like CAD or EGP'); D.setSetting(db, 'currency', b.currency); }
    if ('canadaTax' in b) D.setSetting(db, 'canadaTax', !!b.canadaTax);
    // which country's tax help: Canada or the United States (canadaTax false turns either off)
    if ('taxCountry' in b) {
      if (!['CA', 'US', ''].includes(b.taxCountry)) throw bad('Pick Canada or the United States');
      if (b.taxCountry) { D.setSetting(db, 'taxCountry', b.taxCountry); D.setSetting(db, 'canadaTax', true); } else D.setSetting(db, 'canadaTax', false);
    }
    // US filing settings, per person: filing status, who a joint return is with, dependents and a local tax rate
    if (b.usTax && typeof b.usTax === 'object') {
      const person = Number(b.usTax.person);
      if (person !== user.id) throw bad('You can only change your own filing settings', 403);
      const all = { ...(D.getSettings(db).usTax || {}) }, old = all[person] || {}, cur = { ...old };
      // a joint return counts once both people have picked each other: picking someone is an invitation they accept
      // in their own Settings. Nobody's settings change because someone else picked them; leaving unlinks both.
      const mutual = (id, s) => (s.status === 'married_joint' && s.spouse != null && all[s.spouse]?.status === 'married_joint' && +all[s.spouse].spouse === id ? +s.spouse : null);
      const before = mutual(person, old);
      if ('status' in b.usTax) { if (!['single', 'married_joint', 'married_separate', 'head_of_household'].includes(b.usTax.status)) throw bad('Pick a filing status'); cur.status = b.usTax.status; }
      if ('spouse' in b.usTax) {
        const sp = b.usTax.spouse == null || b.usTax.spouse === '' ? null : Number(b.usTax.spouse);
        if (sp != null && (sp === person || !db.prepare('SELECT 1 FROM users WHERE id = ?').get(sp))) throw bad('Pick who you file with');
        cur.spouse = sp;
        if (sp != null) cur.status = 'married_joint';   // picking who a joint return is with means filing jointly
      }
      if (cur.status !== 'married_joint') delete cur.spouse;
      const count = (k, what) => { if (k in b.usTax) { const n = Number(b.usTax[k]); if (!(Number.isInteger(n) && n >= 0 && n <= 20)) throw bad(`${what} must be a whole number`); cur[k] = n; } };
      count('children', 'Children'); count('otherDeps', 'Other dependents');
      for (const k of ['senior', 'spouseSenior']) if (k in b.usTax) cur[k] = !!b.usTax[k];   // 65 or older by Dec 31
      // earlier years that were a joint return too: { year, on }
      if (b.usTax.jointYear && typeof b.usTax.jointYear === 'object') {
        const y = Number(b.usTax.jointYear.year);
        if (!(Number.isInteger(y) && y >= 2000 && y <= 2100)) throw bad('Pick the year');
        const set = new Set((cur.jointYears || []).map(Number));
        if (b.usTax.jointYear.on) set.add(y); else set.delete(y);
        cur.jointYears = [...set].sort((a, c) => a - c);
      }
      if ('local' in b.usTax) { const n = b.usTax.local === '' || b.usTax.local == null ? 0 : Number(b.usTax.local); if (!(n >= 0 && n <= 0.2)) throw bad('Local tax must be between 0 and 20%'); cur.local = Math.round(n * 1e6) / 1e6; }
      all[person] = cur;
      const after = mutual(person, cur);
      const SHARED = ['children', 'otherDeps', 'local', 'jointYears'];   // one joint return has one set of these
      if (after != null && after !== before) {
        // accepting an invitation: the return takes the inviter's numbers for anything not set just now
        for (const k of SHARED) if (!(k in b.usTax) && !(k === 'jointYears' && b.usTax.jointYear) && all[after][k] !== undefined) cur[k] = all[after][k];
        all[after] = { ...all[after], ...Object.fromEntries(SHARED.filter((k) => k in b.usTax || (k === 'jointYears' && b.usTax.jointYear)).map((k) => [k, cur[k]])) };
      } else if (after != null) {
        all[after] = { ...all[after], ...Object.fromEntries(SHARED.filter((k) => k in b.usTax || (k === 'jointYears' && b.usTax.jointYear)).map((k) => [k, cur[k]])) };
      }
      if (before != null && before !== after) {
        // the other person leaves the return too: separately if this person is still married, otherwise unset
        const t = { ...(all[before] || {}) };
        delete t.spouse;
        if (cur.status === 'married_separate' || cur.status === 'married_joint') t.status = 'married_separate'; else delete t.status;
        all[before] = t;
      }
      D.setSetting(db, 'usTax', all);
    }
    if ('treatPct' in b) { const v = Number(b.treatPct); if (!(v >= 0 && v <= 1)) throw bad('Treats must be between 0 and 100%'); D.setSetting(db, 'treatPct', v); }
    // settle up with someone: everything with them on or before this date counts as squared (null clears it)
    if (b.settle && typeof b.settle === 'object') {
      const name = String(b.settle.name || '').trim().slice(0, 60);
      const through = b.settle.through == null || b.settle.through === '' ? null : String(b.settle.through);
      if (!name) throw bad('Who are you settling up with?');
      if (through !== null && !/^\d{4}-\d{2}-\d{2}$/.test(through)) throw bad('Pick a date');
      const cur = { ...(D.getSettings(db).settledThrough || {}) };
      if (through) cur[name] = through; else delete cur[name];
      D.setSetting(db, 'settledThrough', cur);
    }
    // GST/HST registration, per person: the date it starts, whether sales are zero-rated, and sales by year for years not tracked here
    if (b.gst && typeof b.gst === 'object') {
      const person = Number(b.gst.person);
      if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(person)) throw bad('Whose GST registration?');
      const all = { ...(D.getSettings(db).gst || {}) }, cur = { sales: {}, ...(all[person] || {}) };
      if ('from' in b.gst) { const f = b.gst.from || null; if (f !== null && !/^\d{4}-\d{2}-\d{2}$/.test(f)) throw bad('Pick the date GST registration starts'); cur.from = f; }
      if ('zeroRated' in b.gst) cur.zeroRated = !!b.gst.zeroRated;
      if (b.gst.sales && typeof b.gst.sales === 'object') for (const [y, v] of Object.entries(b.gst.sales)) {
        if (!/^\d{4}$/.test(y)) throw bad('Pick a year');
        if (v === null || v === '') delete cur.sales[y]; else { const n = Math.round(Number(v) * 100) / 100; if (!(n >= 0 && n < 1e8)) throw bad('Sales must be a number'); cur.sales[y] = n; }
      }
      if (cur.from) all[person] = cur; else delete all[person];
      D.setSetting(db, 'gst', all);
    }
    // your car, for how far the year's gas would take you
    if ('car' in b) {
      if (b.car === null) D.setSetting(db, 'car', null);
      else {
        const name = String(b.car?.name || '').trim().slice(0, 60), l100 = Number(b.car?.l100);
        if (!(l100 > 0 && l100 < 40)) throw bad('Fuel use must be between 0 and 40 L per 100 km');
        D.setSetting(db, 'car', { name, l100: Math.round(l100 * 10) / 10 });
      }
    }
    if ('dismissed' in b && Array.isArray(b.dismissed)) D.setSetting(db, 'dismissed', b.dismissed.map(String).slice(0, 2000));
    D.audit(db, user.id, 'settings', Object.keys(b));
    return send(res, 200, { ok: true });
  }

  if (p === '/api/import/workbook' && m === 'POST') {
    const buf = await readBody(req, 40e6);
    let name;
    try { name = decodeURIComponent(req.headers['x-filename'] || 'budget.xlsx').slice(0, 200); } catch { throw bad('Bad file name'); }
    return send(res, 200, await importWorkbook(buf, name, user));
  }
  if (p === '/api/import/csv/preview' && m === 'POST') return send(res, 200, csvPreview(await json(req, 20e6)));
  if (p === '/api/import/csv/commit' && m === 'POST') return send(res, 200, csvCommit(await json(req, 20e6), user));

  if (p === '/api/buckets' && m === 'GET') return send(res, 200, R.buckets(db));
  if (p === '/api/categories' && m === 'GET') return send(res, 200, db.prepare("SELECT id, name FROM categories WHERE kind = 'expense' AND role = 'spending' AND archived = 0 ORDER BY sort, name").all());
  if (p === '/api/buckets' && m === 'POST') return send(res, 200, { id: R.addBucket(db, await json(req), user.id) });
  mm = p.match(/^\/api\/buckets\/(\d+)$/);
  if (mm && m === 'PATCH') { R.updateBucket(db, +mm[1], await json(req), user.id); return send(res, 200, { ok: true }); }
  if (mm && m === 'DELETE') { R.deleteBucket(db, +mm[1], user.id); return send(res, 200, { ok: true }); }
  // businesses / entities
  if (p === '/api/entities' && m === 'POST') {
    const b = await json(req);
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) throw bad('Give the business a name');
    if (db.prepare('SELECT 1 FROM biz_entities WHERE name = ?').get(name)) throw bad('There is already one with that name');
    const owner = b.owner ? Number(b.owner) : user.id;
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(owner)) throw bad('Whose business is it?');
    const id = Number(db.prepare('INSERT INTO biz_entities (id, name, owner, sort) VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM biz_entities))').run(D.newId(db), name, owner).lastInsertRowid);
    // an income category with the business's name (pay from a client called "RESTO") is its business income
    const linked = db.prepare("UPDATE categories SET entity = ?, business = 1 WHERE kind = 'income' AND entity IS NULL AND lower(trim(name)) = lower(?)").run(id, name).changes;
    D.audit(db, user.id, 'entity add', { id, linked });
    return send(res, 200, { id, linked });
  }
  mm = p.match(/^\/api\/entities\/(\d+)$/);
  if (mm && m === 'PATCH') {
    const b = await json(req), id = +mm[1];
    if (!db.prepare('SELECT 1 FROM biz_entities WHERE id = ?').get(id)) throw bad('Not found', 404);
    if ('name' in b) {
      const name = String(b.name || '').trim().slice(0, 60);
      if (!name) throw bad('Give the business a name');
      if (db.prepare('SELECT 1 FROM biz_entities WHERE name = ? AND id != ?').get(name, id)) throw bad('There is already one with that name');
      db.prepare('UPDATE biz_entities SET name = ? WHERE id = ?').run(name, id);
    }
    if ('owner' in b) {
      const owner = b.owner ? Number(b.owner) : null;
      if (owner != null && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(owner)) throw bad('Whose business is it?');
      db.prepare('UPDATE biz_entities SET owner = ? WHERE id = ?').run(owner, id);
    }
    D.audit(db, user.id, 'entity edit', { id });
    return send(res, 200, { ok: true });
  }
  if (mm && m === 'DELETE') {
    const id = +mm[1];
    D.tx(db, () => {
      db.prepare('UPDATE transactions SET biz_entity = NULL WHERE biz_entity = ?').run(id);
      db.prepare('UPDATE categories SET entity = NULL, business = 0 WHERE entity = ?').run(id);
      db.prepare('UPDATE receipts SET biz_entity = NULL WHERE biz_entity = ?').run(id);
      db.prepare('UPDATE documents SET entity = NULL WHERE entity = ?').run(id);
      db.prepare('DELETE FROM biz_shares WHERE entity = ?').run(id);
      db.prepare('UPDATE biz_assets SET entity = NULL WHERE entity = ?').run(id);
      db.prepare('DELETE FROM biz_entities WHERE id = ?').run(id);
    });
    D.audit(db, user.id, 'entity delete', { id });
    return send(res, 200, { ok: true });
  }

  // which province a person files in (sets the provincial form and sales tax notes)
  if (p === '/api/me' && m === 'PATCH') {
    const b = await json(req);
    if ('province' in b) { if (b.province && !REGION_CODES.includes(b.province)) throw bad('Pick a province, territory or state'); db.prepare('UPDATE users SET province = ? WHERE id = ?').run(b.province || null, user.id); }
    if ('currency' in b) { if (b.currency && !FX.isCode(b.currency)) throw bad('Currencies are three-letter codes, like CAD or EGP'); db.prepare('UPDATE users SET currency = ? WHERE id = ?').run(b.currency || null, user.id); }
    return send(res, 200, { ok: true });
  }
  // part of a whole category counted as a business cost
  if (p === '/api/shares' && m === 'POST') {
    const b = await json(req);
    const pct = Number(b.pct), cat = Number(b.category_id), entity = b.entity ? Number(b.entity) : null;
    const day = (v) => (v == null || v === '' ? null : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : (() => { throw bad('Dates must be YYYY-MM-DD'); })());
    const from = day(b.from_date), to = day(b.to_date);
    if (from && to && from > to) throw bad('The share ends before it starts');
    if (!(pct > 0 && pct <= 100)) throw bad('The business share must be between 1 and 100%');
    if (!db.prepare("SELECT 1 FROM categories WHERE id = ? AND kind = 'expense'").get(cat)) throw bad('Pick an expense category');
    if (!/^\d{4}$/.test(String(b.line || ''))) throw bad('Pick where it goes');
    // one share per category and business at any moment: the same dates update it, overlapping dates are refused
    const same = db.prepare('SELECT id, from_date, to_date FROM biz_shares WHERE entity IS ? AND category_id = ?').all(entity, cat);
    const exact = same.find((s) => s.from_date === from && s.to_date === to);
    const overlaps = (s) => (s.from_date || '0000') <= (to || '9999') && (from || '0000') <= (s.to_date || '9999');
    if (!exact && same.some(overlaps)) throw bad('That category already has a share for some of those dates. Set an end date on the old one first, or remove it.');
    if (exact) db.prepare('UPDATE biz_shares SET pct = ?, line = ? WHERE id = ?').run(pct, String(b.line), exact.id);
    else db.prepare('INSERT INTO biz_shares (id, entity, category_id, pct, line, from_date, to_date) VALUES (?, ?, ?, ?, ?, ?, ?)').run(D.newId(db), entity, cat, pct, String(b.line), from, to);
    D.audit(db, user.id, 'share set', { entity, cat, pct });
    return send(res, 200, { ok: true });
  }
  mm = p.match(/^\/api\/shares\/(\d+)$/);
  if (mm && m === 'DELETE') { db.prepare('DELETE FROM biz_shares WHERE id = ?').run(+mm[1]); D.audit(db, user.id, 'share delete', { id: +mm[1] }); return send(res, 200, { ok: true }); }

  // the equipment list: capital purchases entered directly, with the first year CCA is claimed on each
  if (p === '/api/assets' && m === 'POST') {
    const a = cleanAsset(await json(req));
    const r = db.prepare('INSERT INTO biz_assets (id, entity, name, date, cost, pct, cls, months, gst, reg_value, claim_from, doc_id, note, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(D.newId(db), a.entity, a.name, a.date, a.cost, a.pct, a.cls, a.months, a.gst, a.reg_value, a.claim_from, a.doc_id, a.note, user.id, new Date().toISOString());
    D.audit(db, user.id, 'asset add', { id: Number(r.lastInsertRowid), name: a.name });
    return send(res, 200, db.prepare('SELECT * FROM biz_assets WHERE id = ?').get(r.lastInsertRowid));
  }
  mm = p.match(/^\/api\/assets\/(\d+)$/);
  if (mm && m === 'PATCH') {
    const id = +mm[1], cur = db.prepare('SELECT * FROM biz_assets WHERE id = ?').get(id);
    if (!cur) throw bad('Not found', 404);
    const a = cleanAsset({ ...cur, ...(await json(req)) });
    db.prepare('UPDATE biz_assets SET entity = ?, name = ?, date = ?, cost = ?, pct = ?, cls = ?, months = ?, gst = ?, reg_value = ?, claim_from = ?, doc_id = ?, note = ?, updated_by = ?, updated_at = ? WHERE id = ?')
      .run(a.entity, a.name, a.date, a.cost, a.pct, a.cls, a.months, a.gst, a.reg_value, a.claim_from, a.doc_id, a.note, user.id, new Date().toISOString(), id);
    D.audit(db, user.id, 'asset edit', { id });
    return send(res, 200, db.prepare('SELECT * FROM biz_assets WHERE id = ?').get(id));
  }
  if (mm && m === 'DELETE') { db.prepare('DELETE FROM biz_assets WHERE id = ?').run(+mm[1]); D.audit(db, user.id, 'asset delete', { id: +mm[1] }); return send(res, 200, { ok: true }); }

  // personal tax items: contributions, moving costs, instalments, where you lived
  // past income for one category from one source: the rows given replace that source's rows (none given clears them)
  if (p === '/api/income-history' && m === 'PUT') {
    const b = await json(req, 2e6);
    const cat = db.prepare("SELECT id FROM categories WHERE id = ? AND kind = 'income'").get(Number(b.category_id));
    if (!cat) throw bad('Pick an income category');
    const source = String(b.source || '').trim().slice(0, 80);
    if (!source) throw bad('Say where these figures come from');
    const rows = Array.isArray(b.rows) ? b.rows : [];
    for (const r of rows) if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(r.month || '') || !Number.isFinite(Number(r.amount))) throw bad('Each row needs a month (YYYY-MM) and an amount');
    const stamp = new Date().toISOString();
    D.tx(db, () => {
      db.prepare('DELETE FROM income_history WHERE category_id = ? AND source = ?').run(cat.id, source);
      const ins = db.prepare('INSERT INTO income_history (id, category_id, month, amount, source, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const r of rows) ins.run(D.newId(db), cat.id, r.month, Math.round(Number(r.amount) * 100) / 100, source, user.id, stamp);
    });
    D.audit(db, user.id, 'income history', { category_id: cat.id, source, months: rows.length });
    return send(res, 200, { saved: rows.length });
  }
  if (p === '/api/price-items' && m === 'PUT') {
    const b = await json(req);
    const store = String(b.store || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80), item = String(b.item || '').trim().slice(0, 120);
    if (!store || !item) throw bad('Which store and item?');
    const ignore = b.ignore ? 1 : 0;
    const product = ignore ? null : String(b.product || '').trim().slice(0, 60) || null;
    const unit = product ? b.unit : null;
    if (product && !['L', 'kg', 'each'].includes(unit)) throw bad('Size needs a unit: litres, kilos or a count');
    const size = product && b.size != null && b.size !== '' ? Number(b.size) : null;
    if (size != null && !(size > 0 && size <= 1000)) throw bad('That size looks wrong');
    if (!product && !ignore) db.prepare('DELETE FROM price_items WHERE store = ? AND item = ?').run(store, item);
    else db.prepare(`INSERT INTO price_items (store, item, product, unit, size, ignore, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(store, item) DO UPDATE SET product = excluded.product, unit = excluded.unit, size = excluded.size, ignore = excluded.ignore, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(store, item, product, unit, size, ignore, user.id, D.now());
    D.audit(db, user.id, 'price item', { store, item, product, size, ignore });
    return send(res, 200, { store, item, product, unit, size, ignore });
  }
  if (p === '/api/loans' && m === 'POST') {
    const l = cleanLoan({ owner: user.id, ...(await json(req)) });
    const r = db.prepare('INSERT INTO loans (id, name, balance, as_of, rate, floating, payment, match, original, note, closed, owner, student, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(D.newId(db), l.name, l.balance, l.as_of, l.rate, l.floating, l.payment, l.match, l.original, l.note, l.closed, l.owner, l.student, user.id, D.now());
    D.audit(db, user.id, 'loan add', l.name);
    return send(res, 200, db.prepare('SELECT * FROM loans WHERE id = ?').get(r.lastInsertRowid));
  }
  const lm = /^\/api\/loans\/(\d+)$/.exec(p);
  if (lm && m === 'PUT') {
    const cur = db.prepare('SELECT * FROM loans WHERE id = ?').get(+lm[1]);
    if (!cur) throw bad('Not found', 404);
    const l = cleanLoan({ ...cur, ...(await json(req)) });
    db.prepare('UPDATE loans SET name = ?, balance = ?, as_of = ?, rate = ?, floating = ?, payment = ?, match = ?, original = ?, note = ?, closed = ?, owner = ?, student = ?, updated_by = ?, updated_at = ? WHERE id = ?')
      .run(l.name, l.balance, l.as_of, l.rate, l.floating, l.payment, l.match, l.original, l.note, l.closed, l.owner, l.student, user.id, D.now(), cur.id);
    D.audit(db, user.id, 'loan update', { name: l.name, balance: l.balance, as_of: l.as_of });
    return send(res, 200, db.prepare('SELECT * FROM loans WHERE id = ?').get(cur.id));
  }
  if (lm && m === 'DELETE') {
    const cur = db.prepare('SELECT * FROM loans WHERE id = ?').get(+lm[1]);
    if (!cur) throw bad('Not found', 404);
    db.prepare('DELETE FROM loans WHERE id = ?').run(cur.id);
    D.audit(db, user.id, 'loan delete', cur.name);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/shop-names' && m === 'PUT') {
    const b = await json(req);
    const key = String(b.key || '').trim().slice(0, 80), name = String(b.name || '').trim().slice(0, 80);
    if (!key) throw bad('Which shop?');
    if (name) db.prepare('INSERT INTO shop_names (key, name, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET name = excluded.name, updated_by = excluded.updated_by, updated_at = excluded.updated_at').run(key, name, user.id, new Date().toISOString());
    else db.prepare('DELETE FROM shop_names WHERE key = ?').run(key);
    D.audit(db, user.id, 'shop name', { key, name });
    return send(res, 200, { key, name });
  }
  if (p === '/api/tax-items' && m === 'POST') {
    const t = cleanTaxItem({ person: user.id, ...(await json(req)) });
    const r = db.prepare('INSERT INTO tax_items (id, person, year, kind, amount, date, province, km, rate, tx_id, doc_id, note, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(D.newId(db), t.person, t.year, t.kind, t.amount, t.date, t.province, t.km, t.rate, t.tx_id, t.doc_id, t.note, user.id, new Date().toISOString());
    D.audit(db, user.id, 'tax item add', { id: Number(r.lastInsertRowid), kind: t.kind });
    return send(res, 200, db.prepare('SELECT * FROM tax_items WHERE id = ?').get(r.lastInsertRowid));
  }
  mm = p.match(/^\/api\/tax-items\/(\d+)$/);
  if (mm && m === 'PATCH') {
    const id = +mm[1], cur = db.prepare('SELECT * FROM tax_items WHERE id = ?').get(id);
    if (!cur) throw bad('Not found', 404);
    const b = await json(req);
    const t = cleanTaxItem({ ...cur, ...('date' in b && !('year' in b) ? { year: null } : {}), ...b });
    db.prepare('UPDATE tax_items SET person = ?, year = ?, kind = ?, amount = ?, date = ?, province = ?, km = ?, rate = ?, tx_id = ?, doc_id = ?, note = ?, updated_by = ?, updated_at = ? WHERE id = ?')
      .run(t.person, t.year, t.kind, t.amount, t.date, t.province, t.km, t.rate, t.tx_id, t.doc_id, t.note, user.id, new Date().toISOString(), id);
    D.audit(db, user.id, 'tax item edit', { id });
    return send(res, 200, db.prepare('SELECT * FROM tax_items WHERE id = ?').get(id));
  }
  if (mm && m === 'DELETE') { db.prepare('DELETE FROM tax_items WHERE id = ?').run(+mm[1]); D.audit(db, user.id, 'tax item delete', { id: +mm[1] }); return send(res, 200, { ok: true }); }

  // documents: the file is the raw request body, its details go in the X-Meta header (JSON, URI-encoded)
  if (p === '/api/documents' && m === 'POST') {
    let meta;
    try { meta = JSON.parse(decodeURIComponent(req.headers['x-meta'] || '%7B%7D')); } catch { throw bad('Bad details'); }
    return send(res, 200, DOC.create(db, DOC_DIR, await readBody(req, 30e6), meta, user.id));
  }
  mm = p.match(/^\/api\/documents\/(\d+)(\/file)?$/);
  if (mm && m === 'GET' && mm[2]) {
    const f = DOC.file(db, DOC_DIR, +mm[1]);
    if (!f) return send(res, 404, { error: 'No file' });
    const dl = new URL(req.url, 'http://x').searchParams.get('download') ? 'attachment' : 'inline';
    return send(res, 200, await fsp.readFile(f.path), f.mime, { 'Cache-Control': 'private, max-age=86400', 'Content-Disposition': `${dl}; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; plugin-types application/pdf; frame-ancestors 'self'" });
  }
  if (mm && !mm[2] && m === 'PATCH') return send(res, 200, DOC.update(db, +mm[1], await json(req), user.id));
  if (mm && !mm[2] && m === 'DELETE') { DOC.remove(db, DOC_DIR, +mm[1], user.id); return send(res, 200, { ok: true }); }

  if (p === '/api/receipts' && m === 'GET') return send(res, 200, R.list(db).slice(0, 100));
  if (p === '/api/receipts' && m === 'POST') {
    const b = await json(req, 25e6);
    delete b.id; // ids are only chosen ahead for receipts sent by phones through the hosted service
    try { await convertReceipt(b); } catch (e) { return send(res, e.status || 503, { error: e.message }); }
    return send(res, 200, R.create(db, RECEIPT_DIR, b, user.id));
  }
  if (p === '/api/receipts/resort' && m === 'POST') return send(res, 200, R.resortOther(db, user.id));
  mm = p.match(/^\/api\/receipts\/(\d+)\/cash$/);
  if (mm && m === 'POST') return send(res, 200, R.markCash(db, +mm[1], user.id, await json(req)));
  mm = p.match(/^\/api\/receipts\/(\d+)(\/image|\/candidates)?$/);
  if (mm && m === 'GET' && mm[2] === '/image') {
    const f = R.imagePath(db, RECEIPT_DIR, +mm[1]);
    if (!f || !fs.existsSync(f)) return send(res, 404, { error: 'No photo' });
    const ext = path.extname(f).slice(1);
    return send(res, 200, await fsp.readFile(f), DOC.TYPES.find(([e]) => e === ext)?.[1] || 'image/jpeg', { 'Cache-Control': 'private, max-age=86400' });
  }
  if (mm && m === 'GET' && mm[2] === '/candidates') { const r = R.get(db, +mm[1]); if (!r) throw bad('Not found', 404); return send(res, 200, R.candidates(db, r, 8)); }
  if (mm && !mm[2] && m === 'GET') { const r = R.get(db, +mm[1]); if (!r) throw bad('Not found', 404); return send(res, 200, r); }
  if (mm && !mm[2] && m === 'PATCH') return send(res, 200, R.update(db, +mm[1], await json(req), user.id));
  if (mm && !mm[2] && m === 'DELETE') { R.remove(db, RECEIPT_DIR, +mm[1], user.id); return send(res, 200, { ok: true }); }

  // undo an import: removes every transaction it added
  mm = p.match(/^\/api\/imports\/(\d+)$/);
  if (mm && m === 'DELETE') {
    const imp = db.prepare('SELECT filename, account, added FROM imports WHERE id = ?').get(+mm[1]);
    const r = D.removeImport(db, +mm[1]);
    if (!r) throw bad('Not found', 404);
    D.audit(db, user.id, 'import remove', { id: +mm[1], ...imp, ...r });
    return send(res, 200, { ok: true, ...r });
  }
  // one person's tax year in a zip for their accountant: summary PDF, spreadsheets, documents and receipt photos
  if (p === '/api/accountant.zip' && m === 'GET') {
    const q = new URL(req.url, 'http://x').searchParams;
    const { accountantZip } = await accountantModule();
    const read = async (f, mime) => (f && fs.existsSync(f) ? { data: await fsp.readFile(f), mime } : null);
    const z = await accountantZip(loadAll(user), { person: +(q.get('person') || user.id), year: +q.get('year'), today: new Date().toLocaleDateString('en-CA') }, {
      doc: (id) => { const f = DOC.file(db, DOC_DIR, id); return f ? read(f.path, f.mime) : null; },
      receipt: (id) => { const f = R.imagePath(db, RECEIPT_DIR, id); return f ? read(f, DOC.TYPES.find(([e]) => e === path.extname(f).slice(1))?.[1] || 'image/jpeg') : null; },
    });
    D.audit(db, user.id, 'accountant export', { person: +(q.get('person') || user.id), year: +q.get('year') });
    return send(res, 200, z.data, 'application/zip', { 'Content-Disposition': `attachment; filename="${z.name}"` });
  }
  if (p === '/api/export.csv' && m === 'GET') return send(res, 200, exportCSV(), 'text/csv; charset=utf-8', { 'Content-Disposition': 'attachment; filename="household-finance-export.csv"' });
  // ---------- where receipt photos and documents are kept ----------
  if (p === '/api/files-folder' && m === 'GET') return send(res, 200, { folder: filesBase(), standard: DATA_DIR, isStandard: filesBase() === DATA_DIR });
  if (p === '/api/files-folder' && m === 'POST') {
    const b = await json(req);
    const to = b.standard ? DATA_DIR : path.resolve(String(b.folder || '').trim());
    if (!b.standard && !String(b.folder || '').trim()) throw bad('Type the folder to use');
    const n = FILES.move(db, filesBase(), to);
    SYNC.setMeta(db, 'filesDir', to === DATA_DIR ? null : to);
    useFiles();
    D.audit(db, user.id, 'files folder', { files: n });
    return send(res, 200, { folder: filesBase(), moved: n });
  }

  // ---------- hosted sync ----------
  if (p === '/api/sync' && m === 'GET') return send(res, 200, sync.info());
  if (p === '/api/sync/reconnect' && m === 'POST') {
    const b = await json(req);
    if (throttled(`ip:${req.socket.remoteAddress}`)) throw bad('Too many tries. Wait 15 minutes.', 429);
    if (!(await sync.reconnect(String(b.password || ''), os.hostname()))) { noteFail(`ip:${req.socket.remoteAddress}`); throw bad('That isn\'t your account password.'); }
    return send(res, 200, sync.info());
  }
  if (p === '/api/sync/now' && m === 'POST') { await sync.sync(); return send(res, 200, sync.info()); }
  if (p === '/api/sync/invite' && m === 'POST') {
    const b = await json(req);
    await sync.call('/v1/invites', { method: 'POST', json: { email: String(b.email || '').trim() } });
    return send(res, 200, { ok: true });
  }
  if (p === '/api/sync/signout' && m === 'POST') { await sync.signOut(); D.audit(db, user.id, 'sync-sign-out', {}); return send(res, 200, sync.info()); }

  // everything in one zip: spreadsheets, every document and receipt photo, and a file another copy can import
  if (p === '/api/export.zip' && m === 'GET') {
    const zip = await EXPORT.build(db, { docDir: DOC_DIR, receiptDir: RECEIPT_DIR, version: VERSION, ExcelJS: require('exceljs') });
    D.audit(db, user.id, 'export-everything', { bytes: zip.length });
    return send(res, 200, zip, 'application/zip', { 'Content-Disposition': `attachment; filename="household-budget-everything-${new Date().toLocaleDateString('en-CA')}.zip"` });
  }
  // replace the whole budget with one of those zips; the old database is kept as a copy first
  if (p === '/api/import/everything' && m === 'POST') {
    const zip = await readBody(req, 4e9);
    const backup = path.join(DATA_DIR, `finance.before-import-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
    db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
    const counts = EXPORT.restore(db, zip, { docDir: DOC_DIR, receiptDir: RECEIPT_DIR });
    if (hooks.devicesChanged) hooks.devicesChanged();
    return send(res, 200, { ok: true, counts, backup: path.basename(backup) });
  }
  if (p === '/api/audit' && m === 'GET') return send(res, 200, db.prepare('SELECT a.at, a.action, a.detail, u.display_name who FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 200').all());

  if (p === '/api/users' && m === 'POST') {
    const b = await json(req);
    const username = String(b.username || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{2,40}$/.test(username)) throw bad('Username: 2 to 40 letters, numbers, dots, dashes');
    if (!validPassword(b.password)) throw bad('Password must be at least 10 characters');
    try {
      db.prepare('INSERT INTO users (id, username, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(D.newId(db), username, String(b.displayName || username).slice(0, 60), D.hashPassword(b.password), D.now());
    } catch { throw bad('That username is taken'); }
    D.audit(db, user.id, 'add-user', username);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/password' && m === 'POST') {
    const b = await json(req);
    const row = db.prepare('SELECT pw_hash FROM users WHERE id = ?').get(user.id);
    if (!D.checkPassword(String(b.current || ''), row.pw_hash)) throw bad('Current password is wrong');
    if (!validPassword(b.next)) throw bad('New password must be at least 10 characters');
    db.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').run(D.hashPassword(b.next), user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    forgetSignedOutPhones();
    D.audit(db, user.id, 'password', '');
    const token = D.createSession(db, user.id);
    return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': sessionCookie(req, token, 30 * 86400) });
  }
  return send(res, 404, { error: 'Not found' });
}

async function serveStatic(res, p) {
  let file;
  if (p === '/vendor/chart.js') file = path.join(path.dirname(require.resolve('chart.js')), 'chart.umd.js');
  else {
    const rel = p === '/' ? 'index.html' : decodeURIComponent(p.slice(1));
    file = path.join(ROOT, 'public', rel);
    if (!file.startsWith(path.join(ROOT, 'public') + path.sep)) return send(res, 403, 'Forbidden', 'text/plain');
  }
  try { send(res, 200, await fsp.readFile(file), MIME[path.extname(file)] || 'application/octet-stream'); }
  catch { send(res, 404, 'Not found', 'text/plain'); }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/healthz') return send(res, 200, { ok: true });
    if (!p.startsWith('/api/')) return await serveStatic(res, p); // await, so a bad address (e.g. /%E0) is caught below instead of killing the process

    // Writes must come from this app's own page (blocks cross-site requests).
    if (req.method !== 'GET') {
      if (req.headers['x-requested-with'] !== 'hf') return send(res, 403, { error: 'Forbidden' });
      const origin = req.headers.origin;
      if (origin && URL.parse(origin)?.host !== req.headers.host) return send(res, 403, { error: 'Forbidden' });
    }
    const token = cookies(req).hf_session;
    const ip = req.socket.remoteAddress;

    if (p === '/api/session' && req.method === 'GET') {
      refreshSetupCode();
      const local = DESKTOP && isLoopback(req.headers.host) && /^(::ffff:)?127\.|^::1$/.test(ip || '');
      const u = D.sessionUser(db, token);
      // the phones show amounts in the budget's currency and start receipts in the one this person usually pays in
      const money = u ? { currency: D.getSettings(db).currency, myCurrency: db.prepare('SELECT currency FROM users WHERE id = ?').get(u.id)?.currency || null } : {};
      return send(res, 200, { user: u, needsSetup: !!setupCode, defaultService: SYNC.DEFAULT_SERVICE, ...money, ...(local && setupCode ? { setupCode } : {}) });
    }
    if (p === '/api/setup' && req.method === 'POST') {
      refreshSetupCode();
      const b = await json(req);
      checkSetupCode(b, ip);
      const username = String(b.username || '').trim().toLowerCase();
      if (!/^[a-z0-9._-]{2,40}$/.test(username)) throw bad('Username: 2 to 40 letters, numbers, dots, dashes');
      if (!validPassword(b.password)) throw bad('Password must be at least 10 characters');
      const id = Number(db.prepare('INSERT INTO users (id, username, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(D.newId(db), username, String(b.displayName || username).slice(0, 60), D.hashPassword(b.password), D.now()).lastInsertRowid);
      setupCode = null;
      D.setSetting(db, 'titheOn', false);   // a new budget starts without tithing; Settings turns it on
      D.audit(db, id, 'setup', username);
      return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': sessionCookie(req, D.createSession(db, id), 30 * 86400) });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const b = await json(req);
      const username = String(b.username || '').trim().toLowerCase();
      if (throttled(`ip:${ip}`) || throttled(`u:${username}`)) throw bad('Too many tries. Wait 15 minutes.', 429);
      const u = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
      let ok = u ? D.checkPassword(String(b.password || ''), u.pw_hash) : (D.checkPassword('x', D.hashPassword('y')), false);
      // with an account: the password may have been reset by email on another device. The service knows the new one.
      const mineHere = u?.cloud_account && String(u.cloud_account) === SYNC.meta(db, 'account');
      if (!ok && u?.cloud_account && SYNC.meta(db, 'slot') && !throttled(`u:${username}`)) {
        // this computer's own account, signed out by the reset: signing in again reconnects it too
        const acct = mineHere ? await sync.reconnect(String(b.password || ''), os.hostname()) : await sync.passwordAccount(username, String(b.password || ''));
        if (acct === String(u.cloud_account)) {
          ok = true; db.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').run(D.hashPassword(String(b.password)), u.id);
        }
      } else if (ok && mineHere && !SYNC.meta(db, 'token')) await sync.reconnect(String(b.password || ''), os.hostname()); // signed out on the website: back on
      if (!ok) { noteFail(`ip:${ip}`); noteFail(`u:${username}`); throw bad('Wrong username or password', 401); }
      fails.delete(`u:${username}`);
      D.audit(db, u.id, 'login', ip);
      return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': sessionCookie(req, D.createSession(db, u.id), 30 * 86400) });
    }
    // ---------- your account (the hosted service): sign in or make an account, and the rest happens by itself ----------
    if ((p === '/api/hosted/signup' || p === '/api/hosted/start') && req.method === 'POST') {
      refreshSetupCode();
      const b = await json(req);
      const signedIn = D.sessionUser(db, token);
      if (!signedIn) checkSetupCode(b, ip); // first run only
      else if (throttled(`ip:${ip}`)) throw bad('Too many tries. Wait 15 minutes.', 429);
      const email = String(b.email || '').trim().toLowerCase();
      const password = String(b.password || '');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Type your email address');
      if (p === '/api/hosted/signup') {
        await sync.signUp({ service: b.service, email, password, name: String(b.name || '').trim().slice(0, 60) || email.split('@')[0] });
        return send(res, 200, { ok: true });
      }
      if (SYNC.meta(db, 'slot')) throw bad('This computer is already signed in to an account.');
      if (SYNC.meta(db, 'token')) await sync.signOut(); // an earlier try that stopped at the question below
      let r;
      try { r = await sync.signIn({ service: b.service, email, password, deviceName: os.hostname() }); }
      catch (e) { noteFail(`ip:${ip}`); throw e; }
      const name = String(r.account.name || email.split('@')[0]).slice(0, 60);
      const pwHash = D.hashPassword(password);
      if (r.household) {
        // the account already has a budget: this computer gets it
        const hasData = db.prepare('SELECT (SELECT COUNT(*) FROM transactions) + (SELECT COUNT(*) FROM receipts) + (SELECT COUNT(*) FROM documents) AS n').get().n > 0;
        if (hasData && !b.replace) return send(res, 200, { choose: true, household: r.household.name });
        if (hasData) db.exec(`VACUUM INTO '${path.join(DATA_DIR, `finance.before-sign-in-${new Date().toISOString().replace(/[:.]/g, '-')}.db`).replace(/'/g, "''")}'`);
        await sync.join({ me: { username: email, display_name: name, pw_hash: pwHash } });
        hooks.devicesChanged();
      } else {
        // a new account: this computer's budget becomes the account's. One email and password from now on.
        let uid = signedIn?.id;
        if (uid) db.prepare('UPDATE users SET username = ?, pw_hash = ? WHERE id = ?').run(email, pwHash, uid);
        else {
          uid = Number(db.prepare('INSERT INTO users (id, username, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(D.newId(db), email, name, pwHash, D.now()).lastInsertRowid);
          D.setSetting(db, 'titheOn', false);   // a brand-new budget starts without tithing, as with setup
        }
        await sync.create({ name: 'Our budget', userId: uid });
      }
      setupCode = null;
      const u = db.prepare('SELECT id FROM users WHERE cloud_account = ?').get(SYNC.meta(db, 'account'));
      D.audit(db, u.id, 'hosted-sign-in', email);
      return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': sessionCookie(req, D.createSession(db, u.id), 30 * 86400) });
    }
    if (p === '/api/pair' && req.method === 'POST') {
      // only the phone apps pair; a web page (which always sends Origin on a POST) can't
      if (req.headers.origin) return send(res, 403, { error: 'Forbidden' });
      if (throttled(`ip:${ip}`)) throw bad('Too many tries. Wait 15 minutes.', 429);
      const b = await json(req, 4096);
      if (!pairing || pairing.expires < Date.now()) { pairing = null; throw bad('This pairing code has expired. Make a new one on the computer: Settings, Phones.', 400); }
      const given = String(b.code || '').replace(/\D/g, '');
      if (given.length !== pairing.code.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(pairing.code))) {
        noteFail(`ip:${ip}`);
        if (++pairing.wrong >= 5) pairing = null; // too many wrong guesses: the code stops working
        throw bad('That pairing code is wrong.', 401);
      }
      const userId = pairing.userId; pairing = null;
      const tok = D.createSession(db, userId, 3650);
      const name = String(b.device || 'Phone').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || 'Phone';
      db.prepare('INSERT INTO devices (user_id, name, token_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?)').run(userId, name, tokenHash(tok), D.now(), D.now());
      D.audit(db, userId, 'pair', name);
      hooks.devicesChanged();
      const u = db.prepare('SELECT id, username, display_name FROM users WHERE id = ?').get(userId);
      return send(res, 200, { ok: true, user: u }, 'application/json', { 'Set-Cookie': sessionCookie(req, tok, 3650 * 86400) });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      D.endSession(db, token);
      forgetSignedOutPhones();
      return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': sessionCookie(req, '', 0) });
    }

    const user = D.sessionUser(db, token);
    if (!user) return send(res, 401, { error: 'Please sign in' });
    noteDeviceSeen(token);
    noteAddress(req);
    const out = await api(req, res, p, user);
    if (req.method !== 'GET') kickSync();
    return out;
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    return send(res, status, { error: status === 500 ? 'Something went wrong on the server.' : e.message });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => console.log(`Household Finance listening on http://${HOST}:${PORT} (data in ${DATA_DIR})`));
  const stop = () => { server.close(); db.close(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}

module.exports = { server, db, hooks, _setupCode: () => setupCode, _pairCode: () => pairing?.code, _clearThrottle: () => fails.clear() };
