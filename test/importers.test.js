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

test('RBC export: header with "Description 1", CAD$ amounts, one account per row', () => {
  const csv = '"Account Type","Account Number","Transaction Date","Cheque Number","Description 1","Description 2","CAD$","USD$"\r\n'
    + 'Chequing,00000-1234567,11/23/2026,,"Email Trfs","E-TRANSFER SENT ",-540.00,,\r\n'
    + 'Visa,4500000000000000,11/19/2026,,"PADDLE.NET* APP London","10.00 GBP @ 1.938000000000",-19.38,,\r\n'
    + 'Visa,4500000000000000,12/11/2026,,"AUTOMATIC PAYMENT -THANK YOU",,2425.99,,\r\n';
  const rows = I.parseCSV(csv);
  const m = I.guessMapping(rows);
  assert.equal(m.hasHeader, true);
  assert.deepEqual([m.headers[m.date], m.headers[m.description], m.headers[m.amount], m.headers[m.account]], ['Transaction Date', 'Description 1', 'CAD$', 'Account Type']);
  const { rows: out, errors } = I.applyMapping(rows, m);
  assert.equal(errors.length, 0);
  assert.deepEqual(out[0], { date: '2026-11-23', description: 'Email Trfs · E-TRANSFER SENT', amount: -540, account: 'Chequing' });
  assert.equal(out[1].description, 'PADDLE.NET* APP London · 10.00 GBP @ 1.938000000000');
  assert.ok(I.TRANSFER_RE.test(out[2].description));
  assert.ok(I.TRANSFER_RE.test('MISC PAYMENT RBC CREDIT CARD'));           // the chequing side of paying the card
  assert.ok(!I.TRANSFER_RE.test('RBC VISA ANNUAL FEE'));
});

test('numbers and dates are not guessed from ordinary words', () => {
  assert.equal(I.num('Description 1'), null);
  assert.equal(I.num('00000-1234567'), null);
  assert.equal(I.num('(12.50)'), -12.5);
  assert.equal(I.num('$1,234.56'), 1234.56);
  assert.equal(I.parseDate('Description 1', 'mdy'), null);
  assert.equal(I.parseDate('Nov 23, 2026', 'mdy'), '2026-11-23');
});

test('vendors are recognised past the bank label on chequing lines', () => {
  assert.equal(I.vendorKey('MISC PAYMENT · Wise'), 'WISE');
  assert.equal(I.vendorKey('BILL PAYMENT TELUS COMM'), I.vendorKey('BILL PAYMENT · Telus Comm'));
  assert.equal(I.vendorKey('C-IDP PURCHASE-5200 · SAVE ON FOODS #'), I.vendorKey('SAVE ON FOODS #123 SPRINGFIELD BC'));
  assert.notEqual(I.vendorKey('MISC PAYMENT NSLSC'), I.vendorKey('MISC PAYMENT ACME PAYROLL'));
  assert.equal(I.vendorKey('E-TRF AUTODEPOSIT'), 'E TRF');                         // nothing after the label: keep it
});

test('a store code like "SDM 210" is text, not an amount, so a second description column is kept', () => {
  assert.equal(I.num('SDM 210'), null);
  assert.equal(I.num('USD 210'), 210);
  assert.equal(I.num('12.50 CAD'), 12.5);
  const rows = I.parseCSV('Account Type,Account Number,Transaction Date,Cheque Number,Description 1,Description 2,CAD$,USD$\nChequing,0000-1,12/07/2026,,C-IDP PURCHASE-4587,SDM 210,-18.89,\n');
  assert.equal(I.applyMapping(rows, I.guessMapping(rows)).rows[0].description, 'C-IDP PURCHASE-4587 · SDM 210');
});

test('giving and income tax categories from a spreadsheet are kept apart from spending', () => {
  const { EXPENSE_ROLE } = require('../lib/importers.js');
  assert.equal(EXPENSE_ROLE('Tithe'), 'giving');
  assert.equal(EXPENSE_ROLE('Church donations'), 'giving');
  assert.equal(EXPENSE_ROLE('Taxes'), 'tax');
  assert.equal(EXPENSE_ROLE('Income tax'), 'tax');
  assert.equal(EXPENSE_ROLE('Groceries'), 'spending');
  assert.equal(EXPENSE_ROLE('Taxi'), 'spending');
});

test('a note that is a sentence is not mistaken for a name', () => {
  const g = (note) => I.detectFlowThrough({ note, amount: 10, category: 'Other' });
  for (const n of ['Not sure what that was', 'Transfer fee from one bank to another', 'Mailing a book to a friend', 'Bus pass for travel', 'Buying a licence', 'Storage locker key']) assert.equal(g(n), null, n);
  assert.deepEqual(g('Sam candy'), { from: 'Sam', amount: 10, sure: false });
  assert.deepEqual(g('Split 4 ways, will be payed back'), { from: 'Unknown', amount: 10, sure: true });
});
