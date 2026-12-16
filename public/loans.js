// Loans: what's left to pay, when it's paid off, and what paying more each month saves.
// Interest is simple daily interest on the balance, the way Canadian student loans (and most lenders)
// charge it: the "daily interest charge" on the loan site is balance x rate / 365.

const DAY = 864e5;
const utc = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const days = (a, b) => Math.max(0, Math.round((utc(b) - utc(a)) / DAY));
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const r2 = (n) => Math.round(n * 100) / 100;
export const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };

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
 * Returns the debt-free month, total interest, each loan's payoff, and the total owed at the end of each month.
 */
export function payoffPlan(loans, { start, extra = 0 } = {}) {
  const L = loans.filter((l) => l.balance > 0.005).map((l) => ({ id: l.id, name: l.name, bal: l.balance, rate: (l.rate || 0) / 100, pay: l.payment || 0, interest: 0, months: 0, done: null }));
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

/** Where extra money saves the most: the highest-rate loan that still has a balance (null if every loan is at 0%). */
export function bestTarget(loans) {
  const owing = loans.filter((l) => l.balance > 0.005).sort((a, b) => (b.rate || 0) - (a.rate || 0));
  return owing.length && (owing[0].rate || 0) > 0 ? owing[0] : null;
}

/** Loans as they stand today (balances moved forward with interest and payments), ready for the plan. */
export function loansToday(loans, txns, today) {
  return loans.map((l) => ({ ...l, ...balanceToday(l, txns, today), balanceEntered: l.balance }));
}

export const _days = days;
export const _iso = iso;
