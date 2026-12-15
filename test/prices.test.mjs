import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSize, guessProduct, priceObservations, priceBook, overpaid, storeSavings, qtyOf, itemKey } from '../public/prices.js';

test('sizes and quantities read from receipt text', () => {
  assert.deepEqual(parseSize('BUTTER 454G'), { size: 0.454, unit: 'kg' });
  assert.deepEqual(parseSize('5 DOZ EGGS'), { size: 60, unit: 'each' });
  assert.deepEqual(parseSize('4L'), { size: 4, unit: 'L' });
  assert.deepEqual(parseSize('12', 'each'), { size: 12, unit: 'each' });
  assert.equal(parseSize('12'), null);
  assert.equal(qtyOf('CBLA DRNK KIWIL (2 @ $1.79)'), 2);
  assert.equal(itemKey({ name: 'MILK 2%', code: '1234' }), '#1234');
});

test('staples are recognised, look-alikes are not', () => {
  assert.equal(guessProduct('PARTLY SKIM 2%MF').product, 'Milk 2%');
  assert.equal(guessProduct('MILK 2%').product, 'Milk 2%');
  assert.equal(guessProduct('NN EGGS WH LRG').product, 'Eggs');
  assert.equal(guessProduct('THCK EGG NDLES'), null);
  assert.equal(guessProduct('PEANUT BUTTER'), null);
  assert.equal(guessProduct('YOGURT BARS'), null);
});

test('price book compares per unit, flags paying more, and works out monthly savings', () => {
  const receipts = [
    { id: 1, store: 'Costco', date: '2026-10-01', items: [{ name: 'MILK 2%', amount: 6.0 }, { name: 'BUTTER 454G', amount: 5.79 }] },
    { id: 2, store: 'Superstore', date: '2026-10-08', items: [{ name: 'PARTLY SKIM 2%MF', amount: 5.0 }, { name: 'BUTTER 454G', amount: 7.49 }] },
    { id: 3, store: 'Costco', date: '2026-11-01', items: [{ name: 'MILK 2%', amount: 6.0 }, { name: 'BANANAS', amount: 1.99 }] },
  ];
  // milk has no size on the line: until it's answered, it's asked and not priced
  let obs = priceObservations(receipts, []);
  let book = priceBook(obs, '2026-12-01');
  const milk = book.find((b) => b.product === 'Milk 2%');
  assert.equal(milk.stores.length, 0);
  assert.equal(milk.needSize.length, 2);
  assert.equal(book.find((b) => b.product === 'Bananas').needSize.length, 0); // weighed: never asked
  // answered once per store: Costco 4L, Superstore 4L
  const prefs = [{ store: 'costco', item: 'MILK 2%', product: 'Milk 2%', unit: 'L', size: 4 }, { store: 'superstore', item: 'PARTLY SKIM 2%MF', product: 'Milk 2%', unit: 'L', size: 4 }];
  obs = priceObservations(receipts, prefs);
  book = priceBook(obs, '2026-12-01');
  const m2 = book.find((b) => b.product === 'Milk 2%');
  assert.equal(m2.cheapest.store, 'Superstore');
  assert.equal(m2.cheapest.usual, 1.25);
  // butter: $7.49 at Superstore vs $5.79 at Costco a week earlier
  const over = overpaid(obs);
  assert.deepEqual(over.map((x) => [x.o.receiptId, x.o.product, Math.round(x.extra * 100) / 100]), [[1, 'Milk 2%', 1], [2, 'Butter', 1.7], [3, 'Milk 2%', 1]]);
  // milk at $1.50/L (Costco) vs $1.25/L (Superstore): $1.00 more per 4L jug; butter $1.70 more at Superstore
  // you mostly buy milk at Costco (8L) vs Superstore (4L): 12L over 2 months is 6L a month, 25¢/L cheaper = $1.50
  const s = storeSavings(obs, '2026-12-01');
  const milkSave = s.items.find((i) => i.product === 'Milk 2%');
  assert.equal(milkSave.cheapest.store, 'Superstore');
  assert.equal(Math.round(milkSave.perMonth * 100) / 100, 1.5);
  // "Not a staple" leaves it out
  assert.equal(priceObservations(receipts, [{ store: 'costco', item: 'MILK 2%', ignore: 1 }]).filter((o) => o.storeKey === 'costco' && o.product === 'Milk 2%').length, 0);
});
