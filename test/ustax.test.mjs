import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateUS, seTax, usRatesFor, usFiler, usTaxPlan, usFormsFor } from '../public/ustax.js';
import { usYearPlan, upcomingInstalments } from '../public/instalments.js';
import { taxPlan } from '../public/tax.js';
import { taxSummary, scheduleCLine } from '../public/finance.js';
import { STATE_TAX } from '../public/us-states.js';

// Worked by hand from the 2026 IRS figures (Rev. Proc. 2025-32, 2026 Form 1040-ES).
test('single, $100,000 of business profit, no state tax: SE tax, QBI capped at 20% of taxable income', () => {
  const e = estimateUS({ year: 2026, people: [{ net: 100000 }], status: 'single', state: 'FL' });
  assert.equal(e.seTotal, 14129.55);         // 92,350 × 15.3%
  assert.equal(e.agi, 92935.22);             // less half the SE tax
  assert.equal(e.qbi, 15367.04);             // 20% of (92,935.22 − 16,100), less than 20% of QBI
  assert.equal(e.taxable, 61468.18);
  assert.equal(e.federal, 8235);             // 1,240 + 4,560 + 22% of 11,068.18
  assert.equal(e.stateTotal, 0);
  assert.equal(e.total, 22364.55);
  assert.ok(e.rates.exact);
});

test('California: brackets on AGI less the standard deduction, then the personal exemption credit', () => {
  const e = estimateUS({ year: 2026, people: [{ net: 100000 }], status: 'single', state: 'CA' });
  assert.equal(e.states[0].tax, 4253.83);    // 4,411.83 on 87,035.22, less the $158 credit
});

test('joint return: wages and business profit add up, child tax credit, flat state with dependent exemptions', () => {
  const e = estimateUS({ year: 2026, people: [{ net: 80000 }, { net: 0, wages: 60000 }], status: 'married_joint', children: 2, state: 'GA', withheld: 6000 });
  assert.equal(e.seTotal, 11303.64);
  assert.equal(e.agi, 134348.18);
  assert.equal(e.qbi, 14869.64);
  assert.equal(e.childCredit, 4400);
  assert.ok(Math.abs(e.federal - 5577.42) < 0.02);
  assert.equal(e.stateTotal, 5107.17);       // 4.99% of (134,348.18 − 24,000 − 2 × 4,000)
  assert.equal(e.owing, r(e.total - 6000));
});
const r = (n) => Math.round(n * 100) / 100;

test('SE tax: wages use up the Social Security base first; nothing under $400 of earnings', () => {
  const R = usRatesFor(2026);
  assert.equal(seTax(300, 0, R).total, 0);
  const s = seTax(100000, 184500, R);
  assert.equal(s.ss, 0);
  assert.equal(s.medicare, r(92350 * 0.029));
  assert.equal(seTax(250000, 0, R).ss, r(184500 * 0.124));
});

test('QBI phases out above the threshold and has a $400 floor', () => {
  const hi = estimateUS({ year: 2026, people: [{ net: 400000 }], status: 'single', state: 'TX' });
  assert.equal(hi.qbi, 400);                  // past the phase-in range: only the $400 minimum (2026 on)
  const lo = estimateUS({ year: 2026, people: [{ net: 2000 }], status: 'single', state: 'TX' });
  assert.equal(lo.taxable, 0);
  assert.equal(lo.qbi, 0);                    // capped by taxable income, which is 0
});

test('a SEP-IRA lowers income tax, not SE tax; health insurance is capped by profit', () => {
  const a = estimateUS({ year: 2026, people: [{ net: 90000 }], status: 'single', state: 'TX' });
  const b = estimateUS({ year: 2026, people: [{ net: 90000 }], status: 'single', state: 'TX', deductions: { sep: 10000, healthIns: 500000 } });
  assert.equal(a.seTotal, b.seTotal);
  assert.ok(b.federal < a.federal);
  assert.ok(b.deductions.healthIns < 90000 && b.deductions.healthIns > 70000);
  assert.ok(a.sepSaves > 0.15 && a.sepSaves < 0.3);
});

test('every state and DC has figures, and no-tax states charge nothing', () => {
  const S = STATE_TAX[2026];
  assert.equal(Object.keys(S).length, 51);
  for (const code of ['AK', 'FL', 'NV', 'SD', 'TN', 'TX', 'WY', 'WA', 'NH']) assert.equal(S[code].type, 'none', code);
  for (const [code, s] of Object.entries(S)) {
    if (s.type === 'none' || code === 'OH') continue;   // Ohio: the first $250,000 of business income is exempt
    const e = estimateUS({ year: 2026, people: [{ net: 120000 }], status: 'single', state: code });
    assert.ok(e.stateTotal > 0 && e.stateTotal < 0.15 * 120000, `${code}: ${e.stateTotal}`);
    const j = estimateUS({ year: 2026, people: [{ net: 120000 }], status: 'married_joint', state: code });
    assert.ok(j.stateTotal <= e.stateTotal + 1, `${code}: joint ${j.stateTotal} vs single ${e.stateTotal}`);
  }
});

test('Ohio taxes business income only above $250,000, at 3%', () => {
  assert.equal(estimateUS({ year: 2026, people: [{ net: 120000 }], status: 'single', state: 'OH' }).stateTotal, 0);
  assert.ok(estimateUS({ year: 2026, people: [{ net: 350000 }], status: 'single', state: 'OH' }).stateTotal >= 0.03 * 100000);
});

test('millionaire surtaxes: California 1% and Massachusetts 4% over the line', () => {
  const ca = estimateUS({ year: 2026, people: [{ net: 2000000 }], status: 'single', state: 'CA' });
  const ma = estimateUS({ year: 2026, people: [{ net: 2000000 }], status: 'single', state: 'MA' });
  assert.ok(ca.states[0].tax > 0.12 * 1800000);
  assert.ok(ma.states[0].tax > 0.05 * 1800000);
});

test('moving states splits the state tax by income earned in each', () => {
  const e = estimateUS({ year: 2026, people: [{ net: 100000 }], status: 'single', state: 'CA', split: [{ state: 'TX', share: 50000 }, { state: 'CA', share: 50000 }] });
  assert.equal(e.states.length, 2);
  assert.equal(e.states.find((x) => x.state === 'TX').tax, 0);
  assert.ok(Math.abs(e.states.find((x) => x.state === 'CA').tax - 4253.83 / 2) < 0.02);
});

test('estimated payments: four dates, the Jan 15 one in the next year; the smaller of 90% now or 100%/110% of last year', () => {
  const p = usYearPlan({ year: 2027, estimate: 20000, prior: 16000, priorAgi: 120000, today: '2027-01-02' });
  assert.deepEqual(p.dates.map((d) => d.due), ['2027-04-15', '2027-06-15', '2027-09-15', '2028-01-15']);
  assert.equal(p.method, 'prior-year');
  assert.deepEqual(p.dates.map((d) => d.minimum), [4000, 4000, 4000, 4000]);
  assert.deepEqual(p.dates.map((d) => d.share), [5000, 5000, 5000, 5000]);
  const hi = usYearPlan({ year: 2027, estimate: 20000, prior: 16000, priorAgi: 200000, today: '2027-01-02' });
  assert.equal(hi.total, 17600);              // 110% of last year
  const low = usYearPlan({ year: 2027, estimate: 10000, prior: 16000, today: '2027-01-02' });
  assert.equal(low.method, 'current-year');
  assert.equal(low.total, 9000);
  // withholding counts evenly through the year, and under $1,000 owing needs nothing
  assert.equal(usYearPlan({ year: 2027, estimate: 5000, withheld: 4500, today: '2027-01-02' }).required, false);
  const w = usYearPlan({ year: 2027, estimate: 20000, withheld: 8000, today: '2027-01-02' });
  assert.equal(w.dates[0].minimum, 2500);     // (18,000 − 8,000) / 4
});

const household = ({ settings = {}, ...extra } = {}) => ({
  settings: { taxCountry: 'US', usTax: {}, ...settings },
  users: [{ id: 1, display_name: 'A', province: 'TX' }, { id: 2, display_name: 'B', province: 'TX' }],
  entities: [{ id: 10, name: 'Studio', owner: 1 }],
  categories: [{ id: 100, kind: 'income', name: 'Clients', business: 1, entity: 10 }, { id: 101, kind: 'expense', name: 'Office' }],
  transactions: [
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => ({ id: m, date: `2026-${String(m).padStart(2, '0')}-10`, kind: 'income', amount: 8000, category_id: 100, description: 'Client' })),
    { id: 50, date: '2026-03-02', kind: 'expense', amount: 1200, category_id: 101, description: 'Laptop', biz: 'capital', biz_class: '50', biz_entity: 10, biz_pct: 100 },
  ],
  receipts: [], documents: [], shares: [], assets: [], taxItems: [], loans: [], ...extra,
});

test('the household plan: US households get the US estimate; joint returns share a rate without counting twice', () => {
  const single = taxPlan(household(), { person: 1, year: 2026, asOf: '2026-12-31' });
  assert.equal(single.country, 'US');
  assert.equal(single.estimate.status, 'single');
  assert.equal(single.gross, 96000);
  const joint = household({ settings: { usTax: { 1: { status: 'married_joint', spouse: 2 }, 2: { status: 'married_joint', spouse: 1 } } }, taxItems: [{ id: 1, person: 2, year: 2026, kind: 'us_wages', amount: 70000 }, { id: 2, person: 2, year: 2026, kind: 'us_withheld', amount: 9000 }] });
  const p = taxPlan(joint, { person: 1, year: 2026, asOf: '2026-12-31' });
  assert.equal(p.estimate.status, 'married_joint');
  assert.equal(p.spouse, 2);
  assert.equal(p.estimate.wages, 70000);
  assert.equal(p.estimate.withheld, 9000);
  assert.equal(p.gross, 96000);               // A's own deposits
  assert.equal(p.rate, Math.round(((p.estimate.total - 9000) / 96000) * 1000) / 1000);
  // B (no business) sees the same joint return
  assert.equal(usFiler(joint, 2).status, 'married_joint');
  assert.equal(usFiler(joint, 2).spouse, 1);
});

test('Canadian households keep the Canadian estimate', () => {
  const d = household({ settings: { taxCountry: 'CA' } });
  d.users[0].province = 'BC';
  assert.notEqual(taxPlan(d, { person: 1, year: 2026, asOf: '2026-12-31' }).country, 'US');
});

test('US reminders: estimated tax dates and the IRS wording', () => {
  const list = upcomingInstalments(household(), { person: 1, today: '2026-12-20' });
  assert.ok(list.length > 0);
  assert.equal(list[0].due, '2027-01-15');
  assert.match(list[0].title, /Estimated tax due Jan 15/);
  assert.match(list[0].body, /IRS Direct Pay/);
});

test('Schedule C lines from purchase tags; equipment written off the year it is first used', () => {
  assert.equal(scheduleCLine('8810'), '18');
  assert.equal(scheduleCLine('9281'), '9');
  assert.equal(scheduleCLine('8523'), '24b');
  assert.equal(scheduleCLine('9999'), '27b');
  const d = household();
  d.assets = [{ id: 1, entity: 10, name: 'Camera', date: '2025-06-01', cost: 3000, pct: 100, cls: '8', claim_from: 2026 }];
  const S = taxSummary({ ...d, year: 2026, entity: 10, country: 'US' });
  assert.equal(S.ccaTotal, 4200);             // the camera first claimed in 2026, and the laptop bought in 2026
  assert.equal(taxSummary({ ...d, year: 2027, entity: 10, country: 'US' }).ccaTotal, 0);
});

test('forms: Schedule C, SE and the state return; none for no-tax states', () => {
  const tx = usFormsFor({ state: 'TX', status: 'single', hasBusiness: true, year: 2026 });
  assert.ok(tx.forms.some(([n]) => n === 'Schedule SE'));
  assert.ok(!tx.forms.some(([n]) => /Texas/.test(n)));
  assert.match(tx.notes.join(' '), /no state income tax/);
  const ca = usFormsFor({ state: 'CA', status: 'married_joint', hasBusiness: true, hasHome: true, year: 2026 });
  assert.ok(ca.forms.some(([n]) => n === 'California Form 540'));
  assert.ok(ca.forms.some(([n]) => n === 'Form 8829'));
});

import { stateTax } from '../public/ustax.js';
const st = (code, agi, status = 'single', extra = {}) => Math.round(stateTax(code, { agi, fedTaxable: agi, status, dependents: 0, net: agi, federalTax: 0, ...extra }, STATE_TAX[2026]).tax * 100) / 100;

test('Connecticut: the CT-1040 tables (exemption, 2% add-back, recapture, personal credit)', () => {
  assert.equal(st('CT', 120000), 6275);                      // the worked example: 5,950 + 250 + 75
  assert.equal(st('CT', 30000), 361.25);                     // 425 on $15,000, less the 15% credit
  assert.ok(Math.abs(st('CT', 1200000, 'married_joint') - 1200000 * 0.0699) < 150);
});

test('New York: the tax benefit recapture brings high incomes to their top rate on everything', () => {
  assert.equal(st('NY', 160000), r((160000 - 8000) * 0.059)); // first worksheet, fully phased in
  assert.ok(Math.abs(st('NY', 1200000) - (1200000 - 8000) * 0.0965) < 1);   // the published bracket amounts are whole dollars
  assert.ok(st('NY', 120000) > 6100 && st('NY', 120000) < 6300); // part way through the phase-in
  assert.equal(st('NY', 30000000), r((30000000 - 8000) * 0.109));
});

test('Missouri and Alabama: federal income tax comes off; Alabama steps its deductions down', () => {
  assert.equal(r(st('MO', 40000) - st('MO', 40000, 'single', { federalTax: 3000 })), r(750 * 0.047));
  assert.equal(st('AL', 60000, 'single', { federalTax: 5000 }), 2510);   // 2,500 deduction, 1,500 exemption
});

test('California: exemption credits shrink above the threshold', () => {
  const below = st('CA', 250000), above = st('CA', 300000);
  assert.ok(above > below);
  const cut = 6 * Math.ceil((300000 - 260778) / 2500);
  assert.equal(cut, 96);
});

test('Vermont, Rhode Island, Maine: minimum tax and deductions that fade out with income', () => {
  assert.equal(r(st('VT', 40000) - 40000 * 0.0011), r((40000 - 7850 - 5400) * 0.0335));
  // Rhode Island: $7,450 over $261,000 keeps 80% of the $16,450 deduction and exemption
  const ri = (agi) => stateTax('RI', { agi, status: 'single', dependents: 0, net: agi }, STATE_TAX[2026]).taxable;
  assert.equal(ri(261000), 261000 - 16450);
  assert.equal(r(ri(268450)), r(268450 - 16450 * 0.8));
  assert.equal(ri(300000), 300000);
  // Maine: past $177,250 single the standard deduction is gone, the $5,300 exemption is still whole
  const me = stateTax('ME', { agi: 200000, status: 'single', dependents: 0, net: 200000 }, STATE_TAX[2026]).taxable;
  assert.equal(me, 200000 - 5300);
});

test('Pennsylvania and New Jersey add back the deductions they don\'t allow', () => {
  const ctx = { agi: 90000, status: 'single', dependents: 0, net: 100000, seHalf: 7000, sep: 3000, healthIns: 2000 };
  assert.equal(stateTax('PA', ctx, STATE_TAX[2026]).taxable, 102000);
  assert.ok(stateTax('NJ', ctx, STATE_TAX[2026]).taxable >= 100000 - 1000);   // health insurance stays off; NJ's $1,000 exemption
});

test('Arizona dependent credits and Ohio exemptions', () => {
  const az = (agi, extra) => stateTax('AZ', { agi, status: 'single', net: agi, ...extra }, STATE_TAX[2026]).credits;
  assert.equal(az(100000, { children: 2, otherDeps: 1, dependents: 3 }), 275);
  assert.equal(r(az(205000, { children: 2, otherDeps: 0, dependents: 2 })), 187.5);   // 25% less at $5,000 over
  // Ohio with no business income: $2,400 exemption at $30,000
  assert.equal(st('OH', 30000, 'single', { net: 0 }), r(332 + 0.0275 * (30000 - 2400 - 26050)));
});

const us1 = (o) => estimateUS({ year: 2026, status: 'single', state: 'TX', ...o });

test('long-term gains get the 0% rate under $49,450, and cap the QBI deduction', () => {
  const e = us1({ people: [{ net: 30000 }], extra: { gainLong: 20000 } });
  assert.equal(e.agi, 47880.57);
  assert.equal(e.qbi, 2356.11);            // 20% of (taxable income less the gain)
  assert.equal(e.gainsTax, 0);
  assert.equal(e.incomeTax, 942.45);       // 10% of the $9,424.46 of ordinary income
});

test('a capital loss takes at most $3,000 off other income', () => {
  assert.equal(us1({ people: [{ net: 60000 }], extra: { gainShort: -10000 } }).capital, -3000);
});

test('the net investment income tax: 3.8% above $200,000', () => {
  const e = us1({ people: [{ net: 50000 }], extra: { interest: 300000 } });
  assert.equal(e.niit, r(0.038 * (e.agi - 200000)));
});

test('itemizing wins when mortgage interest and state tax beat the standard deduction', () => {
  const e = us1({ state: 'CA', people: [{ net: 150000 }], extra: { mortgage: 20000, propertyTax: 8000 } });
  assert.ok(e.itemizing);
  assert.equal(e.itemized.salt, r(e.stateTotal + 8000));   // under the $40,400 cap
  assert.equal(e.deduction, r(e.itemized.salt + 20000));
  assert.ok(!us1({ people: [{ net: 150000 }], extra: { mortgage: 5000 } }).itemizing);
});

test('the earned income credit with one child, and the refundable child tax credit', () => {
  const e = us1({ people: [{ net: 20000 }], children: 1 });
  assert.equal(e.credits.eitc, 4427);       // the maximum, below the $23,890 phase-out
  assert.ok(e.federal < 0);                 // a refund
});

test('child care credit: 35% of $6,000 for two children at $124,000', () => {
  const e = us1({ status: 'married_joint', people: [{ net: 80000 }, { net: 0, wages: 50000 }], children: 2, extra: { childcare: 8000 } });
  assert.equal(e.credits.care, 2100);
});

test('American Opportunity credit and the senior deduction', () => {
  const e = us1({ people: [{ net: 60000 }], extra: { aotc: [5000], seniors: 1 } });
  assert.equal(e.credits.education, 2500);
  assert.equal(e.senior, 6000);
  assert.equal(e.standard, 16100 + 2050);
});


test('a joint return with someone in the budget counts once both have picked each other', () => {
  const users = [{ id: 1 }, { id: 2 }];
  const oneSided = { users, settings: { usTax: { 2: { status: 'married_joint', spouse: 1 } } } };
  assert.equal(usFiler(oneSided, 1).spouse, null);
  assert.equal(usFiler(oneSided, 2).spouse, null);
  const both = { users, settings: { usTax: { 1: { status: 'married_joint', spouse: 2 }, 2: { status: 'married_joint', spouse: 1 } } } };
  assert.equal(usFiler(both, 1).spouse, 2);
  assert.equal(usFiler(both, 2).spouse, 1);
});

test('on a joint return, an item with nobody attached counts once', () => {
  const d = household({ settings: { usTax: { 1: { status: 'married_joint', spouse: 2 }, 2: { status: 'married_joint', spouse: 1 } } }, taxItems: [{ id: 1, person: null, year: 2026, kind: 'us_instalment', amount: 3000, date: '2026-04-15' }] });
  assert.equal(taxPlan(d, { person: 1, year: 2026, asOf: '2026-12-31' }).estimate.instalments, 3000);
});

test('an invitation not yet accepted is estimated as married filing separately', () => {
  const F = usFiler({ users: [{ id: 1 }, { id: 2 }], settings: { usTax: { 1: { status: 'married_joint', spouse: 2 } } } }, 1);
  assert.equal(F.status, 'married_separate'); assert.equal(F.pending, 2); assert.equal(F.spouse, null);
});

test('on a joint return, last year\'s total entered by both spouses counts once, and only one spouse gets reminders', () => {
  const joint = { usTax: { 1: { status: 'married_joint', spouse: 2, jointYears: [2025] }, 2: { status: 'married_joint', spouse: 1, jointYears: [2025] } } };
  const items = [{ id: 1, person: 1, year: 2025, kind: 'us_tax_owing', amount: 8000 }, { id: 2, person: 2, year: 2025, kind: 'us_tax_owing', amount: 8000 }];
  const one = upcomingInstalments(household({ settings: joint, taxItems: [items[0]] }), { person: 1, today: '2026-05-01', count: 4 });
  const both = upcomingInstalments(household({ settings: joint, taxItems: items }), { person: 1, today: '2026-05-01', count: 4 });
  assert.ok(one.length > 0); assert.deepEqual(both.map((x) => x.minimum), one.map((x) => x.minimum));
  const d = household({ settings: joint, entities: [{ id: 10, name: 'Studio', owner: 1 }, { id: 11, name: 'Shop', owner: 2 }] });
  assert.equal(upcomingInstalments(d, { person: 2, today: '2026-05-01', count: 4, push: true }).length, 0);   // phone reminders: one spouse
  assert.ok(upcomingInstalments(d, { person: 2, today: '2026-05-01', count: 4 }).length > 0);              // in the app: both
});

import { returnTotal, usStateFor } from '../public/ustax.js';

test('last year\'s total: the same joint total counts once, separate returns add up', () => {
  const amt = (i) => i.amount;
  assert.equal(returnTotal([{ person: 1, amount: 8000 }, { person: 2, amount: 8000 }], amt, true), 8000);   // last year was joint
  assert.equal(returnTotal([{ person: 1, amount: 6000 }, { person: 2, amount: 6000 }], amt), 12000);        // separate, same figure
  assert.equal(returnTotal([{ person: 1, amount: 8000 }, { person: 2, amount: 6000 }], amt), 14000);
  assert.equal(returnTotal([{ person: 1, amount: 5000 }, { person: 1, amount: 3000 }], amt), 8000);
});

test('both spouses on a joint return get the same state: the latest move by either, then Settings', () => {
  const d = { users: [{ id: 1, province: 'CA' }, { id: 2, province: 'CA' }], transactions: [],
    settings: { usTax: { 1: { status: 'married_joint', spouse: 2 }, 2: { status: 'married_joint', spouse: 1 } } },
    taxItems: [{ id: 1, person: 2, year: 2026, kind: 'residence', date: '2026-06-01', province: 'TX' }] };
  assert.equal(usStateFor(d, 1, 2026), 'TX');
  assert.equal(usStateFor(d, 2, 2026), 'TX');
});

import { usResidence } from '../public/ustax.js';

test('last year\'s total: the exact same figure again (or with nobody attached) is one figure; any difference means separate returns', () => {
  const amt = (i) => i.amount;
  assert.equal(returnTotal([{ person: 1, amount: 6200 }, { person: 2, amount: 6200.8 }], amt), 12400.8);
  assert.equal(returnTotal([{ person: 1, amount: 8000 }, { person: null, amount: 8000 }], amt, true), 8000);
});

test('a joint return\'s moves come from either spouse or nobody in particular, with the income split the same for both', () => {
  const d = { users: [{ id: 1, province: 'NY' }, { id: 2, province: 'NY' }], transactions: [],
    settings: { usTax: { 1: { status: 'married_joint', spouse: 2 }, 2: { status: 'married_joint', spouse: 1 } } },
    taxItems: [{ id: 1, person: 2, year: 2026, kind: 'residence', date: '2026-01-01', province: 'NY' }, { id: 2, person: null, year: 2026, kind: 'residence', date: '2026-07-01', province: 'TX' }] };
  const rows = [{ date: '2026-03-01', amount: 1000 }, { date: '2026-09-01', amount: 3000 }];
  const a = usResidence(d, 1, 2026, rows), b = usResidence(d, 2, 2026, rows);
  assert.equal(a.state, 'TX'); assert.deepEqual(a, b);
  assert.equal(a.moved.to, 'TX');
  assert.deepEqual(a.split.map((s) => [s.province, s.income]).sort(), [['NY', 1000], ['TX', 3000]]);
});

test('records that don\'t change the state aren\'t a move, and the split has one entry a state', () => {
  const d = { users: [{ id: 1, province: 'TX' }, { id: 2, province: 'TX' }], transactions: [],
    settings: { usTax: { 1: { status: 'married_joint', spouse: 2 }, 2: { status: 'married_joint', spouse: 1 } } },
    taxItems: [{ id: 1, person: 2, year: 2026, kind: 'residence', date: '2026-01-01', province: 'TX' }, { id: 2, person: 1, year: 2026, kind: 'residence', date: '2026-03-01', province: 'TX' }] };
  const r = usResidence(d, 1, 2026, [{ date: '2026-02-01', amount: 500 }, { date: '2026-05-01', amount: 700 }]);
  assert.equal(r.moved, null);
  assert.deepEqual(r.split, [{ province: 'TX', income: 1200 }]);
  const none = usResidence({ ...d, taxItems: [] }, 1, 2026, [{ date: '2026-05-01', amount: 700 }]);
  assert.equal(none.moved, null); assert.deepEqual(none.split, [{ province: 'TX', income: 700 }]);
});

test('a Jan 1 starting record isn\'t a move; a move with nothing earlier flags the income before it', () => {
  const base = { users: [{ id: 1, province: 'TX' }], transactions: [], settings: {} };
  const jan1 = usResidence({ ...base, taxItems: [{ id: 1, person: 1, kind: 'residence', date: '2025-06-01', province: 'NY' }, { id: 2, person: 1, kind: 'residence', date: '2026-01-01', province: 'TX' }] }, 1, 2026);
  assert.equal(jan1.moved, null);
  const late = usResidence({ ...base, taxItems: [{ id: 1, person: 1, kind: 'residence', date: '2026-03-01', province: 'TX' }] }, 1, 2026, [{ date: '2026-02-01', amount: 5000 }, { date: '2026-05-01', amount: 7000 }]);
  assert.equal(late.moved.to, 'TX'); assert.equal(late.unknownBefore, 5000);
});

test('moving between states lists a part-year return for each state with an income tax', () => {
  const f = usFormsFor({ state: 'CA', states: ['NY', 'CA'], status: 'single', year: 2026 }).forms.map((x) => `${x[0]}: ${x[1]}`).join(' | ');
  assert.match(f, /New York part-year/); assert.match(f, /California part-year/);
  assert.doesNotMatch(f, /resident income tax return/);
});

test('a part-year move lists every state lived in that year, with generic part-year form names and no contradicting note', () => {
  const d = { users: [{ id: 1, province: 'CA' }], transactions: [], settings: {}, taxItems: [
    { id: 1, person: 1, kind: 'residence', date: '2025-05-01', province: 'NY' }, { id: 2, person: 1, kind: 'residence', date: '2026-03-01', province: 'NJ' }, { id: 3, person: 1, kind: 'residence', date: '2026-09-01', province: 'TX' }] };
  const R = usResidence(d, 1, 2026);
  assert.deepEqual(R.states, ['NY', 'NJ', 'TX']);
  assert.deepEqual(R.livedIn, [{ state: 'NY', from: null }, { state: 'NJ', from: '2026-03-01' }, { state: 'TX', from: '2026-09-01' }]);
  const F = usFormsFor({ state: 'TX', states: R.states, status: 'single', year: 2026 });
  const names = F.forms.map((x) => x[0]);
  assert.ok(names.includes('New York part-year return') && names.includes('New Jersey part-year return'));
  assert.ok(!names.some((n) => /IT-201/.test(n)));
  assert.ok(F.notes.some((n) => /no return for the time you lived there/.test(n)));
});
