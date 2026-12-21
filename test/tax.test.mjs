import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateTax, taxPlan, EARLY } from '../public/tax.js';

const data = (txns) => ({
  users: [{ id: 1, province: 'BC' }], entities: [{ id: 1, owner: 1, name: 'Work' }],
  categories: [{ id: 5, kind: 'income', role: 'earned', name: 'Client', business: 1, entity: 1 }],
  transactions: txns.map(([date, amount], i) => ({ id: i + 1, date, amount, kind: 'income', category_id: 5 })),
});

test('early in the year the set-aside rate is last year\'s, not one projected from a few days', () => {
  const d = data([['2025-03-01', 40000], ['2025-09-01', 40000], ['2026-01-03', 5000]]);
  const last = taxPlan(d, { person: 1, year: 2025, asOf: '2026-01-03' });
  const early = taxPlan(d, { person: 1, year: 2026, asOf: '2026-01-03' });
  assert.equal(early.rateFrom, 2025);
  assert.equal(early.rate, last.rate);
  assert.equal(early.setAsideSoFar, Math.round(5000 * last.rate * 100) / 100);
  // the projection itself would have asked for far more (one $5,000 payment on Jan 3 is about $600k a year)
  assert.ok(early.estimate.total / early.projGross > last.rate + 0.05);
  // a quarter of the way in, it's this year's own estimate again
  const later = taxPlan(d, { person: 1, year: 2026, asOf: '2026-05-01' });
  assert.ok(EARLY <= 0.33 && later.rateFrom === null);
});

test('with no year before it, an early plan still projects', () => {
  const d = data([['2026-01-03', 5000]]);
  const p = taxPlan(d, { person: 1, year: 2026, asOf: '2026-01-03' });
  assert.equal(p.rateFrom, null);
  assert.ok(p.projected && p.rate > 0);
});

test('what an extra RRSP dollar saves is worked out, not a fixed CPP guess', () => {
  const base = { year: 2026, netBusiness: 60000, province: 'BC' };
  const E = estimateTax(base);
  const more = estimateTax({ ...base, deductions: { rrsp: 1000 } });
  // the next $1,000 saves 1,000 x rrspSaves, near enough (rates don't change within it at this income)
  assert.ok(Math.abs((E.total - more.total) - 1000 * E.rrspSaves) < 1);
  assert.ok(E.rrspSaves > 0.2 && E.rrspSaves < E.marginal);   // less than income costs: CPP isn't saved
  assert.equal(estimateTax({ ...base, netBusiness: 0 }).rrspSaves, 0);
});
