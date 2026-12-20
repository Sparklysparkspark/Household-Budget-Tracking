import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { accountantPack, safeName } from '../lib/accountant.mjs';

const require = createRequire(import.meta.url);
const { makeZip, readZip } = require('../lib/zip.js');
const { Pdf, wrap, textWidth } = require('../lib/pdf.js');

test('zip files come back out exactly, compressed or not', () => {
  const big = Buffer.from('date,amount\n'.repeat(500));
  const photo = Buffer.from([0xff, 0xd8, 0xff, ...Array.from({ length: 300 }, (_, i) => (i * 97) & 255)]);
  const z = makeZip([{ name: 'a/Summary é.csv', data: big }, { name: 'a/photo.jpg', data: photo }, { name: 'empty.txt', data: '' }]);
  const back = readZip(z);
  assert.deepEqual(back.map((f) => f.name), ['a/Summary é.csv', 'a/photo.jpg', 'empty.txt']);
  assert.ok(back[0].data.equals(big)); assert.ok(back[1].data.equals(photo)); assert.equal(back[2].data.length, 0);
  assert.ok(z.length < big.length, 'text is compressed');
});

test('the PDF has a page per screenful, text that fits, and a valid cross-reference table', () => {
  assert.deepEqual(wrap('one two three four', textWidth('three four', 10), 10), ['one two', 'three four']);
  const doc = new Pdf({ title: 'T (1)', footer: 'foot' });
  doc.title1('Tax year 2026');
  for (let i = 0; i < 120; i++) doc.p(`Line ${i}: café receipts (and \\ slashes) $1,234.56 – fine`);
  doc.table([{ label: 'A' }, { label: 'B', align: 'right' }], [['x', '$1.00'], Object.assign(['Total', '$1.00'], { bold: true })]);
  const buf = doc.toBuffer(), s = buf.toString('latin1');
  assert.ok(s.startsWith('%PDF-1.4'));
  const pages = +s.match(/\/Count (\d+)/)[1];
  assert.ok(pages >= 3);
  assert.match(s, /Page 1 of \d+/);
  assert.match(s, /caf\\351 receipts \\\(and \\\\ slashes\\\)/);
  // every object offset in the xref points at "n 0 obj"
  const xref = +s.match(/startxref\n(\d+)/)[1];
  const offsets = s.slice(xref).match(/(\d{10}) 00000 n/g).map((x) => +x.slice(0, 10));
  offsets.forEach((o, i) => assert.ok(s.startsWith(`${i + 1} 0 obj`, o), `object ${i + 1}`));
});

test('file names are safe everywhere', () => {
  assert.equal(safeName('2026-01-02 Invoice: A/B "C"?'), '2026-01-02 Invoice A B C');
  assert.equal(safeName('...'), 'file');
});

// a household of two: only the chosen person's business, documents and photos go in
test('a package holds one person\'s year, and files are linked to the rows they back up', async () => {
  const data = {
    users: [{ id: 1, username: 'sam', display_name: 'Sam Doe', province: 'BC' }, { id: 2, username: 'kai', display_name: 'Kai Doe', province: 'BC' }],
    entities: [{ id: 10, name: 'Sam Consulting', owner: 1 }, { id: 11, name: 'Kai Crafts', owner: 2 }],
    categories: [{ id: 1, name: 'Sam pay', kind: 'income', role: 'earned', entity: 10, business: 1 }, { id: 2, name: 'Kai sales', kind: 'income', role: 'earned', entity: 11, business: 1 }],
    transactions: [
      { id: 1, date: '2026-02-01', description: 'Sam client', amount: 40000, kind: 'income', category_id: 1 },
      { id: 2, date: '2026-02-02', description: 'Kai market', amount: 900, kind: 'income', category_id: 2 },
      { id: 3, date: '2026-03-05', description: 'LAPTOP STORE', amount: 2000, kind: 'expense', biz: 'capital', biz_entity: 10, biz_class: '50', biz_pct: 100 },
      { id: 4, date: '2026-03-06', description: 'YARN SHOP', amount: 80, kind: 'expense', biz: 'expense', biz_entity: 11, biz_class: '8811' },
    ],
    receipts: [{ id: 7, tx_id: 3, date: '2026-03-05', store: 'Laptop Store', items: [] }],
    documents: [
      { id: 1, kind: 'invoice', title: 'Laptop invoice', date: '2026-03-05', tx_id: 3, has_file: 1 },
      { id: 2, kind: 'invoice', title: 'Yarn invoice', date: '2026-03-06', tx_id: 4, has_file: 1 },
      { id: 3, kind: 'contract', title: 'Consulting contract', date: '2025-06-01', entity: 10, has_file: 1 },
      { id: 4, kind: 'tax', title: '2025 notice of assessment', date: '2026-05-01', person: 1, has_file: 1 },
      { id: 5, kind: 'tax', title: 'Kai slip', date: '2026-05-01', person: 2, has_file: 1 },
    ],
    taxItems: [{ id: 1, person: 1, kind: 'fhsa', year: 2026, date: '2026-12-01', amount: 8000, doc_id: null }],
    shares: [], assets: [], loans: [], settings: {},
  };
  const files = { doc: (id) => ({ data: Buffer.from(`%PDF doc ${id}`), mime: 'application/pdf' }), receipt: (id) => ({ data: Buffer.from([0xff, 0xd8, 0xff, id]), mime: 'image/jpeg' }) };
  const pack = await accountantPack(data, { person: 1, year: 2026, today: '2027-02-01' }, files);
  const names = pack.files.map((f) => f.name);
  assert.equal(pack.name, 'sam-taxes-2026.zip');
  assert.deepEqual(names, [
    'Sam Doe taxes 2026/Summary.pdf', 'Sam Doe taxes 2026/Business expenses.csv', 'Sam Doe taxes 2026/Business income.csv',
    'Sam Doe taxes 2026/Documents/Receipts and invoices/2026-03-05 Laptop invoice.pdf',
    'Sam Doe taxes 2026/Documents/Business contracts/2025-06-01 Consulting contract.pdf',
    'Sam Doe taxes 2026/Documents/Tax papers from the CRA and others/2026-05-01 2025 notice of assessment.pdf',
    'Sam Doe taxes 2026/Receipt photos/2026-03-05 LAPTOP STORE (receipt 7).jpg',
  ]);
  const csv = pack.files[1].data.toString('utf8');
  assert.match(csv, /"LAPTOP STORE".*"CCA class 50".*Receipt photos\/2026-03-05 LAPTOP STORE \(receipt 7\)\.jpg; Documents\/Receipts and invoices\/2026-03-05 Laptop invoice\.pdf/);
  assert.doesNotMatch(csv, /YARN/);
  assert.doesNotMatch(pack.files[2].data.toString('utf8'), /Kai/);
  const pdf = pack.files[0].data.toString('latin1');
  assert.match(pdf, /Self-employment \\\(T2125\\\): Sam Consulting/); // PDF text escapes brackets
  assert.match(pdf, /FHSA contributions/);
  assert.match(pdf, /\$1,100\.00/); // CCA: 55% of the $2,000 laptop, no half-year rule in 2026
  assert.doesNotMatch(pdf, /Kai Crafts/);
});
