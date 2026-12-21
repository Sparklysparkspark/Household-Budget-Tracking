import test from 'node:test';
import assert from 'node:assert/strict';
import { wrapped, foodOf, lineAmount, GUESS, provinceOf, gasPrice, gasLitres } from '../public/wrapped.js';

const cats = [
  { id: 1, name: 'Groceries', kind: 'expense', role: 'spending' },
  { id: 2, name: 'Gas', kind: 'expense', role: 'spending' },
  { id: 3, name: 'Going out', kind: 'expense', role: 'spending' },
  { id: 4, name: 'Giving', kind: 'expense', role: 'giving' },
  { id: 5, name: 'Pay', kind: 'income', role: 'earned' },
];
let id = 0;
const tx = (date, description, amount, category_id, kind = 'expense') => ({ id: ++id, date, description, amount, kind, category_id, shop_key: description.split(' ').slice(0, 2).join(' ') });

function sample() {
  id = 0;
  const transactions = [];
  for (let m = 1; m <= 12; m++) {
    const mm = String(m).padStart(2, '0');
    transactions.push(tx(`2030-${mm}-03`, 'COSTCO WHOLESALE #1', 150, 1), tx(`2030-${mm}-10`, 'BIG GROCER #2', 50, 1));
    transactions.push(tx(`2030-${mm}-12`, 'COSTCO GAS #1', 60, 2), tx(`2030-${mm}-15`, 'TIM HORTONS #9', 4, 3));
    transactions.push(tx(`2030-${mm}-01`, 'PAYROLL', 3000, 5, 'income'), tx(`2030-${mm}-02`, 'CHURCH', 100, 4));
  }
  // receipts for a quarter of the grocery money (600 of 2,400)
  const receipts = [
    { id: 1, tx_id: 1, store: 'Costco', date: '2030-01-03', total: 400, items: [
      { name: 'MILK 2%', code: '458', amount: 6, subcategory: 'Dairy & eggs' },
      { name: 'CUCUMBERS', code: '88426', amount: 3, subcategory: 'Produce' },
      { name: '5 DOZ EGGS', code: '669', amount: 20, subcategory: 'Dairy & eggs' },
      { name: 'BUTTER 454G', code: '1', amount: 6, subcategory: 'Dairy & eggs' },
      { name: 'CLEMENTINES', code: '2', amount: 10, subcategory: 'Produce' },
      { name: 'SWEET PEPPER', code: '3', amount: 8, subcategory: 'Produce' },
      { name: 'EXEC MEMBERSHIP UPGR', code: null, amount: 60, subcategory: 'Other' },
      { name: 'KS CHEWY BAR', code: '4', amount: 37, subcategory: 'Snacks & sweets' },
    ] },
    { id: 2, tx_id: 2, store: 'Big Grocer', date: '2030-01-10', total: 200, items: [
      { name: 'FM ENG CUKE 3CT', amount: 3, subcategory: 'Produce' },
      { name: 'BANANA', code: '4011', amount: 3.4, subcategory: 'Produce' },
      { name: 'NN BLK BEANS (2 @ $1.50)', amount: 3, subcategory: 'Pantry' },
      { name: 'CILANTRO', code: '4889', amount: 1, subcategory: 'Produce' },
      { name: 'THCK EGG NDLES', amount: 3.5, subcategory: 'Pantry' },
      { name: 'OLD CHEDDAR', amount: 36.1, subcategory: 'Dairy & eggs' },
    ] },
  ];
  return { categories: cats, transactions, receipts, priceItems: [], shopNames: [], settings: {} };
}

test('receipt lines are recognised as foods, look-alikes are not', () => {
  assert.equal(foodOf('PARTLY SKIM 2%MF'), 'milk');
  assert.equal(foodOf('CHOC MILK'), null);
  assert.equal(foodOf('FM ENG CUKE 3CT'), 'cucumber');
  assert.equal(foodOf('THCK EGG NDLES'), null);
  assert.equal(foodOf('PEANUT BUTTER'), null);
  assert.equal(foodOf('BLK PEPPER'), null);
  assert.equal(foodOf('NN KIDNEY BEANS (2 @ $1.50)'), 'cans');
});

test('a line becomes litres, cucumbers or eggs: printed sizes win, then saved sizes, then a guess', () => {
  assert.deepEqual(lineAmount('cucumber', { name: 'FM ENG CUKE 3CT', amount: 3 }, 'Big Grocer'), { n: 3, guessed: false });
  assert.deepEqual(lineAmount('cucumber', { name: 'CUCUMBERS', amount: 3 }, 'Costco'), { n: GUESS.costcoCukesPerPack, guessed: true });
  assert.deepEqual(lineAmount('eggs', { name: '5 DOZ EGGS', amount: 20 }, 'Costco'), { n: 60, guessed: false });
  assert.deepEqual(lineAmount('milk', { name: 'MILK 2%', amount: 6 }, 'Costco', { size: 4, unit: 'L' }), { n: 4, guessed: false });
  assert.deepEqual(lineAmount('milk', { name: 'MILK 2%', amount: 6 }, 'Costco'), { n: GUESS.milkL, guessed: true });
  assert.equal(lineAmount('cans', { name: 'NN BLK BEANS (2 @ $1.50)', amount: 3 }, 'x').n, 2);
});

test('a year with too little spending says so instead of making slides', () => {
  const w = wrapped({ categories: cats, transactions: [tx('2030-01-01', 'SHOP', 5, 1)], receipts: [], settings: {} }, { year: 2030, today: '2030-12-31' });
  assert.equal(w.enough, false);
  assert.equal(w.slides.length, 0);
});

test('the year in review: totals, shops, habits and grocery facts', () => {
  const w = wrapped(sample(), { year: 2030, today: '2030-12-31' });
  const s = Object.fromEntries(w.slides.map((x) => [x.id, x]));
  assert.ok(w.enough);
  assert.equal(w.slides[0].id, 'intro');
  assert.equal(w.slides.at(-1).id, 'summary');
  assert.equal(s.total.value, 12 * (150 + 50 + 60 + 4)); // giving and income are not spending
  assert.equal(s.taps.value, 48);
  assert.equal(s.categories.title, 'Groceries');
  assert.equal(s.topShop.title, 'Costco'); // ties on visits go to where more was spent; gas is its own shop
  assert.ok(s.topShop.list.some((l) => l.label === 'Costco Gas'));
  assert.equal(s.coffee.value, 12);
  assert.equal(s.costco.value, 12);
  assert.match(s.costco.body, /Executive upgrade/);
  assert.equal(s.giving.value, 1200);
  assert.equal(s.persona.title, 'The Bulk Buyer');
  // receipts cover a quarter of the grocery money, so the whole-year numbers are 4× the receipts
  assert.match(s.groceryIntro.note, /25%/);
  assert.equal(s.milk.value, 16);
  assert.equal(s.cucumber.value, Math.round(6 * 4 * GUESS.cucumberM * 10) / 10);
  assert.equal(s.eggs.value, 240);
  assert.ok(s.produce.list.find((l) => l.label === 'Clementines'));
  assert.equal(s.cans.value, 8);
  // the membership upgrade is not a grocery
  assert.equal(s.groceryIntro.value, 13);
  assert.ok(!s.kinds.list.some((l) => l.label === 'Other'));
});

test('a year still under way counts only up to today', () => {
  const w = wrapped(sample(), { year: 2030, today: '2030-06-30' });
  const intro = w.slides.find((x) => x.id === 'intro');
  assert.match(intro.body, /So far: up to June 30/);
  const months = w.slides.find((x) => x.id === 'months');
  assert.ok(months);
});

test('gas: where each fill-up was bought, and that month\'s price there', () => {
  assert.equal(provinceOf('SHELL C01 SOMETOWN BC'), 'BC');
  assert.equal(provinceOf('GAS BAR OTHERTOWNAB'), 'AB');
  assert.equal(provinceOf('7-ELEVEN STORE 123 HUDSON'), null); // not Ontario
  assert.equal(provinceOf('COSTCO GAS W123'), null);
  assert.ok(gasPrice('BC', '2025-06') > 1 && gasPrice('BC', '2025-06') < 3);
  assert.equal(gasPrice('BC', '2099-01'), gasPrice('BC', '2099-12')); // later than the table: its latest month
  assert.equal(gasPrice('XX', '2025-06'), gasPrice('CA', '2025-06'));
  const f = gasLitres([
    { date: '2025-06-10', description: 'GAS CO 1 TOWN AB', amount: 50 },
    { date: '2025-06-11', description: 'GAS CO 2', amount: 50 }, // same trip: Alberta
    { date: '2025-06-20', description: 'GAS CO 3', amount: 50 }, // home
  ], 'BC');
  assert.deepEqual(f.map((x) => x.province), ['AB', 'AB', 'BC']);
  assert.equal(f[2].litres, 50 / gasPrice('BC', '2025-06'));
});

test('the gas slide uses your car when it is set', () => {
  const d = sample();
  d.settings.car = { name: 'Test Wagon', l100: 5 };
  const s = wrapped(d, { year: 2030, today: '2030-12-31' }).slides.find((x) => x.id === 'gas');
  assert.match(s.body, /the Test Wagon/);
  assert.match(s.note, /5 L per 100 km/);
});

test('what you made, the estimated tax on business income, and the share of take-home you saved', () => {
  const plain = Object.fromEntries(wrapped(sample(), { year: 2030, today: '2030-12-31' }).slides.map((x) => [x.id, x]));
  assert.equal(plain.made.value, 36000);
  assert.doesNotMatch(plain.made.body, /tax/); // pay with tax already off: nothing more taken off
  assert.equal(plain.saved.value, Math.round(((36000 - 3168 - 1200) / 36000) * 100));

  const d = sample();
  d.categories = d.categories.map((c) => (c.id === 5 ? { ...c, entity: 1 } : c)); // the pay is business income
  d.entities = [{ id: 1, name: 'My business', owner: 1 }];
  d.users = [{ id: 1, province: 'BC' }];
  const s = Object.fromEntries(wrapped(d, { year: 2030, today: '2030-12-31' }).slides.map((x) => [x.id, x]));
  const tax = +s.made.body.match(/About \$([\d,]+) of it goes to income tax and CPP/)[1].replace(/,/g, '');
  assert.ok(tax > 0 && tax < 36000);
  const takeHome = 36000 - tax;
  assert.ok(Math.abs(s.saved.value - ((takeHome - 3168 - 1200) / takeHome) * 100) <= 1);
});

test('year over year and all time: only months both years have, only income both years have', () => {
  const d = sample();
  // last year: the same habits, half the groceries, only from March on, and pay history before the bank data
  const last = d.transactions.filter((t) => +t.date.slice(5, 7) >= 3).map((t) => ({ ...t, id: t.id + 1000, date: `2029${t.date.slice(4)}`, amount: t.category_id === 1 ? t.amount / 2 : t.amount }));
  // a new shop last year that beat Costco for visits
  for (let m = 3; m <= 12; m++) for (const day of ['05', '06']) last.push({ id: 5000 + m * 10 + +day, date: `2029-${String(m).padStart(2, '0')}-${day}`, description: 'CORNER MARKET', amount: 3, kind: 'expense', category_id: 3, shop_key: 'CORNER MARKET' });
  d.transactions.push(...last);
  const sameDay = (date) => last.find((t) => t.date === date && t.category_id === 1).id;
  d.receipts.push(...d.receipts.map((r) => ({ ...r, id: r.id + 100, date: `2029-03${r.date.slice(7)}`, tx_id: sameDay(`2029-03${r.date.slice(7)}`), items: r.items.filter((i) => !/EGGS/.test(i.name)) })));
  // last year's receipts: no peppers, and a snack bought every time that's gone this year
  for (const r of d.receipts.filter((x) => x.date.startsWith('2029'))) r.items = r.items.filter((i) => !/PEPPER/.test(i.name));
  const lastCostco = last.filter((t) => t.category_id === 1 && /COSTCO/.test(t.description));
  d.receipts.push(...lastCostco.slice(1).map((t, k) => ({ id: 300 + k, tx_id: t.id, store: 'Costco', date: t.date, total: 20, items: [{ name: 'MILK 2%', amount: 6, subcategory: 'Dairy & eggs' }, { name: 'TOBLERON 750', amount: 14, subcategory: 'Snacks & sweets' }] })));
  // and this year, peppers twice
  d.receipts.push({ id: 400, tx_id: 2 + 6 * 5, store: 'Big Grocer', date: '2030-06-10', total: 50, items: [{ name: 'SWEET PEPPER', amount: 8, subcategory: 'Produce' }] });
  d.incomeHistory = [{ month: '2028-06', category_id: 5, amount: 20000 }];
  const s = Object.fromEntries(wrapped(d, { year: 2030, today: '2030-12-31' }).slides.map((x) => [x.id, x]));

  // March to December only: January and February have no 2029 data
  assert.match(s.yoySpend.body, /^Mar to Dec/);
  const groceriesNow = 10 * 200, groceriesThen = 10 * 100, other = 10 * (60 + 4);
  const p = (groceriesNow + other) / (groceriesThen + other + 10 * 2 * 3) - 1;
  assert.equal(s.yoySpend.value, Math.round(p * 100));
  assert.equal(s.yoyCats.list[0].label, '▲ Groceries');
  assert.equal(s.yoyCats.list[0].value, groceriesNow - groceriesThen);
  assert.match(s.yoyShop.title, /Corner Market → Costco/);
  assert.equal(s.yoyIncome.value, Math.round(((12 * 3000) / (10 * 3000) - 1) * 100));
  // all time: income from 2028 history and both years of transactions; spending since March 2029
  assert.equal(s.allIncome.value, 20000 + 10 * 3000 + 12 * 3000);
  assert.match(s.allSpend.kicker, /since March 2029/);
  assert.ok(s.allFood);
  assert.ok(s.yoyFood.list.some((l) => /^Milk/.test(l.label)));
  assert.equal(s.newFav.title, 'Sweet Pepper');
  assert.equal(s.breakup.title, 'You and Tobleron 750');
  assert.ok(!s.yoyFood.list.some((l) => /^Eggs/.test(l.label))); // no eggs last year: nothing to compare
});

test('nothing to compare: no year-over-year or all-time cards', () => {
  const ids = wrapped(sample(), { year: 2030, today: '2030-12-31' }).slides.map((x) => x.id);
  assert.ok(!ids.some((id) => /^(yoy|all)/.test(id)));
});

test('orange cheddar is cheese; oranges and orange juice are not', () => {
  assert.equal(foodOf('ORANGE CHEDDAR 700G'), 'cheese');
  assert.equal(foodOf('KS MED ORANGE CHED'), 'cheese');
  assert.equal(foodOf('NAVEL ORANGES 3LB'), null);
  assert.equal(foodOf('ORANGE JUICE 1.75L'), null);
});
