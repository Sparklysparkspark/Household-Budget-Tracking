import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, vendorKey, recurring, enrich } from '../public/finance.js';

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

test('vendor key ignores store numbers and order codes', () => {
  assert.equal(vendorKey('DP Costco Wholesale W544 Springfield'), vendorKey('COSTCO WHOLESALE W158'));
  assert.equal(vendorKey('Debit Mastercard Purchase Spotify P3ED1ABAD7'), vendorKey('Debit Mastercard Purchase Spotify P4766708AB'));
});

test('repeating charges are found', () => {
  const t = ['06', '07', '08', '09', '10', '11'].map((m) => tx(`2026-${m}-03`, 13.32, 'expense', 2, { description: `Spotify P${m}X9` }));
  const all = enrich({ categories: cats, transactions: t });
  const r = recurring(all, '2026-12');
  assert.equal(r.length, 1);
  assert.equal(Math.round(r[0].yearly), Math.round(13.32 * 12));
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
