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

// Hand-checked provincial tax, 2026, on $60,000 of net business income (no other deductions).
// CPP: pensionable 60,000 - 3,500 = 56,500; owed 56,500 x 11.9% = 6,723.50; credit base 56,500 x 4.95% = 2,796.75;
// deducted 6,723.50 - 2,796.75 = 3,926.75. Taxable income = 60,000 - 3,926.75 = 56,073.25 (t below).
// Each province: tax on t by its brackets, less credit rate x (its basic personal amount + 2,796.75).
const t = 56073.25, cb = 2796.75;
const handChecked = {
  BC: 50363 * 0.056 + (t - 50363) * 0.077 - 0.056 * (13216 + cb),           // 2,363.30
  AB: t * 0.08 - 0.08 * (22769 + cb),                                         // 2,440.60
  SK: 54532 * 0.105 + (t - 54532) * 0.125 - 0.105 * (20381 + cb),           // 3,484.85
  MB: 47564 * 0.108 + (t - 47564) * 0.1275 - 0.108 * (15780 + cb),          // 4,215.55
  // Ontario: basic 2,123.99 (under the $5,818 surtax line) + Health Premium: taxable over $48,600, so $600
  ON: 53891 * 0.0505 + (t - 53891) * 0.0915 - 0.0505 * (12989 + cb) + 600,  // 2,723.99
  NB: 52333 * 0.094 + (t - 52333) * 0.14 - 0.094 * (13664 + cb),            // 3,895.63
  NS: 30995 * 0.0879 + (t - 30995) * 0.1495 - 0.0879 * (11932 + cb),        // 5,179.00
  PE: 33928 * 0.095 + (t - 33928) * 0.1347 - 0.095 * (15000 + cb),          // 4,515.43 (no surtax since 2024)
  NL: 44678 * 0.087 + (t - 44678) * 0.145 - 0.087 * (13094 + cb),           // 4,156.80
  YT: t * 0.064 - 0.064 * (16452 + cb),                                       // 2,356.77
  NT: 53003 * 0.059 + (t - 53003) * 0.086 - 0.059 * (18198 + cb),           // 2,152.53
  NU: 55801 * 0.04 + (t - 55801) * 0.07 - 0.04 * (19659 + cb),              // 1,352.87
};
const cents = (x) => Math.round(x * 100) / 100;

for (const [prov, expected] of Object.entries(handChecked)) {
  test(`${prov}: provincial tax on $60,000 matches the hand-checked brackets`, () => {
    const E = estimateTax({ year: 2026, netBusiness: 60000, province: prov });
    assert.equal(E.taxable, t);
    assert.equal(E.pension, 'CPP');
    assert.equal(E.provincial.length, 1);
    assert.equal(E.provincial[0].tax, cents(expected));
    // federal: 56,073.25 x 14% - 14% x (16,452 + 2,796.75) = 5,155.43, no abatement outside Quebec
    assert.equal(E.federal, 5155.43);
    assert.equal(E.abatement, 0);
    assert.deepEqual(E.notes, []);
  });
}

test('Ontario surtax and Health Premium at $150,000', () => {
  // CPP: 71,100 x 11.9% = 8,460.90 + CPP2 10,400 x 8% = 832 -> 9,292.90; credit base 71,100 x 4.95% = 3,519.45;
  // deducted 5,773.45 -> taxable 144,226.55.
  // Basic Ontario tax: 53,891 x 5.05% + 53,894 x 9.15% + 36,441.55 x 11.16% - 5.05% x (12,989 + 3,519.45) = 10,886.00
  // Surtax: 20% x (10,886 - 5,818) + 36% x (10,886 - 7,446) = 1,013.60 + 1,238.40 = 2,252.00
  // Health Premium: taxable between $72,600 and $200,000 -> $750
  const E = estimateTax({ year: 2026, netBusiness: 150000, province: 'ON' });
  assert.equal(E.taxable, 144226.55);
  const [on] = E.provincial;
  assert.equal(on.basic, 10886);
  assert.equal(on.surtax, 2252);
  assert.equal(on.healthPremium, 750);
  assert.equal(on.tax, 13887.99);   // the unrounded basic is 10,885.995
});

test('Ontario Health Premium steps', async () => {
  const { healthPremium, RATES } = await import('../public/tax.js');
  const rows = RATES[2026].provinces.ON.healthPremium;
  assert.equal(healthPremium(20000, rows), 0);
  assert.equal(healthPremium(22000, rows), 120);       // 6% of 2,000
  assert.equal(healthPremium(30000, rows), 300);
  assert.equal(healthPremium(37000, rows), 360);       // 300 + 6% of 1,000
  assert.equal(healthPremium(48200, rows), 500);       // 450 + 25% of 200
  assert.equal(healthPremium(100000, rows), 750);
  assert.equal(healthPremium(250000, rows), 900);
});

test('Quebec: QPP and QPIP instead of CPP, the 16.5% abatement, and the Quebec return', () => {
  // QPP: 56,500 x 12.6% = 7,119.00; credit base 56,500 x 5.3% = 2,994.50; deducted 4,124.50.
  // QPIP: 60,000 x 0.764% = 458.40; federal credit base 60,000 x 0.430% = 258.00; deducted 200.40.
  // Taxable: 60,000 - 4,124.50 - 200.40 = 55,675.10
  // Basic federal: 55,675.10 x 14% - 14% x (16,452 + 2,994.50 + 258) = 5,035.88; abatement 16.5% = 830.92
  // Quebec: 54,345 x 14% + 1,330.10 x 19% - 14% x 18,952 = 5,207.74 (no credit for QPP on the Quebec return)
  const E = estimateTax({ year: 2026, netBusiness: 60000, province: 'QC' });
  assert.equal(E.pension, 'QPP');
  assert.equal(E.cpp.total, 7119);
  assert.equal(E.qpip.total, 458.4);
  assert.equal(E.taxable, 55675.1);
  assert.equal(E.federalBasic, 5035.88);
  assert.equal(E.abatement, 830.92);
  assert.equal(E.federal, 4204.96);
  assert.equal(E.provincial[0].tax, 5207.74);
  assert.equal(E.total, cents(4204.96 + 5207.74 + 7119 + 458.4));
  assert.ok(E.notes.some((n) => n.startsWith('Approximate for Quebec')));
  // Quebec credits student loan interest at 20%: $100 of interest takes $20 off Quebec tax
  const S = estimateTax({ year: 2026, netBusiness: 60000, province: 'QC', studentInterest: 100 });
  assert.equal(cents(E.provincial[0].tax - S.provincial[0].tax), 20);
});

test('two provinces: business income split 60/40 between BC and AB (T2203)', () => {
  // each province's tax is worked out on the whole taxable income, then takes its share
  const E = estimateTax({ year: 2026, netBusiness: 60000, province: 'AB', split: [{ province: 'BC', share: 30000 }, { province: 'AB', share: 20000 }] });
  assert.deepEqual(E.provincial.map((p) => [p.province, p.share, p.tax]), [['BC', 0.6, cents(handChecked.BC * 0.6)], ['AB', 0.4, cents(handChecked.AB * 0.4)]]);
  assert.equal(E.incomeTax, cents(5155.43 + 1417.98 + 976.24));
});

test('Manitoba and Yukon basic amounts shrink at high incomes', () => {
  // Manitoba's $15,780 is gone above $400,000 of income; Yukon's drops to the federal minimum $14,829
  const hi = estimateTax({ year: 2026, netBusiness: 500000, province: 'MB' });
  // 47,564 x 10.8% + 53,636 x 12.75% + 393,026.55 x 17.4% - 10.8% x 3,519.45 (CPP only, no BPA) = 79,982.02
  assert.equal(hi.taxable, 494226.55);
  assert.equal(hi.provincial[0].tax, 79982.02);
  // taxable 494,226.55 is under Yukon's $500,000 top bracket: 58,523 x 6.4% + 58,522 x 9% + 64,395 x 10.9%
  // + 312,786.55 x 12.8% - 6.4% x (14,829 + 3,519.45) = 54,893.88
  const yt = estimateTax({ year: 2026, netBusiness: 500000, province: 'YT' });
  assert.equal(yt.taxable, 494226.55);
  assert.equal(yt.provincial[0].tax, 54893.88);
});
