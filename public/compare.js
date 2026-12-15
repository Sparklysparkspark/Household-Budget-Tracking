// Year-over-year income, and where an income sits in Canada and the world.
// Pure functions: no DOM, so they can be tested in Node.

// ---------- income by year ----------
// One income category's money, month by month, for every year there's data. A year with real transactions in the
// category uses them; a year without any uses the imported history (past pay), so nothing is ever counted twice.
export function incomeByYear({ transactions = [], history = [], categoryId }) {
  const years = new Map(); // year -> { months: [12], from: 'transactions' | 'history' }
  const add = (y, m, v, from) => {
    if (!years.has(y)) years.set(y, { months: Array(12).fill(0), from });
    years.get(y).months[m] += v;
  };
  const txYears = new Set();
  for (const t of transactions) {
    if (t.kind !== 'income' || t.category_id !== categoryId) continue;
    txYears.add(+t.date.slice(0, 4));
    add(+t.date.slice(0, 4), +t.date.slice(5, 7) - 1, t.amount, 'transactions');
  }
  for (const h of history) {
    if (h.category_id !== categoryId || txYears.has(+h.month.slice(0, 4))) continue;
    add(+h.month.slice(0, 4), +h.month.slice(5, 7) - 1, h.amount, 'history');
  }
  return [...years.entries()].sort((a, b) => a[0] - b[0]).map(([year, v]) => {
    let run = 0;
    const cum = v.months.map((x) => (run += x));
    return { year, from: v.from, months: v.months.map(r2), cum: cum.map(r2), total: r2(run) };
  });
}

// Each year against the one before: the full year, and (for a year still going) the same months of last year.
// throughMonth: 0-11, the last month of data in the current year.
export function yearOverYear(rows, { currentYear, throughMonth = 11 } = {}) {
  return rows.map((r, i) => {
    const prev = rows[i - 1]?.year === r.year - 1 ? rows[i - 1] : null;
    const partial = r.year === currentYear && throughMonth < 11;
    const same = prev ? prev.cum[partial ? throughMonth : 11] : null;
    return { ...r, partial, prevTotal: prev?.total ?? null, prevSamePoint: same, growth: prev && same ? (partial ? r.cum[throughMonth] : r.total) / same - 1 : null };
  });
}

// ---------- how you compare ----------
// Percentile ladders: [percentile, income] in Canadian dollars at 2026 prices. Approximate by nature; the sources
// are listed where they're shown. Between two points the percentile is read off a straight line.
export const LADDERS = {
  // People 15+, total income before tax. StatCan 2021 Census (2020 incomes, table 98-10-0064-01), raised to Oct 2026
  // prices by WealthNorth; the 99th is StatCan's 2023 top-1% cut-off for tax filers ($293,800) raised ~7%.
  canadaPerson: [[10, 9600], [20, 22000], [25, 26400], [30, 30100], [40, 39100], [50, 49100], [60, 60600], [70, 74300], [75, 83400], [80, 94100], [90, 128100], [95, 173100], [99, 314000]],
  // Families and people living alone, total income before tax. StatCan Canadian Income Survey 2024 (table 11-10-0192-01), raised ~4% to 2026.
  canadaHousehold: [[10, 26100], [30, 55100], [50, 89400], [80, 177000], [90, 238800]],
  // Income after tax per person in the household, worldwide. World Bank Poverty and Inequality Platform 2024
  // (2021 PPP dollars: top 20% $10,600, top 10% $19,700, top 5% $30,000, top 1% $59,500), x1.25 PPP and x1.16 inflation.
  worldPerson: [[80, 15400], [90, 28600], [95, 43500], [99, 86300]],
};

// Where an amount falls on a ladder: { pct } between points, or { above } / { below } past the ends.
export function percentileOf(amount, ladder) {
  if (!(amount > 0)) return null;
  const first = ladder[0], last = ladder.at(-1);
  if (amount < first[1]) return { below: first[0] };
  if (amount >= last[1]) return { above: last[0] };
  for (let i = 1; i < ladder.length; i++) {
    const [p0, v0] = ladder[i - 1], [p1, v1] = ladder[i];
    if (amount < v1) return { pct: Math.round(p0 + ((amount - v0) / (v1 - v0)) * (p1 - p0)) };
  }
  return { above: last[0] };
}
// "84th percentile (top 16%)", "top 1%", "below the 80th percentile"
export function describePercentile(r) {
  if (!r) return '';
  if (r.above != null) return `top ${100 - r.above}%`;
  if (r.below != null) return `below the ${ordinal(r.below)} percentile`;
  return `${ordinal(r.pct)} percentile (top ${100 - r.pct}%)`;
}
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;

const r2 = (n) => Math.round(n * 100) / 100;
