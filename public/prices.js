// Price book: the same grocery staple bought at different stores, compared per litre, kilo or item.
// Pure functions (no DOM) so they can be tested in Node.
//
// A receipt line is matched to a product by your own choice for that store and item (saved in
// price_items), or else by a short list of common staples. Its size comes from your choice, or
// from the line itself ("BUTTER 454G", "5 DOZ EGGS"), or it stays unknown and the app asks.

const DAY = 864e5;
const days = (a, b) => Math.abs(new Date(`${a}T12:00:00Z`) - new Date(`${b}T12:00:00Z`)) / DAY;
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

export const normStore = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const normItem = (name) => String(name || '').toUpperCase().replace(/\(\s*\d+\s*@\s*\$?\s*[\d.]+\s*\)/g, ' ').replace(/\s+/g, ' ').trim();
// a store's own product number is steadier than the printed name, so it's the key when there is one
export const itemKey = (i) => (i.code ? `#${String(i.code).trim()}` : normItem(i.name));
export const prefKey = (store, item) => `${normStore(store)}|${item}`;
// "(2 @ $1.79)": how many were bought on this line
export const qtyOf = (name) => { const m = String(name || '').match(/\(\s*(\d+)\s*@/); return m ? +m[1] : 1; };

// units: L (volume), kg (weight), each (count)
const UNIT_OF = { ml: ['L', 0.001], l: ['L', 1], ltr: ['L', 1], g: ['kg', 0.001], gr: ['kg', 0.001], kg: ['kg', 1], lb: ['kg', 0.45359], lbs: ['kg', 0.45359], oz: ['kg', 0.02835] };
/** A size written in text: "4L", "454 g", "1.5kg", "5 DOZ", "12 pk", or a bare number in `unit`. */
export function parseSize(text, unit = null) {
  const s = String(text || '').toLowerCase();
  let m = s.match(/(\d+(?:\.\d+)?)\s*(ml|ltr|l|kg|gr|g|lbs|lb|oz)\b/);
  if (m) { const [u, f] = UNIT_OF[m[2]]; return { size: +m[1] * f, unit: u }; }
  m = s.match(/(\d+(?:\.\d+)?)\s*(doz|dozen)\b/);
  if (m) return { size: +m[1] * 12, unit: 'each' };
  m = s.match(/(\d+)\s*(pk|pack|ct|cnt|count|ea|each)\b/);
  if (m) return { size: +m[1], unit: 'each' };
  if (unit) { m = s.match(/^\s*(\d+(?:\.\d+)?)\s*$/); if (m) return { size: +m[1], unit }; }
  return null;
}

// Common staples: [product, unit, matches, but not]
export const STAPLES = [
  ['Milk 2%', 'L', /\b2\s*%|2%MF|MILK\s*2/, /CHOC|ALMOND|OAT|SOY|CREAM|YOG/, /MILK|SKIM|MF/],
  ['Milk 1%', 'L', /\b1\s*%|1%MF/, /CHOC|ALMOND|OAT|SOY|CREAM|YOG/, /MILK|SKIM|MF/],
  ['Homo milk', 'L', /HOMO|3\.25/, /CHOC|CREAM|YOG/, /MILK|MF|HOMO/],
  ['Eggs', 'each', /\bEGGS?\b/, /NOODLE|NDLE|NOG|NOODL/],
  ['Butter', 'kg', /BUTTER/, /PEANUT|NUT|CHICKEN|CUP|POPCORN|MILK|SCOTCH|CROISS/],
  ['Bananas', 'kg', /BANANA/, /CHIP|BREAD|MUFFIN|DRIED/],
  ['Bread', 'each', /\bBREAD\b/, /CRUMB|PANKO|BANANA|FLOUR/],
  ['Oats', 'kg', /\bOATS?\b/, /MILK|BAR/],
  ['Flour', 'kg', /\bFLOUR\b/, /TORTILLA/],
  ['Sugar', 'kg', /\bSUGAR\b/, /FREE|SNAP/],
  ['Rice', 'kg', /\bRICE\b/, /CAKE|CRISP|VINEGAR|NOODLE|PAPER/],
  ['Ground beef', 'kg', /\b(GR|GRND|GROUND|LEAN GR)\s*BEEF/],
  ['Chicken breast', 'kg', /CHICKEN\s*BR|CKN\s*BR|CHKN\s*BR/],
  ['Cheddar', 'kg', /CHEDDAR|\bCHED\b/],
  ['Mozzarella', 'kg', /MOZZ/],
  ['Cottage cheese', 'kg', /COTTAGE/],
  ['Yogurt', 'kg', /YOG(H)?URT|YOGRT|\bYOG\b/, /COVERED|RAISIN|BARS?\b|TUBE/],
  ['Coffee', 'kg', /COFFEE/, /CREAM|MATE|FILTER|MUG/],
  ['Apples', 'kg', /\bAPPLES?\b/, /JUICE|SAUCE|CIDER|PIE|CHIP/],
  ['Oranges', 'kg', /\bORANGES?\b/, /JUICE/],
  ['Pasta', 'kg', /PASTA|SPAGH|PENNE|MACARONI|FUSILLI|ROTINI/, /SAUCE/],
  ['Tortillas', 'each', /TORTILLA/, /CHIP/],
  ['Avocados', 'each', /AVOCADO/],
];
// sold by weight: each pack or bunch weighs something different, so only a weight printed on the line prices it
export const WEIGHED = new Set(['Bananas', 'Ground beef', 'Chicken breast']);
export function guessProduct(name) {
  const n = normItem(name);
  for (const [product, unit, re, not, need] of STAPLES) if (re.test(n) && !(not && not.test(n)) && !(need && !need.test(n))) return { product, unit };
  return null;
}

// how a unit price reads: eggs by the dozen, the rest per litre, kilo or item
export const unitShow = (product, unit) => (unit === 'each' && /egg/i.test(product) ? [12, '/dozen'] : unit === 'each' ? [1, ' each'] : [1, `/${unit}`]);

/**
 * Every receipt line that is a known product, with its price per unit where the size is known.
 * prefs: rows of { store, item, product, unit, size, ignore } you've saved.
 */
export function priceObservations(receipts, prefs = []) {
  const pref = new Map(prefs.map((p) => [prefKey(p.store, p.item), p]));
  const out = [];
  for (const r of receipts) {
    if (!r.date) continue;
    for (const i of r.items || []) {
      if (!(i.amount > 0)) continue;
      const item = itemKey(i), key = prefKey(r.store, item), p = pref.get(key);
      if (p && p.ignore) continue;
      const g = p?.product ? { product: p.product, unit: p.unit } : guessProduct(i.name);
      if (!g) continue;
      const parsed = parseSize(i.name);
      const size = (WEIGHED.has(g.product) ? null : p?.size) ?? (parsed && parsed.unit === g.unit ? parsed.size : null);
      const qty = qtyOf(i.name);
      out.push({ receiptId: r.id, store: String(r.store || '').trim(), storeKey: normStore(r.store), item, itemName: i.name, product: g.product, unit: g.unit,
        size, qty, amount: i.amount, date: r.date, perUnit: size ? i.amount / (qty * size) : null, saved: !!p });
    }
  }
  return out;
}

/** One row per product: each store's latest and usual price per unit, and which store is cheapest. */
export function priceBook(obs, today) {
  const byProduct = new Map();
  for (const o of obs) { if (!byProduct.has(o.product)) byProduct.set(o.product, []); byProduct.get(o.product).push(o); }
  return [...byProduct.entries()].map(([product, list]) => {
    const unit = list[0].unit;
    const stores = new Map();
    for (const o of list.filter((x) => x.perUnit != null)) { if (!stores.has(o.storeKey)) stores.set(o.storeKey, []); stores.get(o.storeKey).push(o); }
    const storeRows = [...stores.values()].map((xs) => {
      const sorted = xs.sort((a, b) => b.date.localeCompare(a.date));
      const recent = sorted.filter((o) => days(o.date, today) <= 365);
      return { store: sorted[0].store, storeKey: sorted[0].storeKey, last: sorted[0], usual: median((recent.length ? recent : sorted).map((o) => o.perUnit)), count: xs.length };
    }).sort((a, b) => a.usual - b.usual);
    const needSize = new Map();
    if (!WEIGHED.has(product)) for (const o of list.filter((x) => x.size == null)) needSize.set(prefKey(o.store, o.item), o);
    return { product, unit, weighed: WEIGHED.has(product), stores: storeRows, cheapest: storeRows.length > 1 ? storeRows[0] : null, needSize: [...needSize.values()], count: list.length, last: list.map((o) => o.date).sort().at(-1) };
  }).sort((a, b) => b.count - a.count);
}

/** Lines where you paid noticeably more than at another store around the same time (10% or more, and at least 50¢). */
export function overpaid(obs, { pct = 0.1, within = 120 } = {}) {
  const priced = obs.filter((o) => o.perUnit != null);
  const out = [];
  for (const o of priced) {
    let best = null;
    for (const x of priced) if (x.product === o.product && x.storeKey !== o.storeKey && days(x.date, o.date) <= within && (!best || x.perUnit < best.perUnit)) best = x;
    if (!best || o.perUnit <= best.perUnit * (1 + pct)) continue;
    const extra = (o.perUnit - best.perUnit) * o.qty * o.size;
    if (extra >= 0.5) out.push({ o, best, extra });
  }
  return out;
}

/** What buying each staple at its cheapest store would save a month, from the last 6 months of receipts. */
export function storeSavings(obs, today, { months = 6, minPct = 0.05 } = {}) {
  const recent = obs.filter((o) => o.perUnit != null && days(o.date, today) <= months * 30.44);
  if (!recent.length) return { total: 0, items: [] };
  const span = Math.max(1, Math.min(months, days(recent.reduce((m, o) => (o.date < m ? o.date : m), today), today) / 30.44));
  const items = [];
  for (const [product, list] of groupBy(recent, (o) => o.product)) {
    const stores = groupBy(list, (o) => o.storeKey);
    if (stores.size < 2) continue;
    const rows = [...stores.values()].map((xs) => ({ store: xs[0].store, price: median(xs.map((o) => o.perUnit)), units: xs.reduce((a, o) => a + o.qty * o.size, 0) }));
    const usual = rows.reduce((a, b) => (b.units > a.units ? b : a));
    const cheapest = rows.reduce((a, b) => (b.price < a.price ? b : a));
    if (cheapest === usual || cheapest.price > usual.price * (1 - minPct)) continue;
    const perMonth = rows.reduce((a, r) => a + r.units, 0) / span;
    items.push({ product, unit: list[0].unit, usual, cheapest, perMonth: perMonth * (usual.price - cheapest.price) });
  }
  items.sort((a, b) => b.perMonth - a.perMonth);
  return { total: items.reduce((a, i) => a + i.perMonth, 0), items };
}
function groupBy(xs, f) { const m = new Map(); for (const x of xs) { const k = f(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; }
