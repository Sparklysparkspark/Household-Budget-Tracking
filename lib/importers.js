'use strict';
// Importing: the Google Sheets budget workbook (one time, for history) and
// bank CSV exports (ongoing). Also: spotting purchases that get paid back,
// and suggesting categories from past transactions.

const ExcelJS = require('exceljs');

const cellVal = (v) => {
  if (v == null) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('result' in v) return v.result ?? null;
    if (v.richText) return v.richText.map((t) => t.text).join('');
    if ('text' in v) return v.text;
    return null;
  }
  return v;
};
const iso = (d) => d.toISOString().slice(0, 10);
const round2 = (n) => Math.round(n * 100) / 100;

// ---------- who pays this back? ----------

const KIN = ['auntie', 'aunt', 'uncle', 'grandma', 'grandpa', 'nana', 'papa'];
const NOT_NAMES = new Set(['the', 'a', 'an', 'i', 'my', 'return', 'check', 'uber', 'summer', 'car', 'speeding', 'shipping', 'service', 'various', 'new', 'part', 'paid', 'will', 'need', 'to', 'for', 'and', 'with', 'by', 'from', 'original', 'thanksgiving', 'amazon', 'work', 'parts', 'total', 'not', 'transfer', 'storage', 'divided', 'split', 'fee', 'fees']);

// `guess`: only a hunch (an "Other" purchase with a note), so the note's first word counts as a name only in a
// short note like "Sam candy", not a sentence like "Mailing a book to Jake"
function personFrom(text, guess = false) {
  const s = String(text || '');
  let m = s.match(/\b(?:by|with)\s+([A-Z][A-Za-z]+)/);
  if (m && !NOT_NAMES.has(m[1].toLowerCase())) return m[1];
  m = s.match(/\b(?:for|was for)\s+([A-Z][a-z]+)\b/);
  if (m && !NOT_NAMES.has(m[1].toLowerCase())) return m[1];
  const words = s.trim().split(/[\s,/-]+/).filter(Boolean);
  if (!words.length) return null;
  if (KIN.includes(words[0].toLowerCase()) && words[1]) return `${cap(words[0])} ${cap(words[1])}`;
  const w = words[0].replace(/[^A-Za-z']/g, '').replace(/'s$/i, '');
  if (guess && (words.length > 3 || /ing$/i.test(w) || (w.toUpperCase() === w && w.length <= 5))) return null;
  if (w.length >= 2 && /^[A-Z]/.test(w) && !NOT_NAMES.has(w.toLowerCase())) return w.toUpperCase() === w && w.length > 3 ? w : cap(w);
  return null;
}
const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();

// Returns { from, amount, sure } or null. `sure` means the note says so;
// otherwise it's only a suggestion for you to confirm.
function detectFlowThrough({ note, amount, category }) {
  const n = String(note || '');
  if (!n.trim()) return null;
  const partial = n.match(/\$\s?(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s?\$/);
  const saysPaidBack = /reimburs|pa[iy]e?d back|pay me back|reconcile|covered|owes? me/i.test(n);
  // "Check Bag - ACME Comp": the company named before "Comp" covered it
  const comp = n.match(/\b([A-Z][A-Za-z&]{1,30})\s+Comp\b/);
  if (comp) return { from: comp[1], amount, sure: true };
  if (saysPaidBack) {
    let amt = amount;
    if (partial && /will be reimbursed|to be reimbursed|reimbursed by/i.test(n)) {
      const p = parseFloat(partial[1] || partial[2]);
      if (p > 0 && p < amount) amt = p;
    }
    return { from: personFrom(n.replace(/\b(will be|reimbursement|reimbursed|received|pa[iy]e?d back|need to get)\b.*$/i, '')) || personFrom(n) || 'Unknown', amount: amt, sure: true };
  }
  if (/^other$/i.test(category || '')) {
    const p = personFrom(n, true);
    if (p) return { from: p, amount, sure: false };
  }
  return null;
}

// Match a reimbursement deposit to a person you already track.
function matchPerson(text, people) {
  const up = String(text || '').toUpperCase();
  const words = up.split(/[^A-Z]+/).filter(Boolean);
  for (const p of people) {
    const toks = p.toUpperCase().split(/\s+/).filter((t) => t.length >= 3 && !KIN.includes(t.toLowerCase()));
    if (toks.some((t) => words.some((w) => w.startsWith(t)))) return p;
  }
  return null;
}

// ---------- budget workbook ----------

// a spreadsheet lists every expense category the same way; giving and income tax are kept apart in the app
const EXPENSE_ROLE = (name) => (/tithe|donation|charit|offering|giving/i.test(name) ? 'giving' : /^(income )?tax(es)?$|income tax|\bcra\b/i.test(name) ? 'tax' : 'spending');
const INCOME_ROLE = (name) => (/reimburs/i.test(name) ? 'reimbursement' : /tax refund|^other$|transfer/i.test(name) ? 'other' : 'earned');

async function readBudgetWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const sheet = (n) => wb.worksheets.find((w) => w.name.trim().toLowerCase() === n);
  const exp = sheet('expenses'), inc = sheet('income');
  if (!exp || !inc) throw Object.assign(new Error('This doesn\'t look like the budget workbook: it needs "Expenses" and "Income" sheets.'), { status: 400 });

  // categories from Category Setup (column B), split at "Income Categories"
  const cats = { expense: [], income: [] };
  const setup = sheet('category setup');
  if (setup) {
    let mode = null;
    setup.eachRow((row) => {
      const b = cellVal(row.getCell(2).value);
      if (typeof b !== 'string') return;
      const t = b.trim();
      if (/^expense categories/i.test(t)) { mode = 'expense'; return; }
      if (/^income categories/i.test(t)) { mode = 'income'; return; }
      if (/do not modify/i.test(t)) { mode = null; return; }
      if (mode && t) cats[mode].push(t);
    });
  }

  // monthly budgets from Budget Targets ("Monthly Spend" column)
  const budgets = {};
  const bt = sheet('budget targets');
  if (bt) {
    let col = null, nameCol = null;
    bt.eachRow((row) => {
      row.eachCell((c, i) => { const v = cellVal(c.value); if (typeof v === 'string' && /^monthly spend$/i.test(v.trim())) col = i; if (typeof v === 'string' && /^expense categories$/i.test(v.trim())) nameCol = i; });
      if (col && nameCol) {
        const name = cellVal(row.getCell(nameCol).value), b = cellVal(row.getCell(col).value);
        if (typeof name === 'string' && typeof b === 'number' && cats.expense.some((c) => c === name.trim())) budgets[name.trim()] = round2(b);
      }
      if (row.values.some((v) => typeof cellVal(v) === 'string' && /^total expenses$/i.test(String(cellVal(v)).trim()))) col = null;
    });
  }

  const rowsOf = (ws, kind) => {
    const out = [];
    ws.eachRow((row, r) => {
      if (r < 8) return;
      const d = cellVal(row.getCell(2).value), desc = cellVal(row.getCell(3).value), amt = cellVal(row.getCell(4).value);
      if (!(d instanceof Date) || typeof amt !== 'number') return;
      out.push({ row: r, date: iso(d), description: String(desc ?? '').trim() || '(no description)', amount: round2(amt), kind, category: String(cellVal(row.getCell(5).value) ?? '').trim(), note: String(cellVal(row.getCell(6).value) ?? '').trim() });
    });
    return out;
  };
  return { categories: cats, budgets, expenses: rowsOf(exp, 'expense'), income: rowsOf(inc, 'income') };
}

// ---------- CSV ----------

function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  text = String(text).replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some((x) => x !== ''));
}

// A money amount, or null. Strict on purpose: "Description 1" or "07269-5093984" are not numbers.
const num = (s) => {
  if (s == null) return null;
  const t = String(s).trim();
  if (!t) return null;
  const neg = /^\(.*\)$/.test(t) || /^-/.test(t) || /-$/.test(t) || /\bDR\b/i.test(t);
  const core = t.replace(/^\(|\)$/g, '').replace(/\s*\b(CR|DR)\b\s*/gi, '').replace(/^\s*(CAD|USD|EUR|GBP|AUD|NZD|MXN|JPY|CHF)\s+|\s+(CAD|USD|EUR|GBP|AUD|NZD|MXN|JPY|CHF)\s*$/gi, '')
    .replace(/^[-+]|-$/g, '').replace(/[$€£,\s]/g, '');
  if (!/^(\d+(\.\d+)?|\.\d+)$/.test(core)) return null;
  return neg ? -Number(core) : Number(core);
};

// date formats: 'ymd' | 'mdy' | 'dmy'
function parseDate(s, fmt) {
  const t = String(s || '').trim();
  let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return mk(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return fmt === 'dmy' ? mk(y, +m[2], +m[1]) : mk(y, +m[1], +m[2]);
  }
  // written-out dates ("Nov 23, 2026", "23 November 2026") only: the browser's own reader also accepts things like "Description 1"
  if (!/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\b/i.test(t) || !/\b\d{4}\b/.test(t)) return null;
  const d = new Date(t);
  return isNaN(d) ? null : iso(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())));
}
function mk(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCMonth() === mo - 1 ? iso(dt) : null;
}

function signatureOf(rows) {
  const first = rows[0] || [];
  const header = first.some((c) => parseDate(c, 'mdy') || num(c) != null) ? `cols:${first.length}` : first.join('|').toLowerCase();
  return header;
}

function guessMapping(rows) {
  const first = rows[0] || [];
  const hasHeader = !first.some((c) => parseDate(c, 'mdy') || (num(c) != null && /\d/.test(c)));
  const headers = hasHeader ? first : first.map((_, i) => `Column ${i + 1}`);
  const data = hasHeader ? rows.slice(1) : rows;
  const n = headers.length;
  const colVals = (i) => data.slice(0, 50).map((r) => r[i] ?? '');
  const H = headers.map((h) => h.toLowerCase());
  const find = (re) => H.findIndex((h) => re.test(h));
  let date = find(/date/);
  if (date < 0) date = [...Array(n).keys()].find((i) => colVals(i).filter((v) => parseDate(v, 'mdy')).length > data.length * 0.6) ?? 0;
  let debit = find(/debit|withdraw|money out|paid out/), credit = find(/credit|deposit|money in|paid in/);
  let amount = find(/^amount|amount$|cad\$|^amt/);
  const numericCols = [...Array(n).keys()].filter((i) => i !== date && colVals(i).filter((v) => v === '' || num(v) != null).length === colVals(i).length && colVals(i).some((v) => v !== ''));
  if (amount < 0 && debit < 0 && numericCols.length) {
    if (numericCols.length >= 2 && !hasHeader) {
      // headerless two-column style (e.g. TD: date, description, out, in, balance)
      const [a, b] = numericCols;
      const bothFilled = colVals(a).some((v, k) => v !== '' && colVals(b)[k] !== '');
      if (!bothFilled) { debit = a; credit = b; } else amount = a;
    } else amount = numericCols[0];
  }
  let description = find(/desc|payee|merchant/);
  if (description < 0) description = H.findIndex((h, i) => i !== date && /name|details|memo|transaction/.test(h));
  if (description < 0 || description === date) {
    description = [...Array(n).keys()].filter((i) => i !== date && !numericCols.includes(i))
      .sort((a, b) => avgLen(colVals(b)) - avgLen(colVals(a)))[0] ?? 1;
  }
  const extraDesc = [...Array(n).keys()].filter((i) => i !== description && i !== date && /desc|memo|details|payee/.test(H[i]) && !numericCols.includes(i));
  const dates = colVals(date);
  const dateFormat = dates.some((v) => /^\d{4}/.test(v)) ? 'ymd' : dates.some((v) => { const m = v.match(/^(\d{1,2})[-/.](\d{1,2})/); return m && +m[1] > 12; }) ? 'dmy' : 'mdy';
  // a file with several accounts in it (e.g. RBC: "Account Type" = Chequing / Visa) labels each row
  const account = hasHeader ? find(/^account( type| name)?$/) : -1;
  return { hasHeader, headers, date, description, extraDesc, account, amount: amount >= 0 && debit < 0 ? amount : -1, debit: amount >= 0 && debit < 0 ? -1 : debit, credit: amount >= 0 && debit < 0 ? -1 : credit, negativeIsOut: true, dateFormat };
}
const avgLen = (vs) => vs.reduce((s, v) => s + v.length, 0) / (vs.length || 1);

// -> [{ date, description, amount (signed: + money in, - money out) }], errors
function applyMapping(rows, m) {
  const data = m.hasHeader ? rows.slice(1) : rows;
  const out = [], errors = [];
  data.forEach((r, i) => {
    const date = parseDate(r[m.date], m.dateFormat);
    const desc = [r[m.description], ...(m.extraDesc || []).map((j) => r[j])].filter(Boolean).join(' · ').trim();
    let amt = null;
    if (m.amount >= 0) { const v = num(r[m.amount]); if (v != null) amt = m.negativeIsOut ? v : -v; }
    else {
      const d = m.debit >= 0 ? num(r[m.debit]) : null, c = m.credit >= 0 ? num(r[m.credit]) : null;
      if (d != null && d !== 0) amt = -Math.abs(d);
      else if (c != null && c !== 0) amt = Math.abs(c);
      else if (d === 0 || c === 0) amt = 0;
    }
    if (!date || amt == null) { errors.push({ line: i + (m.hasHeader ? 2 : 1), reason: !date ? 'no date' : 'no amount', raw: r.join(', ').slice(0, 120) }); return; }
    if (amt === 0) return;
    out.push({ date, description: desc || '(no description)', amount: round2(amt), ...(m.account >= 0 && r[m.account] ? { account: String(r[m.account]).slice(0, 60) } : {}) });
  });
  return { rows: out, errors };
}

// Payments to your own credit card, transfers between your accounts, etc.
const TRANSFER_RE = /payment\s*-?\s*thank you|thank you for your payment|payment received|credit card payment|card payment|transfer (to|from) (chq|sav|acct|account|\d)|online transfer|internal transfer|tfr-to|tfr-fr|e-transfer to self|between accounts|pc to \d|mb-transfer|^payment$|payment\b.*\b(rbc|td|cibc|bmo|scotia\w*|tangerine|mbna|amex|capital one|pc financial)\s+(credit card|visa|mastercard)\b/i;

// Normalise a vendor string so "DP Costco Wholesale W544" and "COSTCO WHOLESALE W158" group together.
// Bank labels that come before the real payee on chequing lines ("MISC PAYMENT · Wise", "C-IDP PURCHASE-5200 · SAVE ON FOODS"):
// without skipping them every bill payment looks like the same vendor.
const BANK_LABEL = /^(MISC PAYMENT|BILL PAYMENT|ACCOUNT PAYABLE PMT|PAYROLL DEPOSIT|C-IDP PURCHASE-?\d*|IDP PURCHASE(\s*-\s*\d+)?|EMAIL TRFS|E-TRANSFER( SENT| RECEIVED| - AUTODEPOSIT)?|E-TRF AUTODEPOSIT|AFT PRE-AUTHORIZED (CREDIT|DEBIT)|PRE-AUTHORIZED (CREDIT|DEBIT))\b\s*[·:\-]?\s*/;
function vendorKey(desc) {
  let d = String(desc || '').toUpperCase().trim();
  for (let i = 0; i < 2; i++) { const next = d.replace(BANK_LABEL, '').trim(); if (!next || next === d) break; d = next; }
  return vendorKeyOf(d);
}
function vendorKeyOf(desc) {
  return String(desc || '').toUpperCase().trim().replace(/^\d+-(?=[A-Z])/, '').replace(/^([A-Z]{2,})\d+\b/, '$1')
    .replace(/^(DP|CONTACTLESS INTERAC PURCHASE|INTERAC PURCHASE|DEBIT MASTERCARD PURCHASE|POS PURCHASE|POINT OF SALE PURCHASE|VISA DEBIT PURCHASE|SQ \*|SP |PAYPAL \*|TST\*)\s*-?\s*/g, '')
    .split(/\s+/).filter((w) => !/\d/.test(w)).join(' ')
    .replace(/[#*]+/g, ' ').replace(/\b(AB|BC|ON|CA|CANADA|INC)\b/g, ' ')
    .replace(/[^A-Z ]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 2).join(' ');
}

// Suggest a category from what you picked for the same vendor before.
function categorySuggester(history) {
  const byVendor = new Map();
  for (const t of history) {
    if (!t.category_id) continue;
    const k = `${t.kind}|${vendorKey(t.description)}`;
    const m = byVendor.get(k) || new Map();
    m.set(t.category_id, (m.get(t.category_id) || 0) + 1);
    byVendor.set(k, m);
  }
  return (kind, desc) => {
    const m = byVendor.get(`${kind}|${vendorKey(desc)}`);
    if (!m) return null;
    return [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];
  };
}

module.exports = { readBudgetWorkbook, detectFlowThrough, personFrom, matchPerson, INCOME_ROLE, EXPENSE_ROLE, parseCSV, guessMapping, applyMapping, signatureOf, parseDate, num, TRANSFER_RE, vendorKey, categorySuggester };
