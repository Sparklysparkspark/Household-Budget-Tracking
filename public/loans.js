// Loans: what's left to pay, when it's paid off, and what paying more each month saves.
// Interest is simple daily interest on the balance, the way Canadian student loans (and most lenders)
// charge it: the "daily interest charge" on the loan site is balance x rate / 365.

import { r2, addMonths } from './finance.js?v=23';

const DAY = 864e5;
const utc = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const days = (a, b) => Math.max(0, Math.round((utc(b) - utc(a)) / DAY));

/** The bank transactions that are payments on this loan: expenses whose description contains any of the
 * comma-separated words in loan.match (e.g. "NSLSC" or "ABDL STUDENT LN"), oldest first. */
export function loanPayments(loan, txns) {
  const words = String(loan.match || '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
  if (!words.length) return [];
  return txns.filter((t) => t.kind === 'expense' && t.amount > 0 && words.some((w) => t.description.toLowerCase().includes(w)))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** The balance today: the one you entered (as of its date), plus daily interest, minus each payment found since. */
export function balanceToday(loan, txns, today) {
  const rate = (loan.rate || 0) / 100 / 365;
  const since = loanPayments(loan, txns).filter((p) => p.date > loan.as_of && p.date <= today);
  let bal = loan.balance, at = loan.as_of, interest = 0;
  for (const p of since) {
    const i = bal * rate * days(at, p.date);
    interest += i; bal = Math.max(0, bal + i - p.amount); at = p.date;
  }
  const i = bal * rate * days(at, today > at ? today : at);
  interest += i; bal += i;
  return { balance: r2(bal), interestSince: r2(interest), paidSince: r2(since.reduce((a, p) => a + p.amount, 0)), paymentsSince: since };
}

/**
 * Pays every loan month by month from `start` (yyyy-mm) until all are gone.
 * Each loan gets its own regular payment. `extra` (per month) goes to the loan with the highest rate first
 * (the one costing the most), then the next once that's paid off; at 0%, extra only makes it end sooner.
 * A loan with paidThisMonth (its payment for `start` is already made, and in its balance) gets no regular payment
 * or interest in the first month: its next payment is next month.
 * Returns the debt-free month, total interest, each loan's payoff, and the total owed at the end of each month.
 */
export function payoffPlan(loans, { start, extra = 0 } = {}) {
  const L = loans.filter((l) => l.balance > 0.005).map((l) => ({ id: l.id, name: l.name, bal: l.balance, rate: (l.rate || 0) / 100, pay: l.payment || 0, paid: !!l.paidThisMonth, interest: 0, months: 0, done: null }));
  const order = [...L].sort((a, b) => b.rate - a.rate || a.bal - b.bal);
  const schedule = [];
  let month = start, n = 0;
  // a payment that doesn't cover the month's interest never pays the loan off
  const stuck = L.some((l) => l.pay + (order[0] === l ? extra : 0) <= l.bal * l.rate / 12);
  while (!stuck && L.some((l) => l.bal > 0.005) && n < 1200) {
    n++;
    let spare = extra;
    for (const l of L) {
      if (l.bal <= 0.005) continue;
      if (n === 1 && l.paid) { l.months = n; continue; }
      const i = l.bal * l.rate / 12;
      l.interest += i; l.bal += i;
      const paid = Math.min(l.pay, l.bal);
      l.bal -= paid; l.months = n;
      if (l.bal <= 0.005) { l.bal = 0; l.done = month; }
    }
    for (const l of order) {
      if (spare <= 0) break;
      if (l.bal <= 0.005) continue;
      const paid = Math.min(spare, l.bal);
      l.bal -= paid; spare -= paid;
      if (l.bal <= 0.005) { l.bal = 0; l.done = month; l.months = n; }
    }
    schedule.push({ month, total: r2(L.reduce((a, l) => a + l.bal, 0)) });
    month = addMonths(month, 1);
  }
  return {
    months: n, debtFree: n ? schedule[n - 1].month : start, interest: r2(L.reduce((a, l) => a + l.interest, 0)), never: stuck || n >= 1200,
    loans: L.map((l) => ({ id: l.id, name: l.name, months: l.months, paidOff: l.done, interest: r2(l.interest) })),
    schedule,
  };
}

/** What paying more each month does: the plan now, and with each extra amount, side by side. */
export function payMore(loans, { start, extras }) {
  const base = payoffPlan(loans, { start });
  return {
    base,
    options: extras.map((x) => {
      const p = payoffPlan(loans, { start, extra: x });
      return { extra: x, plan: p, monthsSooner: base.months - p.months, interestSaved: r2(base.interest - p.interest) };
    }),
  };
}

/**
 * Interest paid on a loan in a calendar year, for the tax credit (line 31900): each payment first pays the interest
 * built up since the one before. Balances before the "as of" date are worked out backwards from it, the same daily
 * interest in reverse. For a year still going, `expected` adds the interest the next payments will cover to Dec 31.
 * An estimate: the lender's yearly interest statement has the exact figure.
 */
export function interestPaidIn(loan, txns, year, today) {
  const r = (loan.rate || 0) / 100 / 365, Y = String(year);
  const pays = loanPayments(loan, txns).filter((p) => p.date <= today);
  if (!r || !pays.length) return { paid: 0, expected: 0, payments: 0 };
  const covered = new Map(), after = new Map();   // per payment: interest it paid, balance right after it
  // backwards from the balance entered
  const before = pays.filter((p) => p.date <= loan.as_of);
  let bal = loan.balance, at = loan.as_of;
  for (let k = before.length - 1; k >= 0; k--) {
    const p = before[k], prev = before[k - 1]?.date;
    const a = bal / (1 + r * days(p.date, at));               // just after this payment
    const b = a + p.amount;                                     // just before it: includes interest since the last one
    const start = b / (1 + r * (prev ? days(prev, p.date) : 30)); // just after the one before (a month, for the first)
    covered.set(p, Math.min(p.amount, b - start)); after.set(p, a);
    bal = start; at = prev;
  }
  // forwards past it
  bal = loan.balance; at = loan.as_of;
  for (const p of pays.filter((x) => x.date > loan.as_of)) {
    const i = bal * r * days(at, p.date);
    covered.set(p, Math.min(p.amount, i));
    bal = Math.max(0, bal + i - p.amount); at = p.date; after.set(p, bal);
  }
  // Checked against the lender's own numbers: everything paid up to the "as of" date, less the principal it paid off
  // (original amount less principal now), is exactly the interest paid. If the rate was different earlier (a floating
  // rate), scale each payment's share to match. Only when it's believable: early payments missing from the imports
  // would make it too small.
  const lastBefore = before[before.length - 1];
  if (loan.original && lastBefore) {
    const model = before.reduce((a, p) => a + covered.get(p), 0);
    const exact = before.reduce((a, p) => a + p.amount, 0) - (loan.original - after.get(lastBefore));
    if (model > 0 && exact >= model * 0.6 && exact <= model * 1.2) for (const p of before) covered.set(p, covered.get(p) * exact / model);
  }
  const inYear = pays.filter((p) => p.date.startsWith(Y));
  const paid = inYear.reduce((a, p) => a + covered.get(p), 0);
  let expected = paid;
  const end = `${Y}-12-31`, last = inYear[inYear.length - 1];
  if (today.startsWith(Y) && today < end && last && loan.payment > 0) expected += after.get(last) * r * days(last.date, end);
  return { paid: r2(paid), expected: r2(expected), payments: inYear.length };
}

/** Where extra money saves the most: the highest-rate loan that still has a balance (null if every loan is at 0%). */
export function bestTarget(loans) {
  const owing = loans.filter((l) => l.balance > 0.005).sort((a, b) => (b.rate || 0) - (a.rate || 0));
  return owing.length && (owing[0].rate || 0) > 0 ? owing[0] : null;
}

/** Loans as they stand today (balances moved forward with interest and payments), ready for the plan.
 * paidThisMonth: a payment from the bank imports is already in this month, so the plan doesn't take another. */
export function loansToday(loans, txns, today) {
  const month = today.slice(0, 7);
  return loans.map((l) => ({
    ...l, ...balanceToday(l, txns, today), balanceEntered: l.balance,
    paidThisMonth: loanPayments(l, txns).some((p) => p.date.startsWith(month) && p.date <= today),
  }));
}
