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
// Left out on purpose (an estimate): the premium tax credit, state itemized deductions (states use their own standard
// deduction here), the mortgage insurance premium phase-out, IRA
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
    // capital gains rates, EITC: Rev. Proc. 2025-32. Saver's credit: Notice 2025-67. SALT cap ($40,400, phased down by
    // 30% over $505,000, never below $10,000; half each for married filing separately), the senior deduction, the 2/37
    // limit on itemizing, the 0.5% charity floor and the child care credit: the One Big Beautiful Bill Act.
    // NIIT, the 7.5% medical floor, the $3,000 loss limit and the education credits: the Code (not indexed).
    capGains: { zero: { single: 49450, married_joint: 98900, married_separate: 49450, head_of_household: 66200 }, fifteen: { single: 545500, married_joint: 613700, married_separate: 306850, head_of_household: 579600 }, lossLimit: 3000 },
    niit: { rate: 0.038, threshold: { single: 200000, married_joint: 250000, married_separate: 125000, head_of_household: 200000 } },
    salt: { cap: 40400, from: 505000, rate: 0.30, floor: 10000 },
    itemized: { medical: 0.075, charityFloor: 0.005, charityMax: 0.60, topRateCut: 2 / 37 },
    senior: { amount: 6000, rate: 0.06, from: { married_joint: 150000, other: 75000 }, extraStd: { married: 1650, other: 2050 } },
    care: {
      limit: [3000, 6000],
      rate: (agi, joint) => {
        let pct = Math.max(35, 50 - Math.ceil(Math.max(0, agi - 15000) / 2000));
        const from = joint ? 150000 : 75000, step = joint ? 4000 : 2000;
        if (agi > from) pct = Math.max(20, pct - Math.ceil((agi - from) / step));
        return pct / 100;
      },
    },
    education: { aotcMax: 2500, aotcRefundable: 0.4, llcRate: 0.2, llcMax: 10000, phaseout: { single: [80000, 90000], married_joint: [160000, 180000] } },
    savers: { max: 2000, limits: { single: [24250, 26250, 40250], head_of_household: [36375, 39375, 60375], married_joint: [48500, 52500, 80500], married_separate: [24250, 26250, 40250] } },
    eitc: {
      investLimit: 12200,
      table: [
        { rate: 0.0765, max: 664, phaseRate: 0.0765, from: 10860, fromJoint: 18140 },
        { rate: 0.34, max: 4427, phaseRate: 0.1598, from: 23890, fromJoint: 31160 },
        { rate: 0.40, max: 7316, phaseRate: 0.2106, from: 23890, fromJoint: 31160 },
        { rate: 0.45, max: 8231, phaseRate: 0.2106, from: 23890, fromJoint: 31160 },
      ],
    },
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
export function estimateUS({ year, people = [], status = 'single', deductions = {}, children = 0, otherDeps = 0, studentInterest = 0, donations = 0, state = null, split = null, local = 0, withheld = 0, instalments = 0, extra = {} }) {
  const R = usRatesFor(year);
  const parts = (split && split.length ? split : state ? [{ state, share: 1 }] : []).filter((s) => R.states?.[s.state] || US_STATES[s.state]);
  const shareSum = parts.reduce((a, s) => a + s.share, 0) || 1;
  const P = parts.map((s) => ({ ...s, share: s.share / shareSum }));
  const run = (pp, ded) => computeUS(R, pp, status, ded, children, otherDeps, studentInterest, donations, P, local, extra);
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
    interest: r2(E.interest), dividends: r2(E.dividends), qualified: r2(E.qualified), capital: r2(E.capital), otherIncome: r2(E.otherIncome),
    agi: r2(E.agi), standard: r2(E.standard), itemizing: E.itemizing, deduction: r2(E.deduction),
    itemized: Object.fromEntries(Object.entries(E.itemized).map(([k, v]) => [k, r2(v)])), senior: r2(E.senior),
    charity: r2(E.charity), qbi: r2(E.qbi), taxable: r2(E.taxable), gainsTax: r2(E.gainsTax),
    incomeTax: r2(E.incomeTax), credits: Object.fromEntries(Object.entries(E.credits).map(([k, v]) => [k, r2(v)])),
    childCredit: r2(E.childCredit), federal: r2(E.federal), addlMedicare: r2(E.addlMedicare), niit: r2(E.niit),
    states: E.states.map((x) => ({ ...x, tax: r2(x.tax) })), stateTotal: r2(E.stateTotal), local: r2(E.local), localRate: local,
    total: r2(E.total), withheld: r2(withheld), instalments: r2(instalments), owing: r2(E.total - withheld - instalments),
    marginal: Math.round(marginal * 1000) / 1000, sepSaves: Math.round(sepSaves * 1000) / 1000, notes,
  };
}
function computeUS(R, people, status, ded, children, otherDeps, studentInterest, donations, parts, localRate, x = {}) {
  const joint = status === 'married_joint', sepRet = status === 'married_separate';
  const se = people.map((p) => seTax(p.net, p.wages || 0, R));
  const net = people.reduce((a, p) => a + Math.max(0, p.net), 0), wages = people.reduce((a, p) => a + Math.max(0, p.wages || 0), 0);
  const seTotal = se.reduce((a, s) => a + s.total, 0), seHalf = se.reduce((a, s) => a + s.half, 0), seEarnings = se.reduce((a, s) => a + s.earnings, 0);
  // retirement: SEP-IRA / solo 401(k) only from business profit
  const sep = Math.min(ded.sep || 0, Math.max(0, net - seHalf), R.limits.sepMax * people.length);
  // self-employed health insurance: no more than the profit left after half the SE tax and retirement
  const healthIns = Math.min(ded.healthIns || 0, Math.max(0, net - seHalf - sep));
  const ira = Math.min(ded.ira || 0, R.limits.ira * people.length), hsa = Math.max(0, ded.hsa || 0);

  // investment and other income. Capital gains: short and long term net against each other; a net loss comes off
  // other income up to $3,000 ($1,500 married filing separately). Long-term gains and qualified dividends get the
  // 0% / 15% / 20% rates.
  const interest = Math.max(0, x.interest || 0), dividends = Math.max(0, x.dividends || 0);
  const qualified = Math.min(dividends, Math.max(0, x.qualified || 0));
  const st = x.gainShort || 0, lt = x.gainLong || 0, capNet = st + lt;
  const capital = capNet >= 0 ? capNet : Math.max(capNet, -(sepRet ? R.capGains.lossLimit / 2 : R.capGains.lossLimit));
  const prefGain = capNet > 0 ? Math.max(0, Math.min(lt, capNet)) : 0;
  const otherIncome = x.otherIncome || 0;
  const investment = interest + dividends + capital;

  const before = wages + net + investment + otherIncome - seHalf - sep - healthIns - ira - hsa;
  // student loan interest: up to $2,500, phased out by income; none when married filing separately
  const sl = sepRet ? null : R.student.phaseout[joint ? 'married_joint' : 'single'];
  const student = !sl ? 0 : Math.min(studentInterest, R.student.max) * (before <= sl[0] ? 1 : before >= sl[1] ? 0 : (sl[1] - before) / (sl[1] - sl[0]));
  const agi = Math.max(0, before - student);

  // 65 or older: a larger standard deduction, and the senior deduction (2025 to 2028) whether or not you itemize
  const seniors = Math.min(people.length === 1 && joint ? 2 : people.length, Math.max(0, x.seniors || 0));
  const Sn = R.senior;
  const senior = sepRet ? 0 : Math.max(0, Sn.amount * seniors - Sn.rate * Math.max(0, agi - Sn.from[joint ? 'married_joint' : 'other']));
  const standard = (R.standard[status] ?? R.standard.single) + seniors * Sn.extraStd[joint || sepRet ? 'married' : 'other'];

  // itemized deductions: state and local taxes (capped), mortgage interest, medical costs over 7.5% of AGI, gifts to
  // charity over 0.5% of AGI. stateLocal is this year's state and local income tax (from a first pass).
  const I = R.itemized, Sl = R.salt;
  const saltCap = Math.max(sepRet ? Sl.floor / 2 : Sl.floor, (sepRet ? Sl.cap / 2 : Sl.cap) - Sl.rate * Math.max(0, agi - (sepRet ? Sl.from / 2 : Sl.from)));
  const itemize = (stateLocal) => {
    const salt = Math.min(saltCap, Math.max(0, stateLocal) + Math.max(0, x.propertyTax || 0));
    const medical = Math.max(0, (x.medical || 0) - I.medical * agi);
    const gifts = Math.min(I.charityMax * agi, Math.max(0, Math.max(0, donations) - I.charityFloor * agi));
    const mortgage = Math.max(0, x.mortgage || 0);
    return { salt, medical, gifts, mortgage, total: salt + medical + gifts + mortgage };
  };

  // QBI: 20% of business profit (less half the SE tax, retirement and health insurance), phased out above the threshold,
  // never more than 20% of taxable income less capital gains; at least $400 with $1,000 or more of it
  const Q = R.qbi, qbiBase = Math.max(0, net - seHalf - sep - healthIns);
  const brackets = R.brackets[status] || R.brackets.single;
  const topFrom = brackets.at(-2).upTo;   // where the 37% bracket starts
  const federalFor = (itemized) => {
    const useItemized = itemized && itemized.total > standard;
    // the 37% bracket only gets 35 cents of benefit per dollar itemized: less 2/37 of the smaller of the itemized
    // total and how far taxable income (before them) reaches into the 37% bracket
    let itemAllowed = useItemized ? itemized.total : 0;
    // (taxable income plus the itemized deductions is AGI less the senior and QBI deductions; QBI is left out here,
    // which can only make the cut slightly larger)
    if (useItemized) itemAllowed -= I.topRateCut * Math.min(itemAllowed, Math.max(0, agi - senior - topFrom));
    const charity = useItemized ? 0 : Math.min(Math.max(0, donations), R.charity[joint ? 'married_joint' : 'single'] || 0);
    const deduction = useItemized ? itemAllowed : standard;
    const preQbi = Math.max(0, agi - deduction - charity - senior);
    const phase = preQbi <= Q.start[status] ? 0 : Math.min(1, (preQbi - Q.start[status]) / Q.range[status]);
    let qbi = Q.rate * qbiBase * (1 - phase);
    if (qbiBase >= Q.minimumQbi) qbi = Math.max(qbi, Q.minimum);
    qbi = Math.min(qbi, Q.rate * Math.max(0, preQbi - prefGain - qualified));
    const taxable = Math.max(0, preQbi - qbi);
    // long-term gains and qualified dividends sit on top of ordinary income and get their own rates
    const pref = Math.min(taxable, prefGain + qualified), ordinary = taxable - pref;
    const C = R.capGains, z = C.zero[status] ?? C.zero.single, f = C.fifteen[status] ?? C.fifteen.single;
    const at0 = Math.min(pref, Math.max(0, z - ordinary)), at15 = Math.min(pref - at0, Math.max(0, f - ordinary - at0));
    const gainsTax = 0.15 * at15 + 0.20 * (pref - at0 - at15);
    const incomeTax = progressive(ordinary, brackets) + gainsTax;
    return { useItemized, deduction, charity, qbi, taxable, gainsTax, incomeTax, itemized };
  };

  // first pass with the standard deduction gives this year's state tax, which itemizing needs
  const ctxOf = (F, fed) => ({ agi, fedTaxable: F.taxable, federalTax: Math.max(0, fed), status, dependents: children + otherDeps, children, otherDeps, wages, net, seHalf, sep, healthIns });
  const statesFor = (ctx) => parts.map((s) => { const t = stateTax(s.state, ctx, R.states); return { state: s.state, share: s.share, tax: t.tax * s.share }; });
  const local = Math.max(0, localRate || 0) * agi;
  const F0 = federalFor(null);
  const state0 = statesFor(ctxOf(F0, F0.incomeTax)).reduce((a, s) => a + s.tax, 0);
  const itemized = itemize(state0 + local);
  const F = federalFor(itemized);

  // credits. Earned income: wages plus self-employment profit less half the SE tax, for each person.
  const earnedEach = people.map((p, i) => Math.max(0, p.wages || 0) + Math.max(0, p.net) - se[i].half);
  const earned = earnedEach.reduce((a, b) => a + b, 0);
  // child and dependent care: a share of up to $3,000 of costs ($6,000 for two or more), no more than the lower
  // earner's earned income on a joint return
  const Cc = R.care, careKids = Math.min(2, Math.max(x.childcare > 0 ? 1 : 0, children));
  const careLimit = Math.min(careKids >= 2 ? Cc.limit[1] : careKids ? Cc.limit[0] : 0, joint && earnedEach.length > 1 ? Math.min(...earnedEach) : earned);
  const carePct = sepRet ? 0 : Cc.rate(agi, joint);
  const care = Math.min(Math.max(0, x.childcare || 0), careLimit) * carePct;
  // education: the American Opportunity credit for each student in their first four years of college (40%
  // refundable), and the Lifetime Learning credit on other tuition; both phase out by income
  const Ed = R.education, edRange = Ed.phaseout[joint ? 'married_joint' : 'single'];
  const edKeep = sepRet ? 0 : agi <= edRange[0] ? 1 : agi >= edRange[1] ? 0 : (edRange[1] - agi) / (edRange[1] - edRange[0]);
  const aotcFull = (x.aotc || []).reduce((a, c) => a + Math.min(Ed.aotcMax, Math.min(c, 2000) + 0.25 * Math.max(0, Math.min(c, 4000) - 2000)), 0) * edKeep;
  const llc = Ed.llcRate * Math.min(Ed.llcMax, Math.max(0, x.llc || 0)) * edKeep;
  // retirement savings contributions credit: on IRA contributions, up to $2,000 a person
  const Sv = R.savers, svT = Sv.limits[status] || Sv.limits.single;
  const svPct = agi <= svT[0] ? 0.5 : agi <= svT[1] ? 0.2 : agi <= svT[2] ? 0.1 : 0;
  const savers = svPct * Math.min(ira, Sv.max * people.length);
  // child tax credit and the credit for other dependents: lowered by $50 per $1,000 (or part) of income over the
  // threshold; what's left after income tax is refundable up to $1,700 a child, limited by earned income
  const C = R.child, full = C.perChild * children + C.other * otherDeps;
  const over = Math.max(0, agi - C.phaseout[joint ? 'married_joint' : 'other']);
  const ctc = Math.max(0, full - Math.ceil(over / 1000) * C.per1000);
  // non-refundable credits can only bring income tax down to zero
  let room = F.incomeTax;
  const take = (v) => { const t = Math.min(room, Math.max(0, v)); room -= t; return t; };
  const careUsed = take(care), edUsed = take(aotcFull * (1 - Ed.aotcRefundable) + llc), saversUsed = take(savers), ctcUsed = take(ctc);
  const aotcRefund = aotcFull * Ed.aotcRefundable;
  const ctcRefund = Math.min(ctc - ctcUsed, C.refundable * children, Math.max(0, earned - C.earnedFloor) * C.earnedRate);
  // earned income credit: none with too much investment income
  const E = R.eitc, row = E.table[Math.min(3, children)], invest = interest + dividends + Math.max(0, capNet);
  const eicBase = Math.min(row.rate * earned, row.max);
  const eicFrom = joint ? row.fromJoint : row.from;
  const eitc = sepRet || invest > E.investLimit ? 0 : Math.max(0, eicBase - row.phaseRate * Math.max(0, Math.max(agi, earned) - eicFrom));
  const credits = { care: careUsed, education: edUsed + aotcRefund, savers: saversUsed, child: ctcUsed + ctcRefund, eitc };
  const childCredit = credits.child;
  const federal = F.incomeTax - careUsed - edUsed - saversUsed - ctcUsed - ctcRefund - aotcRefund - eitc;
  const addlMedicare = R.addlMedicare.rate * Math.max(0, wages + seEarnings - R.addlMedicare.threshold[status]);
  // the 3.8% net investment income tax on interest, dividends and gains above the income threshold
  const niit = R.niit.rate * Math.min(invest, Math.max(0, agi - R.niit.threshold[status]));
  // federalTax: income tax after credits (no SE tax), for states that let you deduct it (Alabama, Missouri)
  const states = statesFor(ctxOf(F, F.incomeTax - careUsed - edUsed - saversUsed - ctcUsed));
  const stateTotal = states.reduce((a, s) => a + s.tax, 0);
  const total = federal + seTotal + addlMedicare + niit + stateTotal + local;
  return {
    net, wages, se, seTotal, seHalf, sep, ira, hsa, healthIns, student, interest, dividends, qualified, capital, otherIncome, agi,
    standard, itemized: F.itemized, itemizing: F.useItemized, deduction: F.deduction, charity: F.charity, senior, qbi: F.qbi, taxable: F.taxable,
    gainsTax: F.gainsTax, incomeTax: F.incomeTax, credits, childCredit, federal, addlMedicare, niit, states, stateTotal, local, total,
  };
}

// ---------- the household's settings ----------
/**
 * Last year's figure for a return from items that may come from both spouses: each person's items add up; when both
 * spouses entered the same total it's the same joint return, counted once; different totals (separate returns last
 * year) add up.
 */
export function returnTotal(items, amt, priorJoint = false) {
  const parts = returnParts(items, amt, priorJoint);
  return parts.same ? parts.joint : parts.people.reduce((a, x) => a + x.total, 0) + parts.nobody;
}
/** The pieces behind returnTotal: each person's total, the nobody-attached total, and whether it's one joint figure. */
export function returnParts(items, amt, priorJoint = false) {
  const ids = [...new Set(items.filter((i) => i.person != null).map((i) => i.person))];
  const people = ids.map((id) => ({ person: id, total: items.filter((i) => i.person === id).reduce((a, i) => a + amt(i), 0) }));
  const nobody = items.filter((i) => i.person == null).reduce((a, i) => a + amt(i), 0);
  // last year was one joint return ("Last year was a joint return too" in Settings): whoever entered it, it's one
  // figure, so the largest entry counts. Otherwise separate returns add up.
  const figures = [...people.map((x) => x.total), ...(nobody ? [nobody] : [])];
  const same = priorJoint && figures.length > 1;
  return { people, nobody, same, joint: same ? Math.max(...figures) : null };
}

/** The state on someone's return on Dec 31: theirs (from a move, then Settings), or on a joint return their spouse's. */
export const usStateFor = (data, person, year) => usResidence(data, person, year).state;

/**
 * Where a return lived: { state (Dec 31), moved, split }. One answer for both spouses on a joint return: the moves
 * either of them (or nobody in particular) recorded, then Settings, the lower id first. incomeRows ({ date, amount })
 * are the return's business income, split by where they lived when it came in.
 */
export function usResidence(data, person, year, incomeRows = []) {
  const F = usFiler(data, person);
  const who = F.spouse != null ? [Math.min(person, F.spouse), Math.max(person, F.spouse)] : [person];
  // records that don't change the state (a starting record, or the same move entered by both spouses) aren't moves
  const all = (data.taxItems || []).filter((i) => i.kind === 'residence' && i.date && (i.person == null || who.includes(i.person)) && US_STATES[i.province]).sort((a, b) => a.date.localeCompare(b.date));
  const items = all.filter((i, k) => k === 0 || i.province !== all.slice(0, k).filter((x) => x.province).at(-1).province);
  const R = personalTax({ items, transactions: data.transactions || [], year, person: null, incomeRows });
  let state = R.provinceDec31 && US_STATES[R.provinceDec31] ? R.provinceDec31 : null;
  if (!state) for (const id of who) { const c = (data.users || []).find((u) => u.id === id)?.province; if (c && US_STATES[c]) { state = c; break; } }
  // a move: from one state to another, or to a state on a day after Jan 1 when nothing earlier was recorded
  const m = R.moved;
  const moved = m && m.date > `${year}-01-01` && (!m.from || m.from !== m.to) ? m : null;
  // moved, with no record of where they lived before: that income is still counted for the Dec 31 state below, and
  // unknownBefore says how much, so the screens can ask for the earlier state
  const unknownBefore = moved ? R.split.filter((s) => s.province === '?').reduce((a, s) => a + s.income, 0) : 0;
  // income by state, with income before any record counted for the Dec 31 state, one entry a state
  const byState = new Map();
  for (const s of R.split) { const k = s.province === '?' || !US_STATES[s.province] ? state : s.province; if (k) byState.set(k, (byState.get(k) || 0) + s.income); }
  // every state lived in during the year: the one in effect on Jan 1, then each move in the year
  const atStart = items.filter((i) => i.date <= `${year}-01-01`).at(-1)?.province;
  const states = [...new Set([atStart, ...items.filter((i) => i.date > `${year}-01-01` && i.date <= `${year}-12-31`).map((i) => i.province)].filter(Boolean))];
  // each state with the date they started living there in the year (null: from Jan 1)
  const livedIn = [...(atStart ? [{ state: atStart, from: null }] : []), ...items.filter((i) => i.date > `${year}-01-01` && i.date <= `${year}-12-31`).map((i) => ({ state: i.province, from: i.date }))];
  return { state, moved, unknownBefore, states, livedIn, split: [...byState].map(([province, income]) => ({ province, income })) };
}

/** One person's US filing settings: { status, spouse, children, otherDeps, local } (local as a rate, 0.01 = 1%). */
export function usFiler(data, person) {
  const all = data.settings?.usTax || {};
  const mine = all[person] || {};
  // a joint return with someone in this budget counts once both people have picked each other
  const t = mine.status === 'married_joint' && mine.spouse != null ? all[mine.spouse] : null;
  const partner = t && t.status === 'married_joint' && +t.spouse === person ? +mine.spouse : null;
  const spouse = partner != null && (data.users || []).some((u) => u.id === +partner) && +partner !== person ? +partner : null;
  // picked someone in the budget who hasn't picked back yet: estimate as married filing separately until they do
  // (joint rates on one person's income would set too little aside)
  const pending = spouse == null && mine.status === 'married_joint' && mine.spouse != null && (data.users || []).some((u) => u.id === +mine.spouse) ? +mine.spouse : null;
  const status = spouse != null ? 'married_joint' : pending != null ? 'married_separate' : mine.status === 'married_joint' ? 'married_joint' : (mine.status || 'single');
  const theirs = spouse != null ? all[spouse] || {} : {};
  return {
    status, spouse, pending,
    // earlier years that were one joint return too (both spouses' figures for them are one figure)
    jointYears: spouse != null ? [...new Set([...(mine.jointYears || []), ...(theirs.jointYears || [])].map(Number))] : [],
    children: Math.max(0, +(mine.children ?? theirs.children ?? 0) || 0), otherDeps: Math.max(0, +(mine.otherDeps ?? theirs.otherDeps ?? 0) || 0),
    local: Math.max(0, Math.min(0.2, (+(mine.local ?? theirs.local ?? 0) || 0))),
    // people on the return who are 65 or older: each person's own box, or "spouse is 65 or older" for a spouse who
    // isn't in this budget
    seniors: (mine.senior ? 1 : 0) + (spouse != null ? (theirs.senior ? 1 : 0) : status === 'married_joint' && mine.spouseSenior ? 1 : 0),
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
  const each = who.map((id, n) => {
    const biz = (data.entities || []).filter((e) => e.owner === id).map((e) => taxSummary({ ...base, entity: e.id })).filter((S) => S.income);
    const rows = biz.flatMap((S) => S.incomeRows);
    // items with nobody attached count once for the return (with the first person), not once per spouse
    const P = personalTax({ items: (data.taxItems || []).filter((i) => n === 0 || i.person != null), transactions: data.transactions, year, person: id, incomeRows: rows });
    const gross = biz.reduce((a, S) => a + S.income, 0), net = biz.reduce((a, S) => a + S.netIncome, 0);
    const running = biz.reduce((a, S) => a + S.income - S.expenses - S.homeAllowed, 0);
    const loans = (data.loans || []).filter((l) => l.student && l.owner === id && l.rate > 0)
      .map((l) => ({ id: l.id, name: l.name, ...interestPaidIn(l, data.transactions, year, today) })).filter((l) => l.expected > 0);
    return { id, biz, rows, P, gross, net, projNet: net + running * (1 / f - 1), projGross: gross / f, loans };
  });
  const me = each[0];
  if (!each.some((x) => x.biz.length)) return null;
  const by = (k) => each.reduce((a, x) => a + (x.P.by[k] || 0), 0);
  const R = usResidence(data, person, year, each.flatMap((x) => x.rows));
  const state = R.state;
  const split = R.split.map((s) => ({ state: s.province === '?' || !US_STATES[s.province] ? state : s.province, share: s.income })).filter((s) => s.state);
  const studentLoans = each.flatMap((x) => x.loans);
  const studentInterest = studentLoans.reduce((a, l) => a + l.expected, 0);
  const docs = (data.documents || []).filter((d) => d.kind === 'donation' && (d.date || '').startsWith(String(year)) && (d.person == null || who.includes(d.person)));
  const E = estimateUS({
    year, status: F.status, children: F.children, otherDeps: F.otherDeps, local: F.local, state, split,
    people: each.map((x) => ({ net: x.projNet, wages: x.P.by.us_wages || 0 })),
    deductions: { sep: by('sep'), ira: by('ira'), hsa: by('hsa'), healthIns: by('health_ins') },
    studentInterest, donations: docs.reduce((a, d) => a + (d.amount || 0), 0) + by('us_charity'),
    withheld: by('us_withheld'), instalments: by('us_instalment'),
    extra: {
      interest: by('us_interest'), dividends: by('us_dividends'), qualified: by('us_qualified'), gainLong: by('us_gain_long'), gainShort: by('us_gain_short'),
      otherIncome: by('us_other_income'), mortgage: by('us_mortgage'), propertyTax: by('us_property_tax'), medical: by('us_medical'),
      childcare: by('us_childcare'), llc: by('us_llc'), seniors: F.seniors,
      // one item per student
      aotc: (data.taxItems || []).filter((i) => i.kind === 'us_aotc' && i.year === year && (i.person == null || who.includes(i.person))).map((i) => i.amount ?? data.transactions.find((t) => t.id === i.tx_id)?.amount ?? 0),
    },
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
export function usFormsFor({ state, status, hasBusiness, hasCapital, hasHome, hasHealthIns, hasChildren, hasDonations, year, by = {}, estimate = null, states = null }) {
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
  if (by.us_interest || by.us_dividends) f.push(['Schedule B', 'Interest and ordinary dividends (needed when either is over $1,500)']);
  if (by.us_gain_long || by.us_gain_short) f.push(['Schedule D and Form 8949', 'Capital gains and losses: each sale, with what you paid']);
  if (estimate?.itemizing) f.push(['Schedule A', 'Itemized deductions: state and local taxes, mortgage interest, medical costs, charity']);
  if (hasChildren) f.push(['Schedule 8812', 'Child tax credit and credit for other dependents']);
  if (by.us_childcare) f.push(['Form 2441', 'Child and dependent care expenses (with each care provider\'s tax ID)']);
  if (by.us_aotc || by.us_llc) f.push(['Form 8863', 'Education credits (American Opportunity and Lifetime Learning), from each Form 1098-T']);
  if (estimate?.credits?.savers) f.push(['Form 8880', 'Credit for qualified retirement savings contributions']);
  if (estimate?.credits?.eitc) f.push(['Schedule EIC', `Earned income credit${hasChildren ? ', with details for each qualifying child' : ''}`]);
  if (estimate?.niit) f.push(['Form 8960', 'Net investment income tax (3.8%)']);
  if (year >= 2026 && ((hasDonations && !estimate?.itemizing) || estimate?.senior)) f.push(['Schedule 1-A', [hasDonations && !estimate?.itemizing ? 'cash gifts to charity: up to $1,000 ($2,000 joint) without itemizing' : '', estimate?.senior ? 'the $6,000 deduction for 65 or older' : ''].filter(Boolean).join('; ').replace(/^./, (c) => c.toUpperCase())]);
  const S = state ? usRatesFor(year).states?.[state] : null;
  // moved between states: a part-year return for each state that has an income tax
  if (states && states.length > 1) {
    // (most states have a separate part-year form, so it's named generically rather than with the resident form)
    for (const c of states) { const T = usRatesFor(year).states?.[c]; if (T && T.type !== 'none') f.push([`${US_STATES[c]} part-year return`, `For income earned while living in ${US_STATES[c]}: ${US_STATES[c]}'s part-year resident form, which is often not the resident one`]); }
  } else if (S && S.type !== 'none') f.push([S.form || `${US_STATES[state]} return`, `${US_STATES[state]} resident income tax return${S.type === 'flat' ? ' (one flat rate)' : ''}`]);
  const notes = [];
  const lived = states && states.length > 1 ? states : state ? [state] : [];
  if (!state) notes.push('Set your state in Settings to see the state return.');
  for (const c of lived) {
    const T = usRatesFor(year).states?.[c];
    if (T?.type === 'none') notes.push(lived.length > 1 ? `${US_STATES[c]} has no state income tax on wages or business profit, so there's no return for the time you lived there.` : `${US_STATES[c]} has no state income tax on wages or business profit, so there's no state income tax return.`);
    if (T?.business) notes.push(T.business);
  }
  if (hasBusiness) notes.push('Sales tax: if what you sell is taxable where your customers are, register with the state and collect it; services often aren\'t taxed. Sales tax you pay on business purchases is part of their cost.');
  return { forms: f, notes };
}
