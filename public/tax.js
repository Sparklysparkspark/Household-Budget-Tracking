import { taxSummary, personalTax, r2, yearFraction, PROVINCES, caItems } from './finance.js?v=25';
import { interestPaidIn } from './loans.js?v=3';
import { usTaxPlan } from './ustax.js?v=1';

/** Which country's tax help the household uses: 'CA' (the default) or 'US'. */
export const taxCountry = (data) => (data?.settings?.taxCountry === 'US' ? 'US' : 'CA');

// Estimated income tax for a self-employed person in Canada: federal + provincial tax and CPP (QPP in Quebec) on
// business income. An estimate to plan with, not a return. Rates change every January: add the new year to RATES
// when they're published.
//
// Sources for 2026 (brackets for every province and territory but Quebec: CRA "Tax rates and income brackets for
// the 2026 tax year"; basic personal amounts and credit rates: TaxTips.ca 2026 credits table, cross-checked with
// KPMG's 2026 non-refundable credit tables, current as of Sept 30, 2026). Per-province notes are on each line below.
//
// Left out on purpose (an estimate): low-income tax reductions (BC tax reduction, Ontario tax reduction, NS/NB/NL/
// PE/YT low-income reductions, SK/MB low-income credits), the federal Top-Up Tax Credit, and Quebec-only extras
// (Health Services Fund contribution, work premium). They mostly matter at low incomes, where this estimate will
// read a little high.

const brackets = (pairs) => pairs.map(([upTo, rate]) => ({ upTo: upTo ?? Infinity, rate }));

// The federal basic personal amount: it shrinks from the max to the min between the 29% and 33% bracket starts.
const FED_BPA_2026 = { max: 16452, min: 14829, from: 181440, to: 258482 };

export const RATES = {
  2026: {
    federal: {
      brackets: brackets([[58523, 0.14], [117045, 0.205], [181440, 0.26], [258482, 0.29], [null, 0.33]]),
      credit: 0.14,
      bpa: FED_BPA_2026,
      // Quebec residents' basic federal tax is cut by 16.5% (the refundable Quebec abatement), on the share of
      // income earned in Quebec.
      quebecAbatement: 0.165,
    },
    // Each: { brackets, credit (rate for non-refundable credits), bpa (a number, or { max, min, from, to } when it
    // shrinks with income) }, plus where it applies: surtax [{ over, rate }] on basic provincial tax,
    // healthPremium [[from, rate, cap]] on taxable income, studentRate (credit rate for student loan interest when
    // it isn't `credit`), pensionCredit: false (no credit for the employee half of CPP/QPP).
    provinces: {
      // B.C. Budget 2026 raised the lowest rate (and the credit rate) to 5.60%. CRA + TaxTips + KPMG agree.
      BC: { brackets: brackets([[50363, 0.056], [100728, 0.077], [115648, 0.105], [140430, 0.1229], [190405, 0.147], [265545, 0.168], [null, 0.205]]), credit: 0.056, bpa: 13216 },
      // Alberta: new 8% bracket on the first $61,200 from 2026. CRA + TaxTips + KPMG agree.
      AB: { brackets: brackets([[61200, 0.08], [154259, 0.10], [185111, 0.12], [246813, 0.13], [370220, 0.14], [null, 0.15]]), credit: 0.08, bpa: 22769 },
      // Saskatchewan: BPA raised $500 a year on top of indexation (2025 to 2028). CRA brackets; BPA TaxTips + KPMG.
      SK: { brackets: brackets([[54532, 0.105], [155805, 0.125], [null, 0.145]]), credit: 0.105, bpa: 20381 },
      // Manitoba: brackets and BPA frozen (not indexed) since 2025; BPA phases out between $200,000 and $400,000 of
      // net income (Budget 2024, still in effect). CRA brackets; BPA and phase-out TaxTips + KPMG.
      MB: { brackets: brackets([[47564, 0.108], [101200, 0.1275], [null, 0.174]]), credit: 0.108, bpa: { max: 15780, min: 0, from: 200000, to: 400000 } },
      // Ontario: the $150,000 and $220,000 thresholds aren't indexed. Surtax: 20% of basic Ontario tax above $5,818
      // plus 36% above $7,446 (2026). Ontario Health Premium on taxable income (not indexed): up to $300 from
      // $20,000, $450 from $36,000, $600 from $48,000, $750 from $72,000, $900 from $200,000.
      // CRA brackets; BPA and surtax thresholds TaxTips + KPMG (and the CRA T4032-ON payroll tables).
      ON: {
        brackets: brackets([[53891, 0.0505], [107785, 0.0915], [150000, 0.1116], [220000, 0.1216], [null, 0.1316]]), credit: 0.0505, bpa: 12989,
        surtax: [{ over: 5818, rate: 0.20 }, { over: 7446, rate: 0.36 }],
        healthPremium: [[20000, 0.06, 300], [36000, 0.06, 450], [48000, 0.25, 600], [72000, 0.25, 750], [200000, 0.25, 900]],
      },
      // Quebec: a separate Quebec return (TP-1). Brackets, 14% credit rate and BPA indexed 2.05% for 2026
      // (Revenu Québec, via KPMG's 2026 Quebec credit table; cross-checked with Wealthsimple and TaxTips).
      // Quebec gives no credit for QPP/QPIP contributions (only the line 248 deduction), and credits student loan
      // interest at 20%.
      QC: { brackets: brackets([[54345, 0.14], [108680, 0.19], [132245, 0.24], [null, 0.2575]]), credit: 0.14, bpa: 18952, studentRate: 0.20, pensionCredit: false },
      // New Brunswick. CRA brackets; BPA TaxTips + KPMG.
      NB: { brackets: brackets([[52333, 0.094], [104666, 0.14], [193861, 0.16], [null, 0.195]]), credit: 0.094, bpa: 13664 },
      // Nova Scotia: Budget 2025 raised the BPA to $11,744 (no more income-tested supplement), indexed 1.6% for
      // 2026. CRA brackets; BPA TaxTips + KPMG.
      NS: { brackets: brackets([[30995, 0.0879], [61991, 0.1495], [97417, 0.1667], [157124, 0.175], [null, 0.21]]), credit: 0.0879, bpa: 11932 },
      // Prince Edward Island: lowest rate 9.5% (Budget 2025), BPA $15,000 from Jan 1, 2026, new 20% bracket over
      // $200,000. The 10% PEI surtax was eliminated in 2024, so none here. CRA brackets; BPA and 9.5% credit rate
      // KPMG (TaxTips still lists the older 9.65%).
      PE: { brackets: brackets([[33928, 0.095], [65820, 0.1347], [106890, 0.166], [142520, 0.1762], [200000, 0.19], [null, 0.20]]), credit: 0.095, bpa: 15000 },
      // Newfoundland and Labrador: the BPA goes to $15,000, announced partway through 2026, so the 2026 amount is
      // $13,094 (KPMG, Sept 30, 2026; TaxTips still shows the earlier $11,188). No surtax. CRA brackets.
      NL: { brackets: brackets([[44678, 0.087], [89354, 0.145], [159528, 0.158], [223340, 0.178], [285319, 0.198], [570638, 0.208], [1141275, 0.213], [null, 0.218]]), credit: 0.087, bpa: 13094 },
      // Yukon: BPA harmonized with the federal one (shrinks the same way). CRA brackets; TaxTips + KPMG.
      YT: { brackets: brackets([[58523, 0.064], [117045, 0.09], [181440, 0.109], [500000, 0.128], [null, 0.15]]), credit: 0.064, bpa: FED_BPA_2026 },
      // Northwest Territories. CRA brackets; BPA TaxTips + KPMG.
      NT: { brackets: brackets([[53003, 0.059], [106009, 0.086], [172346, 0.122], [null, 0.1405]]), credit: 0.059, bpa: 18198 },
      // Nunavut. CRA brackets; BPA TaxTips + KPMG.
      NU: { brackets: brackets([[55801, 0.04], [111602, 0.07], [181439, 0.09], [null, 0.115]]), credit: 0.04, bpa: 19659 },
    },
    // CPP for the self-employed: both halves. CPP2 is the second tier between the two ceilings.
    cpp: { exemption: 3500, ceiling: 74600, ceiling2: 85000, rate: 0.0595, baseRate: 0.0495, rate2: 0.04 },
    // QPP replaces CPP for Quebec residents (on Dec 31). Per half: base 5.3% + first additional 1% = 6.3%, QPP2 4%
    // (self-employed pay double: 12.6% and 8%). Same ceilings as CPP. Source: Retraite Québec "QPP figures" 2026.
    qpp: { exemption: 3500, ceiling: 74600, ceiling2: 85000, rate: 0.063, baseRate: 0.053, rate2: 0.04 },
    // QPIP (Quebec parental insurance) for the self-employed: 0.764% up to $103,000 for 2026 (rates cut 13% in
    // Nov 2025). The employee-rate part (0.430%) earns a federal credit, the rest is deducted. Sources: Revenu
    // Québec MIE table (employee 0.430%, MIE $103,000) and secondary sites for the self-employed rate.
    qpip: { max: 103000, rate: 0.00764, employeeRate: 0.0043 },
  },
};

/** The rates for a year: that year's, or the latest earlier year's (flagged so the screen can say so). */
export function ratesFor(year) {
  const known = Object.keys(RATES).map(Number).sort((a, b) => a - b);
  const use = known.filter((y) => y <= year).at(-1) ?? known[0];
  return { ...RATES[use], year: use, exact: use === year };
}

const progressive = (income, bs) => {
  let tax = 0, lo = 0;
  for (const b of bs) { if (income > lo) tax += (Math.min(income, b.upTo) - lo) * b.rate; lo = b.upTo; }
  return tax;
};

/** CPP (or QPP, with its rates) on net self-employment income: what's owed, what's deducted from income, and what earns a credit. */
export function cppSelfEmployed(net, c) {
  const pensionable = Math.max(0, Math.min(net, c.ceiling) - c.exemption);
  const tier1 = pensionable * c.rate * 2;
  const tier2 = Math.max(0, Math.min(net, c.ceiling2) - c.ceiling) * c.rate2 * 2;
  const creditBase = pensionable * c.baseRate;               // the "employee" base part: a tax credit
  return { total: r2(tier1 + tier2), deduction: r2(tier1 + tier2 - creditBase), creditBase: r2(creditBase) };
}

/** QPIP premium on net self-employment income (Quebec residents): owed, deducted, and the part that earns a federal credit. */
export function qpipSelfEmployed(net, q) {
  const insurable = Math.max(0, Math.min(net, q.max));
  const total = insurable * q.rate, creditBase = insurable * q.employeeRate;
  return { total: r2(total), deduction: r2(total - creditBase), creditBase: r2(creditBase) };
}

/** A basic personal amount: a flat number, or one that shrinks from max to min across an income range. */
const bpaAt = (b, income) => (typeof b === 'number' ? b
  : income <= b.from ? b.max : income >= b.to ? b.min : b.max - (b.max - b.min) * (income - b.from) / (b.to - b.from));

/** Ontario-style surtax on basic provincial tax. */
const surtaxOn = (tax, tiers = []) => tiers.reduce((a, t) => a + Math.max(0, tax - t.over) * t.rate, 0);

/** Ontario Health Premium: each row [from, rate, cap] phases in at `rate` above `from` until it reaches `cap`. */
export function healthPremium(taxable, rows = []) {
  let p = 0, prevCap = 0;
  for (const [from, rate, cap] of rows) { if (taxable > from) p = Math.min(cap, prevCap + rate * (taxable - from)); prevCap = cap; }
  return p;
}

/**
 * Estimate one person's tax for a year.
 * netBusiness: net self-employment income (line 9946 across their businesses)
 * deductions: { fhsa, rrsp, moving }
 * tuition: unused federal tuition carried in
 * studentInterest: interest paid on government student loans this year (line 31900, a credit federally and provincially)
 * province: where they lived on December 31 (decides CPP vs QPP and, with no split, the provincial tax)
 * split: [{ province, share }] for business income by province (T2203); defaults to all in `province`
 *
 * Besides the original fields it returns: federalBasic (before the Quebec abatement), abatement, pension ('CPP' or
 * 'QPP'), qpip, each provincial entry's basic/surtax/healthPremium (all inside its `tax`), and `notes`: plain
 * sentences the screen can show, e.g. when the Quebec part is approximate.
 */
export function estimateTax({ year, netBusiness, deductions = {}, tuition = 0, studentInterest = 0, province = 'BC', split = null, instalments = 0 }) {
  const R = ratesFor(year);
  const parts = (split && split.length ? split : [{ province, share: 1 }]).filter((s) => R.provinces[s.province]);
  const shareSum = parts.reduce((a, s) => a + s.share, 0) || 1;
  const run = (net, ded, ps) => compute(R, net, ded, tuition, ps, studentInterest, province);
  const E = run(Math.max(0, netBusiness), deductions, parts.map((s) => ({ ...s, share: s.share / shareSum })));
  // what the next dollar of business income costs, for "set aside" planning
  const marginal = E.net ? Math.max(0, (run(E.net + 100, deductions, E.parts).total - E.total) / 100) : 0;
  // what the next dollar put into an RRSP (or FHSA: both come off taxable income) saves
  const more = { ...deductions, rrsp: (deductions.rrsp || 0) + 100 };
  const rrspSaves = E.net ? Math.max(0, (E.total - run(E.net, more, E.parts).total) / 100) : 0;
  const r = r2;
  const notes = [];
  const inQC = E.parts.some((p) => p.province === 'QC');
  if (inQC) notes.push('Approximate for Quebec: the Quebec return (TP-1) is estimated with the same deductions as the federal one, and the Health Services Fund contribution and Quebec-only credits are left out.');
  if (E.qpp) notes.push('Quebec resident: QPP (not CPP) and the QPIP parental insurance premium are included, and federal tax is cut by the 16.5% Quebec abatement.');
  if (inQC && E.parts.length > 1) notes.push('Income split between Quebec and another province is approximate: QPP or CPP follows where you lived on December 31.');
  return {
    rates: { year: R.year, exact: R.exact },
    net: r(E.net), cpp: E.cpp, pension: E.qpp ? 'QPP' : 'CPP', qpip: E.qpip,
    deductions: { fhsa: deductions.fhsa || 0, rrsp: deductions.rrsp || 0, moving: r(E.moving) },
    taxable: r(E.taxable), federal: r(E.federal), federalBasic: r(E.federalBasic), abatement: r(E.abatement),
    tuitionUsed: r(E.tuitionUsed), tuitionLeft: r(tuition - E.tuitionUsed),
    studentInterest: r(studentInterest), studentCredit: r(E.studentCredit),
    provincial: E.provincial.map((p) => ({ ...p, tax: r(p.tax), basic: r(p.basic), surtax: r(p.surtax), healthPremium: r(p.healthPremium) })),
    incomeTax: r(E.federal + E.provTotal), total: r(E.total),
    instalments: r(instalments), owing: r(E.total - instalments), marginal: Math.round(marginal * 1000) / 1000, rrspSaves: Math.round(rrspSaves * 1000) / 1000,
    notes,
  };
}
function compute(R, net, deductions, tuition, parts, studentInterest = 0, residence = 'BC') {
  const qpp = residence === 'QC' && !!R.qpp;
  const cpp = cppSelfEmployed(net, qpp ? R.qpp : R.cpp);
  const qpip = qpp && R.qpip ? qpipSelfEmployed(net, R.qpip) : { total: 0, deduction: 0, creditBase: 0 };
  const moving = Math.min(deductions.moving || 0, net);
  // one taxable income for both returns: Quebec's line 248 deduction matches the federal CPP/QPP + QPIP deductions
  const taxable = Math.max(0, net - cpp.deduction - qpip.deduction - (deductions.fhsa || 0) - (deductions.rrsp || 0) - moving);
  const F = R.federal;
  const fedBefore = Math.max(0, progressive(taxable, F.brackets) - F.credit * (bpaAt(F.bpa, taxable) + cpp.creditBase + qpip.creditBase));
  const tuitionUsed = Math.min(tuition, fedBefore / F.credit);        // carried-in tuition must be used once there's federal tax
  const afterTuition = Math.max(0, fedBefore - tuitionUsed * F.credit);
  // student loan interest: a non-refundable credit, so it only lowers tax that's owed
  const federalBasic = Math.max(0, afterTuition - F.credit * studentInterest);
  let studentCredit = afterTuition - federalBasic;
  // the Quebec abatement, on the share of income earned in Quebec
  const qcShare = parts.filter((s) => s.province === 'QC').reduce((a, s) => a + s.share, 0);
  const abatement = federalBasic * (F.quebecAbatement || 0) * qcShare;
  const federal = federalBasic - abatement;
  const provincial = parts.map((s) => {
    const P = R.provinces[s.province];
    const pensionBase = P.pensionCredit === false ? 0 : cpp.creditBase;
    const before = Math.max(0, progressive(taxable, P.brackets) - P.credit * (bpaAt(P.bpa, taxable) + pensionBase));
    const basic = Math.max(0, before - (P.studentRate ?? P.credit) * studentInterest);
    studentCredit += (before - basic) * s.share;
    const sur = surtaxOn(basic, P.surtax), health = healthPremium(taxable, P.healthPremium);
    return { province: s.province, share: s.share, tax: (basic + sur + health) * s.share, basic: basic * s.share, surtax: sur * s.share, healthPremium: health * s.share };
  });
  const provTotal = provincial.reduce((a, p) => a + p.tax, 0);
  return { net, cpp, qpip, qpp, moving, taxable, federal, federalBasic, abatement, tuitionUsed, studentCredit, provincial, provTotal, parts, total: federal + provTotal + cpp.total + qpip.total };
}

// Until this much of the year has passed, a few early payments say little about the year, so the set-aside rate
// is last year's (when there is one) instead of one from a projection.
export const EARLY = 0.25;

/**
 * One person's tax picture for a year, from what's in the app: their businesses' numbers, their personal tax items,
 * and, for a year still under way, a full-year projection from the data so far (`asOf` is the latest data date).
 * Returns null when they have no business income that year.
 */
export function taxPlan(data, { person, year, asOf }) {
  if (taxCountry(data) === 'US') return usTaxPlan(data, { person, year, asOf });
  const ents = (data.entities || []).filter((e) => e.owner === person);
  const base = { transactions: data.transactions, receipts: data.receipts || [], categories: data.categories, documents: data.documents || [], year, entities: data.entities || [], shares: data.shares || [], assets: data.assets || [], gst: data.settings?.gst || {} };
  const biz = ents.map((e) => taxSummary({ ...base, entity: e.id })).filter((S) => S.income);
  if (!biz.length) return null;
  const rows = biz.flatMap((S) => S.incomeRows);
  const P = personalTax({ items: caItems(data.taxItems || []), transactions: data.transactions, year, person, incomeRows: rows });
  const gross = biz.reduce((a, S) => a + S.income, 0), net = biz.reduce((a, S) => a + S.netIncome, 0);
  // a year still going: scale this year's income and running costs up to twelve months (equipment write-offs don't scale)
  const f = yearFraction(asOf, year);
  const running = biz.reduce((a, S) => a + S.income - S.expenses - S.homeAllowed, 0);
  const projNet = net + running * (1 / f - 1), projGross = gross / f;
  // a US state left over from United States tax help doesn't count as a province
  const ca = (c) => (c && PROVINCES[c] ? c : null);
  const home = ca(P.provinceDec31) || ca(data.users?.find((u) => u.id === person)?.province) || 'BC';
  const split = P.split.map((s) => ({ province: ca(s.province) || home, share: s.income }));
  const tuitionStale = P.tuition && P.tuition.year < year;
  // interest on their government student loans this year (the whole year's, if it's still going)
  const today = asOf && asOf > `${year}-12-31` ? `${year}-12-31` : asOf || `${year}-12-31`;
  const studentLoans = (data.loans || []).filter((l) => l.student && l.owner === person && l.rate > 0)
    .map((l) => ({ id: l.id, name: l.name, ...interestPaidIn(l, data.transactions, year, today) })).filter((l) => l.expected > 0);
  const studentInterest = studentLoans.reduce((a, l) => a + l.expected, 0);
  const E = estimateTax({ year, studentInterest, netBusiness: projNet, deductions: { fhsa: P.fhsa, rrsp: P.rrsp, moving: P.moving.total }, tuition: P.tuition && !tuitionStale ? P.tuition.amount : 0, province: home, split, instalments: P.instalments });
  let rate = projGross > 0 ? Math.round((E.total / projGross) * 1000) / 1000 : 0;   // rounded to the 0.1% shown
  // early in the year (one payment on Jan 3 would project to a huge income and rate): use last year's rate.
  // Last year is complete by now (f is 1 for it), so this goes back at most one year.
  let rateFrom = null;
  if (f < EARLY) {
    const prev = taxPlan(data, { person, year: year - 1, asOf });
    if (prev && prev.rate > 0) { rate = prev.rate; rateFrom = year - 1; }
  }
  const byMonth = new Map();
  for (const t of rows) byMonth.set(t.date.slice(0, 7), (byMonth.get(t.date.slice(0, 7)) || 0) + t.amount);
  return {
    year, person, estimate: E, rate, rateFrom, projected: f < 1, asOf: f < 1 ? asOf : null,
    gross: r2(gross), net: r2(net), projGross: r2(projGross), projNet: r2(projNet),
    setAsideSoFar: r2(gross * rate), byMonth, personal: P, studentLoans,
    missingTuition: !P.tuition, tuitionStale: !!tuitionStale,
  };
}
