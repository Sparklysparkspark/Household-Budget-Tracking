import { taxSummary, personalTax, r2, yearFraction } from './finance.js?v=23';
import { interestPaidIn } from './loans.js?v=3';

// Estimated income tax for a self-employed person in Canada: federal + provincial tax and CPP on business income.
// An estimate to plan with, not a return. Rates change every January: add the new year to RATES when they're published.
// Sources for 2026: CRA indexation table (2.0%), B.C. Budget 2026 (lowest rate 5.60%), Alberta personal income tax page.

const brackets = (pairs) => pairs.map(([upTo, rate]) => ({ upTo: upTo ?? Infinity, rate }));

export const RATES = {
  2026: {
    federal: {
      brackets: brackets([[58523, 0.14], [117045, 0.205], [181440, 0.26], [258482, 0.29], [null, 0.33]]),
      credit: 0.14,
      // the basic personal amount shrinks from the max to the min between the 29% and 33% bracket starts
      bpa: { max: 16452, min: 14829, from: 181440, to: 258482 },
    },
    provinces: {
      BC: { brackets: brackets([[50363, 0.056], [100728, 0.077], [115648, 0.105], [140430, 0.1229], [190405, 0.147], [265545, 0.168], [null, 0.205]]), credit: 0.056, bpa: 13216 },
      AB: { brackets: brackets([[61200, 0.08], [154259, 0.10], [185111, 0.12], [246813, 0.13], [370220, 0.14], [null, 0.15]]), credit: 0.08, bpa: 22769 },
    },
    // CPP for the self-employed: both halves. CPP2 is the second tier between the two ceilings.
    cpp: { exemption: 3500, ceiling: 74600, ceiling2: 85000, rate: 0.0595, baseRate: 0.0495, rate2: 0.04 },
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

/** CPP on net self-employment income: what's owed, what's deducted from income, and what earns a credit. */
export function cppSelfEmployed(net, c) {
  const pensionable = Math.max(0, Math.min(net, c.ceiling) - c.exemption);
  const tier1 = pensionable * c.rate * 2;
  const tier2 = Math.max(0, Math.min(net, c.ceiling2) - c.ceiling) * c.rate2 * 2;
  const creditBase = pensionable * c.baseRate;               // the "employee" base part: a tax credit
  return { total: r2(tier1 + tier2), deduction: r2(tier1 + tier2 - creditBase), creditBase: r2(creditBase) };
}

/**
 * Estimate one person's tax for a year.
 * netBusiness: net self-employment income (line 9946 across their businesses)
 * deductions: { fhsa, rrsp, moving }
 * tuition: unused federal tuition carried in
 * studentInterest: interest paid on government student loans this year (line 31900, a credit federally and provincially)
 * split: [{ province, share }] for business income by province (T2203); defaults to all in `province`
 */
export function estimateTax({ year, netBusiness, deductions = {}, tuition = 0, studentInterest = 0, province = 'BC', split = null, instalments = 0 }) {
  const R = ratesFor(year);
  const parts = (split && split.length ? split : [{ province, share: 1 }]).filter((s) => R.provinces[s.province]);
  const shareSum = parts.reduce((a, s) => a + s.share, 0) || 1;
  const E = compute(R, Math.max(0, netBusiness), deductions, tuition, parts.map((s) => ({ ...s, share: s.share / shareSum })), studentInterest);
  // what the next dollar of business income costs, for "set aside" planning
  const marginal = E.net ? Math.max(0, (compute(R, E.net + 100, deductions, tuition, E.parts, studentInterest).total - E.total) / 100) : 0;
  // what the next dollar put into an RRSP (or FHSA: both come off taxable income) saves
  const more = { ...deductions, rrsp: (deductions.rrsp || 0) + 100 };
  const rrspSaves = E.net ? Math.max(0, (E.total - compute(R, E.net, more, tuition, E.parts, studentInterest).total) / 100) : 0;
  const r = r2;
  return {
    rates: { year: R.year, exact: R.exact },
    net: r(E.net), cpp: E.cpp, deductions: { fhsa: deductions.fhsa || 0, rrsp: deductions.rrsp || 0, moving: r(E.moving) },
    taxable: r(E.taxable), federal: r(E.federal), tuitionUsed: r(E.tuitionUsed), tuitionLeft: r(tuition - E.tuitionUsed),
    studentInterest: r(studentInterest), studentCredit: r(E.studentCredit),
    provincial: E.provincial.map((p) => ({ ...p, tax: r(p.tax) })), incomeTax: r(E.federal + E.provTotal), total: r(E.total),
    instalments: r(instalments), owing: r(E.total - instalments), marginal: Math.round(marginal * 1000) / 1000, rrspSaves: Math.round(rrspSaves * 1000) / 1000,
  };
}
function compute(R, net, deductions, tuition, parts, studentInterest = 0) {
  const cpp = cppSelfEmployed(net, R.cpp);
  const moving = Math.min(deductions.moving || 0, net);
  const taxable = Math.max(0, net - cpp.deduction - (deductions.fhsa || 0) - (deductions.rrsp || 0) - moving);
  const F = R.federal;
  const bpa = taxable <= F.bpa.from ? F.bpa.max : taxable >= F.bpa.to ? F.bpa.min : F.bpa.max - (F.bpa.max - F.bpa.min) * (taxable - F.bpa.from) / (F.bpa.to - F.bpa.from);
  const fedBefore = Math.max(0, progressive(taxable, F.brackets) - F.credit * (bpa + cpp.creditBase));
  const tuitionUsed = Math.min(tuition, fedBefore / F.credit);        // carried-in tuition must be used once there's federal tax
  const afterTuition = Math.max(0, fedBefore - tuitionUsed * F.credit);
  // student loan interest: a non-refundable credit, so it only lowers tax that's owed
  const federal = Math.max(0, afterTuition - F.credit * studentInterest);
  let studentCredit = afterTuition - federal;
  const provincial = parts.map((s) => {
    const P = R.provinces[s.province];
    const before = Math.max(0, progressive(taxable, P.brackets) - P.credit * (P.bpa + cpp.creditBase));
    const tax = Math.max(0, before - P.credit * studentInterest);
    studentCredit += (before - tax) * s.share;
    return { province: s.province, share: s.share, tax: tax * s.share };
  });
  const provTotal = provincial.reduce((a, p) => a + p.tax, 0);
  return { net, cpp, moving, taxable, federal, tuitionUsed, studentCredit, provincial, provTotal, parts, total: federal + provTotal + cpp.total };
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
  const ents = (data.entities || []).filter((e) => e.owner === person);
  const base = { transactions: data.transactions, receipts: data.receipts || [], categories: data.categories, documents: data.documents || [], year, entities: data.entities || [], shares: data.shares || [], assets: data.assets || [], gst: data.settings?.gst || {} };
  const biz = ents.map((e) => taxSummary({ ...base, entity: e.id })).filter((S) => S.income);
  if (!biz.length) return null;
  const rows = biz.flatMap((S) => S.incomeRows);
  const P = personalTax({ items: data.taxItems || [], transactions: data.transactions, year, person, incomeRows: rows });
  const gross = biz.reduce((a, S) => a + S.income, 0), net = biz.reduce((a, S) => a + S.netIncome, 0);
  // a year still going: scale this year's income and running costs up to twelve months (equipment write-offs don't scale)
  const f = yearFraction(asOf, year);
  const running = biz.reduce((a, S) => a + S.income - S.expenses - S.homeAllowed, 0);
  const projNet = net + running * (1 / f - 1), projGross = gross / f;
  const home = P.provinceDec31 || data.users?.find((u) => u.id === person)?.province || 'BC';
  const split = P.split.map((s) => ({ province: s.province === '?' ? home : s.province, share: s.income }));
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
