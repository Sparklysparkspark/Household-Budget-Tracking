import { taxPlan } from './tax.js?v=6';

// Tax instalments for a self-employed person outside Quebec: when the CRA expects them, and how much keeps interest away.
// They're due Mar 15, Jun 15, Sep 15 and Dec 15 when "net tax owing" (income tax plus CPP on self-employment, less tax
// taken off at source) is over $3,000 this year and was over $3,000 in either of the two years before.
// The CRA charges interest only on the shortfall against whichever of its three ways of counting gives the least:
//  - no-calculation (the amounts on its reminders): Mar and Jun a quarter of two years back, Sep and Dec the rest of last year's
//  - prior-year: a quarter of last year's each time
//  - current-year: a quarter of this year's each time (only knowable at the end, so the riskiest)

export const THRESHOLD = 3000;
const DUE = ['03-15', '06-15', '09-15', '12-15'];
const r2 = (n) => Math.round(n * 100) / 100;
export function addDays(d, n) { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }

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
    dates.push({ due, remindOn: addDays(due, -7), minimum: r2(minimum), share: r2(share) });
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
