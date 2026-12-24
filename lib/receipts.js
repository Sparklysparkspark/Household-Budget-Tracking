'use strict';
// Receipts: photo + line items, linked to the expense they belong to.

const fs = require('fs');
const FILES = require('./files');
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
-- your grocery buckets (Produce, Household supplies, ...), each with an optional monthly budget
CREATE TABLE IF NOT EXISTS item_buckets (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  budget REAL,
  sort INTEGER NOT NULL DEFAULT 0,
  builtin TEXT,
  priority TEXT NOT NULL DEFAULT 'essential' -- essential | treat | other: essentials are funded first
);
-- remembered corrections: item name (or "#<store item number>") -> bucket
CREATE TABLE IF NOT EXISTS item_rules (
  key TEXT PRIMARY KEY,
  subcategory TEXT NOT NULL
);
`;

// keyword guesses, used when nothing better is known (keyed by the built-in bucket)
const KEYWORDS = [
  // fees, deposits and instant-savings lines (Costco "TPD/1769797") go with the item above them
  ['other', /\b(enviro|deposit|depost|eco fee|fee|recycling|tpd)\b/i],
  // cheese-and-crackers board: specialty cheeses, crackers, cured meats (everyday cheddar, mozza and parmesan stay in dairy)
  ['charcuterie', /\b(brie\b|camembert|gouda|havarti|manchego|gruy[eè]re|gruy\b|emmental|fontina|goat ?ch|chevre|ch[eè]vre|blue ch|bleu\b|stilton|gorgonzola|roquefort|boursin|triple cr|cranberry ch|wensleydale|burrata|halloumi|crackers?\b|crkrs?\b|triscuit|trisc|tris\b|tris(rose|bal|smo)|altius|raincoast|crisps\b|salami|prosciutto|prcutto|soppressata|capicola|capocollo|coppa\b|charcut|calabrese|genoa|olives\b)/i],
  ['produce', /(blackberr|blueberr|strawberr|raspberr|leafblend)/i],
  // strong signals, checked before the fruit and veg words below (RASPBERRY JAM is pantry, not produce)
  ['pantry', /\b(egg ?n(oo)?dles|thck egg|italian(?! ?saus)|dressing|coconut milk|peanut butter|nut butter|montr(ea)?l steak|steak spice|tom(ato)? paste|plum tomato|crushed tom|diced tom|nn tomato|nnni tomato)/i],
  ['dairy', /\b(chs\b|cheese|chese|chedd|chd\b|brie\b|feta\b|gouda|mozza?|cottage|cotiage|ricotta|havarti|parmesan|krema|yogh?urt|ygt\b|kefir|lac free|lactose|skim|2% ?mf|milk\b|btr\b|butter\b|egg|doz eggs|dairy|cream cheese|sour cream)/i],
  ['alcohol', /\b(wine|sauv|blanc|viognier|syrah|grenach|bordeaux|cab\b|bella cab|cabernet|merlot|pinot|chardonnay|riesling|prosecco|guinness|beer|lager|ale\b|ipa\b|vodka|whisk|rum\b|gin\b|tequila|cider\b|seltzer)/i],
  ['pantry', /(gv ?fusilli|fusilli|ramen|rmkn\b)|\b(jam\b|jelly|preserves|marmalade|pesto|honey(?!dew)|hony|syrup|bbq sauce|sweet baby ray|sambal|salsa|cumin|paprika|oregano|turmeric|cinnamon|peppe?rcorn|pepprcorn|blk pepper|black pepper|spice|seasoning|spaghetti|penne|fusilli|cavatappi|macaroni|shells\b|rigate|linguine|lasagna|noodles?|ndles|ramen|rame\b|kidne?y|kidny|navy bean|blk beans|black beans|chi?ck ?peas|chck peas|blackeye|lentil|beans?\b|canola|olive|oli\b|evo\b|vinegar|vngr|aplcidr|mustard|dijon|ketchup|mayo|sugar|molasses|oats?\b|bran\b|rice\b|quinoa|flour|panko|crumbs|crmbs|raisin|sultana|coconut|decoco|lychee|cocoa|vanilla|chipits|choc chips|baking|yeast|broth|stock\b|soup|soy sauce)/i],
  ['snacks', /\b(triscuit|trisc|tris\b|tris(rose|bal|smo)|seaweed|kettle|chips?\b|que pasa|tortilla chips|crackers?|pudding|brookside|almonds?|cashews?|pistachio|nuts?\b|jerky|fruit snack|trail mix|putters|cookies?)/i],
  ['drinks', /\b(juice|kombucha|smoothie|lemonade|iced tea|tea\b|perrier|drnk|drink|coffee|espresso|pop\b|soda|sparkling)/i],
  ['bakery', /\b(baguet|srdgh|sourdough|bun\b|buns\b|naan|bagels?|croissant|tortillas?|pita|bread)/i],
  ['meat', /\b(panini pack|chorizo|b\/s|breast|prcutto|prosciutto|roti chicken|rotisserie|stew beef|steak\b|lamb|thighs?)/i],
  ['household', /\b(tote|storage|drano|ziplo|foil|paper towel|bath tissue|garbage|detergent|dish ?pac)/i],
  ['produce', /\b(org(anic)?\s)?(banan|sunrise appl|sweet pe\b|thyme|sage\b|rosemary|basil\b|grps\b|kini\b|leaf ?blend|spring mix|chayo|brocc|shallot|jal[ae]pe|dill\b|mint\b|prsly|honeydew|scallion|green onion|bok choy|choy\b|bellas?\b|portobello|shiitake|leek|fennel|envy\b|ambrosia|ambrosia|gala\b|fuji|honeycrisp|granny smith|spartan|app\b|prune|dates\b|figs?\b|apple|banana|bnna|berr|strawb|blueb|raspb|lettuce|romaine|tomato|onion|potato|pot\b|carrot|pepper|avocado|avoc|grape|orange|lemon|lime|cucumber|cuke|spinach|broccoli|mushroom|celery|garlic|fruit|veg|salad|kale|squash|pear|peach|mango|cilantro|parsley|herb|zucchini|cabbage|corn|melon|cantaloupe|pineapple|kiwi|cherr|plum|asparagus|beet|radish|ginger|yam|sweet pot|green bean|clementine|mandarin|produce)/i],
  ['meat', /\b(snapper|halibut|trout|basa\b|sole\b|mahi|tilapia|haddock|pollock|strip ?loin|ribeye|rib eye|back ribs|drumstick|thigh|eye of round|round\b|sirloin|tenderloin|loin\b|saus|chops?\b|burger|patt(y|ies)|meatball|bison|duck|pulled pork|chicken|chkn|beef|bf\b|pork|bacon|sausage|ham\b|turkey|steak|grnd|ground|salmon|fish|shrimp|prawn|tuna|lamb|deli|wings|meat|brisket|roast|ribs|pepperoni|salami|hot dog|wiener|cod|tilapia|scallop)/i],
  ['dairy', /\b(jack\b|colby|swiss|gouda|havarti|ricotta|mascarpone|marble chs|string chs|milk|cheese|chs\b|chedd|mozz|parm|yogurt|yoghurt|ygt|butter|cream|egg|kefir|cottage|feta|brie|sour cr|half & half)/i],
  ['bakery', /\b(ciabatta|cbtta|focaccia|brioche|bread|brd\b|bagel|bun|tortilla|wrap\b|muffin|croissant|cake|pita|loaf|baguette|roll|naan|donut|doughnut|pastry|sourdough)/i],
  ['frozen', /\b(wonton|dumpling|perog|potsticker|nugget|gyoza|samosa|spring roll|frozen|frz|ice cream|gelato|pizza|popsicle|fz\b)/i],
  ['snacks', /\b(tobler|stroopwaf|s'?mores|shortbr|caramel|cara\b|biscotti|wafer|truffle|chip|cookie|candy|chocolate|choc|cracker|popcorn|gum\b|snack|pretzel|dessert|gummy|granola bar|bar\b|nuts?\b|trail mix|licorice|jerky)/i],
  ['drinks', /\b(juice|pop\b|soda|coffee|tea\b|water|kombucha|sparkling|cola|drink|gatorade|energy|lemonade|perrier|bubly)/i],
  ['alcohol', /\b(wine|beer|vodka|whisk|cider|liquor|rum\b|gin\b|tequila|lager|ipa\b|seltzer)/i],
  ['pantry', /\b(vanilla|panko|crumbs|bcrumb|cocoa|baking soda|baking powder|gnocchi|cheerio|crunch\b|cereal|oatmeal|granola\b|crackers? mix|tortellini|ravioli|rice|pasta|spaghetti|flour|sugar|oil\b|olive|sauce|spice|salt|cereal|oat|bean|lentil|soup|canned|peanut|honey|syrup|vinegar|noodle|broth|stock|ketchup|mayo|mustard|jam\b|salsa|seasoning|baking|yeast|quinoa|tomato paste|crushed tom|coconut milk|soy sauce|pb\b)/i],
  ['household', /\b(ziplo|zip ?top|dish ?pac|dishwasher pac|3m\b|command strip|strips\b|wrap film|parchment|paper towel|towel|toilet|bath tissue|tissue|kleenex|detergent|dish soap|dishwasher|foil|ziploc|bags?\b|cleaner|garbage|trash|sponge|plastic wrap|battery|batteries|bleach|lysol|light bulb|candle|napkin)/i],
  ['personal', /\b(shampoo|toothpaste|tooth|deodorant|razor|lotion|conditioner|floss|vitamin|medicine|tylenol|advil|soap|body wash|sunscreen|makeup|cosmetic|pharma|bandage)/i],
  ['baby', /\b(diaper|wipes|formula|baby|toddler)/i],
  ['pet', /\b(dog|cat\b|pet\b|kibble|litter)/i],
];
const DEFAULT_BUCKETS = [
  ['produce', 'Produce', 'Fresh fruit, vegetables and herbs'],
  ['meat', 'Meat & seafood', 'Fresh or frozen meat, poultry, fish and deli meat'],
  ['dairy', 'Dairy & eggs', 'Milk, cream, everyday cheese (cheddar, mozzarella, parmesan), yogurt, butter, eggs'],
  ['charcuterie', 'Charcuterie', 'Cheese and crackers: specialty cheeses (brie, gouda, goat, blue), crackers, cured meats for the board (salami, prosciutto), olives'],
  ['bakery', 'Bakery & bread', 'Bread, buns, bagels, tortillas, croissants, baked goods'],
  ['frozen', 'Frozen', 'Frozen meals, pizza, frozen fruit and vegetables, ice cream'],
  ['pantry', 'Pantry', 'Shelf-stable cooking and baking food: rice, pasta, cereal, oats, canned soup, sauces, oil, peanut butter, syrup, spices, flour, breadcrumbs, vanilla'],
  ['snacks', 'Snacks & sweets', 'Chips, cookies, candy, chocolate, granola and snack bars, nuts'],
  ['drinks', 'Drinks', 'Juice, pop, sparkling water, coffee, tea'],
  ['alcohol', 'Alcohol', 'Beer, wine, spirits, cider'],
  ['household', 'Household supplies', 'Cleaning products, laundry and dishwasher detergent, paper towel, toilet paper, garbage bags, foil'],
  ['personal', 'Personal care', 'Toothpaste, shampoo, body wash, soap, deodorant, medicine, vitamins'],
  ['baby', 'Baby & kids', 'Diapers, wipes, baby food, formula'],
  ['pet', 'Pet', 'Pet food and supplies'],
  ['other', 'Other', 'Clothing, electronics, toys, bottle deposits, environmental fees, anything else'],
];
const OTHER = 'Other';

const itemKey = (name) => String(name || '').toUpperCase().replace(/[0-9$.@%]+/g, ' ').replace(/\b(KG|LB|EA|PK|CT|G|ML|L)\b/g, ' ').replace(/[^A-Z ]+/g, ' ').replace(/\s+/g, ' ').trim();

function init(db, dataDir) {
  db.exec(SCHEMA);
  D.addColumn(db, 'receipt_items', 'code', 'TEXT');
  D.addColumn(db, 'receipts', 'biz_entity', 'INTEGER');
  // the phone's id for one scan: a retry whose reply got lost is the same receipt, not a new one
  D.addColumn(db, 'receipts', 'client_id', 'TEXT');
  // a receipt from abroad: its currency, its total there and the rate (total and item amounts are converted)
  D.addColumn(db, 'receipts', 'currency', 'TEXT');
  D.addColumn(db, 'receipts', 'orig_total', 'REAL');
  D.addColumn(db, 'receipts', 'fx_rate', 'REAL');
  // tax lines as printed (JSON [{name, amount}]) and the GST/HST among them, which is what can be claimed back
  D.addColumn(db, 'receipts', 'taxes', 'TEXT');
  D.addColumn(db, 'receipts', 'gst', 'REAL');
  D.addColumn(db, 'receipt_items', 'biz', 'TEXT');
  // an item can go to one of the normal spending categories (e.g. clothing on a grocery run)
  D.addColumn(db, 'receipt_items', 'category_id', 'INTEGER');
  D.addColumn(db, 'item_rules', 'category_id', 'INTEGER');
  if (!db.prepare('PRAGMA table_info(item_buckets)').all().some((c) => c.name === 'priority')) {
    db.exec("ALTER TABLE item_buckets ADD COLUMN priority TEXT NOT NULL DEFAULT 'essential'");
    db.exec("UPDATE item_buckets SET priority = 'treat' WHERE builtin IN ('snacks', 'alcohol')");
    db.exec("UPDATE item_buckets SET priority = 'other' WHERE builtin = 'other'");
  }
  if (!db.prepare('SELECT COUNT(*) n FROM item_buckets').get().n) {
    const ins = db.prepare('INSERT INTO item_buckets (name, description, sort, builtin, priority) VALUES (?, ?, ?, ?, ?)');
    DEFAULT_BUCKETS.forEach(([key, name, desc], i) => ins.run(name, desc, i, key, key === 'other' ? 'other' : ['snacks', 'alcohol', 'charcuterie'].includes(key) ? 'treat' : 'essential'));
    D.setSetting(db, 'bucket_charcuterie', true);
    // names used before buckets could be edited
    for (const [from, to] of [['Bakery', 'Bakery & bread'], ['Household', 'Household supplies']]) {
      db.prepare('UPDATE receipt_items SET subcategory = ? WHERE subcategory = ?').run(to, from);
      db.prepare('UPDATE item_rules SET subcategory = ? WHERE subcategory = ?').run(to, from);
    }
  }
  // added later: give existing households the Charcuterie bucket once (after Dairy). Deleting it keeps it gone.
  if (!D.getSettings(db).bucket_charcuterie) {
    if (!db.prepare("SELECT 1 FROM item_buckets WHERE builtin = 'charcuterie' OR name = 'Charcuterie' COLLATE NOCASE").get()) {
      const dairy = db.prepare("SELECT sort FROM item_buckets WHERE builtin = 'dairy'").get();
      const at = dairy ? dairy.sort + 1 : db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 s FROM item_buckets').get().s;
      db.prepare('UPDATE item_buckets SET sort = sort + 1 WHERE sort >= ?').run(at);
      const [, name, desc] = DEFAULT_BUCKETS.find(([k]) => k === 'charcuterie');
      db.prepare("INSERT INTO item_buckets (name, description, sort, builtin, priority) VALUES (?, ?, ?, 'charcuterie', 'treat')").run(name, desc, at);
    }
    D.setSetting(db, 'bucket_charcuterie', true);
  }
  const dir = path.join(dataDir, 'receipts');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------- buckets ----------
const buckets = (db) => db.prepare('SELECT id, name, description, budget, sort, builtin, priority FROM item_buckets ORDER BY sort, id').all();
const bucketNames = (db) => buckets(db).map((b) => b.name);
const { bad } = D;

function addBucket(db, body, userId) {
  const name = String(body.name || '').trim().slice(0, 40);
  if (!name) throw bad('Give the bucket a name');
  if (db.prepare('SELECT 1 FROM item_buckets WHERE name = ?').get(name)) throw bad('There is already a bucket with that name');
  const sort = (db.prepare('SELECT MAX(sort) m FROM item_buckets WHERE builtin IS NOT \'other\' OR builtin IS NULL').get().m ?? -1) + 1;
  db.prepare('UPDATE item_buckets SET sort = sort + 1 WHERE sort >= ?').run(sort);
  const id = Number(db.prepare('INSERT INTO item_buckets (id, name, description, budget, sort) VALUES (?, ?, ?, ?, ?)').run(D.newId(db), name, String(body.description || '').slice(0, 300), budgetOf(body.budget), sort).lastInsertRowid);
  D.audit(db, userId, 'bucket-add', name);
  return id;
}
const budgetOf = (v) => (v === '' || v == null ? null : Number.isFinite(+v) && +v >= 0 ? Math.round(+v * 100) / 100 : (() => { throw bad('Budget must be a number'); })());

function updateBucket(db, id, body, userId) {
  const b = db.prepare('SELECT * FROM item_buckets WHERE id = ?').get(id);
  if (!b) throw bad('Not found', 404);
  D.tx(db, () => {
    if ('name' in body) {
      const name = String(body.name || '').trim().slice(0, 40);
      if (!name) throw bad('Give the bucket a name');
      if (b.builtin === 'other' && name !== b.name) throw bad('"Other" can\'t be renamed');
      if (name.toLowerCase() !== b.name.toLowerCase() && db.prepare('SELECT 1 FROM item_buckets WHERE name = ?').get(name)) throw bad('There is already a bucket with that name');
      db.prepare('UPDATE item_buckets SET name = ? WHERE id = ?').run(name, id);
      db.prepare('UPDATE receipt_items SET subcategory = ? WHERE subcategory = ?').run(name, b.name);
      db.prepare('UPDATE item_rules SET subcategory = ? WHERE subcategory = ?').run(name, b.name);
    }
    if ('description' in body) db.prepare('UPDATE item_buckets SET description = ? WHERE id = ?').run(String(body.description || '').slice(0, 300), id);
    if ('budget' in body) db.prepare('UPDATE item_buckets SET budget = ? WHERE id = ?').run(budgetOf(body.budget), id);
    if ('priority' in body) {
      if (!['essential', 'treat', 'other'].includes(body.priority)) throw bad('Priority must be essential, treat or other');
      db.prepare('UPDATE item_buckets SET priority = ? WHERE id = ?').run(body.priority, id);
    }
    if ('move' in body) {
      const all = buckets(db).filter((x) => x.builtin !== 'other');
      const i = all.findIndex((x) => x.id === id), j = i + (body.move < 0 ? -1 : 1);
      if (i >= 0 && j >= 0 && j < all.length) { [all[i], all[j]] = [all[j], all[i]]; all.forEach((x, k) => db.prepare('UPDATE item_buckets SET sort = ? WHERE id = ?').run(k, x.id)); }
      db.prepare("UPDATE item_buckets SET sort = 9999 WHERE builtin = 'other'").run();
    }
  });
  D.audit(db, userId, 'bucket-edit', { id, fields: Object.keys(body) });
}

function deleteBucket(db, id, userId) {
  const b = db.prepare('SELECT * FROM item_buckets WHERE id = ?').get(id);
  if (!b) return;
  if (b.builtin === 'other') throw bad('"Other" can\'t be removed');
  const other = otherName(db);
  D.tx(db, () => {
    db.prepare('UPDATE receipt_items SET subcategory = ? WHERE subcategory = ?').run(other, b.name);
    db.prepare('DELETE FROM item_rules WHERE subcategory = ?').run(b.name);
    db.prepare('DELETE FROM item_buckets WHERE id = ?').run(id);
  });
  D.audit(db, userId, 'bucket-delete', b.name);
}
const otherName = (db) => (db.prepare("SELECT name FROM item_buckets WHERE builtin = 'other'").get() || { name: OTHER }).name;

// Best bucket for an item: a correction you made before (by store item number,
// then by name), then the phone's suggestion, then keyword guesses.
// ---- learning from items you've already sorted ----
// Words that say little about what an item is (brands, sizes, "organic").
// brand prefixes, sizes and the tax codes stores print after an item (Superstore's MRJ, GMRJ, RQ)
// say nothing about what an item is, so learning ignores them
const STOP = new Set(['MRJ', 'GMRJ', 'HRJ', 'RQ', 'GPNRJ', 'NN', 'NO', 'NAME', 'PC', 'GV', 'CHR', 'LB', 'KG', 'EA', 'CT', 'KS', 'KIRKLAND', 'SIGNATURE', 'ORG', 'ORGANIC', 'THE', 'AND', 'WITH', 'FOR', 'MINI', 'LARGE', 'SMALL', 'PACK', 'BIG', 'NEW', 'FRESH', 'EACH', 'PCS', 'BULK', 'ASSORTED', 'ASST', 'VALUE']);
const words = (name) => [...new Set(itemKey(name).split(' ').filter((w) => w.length >= 3 && !STOP.has(w) && !/\d/.test(w)))];
/** Word -> where items with that word went. Your own choices count 3x; other sorted items 1x. */
function learnedModel(db) {
  const other = otherName(db);
  const model = new Map();
  const add = (name, label, w) => { for (const t of words(name)) { const m = model.get(t) || new Map(); m.set(label, (m.get(label) || 0) + w); model.set(t, m); } };
  for (const r of db.prepare("SELECT key, subcategory, category_id FROM item_rules WHERE key NOT LIKE '#%'").all()) add(r.key, r.category_id != null ? `cat:${r.category_id}` : r.subcategory, 3);
  for (const i of db.prepare('SELECT name, subcategory, category_id FROM receipt_items').all()) {
    const label = i.category_id != null ? `cat:${i.category_id}` : i.subcategory;
    if (label !== other) add(i.name, label, 1);
  }
  return model;
}
/** The bucket ("Produce") or category ("cat:12") similar items went to, when the evidence is clear. */
function learnedGuess(model, name) {
  const known = words(name).filter((t) => model.has(t));
  if (!known.length) return null;
  const score = new Map(); let support = 0;
  for (const t of known) {
    const m = model.get(t); const total = [...m.values()].reduce((a, v) => a + v, 0); support += total;
    for (const [label, w] of m) score.set(label, (score.get(label) || 0) + w / total);
  }
  const [best, s] = [...score.entries()].sort((a, b) => b[1] - a[1])[0];
  return s / known.length >= 0.75 && support >= 2 ? best : null;
}

function subcategoryFor(db, name, code, suggested, model) {
  const names = bucketNames(db);
  const rule = (code && db.prepare('SELECT subcategory FROM item_rules WHERE key = ?').get('#' + code)) || db.prepare('SELECT subcategory FROM item_rules WHERE key = ?').get(itemKey(name));
  if (rule && names.includes(rule.subcategory)) return rule.subcategory;
  if (KEYWORDS[0][1].test(name)) return otherName(db); // fees and bottle deposits
  // like items you've sorted before (by their words), ahead of the phone's guess and the keyword list
  const g = learnedGuess(model || learnedModel(db), name);
  if (g && !g.startsWith('cat:') && names.includes(g)) return g;
  if (suggested && names.includes(suggested)) return suggested;
  const byKey = new Map(buckets(db).filter((b) => b.builtin).map((b) => [b.builtin, b.name]));
  for (const [key, re] of KEYWORDS) if (re.test(name) && byKey.has(key)) return byKey.get(key);
  return otherName(db);
}

// Which expense does this receipt belong to? Same amount (or a bit more, for a
// tip), a few days either side (banks post late), and a similar store name.
// The dates a receipt's printed date could really be: as read, day and month swapped (26/08/06 vs 26/06/08),
// and the year one either side (a faint 6 read as a 5).
function dateReadings(date) {
  if (!date) return [];
  const [y, m, d] = date.split('-').map(Number);
  const out = [date, `${y - 1}-${date.slice(5)}`, `${y + 1}-${date.slice(5)}`];
  if (d <= 12 && d !== m) out.push(`${y}-${String(d).padStart(2, '0')}-${String(m).padStart(2, '0')}`);
  return out.filter((x) => !Number.isNaN(Date.parse(x)));
}

// Charges a receipt could belong to, best first. Near its date (or another reading of it) any charge close to its total
// counts; further away, only one for exactly its total, marked far (offered, never linked on its own).
function candidates(db, r, limit = 5) {
  if (!r.date && r.total == null) return [];
  const readings = dateReadings(r.date);
  const days = (a, b) => Math.abs((Date.parse(a) - Date.parse(b)) / 864e5);
  const near = (t) => !r.date || readings.some((x) => { const dd = (Date.parse(t.date) - Date.parse(x)) / 864e5; return dd >= -4 && dd <= 7; });
  const rows = db.prepare(`SELECT t.id, t.date, t.description, t.amount, t.category_id, t.source, c.name category,
      (SELECT COUNT(*) FROM receipts x WHERE x.tx_id = t.id AND x.id != ?) has_receipt
    FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.kind = 'expense' AND (${readings.map(() => "t.date BETWEEN date(?, '-4 day') AND date(?, '+7 day')").join(' OR ') || '1'}
      OR (? IS NOT NULL AND ABS(t.amount - ?) <= 0.011))`).all(r.id || 0, ...readings.flatMap((x) => [x, x]), r.total ?? null, r.total ?? 0);
  const storeToks = String(r.store || '').toUpperCase().split(/[^A-Z]+/).filter((w) => w.length >= 3);
  const scored = [];
  for (const t of rows) {
    const isNear = near(t);
    let score = 0;
    if (r.total != null) {
      const d = t.amount - r.total;
      if (Math.abs(d) <= 0.011) score += 100;
      else if (!isNear) continue;
      else if (d > 0 && d <= r.total * 0.25) score += 55; // tip or cash back
      else if (Math.abs(d) <= Math.max(1, r.total * 0.02)) score += 40;
      else continue;
    }
    const desc = t.description.toUpperCase();
    if (storeToks.some((w) => desc.includes(w))) score += 35;
    if (r.date) score -= Math.min(...readings.map((x) => days(t.date, x))) * 4 + (readings.some((x) => days(t.date, x) <= 7 && x !== r.date) && days(t.date, r.date) > 7 ? 10 : 0);
    if (!isNear) score = Math.min(score, 100) - 40;
    if (t.has_receipt) score -= 60;
    if (t.source === 'receipt') score -= 30; // made from a receipt, not from the bank
    scored.push({ ...t, far: !isNear, score: Math.round(score) });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

const clearMatch = (c) => (c[0] && !c[0].far && c[0].score >= 120 && (!c[1] || c[1].score < c[0].score - 30) ? c[0].id : null); // one clear match, near its date

// Tax lines sent with a receipt: at most 10, each a short name and an amount. Only GST and HST (TPS/TVH in
// French) can be claimed back as input tax credits; PST, RST and QST are kept for show but not counted.
// A receipt in another currency has no Canadian GST.
function cleanTaxes(list, foreign) {
  const taxes = (Array.isArray(list) ? list : []).slice(0, 10)
    .map((t) => ({ name: String(t?.name || 'Tax').trim().slice(0, 40) || 'Tax', amount: Math.round(Number(t?.amount) * 100) / 100 }))
    .filter((t) => Number.isFinite(t.amount) && t.amount >= 0 && t.amount < 1e6);
  const claimable = taxes.filter((t) => /\b(gst|hst|tps|tvh)\b/i.test(t.name) && !/\b(pst|qst|tvq|rst)\b/i.test(t.name));
  const gst = foreign || !claimable.length ? null : Math.round(claimable.reduce((a, t) => a + t.amount, 0) * 100) / 100;
  return { taxes: taxes.length ? JSON.stringify(taxes) : null, gst };
}

// A receipt matched to a business purchase whose GST/HST box is empty fills it in. What someone typed is never replaced.
function fillGst(db, receiptId) {
  const r = db.prepare('SELECT tx_id, gst FROM receipts WHERE id = ?').get(receiptId);
  if (!r || r.tx_id == null || r.gst == null) return false;
  return db.prepare('UPDATE transactions SET biz_tax = ? WHERE id = ? AND biz IS NOT NULL AND biz_tax IS NULL').run(r.gst, r.tx_id).changes > 0;
}

// Purchases just marked as business: any with an empty GST/HST box and a receipt that has GST get it filled in.
function fillGstForTx(db, txIds) {
  const set = db.prepare('UPDATE transactions SET biz_tax = (SELECT r.gst FROM receipts r WHERE r.tx_id = transactions.id AND r.gst IS NOT NULL ORDER BY r.id LIMIT 1) WHERE id = ? AND biz IS NOT NULL AND biz_tax IS NULL AND EXISTS (SELECT 1 FROM receipts r WHERE r.tx_id = transactions.id AND r.gst IS NOT NULL)');
  let n = 0; for (const id of txIds) n += set.run(id).changes; return n;
}

// Receipts kept before their transaction arrived: match any that now have one clear match.
function autoLink(db, userId) {
  const linked = [];
  for (const r of db.prepare('SELECT id, store, date, total FROM receipts WHERE tx_id IS NULL').all()) {
    const id = clearMatch(candidates(db, r));
    if (id && !db.prepare('SELECT 1 FROM receipts WHERE tx_id = ?').get(id)) { db.prepare('UPDATE receipts SET tx_id = ? WHERE id = ?').run(id, r.id); fillGst(db, r.id); linked.push(r.id); }
  }
  if (linked.length) D.audit(db, userId, 'receipt-autolink', { receipts: linked });
  return linked.length;
}

// Paid in cash (or anything that won't show up in a bank import): make the expense from the receipt.
// `opts` can set the date, description, category, account (default "Cash") and note.
function markCash(db, id, userId, opts = {}) {
  const r = get(db, id);
  if (!r) throw bad('Not found', 404);
  if (r.tx_id) throw bad('This receipt is already matched to a transaction.', 409);
  if (r.total == null) throw bad('Add the receipt total first.');
  // reuse the category of the last purchase at the same store
  const tok = String(r.store || '').toUpperCase().split(/[^A-Z]+/).find((w) => w.length >= 4);
  const like = tok ? db.prepare("SELECT category_id FROM transactions WHERE kind = 'expense' AND category_id IS NOT NULL AND upper(description) LIKE ? ORDER BY date DESC LIMIT 1").get(`%${tok}%`) : null;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(opts.date || '') ? opts.date : r.date || new Date().toLocaleDateString('en-CA'); // the server's local date (TZ is set in the compose file)
  const cat = opts.category_id != null && db.prepare("SELECT 1 FROM categories WHERE id = ? AND kind = 'expense'").get(Number(opts.category_id)) ? Number(opts.category_id) : like?.category_id ?? null;
  const account = opts.account != null ? String(opts.account).trim().slice(0, 60) : 'Cash';
  return D.tx(db, () => {
    const fx = r.currency && r.fx_rate ? { orig_currency: r.currency, orig_amount: r.orig_total, fx_rate: r.fx_rate } : {};
    const txId = D.insertTx(db, { date: day, description: String(opts.description || '').trim().slice(0, 300) || r.store || 'Purchase', amount: r.total, kind: 'expense', category_id: cat, account, note: String(opts.note || '').slice(0, 500), source: 'receipt', ...fx }, userId);
    db.prepare('UPDATE receipts SET tx_id = ? WHERE id = ?').run(txId, id);
    D.audit(db, userId, 'receipt-cash', { id, txId });
    return { txId, receipt: get(db, id) };
  });
}

// photos only (no PDFs), using the same byte checks as documents
const IMAGE_TYPES = require('./documents').TYPES.filter(([ext]) => ext !== 'pdf');

// `editing`: the buckets given were set by a person (website edit, or picked by
// hand on the phone), so they win and are remembered. Otherwise a bucket from
// the phone is only a suggestion.
// the spending category an item was put in before (by store item number, then by name)
function categoryFor(db, name, code, model) {
  const ok = (id) => (id != null && db.prepare("SELECT 1 FROM categories WHERE id = ? AND kind = 'expense' AND archived = 0").get(id) ? id : null);
  const r = (code && db.prepare('SELECT category_id FROM item_rules WHERE key = ? AND category_id IS NOT NULL').get('#' + code)) || db.prepare('SELECT category_id FROM item_rules WHERE key = ? AND category_id IS NOT NULL').get(itemKey(name));
  if (r) return ok(r.category_id);
  // an exact rule for this item that says "grocery bucket" means no category
  if ((code && db.prepare('SELECT 1 FROM item_rules WHERE key = ?').get('#' + code)) || db.prepare('SELECT 1 FROM item_rules WHERE key = ?').get(itemKey(name))) return null;
  const g = learnedGuess(model || learnedModel(db), name);
  return g && g.startsWith('cat:') ? ok(Number(g.slice(4))) : null;
}

function cleanItems(db, items, editing) {
  const names = bucketNames(db);
  const model = learnedModel(db);
  const spendCat = (id) => (id != null && id !== '' && db.prepare("SELECT 1 FROM categories WHERE id = ? AND kind = 'expense'").get(Number(id)) ? Number(id) : null);
  return (Array.isArray(items) ? items : []).slice(0, 300).map((i) => {
    const name = String(i.name || '').trim().slice(0, 120);
    const code = /^\d{3,10}$/.test(String(i.code || '')) ? String(i.code) : null;
    const given = typeof i.subcategory === 'string' && names.includes(i.subcategory.trim()) ? i.subcategory.trim() : null;
    const chosen = !!given && (editing || i.chosen === true);
    // business use: 'expense' or 'expense:<T2125 line>', 'capital' or 'capital:<CCA class>'
    const biz = /^(expense(:\d{4})?|capital(:[0-9.]{1,5})?)$/.test(String(i.biz || '')) ? String(i.biz) : null;
    // a category set by a person counts; otherwise use what this item was put in before
    const catGiven = 'category_id' in i ? spendCat(i.category_id) : undefined;
    const category_id = catGiven !== undefined && (editing || i.chosen === true) ? catGiven : catGiven ?? categoryFor(db, name, code, model);
    return { name, code, biz, category_id, catSet: catGiven !== undefined && (editing || i.chosen === true), amount: Math.round(Number(i.amount) * 100) / 100, subcategory: chosen ? given : subcategoryFor(db, name, code, given, model), chosen };
  }).filter((i) => i.name && Number.isFinite(i.amount)).map(followItemAbove);
}

// A deposit or eco fee line is charged on the item printed just above it (the milk jug,
// the drink case), so it goes wherever that item goes, unless you set it yourself.
const isFee = (name) => KEYWORDS[0][1].test(name);
function followItemAbove(i, k, all) {
  if (!isFee(i.name) || i.chosen || (i.catSet && i.category_id != null)) return i;
  let j = k - 1; while (j >= 0 && isFee(all[j].name)) j--;
  return j >= 0 ? { ...i, subcategory: all[j].subcategory, category_id: all[j].category_id ?? null } : i;
}

const learnRule = (db, key, sub) => key && db.prepare('INSERT INTO item_rules (key, subcategory) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET subcategory = excluded.subcategory').run(key, sub);

const learnCat = (db, key, cat) => key && db.prepare('INSERT INTO item_rules (key, subcategory, category_id) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET category_id = excluded.category_id')
  .run(key, otherName(db), cat);

// A receipt a phone sent through the hosted service may be saved by more than one computer at once: its items get
// ids worked out from the receipt's own, so both computers make the same rows. Slot 4095 is never given to a device.
const PHONE_ITEM_SLOT = 4095;
function setItems(db, receiptId, items, editing, fixedIds) {
  let k = 0;
  const nextId = () => (fixedIds ? (Math.floor(receiptId / 4096) + ++k) * 4096 + PHONE_ITEM_SLOT : D.newId(db));
  const before = new Map(db.prepare('SELECT name, subcategory FROM receipt_items WHERE receipt_id = ?').all(receiptId).map((i) => [itemKey(i.name), i.subcategory]));
  const beforeCat = new Map(db.prepare('SELECT name, category_id FROM receipt_items WHERE receipt_id = ?').all(receiptId).map((i) => [itemKey(i.name), i.category_id ?? null]));
  db.prepare('DELETE FROM receipt_items WHERE receipt_id = ?').run(receiptId);
  const ins = db.prepare('INSERT INTO receipt_items (id, receipt_id, name, code, amount, subcategory, biz, category_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const i of items) {
    ins.run(nextId(), receiptId, i.name, i.code, i.amount, i.subcategory, i.biz, i.category_id ?? null);
    // a spending category picked by hand is remembered too
    const ck = itemKey(i.name);
    const catChanged = i.catSet && (editing ? beforeCat.has(ck) && beforeCat.get(ck) !== (i.category_id ?? null) : i.category_id != null);
    if (catChanged && !isFee(i.name)) { learnCat(db, ck, i.category_id ?? null); if (i.code) learnCat(db, '#' + i.code, i.category_id ?? null); }
    const k = itemKey(i.name);
    // a bucket you set by hand is remembered for that item (and its store item number) next time
    const changed = editing ? before.has(k) && before.get(k) !== i.subcategory : i.chosen;
    if (changed && !isFee(i.name)) { learnRule(db, k, i.subcategory); if (i.code) learnRule(db, '#' + i.code, i.subcategory); }
  }
}

// Items left in Other (and not put in a spending category) get another try with the
// current rules. Anything you put in Other yourself stays there (your choice is a rule).
function resortOther(db, userId) {
  const other = otherName(db);
  for (const r of db.prepare("SELECT key FROM item_rules WHERE key NOT LIKE '#%'").all()) if (isFee(r.key)) db.prepare('DELETE FROM item_rules WHERE key = ?').run(r.key);
  const rows = db.prepare('SELECT id, name, code FROM receipt_items WHERE subcategory = ? AND category_id IS NULL').all(other);
  const model = learnedModel(db);
  let moved = 0;
  for (const i of rows.filter((x) => !isFee(x.name))) {
    const cat = categoryFor(db, i.name, i.code, model);
    if (cat != null) { db.prepare('UPDATE receipt_items SET category_id = ? WHERE id = ?').run(cat, i.id); moved++; continue; }
    const sub = subcategoryFor(db, i.name, i.code, null, model);
    if (sub !== other) { db.prepare('UPDATE receipt_items SET subcategory = ? WHERE id = ?').run(sub, i.id); moved++; }
  }
  // fees and deposits then take after the item above them
  const above = db.prepare('SELECT subcategory, category_id, name FROM receipt_items WHERE receipt_id = (SELECT receipt_id FROM receipt_items WHERE id = ?) AND id < ? ORDER BY id DESC');
  for (const i of rows.filter((x) => isFee(x.name))) {
    const prev = above.all(i.id, i.id).find((x) => !isFee(x.name));
    if (prev && (prev.subcategory !== other || prev.category_id != null)) { db.prepare('UPDATE receipt_items SET subcategory = ?, category_id = ? WHERE id = ?').run(prev.subcategory, prev.category_id ?? null, i.id); moved++; }
  }
  if (moved) D.audit(db, userId, 'receipt-resort', { moved });
  return { moved, left: db.prepare('SELECT COUNT(*) n FROM receipt_items WHERE subcategory = ? AND category_id IS NULL').get(other).n };
}

const parseTaxes = (t) => { try { return t ? JSON.parse(t) : []; } catch { return []; } };

function get(db, id) {
  const r = db.prepare('SELECT id, tx_id, store, date, total, currency, orig_total, fx_rate, biz_entity, taxes, gst, image IS NOT NULL has_image, created_by, created_at, updated_at FROM receipts WHERE id = ?').get(id);
  if (!r) return null;
  r.taxes = parseTaxes(r.taxes);
  r.items = db.prepare('SELECT id, name, code, amount, subcategory, biz, category_id FROM receipt_items WHERE receipt_id = ? ORDER BY id').all(id);
  return r;
}

function list(db) {
  const rs = db.prepare('SELECT id, tx_id, store, date, total, currency, orig_total, fx_rate, biz_entity, taxes, gst, image IS NOT NULL has_image, created_by, created_at FROM receipts ORDER BY COALESCE(date, created_at) DESC').all();
  const items = db.prepare('SELECT receipt_id, name, code, amount, subcategory, biz, category_id FROM receipt_items ORDER BY id').all();
  const by = new Map(); for (const i of items) { if (!by.has(i.receipt_id)) by.set(i.receipt_id, []); by.get(i.receipt_id).push(i); }
  for (const r of rs) { r.items = by.get(r.id) || []; r.taxes = parseTaxes(r.taxes); }
  return rs;
}

function create(db, dir, body, userId) {
  let image = null, buf = null;
  if (body.image) {
    buf = Buffer.from(String(body.image).replace(/^data:[^,]+,/, ''), 'base64');
    const type = IMAGE_TYPES.find(([, , test]) => test(buf));
    if (!type) throw bad('The photo must be a JPEG, PNG or HEIC image.');
    image = type[0];
  }
  const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : null;
  const total = body.total == null || body.total === '' ? null : Math.round(Number(body.total) * 100) / 100;
  const clientId = body.client_id ? String(body.client_id).slice(0, 64) : null;
  if (clientId) {
    const again = db.prepare('SELECT id FROM receipts WHERE client_id = ?').get(clientId);
    if (again) return { receipt: get(db, again.id), candidates: [], autoLinked: false };
  }
  // the same receipt scanned twice would count its items twice: an exact repeat (same store, date and total) needs a yes first
  if (date && Number.isFinite(total) && !body.allow_duplicate) {
    const same = db.prepare('SELECT id FROM receipts WHERE date = ? AND total = ? AND lower(trim(store)) = lower(trim(?)) LIMIT 1').get(date, total, String(body.store || ''));
    if (same) throw Object.assign(bad(`A receipt like this is already saved (${String(body.store || 'receipt').trim()}, ${date}, $${total.toFixed(2)}). If it's a different purchase, save it anyway.`, 409), { existing: same.id });
  }
  const stamp = D.now();
  const id = D.tx(db, () => {
    const rid = Number(db.prepare('INSERT INTO receipts (id, store, date, total, ocr_text, client_id, currency, orig_total, fx_rate, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(body.id && Number.isSafeInteger(body.id) ? body.id : D.newId(db), String(body.store || '').slice(0, 120), date, Number.isFinite(total) ? total : null, String(body.ocr_text || '').slice(0, 20000), clientId,
        body.fx ? body.fx.currency : null, body.fx ? body.fx.orig_total : null, body.fx ? body.fx.rate : null, userId, stamp, userId, stamp).lastInsertRowid);
    setItems(db, rid, cleanItems(db, body.items, false), false, !!body.from_phone && Number.isSafeInteger(body.id));
    const tax = cleanTaxes(body.taxes, !!body.fx);
    db.prepare('UPDATE receipts SET taxes = ?, gst = ? WHERE id = ?').run(tax.taxes, tax.gst, rid);
    if (buf) {
      const file = FILES.nameFor('receipts', { date, store: String(body.store || '').slice(0, 120), total: Number.isFinite(total) ? total : null }, image, dir);
      fs.writeFileSync(path.join(dir, file), buf, { mode: 0o600 });
      db.prepare('UPDATE receipts SET image = ? WHERE id = ?').run(file, rid);
    }
    return rid;
  });
  const r = get(db, id);
  let linked = null;
  const cands = candidates(db, r);
  // a charge that no longer exists is ignored: the receipt is kept unlinked and matched later
  const txId = body.tx_id && db.prepare('SELECT 1 FROM transactions WHERE id = ?').get(Number(body.tx_id)) ? Number(body.tx_id) : null;
  if (txId) linked = txId;
  else linked = clearMatch(cands);
  if (linked) { db.prepare('UPDATE receipts SET tx_id = ? WHERE id = ?').run(linked, id); fillGst(db, id); }
  D.audit(db, userId, 'receipt-add', { id, linked });
  return { receipt: get(db, id), candidates: cands, autoLinked: !txId && !!linked };
}

function update(db, id, body, userId) {
  const r = db.prepare('SELECT * FROM receipts WHERE id = ?').get(id);
  if (!r) throw bad('Not found', 404);
  if (body.tx_id && !db.prepare('SELECT 1 FROM transactions WHERE id = ?').get(Number(body.tx_id))) throw bad('That transaction no longer exists');
  D.tx(db, () => {
    const next = {
      tx_id: 'tx_id' in body ? (body.tx_id ? Number(body.tx_id) : null) : r.tx_id,
      store: 'store' in body ? String(body.store || '').slice(0, 120) : r.store,
      date: 'date' in body ? (/^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : null) : r.date,
      total: 'total' in body ? (body.total === '' || body.total == null ? null : Math.round(Number(body.total) * 100) / 100) : r.total,
      biz_entity: 'biz_entity' in body ? (body.biz_entity ? Number(body.biz_entity) : null) : r.biz_entity,
    };
    db.prepare('UPDATE receipts SET tx_id = ?, store = ?, date = ?, total = ?, biz_entity = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(next.tx_id, next.store, next.date, next.total, next.biz_entity, userId, D.now(), id);
    if (next.tx_id && next.tx_id !== r.tx_id) fillGst(db, id);
    if ('items' in body) setItems(db, id, cleanItems(db, body.items, true), true);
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

module.exports = { init, candidates, autoLink, fillGst, fillGstForTx, cleanTaxes, markCash, resortOther, create, update, remove, list, get, imagePath, buckets, addBucket, updateBucket, deleteBucket };
