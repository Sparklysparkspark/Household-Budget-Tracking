// Fills a fresh, empty budget with a made-up household (for screenshots and trying the app out).
// Everything here is invented: the people, shops, amounts and loans.
//
//   DATA_DIR=/tmp/demo PORT=8099 node server.js        (note the setup code it prints)
//   node scripts/demo-data.mjs http://127.0.0.1:8099 <setup code> [last day, YYYY-MM-DD]
//
// It covers last year and this year up to the last day (yesterday unless given).
// Then sign in as "alex" with the password "demo-password-123".

const [BASE, CODE, LAST] = process.argv.slice(2);
if (!BASE || !CODE) { console.error('usage: node scripts/demo-data.mjs <base url> <setup code> [last day]'); process.exit(1); }
const END = LAST || new Date(Date.now() - 864e5).toLocaleDateString('en-CA');
const YEAR = +END.slice(0, 4), START = `${YEAR - 1}-01-01`;

// a fixed sequence of "random" numbers, so the demo comes out the same every time
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const between = (a, b) => Math.round((a + rnd() * (b - a)) * 100) / 100;
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];

let cookie = '';
async function call(path, body, method = body ? 'POST' : 'GET') {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'hf', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
  const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path}: ${out.error || r.status}`);
  return out;
}

const iso = (d) => d.toISOString().slice(0, 10);
// so many days before the last day (things that should always be recent, whatever the date)
const ago = (n) => { const d = new Date(`${END}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return iso(d); };
const days = (from, to, step) => { const out = []; for (let d = new Date(`${from}T12:00:00Z`); iso(d) <= to; d.setUTCDate(d.getUTCDate() + step)) out.push(iso(d)); return out; };
const monthly = (day) => [YEAR - 1, YEAR].flatMap((y) => Array.from({ length: 12 }, (_, m) => `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`)).filter((d) => d <= END);

await call('/api/setup', { setupCode: CODE, username: 'alex', displayName: 'Alex', password: 'demo-password-123' });
await call('/api/me', { province: 'AB' }, 'PATCH');
await call('/api/settings', { titheOn: true });   // the demo household tithes, to show that part of the app
await call('/api/users', { username: 'sam', displayName: 'Sam', password: 'demo-password-123' });

const cat = {};
const category = async (name, kind, role, budget) => {
  const { id } = await call('/api/categories', { name, kind, role });
  if (budget != null) await call(`/api/categories/${id}`, { budget }, 'PATCH');
  return (cat[name] = id);
};
for (const [n, b] of [['Rent', 1850], ['Groceries', 760], ['Eating out', 220], ['Coffee', 60], ['Gas', 190], ['Car insurance', 165], ['Phone', 95], ['Internet', 85],
  ['Utilities', 150], ['Clothing', 120], ['Entertainment', 110], ['Gifts', 80], ['Health', 70], ['Home', 90], ['Subscriptions', 40], ['Travel', null], ['Debt', null], ['Business costs', null]]) await category(n, 'expense', 'spending', b);
await category('Giving', 'expense', 'giving');
await category('Income tax', 'expense', 'tax');
await category('Northwind contract', 'income', 'earned');
await category("Sam's pay", 'income', 'earned');
await category('Gifts received', 'income', 'earned');
await category('Expense reimbursement', 'income', 'reimbursement');

const tx = [];
const add = (date, description, amount, category, extra = {}) => { if (date <= END) tx.push({ date, description, amount, kind: extra.kind || 'expense', category_id: cat[category], ...extra }); };
const income = (date, description, amount, category) => add(date, description, amount, category, { kind: 'income' });

// income: Alex contracts (paid every two weeks, busier in spring and fall), Sam has a job
for (const d of days(`${YEAR - 1}-01-09`, END, 14)) { const m = +d.slice(5, 7); income(d, 'NORTHWIND LTD PAYMENT', between(2600, 3400) * ([3, 4, 5, 9, 10].includes(m) ? 1.2 : 1), 'Northwind contract'); }
for (const d of days(`${YEAR - 1}-01-02`, END, 14)) income(d, 'PAYROLL DEPOSIT CEDAR CLINIC', 2150, "Sam's pay");
for (const y of [YEAR - 1, YEAR]) {
  income(`${y}-03-18`, 'E-TRANSFER FROM GRANDMA', 200, 'Gifts received');
  income(`${y}-07-02`, 'E-TRANSFER FROM PAT', 150, 'Gifts received');
}

// bills
for (const d of monthly(1)) { add(d, 'PROPERTY MGMT RENT', 1850, 'Rent'); add(d, 'GRACE COMMUNITY CHURCH', between(560, 640), 'Giving'); }
for (const d of monthly(5)) { add(d, 'CEDAR MOBILE', 94.5, 'Phone'); add(d, 'LIGHTSPEED INTERNET', 85, 'Internet'); }
for (const d of monthly(12)) { add(d, 'PINE RIDGE UTILITIES', between(95, 210), 'Utilities'); add(d, 'MAPLE INSURANCE', 164.2, 'Car insurance'); }
for (const d of monthly(18)) { add(d, 'STREAMLY', 18.99, 'Subscriptions'); add(d, 'TUNEBOX MUSIC', 11.99, 'Subscriptions'); }
for (const d of monthly(28)) { add(d, 'FEDERAL STUDENT LOAN', 210, 'Debt'); add(d, 'PROVINCIAL STUDENT LN', 245, 'Debt'); }

// everyday spending, day by day
for (const d of days(START, END, 1)) {
  const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
  if (wd === 6 || rnd() < 0.12) add(d, pick(['GREENLEAF GROCERS', 'MAPLE FOODS #112', 'FRESH FIELDS MARKET']), between(45, 190), 'Groceries');
  if (rnd() < 0.18) add(d, 'CORNER COFFEE CO', between(4.5, 9.75), 'Coffee');
  if ((wd === 5 || wd === 6) && rnd() < 0.45) add(d, pick(['THE OLIVE TABLE', 'NOODLE HOUSE', 'BURGER BARN', 'TACO STAND']), between(22, 85), 'Eating out');
  if (rnd() < 0.08) add(d, 'NORTHSIDE GAS', between(55, 85), 'Gas');
  if (rnd() < 0.03) add(d, pick(['TRAIL & THREAD', 'URBAN OUTFITTERS CO']), between(30, 140), 'Clothing');
  if (rnd() < 0.035) add(d, pick(['CINEPLEX NORTH', 'RIVERBANK BOWLING', 'CITY ARTS CENTRE']), between(18, 70), 'Entertainment');
  if (rnd() < 0.03) add(d, pick(['HOMEWORKS HARDWARE', 'NEST HOME GOODS']), between(15, 120), 'Home');
  if (rnd() < 0.02) add(d, pick(['WELLSPRING PHARMACY', 'BRIGHT SMILE DENTAL']), between(12, 160), 'Health');
}
for (const y of [YEAR - 1, YEAR]) {
  add(`${y}-02-14`, 'BLOOM FLOWERS', 68, 'Gifts');
  add(`${y}-12-08`, 'BOOKNOOK', 74.3, 'Gifts');
  add(`${y}-07-14`, 'SKYWAY AIRLINES', between(640, 760), 'Travel');
  add(`${y}-07-16`, 'LAKESIDE CABINS', 520, 'Travel');
}

// work things Northwind pays back
add(ago(250), 'SKYWAY AIRLINES', 389.4, 'Travel', { note: 'Site visit, will be reimbursed by Northwind', reimb_from: 'Northwind', reimb_amount: 389.4 });
add(ago(228), 'NORTHWIND EXPENSES', 389.4, 'Expense reimbursement', { kind: 'income', reimb_from: 'Northwind' });
add(ago(84), 'HARBOUR HOTEL', 276, 'Travel', { note: 'Northwind workshop, reimbursed', reimb_from: 'Northwind', reimb_amount: 276 });
add(ago(42), 'THE OLIVE TABLE', 96.4, 'Eating out', { note: 'Dinner with friends, Pat owes me half', reimb_from: 'Pat', reimb_amount: 48.2 });

// the business: a laptop and supplies
add(ago(315), 'TECHWORLD', 1899, 'Business costs', { biz: 'capital', biz_class: '50' });
add(ago(209), 'PAPER & INK', 64.8, 'Business costs', { biz: 'expense', biz_class: '8811' });
add(ago(126), 'PAPER & INK', 42.15, 'Business costs', { biz: 'expense', biz_class: '8811' });

tx.sort((a, b) => a.date.localeCompare(b.date));
for (const t of tx) await call('/api/transactions', t);

// a business for the contract (its income category has the same name, so it's linked), an FHSA, and loans
await call('/api/entities', { name: 'Northwind contract' });
await call('/api/tax-items', { kind: 'residence', province: 'AB', date: `${YEAR - 3}-08-01` });
for (const y of [YEAR - 1, YEAR]) await call('/api/tax-items', { kind: 'fhsa', amount: 8000, date: `${y}-03-01` });
await call('/api/loans', { name: 'Federal student loan', balance: 18420, as_of: `${END.slice(0, 8)}01`, rate: 0, payment: 210, original: 24000, match: 'FEDERAL STUDENT LOAN', student: true });
await call('/api/loans', { name: 'Provincial student loan', balance: 21360, as_of: `${END.slice(0, 8)}01`, rate: 5.2, floating: true, payment: 245, original: 23800, match: 'PROVINCIAL STUDENT LN', student: true });
// two grocery receipts, matched to their purchases
for (const t of tx.filter((t) => t.category_id === cat.Groceries).slice(-2)) {
  const items = [['BANANAS', 2.18, 'Produce'], ['MILK 2% 4L', 6.49, 'Dairy'], ['SOURDOUGH LOAF', 5.99, 'Bakery'], ['CHICKEN THIGHS', 14.82, 'Meat'], ['TORTILLA CHIPS', 4.29, 'Snacks']];
  const rest = Math.round((t.amount - items.reduce((s, i) => s + i[1], 0)) * 100) / 100;
  if (rest > 0) items.push(['PANTRY STAPLES', rest, 'Pantry']);
  await call('/api/receipts', { store: t.description, date: t.date, total: t.amount, items: items.map(([name, amount, subcategory]) => ({ name, amount, subcategory })) });
}
console.log(`Added ${tx.length} transactions. Sign in as alex / demo-password-123.`);
