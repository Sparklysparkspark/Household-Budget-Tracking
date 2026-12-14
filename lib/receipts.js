'use strict';
// Receipts: photo + line items, linked to the expense they belong to.

const fs = require('fs');
const path = require('path');
const D = require('./db');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS receipts (
  id INTEGER PRIMARY KEY,
  tx_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
  store TEXT NOT NULL DEFAULT '',
  date TEXT,
  total REAL,
  image TEXT,
  ocr_text TEXT NOT NULL DEFAULT '',
  created_by INTEGER, created_at TEXT NOT NULL,
  updated_by INTEGER, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS receipts_tx ON receipts(tx_id);
CREATE TABLE IF NOT EXISTS receipt_items (
  id INTEGER PRIMARY KEY,
  receipt_id INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  amount REAL NOT NULL,
  subcategory TEXT NOT NULL DEFAULT 'Other'
);
-- remembered corrections: item name -> sub-category
CREATE TABLE IF NOT EXISTS item_rules (
  key TEXT PRIMARY KEY,
  subcategory TEXT NOT NULL
);
`;

const SUBCATS = [
  ['Produce', /\b(org(anic)?\s)?(apple|banana|bnna|berr|strawb|blueb|raspb|lettuce|romaine|tomato|onion|potato|pot\b|carrot|pepper|avocado|avoc|grape|orange|lemon|lime|cucumber|cuke|spinach|broccoli|mushroom|celery|garlic|fruit|veg|salad|kale|squash|pear|peach|mango|cilantro|parsley|herb|zucchini|cabbage|corn|melon|cantaloupe|pineapple|kiwi|cherr|plum|asparagus|beet|radish|ginger|yam|sweet pot|green bean|clementine|mandarin|produce)/i],
  ['Meat & seafood', /\b(chicken|chkn|beef|bf\b|pork|bacon|sausage|ham\b|turkey|steak|grnd|ground|salmon|fish|shrimp|prawn|tuna|lamb|deli|wings|meat|brisket|roast|ribs|pepperoni|salami|hot dog|wiener|cod|tilapia|scallop)/i],
  ['Dairy & eggs', /\b(milk|cheese|chs\b|chedd|mozz|parm|yogurt|yoghurt|ygt|butter|cream|egg|kefir|cottage|feta|brie|sour cr|half & half)/i],
  ['Bakery', /\b(bread|brd\b|bagel|bun|tortilla|wrap\b|muffin|croissant|cake|pita|loaf|baguette|roll|naan|donut|doughnut|pastry|sourdough)/i],
  ['Frozen', /\b(frozen|frz|ice cream|gelato|pizza|popsicle|fz\b)/i],
  ['Snacks & sweets', /\b(chip|cookie|candy|chocolate|choc|cracker|popcorn|gum\b|snack|pretzel|dessert|gummy|granola bar|bar\b|nuts?\b|trail mix|licorice|jerky)/i],
  ['Drinks', /\b(juice|pop\b|soda|coffee|tea\b|water|kombucha|sparkling|cola|drink|gatorade|energy|lemonade|perrier|bubly)/i],
  ['Alcohol', /\b(wine|beer|vodka|whisk|cider|liquor|rum\b|gin\b|tequila|lager|ipa\b|seltzer)/i],
  ['Pantry', /\b(rice|pasta|spaghetti|flour|sugar|oil\b|olive|sauce|spice|salt|cereal|oat|bean|lentil|soup|canned|peanut|honey|syrup|vinegar|noodle|broth|stock|ketchup|mayo|mustard|jam\b|salsa|seasoning|baking|yeast|quinoa|tomato paste|crushed tom|coconut milk|soy sauce|pb\b)/i],
  ['Household', /\b(paper towel|towel|toilet|bath tissue|tissue|kleenex|detergent|dish soap|dishwasher|foil|ziploc|bags?\b|cleaner|garbage|trash|sponge|plastic wrap|battery|batteries|bleach|lysol|light bulb|candle|napkin)/i],
  ['Personal care', /\b(shampoo|toothpaste|tooth|deodorant|razor|lotion|conditioner|floss|vitamin|medicine|tylenol|advil|soap|body wash|sunscreen|makeup|cosmetic|pharma|bandage)/i],
  ['Baby & kids', /\b(diaper|wipes|formula|baby|toddler)/i],
  ['Pet', /\b(dog|cat\b|pet\b|kibble|litter)/i],
];
const SUBCAT_NAMES = [...SUBCATS.map((s) => s[0]), 'Other'];

const itemKey = (name) => String(name || '').toUpperCase().replace(/[0-9$.@%]+/g, ' ').replace(/\b(KG|LB|EA|PK|CT|G|ML|L)\b/g, ' ').replace(/[^A-Z ]+/g, ' ').replace(/\s+/g, ' ').trim();

function init(db, dataDir) {
  db.exec(SCHEMA);
  const dir = path.join(dataDir, 'receipts');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function subcategoryFor(db, name) {
  const rule = db.prepare('SELECT subcategory FROM item_rules WHERE key = ?').get(itemKey(name));
  if (rule) return rule.subcategory;
  for (const [n, re] of SUBCATS) if (re.test(name)) return n;
  return 'Other';
}

// Which expense does this receipt belong to? Same amount (or a bit more, for a
// tip), a few days either side (banks post late), and a similar store name.
function candidates(db, r, limit = 5) {
  if (!r.date && r.total == null) return [];
  const rows = db.prepare(`SELECT t.id, t.date, t.description, t.amount, t.category_id, c.name category,
      (SELECT COUNT(*) FROM receipts x WHERE x.tx_id = t.id AND x.id != ?) has_receipt
    FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.kind = 'expense' AND t.date BETWEEN date(?, '-4 day') AND date(?, '+7 day')`).all(r.id || 0, r.date || '1900-01-01', r.date || '2999-01-01');
  const storeToks = String(r.store || '').toUpperCase().split(/[^A-Z]+/).filter((w) => w.length >= 3);
  const scored = [];
  for (const t of rows) {
    let score = 0;
    if (r.total != null) {
      const d = t.amount - r.total;
      if (Math.abs(d) <= 0.011) score += 100;
      else if (d > 0 && d <= r.total * 0.25) score += 55; // tip or cash back
      else if (Math.abs(d) <= Math.max(1, r.total * 0.02)) score += 40;
      else continue;
    }
    const desc = t.description.toUpperCase();
    if (storeToks.some((w) => desc.includes(w))) score += 35;
    if (r.date) score -= Math.abs((Date.parse(t.date) - Date.parse(r.date)) / 864e5) * 4;
    if (t.has_receipt) score -= 60;
    scored.push({ ...t, score: Math.round(score) });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

const IMAGE_TYPES = [
  ['jpg', (b) => b[0] === 0xff && b[1] === 0xd8],
  ['png', (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47],
  ['heic', (b) => b.slice(4, 12).toString('latin1').startsWith('ftyphe') || b.slice(4, 12).toString('latin1').startsWith('ftypmif')],
];

function cleanItems(db, items) {
  return (Array.isArray(items) ? items : []).slice(0, 300).map((i) => ({
    name: String(i.name || '').trim().slice(0, 120),
    amount: Math.round(Number(i.amount) * 100) / 100,
    subcategory: SUBCAT_NAMES.includes(i.subcategory) || (typeof i.subcategory === 'string' && i.subcategory.trim()) ? String(i.subcategory).trim().slice(0, 40) : null,
  })).filter((i) => i.name && Number.isFinite(i.amount)).map((i) => ({ ...i, subcategory: i.subcategory || subcategoryFor(db, i.name) }));
}

function setItems(db, receiptId, items, learn) {
  const before = new Map(db.prepare('SELECT name, subcategory FROM receipt_items WHERE receipt_id = ?').all(receiptId).map((i) => [itemKey(i.name), i.subcategory]));
  db.prepare('DELETE FROM receipt_items WHERE receipt_id = ?').run(receiptId);
  const ins = db.prepare('INSERT INTO receipt_items (receipt_id, name, amount, subcategory) VALUES (?, ?, ?, ?)');
  for (const i of items) {
    ins.run(receiptId, i.name, i.amount, i.subcategory);
    const k = itemKey(i.name);
    // a sub-category you changed by hand is remembered for that item next time
    if (learn && k && before.has(k) && before.get(k) !== i.subcategory) db.prepare('INSERT INTO item_rules (key, subcategory) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET subcategory = excluded.subcategory').run(k, i.subcategory);
  }
}

function get(db, id) {
  const r = db.prepare('SELECT id, tx_id, store, date, total, image IS NOT NULL has_image, created_by, created_at, updated_at FROM receipts WHERE id = ?').get(id);
  if (!r) return null;
  r.items = db.prepare('SELECT id, name, amount, subcategory FROM receipt_items WHERE receipt_id = ? ORDER BY id').all(id);
  return r;
}

function list(db) {
  const rs = db.prepare('SELECT id, tx_id, store, date, total, image IS NOT NULL has_image, created_by, created_at FROM receipts ORDER BY COALESCE(date, created_at) DESC').all();
  const items = db.prepare('SELECT receipt_id, name, amount, subcategory FROM receipt_items ORDER BY id').all();
  const by = new Map(); for (const i of items) { if (!by.has(i.receipt_id)) by.set(i.receipt_id, []); by.get(i.receipt_id).push(i); }
  for (const r of rs) r.items = by.get(r.id) || [];
  return rs;
}

function create(db, dir, body, userId) {
  let image = null, buf = null;
  if (body.image) {
    buf = Buffer.from(String(body.image).replace(/^data:[^,]+,/, ''), 'base64');
    const type = IMAGE_TYPES.find(([, test]) => test(buf));
    if (!type) throw Object.assign(new Error('The photo must be a JPEG, PNG or HEIC image.'), { status: 400 });
    image = type[0];
  }
  const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : null;
  const total = body.total == null || body.total === '' ? null : Math.round(Number(body.total) * 100) / 100;
  const stamp = D.now();
  const id = D.tx(db, () => {
    const rid = Number(db.prepare('INSERT INTO receipts (store, date, total, ocr_text, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(String(body.store || '').slice(0, 120), date, Number.isFinite(total) ? total : null, String(body.ocr_text || '').slice(0, 20000), userId, stamp, userId, stamp).lastInsertRowid);
    setItems(db, rid, cleanItems(db, body.items), false);
    if (buf) {
      const file = `${rid}.${image}`;
      fs.writeFileSync(path.join(dir, file), buf, { mode: 0o600 });
      db.prepare('UPDATE receipts SET image = ? WHERE id = ?').run(file, rid);
    }
    return rid;
  });
  const r = get(db, id);
  let linked = null;
  const cands = candidates(db, r);
  const txId = body.tx_id ? Number(body.tx_id) : null;
  if (txId) linked = txId;
  else if (cands[0] && cands[0].score >= 120 && (!cands[1] || cands[1].score < cands[0].score - 30)) linked = cands[0].id; // one clear match
  if (linked) db.prepare('UPDATE receipts SET tx_id = ? WHERE id = ?').run(linked, id);
  D.audit(db, userId, 'receipt-add', { id, linked });
  return { receipt: get(db, id), candidates: cands, autoLinked: !txId && !!linked };
}

function update(db, id, body, userId) {
  const r = db.prepare('SELECT * FROM receipts WHERE id = ?').get(id);
  if (!r) throw Object.assign(new Error('Not found'), { status: 404 });
  D.tx(db, () => {
    const next = {
      tx_id: 'tx_id' in body ? (body.tx_id ? Number(body.tx_id) : null) : r.tx_id,
      store: 'store' in body ? String(body.store || '').slice(0, 120) : r.store,
      date: 'date' in body ? (/^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : null) : r.date,
      total: 'total' in body ? (body.total === '' || body.total == null ? null : Math.round(Number(body.total) * 100) / 100) : r.total,
    };
    db.prepare('UPDATE receipts SET tx_id = ?, store = ?, date = ?, total = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(next.tx_id, next.store, next.date, next.total, userId, D.now(), id);
    if ('items' in body) setItems(db, id, cleanItems(db, body.items), true);
  });
  D.audit(db, userId, 'receipt-edit', { id, fields: Object.keys(body) });
  return get(db, id);
}

function remove(db, dir, id, userId) {
  const r = db.prepare('SELECT image FROM receipts WHERE id = ?').get(id);
  if (!r) return;
  db.prepare('DELETE FROM receipts WHERE id = ?').run(id);
  if (r.image) fs.rmSync(path.join(dir, path.basename(r.image)), { force: true });
  D.audit(db, userId, 'receipt-delete', { id });
}

function imagePath(db, dir, id) {
  const r = db.prepare('SELECT image FROM receipts WHERE id = ?').get(id);
  return r && r.image ? path.join(dir, path.basename(r.image)) : null;
}

module.exports = { init, candidates, create, update, remove, list, get, imagePath, subcategoryFor, SUBCAT_NAMES, itemKey };
