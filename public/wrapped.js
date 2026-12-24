// Year in review ("Wrapped"): the year's spending turned into a run of fun facts.
// Pure functions (no DOM) so they can be tested in Node.
//
// Two sources:
// - bank transactions: where the money went, how often, which shops, which days;
// - receipt lines: what was actually bought (litres of milk, metres of cucumber...).
// Receipts only cover some trips, so grocery facts say how much of the grocery money they cover
// and, when it's well short of all of it, also give an estimate for the whole year at the same rate.
// Every guess (a cucumber's length, the price of gas) is a named constant and is shown on the slide.

import { enrich, shopName, money } from './finance.js?v=25';
import { normItem, parseSize, prefKey, qtyOf, itemKey } from './prices.js?v=2';
import { FROM as GAS_FROM, CENTS as GAS_CENTS } from './gas-data.js?v=1';
import { taxPlan } from './tax.js?v=9';
import { incomeByYear, yearOverYear } from './compare.js?v=2';

// ---------- guesses, shown on the slides that use them ----------
export const GUESS = {
  cucumberM: 0.33, // an English cucumber from Costco is about 33 cm (13 in) long
  costcoCukesPerPack: 3, // Costco sells English cucumbers three to a pack
  cukePrice: 2.5, // one English cucumber at a supermarket, when the line doesn't say how many
  milkL: 4, // a bag or jug of milk, when the line doesn't say
  eggPrice: 0.42, // one egg, to count eggs in a carton when the line doesn't say how many
  butterKg: 0.454, // a brick of butter
  bananaPerLb: 0.85, // supermarket bananas, by the pound
  bananaLb: 0.4, // one banana
  costcoBananaLb: 3, // Costco's bag
  bananaM: 0.18, // one banana, tip to tip
  clementinesPerBox: 25, // a Costco box of clementines (2.27 kg)
  pepperPack: 6, // a pack of sweet peppers
  canM: 0.11, // a standard can, standing up
  litresPer100km: 9, // a typical car, until you name yours in Settings
  glassL: 0.25, // a glass of milk
  cowLPerDay: 30, // what a dairy cow gives in a day
  henEggsPerYear: 300, // what a laying hen lays in a year
  stickKg: 0.113, // a stick of butter
  earthKm: 40075, // around the equator
};

const sum = (xs, f = (x) => x) => xs.reduce((s, x) => s + (f(x) || 0), 0);
const DAY = 864e5;
const dayNum = (d) => Math.round(new Date(`${d}T12:00:00Z`) / DAY);
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const weekday = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-CA')} ${n === 1 ? one : many}`;
const round = (n, d = 0) => Math.round(n * 10 ** d) / 10 ** d;
const titleCase = (s) => String(s || '').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).trim();

// ---------- what a receipt line is ----------
// [id, regex, not] → the line counts toward that food
const FOODS = {
  milk: [/\bMILK\b|MILK2|2%\s?MF|1%\s?MF|PARTLY SKIM|\bHOMO\b|LAC FREE (1|2|3|SKIM)/, /CHOC|ALMOND|\bOAT|SOY|COCONUT|CONDENS|CREAM|YOG|BAR|POWDER/],
  cucumber: [/CUCUMBER|\bCUKE/, /PICKLE|DILL|SEED/],
  eggs: [/\bEGGS?\b/, /NOODLE|NDLE|NOG|ROLL|SALAD/],
  butter: [/\bBUTTER\b|\bBTR\b/, /PEANUT|ALMOND|\bNUT|CHICKEN|CUP|POPCORN|MILK|SCOTCH|CROISS|COOKIE/],
  banana: [/BANANA/, /CHIP|BREAD|MUFFIN|DRIED|LOAF/],
  clementine: [/CLEMENTINE|MANDARIN/, /JUICE/],
  pepper: [/SWEET PEPPER|PEP MIX|COLOU?RD PEPPERS|PEPPERS RED|BELL PEP/, /BLACK|PEPPERCORN|JALAP|JALEP|HOT/],
  cans: [/\bBEANS?\b|CHCK PEAS|CHICK PEAS|KIDNY|PEAS BLACKEYE|WHL TOMATO|PLUM TOMATO|TOM PASTE/, /GREEN BEAN|COFFEE|JELLY|VANILLA/],
  // orange cheddar is cheese ("ORANGE CHED"); oranges on their own aren't
  cheese: [/CHEESE|CHEDDAR|\bCHED\b|\bCHD\b|BRIE|GOUDA|FETA|MOZZ|\bCHS\b|CHSE|PARMESAN|HAVARTI|JACK\b/, /MAC|CAKE|STRING/],
  garlic: [/GARLIC/, /POWDER|SALT|BREAD|NAAN|SAUCE/],
  cilantro: [/CILANTRO|CORIANDER/, /SEED|GROUND/],
  rotisserie: [/ROTI(SSERIE)? CHICKEN|ROTI CHKN/, /ROTI\b(?! CHICKEN)/],
};
export function foodOf(name) {
  const n = normItem(name);
  for (const [id, [re, not]] of Object.entries(FOODS)) if (re.test(n) && !(not && not.test(n))) return id;
  return null;
}
const isCostco = (store) => /costco/i.test(store || '');

// How much of a food one receipt line is, in the food's own unit, and whether it came from a guess.
// prefs: the price book's saved sizes ({ store, item, size, unit }).
export function lineAmount(food, line, store, pref) {
  const qty = qtyOf(line.name);
  const parsed = parseSize(line.name);
  const amt = Math.abs(line.amount);
  switch (food) {
    case 'milk': {
      if (pref?.size && pref.unit === 'L') return { n: pref.size * qty, guessed: false };
      if (parsed?.unit === 'L') return { n: parsed.size * qty, guessed: false };
      return { n: (/LAC FREE/i.test(line.name) ? 2 : GUESS.milkL) * qty, guessed: true };
    }
    case 'cucumber': {
      if (parsed?.unit === 'each') return { n: parsed.size * qty, guessed: false };
      if (isCostco(store)) return { n: GUESS.costcoCukesPerPack * qty, guessed: true };
      return { n: Math.max(1, Math.round(amt / GUESS.cukePrice)), guessed: true };
    }
    case 'eggs': {
      if (pref?.size && pref.unit === 'each') return { n: pref.size * qty, guessed: false };
      if (parsed?.unit === 'each') return { n: parsed.size * qty, guessed: false };
      return { n: Math.max(6, Math.round(amt / GUESS.eggPrice / 6) * 6), guessed: true };
    }
    case 'butter': {
      if (parsed?.unit === 'kg') return { n: parsed.size * qty, guessed: false };
      return { n: GUESS.butterKg * qty, guessed: true };
    }
    case 'banana': {
      if (isCostco(store)) return { n: (GUESS.costcoBananaLb / GUESS.bananaLb) * qty, guessed: true };
      return { n: amt / GUESS.bananaPerLb / GUESS.bananaLb, guessed: true };
    }
    case 'clementine': return { n: (isCostco(store) ? GUESS.clementinesPerBox : parsed?.unit === 'each' ? parsed.size : 12) * qty, guessed: true };
    case 'pepper': return { n: (parsed?.unit === 'each' ? parsed.size : isCostco(store) ? GUESS.pepperPack : 3) * qty, guessed: !parsed };
    default: return { n: qty, guessed: false }; // a line is one thing (a can, a bunch, a chicken)
  }
}

// ---------- shops ----------
const NOT_A_SHOP = /E[\s-]?TRANSFER|INTERAC|PAYMENT|SERVICE FEE|\bFEE\b|RENT\b|NSLSC|STUDENT|^\s*$/i;
function shopOf(t, names) {
  if (/COSTCO GAS/i.test(t.description)) return 'Costco Gas';
  const named = shopName(t, names);
  if (named) return named;
  const key = t.shop_key || '';
  return NOT_A_SHOP.test(key) || NOT_A_SHOP.test(t.description || '') ? '' : titleCase(key);
}

const COFFEE = /TIM ?HORTON|STARBUCKS|COFFEE|CAFE|ESPRESSO|SECOND CUP|BLENZ|WAVES|JJ BEAN|BREWS?\b/i;
const STREAMING = /SPOTIFY|NETFLIX|DISNEY|CRAVE|APPLE\.COM\/BILL|APPLE MUSIC|YOUTUBE|PRIME VIDEO|PARAMOUNT|AUDIBLE/i;
// ---------- gas ----------
// the province a card purchase names at the end ("... SOMETOWN BC"). Some banks run it into the town
// ("SOMETOWNBC"); that form is only trusted for codes that rarely end a word, so a town like "...SON" isn't Ontario.
export function provinceOf(description) {
  const d = String(description || '').toUpperCase().trim();
  const m = d.match(/(?:^|[\s,.])(BC|AB|SK|MB|ON|QC|NB|NS|PE|NL|YT|NT|NU)$/) || d.match(/[A-Z]{3}(BC|AB|SK|MB|QC|NB|NL|YT|NU)$/);
  return m ? m[1] : null;
}
// average price of regular gas that month in that province, in dollars a litre (the latest month known if it's later)
export function gasPrice(province, month) {
  const row = GAS_CENTS[province] || GAS_CENTS.CA;
  const [fy, fm] = GAS_FROM.split('-').map(Number), [y, m] = month.split('-').map(Number);
  let i = Math.min(row.length - 1, Math.max(0, (y - fy) * 12 + (m - fm)));
  while (i > 0 && row[i] == null) i--;
  return row[i] / 100;
}
// Litres bought: each fill-up divided by that month's price where it was bought. A fill-up that doesn't name
// a province takes the one named by the nearest fill-up within two days (same trip), else your home province.
export function gasLitres(fills, home = 'BC') {
  const named = fills.map((t) => ({ t, p: provinceOf(t.description) })).filter((x) => x.p);
  return fills.map((t) => {
    let p = provinceOf(t.description);
    if (!p) {
      const near = named.map((x) => ({ ...x, d: Math.abs(dayNum(x.t.date) - dayNum(t.date)) })).filter((x) => x.d <= 2).sort((a, b) => a.d - b.d)[0];
      p = near ? near.p : home;
    }
    const price = gasPrice(GAS_CENTS[p] ? p : 'CA', t.date.slice(0, 7));
    return { t, province: p, price, litres: t.amount / price };
  });
}

const FLIGHT = /UNITED AIR|AIR ?CAN|WESTJET|FLAIR|PORTER|SWOOP|LYNX|ALASKA AIR|DELTA AIR|AMERICAN AIR/i;

// ---------- comparisons ----------
const LENGTHS = [[1.8, 'a tall person'], [5.5, 'a giraffe'], [12, 'a school bus'], [25, 'a blue whale'], [61, 'a hockey rink'], [110, 'a football field'], [330, 'the Eiffel Tower']];
function lengthLike(m) {
  const [len, what] = LENGTHS.reduce((best, x) => (Math.abs(Math.log(m / x[0])) < Math.abs(Math.log(m / best[0])) ? x : best));
  const times = m / len;
  return times >= 0.85 && times < 1.2 ? `about as long as ${what}` : times >= 1.2 ? `${round(times, times < 10 ? 1 : 0)}× the length of ${what}` : `${Math.round(times * 100)}% of the length of ${what}`;
}

/**
 * The year's facts as slides.
 * data: what /api/data returns. opts: { year, today (YYYY-MM-DD) }.
 * Each slide: { id, theme, kicker, value, fmt ('money' | 'int' | 'dec1' | 'text'), unit, title, body, note, list }
 */
export function wrapped(data, { year, today } = {}) {
  const all = enrich(data);
  const y = String(year);
  const inYear = all.filter((t) => t.date.startsWith(y));
  const names = new Map((data.shopNames || []).map((s) => [s.key, s.name]));
  const spend = inYear.filter((t) => t.kind === 'expense' && t.role === 'spending' && t.own + t.big > 0);
  const spent = (t) => t.own + t.big;
  const total = sum(spend, spent);
  const out = { year: +year, slides: [], enough: spend.length >= 20 };
  if (!out.enough) return out;
  const S = (s) => out.slides.push(s);

  const first = `${y}-01-01`;
  // a year still under way counts up to today
  const lastDay = today && today.startsWith(y) ? today : `${y}-12-31`;
  const days = dayNum(lastDay) - dayNum(first) + 1;
  const partial = lastDay < `${y}-12-31`;

  // ----- intro + the big number -----
  S({ id: 'intro', theme: 0, kicker: `${y} Wrapped`, value: null, fmt: 'text', title: `Your ${y} in money`, body: `${plural(spend.length, 'purchase')} later, here's what your year looked like.${partial ? ` (So far: up to ${new Date(`${lastDay}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'long', day: 'numeric', timeZone: 'UTC' })}.)` : ''}` });
  S({ id: 'total', theme: 1, kicker: 'All in, you spent', value: total, fmt: 'money', title: '', body: `That's ${money(total / days)} a day, or ${money(total / days / 16, 2)} for every hour you were awake.`, note: 'Rent and bills count; money someone paid you back, giving and income tax don\'t.' });
  const hours = (days * 24) / spend.length;
  S({ id: 'taps', theme: 2, kicker: 'You paid for something', value: spend.length, fmt: 'int', unit: 'times', title: '', body: hours < 24 ? `About once every ${round(hours, 1)} hours.` : `About once every ${round(hours / 24, 1)} days.` });

  // ----- categories -----
  const byCat = new Map();
  for (const t of spend) { const n = t.cat?.name || 'Uncategorized'; byCat.set(n, (byCat.get(n) || 0) + spent(t)); }
  const cats = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
  S({ id: 'categories', theme: 3, kicker: 'Your top categories', value: null, fmt: 'text', title: cats[0][0], body: `${Math.round((cats[0][1] / total) * 100)}% of everything you spent went to ${cats[0][0].toLowerCase()}.`, list: cats.slice(0, 5).map(([label, v]) => ({ label, value: v, fmt: 'money' })) });

  // ----- shops -----
  const shops = new Map();
  for (const t of spend) {
    const n = shopOf(t, names);
    if (!n) continue;
    const s = shops.get(n) || { name: n, visits: 0, total: 0, days: new Set() };
    s.total += spent(t); s.days.add(t.date); s.visits = s.days.size; shops.set(n, s);
  }
  const topShops = [...shops.values()].sort((a, b) => b.visits - a.visits || b.total - a.total);
  if (topShops.length) {
    const top = topShops[0];
    S({ id: 'topShop', theme: 4, kicker: 'Your #1 shop', value: null, fmt: 'text', title: top.name, body: `You shopped there on ${top.visits} different days and spent ${money(top.total)}: once every ${round(days / top.visits, 1)} days.`, list: topShops.slice(0, 5).map((s) => ({ label: s.name, value: s.visits, fmt: 'int', unit: 'days' })) });
  }

  // ----- Costco: trips, and whether the Executive upgrade paid for itself -----
  const costco = spend.filter((t) => /COSTCO/i.test(t.description) && !/COSTCO GAS/i.test(t.description));
  const upgrade = (data.receipts || []).flatMap((r) => (r.date?.startsWith(y) && isCostco(r.store) ? (r.items || []).filter((i) => /EXEC/i.test(i.name) && /UPG|MEMB/i.test(i.name)).map((i) => ({ ...i, date: r.date })) : []))[0];
  if (costco.length >= 3) {
    const trips = new Set(costco.map((t) => t.date)).size;
    let body = `${plural(trips, 'Costco run')}, ${money(sum(costco, spent))} in all, ${money(sum(costco, spent) / trips)} a trip.`;
    let note;
    if (upgrade) {
      const since = sum(costco.filter((t) => t.date >= upgrade.date), spent);
      const span = Math.max(1, dayNum(lastDay) - dayNum(upgrade.date) + 1);
      const back = since * 0.02, perYear = (back / span) * 365;
      body += ` Since the Executive upgrade, the 2% back comes to about ${money(back, 2)}: ${perYear >= upgrade.amount ? `on pace for ${money(perYear)} a year, more than the ${money(upgrade.amount, 2)} it cost.` : `on pace for ${money(perYear)} a year, short of the ${money(upgrade.amount, 2)} it cost.`}`;
      note = 'The 2% is on warehouse purchases (not gas), before tax; this counts what the bank shows.';
    }
    S({ id: 'costco', theme: 5, kicker: 'Costco', value: trips, fmt: 'int', unit: 'trips', title: '', body, note });
  }

  // ----- biggest purchase, busiest day, months -----
  const biggest = spend.reduce((a, b) => (spent(b) > spent(a) ? b : a));
  const bigName = biggest.note?.split(/[.·]/)[0].trim() || shopOf(biggest, names) || titleCase(biggest.description);
  S({ id: 'biggest', theme: 6, kicker: 'Your biggest single purchase', value: spent(biggest), fmt: 'money', title: bigName, body: `On ${new Date(`${biggest.date}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })}.` });

  const wdCount = Array(7).fill(0), wdMoney = Array(7).fill(0);
  for (const t of spend) { wdCount[weekday(t.date)]++; wdMoney[weekday(t.date)] += spent(t); }
  const busiest = wdCount.indexOf(Math.max(...wdCount));
  const weekendShare = (wdMoney[0] + wdMoney[6]) / total;
  S({ id: 'weekday', theme: 7, kicker: 'Your shopping day', value: null, fmt: 'text', title: `${WEEKDAYS[busiest]}s`, body: `You bought something ${plural(wdCount[busiest], 'time')} on a ${WEEKDAYS[busiest]}. Weekends took ${Math.round(weekendShare * 100)}% of the money.`, list: wdCount.map((n, i) => ({ label: WEEKDAYS[i].slice(0, 3), value: n, fmt: 'int' })) });

  const months = Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`).filter((k) => `${k}-01` <= lastDay && (k < lastDay.slice(0, 7) || !partial));
  const everyday = (k) => sum(spend.filter((t) => t.month === k), (t) => t.own);
  if (months.length >= 3) {
    const vals = months.map((k) => [k, everyday(k)]);
    const hi = vals.reduce((a, b) => (b[1] > a[1] ? b : a)), lo = vals.reduce((a, b) => (b[1] < a[1] ? b : a));
    S({ id: 'months', theme: 0, kicker: 'Your biggest month', value: null, fmt: 'text', title: MONTH_NAMES[+hi[0].slice(5) - 1], body: `${money(hi[1])} of everyday spending. The calmest was ${MONTH_NAMES[+lo[0].slice(5) - 1]}, at ${money(lo[1])}.`, note: 'Big things that last years (a laptop, a camera) are left out here.' });
  }

  // ----- no-spend days -----
  // Only the days the records cover: to the last thing entered, not today, so days not entered yet don't count
  const spendDays = new Set(spend.map((t) => t.date));
  const dated = inYear.map((t) => t.date).filter((d) => d <= lastDay).sort();
  const coverTo = dated.length ? dated[dated.length - 1] : lastDay;
  const covered = dayNum(coverTo) - dayNum(first) + 1;
  let free = 0, streak = 0, best = 0, bestEnd = null, cal = '';
  for (let d = dayNum(first); d <= dayNum(coverTo); d++) {
    const iso = new Date(d * DAY).toISOString().slice(0, 10);
    if (spendDays.has(iso)) { streak = 0; cal += '0'; continue; }
    free++; streak++; cal += '1'; if (streak > best) { best = streak; bestEnd = iso; }
  }
  if (free) S({ id: 'nospend', theme: 1, kicker: 'No-spend days', value: free, fmt: 'int', unit: 'days', title: '', calendar: { start: first, days: cal }, body: `Days with nothing spent, counted across the year (not in a row). Your longest run in a row was ${plural(best, 'day')}${bestEnd ? `, ending ${new Date(`${bestEnd}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'long', day: 'numeric', timeZone: 'UTC' })}` : ''}.` });

  // ----- coffee, streaming, Amazon, gas, flights -----
  const coffee = spend.filter((t) => COFFEE.test(t.description));
  if (coffee.length >= 3) S({ id: 'coffee', theme: 2, kicker: 'Tea runs', value: coffee.length, fmt: 'int', unit: 'cups of tea', title: '', body: `${money(sum(coffee, spent), 2)} at the coffee shop, ${money(sum(coffee, spent) / coffee.length, 2)} a cup. Never coffee: always tea.` });

  const amazon = spend.filter((t) => /AMZN|AMAZON/i.test(t.description));
  if (amazon.length >= 5) S({ id: 'amazon', theme: 3, kicker: 'Amazon orders', value: amazon.length, fmt: 'int', unit: 'orders', title: '', body: `A box roughly every ${round(days / amazon.length, 1)} days, ${money(sum(amazon, spent))} in all.` });

  const streaming = spend.filter((t) => STREAMING.test(t.description));
  if (streaming.length >= 3) {
    const by = new Map(); for (const t of streaming) { const n = shopOf(t, names) || titleCase(t.shop_key); by.set(n, (by.get(n) || 0) + spent(t)); }
    S({ id: 'streaming', theme: 4, kicker: 'The soundtrack', value: sum(streaming, spent), fmt: 'money', title: '', body: `What music and streaming cost this year.`, list: [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([label, value]) => ({ label: label || 'Streaming', value, fmt: 'money' })) });
  }

  const gas = spend.filter((t) => /^gas$|fuel/i.test(t.cat?.name || ''));
  if (gas.length >= 3) {
    const car = data.settings?.car;
    const per100 = car?.l100 > 0 ? car.l100 : GUESS.litresPer100km;
    const home = data.me?.province || (data.users || []).find((u) => u.province)?.province || 'BC';
    const fills = gasLitres(gas.map((t) => ({ ...t, amount: spent(t) })), home);
    const litres = sum(fills, (f) => f.litres), km = (litres / per100) * 100;
    const dearest = fills.reduce((a, b) => (b.price > a.price ? b : a)), cheapest = fills.reduce((a, b) => (b.price < a.price ? b : a));
    const provs = [...new Set(fills.map((f) => f.province))];
    S({ id: 'gas', theme: 5, kicker: 'At the pump', value: Math.round(litres), fmt: 'int', unit: 'litres of gas', title: '', body: `${money(sum(gas, spent))} over ${plural(gas.length, 'fill-up')}: enough to drive ${car?.name ? `the ${car.name}` : 'a typical car'} about ${Math.round(km).toLocaleString('en-CA')} km, ${Math.round((km / GUESS.earthKm) * 100)}% of the way around the world. Gas ran from about ${money(cheapest.price, 2)} a litre (${MONTH_NAMES[+cheapest.t.date.slice(5, 7) - 1]}${provs.length > 1 ? `, ${cheapest.province}` : ''}) to ${money(dearest.price, 2)} (${MONTH_NAMES[+dearest.t.date.slice(5, 7) - 1]}${provs.length > 1 ? `, ${dearest.province}` : ''}).`, note: `Litres: each fill-up at that month's average price for regular in the province it was bought (Statistics Canada; BC uses Victoria's price). Distance: ${per100} L per 100 km${car?.name ? '' : ', a typical car (name yours in Settings)'}.` });
  }

  const flights = spend.filter((t) => FLIGHT.test(t.description));
  if (flights.length) S({ id: 'flights', theme: 6, kicker: 'Up in the air', value: flights.length, fmt: 'int', unit: flights.length === 1 ? 'airline charge' : 'airline charges', title: '', body: `${money(sum(flights, spent))} on flights and airline extras.` });

  // ----- giving, debt, saving -----
  const giving = sum(inYear, (t) => t.giving);
  const earned = sum(inYear, (t) => t.earned);
  if (giving > 0) S({ id: 'giving', theme: 7, kicker: 'You gave', value: giving, fmt: 'money', title: '', body: earned ? `${Math.round((giving / earned) * 100)}% of what you earned.` : 'Thank you.' });
  const debt = spend.filter((t) => /debt|loan/i.test(t.cat?.name || ''));
  if (debt.length) S({ id: 'debt', theme: 0, kicker: 'Debt paid down', value: sum(debt, spent), fmt: 'money', title: '', body: `${plural(debt.length, 'payment')}. Every one of them makes next year lighter.` });
  // ----- what you made, the tax on it, and what you saved -----
  // Business income comes in with no tax taken off: the app's own estimate (federal + provincial income tax and
  // CPP, the one the tithe uses) is taken off it. Pay that arrives with tax already off counts as is.
  if (earned > 0) {
    const asOf = inYear.reduce((m, t) => (t.date > m ? t.date : m), '');
    const owners = [...new Set((data.entities || []).map((e) => e.owner).filter(Boolean))];
    const plans = owners.map((person) => taxPlan(data, { person, year: +year, asOf })).filter(Boolean);
    const tax = sum(plans, (p) => p.setAsideSoFar);
    const takeHome = earned - tax;
    const byCat = new Map();
    for (const t of inYear.filter((x) => x.earned > 0)) { const n = t.cat?.name || 'Pay'; byCat.set(n, (byCat.get(n) || 0) + t.earned); }
    const months = Math.max(1, Math.min(12, (dayNum(lastDay) - dayNum(first) + 1) / 30.44));
    S({ id: 'made', theme: 1, kicker: 'You made', value: earned, fmt: 'money', title: '', body: tax > 0 ? `About ${money(tax)} of it goes to income tax and ${plans[0]?.country === 'US' ? 'self-employment tax' : 'CPP'}, leaving ${money(takeHome)} to take home: ${money(takeHome / months)} a month.` : `${money(earned / months)} a month.`, list: byCat.size > 1 ? [...byCat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([label, v]) => ({ label, value: v, fmt: 'money' })) : null, note: `${tax > 0 ? `Tax is the app's estimate for ${year} on business income (${plans.map((p) => `about ${Math.round(p.rate * 1000) / 10}%`).join(', ')} of it), counting your ${plans[0]?.country === 'US' ? 'retirement and health insurance' : 'RRSP and FHSA'} deductions. ` : ''}Pay that arrives with tax already taken off counts as it came in. Paybacks, refunds and other money in aren't counted.` });
    const saved = takeHome - total - giving;
    const rate = takeHome > 0 ? saved / takeHome : 0;
    S({ id: 'saved', theme: 2, kicker: 'You saved', value: Math.round(rate * 100), fmt: 'int', unit: '% of your take-home', title: '', body: saved >= 0 ? `${money(saved)} stayed with you after spending${giving ? ' and giving' : ''}. That's ${money(saved / months)} a month.` : `You spent ${money(-saved)} more than you took home.`, note: 'Take-home is what you made less the estimated tax. Everything you spent counts, big purchases too; tax payments don\'t, since the estimate already covers them.' });
  }

  // ----- groceries from receipts -----
  grocerySlides(data, y, all, S);

  // ----- this year against last year, and all time -----
  compareSlides(data, all, y, lastDay, partial, names, S);
  allTimeSlides(data, all, y, lastDay, names, S);

  // ----- personality + summary -----
  const persona = personality({ cats, topShops, coffee: coffee.length, amazon: amazon.length, flights: flights.length, total, weekendShare, free, days: covered });
  S({ id: 'persona', theme: 2, kicker: 'Your spending personality', value: null, fmt: 'text', title: persona.name, body: persona.why });
  S({ id: 'summary', theme: 3, kicker: `${y} Wrapped`, value: total, fmt: 'money', title: persona.name, body: 'spent this year', summary: { shops: topShops.slice(0, 5).map((s) => s.name), cats: cats.slice(0, 5).map(([n]) => n), purchases: spend.length, saved: out.slides.find((x) => x.id === 'saved')?.value ?? null, nospend: free } });
  return out;
}

function personality({ cats, topShops, coffee, amazon, flights, total, weekendShare, free, days }) {
  const top = (topShops[0]?.name || '').toLowerCase();
  const share = (re) => sum(cats.filter(([n]) => re.test(n)), ([, v]) => v) / total;
  if (/costco/.test(top)) return { name: 'The Bulk Buyer', why: `${topShops[0].name} was your most-visited shop. Why buy one when you can buy thirty-six?` };
  if (/amazon/.test(top) || amazon >= days / 7) return { name: 'The Doorstep Collector', why: `${amazon} Amazon orders. The delivery driver knows your name.` };
  if (flights >= 4 || share(/travel/i) > 0.1) return { name: 'The Jet-Setter', why: 'Travel took a real slice of the year.' };
  if (share(/going out|restaurant|dining|dates|entertain/i) > 0.15) return { name: 'The Social Butterfly', why: 'Nights out and good times were a big part of the year.' };
  if (coffee >= 50) return { name: 'The Tea Connoisseur', why: `${coffee} cups of tea from the coffee shop. Steeped in habit.` };
  if (share(/grocer/i) > 0.2) return { name: 'The Home Chef', why: 'Groceries beat eating out. Your kitchen was busy.' };
  if (free / days > 0.4) return { name: 'The Minimalist', why: `${free} of ${days} days with no spending at all (not in a row: in total).` };
  if (weekendShare > 0.45) return { name: 'The Weekend Warrior', why: 'Saturday and Sunday did most of the shopping.' };
  return { name: 'The Steady Planner', why: 'No wild swings: a year that went to plan.' };
}

// What one year's grocery receipts add up to: each food's amount, and how much of the grocery money they cover.
export function groceryStats(data, y, all) {
  const receipts = (data.receipts || []).filter((r) => r.date?.startsWith(y) && (r.items || []).length);
  const txById = new Map(all.map((t) => [t.id, t]));
  const grocer = /costco|superstore|save[\s-]?on|no ?frills|safeway|sobeys|walmart|freshco|t&t|whole foods|grocer|market|iga|foods\b/i;
  const groceryTx = all.filter((t) => t.date.startsWith(y) && /grocer/i.test(t.cat?.name || ''));
  const grocerySpend = sum(groceryTx, (t) => t.gross);
  const groceryReceipts = receipts.filter((r) => { const t = r.tx_id && txById.get(r.tx_id); return t ? /grocer/i.test(t.cat?.name || '') : grocer.test(r.store || ''); });
  if (!groceryReceipts.length) return null;
  const covered = sum(groceryReceipts, (r) => r.total);
  const coverage = grocerySpend > 0 ? Math.min(1, covered / grocerySpend) : 1;
  const scale = coverage < 0.9 && coverage >= 0.1 ? 1 / coverage : 1;
  const prefs = new Map((data.priceItems || []).map((p) => [prefKey(p.store, p.item), p]));
  const tally = {};
  const lines = [];
  for (const r of groceryReceipts) for (const i of r.items) {
    if (!(i.amount > 0) || /EXEC|MEMBERSHIP/i.test(i.name)) continue;
    lines.push({ ...i, store: r.store, date: r.date });
    const food = foodOf(i.name);
    if (!food) continue;
    const pref = prefs.get(prefKey(r.store, itemKey(i)));
    if (pref?.ignore) continue;
    const { n, guessed } = lineAmount(food, i, r.store, pref);
    const f = tally[food] || (tally[food] = { n: 0, lines: 0, money: 0, guessed: false });
    f.n += n; f.lines++; f.money += i.amount; f.guessed ||= guessed;
  }
  // months with grocery spending: what a per-month comparison between years divides by
  const months = new Set(groceryTx.map((t) => t.month)).size || 1;
  return { groceryReceipts, coverage, scale, tally, lines, months, est: (food) => (tally[food] ? tally[food].n * scale : 0) };
}

function grocerySlides(data, y, all, S) {
  const G = groceryStats(data, y, all);
  if (!G) return;
  const { groceryReceipts, coverage, scale, tally, lines } = G;
  const est = (n) => n * scale;
  const covNote = scale > 1 ? `Your receipts cover ${Math.round(coverage * 100)}% of the year's grocery money; the bigger number assumes the rest went the same way.` : 'Counted from your receipts.';
  const twoWay = (n, d, unit) => (scale > 1 ? `${round(n, d).toLocaleString('en-CA')} ${unit} on your receipts, about ${round(est(n), d).toLocaleString('en-CA')} for the whole year.` : `${round(n, d).toLocaleString('en-CA')} ${unit}.`);

  S({ id: 'groceryIntro', theme: 4, kicker: 'Now for the groceries', value: lines.length, fmt: 'int', unit: 'items on your receipts', title: '', body: `From ${plural(groceryReceipts.length, 'grocery receipt')}, ${new Set(lines.map((l) => itemKey(l))).size.toLocaleString('en-CA')} different things.`, note: covNote });

  const m = tally.milk;
  if (m) {
    const L = est(m.n);
    S({ id: 'milk', theme: 5, kicker: 'Got milk?', value: round(L), fmt: 'int', unit: 'litres of milk', title: '', body: `${twoWay(m.n, 0, 'litres')} That's ${Math.round(L / GUESS.glassL).toLocaleString('en-CA')} glasses, or ${round(L / GUESS.cowLPerDay, 1)} days of a dairy cow's work.`, note: `${m.guessed ? `A carton or bag with no size on the receipt counts as ${GUESS.milkL} L. ` : ''}${covNote}` });
  }
  const c = tally.cucumber;
  if (c) {
    const metres = est(c.n) * GUESS.cucumberM;
    S({ id: 'cucumber', theme: 6, kicker: 'Cucumber, end to end', value: round(metres, 1), fmt: 'dec1', unit: 'metres', title: '', body: `About ${Math.round(est(c.n))} English cucumbers laid end to end${scale > 1 ? ` (${Math.round(c.n)} on your receipts)` : ''}: ${lengthLike(metres)}.`, note: `An English cucumber from Costco is about ${GUESS.cucumberM * 100} cm long, ${GUESS.costcoCukesPerPack} to a pack. ${covNote}` });
  }
  const e = tally.eggs;
  if (e) {
    const n = est(e.n);
    S({ id: 'eggs', theme: 7, kicker: 'Eggs cracked', value: Math.round(n), fmt: 'int', unit: 'eggs', title: '', body: `${twoWay(e.n, 0, 'eggs')} That's ${n >= GUESS.henEggsPerYear ? `a whole year's work from ${round(n / GUESS.henEggsPerYear, 1)} hens` : `${Math.round((n / GUESS.henEggsPerYear) * 52)} weeks of one hen's work`}.`, note: `${e.guessed ? `A carton without a count is counted from its price (about ${money(GUESS.eggPrice, 2)} an egg). ` : ''}${covNote}` });
  }
  const b = tally.butter;
  if (b) S({ id: 'butter', theme: 0, kicker: 'Butter', value: round(est(b.n), 1), fmt: 'dec1', unit: 'kg', title: '', body: `${Math.round(est(b.n) / GUESS.stickKg)} sticks' worth. ${scale > 1 ? `(${round(b.n, 1)} kg on the receipts.)` : ''}`.trim(), note: covNote });
  const ban = tally.banana;
  if (ban) {
    const n = est(ban.n);
    S({ id: 'banana', theme: 1, kicker: 'Bananas', value: Math.round(n), fmt: 'int', unit: 'bananas', title: '', body: `Lined up, that's ${round(n * GUESS.bananaM, 1)} metres of banana for scale.`, note: `Counted from the price: about ${money(GUESS.bananaPerLb, 2)}/lb and ${GUESS.bananaLb} lb a banana; a Costco bag is ${GUESS.costcoBananaLb} lb. ${covNote}` });
  }
  const cl = tally.clementine, pe = tally.pepper, cans = tally.cans, cil = tally.cilantro, gar = tally.garlic, roti = tally.rotisserie;
  const produce = [
    cl && { label: 'Clementines', value: Math.round(est(cl.n)), fmt: 'int' },
    pe && { label: 'Sweet peppers', value: Math.round(est(pe.n)), fmt: 'int' },
    cil && { label: 'Bunches of cilantro', value: Math.round(est(cil.n)), fmt: 'int' },
    gar && { label: 'Garlic hauls', value: Math.round(est(gar.lines)), fmt: 'int' },
    roti && { label: 'Rotisserie chickens', value: Math.round(est(roti.n)), fmt: 'int' },
  ].filter(Boolean);
  if (produce.length >= 2) S({ id: 'produce', theme: 2, kicker: 'The produce aisle', value: null, fmt: 'text', title: 'Fresh picks', body: gar ? `With that much garlic, no vampire came near your place.` : 'Eat your vegetables: you did.', list: produce, note: `Clementines: ${GUESS.clementinesPerBox} to a Costco box. Peppers: ${GUESS.pepperPack} to a pack. ${covNote}` });
  if (cans) S({ id: 'cans', theme: 3, kicker: 'The pantry', value: Math.round(est(cans.n)), fmt: 'int', unit: 'cans of beans and tomatoes', title: '', body: `Stacked up, a tower ${round(est(cans.n) * GUESS.canM, 1)} m tall.`, note: covNote });
  const ch = tally.cheese;
  if (ch) S({ id: 'cheese', theme: 4, kicker: 'Say cheese', value: ch.money, fmt: 'money', title: '', body: `${plural(ch.lines, 'cheese')} on your receipts${scale > 1 ? `, about ${money(est(ch.money))} at that rate for the year` : ''}.`, note: covNote });

  // the item you came back for most: your "top song"
  const by = new Map();
  for (const l of lines) {
    const k = `${String(l.store || '').toLowerCase()}|${itemKey(l)}`;
    const v = by.get(k) || { name: titleCase(l.name.replace(/\(.*?\)/g, '')), store: l.store, trips: new Set(), money: 0 };
    v.trips.add(l.date); v.money += l.amount; by.set(k, v);
  }
  const ranked = [...by.values()].filter((v) => !/FEE|DEPOSIT/i.test(v.name)).sort((a, b) => b.trips.size - a.trips.size || b.money - a.money);
  if (ranked[0]?.trips.size >= 2) S({ id: 'topItem', theme: 5, kicker: 'Your song of the year', value: null, fmt: 'text', title: ranked[0].name, body: `On repeat: on ${plural(ranked[0].trips.size, 'receipt')} from ${ranked[0].store}.`, list: ranked.slice(0, 5).map((v) => ({ label: v.name, value: v.trips.size, fmt: 'int', unit: 'times' })) });

  // what kind of thing the grocery money went to (receipt item kinds)
  const kinds = new Map();
  for (const l of lines) { const k = l.subcategory || 'Other'; if (k !== 'Other') kinds.set(k, (kinds.get(k) || 0) + l.amount); }
  const kindTotal = sum([...kinds.values()]);
  const snacks = [...kinds.entries()].find(([k]) => /snack|sweet|treat/i.test(k));
  if (kinds.size >= 3) S({ id: 'kinds', theme: 6, kicker: 'Where the grocery money went', value: null, fmt: 'text', title: [...kinds.entries()].sort((a, b) => b[1] - a[1])[0][0], body: snacks ? `Snacks and sweets got ${Math.round((snacks[1] / kindTotal) * 100)}% of the receipt money. No judgement.` : 'By kind of item, from your receipts.', list: [...kinds.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([label, v]) => ({ label, value: Math.round((v / kindTotal) * 100), fmt: 'int', unit: '%' })) });
}

// ---------- this year against last year ----------
const FOOD_LABEL = { milk: ['Milk', 'L', 1], cucumber: ['Cucumbers', '', 0], eggs: ['Eggs', '', 0], butter: ['Butter', 'kg', 1], banana: ['Bananas', '', 0], clementine: ['Clementines', '', 0], cans: ['Cans of beans and tomatoes', '', 0] };
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const spendOf = (t) => (t.kind === 'expense' && t.role === 'spending' ? t.own + t.big : 0);
const pctChange = (now, then) => (then > 0 ? now / then - 1 : null);
const upDown = (p) => (p >= 0 ? `${Math.round(p * 100)}% more` : `${Math.round(-p * 100)}% less`);

function compareSlides(data, all, y, lastDay, partial, names, S) {
  const prevY = String(+y - 1);
  // months over in both years: a month still going is left out, and so is any month last year has no data for
  const curMonth = lastDay.slice(5, 7);
  const spendIn = (yy) => all.filter((t) => t.date.startsWith(yy) && spendOf(t) > 0);
  const now = spendIn(y), then = spendIn(prevY);
  const has = (list) => new Set(list.map((t) => t.month.slice(5)));
  const nowM = has(now), thenM = has(then);
  const months = [...nowM].filter((m) => thenM.has(m) && (m < curMonth || !partial)).sort();

  if (then.length >= 20 && months.length >= 2) {
    const inMonths = (list) => list.filter((t) => months.includes(t.month.slice(5)));
    const a = sum(inMonths(now), spendOf), b = sum(inMonths(then), spendOf);
    const span = months.length === 12 ? 'all year' : months.length === +months.at(-1) - +months[0] + 1 ? `${MONTH_SHORT[+months[0] - 1]} to ${MONTH_SHORT[+months.at(-1) - 1]}` : `the ${months.length} months both years have`;
    const p = pctChange(a, b);
    S({ id: 'yoySpend', theme: 3, kicker: `Compared with ${prevY}`, value: Math.abs(Math.round(p * 100)), fmt: 'int', unit: p >= 0 ? '% more spending' : '% less spending', title: '', body: `${span[0].toUpperCase()}${span.slice(1)}, you spent ${money(a)}, against ${money(b)} over the same months of ${prevY}.`, note: 'Only months both years have data for are compared.' });

    // the categories that moved most
    const byCat = (list) => { const m = new Map(); for (const t of inMonths(list)) { const n = t.cat?.name || 'Uncategorized'; m.set(n, (m.get(n) || 0) + spendOf(t)); } return m; };
    const A = byCat(now), B = byCat(then);
    const moves = [...new Set([...A.keys(), ...B.keys()])].map((n) => ({ n, d: (A.get(n) || 0) - (B.get(n) || 0) })).filter((x) => Math.abs(x.d) >= 50).sort((x, z) => z.d - x.d);
    const ups = moves.filter((x) => x.d > 0).slice(0, 3), downs = moves.filter((x) => x.d < 0).slice(-3).reverse();
    if (ups.length || downs.length) {
      const top = ups[0] || downs[0];
      S({ id: 'yoyCats', theme: 4, kicker: 'What changed', value: null, fmt: 'text', title: `${top.n} ${top.d > 0 ? 'up' : 'down'} ${money(Math.abs(top.d))}`, body: `The biggest moves against the same months of ${prevY}.`, list: [...ups, ...downs].map((x) => ({ label: `${x.d > 0 ? '▲' : '▼'} ${x.n}`, value: x.d, fmt: 'money' })) });
    }

    // did the favourite shop change?
    const topShop = (list) => { const m = new Map(); for (const t of list) { const n = shopOf(t, names); if (!n) continue; (m.get(n) || m.set(n, new Set()).get(n)).add(t.date); } return [...m.entries()].map(([n, d]) => ({ n, v: d.size })).sort((p1, p2) => p2.v - p1.v)[0]; };
    const tn = topShop(inMonths(now)), tt = topShop(inMonths(then));
    if (tn && tt) S({ id: 'yoyShop', theme: 5, kicker: `Your #1 shop, ${prevY} vs ${y}`, value: null, fmt: 'text', title: tn.n === tt.n ? `Still ${tn.n}` : `${tt.n} → ${tn.n}`, body: tn.n === tt.n ? `Loyal: ${tn.v} days this year, ${tt.v} last year, over the same months.` : `Last year ${tt.n} won with ${tt.v} days. This year ${tn.n} took over with ${tn.v}.` });
  }

  // groceries a month, this year against last
  const G = groceryStats(data, y, all), P = groceryStats(data, prevY, all);
  if (G && P) {
    const rows = Object.entries(FOOD_LABEL).filter(([f]) => G.tally[f] && P.tally[f]).map(([f, [label, unit, d]]) => {
      const a = G.est(f) / G.months, b = P.est(f) / P.months;
      return { label, a, b, unit, d, p: pctChange(a, b) };
    });
    if (rows.length >= 2) {
      const big = rows.reduce((x, z) => (Math.abs(z.p) > Math.abs(x.p) ? z : x));
      S({ id: 'yoyFood', theme: 6, kicker: `The kitchen, ${prevY} vs ${y}`, value: null, fmt: 'text', title: `${big.label}: ${upDown(big.p)}`, body: `A month, against a month of ${prevY}.`, list: rows.map((r) => ({ label: `${r.label}${r.unit ? ` (${r.unit})` : ''}`, value: r.a, fmt: r.d ? 'dec1' : 'int', unit: `was ${round(r.b, r.d)}` })), note: 'Per month of grocery shopping, each year scaled up the same way from its receipts.' });
    }
  }

  // a new favourite (bought most this year, never last year) and a breakup (a regular last year, gone this year)
  if (G && P && P.lines.length >= 20) {
    const name = (l) => normItem(l.name).replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim();
    const counts = (lines) => { const m = new Map(); for (const l of lines) { if (/FEE|DEPOSIT/i.test(l.name)) continue; const k = name(l); const v = m.get(k) || { k, days: new Set(), money: 0 }; v.days.add(l.date); v.money += l.amount; m.set(k, v); } return m; };
    const A = counts(G.lines), B = counts(P.lines);
    const fresh = [...A.values()].filter((v) => !B.has(v.k) && v.days.size >= 2).sort((x, z) => z.days.size - x.days.size || z.money - x.money)[0];
    if (fresh) S({ id: 'newFav', theme: 7, kicker: 'New favourite of the year', value: null, fmt: 'text', title: titleCase(fresh.k), body: `Never on a ${prevY} receipt. This year: ${plural(fresh.days.size, 'trip')}, ${money(fresh.money, 2)}.` });
    const gone = [...B.values()].filter((v) => !A.has(v.k) && v.days.size >= 3).sort((x, z) => z.days.size - x.days.size || z.money - x.money)[0];
    if (gone) S({ id: 'breakup', theme: 3, kicker: 'Breakup of the year', value: null, fmt: 'text', title: `You and ${titleCase(gone.k)}`, body: `Bought on ${plural(gone.days.size, 'trip')} in ${prevY}, not once this year. It happens.` });
  }

  // income against the same point last year, for each source both years have
  const throughMonth = +curMonth - 1 - (partial ? 1 : 0);
  if (throughMonth >= 0) {
    const earnedCats = data.categories.filter((c) => c.kind === 'income' && c.role === 'earned');
    const rows = earnedCats.map((c) => {
      const yy = yearOverYear(incomeByYear({ transactions: data.transactions, history: data.incomeHistory || [], categoryId: c.id }), { currentYear: +y, throughMonth });
      const r = yy.find((x) => x.year === +y);
      return r && r.prevSamePoint ? { name: c.name, now: r.partial ? r.cum[throughMonth] : r.total, then: r.prevSamePoint, growth: r.growth } : null;
    }).filter(Boolean);
    if (rows.length) {
      const a = sum(rows, (r) => r.now), b = sum(rows, (r) => r.then), p = pctChange(a, b);
      const through = throughMonth === 11 ? 'over the year' : `by the end of ${MONTH_NAMES[throughMonth]}`;
      S({ id: 'yoyIncome', theme: 7, kicker: `Income vs ${prevY}`, value: Math.abs(Math.round(p * 100)), fmt: 'int', unit: p >= 0 ? '% more' : '% less', title: '', body: `${rows.length === 1 ? rows[0].name : 'Your income'} brought in ${money(a)} ${through}, against ${money(b)} by then in ${prevY}.`, list: rows.length > 1 ? rows.map((r) => ({ label: r.name, value: Math.round(r.growth * 100), fmt: 'int', unit: '%' })) : null, note: `Only income recorded in both years is compared${(data.incomeHistory || []).length ? ', including the pay history you imported' : ''}.` });
    }
  }
}

// ---------- all time ----------
function allTimeSlides(data, all, y, lastDay, names, S) {
  const upTo = all.filter((t) => t.date <= lastDay);
  // income: every year the app knows, from transactions or imported history
  const earnedCats = data.categories.filter((c) => c.kind === 'income' && c.role === 'earned');
  const years = new Map();
  for (const c of earnedCats) for (const r of incomeByYear({ transactions: upTo, history: (data.incomeHistory || []).filter((h) => h.month <= lastDay.slice(0, 7)), categoryId: c.id })) years.set(r.year, (years.get(r.year) || 0) + r.total);
  const yrs = [...years.entries()].filter(([, v]) => v > 0).sort((a, b) => a[0] - b[0]);
  if (yrs.length >= 2) {
    const tot = sum(yrs, ([, v]) => v);
    const best = yrs.reduce((a, b) => (b[1] > a[1] ? b : a));
    S({ id: 'allIncome', theme: 0, kicker: 'All time', value: tot, fmt: 'money', title: '', body: `What you've made since ${yrs[0][0]}. Your best year: ${best[0]}, at ${money(best[1])}.`, list: yrs.slice(-5).map(([yr, v]) => ({ label: String(yr), value: v, fmt: 'money' })), note: `Before tax. ${(data.incomeHistory || []).length ? 'Years before your bank data come from the pay history you imported, so they only include what it covers.' : ''}`.trim() });
  }
  // spending: only once there's more than this year
  const spend = upTo.filter((t) => spendOf(t) > 0);
  const first = spend.reduce((m, t) => (t.date < m ? t.date : m), lastDay);
  if (first.slice(0, 4) < y && spend.length >= 40) {
    const shops = new Map();
    for (const t of spend) { const n = shopOf(t, names); if (!n) continue; (shops.get(n) || shops.set(n, new Set()).get(n)).add(t.date); }
    const top = [...shops.entries()].map(([n, d]) => ({ n, v: d.size })).sort((a, b) => b.v - a.v)[0];
    const big = spend.reduce((a, b) => (spendOf(b) > spendOf(a) ? b : a));
    const since = new Date(`${first}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    S({ id: 'allSpend', theme: 1, kicker: `All time, since ${since}`, value: sum(spend, spendOf), fmt: 'money', title: '', body: `${plural(spend.length, 'purchase')}.${top ? ` Your all-time #1 shop is ${top.n}, on ${top.v} different days.` : ''} Biggest ever: ${big.note?.split(/[.·]/)[0].trim() || shopOf(big, names) || titleCase(big.description)}, ${money(spendOf(big))}.` });
    // lifetime groceries
    const gYears = [...new Set((data.receipts || []).map((r) => r.date?.slice(0, 4)).filter((yy) => yy && yy <= y))];
    if (gYears.length >= 2) {
      const stats = gYears.map((yy) => groceryStats(data, yy, all)).filter(Boolean);
      const tot = (f) => sum(stats, (G) => G.est(f));
      const list = [
        tot('milk') && { label: 'Litres of milk', value: tot('milk'), fmt: 'int' },
        tot('cucumber') && { label: 'Metres of cucumber', value: tot('cucumber') * GUESS.cucumberM, fmt: 'dec1' },
        tot('eggs') && { label: 'Eggs', value: tot('eggs'), fmt: 'int' },
        tot('banana') && { label: 'Bananas', value: tot('banana'), fmt: 'int' },
      ].filter(Boolean);
      if (list.length >= 2) S({ id: 'allFood', theme: 2, kicker: 'All-time groceries', value: null, fmt: 'text', title: `Since ${gYears.sort()[0]}`, body: 'Everything your receipts add up to, each year scaled up the same way.', list });
    }
  }
}
