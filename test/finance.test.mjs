import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, recurring, enrich } from '../public/finance.js';

const cats = [
  { id: 1, name: 'Groceries', kind: 'expense', role: 'spending', budget: 400, archived: 0 },
  { id: 2, name: 'Other', kind: 'expense', role: 'spending', budget: null, archived: 0 },
  { id: 3, name: 'Tithe', kind: 'expense', role: 'giving', budget: null, archived: 0 },
  { id: 10, name: 'Pay', kind: 'income', role: 'earned', archived: 0 },
  { id: 11, name: 'Expense reimbursement', kind: 'income', role: 'reimbursement', archived: 0 },
  { id: 12, name: 'Tax refund', kind: 'income', role: 'other', archived: 0 },
];
let id = 0;
const tx = (date, amount, kind, category_id, extra = {}) => ({ id: ++id, date, description: extra.description || 'X', amount, kind, category_id, note: '', reimb_from: null, reimb_amount: null, ...extra });
function data() {
  const t = [];
  for (const m of ['01', '02', '03']) {
    t.push(tx(`2026-${m}-05`, 5000, 'income', 10));
    t.push(tx(`2026-${m}-10`, 400, 'expense', 1));
  }
  t.push(tx('2026-02-12', 300, 'expense', 2, { reimb_from: 'Sam' }));            // fully paid back
  t.push(tx('2026-02-20', 300, 'income', 11, { reimb_from: 'Sam' }));            // Sam pays back
  t.push(tx('2026-03-02', 315, 'expense', 1, { reimb_from: 'Northwind', reimb_amount: 300 })); // only $300 paid back
  t.push(tx('2026-03-15', 500, 'expense', 3));                                     // tithe given
  t.push(tx('2026-03-16', 120, 'income', 12));                                     // tax refund
  t.push(tx('2026-03-17', 999, 'transfer', null));                                 // ignored
  return { categories: cats, transactions: t, settings: { tithePct: 0.1 } };
}

test('paid-back purchases are left out of spending and the money back is not income', () => {
  const M = buildModel(data(), { today: '2026-04-02' });
  assert.equal(M.avg.months, 3);
  assert.equal(M.ytd.spending, 400 * 3 + 15);        // $300 Sam purchase gone, $15 of the $315 stays
  assert.equal(M.ytd.gross, 400 * 3 + 300 + 315);     // what a plain spreadsheet would count
  assert.equal(M.ytd.earned, 15000);                  // reimbursement & tax refund not earned
  assert.equal(M.ytd.otherIn, 120);
  assert.equal(M.ytd.reimbIn, 300);
});

test('tithe is 10% of earned income, giving counts toward it', () => {
  const M = buildModel(data(), { today: '2026-04-02' });
  assert.equal(M.tithe.owedYTD, 1500);
  assert.equal(M.tithe.givenYTD, 500);
  assert.equal(M.tithe.balance, 1000);
});

test('ledger shows who still owes what', () => {
  const M = buildModel(data(), { today: '2026-04-02' });
  const by = Object.fromEntries(M.ledger.map((p) => [p.name, p.balance]));
  assert.equal(by.Sam, 0);
  assert.equal(by.Northwind, 300);
  assert.equal(M.owedToYou, 300);
});

test('repeating charges are found', () => {
  const t = ['06', '07', '08', '09', '10', '11'].map((m) => tx(`2026-${m}-03`, 13.32, 'expense', 2, { description: `Spotify P${m}X9`, shop_key: 'SPOTIFY' }));
  const all = enrich({ categories: cats, transactions: t });
  const r = recurring(all, '2026-12');
  assert.equal(r.length, 1);
  assert.equal(Math.round(r[0].yearly), Math.round(13.32 * 12));
  // three different bills paid from chequing are three shops, not one "MISC PAYMENT" subscription
  const bills = ['06', '07', '08', '09', '10', '11'].flatMap((m) => ['BC HYDRO', 'NETFLIX', 'GYM'].map((s) => tx(`2026-${m}-05`, s === 'GYM' ? 40 : 25, 'expense', 2, { description: `MISC PAYMENT · ${s}`, shop_key: s })));
  assert.equal(recurring(enrich({ categories: cats, transactions: bills }), '2026-12').length, 3);
});

test('a grocery budget is split with essentials first and treats capped', async () => {
  const { splitGroceryBudget } = await import('../public/finance.js');
  const B = (id, name, builtin, priority) => ({ id, name, builtin, priority });
  const buckets = [B(1, 'Produce', 'produce', 'essential'), B(2, 'Meat & seafood', 'meat', 'essential'), B(3, 'Pantry', 'pantry', 'essential'),
    B(4, 'Snacks & sweets', 'snacks', 'treat'), B(5, 'Alcohol', 'alcohol', 'treat'), B(6, 'Pet', 'pet', 'essential'), B(7, 'Other', 'other', 'other')];
  // one snack-heavy Costco run
  const receipts = [{ date: '2026-10-18', items: [{ subcategory: 'Snacks & sweets', amount: 600 }, { subcategory: 'Meat & seafood', amount: 33 }, { subcategory: 'Pantry', amount: 37 }] }];
  const out = splitGroceryBudget({ total: 800, treatPct: 0.1, buckets, receipts, today: '2026-12-14' });
  const by = Object.fromEntries(out.map((o) => [o.name, o.budget]));
  assert.equal(out.reduce((a, o) => a + o.budget, 0), 800);          // adds up exactly
  assert.ok(by['Snacks & sweets'] + by.Alcohol <= 80);                 // treats held to 10%
  assert.ok(by.Other <= 40);                                           // Other at most 5%
  assert.equal(by.Pet, 0);                                             // never bought pet food
  assert.ok(by['Meat & seafood'] > by['Snacks & sweets']);
  assert.ok(out.every((o) => o.budget % 5 === 0 || o.name === 'Meat & seafood'));
  // no receipts at all: a typical split
  const plain = splitGroceryBudget({ total: 1000, buckets, today: '2026-12-14' });
  assert.equal(plain.reduce((a, o) => a + o.budget, 0), 1000);
});

test('business purchases and the tax summary', async () => {
  const { businessReport, taxSummary } = await import('../public/finance.js');
  const categories = [
    { id: 1, name: 'Contract work', kind: 'income', role: 'earned', business: 1 }, { id: 2, name: 'Pay', kind: 'income', role: 'earned', business: 0 },
    { id: 3, name: 'Shopping', kind: 'expense', role: 'spending' }, { id: 4, name: 'Tithe', kind: 'expense', role: 'giving' },
  ];
  let n = 0; const T = (date, amount, kind, category_id, extra = {}) => ({ id: ++n, date, description: extra.description || 'X', amount, kind, category_id, note: '', ...extra });
  const transactions = [
    T('2026-02-01', 5000, 'income', 1), T('2026-02-15', 3000, 'income', 2),
    T('2026-03-01', 400, 'expense', 3, { description: 'Best Buy', biz: 'capital', biz_class: '50', biz_tax: 20 }),
    T('2026-03-05', 80, 'expense', 3, { description: 'Lunch with client', biz: 'expense', biz_class: '8523', biz_project: 'ACME' }),
    T('2026-03-07', 100, 'expense', 3, { description: 'Phone bill', biz: 'expense', biz_class: '9220', biz_pct: 50 }),
    T('2026-04-01', 500, 'expense', 4), T('2025-12-30', 999, 'expense', 3, { biz: 'expense', biz_class: '8810' }),
    T('2026-05-01', 250, 'expense', 3, { description: 'Costco' }),
  ];
  const receipts = [{ id: 9, tx_id: n, store: 'Costco', date: '2026-05-01', items: [{ name: 'MONITOR', amount: 199.99, biz: 'capital:50' }, { name: 'MILK', amount: 5 }] }];
  const S = taxSummary({ transactions, receipts, categories, year: 2026 });
  assert.equal(S.income, 5000);                                  // only business income
  assert.deepEqual(S.expenseLines.map((l) => [l.line, l.amount]), [['8523', 40], ['9220', 50]]); // meals 50%, phone 50% use
  assert.equal(S.expenses, 90);
  assert.equal(S.netBeforeCCA, 4910);
  assert.deepEqual(S.capital.map((c) => [c.cls, c.amount]), [['50', 599.99]]); // laptop + monitor from a receipt
  assert.equal(S.tax, 20);
  assert.equal(S.donations, 500);
  // expense report for one client
  const acme = businessReport({ transactions, receipts, from: '2026-01-01', to: '2026-12-31', project: 'ACME' });
  assert.deepEqual(acme.map((r) => r.vendor), ['Lunch with client']);
});

test('tax summary for one business or one person', async () => {
  const { taxSummary, businessReport } = await import('../public/finance.js');
  const entities = [{ id: 1, name: 'My contracting', owner: 10 }, { id: 2, name: 'Partner photography', owner: 20 }];
  const categories = [{ id: 1, name: 'Contract', kind: 'income', entity: 1, business: 1 }, { id: 2, name: 'Photo shoots', kind: 'income', entity: 2, business: 1 }, { id: 3, name: 'Gear', kind: 'expense', role: 'spending' }];
  const transactions = [
    { id: 1, date: '2026-01-10', amount: 4000, kind: 'income', category_id: 1 }, { id: 2, date: '2026-01-11', amount: 900, kind: 'income', category_id: 2 },
    { id: 3, date: '2026-02-01', amount: 300, kind: 'expense', category_id: 3, description: 'Monitor', biz: 'capital', biz_class: '50', biz_entity: 1 },
    { id: 4, date: '2026-02-02', amount: 1200, kind: 'expense', category_id: 3, description: 'Camera', biz: 'capital', biz_class: '8', biz_entity: 2 },
    { id: 5, date: '2026-02-03', amount: 60, kind: 'expense', category_id: 3, description: 'Paper', biz: 'expense', biz_class: '8811', biz_entity: 2 },
  ];
  const documents = [{ kind: 'donation', date: '2026-12-31', amount: 100, person: 10 }, { kind: 'donation', date: '2026-12-31', amount: 50, person: 20 }, { kind: 'donation', date: '2026-06-01', amount: 25, person: null }];
  const mine = taxSummary({ transactions, categories, entities, documents, year: 2026, person: 10 });
  assert.equal(mine.income, 4000);
  assert.deepEqual(mine.capital.map((c) => [c.cls, c.amount]), [['50', 300]]);
  assert.equal(mine.expenses, 0);
  assert.equal(mine.donationReceipted, 125);           // theirs plus the unassigned one
  const photo = taxSummary({ transactions, categories, entities, documents, year: 2026, entity: 2 });
  assert.equal(photo.income, 900);
  assert.equal(photo.expenses, 60);
  const all = taxSummary({ transactions, categories, entities, documents, year: 2026 });
  assert.equal(all.income, 4900);
  assert.equal(businessReport({ transactions, entities, from: '2026-01-01', to: '2026-12-31', person: 20 }).length, 2);
});

test('capital cost allowance over the years, and home office', async () => {
  const { ccaSchedule, taxSummary, formsFor } = await import('../public/finance.js');
  // $1,000 of computer gear (class 50, 55%) bought in 2026: no half-year cut 2024-2027
  assert.deepEqual(ccaSchedule([{ cls: '50', year: 2026, amount: 1000 }], 2026).map((r) => [r.opening, r.additions, r.cca, r.closing]), [[0, 1000, 550, 450]]);
  assert.deepEqual(ccaSchedule([{ cls: '50', year: 2026, amount: 1000 }], 2027).map((r) => [r.opening, r.cca, r.closing]), [[450, 247.5, 202.5]]);
  // from 2028 the half-year rule is back
  assert.equal(ccaSchedule([{ cls: '8', year: 2028, amount: 1000 }], 2028)[0].cca, 100);
  // 2022 purchases got the 1.5x boost
  assert.equal(ccaSchedule([{ cls: '8', year: 2022, amount: 1000 }], 2022)[0].cca, 300);

  const entities = [{ id: 1, name: 'Contracting', owner: 10 }];
  const categories = [{ id: 1, name: 'Contract', kind: 'income', entity: 1 }, { id: 2, name: 'Rent', kind: 'expense', role: 'spending' }, { id: 3, name: 'Internet', kind: 'expense', role: 'spending' }, { id: 4, name: 'Gear', kind: 'expense' }];
  const tx = [
    { id: 1, date: '2026-01-05', amount: 2000, kind: 'income', category_id: 1 },
    ...Array.from({ length: 12 }, (_, m) => ({ id: 10 + m, date: `2026-${String(m + 1).padStart(2, '0')}-01`, amount: 2000, kind: 'expense', category_id: 2, description: 'Rent' })),
    { id: 30, date: '2026-03-01', amount: 100, kind: 'expense', category_id: 3, description: 'Shaw' },
    { id: 31, date: '2025-06-01', amount: 1000, kind: 'expense', category_id: 4, description: 'Laptop', biz: 'capital', biz_class: '50', biz_entity: 1 },
  ];
  const shares = [{ entity: 1, category_id: 2, pct: 10, line: '9945' }, { entity: 1, category_id: 3, pct: 50, line: '9220' }];
  const S = taxSummary({ transactions: tx, categories, entities, shares, year: 2026 });
  assert.deepEqual(S.expenseLines.map((l) => [l.line, l.amount]), [['9220', 50]]);
  assert.equal(S.ccaTotal, 247.5);                 // second year of the 2025 laptop
  assert.equal(S.home, 2400);                       // 10% of $24,000 rent
  assert.equal(S.homeAllowed, 1702.5);              // limited to income left: 2000 - 50 - 247.5
  assert.equal(S.homeCarry, 697.5);
  assert.equal(S.netIncome, 0);
  const F = formsFor({ province: 'BC', hasBusiness: true, hasCapital: true, hasHome: true, hasDonations: true });
  assert.ok(F.forms.some(([n]) => n === 'BC428'));
  assert.ok(F.notes.some((n) => n.includes('PST')));
});

test('an allowance is tithed only on what is left after what it pays for', async () => {
  const { buildModel } = await import('../public/finance.js');
  const categories = [
    { id: 1, name: 'Salary', kind: 'income', role: 'earned' },
    { id: 2, name: 'Meal allowance', kind: 'income', role: 'allowance', covers: 3 },
    { id: 3, name: 'Field meals', kind: 'expense', role: 'spending', budget: 50 },
    { id: 4, name: 'Tithe', kind: 'expense', role: 'giving' },
  ];
  const T = (id, date, amount, kind, category_id) => ({ id, date, description: 'x', amount, kind, category_id });
  const transactions = [
    T(1, '2026-01-15', 5000, 'income', 1),
    T(2, '2026-01-20', 120, 'expense', 3),          // meals before the allowance lands
    T(3, '2026-02-01', 500, 'income', 2),
    T(4, '2026-02-10', 80, 'expense', 3),
    T(5, '2026-03-01', 300, 'income', 2),
  ];
  const M = buildModel({ categories, transactions, settings: { tithePct: 0.1 } }, { year: 2026, today: '2026-03-15' });
  assert.deepEqual(M.months.slice(0, 3).map((m) => m.allowExcess), [0, 300, 300]); // 500 - 200 spent, then +300
  assert.equal(M.tithe.allowExcess, 600);
  assert.equal(M.tithe.owedYTD, 560);                  // 10% of 5000 + 10% of 600
  assert.equal(M.ytd.earned, 5000);                    // the allowance isn't earned income
  const meals = M.categories.find((c) => c.id === 3);
  assert.equal(meals.allowance, 'Meal allowance');
  assert.equal(meals.budget, 300);                     // this month's allowance is its budget
  assert.ok(!M.insights.some((i) => String(i.id).includes('budget') && String(i.id).endsWith('-3')));
});

test('receipt items in another category split the purchase', async () => {
  const { buildModel } = await import('../public/finance.js');
  const categories = [{ id: 1, name: 'Groceries', kind: 'expense', role: 'spending' }, { id: 2, name: 'Clothing', kind: 'expense', role: 'spending' }];
  const transactions = [{ id: 1, date: '2026-10-19', description: 'COSTCO', amount: 110, kind: 'expense', category_id: 1 }];
  // $100 of items before tax, $110 charged: the gloves are 20% of the items, so $22 of the purchase
  const receipts = [{ id: 1, tx_id: 1, items: [{ name: 'GLOVES', amount: 20, category_id: 2 }, { name: 'FOOD', amount: 80, category_id: null }] }];
  const M = buildModel({ categories, transactions, receipts, settings: {} }, { year: 2026, today: '2026-12-01' });
  const by = Object.fromEntries(M.categories.map((c) => [c.name, Math.round(c.ytd * 100) / 100]));
  assert.deepEqual(by, { Groceries: 88, Clothing: 22 });
  assert.equal(M.ytd.spending, 110);   // the total doesn't change
});

test('a returned item comes off the category it was in', async () => {
  const { buildModel } = await import('../public/finance.js');
  const categories = [{ id: 1, name: 'Groceries', kind: 'expense', role: 'spending' }, { id: 2, name: 'Clothing', kind: 'expense', role: 'spending' }];
  const transactions = [
    { id: 1, date: '2026-10-19', description: 'COSTCO', amount: 50, kind: 'expense', category_id: 2 },
    { id: 2, date: '2026-11-20', description: 'COSTCO', amount: -19.94, kind: 'expense', category_id: 1 },   // refund, imported under Groceries
  ];
  const receipts = [{ id: 1, tx_id: 2, total: -19.94, items: [{ name: 'WOMENS GLOV', amount: -18.99, category_id: 2 }] }];
  const M = buildModel({ categories, transactions, receipts, settings: {} }, { year: 2026, today: '2026-12-01' });
  const by = Object.fromEntries(M.categories.map((c) => [c.name, Math.round(c.ytd * 100) / 100]));
  assert.deepEqual(by, { Groceries: 0, Clothing: 30.06 });
});

test('settling up with someone squares everything up to that date, later purchases still count', () => {
  const d = data();
  d.transactions.push(tx('2026-01-20', 50, 'expense', 2, { reimb_from: 'Dad' }));     // paid back in cash, never recorded
  d.transactions.push(tx('2026-02-01', 600, 'income', 11, { reimb_from: 'Dad' }));    // more than was marked for him
  d.transactions.push(tx('2026-03-10', 47.04, 'expense', 2, { reimb_from: 'Dad' }));  // still owed
  const before = buildModel(d, { year: 2026, month: 3 }).ledger.find((p) => p.name === 'Dad');
  assert.equal(before.balance, -502.96);
  d.settings.settledThrough = { Dad: '2026-03-01', Northwind: '2026-03-31' };
  const M = buildModel(d, { year: 2026, month: 3 });
  const dad = M.ledger.find((p) => p.name === 'Dad');
  assert.equal(dad.balance, 47.04);
  assert.equal(dad.settledThrough, '2026-03-01');
  assert.equal(dad.items.length, 2); // still listed, just squared
  assert.equal(M.ledger.find((p) => p.name === 'Northwind').balance, 0);
  assert.equal(M.owedToYou, 47.04);
});

test('a home office share can change on a move date', async () => {
  const { taxSummary } = await import('../public/finance.js');
  const entities = [{ id: 1, name: 'Contracting', owner: 10 }];
  const categories = [{ id: 1, name: 'Contract', kind: 'income', entity: 1 }, { id: 2, name: 'Rent', kind: 'expense', role: 'spending' }];
  const rent = (m, amount) => ({ id: 100 + m, date: `2026-${String(m).padStart(2, '0')}-01`, amount, kind: 'expense', category_id: 2, description: 'Rent' });
  const tx = [{ id: 1, date: '2026-01-05', amount: 100000, kind: 'income', category_id: 1 }, ...[1, 2, 3, 4].map((m) => rent(m, 800)), ...[5, 6, 7, 8, 9, 10, 11, 12].map((m) => rent(m, 1700))];
  const shares = [
    { entity: 1, category_id: 2, pct: 10, line: '9945', from_date: null, to_date: '2026-04-30' },
    { entity: 1, category_id: 2, pct: 19, line: '9945', from_date: '2026-05-01', to_date: null },
  ];
  const S = taxSummary({ transactions: tx, categories, entities, shares, year: 2026 });
  assert.equal(S.home, 320 + 2584);                 // 10% of 4 x $800 + 19% of 8 x $1,700
});

test('equipment from earlier years waits until its first claimed year, then carries forward', async () => {
  const { ccaSchedule, taxSummary } = await import('../public/finance.js');
  // bought 2024, nothing claimed until 2026: full cost joins the opening balance, no first-year rule
  const a = [{ cls: '8', year: 2024, amount: 1000, claimFrom: 2026 }];
  assert.deepEqual(ccaSchedule(a, 2025), []);
  assert.deepEqual(ccaSchedule(a, 2026).map((r) => [r.opening, r.brought, r.additions, r.cca, r.closing]), [[1000, 1000, 0, 200, 800]]);
  assert.deepEqual(ccaSchedule(a, 2027).map((r) => [r.opening, r.brought, r.cca, r.closing]), [[800, 0, 160, 640]]);
  // mixed with a purchase claimed normally in the same class
  const mixed = [...a, { cls: '8', year: 2026, amount: 500 }];
  assert.deepEqual(ccaSchedule(mixed, 2026).map((r) => [r.opening, r.additions, r.cca]), [[1000, 500, 300]]);
  // through the tax summary, at the business share, waiting items listed in earlier years
  const ents = [{ id: 1, name: 'Contracting', owner: 1 }];
  const assets = [{ id: 1, entity: 1, name: 'Desk', date: '2024-05-10', cost: 750, pct: 100, cls: '8', claim_from: 2026 },
    { id: 2, entity: 1, name: 'Headphones', date: '2024-06-06', cost: 1000, pct: 90, cls: '8', claim_from: 2026 },
    { id: 3, entity: 1, name: 'Keyboard', date: '2025-03-21', cost: 200, pct: 100, cls: '50', claim_from: 2026 }];
  const base = { transactions: [], categories: [], entities: ents, assets };
  const y25 = taxSummary({ ...base, year: 2025 });
  assert.equal(y25.ccaTotal, 0);
  assert.equal(y25.ccaWaiting.length, 3);
  const y26 = taxSummary({ ...base, year: 2026 });
  assert.equal(y26.ccaTotal, Math.round((1650 * 0.2 + 200 * 0.55) * 100) / 100);
  assert.equal(y26.rows.length, 0); // bought in earlier years, so not a 2026 purchase
  assert.equal(taxSummary({ ...base, year: 2024 }).capital.reduce((s, c) => s + c.amount, 0), 1650);
});

test('a prepaid service plan is an expense spread over the months it covers', async () => {
  const { taxSummary, planShare } = await import('../public/finance.js');
  const ents = [{ id: 1, name: 'Contracting', owner: 1 }];
  // 36 months from 2025-07-01: half a year in 2025, full years 2026 and 2027, half in 2028
  const plan = { id: 9, entity: 1, name: 'Warranty', date: '2025-07-01', cost: 360, pct: 50, cls: 'plan', months: 36, claim_from: null };
  const yr = (a, y) => planShare(a, `${y}-01-01`, `${y}-12-31`);
  assert.ok(Math.abs(yr(plan, 2025).amount - 360 * 184 / 1096) < 0.01);
  assert.ok(Math.abs(yr(plan, 2026).deductible - 360 * 365 / 1096 * 0.5) < 0.01);
  assert.equal(yr(plan, 2029), null);
  assert.equal(yr(plan, 2024), null);
  // not claimed in 2025: that part is dropped, later years unchanged
  const late = { ...plan, claim_from: 2026 };
  assert.equal(yr(late, 2025), null);
  assert.equal(yr(late, 2026).deductible, yr(plan, 2026).deductible);
  // every year together is the whole cost
  const all = [2025, 2026, 2027, 2028].reduce((s, y) => s + yr(plan, y).amount, 0);
  assert.ok(Math.abs(all - 360) < 0.02);
  // through the tax summary: an ordinary expense on line 9270, not capital
  const S = taxSummary({ transactions: [], categories: [], entities: ents, assets: [plan], year: 2026 });
  assert.equal(S.ccaTotal, 0);
  assert.equal(S.rows.length, 1);
  assert.deepEqual([S.rows[0].type, S.rows[0].line], ['expense', '9270']);
  assert.equal(S.expenses, S.rows[0].deductible);
});

test('GST: input tax credits by rule, costs net of them, and the return', async () => {
  const { itcFor, taxSummary, gstReturn } = await import('../public/finance.js');
  const reg = '2025-05-01';
  assert.deepEqual(itcFor({ type: 'expense', gst: 10, pct: 60, date: '2026-01-05' }, reg), { itc: 6, rule: 'expense' });
  assert.equal(itcFor({ type: 'expense', gst: 10, pct: 100, line: '8523', date: '2026-01-05' }, reg).itc, 5); // meals: half
  assert.deepEqual(itcFor({ type: 'capital', gst: 80, pct: 70, date: '2026-03-01' }, reg), { itc: 80, rule: 'capital' }); // over 50%: all of it
  assert.deepEqual(itcFor({ type: 'capital', gst: 80, pct: 20, date: '2026-03-01' }, reg), { itc: 0, rule: 'mostly personal' });
  assert.equal(itcFor({ type: 'home', gst: 10, pct: 19, date: '2026-03-01' }, reg).rule, 'home');
  assert.equal(itcFor({ type: 'expense', gst: null, date: '2026-03-01' }, reg).rule, 'missing');
  assert.equal(itcFor({ type: 'expense', gst: 0, date: '2026-03-01' }, reg).rule, 'no GST');
  assert.equal(itcFor({ type: 'expense', gst: 10, date: '2025-04-01' }, reg).rule, 'before');
  assert.equal(itcFor({ type: 'capital', gst: 40, pct: 100, date: '2024-05-01', cost: 800 }, reg).rule, 'needs value');
  assert.deepEqual(itcFor({ type: 'capital', gst: 40, pct: 100, date: '2024-05-01', cost: 800, regValue: 400 }, reg), { itc: 20, rule: 'on hand' });
  assert.equal(itcFor({ type: 'expense', gst: 10, date: '2026-01-05' }, null).rule, 'not registered');

  const ents = [{ id: 1, name: 'Contracting', owner: 1 }];
  const cats = [{ id: 5, name: 'Contract pay', kind: 'income', role: 'earned', entity: 1 }, { id: 6, name: 'Internet', kind: 'expense', role: 'spending' }];
  const transactions = [
    { id: 1, date: '2026-02-01', kind: 'income', amount: 10000, category_id: 5 },
    { id: 2, date: '2026-03-01', kind: 'expense', amount: 1050, biz: 'capital', biz_class: '50', biz_pct: 70, biz_entity: 1, biz_tax: 50, description: 'Phone' },
    { id: 3, date: '2026-03-02', kind: 'expense', amount: 105, biz: 'expense', biz_class: '8810', biz_entity: 1, biz_tax: 5, description: 'Supplies' },
    { id: 4, date: '2026-03-03', kind: 'expense', amount: 112, category_id: 6, biz_tax: 5, description: 'Internet bill' },
  ];
  const shares = [{ id: 1, entity: 1, category_id: 6, pct: 60, line: '9220' }];
  const assets = [{ id: 1, entity: 1, name: 'Desk', date: '2024-05-10', cost: 840, pct: 100, cls: '8', gst: 40, reg_value: 420, claim_from: 2026 }];
  const gst = { 1: { from: reg, zeroRated: true, sales: { 2025: 20000 } } };
  const base = { transactions, categories: cats, entities: ents, shares, assets };
  // income tax: costs count without the GST that comes back
  const plain = taxSummary({ ...base, year: 2026 }), net = taxSummary({ ...base, year: 2026, gst });
  const row = (S, id) => S.rows.find((r) => r.txId === id);
  assert.equal(row(plain, 3).deductible, 105);
  assert.equal(row(net, 3).deductible, 100);
  assert.equal(row(net, 2).deductible, 700); // (1050 - 50) x 70%
  assert.equal(row(net, 4).deductible, Math.round((112 * 0.6 - 3) * 100) / 100);
  assert.equal(net.itc, 50 + 5 + 3);
  // the first return (May to Dec 2025): sales entered, the desk owned on the start date
  const r25 = gstReturn({ ...base, person: 1, year: 2025, gst });
  assert.deepEqual([r25.from, r25.l101, r25.l103, r25.l106, r25.refund, r25.salesFrom], ['2025-05-01', 20000, 0, 20, 20, 'entered']);
  assert.ok(r25.items.some((i) => i.onHand && i.itc === 20));
  // 2026: tracked sales, the three costs
  const r26 = gstReturn({ ...base, person: 1, year: 2026, gst });
  assert.deepEqual([r26.l101, r26.l106, r26.l109, r26.salesFrom], [10000, 58, -58, 'tracked']);
  assert.equal(r26.items.some((i) => i.onHand), false);
  // not zero-rated: 5% charged on sales
  assert.equal(gstReturn({ ...base, person: 1, year: 2026, gst: { 1: { ...gst[1], zeroRated: false } } }).l103, 500);
  assert.equal(gstReturn({ ...base, person: 1, year: 2024, gst }), null);
  assert.equal(gstReturn({ ...base, person: 2, year: 2026, gst }), null);
});

test('personal tax items: totals, moving costs and the province split', async () => {
  const { personalTax } = await import('../public/finance.js');
  const items = [
    { id: 1, person: 1, year: 2026, kind: 'fhsa', amount: 16000, date: '2026-12-15' },
    { id: 2, person: 2, year: 2026, kind: 'fhsa', amount: 8000, date: '2026-12-15' },     // someone else's
    { id: 3, person: 1, year: 2026, kind: 'moving_transport', amount: null, tx_id: 10, date: '2026-04-30' },
    { id: 4, person: 1, year: 2026, kind: 'moving_vehicle', amount: 438, km: 730, rate: 0.6, date: '2026-05-01' },
    { id: 5, person: 1, year: 2020, kind: 'residence', province: 'AB', date: '2020-01-01' },
    { id: 6, person: 1, year: 2026, kind: 'residence', province: 'BC', date: '2026-05-01' },
    { id: 7, person: 1, year: 2025, kind: 'rrsp', amount: 999, date: '2025-06-01' },       // other year
  ];
  const incomeRows = [{ date: '2026-02-01', amount: 1000 }, { date: '2026-04-30', amount: 500 }, { date: '2026-05-01', amount: 2000 }];
  const P = personalTax({ items, transactions: [{ id: 10, amount: 665.7 }], year: 2026, person: 1, incomeRows });
  assert.equal(P.fhsa, 16000);
  assert.equal(P.rrsp, 0);
  assert.deepEqual([P.moving.transport, P.moving.vehicle, P.moving.total, P.moving.km], [665.7, 438, 1103.7, 730]);
  assert.equal(P.moving.date, '2026-05-01');
  assert.equal(P.moving.incomeAfter, 2000);
  assert.equal(P.provinceDec31, 'BC');
  assert.deepEqual(P.moved, { date: '2026-05-01', to: 'BC', from: 'AB' });
  assert.deepEqual(P.split, [{ province: 'BC', income: 2000 }, { province: 'AB', income: 1500 }]);
});

test('tax estimate: CPP, tuition, deductions, province split', async () => {
  const { estimateTax, cppSelfEmployed, ratesFor } = await import('../public/tax.js');
  const R = ratesFor(2026);
  // CPP at the ceilings: (74,600 − 3,500) × 11.9% + (85,000 − 74,600) × 8%
  assert.equal(cppSelfEmployed(120000, R.cpp).total, 9292.9);
  assert.equal(cppSelfEmployed(3000, R.cpp).total, 0);
  const base = { year: 2026, netBusiness: 111276, province: 'BC' };
  const plain = estimateTax(base);
  const fhsa = estimateTax({ ...base, deductions: { fhsa: 16000 } });
  assert.ok(plain.total - fhsa.total > 4000 && plain.total - fhsa.total < 5000);   // ~28% back on $16k
  const tuition = estimateTax({ ...base, tuition: 33538 });
  assert.equal(tuition.tuitionUsed, 33538);
  assert.ok(Math.abs(plain.federal - tuition.federal - 33538 * 0.14) < 0.01);
  const small = estimateTax({ ...base, netBusiness: 20000, tuition: 33538 });
  assert.equal(small.federal, 0);                                                  // tuition only used as far as needed
  assert.ok(small.tuitionLeft > 0);
  const split = estimateTax({ ...base, split: [{ province: 'AB', share: 1 }, { province: 'BC', share: 3 }] });
  assert.deepEqual(split.provincial.map((p) => [p.province, p.share]), [['AB', 0.25], ['BC', 0.75]]);
  assert.ok(estimateTax({ ...base, instalments: 5000 }).owing === r(plain.total - 5000));
  assert.deepEqual(estimateTax({ ...base, year: 2031 }).rates, { year: 2026, exact: false });  // falls back to the latest rates
  function r(n) { return Math.round(n * 100) / 100; }
});

test('tax plan: projects a part year and sets the set-aside rate', async () => {
  const { taxPlan } = await import('../public/tax.js');
  const data = {
    users: [{ id: 1, province: 'BC' }], entities: [{ id: 1, owner: 1, name: 'Work' }],
    categories: [{ id: 5, kind: 'income', role: 'earned', name: 'Client', business: 1, entity: 1 }],
    transactions: [{ id: 1, date: '2026-01-15', amount: 30000, kind: 'income', category_id: 5 }, { id: 2, date: '2026-06-15', amount: 30000, kind: 'income', category_id: 5 }],
    taxItems: [{ id: 1, person: 1, year: 2026, kind: 'tuition_carry', amount: 1000 }],
  };
  const half = taxPlan(data, { person: 1, year: 2026, asOf: '2026-07-01' });
  assert.ok(half.projected && half.projGross > 110000 && half.projGross < 125000);
  assert.ok(half.rate > 0.15 && half.rate < 0.35);
  assert.equal(half.setAsideSoFar, Math.round(60000 * half.rate * 100) / 100);
  assert.equal(half.estimate.tuitionUsed, 1000);
  const full = taxPlan(data, { person: 1, year: 2026, asOf: '2027-02-01' });
  assert.ok(!full.projected && full.projGross === 60000);
  assert.ok(taxPlan(data, { person: 1, year: 2027, asOf: '2027-02-01' }) === null);   // no income that year
  assert.ok(taxPlan({ ...data, taxItems: [] }, { person: 1, year: 2026, asOf: '2027-02-01' }).missingTuition);
});

test('tithe is on earned income after the tax set aside on business income', () => {
  const data = {
    settings: { tithePct: 0.1 }, receipts: [], users: [],
    categories: [{ id: 1, name: 'Client', kind: 'income', role: 'earned', archived: 0 }, { id: 2, name: 'Church', kind: 'expense', role: 'giving', archived: 0 }],
    transactions: [{ id: 1, date: '2026-03-10', amount: 10000, kind: 'income', category_id: 1, description: 'PAY' }],
  };
  const plain = buildModel(data, { year: 2026, today: '2026-06-01' });
  assert.equal(plain.tithe.owedYTD, 1000);
  const taxed = buildModel(data, { year: 2026, today: '2026-06-01', taxFor: (y) => (y === 2026 ? new Map([['2026-03', 2500]]) : null) });
  assert.equal(taxed.tithe.owedYTD, 750);
  assert.equal(taxed.months[2].titheOwed, 750);
  assert.ok(taxed.tithe.afterTax);
});

test('shop names: your own name first, then the built-in list, else nothing', async () => {
  const { shopName } = await import('../public/finance.js');
  const mine = new Map([['SDM', 'Shoppers (the one by the house)']]);
  assert.equal(shopName({ description: 'C-IDP PURCHASE-4587 · SDM 210', shop_key: 'SDM' }, mine), 'Shoppers (the one by the house)');
  assert.equal(shopName({ description: 'C-IDP PURCHASE-4587 · SDM 210', shop_key: 'SDM' }, new Map()), 'Shoppers Drug Mart');
  assert.equal(shopName({ description: 'CHV40118 SPRINGFIELD', shop_key: 'CHV SPRINGFIELD' }), 'Chevron');
  assert.equal(shopName({ description: 'UBER CANADA/UBEREATS TORONTO' }), 'Uber Eats');
  assert.equal(shopName({ description: 'UBER CANADA/UBERTRIP TORONTO' }), 'Uber');
  assert.equal(shopName({ description: 'CORNER BAKERY' }), '');
  assert.equal(shopName({ description: 'MARSHELL FARMS' }), '');                         // no false "Shell"
});

test('a business expense with no business picked counts for the only business', async () => {
  const { businessReport } = await import('../public/finance.js');
  const transactions = [{ id: 1, date: '2026-03-01', description: 'Office chair', amount: 1000, kind: 'expense', category_id: null, note: '', biz: 'expense', biz_class: '8810' }];
  const only = businessReport({ transactions, from: '2026-01-01', to: '2026-12-31', entity: 7, entities: [{ id: 7, owner: 1 }] });
  assert.equal(only.length, 1);
  assert.equal(only[0].entity, 7);
  const two = businessReport({ transactions, from: '2026-01-01', to: '2026-12-31', entity: 7, entities: [{ id: 7, owner: 1 }, { id: 8, owner: 1 }] });
  assert.equal(two.length, 0);                                    // with two businesses it has to be picked
});

test('income by year: real transactions win over imported history for the same year', async () => {
  const { incomeByYear, yearOverYear } = await import('../public/compare.js');
  const transactions = [{ kind: 'income', category_id: 5, date: '2026-01-10', amount: 1000 }, { kind: 'income', category_id: 5, date: '2026-03-10', amount: 3000 }, { kind: 'income', category_id: 6, date: '2026-01-10', amount: 99 }];
  const history = [{ category_id: 5, month: '2025-01', amount: 500 }, { category_id: 5, month: '2025-06', amount: 1500 }, { category_id: 5, month: '2026-01', amount: 777 }];
  const rows = incomeByYear({ transactions, history, categoryId: 5 });
  assert.deepEqual(rows.map((r) => [r.year, r.from, r.total]), [[2025, 'history', 2000], [2026, 'transactions', 4000]]);
  const y = yearOverYear(rows, { currentYear: 2026, throughMonth: 2 });
  assert.equal(y[1].prevSamePoint, 500);                         // Jan to Mar of 2025
  assert.equal(y[1].growth, 4000 / 500 - 1);                      // so far this year vs the same months last year
  assert.equal(y[0].growth, null);
});

test('percentiles are read off the ladder, with the ends handled', async () => {
  const { percentileOf, describePercentile, LADDERS } = await import('../public/compare.js');
  assert.deepEqual(percentileOf(49100, LADDERS.canadaPerson), { pct: 50 });
  assert.deepEqual(percentileOf(111100, LADDERS.canadaPerson), { pct: 85 });   // halfway from the 80th to the 90th
  assert.deepEqual(percentileOf(500000, LADDERS.canadaPerson), { above: 99 });
  assert.deepEqual(percentileOf(5000, LADDERS.worldPerson), { below: 80 });
  assert.equal(percentileOf(0, LADDERS.worldPerson), null);
  assert.equal(describePercentile({ pct: 83 }), '83rd percentile (top 17%)');
  assert.equal(describePercentile({ above: 99 }), 'top 1%');
  assert.equal(describePercentile({ pct: 11 }), '11th percentile (top 89%)');
});

test('big purchases: out of everyday spending, spread over their life, still counted in saved', async () => {
  const { buildModel, guessLife, lifeOf } = await import('../public/finance.js');
  const categories = [{ id: 1, kind: 'expense', name: 'Electronics', role: 'spending' }, { id: 2, kind: 'income', name: 'Pay', role: 'earned' }];
  const tx = (id, date, amount, extra = {}) => ({ id, date, description: 'SHOP', amount, kind: 'expense', category_id: 1, version: 1, ...extra });
  const transactions = [
    tx(1, '2026-03-12', 2400, { note: 'New monitors', life_years: 8 }),          // marked: 8 years
    tx(2, '2026-03-25', 1800, { biz: 'capital', note: 'New iPhone' }),            // business equipment counts on its own (phone: 4 years)
    tx(3, '2026-03-28', 600, { life_years: 0 }),                                 // said no
    tx(4, '2026-03-05', 100),
    { id: 5, date: '2026-03-01', description: 'PAY', amount: 9000, kind: 'income', category_id: 2, version: 1 },
  ];
  const M = buildModel({ transactions, categories, receipts: [], settings: {} }, { today: '2026-04-15', year: 2026 });
  const mar = M.months[2];
  assert.equal(mar.spending, 700);                       // everyday: 100 + the 600 that isn't a big purchase
  assert.equal(mar.big, 4200);
  assert.equal(mar.saved, 9000 - 700 - 4200);            // the money did go out
  const B = M.bigPurchases;
  assert.equal(B.yearTotal, 4200);
  assert.equal(Math.round(B.setAside * 100) / 100, Math.round((2400 / 96 + 1800 / 48) * 100) / 100);
  assert.equal(M.categories.find((c) => c.id === 1).bigYTD, 4200);
  assert.equal(guessLife('Le Creuset pots'), 10);
  assert.equal(guessLife('AirPods Pro 3'), 3);
  assert.equal(lifeOf({ kind: 'expense', life_years: null, biz: 'expense', description: 'x' }), 0);
  // the 600 one was answered (0), so it isn't suggested; a new unmarked one over $400 is
  const M2 = buildModel({ transactions: [...transactions, tx(6, '2026-04-02', 450, { description: 'COOKWARE SHOP', note: 'Set of pots' })], categories, receipts: [], settings: {} }, { today: '2026-04-15', year: 2026 });
  const other = { id: 3, kind: 'expense', name: 'Other', role: 'spending' };
  const M3 = buildModel({ transactions: [...transactions,
    { id: 7, date: '2026-04-03', description: 'TOWING CO', note: 'Tow fees', amount: 640, kind: 'expense', category_id: 3, version: 1 },              // not durable
    { id: 8, date: '2026-04-04', description: 'CAMERA SHOP', note: 'Camera body for a friend', amount: 950, kind: 'expense', category_id: 3, reimb_from: 'Friend', version: 1 }, // paid back
    { id: 9, date: '2026-04-05', description: 'CAMERA SHOP', note: 'Camera lens', amount: 650, kind: 'expense', category_id: 3, version: 1 }, // named durable
  ], categories: [...categories, other], receipts: [], settings: {} }, { today: '2026-04-15', year: 2026 });
  assert.deepEqual(M3.insights.filter((x) => x.kind === 'big').map((x) => x.markBig.id), [9]);
  const sug = M2.insights.filter((x) => x.kind === 'big');
  assert.deepEqual(sug.map((x) => [x.markBig.id, x.markBig.life]), [[6, 10]]);
});

test('income tax payments are not spending', async () => {
  const { buildModel } = await import('../public/finance.js');
  const categories = [{ id: 1, kind: 'expense', name: 'Groceries', role: 'spending' }, { id: 2, kind: 'expense', name: 'Taxes', role: 'tax' }, { id: 3, kind: 'income', name: 'Pay', role: 'earned' }];
  const transactions = [
    { id: 1, date: '2027-04-10', description: 'GROCER', amount: 600, kind: 'expense', category_id: 1, version: 1 },
    { id: 2, date: '2027-04-28', description: 'CRA PAYMENT', amount: 20000, kind: 'expense', category_id: 2, version: 1 },
    { id: 3, date: '2027-04-01', description: 'PAY', amount: 9000, kind: 'income', category_id: 3, version: 1 },
  ];
  const M = buildModel({ transactions, categories, receipts: [], settings: {} }, { today: '2027-05-15', year: 2027 });
  const apr = M.months[3];
  assert.equal(apr.spending, 600);
  assert.equal(apr.taxPaid, 20000);
  assert.equal(apr.saved, 9000 - 600);
  assert.equal(M.ytd.taxPaid, 20000);
  assert.equal(M.categories.find((c) => c.name === 'Taxes'), undefined); // not a spending category, so no budget suggestions
});

test('loans: a payment already made this month is not taken again by the plan', async () => {
  const { payoffPlan, loansToday } = await import('../public/loans.js');
  const loan = { id: 1, name: 'Loan', balance: 1000, as_of: '2030-01-01', rate: 0, payment: 250, match: 'LOANPAY' };
  const pay = (date) => ({ id: date, date, description: 'LOANPAY', amount: 250, kind: 'expense' });
  // paid Jan 5: $750 left, three more payments in Feb, Mar and Apr
  const [paid] = loansToday([loan], [pay('2030-01-05')], '2030-01-20');
  assert.equal(paid.paidThisMonth, true);
  assert.equal(paid.balance, 750);
  assert.equal(payoffPlan([paid], { start: '2030-01' }).debtFree, '2030-04');
  // not paid yet this month: January's payment is still to come
  const [due] = loansToday([loan], [], '2030-01-20');
  assert.equal(due.paidThisMonth, false);
  assert.equal(payoffPlan([due], { start: '2030-01' }).debtFree, '2030-04');
});

test('shared helpers: one median for both price and spending math', async () => {
  const { median, r2, yearFraction } = await import('../public/finance.js');
  assert.equal(median([]), 0);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(r2(1.005 * 1000) , 1005);
  assert.equal(yearFraction('2026-12-31', 2026), 1);
  assert.equal(yearFraction('2027-01-01', 2026), 1);
  assert.ok(Math.abs(yearFraction('2026-01-03', 2026) - 3 / 365) < 1e-9);
});

test('with tithing turned off, there are no tithe suggestions', () => {
  const on = buildModel(data(), { today: '2026-04-02' });
  assert.ok(on.insights.some((x) => x.kind === 'tithe'));
  const d = data(); d.settings.titheOn = false;
  assert.ok(!buildModel(d, { today: '2026-04-02' }).insights.some((x) => x.kind === 'tithe'));
});
