import { taxSummary, personalTax, r2, yearFraction, US_STATES } from './finance.js?v=25';
import { interestPaidIn } from './loans.js?v=3';
import { STATE_TAX } from './us-states.js?v=1';

// Estimated US income tax for a self-employed person (Schedule C): federal income tax, self-employment tax, the
// Additional Medicare Tax, state income tax and an optional local rate. An estimate to plan with, not a return. Rates
// change every January: add the new year to US_RATES (and us-states.js) when they're published.
//
// Sources for 2026 (read from the IRS documents themselves): Rev. Proc. 2025-32 (brackets, standard deduction, QBI
// thresholds, child tax credit, student loan interest), the 2026 Form 1040-ES (Social Security wage base, due dates,
// safe harbor), the 2026 Schedule C and its instructions, Notice 2025-67 (retirement limits), Rev. Proc. 2025-19 (HSA),
// the 2026 Schedule 1-A (charitable deduction for non-itemizers) and Form 7206 (self-employed health insurance).
// The One Big Beautiful Bill Act's changes are already in Rev. Proc. 2025-32.
//
// Left out on purpose (an estimate): itemized deductions (the standard deduction is used), the earned income credit,
// education credits, the premium tax credit, the senior deduction and extra standard deduction for 65 or older, IRA
// deduction limits when a spouse has a workplace plan, the QBI wage and property limits (a sole proprietor with no
// employees gets no QBI deduction above the phase-in range either way), and local taxes beyond the one rate entered.

const brackets = (pairs) => pairs.map(([upTo, rate]) => ({ upTo: upTo ?? Infinity, rate }));

export const STATUSES = [
  ['single', 'Single'], ['married_joint', 'Married filing jointly'], ['married_separate', 'Married filing separately'], ['head_of_household', 'Head of household'],
];
export const statusLabel = (s) => (STATUSES.find((x) => x[0] === s) || STATUSES[0])[1];

export const US_RATES = {
  2026: {
    brackets: {
      single: brackets([[12400, 0.10], [50400, 0.12], [105700, 0.22], [201775, 0.24], [256225, 0.32], [640600, 0.35], [null, 0.37]]),
      married_joint: brackets([[24800, 0.10], [100800, 0.12], [211400, 0.22], [403550, 0.24], [512450, 0.32], [768700, 0.35], [null, 0.37]]),
      married_separate: brackets([[12400, 0.10], [50400, 0.12], [105700, 0.22], [201775, 0.24], [256225, 0.32], [384350, 0.35], [null, 0.37]]),
      head_of_household: brackets([[17700, 0.10], [67450, 0.12], [105700, 0.22], [201750, 0.24], [256200, 0.32], [640600, 0.35], [null, 0.37]]),
    },
    standard: { single: 16100, married_joint: 32200, married_separate: 16100, head_of_household: 24150 },
    // self-employment tax: on 92.35% of net profit; Social Security up to the wage base (less any wages), Medicare on all
    se: { factor: 0.9235, ss: 0.124, medicare: 0.029, wageBase: 184500, minimum: 400 },
    addlMedicare: { rate: 0.009, threshold: { single: 200000, married_joint: 250000, married_separate: 125000, head_of_household: 200000 } },
    // qualified business income deduction: 20%, phased out over the range above the threshold (no W-2 wages paid)
    qbi: { rate: 0.20, start: { single: 201750, married_joint: 403500, married_separate: 201775, head_of_household: 201750 }, range: { single: 75000, married_joint: 150000, married_separate: 75000, head_of_household: 75000 }, minimum: 400, minimumQbi: 1000 },
    child: { perChild: 2200, refundable: 1700, other: 500, phaseout: { married_joint: 400000, other: 200000 }, per1000: 50, earnedFloor: 2500, earnedRate: 0.15 },
    student: { max: 2500, phaseout: { single: [85000, 100000], married_joint: [175000, 205000] } },
    charity: { single: 1000, married_joint: 2000 },   // cash gifts, without itemizing (new for 2026)
    estimated: { due: ['04-15', '06-15', '09-15', '01-15'], threshold: 1000, highAgi: 150000, highAgiSeparate: 75000 },
    limits: { sepMax: 72000, sepRate: 0.20, ira: 7500, hsaSelf: 4400, hsaFamily: 8750 },
  },
};

/** The rates for a year: that year's, or the latest earlier year's (flagged so the screen can say so). */
export function usRatesFor(year) {
  const known = Object.keys(US_RATES).map(Number).sort((a, b) => a - b);
  const use = known.filter((y) => y <= year).at(-1) ?? known[0];
  const sYears = Object.keys(STATE_TAX).map(Number).sort((a, b) => a - b);
  const sUse = sYears.filter((y) => y <= year).at(-1) ?? sYears[0];
  return { ...US_RATES[use], states: STATE_TAX[sUse], year: use, exact: use === year && sUse === year };
}

const progressive = (income, bs) => {
  let tax = 0, lo = 0;
  for (const b of bs) { if (income > lo) tax += (Math.min(income, b.upTo) - lo) * b.rate; lo = b.upTo; }
  return tax;
};
const pick = (byStatus, status) => byStatus?.[status] ?? (status === 'married_separate' || status === 'head_of_household' ? byStatus?.single : undefined) ?? byStatus?.single;

/** Self-employment tax for one person: their net profit and any W-2 wages (which use up the Social Security base first). */
export function seTax(net, wages, R) {
  const S = R.se, earnings = Math.max(0, net) * S.factor;
  if (earnings < S.minimum) return { earnings: 0, ss: 0, medicare: 0, total: 0, half: 0 };
  const ss = Math.min(earnings, Math.max(0, S.wageBase - Math.max(0, wages))) * S.ss, medicare = earnings * S.medicare;
  return { earnings: r2(earnings), ss: r2(ss), medicare: r2(medicare), total: r2(ss + medicare), half: r2((ss + medicare) / 2) };
}

/**
 * State income tax for one state, on the whole year's income (the caller weights it by the share earned there).
 * ctx: { agi, fedTaxable, status, dependents, wages, net }
 */
export function stateTax(code, ctx, states) {
  const S = states?.[code];
  if (!S || S.type === 'none') return { tax: 0, taxable: 0, credits: 0 };
  const status = ctx.status, joint = status === 'married_joint';
  const base = S.base === 'federal_taxable' ? ctx.fedTaxable : ctx.agi;
  const std = S.std ? (pick(S.std, status) ?? 0) : 0;
  const ex = S.exemption, people = joint ? 2 : 1;
  const own = ex ? (joint ? (ex.married_joint ?? (ex.single ?? 0) * 2) : (pick(ex, status) ?? 0)) : 0;
  const deps = ex ? (ex.dependent ?? 0) * (ctx.dependents || 0) : 0;
  // some states give a credit per dependent but deduct the personal exemption (dependentKind overrides kind for them)
  const depCredit = ex && (ex.dependentKind || ex.kind) === 'credit';
  const exDeduct = ex ? (ex.kind !== 'credit' ? own : 0) + (depCredit ? 0 : deps) : 0;
  // a state with its own credit rules (California's phase-out) works out the credit amount itself
  const exAmount = S.credits ? S.credits(ctx) : ex ? (ex.kind === 'credit' ? own : 0) + (depCredit ? deps : 0) : 0;
  const taxable = Math.max(0, base - std - exDeduct - (S.adjust ? S.adjust(ctx, people) : 0));
  let tax = progressive(taxable, pick(S.brackets, status) || []);
  // a state whose whole calculation is its own (Connecticut's tables) replaces the result
  if (S.custom) return { tax: S.custom(ctx, progressive), taxable: base, credits: 0 };
  // a different table above some income (Arkansas)
  if (S.altBrackets) { const alt = S.altBrackets(taxable, status, progressive); if (alt != null) tax = alt; }
  if (S.recapture) tax = S.recapture(tax, taxable, status, ctx);
  const credits = exAmount ? Math.min(tax, exAmount * (S.creditPhase ? S.creditPhase(ctx.agi, status) : 1)) : 0;
  tax = Math.max(0, tax - credits);
  tax += S.surtax ? S.surtax(taxable, status, ctx, tax) : 0;
  return { tax, taxable, credits };
}

/**
 * Estimate one return for a year (a joint return covers both spouses).
 * people: [{ net, wages }] one per person on the return (net business income, W-2 wages)
 * status: 'single' | 'married_joint' | 'married_separate' | 'head_of_household'
 * deductions: { sep, ira, hsa, healthIns }
 * children: under 17 (child tax credit); otherDeps: other dependents ($500 credit)
 * studentInterest: interest on student loans this year; donations: cash gifts to charities
 * state: where they lived on Dec 31; split: [{ state, share }] for income by state (part-year); local: a rate (0.01 = 1%) on AGI
 * withheld: income tax withheld from wages; instalments: estimated tax paid toward this year
 */
export function estimateUS({ year, people = [], status = 'single', deductions = {}, children = 0, otherDeps = 0, studentInterest = 0, donations = 0, state = null, split = null, local = 0, withheld = 0, instalments = 0 }) {
  const R = usRatesFor(year);
  const parts = (split && split.length ? split : state ? [{ state, share: 1 }] : []).filter((s) => R.states?.[s.state] || US_STATES[s.state]);
  const shareSum = parts.reduce((a, s) => a + s.share, 0) || 1;
  const P = parts.map((s) => ({ ...s, share: s.share / shareSum }));
  const run = (pp, ded) => computeUS(R, pp, status, ded, children, otherDeps, studentInterest, donations, P, local);
  const E = run(people, deductions);
  const bump = (n) => people.map((p, i) => (i === 0 ? { ...p, net: Math.max(0, p.net) + n } : p));
  // what the next dollar of business income costs, and what the next dollar into a SEP-IRA saves
  const marginal = E.net ? Math.max(0, (run(bump(100), deductions).total - E.total) / 100) : 0;
  const sepSaves = E.net ? Math.max(0, (E.total - run(people, { ...deductions, sep: (deductions.sep || 0) + 100 }).total) / 100) : 0;
  const notes = [];
  if (local) notes.push(`Local income tax at ${Math.round(local * 10000) / 100}% of adjusted gross income, from the rate in Settings. Cities count it in different ways, so check yours.`);
  for (const s of P) { const n = R.states?.[s.state]?.note; if (n) notes.push(n); }
  if (P.length > 1) notes.push('Moved between states: each state\'s tax is worked out on the whole year\'s income and counted for the share earned while living there. Part-year returns work a little differently.');
  return {
    country: 'US', rates: { year: R.year, exact: R.exact }, status,
    net: r2(E.net), wages: r2(E.wages), se: E.se, seTotal: r2(E.seTotal), seHalf: r2(E.seHalf),
    deductions: { sep: r2(E.sep), ira: r2(E.ira), hsa: r2(E.hsa), healthIns: r2(E.healthIns), student: r2(E.student) },
    agi: r2(E.agi), standard: r2(E.standard), charity: r2(E.charity), qbi: r2(E.qbi), taxable: r2(E.taxable),
    incomeTax: r2(E.incomeTax), childCredit: r2(E.childCredit), federal: r2(E.federal), addlMedicare: r2(E.addlMedicare),
    states: E.states.map((x) => ({ ...x, tax: r2(x.tax) })), stateTotal: r2(E.stateTotal), local: r2(E.local), localRate: local,
    total: r2(E.total), withheld: r2(withheld), instalments: r2(instalments), owing: r2(E.total - withheld - instalments),
    marginal: Math.round(marginal * 1000) / 1000, sepSaves: Math.round(sepSaves * 1000) / 1000, notes,
  };
}
function computeUS(R, people, status, ded, children, otherDeps, studentInterest, donations, parts, localRate) {
  const joint = status === 'married_joint';
  const se = people.map((p) => seTax(p.net, p.wages || 0, R));
  const net = people.reduce((a, p) => a + Math.max(0, p.net), 0), wages = people.reduce((a, p) => a + Math.max(0, p.wages || 0), 0);
  const seTotal = se.reduce((a, s) => a + s.total, 0), seHalf = se.reduce((a, s) => a + s.half, 0), seEarnings = se.reduce((a, s) => a + s.earnings, 0);
  // retirement: SEP-IRA / solo 401(k) only from business profit
  const sep = Math.min(ded.sep || 0, Math.max(0, net - seHalf), R.limits.sepMax * people.length);
  // self-employed health insurance: no more than the profit left after half the SE tax and retirement
  const healthIns = Math.min(ded.healthIns || 0, Math.max(0, net - seHalf - sep));
  const ira = Math.min(ded.ira || 0, R.limits.ira * people.length), hsa = Math.max(0, ded.hsa || 0);
  const before = wages + net - seHalf - sep - healthIns - ira - hsa;
  // student loan interest: up to $2,500, phased out by income; none when married filing separately
  const sl = status === 'married_separate' ? null : R.student.phaseout[joint ? 'married_joint' : 'single'];
  const student = !sl ? 0 : Math.min(studentInterest, R.student.max) * (before <= sl[0] ? 1 : before >= sl[1] ? 0 : (sl[1] - before) / (sl[1] - sl[0]));
  const agi = Math.max(0, before - student);
  const standard = R.standard[status] ?? R.standard.single;
  const charity = Math.min(Math.max(0, donations), R.charity[joint ? 'married_joint' : 'single'] || 0);
  const preQbi = Math.max(0, agi - standard - charity);
  // QBI: 20% of business profit (less half the SE tax, retirement and health insurance), phased out above the threshold,
  // never more than 20% of taxable income; at least $400 with $1,000 or more of it
  const Q = R.qbi, qbiBase = Math.max(0, net - seHalf - sep - healthIns);
  const phase = preQbi <= Q.start[status] ? 0 : Math.min(1, (preQbi - Q.start[status]) / Q.range[status]);
  let qbi = Q.rate * qbiBase * (1 - phase);
  if (qbiBase >= Q.minimumQbi) qbi = Math.max(qbi, Q.minimum);
  qbi = Math.min(qbi, Q.rate * preQbi);
  const taxable = Math.max(0, preQbi - qbi);
  const incomeTax = progressive(taxable, R.brackets[status] || R.brackets.single);
  // child tax credit and the credit for other dependents: lowered by $50 per $1,000 (or part) of income over the
  // threshold; what's left after income tax is refundable up to $1,700 a child, limited by earned income
  const C = R.child, full = C.perChild * children + C.other * otherDeps;
  const over = Math.max(0, agi - C.phaseout[joint ? 'married_joint' : 'other']);
  const credit = Math.max(0, full - Math.ceil(over / 1000) * C.per1000);
  const nonRefundable = Math.min(credit, incomeTax);
  const earned = wages + net - seHalf;
  const refundable = Math.min(credit - nonRefundable, C.refundable * children, Math.max(0, earned - C.earnedFloor) * C.earnedRate);
  const childCredit = nonRefundable + refundable;
  const federal = incomeTax - childCredit;
  const addlMedicare = R.addlMedicare.rate * Math.max(0, wages + seEarnings - R.addlMedicare.threshold[status]);
  // federalTax: income tax after credits (no SE tax), for states that let you deduct it (Alabama, Missouri)
  const ctx = { agi, fedTaxable: taxable, federalTax: Math.max(0, federal), status, dependents: children + otherDeps, children, otherDeps, wages, net, seHalf, sep, healthIns };
  const states = parts.map((s) => { const t = stateTax(s.state, ctx, R.states); return { state: s.state, share: s.share, tax: t.tax * s.share }; });
  const stateTotal = states.reduce((a, x) => a + x.tax, 0);
  const local = Math.max(0, localRate || 0) * agi;
  const total = federal + seTotal + addlMedicare + stateTotal + local;
  return { net, wages, se, seTotal, seHalf, sep, ira, hsa, healthIns, student, agi, standard, charity, qbi, taxable, incomeTax, childCredit, federal, addlMedicare, states, stateTotal, local, total };
}

// ---------- the household's settings ----------
/** One person's US filing settings: { status, spouse, children, otherDeps, local } (local as a rate, 0.01 = 1%). */
export function usFiler(data, person) {
  const all = data.settings?.usTax || {};
  const mine = all[person] || {};
  // a spouse who picked "jointly with" this person makes it a joint return even if this person hasn't set it
  const partner = mine.status === 'married_joint' && mine.spouse != null ? +mine.spouse
    : Object.entries(all).find(([id, s]) => s?.status === 'married_joint' && +s.spouse === person)?.[0];
  const spouse = partner != null && (data.users || []).some((u) => u.id === +partner) && +partner !== person ? +partner : null;
  const status = spouse != null ? 'married_joint' : mine.status === 'married_joint' ? 'married_joint' : (mine.status || 'single');
  const theirs = spouse != null ? all[spouse] || {} : {};
  return {
    status, spouse,
    children: Math.max(0, +(mine.children ?? theirs.children ?? 0) || 0), otherDeps: Math.max(0, +(mine.otherDeps ?? theirs.otherDeps ?? 0) || 0),
    local: Math.max(0, Math.min(0.2, (+(mine.local ?? theirs.local ?? 0) || 0))),
  };
}

// Until this much of the year has passed, a few early payments say little about the year (as for Canada).
export const EARLY = 0.25;

/**
 * One person's tax picture for a year (with their spouse's numbers when they file jointly). Returns null when nobody
 * on the return has business income that year. Same shape as the Canadian taxPlan where the screens share it.
 */
export function usTaxPlan(data, { person, year, asOf }) {
  const F = usFiler(data, person);
  const who = F.spouse != null ? [person, F.spouse] : [person];
  const base = { transactions: data.transactions, receipts: data.receipts || [], categories: data.categories, documents: data.documents || [], year, entities: data.entities || [], shares: data.shares || [], assets: data.assets || [], country: 'US' };
  const f = yearFraction(asOf, year);
  const today = asOf && asOf > `${year}-12-31` ? `${year}-12-31` : asOf || `${year}-12-31`;
  const each = who.map((id) => {
    const biz = (data.entities || []).filter((e) => e.owner === id).map((e) => taxSummary({ ...base, entity: e.id })).filter((S) => S.income);
    const rows = biz.flatMap((S) => S.incomeRows);
    const P = personalTax({ items: data.taxItems || [], transactions: data.transactions, year, person: id, incomeRows: rows });
    const gross = biz.reduce((a, S) => a + S.income, 0), net = biz.reduce((a, S) => a + S.netIncome, 0);
    const running = biz.reduce((a, S) => a + S.income - S.expenses - S.homeAllowed, 0);
    const loans = (data.loans || []).filter((l) => l.student && l.owner === id && l.rate > 0)
      .map((l) => ({ id: l.id, name: l.name, ...interestPaidIn(l, data.transactions, year, today) })).filter((l) => l.expected > 0);
    return { id, biz, rows, P, gross, net, projNet: net + running * (1 / f - 1), projGross: gross / f, loans };
  });
  const me = each[0];
  if (!each.some((x) => x.biz.length)) return null;
  const by = (k) => each.reduce((a, x) => a + (x.P.by[k] || 0), 0);
  const home = me.P.provinceDec31 && US_STATES[me.P.provinceDec31] ? me.P.provinceDec31 : (data.users || []).find((u) => u.id === person)?.province;
  const state = US_STATES[home] ? home : null;
  const split = me.P.split.map((s) => ({ state: s.province === '?' || !US_STATES[s.province] ? state : s.province, share: s.income })).filter((s) => s.state);
  const studentLoans = each.flatMap((x) => x.loans);
  const studentInterest = studentLoans.reduce((a, l) => a + l.expected, 0);
  const docs = (data.documents || []).filter((d) => d.kind === 'donation' && (d.date || '').startsWith(String(year)) && (d.person == null || who.includes(d.person)));
  const E = estimateUS({
    year, status: F.status, children: F.children, otherDeps: F.otherDeps, local: F.local, state, split,
    people: each.map((x) => ({ net: x.projNet, wages: x.P.by.us_wages || 0 })),
    deductions: { sep: by('sep'), ira: by('ira'), hsa: by('hsa'), healthIns: by('health_ins') },
    studentInterest, donations: docs.reduce((a, d) => a + (d.amount || 0), 0),
    withheld: by('us_withheld'), instalments: by('instalment'),
  });
  // set aside: what isn't covered by tax withheld from wages, as a share of the business money coming in
  const projGross = each.reduce((a, x) => a + x.projGross, 0), gross = each.reduce((a, x) => a + x.gross, 0);
  let rate = projGross > 0 ? Math.round((Math.max(0, E.total - E.withheld) / projGross) * 1000) / 1000 : 0;
  let rateFrom = null;
  if (f < EARLY) {
    const prev = usTaxPlan(data, { person, year: year - 1, asOf });
    if (prev && prev.rate > 0) { rate = prev.rate; rateFrom = year - 1; }
  }
  // income figures are this person's own (so adding up everyone's plans doesn't count a joint return twice); the rate
  // and the estimate are the whole return's
  const byMonth = new Map();
  for (const t of me.rows) byMonth.set(t.date.slice(0, 7), (byMonth.get(t.date.slice(0, 7)) || 0) + t.amount);
  return {
    country: 'US', year, person, spouse: F.spouse, filer: F, estimate: E, rate, rateFrom, projected: f < 1, asOf: f < 1 ? asOf : null,
    gross: r2(me.gross), net: r2(me.net), projGross: r2(me.projGross), projNet: r2(me.projNet), ownTax: r2(rate * me.projGross),
    joint: F.spouse != null ? { gross: r2(gross), projGross: r2(projGross), net: r2(each.reduce((a, x) => a + x.net, 0)), projNet: r2(each.reduce((a, x) => a + x.projNet, 0)) } : null,
    setAsideSoFar: r2(me.gross * rate), byMonth, personal: me.P, people: each.map((x) => ({ id: x.id, gross: r2(x.gross), net: r2(x.net), personal: x.P })), studentLoans,
    missingTuition: false, tuitionStale: false,
  };
}

/** The federal and state forms for the year, with a line on each (the US version of finance.js formsFor). */
export function usFormsFor({ state, status, hasBusiness, hasCapital, hasHome, hasHealthIns, hasChildren, hasDonations, year }) {
  const f = [['Form 1040', `U.S. Individual Income Tax Return${status === 'married_joint' ? ', one return for both of you' : ''}`]];
  if (hasBusiness) {
    f.push(['Schedule C', 'Profit or Loss From Business: one for each business' + (hasHome ? ', home office on line 30' : '') + (hasCapital ? ', equipment on line 13' : '')]);
    f.push(['Schedule SE', 'Self-employment tax (Social Security and Medicare, both halves)']);
    f.push(['Schedule 1', 'Business profit (line 3), and the deductions for half the SE tax, retirement plans and health insurance']);
    f.push(['Form 8995', 'Qualified business income deduction (20% of business profit)']);
    if (hasCapital) f.push(['Form 4562', 'Depreciation and section 179: equipment written off in the year it was first used']);
    if (hasHome) f.push(['Form 8829', 'Expenses for business use of your home (or the simplified $5 a square foot method, up to 300)']);
    if (hasHealthIns) f.push(['Form 7206', 'Self-employed health insurance deduction']);
    f.push(['Form 1040-ES', `Estimated tax: payments due Apr 15, Jun 15, Sep 15 and Jan 15 for ${year}`]);
  }
  if (hasChildren) f.push(['Schedule 8812', 'Child tax credit and credit for other dependents']);
  if (hasDonations && year >= 2026) f.push(['Schedule 1-A', 'Cash gifts to charity: up to $1,000 ($2,000 joint) without itemizing, from 2026']);
  const S = state ? usRatesFor(year).states?.[state] : null;
  if (S && S.type !== 'none') f.push([S.form || `${US_STATES[state]} return`, `${US_STATES[state]} resident income tax return${S.type === 'flat' ? ' (one flat rate)' : ''}`]);
  const notes = [];
  if (!state) notes.push('Set your state in Settings to see the state return.');
  else if (S?.type === 'none') notes.push(`${US_STATES[state]} has no state income tax on wages or business profit, so there's no state income tax return.`);
  if (S?.business) notes.push(S.business);
  if (hasBusiness) notes.push('Sales tax: if what you sell is taxable where your customers are, register with the state and collect it; services often aren\'t taxed. Sales tax you pay on business purchases is part of their cost.');
  return { forms: f, notes };
}
