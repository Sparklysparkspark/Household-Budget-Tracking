import test from 'node:test';
import assert from 'node:assert/strict';
import { loanPayments, balanceToday, payoffPlan, payMore, bestTarget } from '../public/loans.js';

// made-up loans shaped like government student loans: one interest-free, one at a floating rate
const free = { id: 1, name: 'Federal loan', balance: 28714.10, as_of: '2030-12-16', rate: 0, payment: 284.30, match: 'FEDLOAN' };
const prov = { id: 2, name: 'Provincial loan', balance: 29147.27, as_of: '2030-12-16', rate: 4.95, payment: 329.74, match: 'PROV STUDENT LN' };
const tx = (date, description, amount) => ({ date, description, amount, kind: 'expense' });
const txns = [tx('2030-11-30', 'MISC PAYMENT · FEDLOAN', 284.30), tx('2030-12-31', 'FEDLOAN', 284.30), tx('2030-12-31', 'PROV STUDENT LN', 329.74), tx('2030-12-31', 'GROCERY', 50)];

test('payments are picked out of bank transactions by their words', () => {
  assert.equal(loanPayments(free, txns).length, 2);
  assert.equal(loanPayments(prov, txns).length, 1);
  assert.equal(loanPayments({ ...free, match: '' }, txns).length, 0);
});

test('the balance moves forward with daily interest and payments made since', () => {
  const f = balanceToday(free, txns, '2031-01-10');
  assert.equal(f.balance, 28429.80); // one payment after the as-of date, no interest
  const p = balanceToday(prov, txns, '2030-12-31');
  // 15 days at 4.95% on 29,147.27 is 59.29, then the 329.74 payment
  assert.equal(p.interestSince, 59.29);
  assert.equal(p.balance, 28876.82);
});

test('an interest-free loan is paid off in balance / payment months, matching the lender', () => {
  const p = payoffPlan([free], { start: '2030-12' });
  assert.equal(p.months, 101);
  assert.equal(p.interest, 0);
  assert.equal(p.debtFree, '2039-04');
});

test('paying more goes to the loan charging interest, and saves interest and time', () => {
  assert.equal(bestTarget([free, prov]).id, 2);
  assert.equal(bestTarget([free]), null);
  const m = payMore([free, prov], { start: '2030-12', extras: [61, 300] });
  assert.ok(m.base.interest > 6000 && m.base.interest < 8000);
  const [small, big] = m.options;
  assert.ok(small.interestSaved > 0 && big.interestSaved > small.interestSaved);
  assert.ok(big.monthsSooner > small.monthsSooner && small.monthsSooner > 0);
  // the provincial loan finishes first, since the extra goes there
  const pl = big.plan.loans;
  assert.ok(pl.find((l) => l.id === 2).paidOff < pl.find((l) => l.id === 1).paidOff);
  // extra on an interest-free loan alone saves nothing
  assert.equal(payMore([free], { start: '2030-12', extras: [100] }).options[0].interestSaved, 0);
});

test('a payment smaller than the interest never pays it off', () => {
  assert.equal(payoffPlan([{ id: 3, name: 'x', balance: 10000, rate: 12, payment: 50 }], { start: '2030-01' }).never, true);
});
