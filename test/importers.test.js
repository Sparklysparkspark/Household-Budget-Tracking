'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('../lib/importers');

test('notes that say it will be paid back are caught, with partial amounts', () => {
  assert.deepEqual(I.detectFlowThrough({ note: 'Work boots, 300$ will be reimbursed by Northwind', amount: 314.99, category: 'Clothing' }), { from: 'Northwind', amount: 300, sure: true });
  assert.deepEqual(I.detectFlowThrough({ note: 'Check Bag - ACME Comp', amount: 70.29, category: 'Other' }), { from: 'ACME', amount: 70.29, sure: true });
  assert.equal(I.detectFlowThrough({ note: 'New boardgames/expansions. $38 will be reimbursed as one was for Sam', amount: 267.4 }).amount, 38);
  assert.deepEqual(I.detectFlowThrough({ note: 'Sam Candy', amount: 58.98, category: 'Other' }), { from: 'Sam', amount: 58.98, sure: false });
  assert.equal(I.detectFlowThrough({ note: 'Music Books', amount: 65, category: 'Entertainment' }), null);
});

test('reimbursement deposits are matched to people', () => {
  const people = ['Sam', 'Auntie Rose', 'ACME', 'Dad'];
  assert.equal(I.matchPerson('E-TRANSFER - AUTODEPOSIT SAMUEL J SMITH', people), 'Sam');
  assert.equal(I.matchPerson('E-TRANSFER - AUTODEPOSIT ROSE MARTIN', people), 'Auntie Rose');
  assert.equal(I.matchPerson('MISC PAYMENT ACME INDUSTRIES', people), 'ACME');
});

test('CSV with a header and one signed amount column', () => {
  const rows = I.parseCSV('Date,Description,Amount\n2026-11-03,"COSTCO, WHOLESALE",-104.37\n2026-11-05,PAYROLL DEPOSIT,2500.00\n');
  const m = I.guessMapping(rows);
  const { rows: out } = I.applyMapping(rows, m);
  assert.deepEqual(out, [{ date: '2026-11-03', description: 'COSTCO, WHOLESALE', amount: -104.37 }, { date: '2026-11-05', description: 'PAYROLL DEPOSIT', amount: 2500.00 }]);
});

test('headerless CSV with separate out / in columns (TD style)', () => {
  const rows = I.parseCSV('11/03/2026,COSTCO WHOLESALE,104.37,,4000.00\n11/05/2026,PAYROLL,,2500.00,6500.00\n');
  const m = I.guessMapping(rows);
  assert.equal(m.hasHeader, false);
  const { rows: out } = I.applyMapping(rows, m);
  assert.deepEqual(out.map((r) => r.amount), [-104.37, 2500.00]);
  assert.equal(out[0].date, '2026-11-03');
});

test('day-first dates are detected', () => {
  const rows = I.parseCSV('Date,Description,Amount\n25/10/2026,A,-1\n03/11/2026,B,-2\n');
  const m = I.guessMapping(rows);
  assert.equal(m.dateFormat, 'dmy');
  assert.equal(I.applyMapping(rows, m).rows[1].date, '2026-11-03');
});

test('credit card payments look like transfers', () => {
  assert.ok(I.TRANSFER_RE.test('PAYMENT - THANK YOU'));
  assert.ok(!I.TRANSFER_RE.test('COSTCO WHOLESALE'));
});
