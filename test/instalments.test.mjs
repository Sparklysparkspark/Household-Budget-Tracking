import test from 'node:test';
import assert from 'node:assert/strict';
import { yearPlan, reminderText, upcomingInstalments, addDays } from '../public/instalments.js';

test('no instalments when this year or both earlier years are at or under $3,000', () => {
  assert.equal(yearPlan({ year: 2027, owing: { 2026: 2500, 2025: 2900 }, estimate: 9000, today: '2027-01-05' }).required, false);
  assert.equal(yearPlan({ year: 2027, owing: { 2026: 9000, 2025: 9000 }, estimate: 2800, today: '2027-01-05' }).required, false);
  assert.equal(yearPlan({ year: 2027, owing: {}, estimate: 9000, today: '2027-01-05' }).required, false);
});

test("the CRA's reminder amounts: two years back for Mar and Jun, the rest of last year for Sep and Dec", () => {
  const p = yearPlan({ year: 2027, owing: { 2025: 3096.97, 2026: 15600 }, estimate: 16000, today: '2026-12-18' });
  assert.equal(p.method, 'no-calculation');
  assert.deepEqual(p.dates.map((d) => d.due), ['2027-03-15', '2027-06-15', '2027-09-15', '2027-12-15']);
  assert.deepEqual(p.dates.map((d) => d.minimum), [774.24, 774.24, 7025.76, 7025.76]);
  assert.equal(p.dates[0].remindOn, '2027-03-08');
  assert.ok(p.dates.every((d) => d.share === 4000));
});

test('same total either way: the one that asks for less up front', () => {
  // two years back higher than last year, but still under twice it: both ways total last year's tax
  const p = yearPlan({ year: 2027, owing: { 2025: 21000, 2026: 20000 }, estimate: 20000, today: '2027-01-01' });
  assert.equal(p.method, 'prior-year');
  assert.deepEqual(p.dates.map((d) => d.minimum), [5000, 5000, 5000, 5000]);
});

test('a year with less tax than last year: a quarter of this year is cheapest', () => {
  const p = yearPlan({ year: 2027, owing: { 2025: 8000, 2026: 8000 }, estimate: 4000, today: '2027-01-01' });
  assert.equal(p.method, 'current-year');
  assert.ok(p.dates.every((d) => d.minimum === 1000));
});

test('two years back much higher than last year: prior-year beats the reminder amounts', () => {
  const p = yearPlan({ year: 2027, owing: { 2025: 20000, 2026: 6000 }, estimate: 9000, today: '2027-01-01' });
  assert.equal(p.method, 'prior-year');
  assert.ok(p.dates.every((d) => d.minimum === 1500));
});

test('payments count, and a missed one rolls into the next reminder', () => {
  const owing = { 2024: 4000, 2025: 8000 };
  // paid Mar on time: Jun is just its own quarter
  let p = yearPlan({ year: 2026, owing, estimate: 8000, paid: [{ date: '2026-03-10', amount: 1000 }], today: '2026-04-01' });
  assert.deepEqual(p.dates.map((d) => d.minimum), [1000, 3000, 3000]);
  assert.equal(p.dates[0].share, 2333.33); // (8,000 - 1,000) over the three left
  // missed Mar: Jun asks for both
  p = yearPlan({ year: 2026, owing, estimate: 8000, today: '2026-04-01' });
  assert.deepEqual(p.dates.map((d) => d.minimum), [2000, 3000, 3000]);
  // paid ahead: nothing more needed until it runs out
  p = yearPlan({ year: 2026, owing, estimate: 8000, paid: [{ date: '2026-02-01', amount: 5000 }], today: '2026-04-01' });
  assert.deepEqual(p.dates.map((d) => d.minimum), [0, 0, 3000]);
});

test('reminder wording', () => {
  assert.deepEqual(reminderText(2027, { due: '2027-03-15', minimum: 774.24, share: 3901 }), {
    title: 'Tax instalment due Mar 15',
    body: 'Pay at least $775 by Mar 15 to avoid interest. About $3,901 keeps next spring\'s tax bill small. Pay the CRA as a 2027 instalment.',
  });
  assert.match(reminderText(2027, { due: '2027-06-15', minimum: 0, share: 500 }).body, /^You've paid enough to avoid interest\. About \$500 more/);
  assert.equal(reminderText(2027, { due: '2027-06-15', minimum: 1000, share: 1000 }).body, 'Pay $1,000 by Jun 15 to avoid interest. Pay the CRA as a 2027 instalment.');
  assert.equal(reminderText(2027, { due: '2027-06-15', minimum: 0, share: 0 }), null);
});

test('only people with a business of their own get reminders', () => {
  const data = {
    entities: [{ id: 1, name: 'Contracting', owner: 1 }],
    users: [{ id: 1, display_name: 'Alex', province: 'BC' }, { id: 2, display_name: 'Sam', province: 'BC' }],
    categories: [{ id: 5, name: 'Contracting', kind: 'income', role: 'earned', business: 1, entity: 1 }],
    transactions: [{ id: 1, date: '2026-11-30', description: 'Client', amount: 100000, kind: 'income', category_id: 5 }],
    taxItems: [{ person: 1, year: 2025, kind: 'tax_owing', amount: 5000 }, { person: 1, year: 2024, kind: 'tax_owing', amount: 4000 }],
    assets: [], shares: [], receipts: [], documents: [], loans: [], settings: {},
  };
  const mine = upcomingInstalments(data, { person: 1, today: '2026-12-18' });
  assert.deepEqual(mine.map((r) => r.due), ['2027-03-15', '2027-06-15', '2027-09-15', '2027-12-15']);
  assert.equal(mine[0].minimum, 1250); // a quarter of 2025's, from the notice of assessment
  assert.equal(mine[0].remindOn, addDays('2027-03-15', -7));
  assert.match(mine[0].title, /Mar 15/);
  assert.deepEqual(upcomingInstalments(data, { person: 2, today: '2026-12-18' }), []);
});
