'use strict';
// "Download everything" and "Import everything": the whole budget in one zip, readable without this app.
//   README.txt                  what's inside
//   budget.json                 every table, for importing into another copy of this app
//   spreadsheets/<table>.csv    one spreadsheet per table
//   budget.xlsx                 the same tables as sheets of one workbook
//   files/documents/…           every document as it was uploaded
//   files/receipts/…            every receipt photo
// Importing replaces the whole budget (after a backup copy of the old database is made next to it).
const fs = require('fs');
const FILES = require('./files');
const path = require('path');
const { makeZip, readZip } = require('./zip');
const { bad } = require('./db');

const FORMAT = 'household-budget-export';
// sign-ins and paired phones belong to the machine they were made on
const LOCAL_ONLY = new Set(['sessions', 'devices']);

const tables = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
  .map((r) => r.name).filter((n) => !LOCAL_ONLY.has(n));
const columns = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

const csvCell = (v) => {
  if (v == null) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s;
};
const toCsv = (cols, rows) => [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';

async function build(db, { docDir, receiptDir, version, ExcelJS }) {
  const out = { format: FORMAT, version: 1, app: version || '', exported: new Date().toISOString(), tables: {}, files: {} };
  const files = [];
  const wb = ExcelJS ? new ExcelJS.Workbook() : null;
  for (const t of tables(db)) {
    const cols = columns(db, t);
    const rows = db.prepare(`SELECT * FROM ${t}`).all();
    out.tables[t] = rows;
    // spreadsheets leave out password hashes; budget.json keeps them so the same passwords work after an import
    const shown = t === 'users' ? rows.map((r) => ({ ...r, pw_hash: '' })) : rows;
    files.push({ name: `spreadsheets/${t}.csv`, data: Buffer.from(toCsv(cols, shown), 'utf8') });
    if (wb) {
      const ws = wb.addWorksheet(t.slice(0, 31));
      ws.addRow(cols);
      ws.getRow(1).font = { bold: true };
      for (const r of shown) ws.addRow(cols.map((c) => r[c]));
    }
  }
  // files with names a person can read; budget.json records which row each belongs to
  const add = (dir, stored, zipName, key) => {
    if (!stored) return;
    const p = path.join(dir, path.basename(stored));
    if (!fs.existsSync(p)) return;
    files.push({ name: zipName, data: fs.readFileSync(p) });
    out.files[key] = zipName;
  };
  for (const d of out.tables.documents || []) add(docDir, d.file, `files/documents/${d.id} ${safeName(d.title) || 'document'}${path.extname(d.file || '')}`, `documents/${d.id}`);
  for (const r of out.tables.receipts || []) add(receiptDir, r.image, `files/receipts/${r.id} ${safeName(r.store) || 'receipt'}${r.date ? ` ${r.date}` : ''}${path.extname(r.image || '')}`, `receipts/${r.id}`);
  if (wb) files.push({ name: 'budget.xlsx', data: Buffer.from(await wb.xlsx.writeBuffer()) });
  files.push({ name: 'budget.json', data: Buffer.from(JSON.stringify(out), 'utf8') });
  files.push({ name: 'README.txt', data: Buffer.from(readme(out), 'utf8') });
  return makeZip(files);
}

function readme(out) {
  const n = (t) => (out.tables[t] || []).length;
  return `Household Budget: everything, exported ${out.exported.slice(0, 10)}

${n('transactions')} transactions, ${n('categories')} categories, ${n('receipts')} receipts, ${n('documents')} documents, ${n('loans')} loans.

budget.xlsx            Every table as a sheet. Opens in Excel, Numbers, LibreOffice or Google Sheets.
spreadsheets/          The same tables as CSV files, for any other program.
files/documents/       Every document you uploaded, as it was uploaded. The number is its id in documents.csv.
files/receipts/        Every receipt photo. The number is its id in receipts.csv; its items are in receipt_items.csv.
budget.json            Everything in one file, for "Import everything" in another copy of Household Budget.

Amounts are in the budget's currency (settings: currency). A purchase made in another currency also has
orig_amount, orig_currency and fx_rate.

budget.json includes the people in this budget with their scrambled passwords (not readable), so the same
passwords work after an import. Keep this file somewhere private.
`;
}

/** Replace the whole budget with an export. Returns counts. The caller backs up the database first. */
function restore(db, zip, { docDir, receiptDir }) {
  const oldFiles = FILES.known(db); // only the budget's own files are replaced; others in a chosen folder stay
  let entries;
  try { entries = readZip(zip); } catch { throw bad("That isn't a zip from \"Download everything\"."); }
  const byName = new Map(entries.map((e) => [e.name, e.data]));
  let data;
  try { data = JSON.parse(byName.get('budget.json')?.toString('utf8') || ''); } catch { /* checked below */ }
  if (!data || data.format !== FORMAT || typeof data.tables !== 'object') throw bad("That zip has no budget.json from \"Download everything\".");
  if (data.version > 1) throw bad('That export is from a newer version of the app. Update this one first.');
  if (!(data.tables.users || []).length) throw bad('That export has no people in it.');
  const here = tables(db);
  const counts = {};
  db.exec('BEGIN');
  try {
    db.exec('PRAGMA defer_foreign_keys = ON');
    db.exec('DELETE FROM sessions; DELETE FROM devices;');
    for (const t of here) db.exec(`DELETE FROM ${t}`);
    for (const t of here) {
      const rows = data.tables[t];
      if (!Array.isArray(rows) || !rows.length) continue;
      // only columns this version has: an export from an older version simply leaves new columns empty
      const have = new Set(columns(db, t));
      const cols = Object.keys(rows[0]).filter((c) => have.has(c));
      const ins = db.prepare(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
      for (const r of rows) ins.run(...cols.map((c) => (r[c] === undefined ? null : r[c])));
      counts[t] = rows.length;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw bad(`Couldn't import it: ${e.message}`);
  }
  // files: the old ones go, the export's take the names the rows point at
  const put = (dir, stored, key) => {
    const data2 = stored && data.files?.[key] && byName.get(data.files[key]);
    if (data2) fs.writeFileSync(path.join(dir, path.basename(stored)), data2, { mode: 0o600 });
  };
  for (const k of Object.keys(oldFiles)) for (const f of oldFiles[k]) fs.rmSync(path.join(k === 'documents' ? docDir : receiptDir, f), { force: true });
  for (const d of data.tables.documents || []) put(docDir, d.file, `documents/${d.id}`);
  for (const r of data.tables.receipts || []) put(receiptDir, r.image, `receipts/${r.id}`);
  return counts;
}

module.exports = { build, restore, tables };
