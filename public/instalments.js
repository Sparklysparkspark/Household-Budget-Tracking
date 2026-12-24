import { taxPlan, taxCountry } from './tax.js?v=9';
import { usRatesFor, usFiler } from './ustax.js?v=1';
import { US_STATES } from './finance.js?v=25';
import { r2, addDay } from './finance.js?v=25';

// Tax instalments for a self-employed person outside Quebec: when the CRA expects them, and how much keeps interest away.
// They're due Mar 15, Jun 15, Sep 15 and Dec 15 when "net tax owing" (income tax plus CPP on self-employment, less tax
// taken off at source) is over $3,000 this year and was over $3,000 in either of the two years before.
// The CRA charges interest only on the shortfall against whichever of its three ways of counting gives the least:
//  - no-calculation (the amounts on its reminders): Mar and Jun a quarter of two years back, Sep and Dec the rest of last year's
//  - prior-year: a quarter of last year's each time
//  - current-year: a quarter of this year's each time (only knowable at the end, so the riskiest)

export const THRESHOLD = 3000;
const DUE = ['03-15', '06-15', '09-15', '12-15'];
export { addDay as addDays };   // the shared one, under the name the tests use

/**
 * One year's instalments.
 * owing: { [year]: net tax owing } for the two years before (from notices of assessment, or estimated)
 * estimate: this year's expected net tax owing
 * paid: [{ date, amount }] instalments already paid toward this year (no date: counted as paid early)
 * today: YYYY-MM-DD; dates before it are past and get no amount of their own (a shortfall rolls into the next one)
 */
export function yearPlan({ year, owing = {}, estimate, paid = [], today }) {
  const last = owing[year - 1] ?? null, before = owing[year - 2] ?? null;
  const required = estimate > THRESHOLD && ((last ?? 0) > THRESHOLD || (before ?? 0) > THRESHOLD);
  if (!required) return { year, required: false, dates: [] };
  const options = [];
  if (before != null && last != null) { const q = before / 4, rest = Math.max(0, (last - 2 * q) / 2); options.push({ method: 'no-calculation', amounts: [q, q, rest, rest] }); }
  if (last != null) options.push({ method: 'prior-year', amounts: [1, 2, 3, 4].map(() => last / 4) });
  options.push({ method: 'current-year', amounts: [1, 2, 3, 4].map(() => estimate / 4) });
  // the smallest total wins; on a tie, the one that lets more of it be paid later (less interest if anything is late)
  const total = (o) => o.amounts.reduce((a, b) => a + b, 0);
  const early = (o) => o.amounts.reduce((a, b, i) => a + b * (4 - i), 0);
  const best = options.reduce((a, o) => (total(o) < total(a) - 0.005 || (Math.abs(total(o) - total(a)) <= 0.005 && early(o) < early(a) - 0.005) ? o : a));
  const paidBy = (d) => paid.reduce((a, p) => a + (!p.date || p.date <= d ? p.amount : 0), 0);
  const future = DUE.map((md) => `${year}-${md}`).filter((d) => d >= today);
  const paidNow = paidBy(today);
  const share = future.length ? Math.max(0, estimate - paidNow) / future.length : 0;
  let cumulative = 0, planned = 0;
  const dates = [];
  DUE.forEach((md, i) => {
    const due = `${year}-${md}`;
    cumulative += best.amounts[i];
    if (due < today) return;
    const minimum = Math.max(0, cumulative - paidBy(due) - planned);
    planned += minimum;
    dates.push({ due, remindOn: addDay(due, -7), minimum: r2(minimum), share: r2(share) });
  });
  return { year, required: true, method: best.method, total: r2(total(best)), estimate: r2(estimate), paid: r2(paidNow), dates };
}

const money = (n) => '$' + Math.ceil(n).toLocaleString('en-CA');
const dayName = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** The words on a reminder, or null when nothing more needs paying. */
export function reminderText(year, x) {
  const due = dayName(x.due), more = x.share - x.minimum >= 1;
  if (x.minimum < 1 && !more) return null;
  const how = `Pay the CRA as a ${year} instalment.`;
  const body = x.minimum < 1
    ? `You've paid enough to avoid interest. About ${money(x.share)} more keeps next spring's tax bill small. ${how}`
    : more ? `Pay at least ${money(x.minimum)} by ${due} to avoid interest. About ${money(x.share)} keeps next spring's tax bill small. ${how}`
    : `Pay ${money(x.minimum)} by ${due} to avoid interest. ${how}`;
  return { title: `Tax instalment due ${due}`, body };
}

/**
 * One person's next few instalment reminders, from what's in the app. Empty when they have no business of their own
 * or don't need to pay instalments. Net tax owing for past years comes from "Net tax owing" tax items (their notices
 * of assessment) or, for a year the app has the numbers for, its own estimate.
 */
export function upcomingInstalments(data, { person, today, count = 4 }) {
  if (taxCountry(data) === 'US') return usUpcoming(data, { person, today, count });
  if (!(data.entities || []).some((e) => e.owner === person)) return [];
  const asOf = (data.transactions || []).reduce((m, t) => (t.date > m ? t.date : m), '');
  const items = (data.taxItems || []).filter((i) => i.person == null || i.person === person);
  const txAmount = new Map((data.transactions || []).map((t) => [t.id, t.amount]));
  const amt = (i) => i.amount ?? txAmount.get(i.tx_id) ?? 0;
  const assessed = new Map(items.filter((i) => i.kind === 'tax_owing').map((i) => [i.year, amt(i)]));
  const estimates = new Map();
  const estimated = (y) => {
    if (!estimates.has(y)) { const p = taxPlan(data, { person, year: y, asOf }); estimates.set(y, p ? p.estimate.total : null); }
    return estimates.get(y);
  };
  const owingFor = (y) => assessed.get(y) ?? estimated(y);
  const thisYear = +today.slice(0, 4);
  const out = [];
  for (const year of [thisYear, thisYear + 1]) {
    // a year with no numbers yet (next year, or January): expect it to look like the year before
    const estimate = (year <= thisYear ? estimated(year) : null) ?? owingFor(year - 1);
    if (estimate == null) continue;
    const paid = items.filter((i) => i.kind === 'instalment' && i.year === year).map((i) => ({ date: i.date, amount: amt(i) }));
    const plan = yearPlan({ year, owing: { [year - 1]: owingFor(year - 1), [year - 2]: owingFor(year - 2) }, estimate, paid, today });
    for (const x of plan.dates) {
      const text = reminderText(year, x);
      if (text) out.push({ id: `instalment-${x.due}`, year, ...x, ...text });
    }
  }
  return out.slice(0, count);
}

// ---------- United States: quarterly estimated tax ----------
// Due Apr 15, Jun 15, Sep 15 and Jan 15 of the next year when the year's tax, less what's withheld from wages, is $1,000
// or more. No penalty when withholding plus each payment on time reach the smaller of 90% of this year's tax or 100% of
// last year's (110% when last year's adjusted gross income was over $150,000, $75,000 married filing separately),
// a quarter by each date. Withholding counts as paid evenly through the year.

/**
 * One year's estimated payments.
 * estimate: this year's total tax; withheld: tax withheld from wages this year
 * prior: last year's total tax (null when unknown); priorAgi: last year's AGI (null when unknown)
 * paid: [{ date, amount }] estimated payments toward this year (no date: counted as paid early)
 */
export function usYearPlan({ year, estimate, withheld = 0, prior = null, priorAgi = null, separate = false, paid = [], today, rates }) {
  const R = rates || usRatesFor(year).estimated;
  if (estimate - withheld < R.threshold) return { year, required: false, dates: [] };
  const high = priorAgi != null && priorAgi > (separate ? R.highAgiSeparate : R.highAgi);
  const options = [{ method: 'current-year', total: 0.9 * estimate }];
  if (prior != null) options.push({ method: 'prior-year', total: (high ? 1.1 : 1) * prior });
  const best = options.reduce((a, o) => (o.total < a.total ? o : a));
  const due = R.due.map((md, i) => `${i === 3 ? year + 1 : year}-${md}`);
  const paidBy = (d) => paid.reduce((a, p) => a + (!p.date || p.date <= d ? p.amount : 0), 0);
  const future = due.filter((d) => d >= today);
  const paidNow = paidBy(today);
  const share = future.length ? Math.max(0, estimate - withheld - paidNow) / future.length : 0;
  let planned = 0;
  const dates = [];
  due.forEach((d, i) => {
    if (d < today) return;
    const minimum = Math.max(0, best.total * (i + 1) / 4 - withheld * (i + 1) / 4 - paidBy(d) - planned);
    planned += minimum;
    dates.push({ due: d, remindOn: addDay(d, -7), minimum: r2(minimum), share: r2(share) });
  });
  return { year, required: true, method: best.method, total: r2(best.total), estimate: r2(estimate), paid: r2(paidNow), dates };
}

/** The words on a US reminder, or null when nothing more needs paying. stateShare: the part that goes to the state. */
export function usReminderText(year, x, stateName = '', stateShare = 0, jointWith = '') {
  const due = dayName(x.due), more = x.share - x.minimum >= 1;
  if (x.minimum < 1 && !more) return null;
  const split = stateName && stateShare > 0.005 ? ` Roughly ${Math.round((1 - stateShare) * 100)}% to the IRS and ${Math.round(stateShare * 100)}% to ${stateName}.` : '';
  const how = `Pay as a ${year} estimated tax payment (IRS Direct Pay or EFTPS).${split}${jointWith ? ` One payment covers your joint return with ${jointWith}.` : ''}`;
  const body = x.minimum < 1
    ? `You've paid enough to avoid a penalty. About ${money(x.share)} more keeps next April's tax bill small. ${how}`
    : more ? `Pay at least ${money(x.minimum)} by ${due} to avoid a penalty. About ${money(x.share)} keeps next April's tax bill small. ${how}`
    : `Pay ${money(x.minimum)} by ${due} to avoid a penalty. ${how}`;
  return { title: `Estimated tax due ${due}`, body };
}

function usUpcoming(data, { person, today, count }) {
  if (!(data.entities || []).some((e) => e.owner === person)) return [];
  const asOf = (data.transactions || []).reduce((m, t) => (t.date > m ? t.date : m), '');
  const F = usFiler(data, person);
  // a joint return is one set of payments: when both spouses have a business, only one of them gets the reminders
  if (F.spouse != null && F.spouse < person && (data.entities || []).some((e) => e.owner === F.spouse)) return [];
  const who = F.spouse != null ? [person, F.spouse] : [person];
  const items = (data.taxItems || []).filter((i) => i.person == null || who.includes(i.person));
  const txAmount = new Map((data.transactions || []).map((t) => [t.id, t.amount]));
  const amt = (i) => i.amount ?? txAmount.get(i.tx_id) ?? 0;
  const sumKind = (kind, y) => items.filter((i) => i.kind === kind && i.year === y).reduce((a, i) => a + amt(i), 0);
  // last year's return is one return: if both spouses entered its total, take it once (the larger), not the sum
  const once = (kind, y) => Math.max(...[...new Set(items.filter((i) => i.kind === kind && i.year === y).map((i) => i.person))].map((pp) => items.filter((i) => i.kind === kind && i.year === y && i.person === pp).reduce((a, i) => a + amt(i), 0)));
  const has = (kind, y) => items.some((i) => i.kind === kind && i.year === y);
  const plans = new Map();
  const plan = (y) => { if (!plans.has(y)) plans.set(y, taxPlan(data, { person, year: y, asOf })); return plans.get(y); };
  const thisYear = +today.slice(0, 4), out = [];
  for (const year of [thisYear - 1, thisYear, thisYear + 1]) {
    const p = year <= thisYear ? plan(year) : null;
    const last = year - 1 <= thisYear ? plan(year - 1) : null;
    // the estimate and withholding cover federal, state and local tax; last year's Form 1040 total is federal only, so
    // it's grossed up by this year's state and local share to compare like with like
    // (the share comes from last year's estimate when there is one; refundable credits can make this year's federal
    // part tiny, so it's never taken below half)
    const shareFrom = last && last.estimate.total > 0 ? last.estimate : p && p.estimate.total > 0 ? p.estimate : null;
    const fedShare = shareFrom ? Math.min(1, Math.max(0.5, 1 - (shareFrom.stateTotal + shareFrom.local) / shareFrom.total)) : 1;
    const prior = has('tax_owing', year - 1) ? once('tax_owing', year - 1) / fedShare : last ? last.estimate.total : null;
    const priorAgi = has('us_agi', year - 1) ? once('us_agi', year - 1) : last ? last.estimate.agi : null;
    const estimate = p ? p.estimate.total : prior;
    if (estimate == null) continue;
    // no plan for the year yet: this year's withholding items, or last year's, so wages' tax isn't asked for twice
    const withheld = p ? p.estimate.withheld : has('us_withheld', year) ? sumKind('us_withheld', year) : last ? last.estimate.withheld : 0;
    const paid = items.filter((i) => i.kind === 'instalment' && i.year === year).map((i) => ({ date: i.date, amount: amt(i) }));
    const P = usYearPlan({ year, estimate, withheld, prior, priorAgi, separate: F.status === 'married_separate', paid, today });
    const st = p?.estimate.states?.[0]?.state, stateShare = p && p.estimate.total > 0 ? (p.estimate.stateTotal + p.estimate.local) / p.estimate.total : 0;
    for (const x of P.dates) {
      const text = usReminderText(year, x, st ? US_STATES[st] : '', stateShare, F.spouse != null ? data.users?.find((u) => u.id === F.spouse)?.display_name || 'your spouse' : '');
      if (text) out.push({ id: `instalment-${x.due}`, year, ...x, ...text });
    }
  }
  return out.sort((a, b) => a.due.localeCompare(b.due)).slice(0, count);
}
