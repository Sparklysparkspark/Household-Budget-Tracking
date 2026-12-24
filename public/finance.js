// All the money math. Pure functions so they can be tested in Node.
//
// Key rules:
// - "Your spending" leaves out the part of a purchase someone pays you back
//   for (reimb_amount), so flow-through purchases never inflate averages.
// - Reimbursement deposits are not income; transfers are ignored.
// - Tithe is a percentage of earned income (categories with role "earned") after income tax. Pay with tax
//   already taken off counts as is; business income has the estimated tax on it taken off first
//   (opts.taxFor(year) gives a Map of month → tax to set aside).
// - An allowance (role "allowance", e.g. a meal per diem) pays for one expense category;
//   only what's left over after that spending is tithed, counted over the year.

import { priceObservations, storeSavings, unitShow } from './prices.js?v=2';

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const sum = (xs, f = (x) => x) => xs.reduce((s, x) => s + (f(x) || 0), 0);
export const monthKey = (d) => d.slice(0, 7);

// ---------- small shared helpers ----------
// One copy of each, used by every other module. Function declarations, so they work even while modules that
// import each other (this file and prices.js) are still loading.
export function r2(n) { return Math.round(n * 100) / 100; }
/** "2026-03" plus n months. */
export function addMonths(key, n) { const [y, m] = key.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); }
/** The middle value (0 for an empty list). */
export function median(xs) { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; }
/** Text made safe to put inside HTML. */
export function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// Today's date where the person is (not UTC: after 4pm in BC, UTC is already tomorrow).
export const localDay = (d = new Date()) => new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
/** A YYYY-MM-DD date plus n days. */
export function addDay(d, n) { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }

/** How much of `year` has passed by `asOf` (YYYY-MM-DD), 0 to 1. A year that's over (or no date) counts as 1.
 * Used to scale a year still going up to twelve months. */
export function yearFraction(asOf, year) {
  if (!asOf || +asOf.slice(0, 4) !== year) return 1;
  const day = (Date.UTC(year, +asOf.slice(5, 7) - 1, +asOf.slice(8, 10)) - Date.UTC(year, 0, 1)) / 864e5 + 1;
  const days = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365;
  return Math.min(1, day / days);
}

// The part of an expense that is someone else's (paid back to you).
export const flowPart = (t) => (t.kind === 'expense' && t.reimb_from ? (t.reimb_amount ?? t.amount) : 0);

// ---------- big purchases ----------
// Things that last for years (a phone, a monitor, a set of pots) are kept out of everyday spending and spread over
// their life instead, so one heavy year doesn't look like a new habit.
const LIFE = [
  [/\b(i ?phone|pixel|galaxy|cell ?phone)\b/i, 4], [/\b(laptop|macbook|notebook|ipad|tablet)\b/i, 5], [/\b(monitors?|display|tv|television)\b/i, 7],
  [/\b(airpods|head ?phones?|ear ?phones?|earbuds?|speaker)\b/i, 3], [/\b(hard ?drives?|hdd|ssd|nas|ups)\b/i, 5],
  [/\b(camera|lens|filter|canon|nikon)\b/i, 7], [/\b(3d ?printer|printer|ams)\b/i, 5],
  [/\b(pots?|pans?|cookware|dutch oven|skillet|knives|knife set)\b/i, 10], [/\b(desk|chair|sofa|couch|mattress|bed frame|dresser|furniture)\b/i, 10],
  [/\b(fridge|refrigerator|freezer|dishwasher|stove|range|appliance|vacuum)\b/i, 10], [/\b(bike|bicycle)\b/i, 8],
];
export const guessLife = (text) => (LIFE.find(([re]) => re.test(text || '')) || [null, 5])[1];
const namesDurable = (text) => LIFE.some(([re]) => re.test(text || ''));
// categories where a big charge is usually something that lasts
const DURABLE_CAT = /electronic|computer|household|furniture|furnishing|appliance|tools?\b|kitchen|home goods|camera|photo/i;
export const BIG_MIN = 400; // a purchase this size or more is worth asking about
// years a purchase lasts if it's a big one, else 0: what you set wins (0 = not one); business equipment counts on its own
export function lifeOf(t) {
  if (t.kind !== 'expense') return 0;
  if (t.life_years != null) return t.life_years > 0 ? t.life_years : 0;
  return t.biz === 'capital' ? guessLife(`${t.note || ''} ${t.description}`) : 0;
}

export function enrich(data) {
  const cats = new Map(data.categories.map((c) => [c.id, c]));
  const covered = new Set(data.categories.filter((c) => c.kind === 'income' && c.role === 'allowance' && c.covers).map((c) => c.covers));
  // receipt items put in another spending category split their purchase between categories
  const parts = new Map();
  for (const r of data.receipts || []) {
    if (!r.tx_id) continue;
    // shares of the receipt's items; on a return every amount is negative, so shares still add up to 1
    const items = r.items || [];
    const total = items.reduce((a, i) => a + i.amount, 0);
    if (Math.abs(total) < 0.005) continue;
    const by = new Map();
    for (const i of items) if (i.category_id != null) by.set(i.category_id, (by.get(i.category_id) || 0) + i.amount / total);
    if (by.size) parts.set(r.tx_id, by);
  }
  return data.transactions.map((t) => {
    const c = cats.get(t.category_id) || null;
    const role = t.kind === 'transfer' ? 'transfer' : c ? c.role : t.kind === 'expense' ? 'spending' : 'other';
    const flow = flowPart(t);
    const own = t.kind === 'expense' && role === 'spending' ? t.amount - flow : 0;
    const life = own > 0 ? lifeOf(t) : 0;
    return {
      ...t, cat: c, role, month: monthKey(t.date), life,
      own: life ? 0 : own, // your real everyday spending
      big: life ? own : 0, // a big purchase: spent, but not part of everyday spending
      giving: t.kind === 'expense' && role === 'giving' ? t.amount : 0,
      // income tax sent to the government: not spending (the after-tax view already took it off income when it was earned)
      taxPaid: t.kind === 'expense' && role === 'tax' ? t.amount : 0,
      flowOut: flow,
      earned: t.kind === 'income' && role === 'earned' ? t.amount : 0,
      otherIn: t.kind === 'income' && (role === 'other' || role === 'allowance') ? t.amount : 0,
      allowIn: t.kind === 'income' && role === 'allowance' ? t.amount : 0,
      allowOut: t.kind === 'expense' && covered.has(t.category_id) ? t.amount - flow : 0,
      reimbIn: t.kind === 'income' && role === 'reimbursement' ? t.amount : 0,
      gross: t.kind === 'expense' && role === 'spending' ? t.amount : 0, // what a plain spreadsheet would count (giving shown separately)
      split: t.kind === 'expense' && role === 'spending' ? parts.get(t.id) || null : null,
    };
  });
}

function monthTotals(txs) {
  return {
    earned: sum(txs, (t) => t.earned), otherIn: sum(txs, (t) => t.otherIn), reimbIn: sum(txs, (t) => t.reimbIn),
    allowIn: sum(txs, (t) => t.allowIn), allowOut: sum(txs, (t) => t.allowOut),
    spending: sum(txs, (t) => t.own), big: sum(txs, (t) => t.big), giving: sum(txs, (t) => t.giving), taxPaid: sum(txs, (t) => t.taxPaid), flowOut: sum(txs, (t) => t.flowOut), gross: sum(txs, (t) => t.gross),
  };
}

// Months that are over (before today's month), from the first month with data.
function completeMonths(all, year, today) {
  const cur = monthKey(today);
  const first = all.length ? all.reduce((m, t) => (t.month < m ? t.month : m), '9999') : cur;
  const out = [];
  for (let m = 1; m <= 12; m++) { const k = `${year}-${String(m).padStart(2, '0')}`; if (k < cur && k >= first) out.push(k); }
  return out;
}

export function buildModel(data, opts = {}) {
  const today = opts.today || localDay();
  const all = enrich(data);
  const years = [...new Set(all.map((t) => +t.date.slice(0, 4)))].sort();
  const year = opts.year && years.includes(opts.year) ? opts.year : years.includes(+today.slice(0, 4)) ? +today.slice(0, 4) : years.at(-1) || +today.slice(0, 4);
  const pct = data.settings?.tithePct ?? 0.1;
  const inYear = all.filter((t) => t.date.startsWith(String(year)));
  const done = completeMonths(all, year, today);
  const curMonth = monthKey(today);
  const taxBy = opts.taxFor ? opts.taxFor(year) || new Map() : new Map();

  // ----- months -----
  let cumOwed = 0, cumGiven = 0, cumAllow = 0;
  const months = MONTHS.map((name, i) => {
    const key = `${year}-${String(i + 1).padStart(2, '0')}`;
    const tx = inYear.filter((t) => t.month === key);
    const m = monthTotals(tx);
    // allowance left over, counted over the year so a meal bought before the payment lands evens out
    const before = Math.max(0, cumAllow); cumAllow += m.allowIn - m.allowOut;
    m.allowExcess = Math.max(0, cumAllow) - before;
    m.tax = taxBy.get(key) || 0;
    const titheOwed = (m.earned - m.tax + m.allowExcess) * pct;
    cumOwed += titheOwed; cumGiven += m.giving;
    return { key, name, ...m, saved: m.earned + m.otherIn - m.spending - m.big - m.giving, titheOwed, titheGiven: m.giving, cumOwed, cumGiven, complete: done.includes(key), current: key === curMonth, hasData: tx.length > 0 };
  });
  const ytd = monthTotals(inYear);
  ytd.allowExcess = sum(months, (m) => m.allowExcess);
  ytd.tax = sum(months, (m) => m.tax);
  const doneTx = inYear.filter((t) => done.includes(t.month));
  const doneTotals = monthTotals(doneTx);
  const n = done.length || 1;
  const doneExcess = sum(months.filter((m) => done.includes(m.key)), (m) => m.allowExcess);
  const doneTax = sum(months.filter((m) => done.includes(m.key)), (m) => m.tax);
  const avg = {
    months: done.length,
    earned: doneTotals.earned / n, income: (doneTotals.earned + doneTotals.otherIn) / n,
    spending: doneTotals.spending / n, big: doneTotals.big / n, giving: doneTotals.giving / n,
    gross: doneTotals.gross / n, flowOut: doneTotals.flowOut / n, reimbIn: doneTotals.reimbIn / n,
  };
  avg.saved = avg.income - avg.spending - avg.big - avg.giving;
  avg.savingsRate = avg.income ? avg.saved / avg.income : null;

  // ----- tithe -----
  const thisMonth = months.find((m) => m.current) || null;
  const tithe = {
    pct, afterTax: ytd.tax > 0, owedYTD: (ytd.earned - ytd.tax + ytd.allowExcess) * pct, givenYTD: ytd.giving, balance: (ytd.earned - ytd.tax + ytd.allowExcess) * pct - ytd.giving,
    allowIn: ytd.allowIn, allowOut: ytd.allowOut, allowExcess: ytd.allowExcess,
    thisMonthOwed: thisMonth ? thisMonth.titheOwed : null, thisMonthGiven: thisMonth ? thisMonth.titheGiven : null,
    earnedYTD: ytd.earned - ytd.tax + ytd.allowExcess, monthlyAvg: (avg.earned + (doneExcess - doneTax) / n) * pct,
    hasGivingCategory: data.categories.some((c) => c.kind === 'expense' && c.role === 'giving' && !c.archived),
  };

  // ----- categories (spending) -----
  const last6 = Array.from({ length: 6 }, (_, i) => addMonths(curMonth, -6 + i)); // six complete months before this one
  const firstMonth = all.length ? all.reduce((m, t) => (t.month < m ? t.month : m), '9999') : curMonth;
  const last12 = Array.from({ length: 12 }, (_, i) => addMonths(curMonth, -12 + i)).filter((k) => k >= firstMonth);
  const spendCats = data.categories.filter((c) => c.kind === 'expense' && c.role === 'spending');
  const allowFor = new Map(data.categories.filter((c) => c.kind === 'income' && c.role === 'allowance' && c.covers).map((c) => [c.covers, c]));
  // how much of a purchase counts in a category (receipt items can move part of it elsewhere)
  const shareIn = (t, cid) => {
    if (!t.split) return t.category_id === cid ? 1 : 0;
    let moved = 0; for (const [k, v] of t.split) if (k !== t.category_id) moved += v;
    return (t.category_id === cid ? 1 - moved : 0) + (t.category_id !== cid ? t.split.get(cid) || 0 : 0);
  };
  const categories = spendCats.map((c) => {
    const tx = all.filter((t) => t.category_id === c.id || (t.split && t.split.has(c.id))).map((t) => (t.split ? { ...t, own: t.own * shareIn(t, c.id), big: t.big * shareIn(t, c.id), gross: t.gross * shareIn(t, c.id) } : t));
    const byMonth = (k) => sum(tx.filter((t) => t.month === k), (t) => t.own);
    const monthly = months.map((m) => byMonth(m.key));
    const doneVals = done.map(byMonth);
    const recent = last6.map(byMonth);
    const year12 = last12.map(byMonth);
    // trends ignore single big purchases (a trip, a laptop) so they show habits
    const big = (t) => t.own >= 400;
    // refunds can make a month negative; a month never counts as less than $0
    const steady = (k) => Math.max(0, sum(tx.filter((t) => t.month === k && !big(t)), (t) => t.own));
    const recentSteady = last6.map(steady);
    const ownYTD = sum(tx.filter((t) => t.date.startsWith(String(year))), (t) => t.own);
    const grossYTD = sum(tx.filter((t) => t.date.startsWith(String(year))), (t) => t.gross);
    const bigYTD = sum(tx.filter((t) => t.date.startsWith(String(year))), (t) => t.big);
    const al = allowFor.get(c.id);
    // paid for by an allowance: its budget is whatever allowance came in this month
    const alThisMonth = al ? sum(all.filter((t) => t.category_id === al.id && t.month === curMonth), (t) => t.amount) : 0;
    return {
      id: c.id, name: c.name, budget: al ? alThisMonth : c.budget, allowance: al ? al.name : null, archived: !!c.archived, monthly,
      ytd: ownYTD, grossYTD, flowYTD: grossYTD - ownYTD - bigYTD, bigYTD,
      avg: sum(doneVals) / n, typical: median(doneVals),
      recentAvg: sum(recent) / 6, recentTypical: median(recent),
      last3: sum(recentSteady.slice(3)) / 3, prev3: sum(recentSteady.slice(0, 3)) / 3,
      avg12: last12.length ? sum(year12) / last12.length : 0, months12: last12.length,
      thisMonth: byMonth(curMonth),
      count: tx.length,
    };
  }).filter((c) => !c.archived || c.ytd);
  // in the order you set in Settings (data.categories comes sorted that way)

  // ----- reimbursements: who owes you -----
  const people = new Map();
  const person = (name) => { if (!people.has(name)) people.set(name, { name, items: [], received: [], owed: 0, paid: 0 }); return people.get(name); };
  for (const t of all) {
    if (t.kind === 'expense' && t.reimb_from) { const p = person(t.reimb_from); p.items.push(t); p.owed += t.flowOut; }
    if (t.kind === 'income' && t.role === 'reimbursement') { const p = person(t.reimb_from || 'Unknown'); p.received.push(t); p.paid += t.amount; }
  }
  // "settled up" with someone: nothing on or before that date counts toward what they owe
  const settledThrough = data.settings?.settledThrough || {};
  const ledger = [...people.values()].map((p) => {
    const through = settledThrough[p.name] || '';
    const open = (t) => !through || t.date > through;
    const owed = sum(p.items.filter(open), (t) => t.flowOut), paid = sum(p.received.filter(open), (t) => t.amount);
    return { ...p, owedAll: p.owed, paidAll: p.paid, owed, paid, settledThrough: through || null, balance: r2(owed - paid), last: [...p.items, ...p.received].map((t) => t.date).sort().at(-1) || '' };
  })
    .sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance));
  const dismissed = new Set(data.settings?.dismissed || []);
  const suggestions = all.filter((t) => t.kind === 'expense' && t.reimb_suggested && !t.reimb_from && !dismissed.has(`flow:${t.id}`));

  const model = {
    year, years, today, curMonth, months, ytd, avg, done, tithe, categories, ledger, suggestions,
    owedToYou: sum(ledger.filter((p) => p.balance > 0.005), (p) => p.balance),
    flowYTD: ytd.flowOut, reimbYTD: ytd.reimbIn,
    uncategorized: all.filter((t) => t.kind !== 'transfer' && !t.category_id).length,
    bigPurchases: bigPurchases(all, year, today),
  };
  model.insights = insights(model, all, data, last6, dismissed);
  return model;
}

// Every big purchase with its cost spread over its life: what to set aside each month so the next one is paid for.
export function bigPurchases(all, year, today) {
  const items = all.filter((t) => t.big > 0).map((t) => {
    const until = `${+t.date.slice(0, 4) + Math.floor(t.life)}${t.date.slice(4)}`;
    return { id: t.id, date: t.date, name: t.note?.split(/[.·]/)[0].trim() || t.description, category: t.cat?.name || '', amount: r2(t.big), life: t.life, perMonth: t.big / (t.life * 12), until, active: until > today };
  }).sort((a, b) => b.date.localeCompare(a.date));
  const inYear = items.filter((i) => i.date.startsWith(String(year)));
  return { items, inYear, yearTotal: sum(inYear, (i) => i.amount), setAside: sum(items.filter((i) => i.active), (i) => i.perMonth) };
}

// ---------- suggestions ----------

const NOT_BIG = /rent|mortgage|insurance|tax|tuition|travel|vacation|holiday|gift|groceries|debt|loan/i;
const ESSENTIAL = /rent|mortgage|debt|loan|insurance|utilit|phone|internet|tax|medical|groceries|gas|car maint|home maint|childcare|tuition/i;
const roundUp = (x) => (x < 100 ? Math.ceil(x / 5) * 5 : x < 500 ? Math.ceil(x / 10) * 10 : Math.ceil(x / 25) * 25);

export function recurring(all, curMonth) {
  const window = Array.from({ length: 6 }, (_, i) => addMonths(curMonth, -6 + i));
  const groups = new Map();
  for (const t of all) {
    if (t.kind !== 'expense' || t.own <= 0 || !window.includes(t.month)) continue;
    const k = t.shop_key || t.description.toUpperCase().slice(0, 20); // the server's shop key, which skips bank labels like MISC PAYMENT
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  const out = [];
  for (const [k, tx] of groups) {
    const months = new Set(tx.map((t) => t.month));
    if (months.size < 3) continue;
    const amts = tx.map((t) => t.own);
    const med = median(amts);
    if (!(med > 0) || Math.max(...amts) / Math.min(...amts) > 1.6) continue; // same-ish amount each time
    const perMonth = sum(amts) / 6;
    out.push({ key: k, ids: tx.map((t) => t.id), name: tx[0].description, category: tx[0].cat?.name || '', months: months.size, typical: med, monthly: perMonth, yearly: perMonth * 12, last: tx.map((t) => t.date).sort().at(-1) });
  }
  return out.sort((a, b) => b.yearly - a.yearly);
}

function insights(M, all, data, last6, dismissed) {
  const out = [];
  const add = (x) => { if (!dismissed.has(x.id)) out.push(x); };
  const have6 = last6.filter((k) => all.some((t) => t.month === k)).length;

  // Tithe behind (only when tithing is turned on)
  if (data.settings?.titheOn !== false && M.tithe.earnedYTD > 0) {
    if (!M.tithe.hasGivingCategory) add({ id: 'tithe-cat', kind: 'tithe', title: 'Add a giving category to track tithe', detail: 'Tithe given is counted from expenses in a category marked "Giving" (Settings → Categories).', impact: 0 });
    else if (M.tithe.balance > 1) add({ id: `tithe-${M.year}`, kind: 'tithe', label: 'to give', title: `Tithe: ${money(M.tithe.balance)} left to give for ${M.year}`, detail: `${Math.round(M.tithe.pct * 100)}% of ${money(M.tithe.earnedYTD)} earned${M.tithe.afterTax ? ' after tax' : ''} is ${money(M.tithe.owedYTD)}; ${money(M.tithe.givenYTD)} given so far. About ${money(M.tithe.monthlyAvg)} a month at your usual income.`, impact: M.tithe.balance });
  }

  // Money owed back
  const owing = M.ledger.filter((p) => p.balance > 5 && p.name !== 'Unknown');
  if (owing.length) add({ id: `owed-${owing.map((p) => p.name).join(',')}-${Math.round(M.owedToYou)}`, kind: 'reimb', label: 'owed to you', title: `${money(M.owedToYou)} is still owed back to you`, detail: owing.slice(0, 6).map((p) => `${p.name} ${money(p.balance)}`).join(' · '), impact: M.owedToYou, link: '#reimbursements' });

  // "see the spending": the category's transactions over the months the suggestion looked at
  const seeCat = (c, label = `See ${c.name} spending`) => [{ label, cat: c.id, since: `${last6[0]}-01` }];
  if (have6 >= 3) {
    for (const c of M.categories) {
      if (c.allowance) continue; // paid for by an allowance, not a budget
      if (c.recentAvg < 15 && !c.budget) continue;
      const typical = c.recentTypical, avg = c.recentAvg;
      if (c.budget && typical > c.budget * 1.25 && typical - c.budget > 20) {
        add({ id: `budget-low-${c.id}-${roundUp(typical)}`, kind: 'budget', label: 'over budget a year', title: `${c.name}: budget of ${money(c.budget)} is below a typical month (${money(typical)})`, detail: `Over the last 6 months you averaged ${money(avg)}/month (typical month ${money(typical)}). Either raise the budget to about ${money(roundUp(typical))} or decide where to cut back.`, impact: (typical - c.budget) * 12, action: { categoryId: c.id, budget: roundUp(typical) }, see: seeCat(c) });
      } else if (c.budget && c.months12 >= 6 && c.avg12 < c.budget * 0.6 && c.budget - c.avg12 > 20) {
        const nb = roundUp(Math.max(c.avg12, typical));
        add({ id: `budget-high-${c.id}-${nb}`, kind: 'budget', title: `${c.name}: you spend less than the ${money(c.budget)} budget`, detail: `The last ${c.months12} months averaged ${money(c.avg12)}/month. Lowering the budget to about ${money(nb)} frees ${money(c.budget - nb)} a month for savings or giving.`, impact: 0, label: '', action: { categoryId: c.id, budget: nb }, see: seeCat(c) });
      } else if (!c.budget && avg >= 25) {
        add({ id: `budget-none-${c.id}`, kind: 'budget', title: `${c.name} has no budget`, detail: `You've averaged ${money(avg)}/month over the last 6 months.`, impact: 0, action: { categoryId: c.id, budget: roundUp(Math.max(avg, typical)) }, see: seeCat(c) });
      }
      if (!/travel|vacation|holiday|trip/i.test(c.name) && c.last3 > c.prev3 * 1.3 && c.last3 - c.prev3 >= 75) {
        const up = c.prev3 >= 50 ? `up ${Math.round((c.last3 / c.prev3 - 1) * 100)}%` : `up ${money(c.last3 - c.prev3)}/month`;
        add({ id: `rising-${c.id}-${last6[5]}`, kind: 'trend', title: `${c.name} is ${up} lately`, detail: `${money(c.last3)}/month over the last 3 months vs ${money(c.prev3)}/month the 3 before (single purchases over $400 not counted).`, impact: (c.last3 - c.prev3) * 12, label: 'more a year', see: seeCat(c) });
      }
    }
  }

  // Bank fees & interest
  const yr = all.filter((t) => t.date.startsWith(String(M.year)) && t.kind === 'expense' && /\b(service fee|monthly fee|account fee|purchase interest|interest charge|cash advance interest|overdraft|nsf|annual fee|foreign transaction fee)\b/i.test(t.description));
  if (yr.length) {
    const tot = sum(yr, (t) => t.amount);
    const interest = sum(yr.filter((t) => /interest/i.test(t.description)), (t) => t.amount);
    add({ id: `fees-${M.year}-${Math.round(tot)}`, kind: 'fees', label: 'a year', title: `${money(tot)} in bank fees and interest this year`, detail: `${yr.length} charges${interest ? `, including ${money(interest)} credit card interest (pay the full balance each month to avoid it)` : ''}. A no-fee chequing account would save the monthly fees, about ${money((tot - interest) / Math.max(1, M.done.length) * 12)} a year.`, impact: tot / Math.max(1, M.done.length) * 12, see: [{ label: 'See the charges', ids: yr.map((t) => t.id) }] });
  }

  // Subscriptions
  const rec = recurring(all, M.curMonth).filter((r) => !ESSENTIAL.test(r.category) && r.monthly < 300);
  // the same staples cost less at another store you already shop at
  const S = storeSavings(priceObservations(data.receipts || [], data.priceItems || []), M.today);
  if (S.total >= 3) {
    const per = (i, x) => { const [k, u] = unitShow(i.product, i.unit); return `${money(x.price * k, 2)}${u}`; };
    add({ id: `prices-${Math.round(S.total)}`, kind: 'prices', label: 'a year', title: `Buying ${S.items.length === 1 ? S.items[0].product.toLowerCase() : `${S.items.length} staples`} where ${S.items.length === 1 ? "it's" : "they're"} cheapest saves about ${money(S.total)} a month`,
      detail: S.items.slice(0, 5).map((i) => `${i.product}: ${per(i, i.cheapest)} at ${i.cheapest.store} vs ${per(i, i.usual)} at ${i.usual.store}`).join(' · ') + '. From your receipts over the last 6 months.', impact: S.total * 12, link: '#receipts' });
  }
  // a large one-time purchase nobody has said is (or isn't) a big purchase yet
  const repeating = new Set(recurring(all, M.curMonth).flatMap((r) => r.ids));
  const since = addMonths(M.curMonth, -12);
  for (const t of all.filter((t) => t.kind === 'expense' && t.role === 'spending' && t.life_years == null && !t.life && t.own >= BIG_MIN && t.month >= since && !repeating.has(t.id) && !NOT_BIG.test(t.cat?.name || '')
    && (DURABLE_CAT.test(t.cat?.name || '') || namesDurable(`${t.note || ''} ${t.description}`))).sort((a, b) => b.amount - a.amount)) {
    const life = guessLife(`${t.note || ''} ${t.description}`), what = t.note?.split(/[.·]/)[0].trim() || t.description;
    add({ id: `big-${t.id}`, kind: 'big', title: `${what.slice(0, 50)} (${money(t.own)}) looks like a big purchase`, detail: `If it lasts for years, it's kept out of everyday spending and spread over about ${life} years instead (${money(t.own / life / 12)} a month), so it doesn't make ${t.cat?.name || 'its category'} look high.`, impact: 0, markBig: { id: t.id, life } });
  }
  if (rec.length) add({ id: `subs-${rec.length}-${Math.round(sum(rec, (r) => r.yearly))}`, kind: 'subs', label: 'a year', title: rec.length === 1 ? `${rec[0].name.slice(0, 40)} costs ${money(rec[0].yearly)} a year` : `${rec.length} repeating charges add up to ${money(sum(rec, (r) => r.yearly))} a year`, detail: rec.slice(0, 8).map((r) => `${r.name.slice(0, 32)} ~${money(r.typical)}`).join(' · ') + (rec.length === 1 ? '. Worth checking it\'s still used.' : '. Worth checking each one is still used.'), impact: sum(rec, (r) => r.yearly), see: [{ label: 'See the charges', ids: rec.flatMap((r) => r.ids) }] });

  // Biggest flexible categories
  const flex = M.categories.filter((c) => !ESSENTIAL.test(c.name) && c.recentAvg > 50).sort((a, b) => b.recentAvg - a.recentAvg).slice(0, 3);
  if (flex.length) add({ id: `trim-${flex.map((c) => c.id).join('-')}`, kind: 'trim', label: 'could save a year', title: `Your biggest flexible categories: ${flex.map((c) => c.name).join(', ')}`, detail: flex.map((c) => `${c.name} ${money(c.recentAvg)}/mo (15% less saves ${money(c.recentAvg * 0.15 * 12)}/yr)`).join(' · '), impact: sum(flex, (c) => c.recentAvg * 0.15 * 12), see: flex.flatMap((c) => seeCat(c, c.name)) });

  return out.sort((a, b) => (b.impact || 0) - (a.impact || 0));
}

// Amounts in the budget's own currency (Settings), with its short symbol: $ for dollars, E£ for Egyptian pounds.
let homeCurrency = 'CAD';
const moneyFormats = new Map();
const moneyFormat = (cur, d, display) => {
  const k = `${cur}|${d}|${display}`;
  if (!moneyFormats.has(k)) {
    try { moneyFormats.set(k, new Intl.NumberFormat('en-CA', { style: 'currency', currency: cur, currencyDisplay: display, minimumFractionDigits: d, maximumFractionDigits: d })); }
    catch { moneyFormats.set(k, new Intl.NumberFormat('en-CA', { minimumFractionDigits: d, maximumFractionDigits: d })); }
  }
  return moneyFormats.get(k);
};
export const setHomeCurrency = (cur) => { homeCurrency = /^[A-Z]{3}$/.test(cur || '') ? cur : 'CAD'; };
export const getHomeCurrency = () => homeCurrency;
export const money = (n, d = 0) => (n == null || isNaN(n) ? '—' : moneyFormat(homeCurrency, d, 'narrowSymbol').format(n));
// An amount in some other currency, labelled with its code so it can't be mistaken for the budget's own: "EGP 1,250.00".
export const moneyIn = (n, cur, d = 2) => (n == null || isNaN(n) ? '—' : moneyFormat(cur, d, 'code').format(n));

// ---------- splitting a grocery budget across buckets ----------
// A typical household's grocery split (percent), used until your own receipts
// say otherwise. Baby & kids and Pet only get money once you've bought some.
const TYPICAL_SHARE = { produce: 18, meat: 20, dairy: 12, bakery: 7, frozen: 7, pantry: 13, drinks: 5, household: 8, personal: 5, snacks: 7, alcohol: 3, other: 3, baby: 0, pet: 0 };

/**
 * Divide `total` (a month's grocery budget) across buckets. Essentials are
 * funded first; treats get at most `treatPct` of the total and Other at most 5%.
 * Shares blend a typical split with what your receipts from the last 6 months
 * show, trusting your receipts more the more of them there are.
 * Returns [{ id, name, priority, budget, share, basis }].
 */
export function splitGroceryBudget({ total, treatPct = 0.1, buckets, receipts = [], today = localDay() }) {
  if (!(total > 0) || !buckets.length) return [];
  const since = new Date(new Date(today + 'T12:00Z').getTime() - 182 * 864e5).toISOString().slice(0, 10);
  const spent = new Map();
  for (const r of receipts) {
    const d = r.date || (r.created_at || '').slice(0, 10);
    if (!d || d < since) continue;
    for (const i of r.items || []) if (i.amount > 0 && !i.biz && i.category_id == null) spent.set(i.subcategory, (spent.get(i.subcategory) || 0) + i.amount);
  }
  const H = [...spent.values()].reduce((a, v) => a + v, 0);
  const w = Math.min(1, H / (2 * total)); // two months of receipts at budget level = trust them fully
  const typ = buckets.map((b) => (b.builtin in TYPICAL_SHARE ? TYPICAL_SHARE[b.builtin] : 3));
  const typSum = typ.reduce((a, v) => a + v, 0) || 1;
  let share = buckets.map((b, i) => (1 - w) * typ[i] / typSum + (H ? w * (spent.get(b.name) || 0) / H : 0));
  const sumOf = (pri) => buckets.reduce((a, b, i) => a + (b.priority === pri ? share[i] : 0), 0);
  // cap treats and Other, then give essentials the rest
  const caps = { treat: Math.max(0, Math.min(1, treatPct)), other: 0.05 };
  for (const pri of ['treat', 'other']) {
    const s = sumOf(pri);
    if (s > caps[pri]) share = share.map((v, i) => (buckets[i].priority === pri ? v * caps[pri] / s : v));
  }
  const ess = sumOf('essential');
  const room = 1 - sumOf('treat') - sumOf('other');
  if (ess > 0) share = share.map((v, i) => (buckets[i].priority === 'essential' ? v * room / ess : v));
  // whole $5 amounts that still add up to the total
  const out = buckets.map((b, i) => ({ id: b.id, name: b.name, priority: b.priority, share: share[i], budget: Math.round(total * share[i] / 5) * 5, basis: spent.get(b.name) ? 'your receipts + typical' : 'typical' }));
  const diff = Math.round(total) - out.reduce((a, o) => a + o.budget, 0);
  const biggest = out.filter((o) => o.priority === 'essential').sort((a, b) => b.budget - a.budget)[0];
  if (biggest) biggest.budget += diff;
  return out;
}

// ---------- business purchases and taxes (Canada, self-employed) ----------
// Expense lines from the CRA's T2125 (Statement of Business or Professional
// Activities). Check them against the current year's form.
export const T2125_LINES = [
  ['8360', 'Subcontracts (paying someone to do your work)'], ['8521', 'Advertising'], ['8523', 'Meals and entertainment (50% deductible)'], ['8690', 'Insurance'],
  ['8710', 'Interest and bank charges'], ['8760', 'Business taxes, licences and memberships'], ['8810', 'Office expenses'],
  ['8811', 'Office stationery and supplies'], ['8860', 'Professional fees (legal, accounting)'], ['8910', 'Rent'],
  ['8960', 'Repairs and maintenance'], ['9200', 'Travel (not meals)'], ['9220', 'Telephone and utilities'],
  ['9224', 'Fuel (not for vehicles)'], ['9275', 'Delivery and freight'], ['9281', 'Motor vehicle expenses'], ['9270', 'Other expenses'],
];
// Capital cost allowance classes for common equipment (rate in brackets).
export const CCA_CLASSES = [
  ['50', 'Computers and related equipment (55%)'], ['8', 'Furniture, tools and equipment $500 or more (20%)'],
  ['12', 'Small tools under $500, software (100%)'], ['10', 'Vehicles (30%)'], ['46', 'Network equipment (30%)'],
];
export const CCA_RATES = { 50: 0.55, 8: 0.2, 12: 1, 10: 0.3, 46: 0.3 };
// First-year share of the normal rate: the half-year rule (0.5), suspended and boosted by the
// Accelerated Investment Incentive for 2019-2023 (1.5), suspended only for 2024-2027 (1).
export const firstYearFactor = (y) => (y <= 2018 ? 0.5 : y <= 2023 ? 1.5 : y <= 2027 ? 1 : 0.5);
/**
 * Capital cost allowance, class by class, year by year (the most you can claim; you may claim less).
 * An addition with `claimFrom` later than the year it was bought is held out of the pool (nothing
 * claimed on it) until that year, then joins at full cost as part of the opening balance.
 */
export function ccaSchedule(additions, year) {
  // additions: [{ cls, year, amount, claimFrom? }]
  const out = [];
  const starts = (a) => Math.max(a.year, a.claimFrom || a.year);
  for (const cls of [...new Set(additions.map((a) => a.cls || '?'))]) {
    const rate = CCA_RATES[cls];
    const mine = additions.filter((a) => (a.cls || '?') === cls);
    let ucc = 0;
    const first = Math.min(...mine.map(starts));
    for (let y = first; y <= year; y++) {
      const add = mine.filter((a) => a.year === y && starts(a) === y).reduce((s, a) => s + a.amount, 0);
      const brought = mine.filter((a) => a.year < y && starts(a) === y).reduce((s, a) => s + a.amount, 0);
      const opening = ucc + brought;
      const cca = rate == null ? 0 : Math.min(opening + add, Math.round(rate * (opening + add * firstYearFactor(y)) * 100) / 100);
      ucc = Math.round((opening + add - cca) * 100) / 100;
      if (y === year) out.push({ cls, rate, opening: Math.round(opening * 100) / 100, brought: Math.round(brought * 100) / 100, additions: Math.round(add * 100) / 100, factor: firstYearFactor(y), cca, closing: ucc });
    }
  }
  return out.filter((r) => r.opening || r.additions).sort((a, b) => String(a.cls).localeCompare(String(b.cls), undefined, { numeric: true }));
}
// Provinces, alphabetically, then the territories.
export const PROVINCES = {
  AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador', NS: 'Nova Scotia',
  ON: 'Ontario', PE: 'Prince Edward Island', QC: 'Quebec', SK: 'Saskatchewan', NT: 'Northwest Territories', NU: 'Nunavut', YT: 'Yukon',
};
// One line per province on sales tax for a business.
const HST = (rate) => `HST (${rate}%) is one combined tax: if you're registered for GST/HST, the HST you pay is claimed back as input tax credits.`;
const PST = (name, rate) => `${name} (${rate}%) you pay is part of the cost of what you bought; it isn't claimed back like GST.`;
const GST_ONLY = (where, kind = 'provincial') => `${where} has no ${kind} sales tax: only the 5% GST, which is claimable if you're registered.`;
const SALES_TAX = {
  BC: PST('BC PST', 7), SK: PST('Saskatchewan PST', 6), MB: PST('Manitoba RST', 7),
  ON: HST(13), NB: HST(15), NS: HST(14), NL: HST(15), PE: HST(15),
  QC: 'Quebec charges QST (9.975%) on top of the 5% GST; if you\'re registered for QST, the QST you pay is claimed back as input tax refunds.',
  AB: GST_ONLY('Alberta'), YT: GST_ONLY('Yukon', 'territorial'), NT: GST_ONLY('The Northwest Territories', 'territorial'), NU: GST_ONLY('Nunavut', 'territorial'),
};
/** What to fill in, for one person's return. */
export function formsFor({ province, hasBusiness, hasCapital, hasHome, hasDonations, gstPaid }) {
  const qc = province === 'QC';
  const f = [['T1', 'Income Tax and Benefit Return']];
  if (hasBusiness) {
    f.push(['T2125', 'Statement of Business or Professional Activities: income (Part 3), expenses (Part 4/5)' + (hasCapital ? ', CCA in Area A (line 9936)' : '') + (hasHome ? ', business-use-of-home in Part 7 (line 9945)' : '')]);
    f.push(qc
      ? ['QPP / QPIP', 'QPP (instead of CPP) and the QPIP parental insurance premium on self-employment income are worked out on your Quebec return; the amounts carry to your T1']
      : ['Schedule 8', 'CPP contributions on self-employment income (you pay both halves)']);
  }
  if (hasDonations) f.push(['Schedule 9', 'Donations and gifts (federal line 34900)']);
  const donation = hasDonations ? ', including the provincial donation credit' : '';
  if (qc) f.push(['TP-1', 'Quebec income tax return, filed with Revenu Québec (not a 428 form)' + (hasDonations ? ', including the Quebec donation credit' : '')]);
  else if (province === 'AB') f.push(['AB428', 'Alberta tax' + (hasDonations ? ', including the provincial donation credit (Alberta\'s is generous above $200)' : '')]);
  else if (province === 'ON') f.push(['ON428', 'Ontario tax, the Ontario surtax and the Ontario Health Premium' + donation]);
  else if (PROVINCES[province]) f.push([`${province}428`, `${PROVINCES[province]} tax${donation}`]);
  if (hasBusiness) {
    if (qc) f.push(['GST/QST', gstPaid ? 'If you\'re registered: GST/QST return to Revenu Québec, claim GST paid as input tax credits and QST paid as input tax refunds' : 'Register for GST and QST once business income passes $30,000 in four quarters in a row; both are filed with Revenu Québec']);
    else f.push(['GST/HST', gstPaid ? 'If you\'re registered: GST34 return, claim GST/HST paid as input tax credits' : 'Register for GST/HST once business income passes $30,000 in four quarters in a row; then file GST34']);
  }
  const notes = [];
  if (qc) notes.push('Quebec residents file two returns: the federal T1 (with no provincial 428 form) and the Quebec TP-1. Federal tax is reduced by the 16.5% Quebec abatement.');
  if (hasBusiness && SALES_TAX[province]) notes.push(SALES_TAX[province]);
  if (!province) notes.push('Set your province in Settings to see the provincial form.');
  return { forms: f, notes };
}
// ---------- United States (self-employed: Schedule C) ----------
export const US_STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};
/** A province or state code's name, whichever it is. */
export const regionName = (c) => PROVINCES[c] || US_STATES[c] || c || '';
// Schedule C (Form 1040) expense lines, from the 2026 form. Purchases are tagged with T2125 line numbers; each maps
// to the Schedule C line it belongs on.
export const SCHEDULE_C_LINES = [
  ['8', 'Advertising'], ['9', 'Car and truck expenses'], ['11', 'Contract labor'], ['13', 'Depreciation and section 179 expense'],
  ['15', 'Insurance (other than health)'], ['16c', 'Interest: other'], ['17', 'Legal and professional services'], ['18', 'Office expense'],
  ['20b', 'Rent or lease: other business property'], ['21', 'Repairs and maintenance'], ['22', 'Supplies'], ['23', 'Taxes and licenses'],
  ['24a', 'Travel'], ['24b', 'Deductible meals (50%)'], ['25', 'Utilities'], ['27b', 'Other expenses'],
];
export const T2125_TO_SCHEDULE_C = {
  8360: '11', 8521: '8', 8523: '24b', 8690: '15', 8710: '16c', 8760: '23', 8810: '18', 8811: '22', 8860: '17', 8910: '20b',
  8960: '21', 9200: '24a', 9220: '25', 9224: '27b', 9275: '27b', 9281: '9', 9270: '27b',
};
export const scheduleCLine = (l) => T2125_TO_SCHEDULE_C[l] || '27b';
export const scheduleCLabel = (c) => (SCHEDULE_C_LINES.find((x) => x[0] === c) || [c, 'Other expenses'])[1];
// What a purchase tag reads as in the US: the Schedule C line, with the same wording people picked from.
const US_TAG_LABELS = { 8360: 'Contract labor (paying someone to do your work)', 8710: 'Interest and bank charges', 8760: 'Taxes, licenses and memberships', 8811: 'Supplies', 9220: 'Phone, internet and utilities', 9281: 'Car and truck expenses' };
export const usLineLabel = (l) => US_TAG_LABELS[l] || (T2125_LINES.find((x) => x[0] === l) || [l, 'Other expenses'])[1];
export const lineLabel = (l) => (T2125_LINES.find((x) => x[0] === l) || [l, 'Other expenses'])[1];
export const classLabel = (c) => (CCA_CLASSES.find((x) => x[0] === c) || [c, c ? `Class ${c}` : 'Class not set'])[1];

/**
 * Every business purchase between `from` and `to` (inclusive): transactions
 * marked as business, plus single items marked on receipts (when the whole
 * transaction isn't marked). Optional `project` filter (client / project).
 */
/**
 * A prepaid service plan (extended warranty, AppleCare+...) on the equipment list: an ordinary expense
 * (line 9270), claimed in the years it covers, by days. Days before its first claimed year are left
 * out (they belonged on an earlier return). Returns the row for the part inside [from, to], or null.
 */
const DAY = 86400000;
const dayNum = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / DAY;
const dayStr = (n) => new Date(n * DAY).toISOString().slice(0, 10);
export function planShare(a, from, to) {
  if (!(a.months > 0)) return null;
  const start = dayNum(a.date), d = new Date(start * DAY);
  const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + a.months, d.getUTCDate()) / DAY; // first day not covered
  const lo = Math.max(start, a.claim_from ? dayNum(`${a.claim_from}-01-01`) : start, dayNum(from)), hi = Math.min(end, dayNum(to) + 1);
  if (hi <= lo) return null;
  const share = (hi - lo) / (end - start);
  return { date: dayStr(lo), vendor: 'Equipment list', what: `${a.name} (${Math.round(share * 1000) / 10}% of a ${a.months}-month plan)`, type: 'expense', line: '9270', cls: null,
    project: '', amount: Math.round(a.cost * share * 100) / 100, pct: a.pct, deductible: Math.round(a.cost * share * a.pct) / 100, tax: null, txId: null, receiptId: null, assetId: a.id, docId: a.doc_id ?? null };
}
// ---------- GST/HST input tax credits ----------
// gst (a setting): { [personId]: { from: 'YYYY-MM-DD', zeroRated, sales: { [year]: amount } } }
export const gstReg = (gst, person) => (person != null && gst?.[person]?.from ? gst[person] : null);
export const ITC_RULES = {
  expense: 'The business share of the GST',
  capital: 'Equipment used mostly (over 50%) for business: all of its GST',
  'on hand': 'Owned before registering and still used for business: the GST on its value on the start date',
  'mostly personal': 'Equipment used half or less for business: no GST back',
  home: 'Home office costs: no GST back unless the home is used mostly for business',
  'no GST': 'No claimable GST on this one',
  before: 'A cost used up before registering: no GST back',
  missing: 'GST paid not entered yet',
  'needs value': 'Owned before registering: enter its value on the start date to claim its GST',
  'not registered': 'Not registered for GST at the time',
};
/**
 * The input tax credit (GST you get back) on one business cost, under the rules for a sole proprietor:
 * ordinary costs at their business share, equipment all-or-nothing on the over-50% test, nothing on a
 * home office, and for equipment owned before registering, the GST on its value on the start date.
 */
export function itcFor({ type, gst, pct = 100, line = null, date, cost = 0, regValue = null }, regFrom) {
  if (!regFrom) return { itc: 0, rule: 'not registered' };
  // the rules that rule a cost out whatever its GST was
  if (type === 'home') return { itc: 0, rule: 'home' };
  if (date < regFrom && type !== 'capital') return { itc: 0, rule: 'before' };
  if (type === 'capital' && !(pct > 50)) return { itc: 0, rule: 'mostly personal' };
  if (gst == null) return { itc: 0, rule: 'missing' };
  if (!(gst > 0)) return { itc: 0, rule: 'no GST' };
  if (date < regFrom) {
    if (regValue == null) return { itc: 0, rule: 'needs value' };
    return { itc: Math.round(gst * Math.min(1, cost > 0 ? regValue / cost : 0) * 100) / 100, rule: 'on hand' };
  }
  if (type === 'capital') return { itc: Math.round(gst * 100) / 100, rule: 'capital' };
  return { itc: Math.round(gst * (pct / 100) * (line === '8523' ? 0.5 : 1) * 100) / 100, rule: 'expense' };
}

export function businessReport({ transactions, receipts = [], from, to, project = '', entity = null, person = null, entities = [], shares = [], categories = [], assets = [], gst = {} }) {
  const owner = new Map(entities.map((e) => [e.id, e.owner]));
  // GST you get back isn't also a cost for income tax: costs after registration count without it
  const regFrom = (ent) => gstReg(gst, owner.get(ent))?.from || null;
  const onlyEnt = entities.length === 1 ? entities[0].id : null;
  const keep = (ent) => (entity == null || ent === entity) && (person == null || (ent != null && owner.get(ent) === person));
  const inRange = (d) => d && d >= from && d <= to;
  const proj = project.trim().toLowerCase();
  const rows = [];
  const txById = new Map(transactions.map((t) => [t.id, t]));
  const rcByTx = new Map(); for (const r of receipts) if (r.tx_id) rcByTx.set(r.tx_id, r);
  for (const t of transactions) {
    if (!t.biz || t.kind !== 'expense' || !inRange(t.date)) continue;
    if (proj && (t.biz_project || '').toLowerCase() !== proj) continue;
    const ent = t.biz_entity ?? onlyEnt; // no business picked: the only one, like receipts and equipment
    if (!keep(ent)) continue;
    const pct = t.biz_pct ?? 100;
    const line = t.biz === 'expense' ? t.biz_class || '9270' : null;
    const share = (pct / 100) * (line === '8523' ? 0.5 : 1);
    const g = itcFor({ type: t.biz, gst: t.biz_tax, pct, line, date: t.date }, regFrom(ent));
    const deductible = t.biz === 'capital' ? (t.amount - g.itc) * (pct / 100) : t.amount * share - g.itc;
    rows.push({ entity: ent, date: t.date, vendor: t.description, what: t.note || '', type: t.biz, line, cls: t.biz === 'capital' ? t.biz_class || '' : null,
      project: t.biz_project || '', amount: t.amount, pct, deductible: Math.round(deductible * 100) / 100, tax: t.biz_tax ?? null, itc: g.itc, itcRule: g.rule, txId: t.id, receiptId: rcByTx.get(t.id)?.id ?? null });
  }
  // a share of whole categories (rent, internet…), for every purchase in them not already marked
  if (!proj) for (const sh of shares) {
    if (!keep(sh.entity ?? onlyEnt)) continue;
    const cname = categories.find((c) => c.id === sh.category_id)?.name || 'Category';
    for (const t of transactions) {
      if (t.kind !== 'expense' || t.category_id !== sh.category_id || t.biz || !inRange(t.date)) continue;
      if ((sh.from_date && t.date < sh.from_date) || (sh.to_date && t.date > sh.to_date)) continue;
      const home = sh.line === '9945';
      const g = itcFor({ type: home ? 'home' : 'expense', gst: t.biz_tax, pct: sh.pct, line: sh.line, date: t.date }, regFrom(sh.entity ?? onlyEnt));
      rows.push({ entity: sh.entity ?? onlyEnt, date: t.date, vendor: t.description, what: `${sh.pct}% of ${cname}${home ? ' (home office)' : ''}`, type: home ? 'home' : 'expense', line: sh.line, cls: null,
        project: '', amount: t.amount, pct: sh.pct, deductible: Math.round(t.amount * sh.pct - g.itc * 100) / 100, tax: t.biz_tax ?? null, itc: g.itc, itcRule: g.rule, txId: t.id, receiptId: rcByTx.get(t.id)?.id ?? null, share: true });
    }
  }
  if (!proj) for (const r of receipts) {
    const t = r.tx_id ? txById.get(r.tx_id) : null;
    if (t && t.biz) continue; // whole purchase already counted
    const date = r.date || t?.date;
    if (!inRange(date)) continue;
    const ent = r.biz_entity ?? t?.biz_entity ?? onlyEnt;
    if (!keep(ent)) continue;
    for (const i of r.items || []) {
      if (!i.biz) continue;
      const [type, code] = i.biz.split(':');
      const line = type === 'expense' ? code || '9270' : null;
      rows.push({ entity: ent, date, vendor: r.store || t?.description || 'Receipt', what: i.name, type, line, cls: type === 'capital' ? code || '' : null,
        project: '', amount: i.amount, pct: 100, deductible: Math.round(i.amount * (line === '8523' ? 0.5 : 1) * 100) / 100, tax: null, txId: t?.id ?? null, receiptId: r.id });
    }
  }
  // equipment from the equipment list (bought before you tracked it here, or before you started claiming)
  if (!proj) for (const a of assets) {
    const reg = regFrom(a.entity ?? onlyEnt);
    if (a.cls === 'plan') {
      const g = itcFor({ type: 'expense', gst: a.gst, pct: a.pct, date: a.date }, reg);
      const r = planShare(g.itc > 0 ? { ...a, cost: a.cost - a.gst } : a, from, to);
      if (r && keep(a.entity ?? onlyEnt)) rows.push({ entity: a.entity ?? onlyEnt, ...r });
      continue;
    }
    if (!inRange(a.date) || !keep(a.entity ?? onlyEnt)) continue;
    const g = itcFor({ type: 'capital', gst: a.gst, pct: a.pct, date: a.date, cost: a.cost, regValue: a.reg_value }, reg);
    rows.push({ entity: a.entity ?? onlyEnt, date: a.date, vendor: 'Equipment list', what: a.name, type: 'capital', line: null, cls: a.cls,
      project: '', amount: a.cost, pct: a.pct, deductible: Math.round((a.cost - g.itc) * a.pct) / 100, tax: a.gst ?? null, itc: g.itc, itcRule: g.rule, txId: null, receiptId: null, assetId: a.id, docId: a.doc_id ?? null, claimFrom: a.claim_from ?? null });
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

/** The numbers to fill in for a tax year. */
export function taxSummary({ transactions, receipts = [], categories, year, entity = null, person = null, entities = [], documents = [], shares = [], assets = [], gst = {}, country = 'CA' }) {
  const us = country === 'US';
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const rows = businessReport({ transactions, receipts, from, to, entity, person, entities, shares, categories, assets, gst });
  const everCapital = businessReport({ transactions, receipts, from: '1900-01-01', to, entity, person, entities, assets, gst }).filter((r) => r.type === 'capital');
  const owner = new Map(entities.map((e) => [e.id, e.owner]));
  const isBizIncome = (c) => c && c.kind === 'income' && (c.business || c.entity) && (entity == null || c.entity === entity) && (person == null || (c.entity != null && owner.get(c.entity) === person));
  const cat = new Map(categories.map((c) => [c.id, c]));
  const inYear = (t) => t.date >= from && t.date <= to;
  const bizIncomeCats = categories.filter(isBizIncome);
  const incomeRows = transactions.filter((t) => t.kind === 'income' && inYear(t) && isBizIncome(cat.get(t.category_id))).map((t) => ({ date: t.date, amount: t.amount, entity: cat.get(t.category_id).entity ?? null }));
  const income = incomeRows.reduce((a, t) => a + t.amount, 0);
  // official donation receipts on file (claimed by one person; unassigned ones show for everyone)
  const donationReceipts = documents.filter((d) => d.kind === 'donation' && (d.date || '').startsWith(String(year)) && (person == null || d.person == null || d.person === person));
  const lines = new Map();
  for (const r of rows.filter((r) => r.type === 'expense')) lines.set(r.line, (lines.get(r.line) || 0) + r.deductible);
  const classes = new Map();
  for (const r of rows.filter((r) => r.type === 'capital')) classes.set(r.cls, (classes.get(r.cls) || 0) + r.deductible);
  const expenses = [...lines.values()].reduce((a, v) => a + v, 0);
  // Canada: capital cost allowance, class by class over the years. US: 100% bonus depreciation (property acquired after
  // Jan 19, 2025), so equipment is written off in the year it's first claimed; shown as one "class" for line 13.
  const firstClaim = (r) => Math.max(+r.date.slice(0, 4), r.claimFrom || 0);
  const usNow = us ? everCapital.filter((r) => firstClaim(r) === year) : [];
  const cca = us ? (usNow.length ? [{ cls: 'US', rate: 1, opening: 0, brought: r2(usNow.filter((r) => +r.date.slice(0, 4) < year).reduce((a, r) => a + r.deductible, 0)), additions: r2(usNow.reduce((a, r) => a + r.deductible, 0)), factor: 1, cca: r2(usNow.reduce((a, r) => a + r.deductible, 0)), closing: 0, items: usNow.map((r) => ({ what: r.what || r.vendor || 'Equipment', date: r.date, amount: r.deductible })) }] : [])
    : ccaSchedule(everCapital.map((r) => ({ cls: r.cls, year: +r.date.slice(0, 4), amount: r.deductible, claimFrom: r.claimFrom ?? null })), year);
  // equipment bought by now whose first claim is a later year
  const waiting = everCapital.filter((r) => r.claimFrom && r.claimFrom > year).map((r) => ({ what: r.what, from: r.claimFrom, amount: r.deductible }));
  const ccaTotal = cca.reduce((a, c) => a + c.cca, 0);
  const homeRows = rows.filter((r) => r.type === 'home');
  const home = homeRows.reduce((a, r) => a + r.deductible, 0);
  const beforeHome = income - expenses - ccaTotal;
  const homeAllowed = Math.min(home, Math.max(0, beforeHome)); // can't create or increase a loss
  const donations = transactions.filter((t) => t.kind === 'expense' && inYear(t) && cat.get(t.category_id)?.role === 'giving').reduce((a, t) => a + t.amount, 0);
  return {
    year, income: r2(income), incomeRows, incomeCategories: bizIncomeCats.map((c) => c.name),
    expenseLines: us ? SCHEDULE_C_LINES.map(([c, label]) => ({ line: c, label, amount: r2([...lines].filter(([l]) => scheduleCLine(l) === c).reduce((a, [, v]) => a + v, 0)) })).filter((x) => x.amount)
      : T2125_LINES.filter(([l]) => lines.has(l)).map(([l, label]) => ({ line: l, label, amount: r2(lines.get(l)) })),
    expenses: r2(expenses), netBeforeCCA: r2(income - expenses),
    capital: [...classes.entries()].map(([cls, amount]) => ({ cls, label: classLabel(cls), amount: r2(amount) })).sort((a, b) => b.amount - a.amount),
    tax: r2(rows.filter((r) => !r.assetId).reduce((a, r) => a + (r.tax || 0), 0)), itc: r2(rows.filter((r) => !r.assetId).reduce((a, r) => a + (r.itc || 0), 0)), donations: r2(donations), rows,
    cca, ccaTotal: r2(ccaTotal), ccaWaiting: waiting, home: r2(home), homeAllowed: r2(homeAllowed), homeCarry: r2(home - homeAllowed),
    homeLines: [...new Set(homeRows.map((r) => r.what))].map((w) => ({ what: w, amount: r2(homeRows.filter((r) => r.what === w).reduce((a, r) => a + r.deductible, 0)) })),
    netIncome: r2(beforeHome - homeAllowed),
    donationReceipts, donationReceipted: r2(donationReceipts.reduce((a, d) => a + (d.amount || 0), 0)),
  };
}

/**
 * One year's GST/HST return (GST34) for a person, from the start of their registration:
 * sales (line 101), GST charged (103/105), input tax credits (106/108), and the net (109).
 * Sales come from business income tracked here, or for years before tracking, the amount entered.
 * Each cost lists the GST paid, the credit and the rule behind it; equipment owned before
 * registering is claimed on the first return.
 */
export function gstReturn({ transactions, receipts = [], categories, entities = [], shares = [], assets = [], person, year, gst = {} }) {
  const reg = gstReg(gst, person);
  if (!reg) return null;
  const from = reg.from > `${year}-01-01` ? reg.from : `${year}-01-01`, to = `${year}-12-31`;
  if (from > to) return null;
  const owner = new Map(entities.map((e) => [e.id, e.owner]));
  const mine = (ent) => ent != null && owner.get(ent) === person;
  const items = businessReport({ transactions, receipts, from, to, person, entities, shares, categories, assets: [], gst })
    .map((r) => ({ date: r.date, vendor: r.vendor, what: r.what, gst: r.tax, pct: r.pct, itc: r.itc || 0, rule: r.itcRule || 'missing', txId: r.txId, receiptId: r.receiptId }));
  for (const a of assets) {
    if (!mine(a.entity)) continue;
    const bought = a.date >= from && a.date <= to, onHand = a.date < reg.from && reg.from >= from && reg.from <= to && a.cls !== 'plan';
    if (!bought && !onHand) continue;
    const g = itcFor({ type: a.cls === 'plan' ? 'expense' : 'capital', gst: a.gst, pct: a.pct, date: a.date, cost: a.cost, regValue: a.reg_value }, reg.from);
    items.push({ date: a.date, vendor: 'Equipment list', what: a.name, gst: a.gst ?? null, pct: a.pct, itc: g.itc, rule: g.rule, assetId: a.id, onHand });
  }
  items.sort((a, b) => a.date.localeCompare(b.date));
  const tracked = taxSummary({ transactions, categories, year, person, entities }).incomeRows.filter((t) => t.date >= from).reduce((s, t) => s + t.amount, 0);
  const entered = reg.sales?.[year] ?? null;
  const sales = r2(tracked || entered || 0);
  const l103 = reg.zeroRated ? 0 : r2(sales * 0.05);
  const l106 = r2(items.reduce((s, i) => s + i.itc, 0));
  const l109 = r2(l103 - l106);
  return {
    year, from, to, regFrom: reg.from, zeroRated: !!reg.zeroRated, sales, salesFrom: tracked ? 'tracked' : entered != null ? 'entered' : 'none',
    l101: sales, l103, l105: l103, l106, l108: l106, l109, refund: l109 < 0 ? -l109 : 0, owing: l109 > 0 ? l109 : 0,
    items, missing: items.filter((i) => i.rule === 'missing' || i.rule === 'needs value'),
    fileBy: `${year + 1}-06-15`, payBy: `${year + 1}-04-30`,
  };
}

// ---------- personal tax items (outside the business statement) ----------
export const TAX_ITEM_KINDS = [
  ['fhsa', 'FHSA contribution'], ['rrsp', 'RRSP contribution'],
  ['moving_transport', 'Moving: movers, truck rental, truck fuel, storage'], ['moving_vehicle', 'Moving: driving your own vehicle (km × CRA rate)'],
  ['moving_meals', 'Moving: meals on the way'], ['moving_lodging', 'Moving: hotels and temporary living'], ['moving_other', 'Moving: other (lease cancellation, utility hookups…)'],
  ['instalment', 'Tax instalment paid to the CRA'], ['tuition_carry', 'Unused tuition carried in (federal, from your last notice of assessment)'], ['residence', 'Moved to a province (lived and worked there from this date)'],
  ['tax_owing', 'Net tax owing on a notice of assessment (for instalments)'],
];
export const TAX_ITEM_KINDS_US = [
  ['sep', 'SEP-IRA or solo 401(k) contribution'], ['ira', 'Traditional IRA contribution'], ['hsa', 'HSA contribution'],
  ['health_ins', 'Health insurance premiums (self-employed)'], ['us_wages', 'Wages from a job (W-2 box 1)'],
  ['us_withheld', 'Income tax withheld from wages (W-2 federal and state)'], ['us_instalment', 'Estimated tax paid (IRS or state)'],
  ['residence', 'Moved to a state (lived and worked there from this date)'],
  ['us_tax_owing', 'Total tax on last year\'s Form 1040 (for estimated payments)'],
  ['us_agi', 'Adjusted gross income on last year\'s Form 1040'],
  ['us_interest', 'Interest earned (1099-INT)'], ['us_dividends', 'Dividends (1099-DIV box 1a)'], ['us_qualified', 'Qualified dividends (1099-DIV box 1b)'],
  ['us_gain_long', 'Capital gain or loss, held over a year'], ['us_gain_short', 'Capital gain or loss, held a year or less'],
  ['us_other_income', 'Other income (unemployment, rental profit, prizes)'],
  ['us_mortgage', 'Mortgage interest on your home (Form 1098)'], ['us_property_tax', 'Property tax on your home'],
  ['us_medical', 'Medical and dental costs (not paid back by insurance)'], ['us_charity', 'Gifts to charity without a receipt in Documents'],
  ['us_childcare', 'Child or dependent care costs (so you can work)'],
  ['us_aotc', 'College costs for one student, first four years (add one per student)'], ['us_llc', 'Other tuition and course fees (grad school, job courses)'],
];
/** US items whose amount can be negative (a capital loss). */
/** Canadian items only: a US state left over from United States tax help isn't a province. */
export const caItems = (items) => items.filter((i) => i.kind !== 'residence' || PROVINCES[i.province]);
export const US_SIGNED_KINDS = ['us_gain_long', 'us_gain_short', 'us_other_income'];
export const taxKindLabel = (k, us = false) => ((us ? TAX_ITEM_KINDS_US : TAX_ITEM_KINDS).find((x) => x[0] === k) || TAX_ITEM_KINDS.find((x) => x[0] === k) || [k, k])[1];
/** Where someone lived on a date, from their "moved to" items: null when it's before the first one. */
export function provinceOn(residences, date) {
  let p = null;
  for (const r of [...residences].sort((a, b) => a.date.localeCompare(b.date))) if (r.date <= date) p = r.province;
  return p;
}
/**
 * One person's tax items for a year, totalled the way the return asks for them.
 * `incomeRows` are their business income deposits ({ date, amount }) for the province split.
 */
export function personalTax({ items = [], transactions = [], year, person = null, incomeRows = [] }) {
  const txById = new Map(transactions.map((t) => [t.id, t]));
  const mine = items.filter((i) => person == null || i.person == null || i.person === person);
  const amt = (i) => i.amount ?? txById.get(i.tx_id)?.amount ?? 0;
  // unused tuition: this year's entry, or the latest earlier one
  const tuitionItem = mine.filter((i) => i.kind === 'tuition_carry' && i.year <= year).sort((a, b) => b.year - a.year)[0] || null;
  const inYear = mine.filter((i) => i.year === year && i.kind !== 'residence' && i.kind !== 'tuition_carry').map((i) => ({ ...i, value: r2(amt(i)) }));
  const sum = (pred) => r2(inYear.filter(pred).reduce((a, i) => a + i.value, 0));
  const moving = inYear.filter((i) => i.kind.startsWith('moving_'));
  const residences = mine.filter((i) => i.kind === 'residence' && i.date);
  const moveIn = residences.filter((r) => r.date.startsWith(String(year))).sort((a, b) => a.date.localeCompare(b.date)).at(-1) || null;
  const split = new Map();
  for (const t of incomeRows) { const p = provinceOn(residences, t.date) || '?'; split.set(p, r2((split.get(p) || 0) + t.amount)); }
  const moveDate = moveIn?.date || moving.map((i) => i.date).filter(Boolean).sort()[0] || null;
  return {
    items: inYear, tuition: tuitionItem ? { amount: amt(tuitionItem), year: tuitionItem.year } : null,
    fhsa: sum((i) => i.kind === 'fhsa'), rrsp: sum((i) => i.kind === 'rrsp'), instalments: sum((i) => i.kind === 'instalment'),
    by: Object.fromEntries([...new Set(inYear.map((i) => i.kind))].map((k) => [k, sum((i) => i.kind === k)])),
    moving: {
      total: sum((i) => i.kind.startsWith('moving_')),
      transport: sum((i) => i.kind === 'moving_transport'), vehicle: sum((i) => i.kind === 'moving_vehicle'), meals: sum((i) => i.kind === 'moving_meals'),
      lodging: sum((i) => i.kind === 'moving_lodging'), other: sum((i) => i.kind === 'moving_other'),
      km: r2(moving.filter((i) => i.kind === 'moving_vehicle').reduce((a, i) => a + (i.km || 0), 0)),
      date: moveDate, items: moving,
      incomeAfter: moveDate ? r2(incomeRows.filter((t) => t.date >= moveDate).reduce((a, t) => a + t.amount, 0)) : null,
    },
    provinceDec31: provinceOn(residences, `${year}-12-31`),
    moved: moveIn ? { date: moveIn.date, to: moveIn.province, from: provinceOn(residences, addDay(moveIn.date, -1)) } : null,
    split: [...split.entries()].map(([province, income]) => ({ province, income })).sort((a, b) => b.income - a.income),
  };
}

// ---------- shop names ----------
// Readable names for the cryptic way banks print common Canadian shops. Your own names (set in a transaction's
// Edit window) win over these. Order matters: the first match is used.
export const BUILTIN_SHOPS = [
  [/\bSDM\b|SHOPPERS DRUG/, 'Shoppers Drug Mart'],
  [/(^|\W)CHV\d|CHEVRON/, 'Chevron'],
  [/PETRO-?\s?CAN/, 'Petro-Canada'],
  [/\bESSO\b/, 'Esso'],
  [/(^|\W)SHELL\b/, 'Shell'],
  [/\bAMZN\b|AMAZON\.CA|AMAZON\.COM/, 'Amazon'],
  [/REAL CDN SUPERSTORE|\bRCSS\b|SUPERSTORE/, 'Real Canadian Superstore'],
  [/COSTCO/, 'Costco'],
  [/SAVE[\s-]?ON[\s-]?FOODS/, 'Save-On-Foods'],
  [/\bSAFEWAY\b/, 'Safeway'],
  [/\bSOBEYS\b/, 'Sobeys'],
  [/NO ?FRILLS/, 'No Frills'],
  [/WAL-?\s?MART/, 'Walmart'],
  [/DOLLARAMA/, 'Dollarama'],
  [/CDN TIRE|CANADIAN TIRE/, 'Canadian Tire'],
  [/HOME DEPOT/, 'Home Depot'],
  [/LONDON DRUGS/, 'London Drugs'],
  [/\bNAPA\b/, 'NAPA Auto Parts'],
  [/LTTSTORE/, 'LTT Store'],
  [/TIM ?HORTON/, 'Tim Hortons'],
  [/STARBUCKS/, 'Starbucks'],
  [/MCDONALD/, "McDonald's"],
  [/\bA&W\b/, 'A&W'],
  [/UBER\s?EATS|UBEREATS/, 'Uber Eats'],
  [/\bUBER\b|UBERTRIP/, 'Uber'],
  [/SKIP\s?THE\s?DISHES/, 'SkipTheDishes'],
  [/UNITED AIR/, 'United Airlines'],
  [/WESTJET/, 'WestJet'],
  [/AIR CANADA/, 'Air Canada'],
  [/AIRBNB/, 'Airbnb'],
  [/EXPEDIA/, 'Expedia'],
  [/PARKN?'?FLY/, "Park'N Fly"],
  [/APPLE\.COM/, 'Apple'],
  [/NETFLIX/, 'Netflix'],
  [/SPOTIFY/, 'Spotify'],
  [/\bICBC\b/, 'ICBC (car insurance)'],
  [/TELUS MOBILITY/, 'Telus Mobility'],
  [/\bTELUS\b/, 'Telus'],
  [/PUBLIC MOBILE/, 'Public Mobile'],
  [/\bNSLSC\b/, 'Student loan (NSLSC)'],
  [/\bWISE\b/, 'Wise'],
];
// names: Map of shop key -> your name. Returns the name to show, or '' to show the bank's text as is.
export function shopName(t, names) {
  const own = t.shop_key && names?.get(t.shop_key);
  if (own) return own;
  const d = String(t.description || '').toUpperCase();
  for (const [re, n] of BUILTIN_SHOPS) if (re.test(d)) return n;
  return '';
}
