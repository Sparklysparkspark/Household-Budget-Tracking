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
