// "Download for my accountant": one zip with a person's tax year. A summary PDF (the filing
// checklist's numbers, the CCA schedule, GST, personal items), the business purchases and
// income as spreadsheets, and every document and receipt photo that backs them up.
// The numbers come from the same functions as the Business page, so the two always agree.
import { createRequire } from 'node:module';
import { businessReport, taxSummary, personalTax, gstReturn, lineLabel, classLabel, taxKindLabel, ITC_RULES, PROVINCES, regionName, scheduleCLine, usLineLabel } from '../public/finance.js?v=25';
import { taxPlan, taxCountry } from '../public/tax.js?v=9';
import { statusLabel, usFiler, usResidence, returnParts } from '../public/ustax.js?v=1';

const require = createRequire(import.meta.url);
const { Pdf } = require('./pdf.js');
const { makeZip } = require('./zip.js');
const { bad } = require('./db.js');

const r2 = (n) => Math.round(n * 100) / 100;
export const m2 = (n) => (n == null || isNaN(n) ? '' : (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtDate = (d) => (d ? `${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}, ${d.slice(0, 4)}` : '');
const prov = (p) => regionName(p);
const pct = (n) => `${Math.round(n * 1000) / 10}%`;
// a file name that works on Windows, macOS and in a zip
export const safeName = (s, max = 80) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).replace(/[. ]+$/, '') || 'file';
const csvCell = (v) => (typeof v === 'number' ? String(v) : `"${String(v ?? '').replace(/"/g, '""')}"`);
const csv = (header, rows) => '﻿' + [header.join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n') + '\r\n';
const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic' };

/**
 * Everything that goes in one person's package, before it's zipped.
 * data: what /api/data returns. files: { doc(id) → { data, mime } | null, receipt(id) → { data, mime } | null } (may be async).
 * Returns { name (of the zip), folder, files: [{ name, data }] }.
 */
export async function accountantPack(data, { person, year, today }, files) {
  const who = (data.users || []).find((u) => u.id === person);
  if (!who) throw bad('No such person', 404);
  const Y = Number(year);
  if (!(Y >= 2000 && Y <= 2100)) throw bad('Pick a tax year');
  const us0 = taxCountry(data) === 'US';
  // a US joint return covers both spouses: both people's businesses, personal items and receipts
  const spouse = us0 ? usFiler(data, person).spouse : null;
  const onReturn = spouse != null ? [person, spouse] : [person];
  const ents = (data.entities || []).filter((e) => onReturn.includes(e.owner) || e.owner == null);
  const entIds = new Set(ents.map((e) => e.id));
  const entName = (id) => ents.find((e) => e.id === id)?.name || (data.entities || []).find((e) => e.id === id)?.name || 'Not assigned to a business';
  const us = taxCountry(data) === 'US';
  const gstSet = us ? {} : data.settings?.gst || {};
  const base = { country: us ? 'US' : 'CA', transactions: data.transactions, receipts: data.receipts || [], categories: data.categories, documents: data.documents || [], year: Y, entities: data.entities || [], shares: data.shares || [], assets: data.assets || [], gst: gstSet };
  const biz = ents.map((e) => ({ e, S: taxSummary({ ...base, entity: e.id }) })).filter(({ S }) => S.income || S.rows.length || S.cca.length);
  // (where someone lived comes from this person's own moves; everything else from both spouses)
  // (a Canadian return ignores a US state left over from United States tax help)
  const P = spouse == null ? personalTax({ items: us0 ? data.taxItems || [] : (data.taxItems || []).filter((i) => i.kind !== 'residence' || PROVINCES[i.province]), transactions: data.transactions, year: Y, person, incomeRows: biz.flatMap(({ S }) => S.incomeRows) })
    : personalTax({ items: (data.taxItems || []).filter((i) => i.person == null || (i.kind === 'residence' ? i.person === person : onReturn.includes(i.person))), transactions: data.transactions, year: Y, person: null, incomeRows: biz.flatMap(({ S }) => S.incomeRows) });
  // where the return lived (US: one answer for both spouses on a joint return)
  const RES = us0 ? usResidence(data, person, Y, biz.flatMap(({ S }) => S.incomeRows)) : { state: P.provinceDec31, moved: P.moved, split: P.split };
  const asOf = data.transactions.reduce((m, t) => (t.date > m ? t.date : m), '');
  const plan = taxPlan(data, { person, year: Y, asOf: asOf || null });
  const G = us ? null : gstReturn({ ...base, person, year: Y });
  const docs = data.documents || [];
  const mineDoc = (d) => onReturn.includes(d.person) || (d.entity != null && entIds.has(d.entity));
  const inYear = (d, y = Y) => (d || '').startsWith(String(y));
  const txById = new Map(data.transactions.map((t) => [t.id, t]));

  const out = [];
  const folder = safeName(`${who.display_name || who.username} taxes ${Y}`);
  const used = new Set();
  const put = (path, bytes) => { let n = path, k = 2; while (used.has(n.toLowerCase())) n = path.replace(/(\.[a-z0-9]+)?$/i, (ext) => ` (${k++})${ext}`); used.add(n.toLowerCase()); out.push({ name: `${folder}/${n}`, data: bytes }); return n; };

  // ---- documents and photos, by what they prove ----
  const docFiles = new Map(); // doc id → path in the zip
  const docSection = []; // [folder, doc]
  const take = (sub, d) => { if (d && !docFiles.has(d.id) && d.has_file) { docFiles.set(d.id, null); docSection.push([sub, d]); } };
  const rows = biz.flatMap(({ S }) => S.rows);
  const rowDocs = (r) => [...(r.txId ? docs.filter((d) => d.tx_id === r.txId) : []), ...(r.docId ? docs.filter((d) => d.id === r.docId) : [])];
  for (const r of rows) for (const d of rowDocs(r)) take('Receipts and invoices', d);
  // equipment from earlier years that's still being depreciated this year
  const earlier = ents.flatMap((e) => businessReport({ ...base, from: '1900-01-01', to: `${Y - 1}-12-31`, entity: e.id }).filter((r) => r.type === 'capital'));
  for (const r of earlier) for (const d of rowDocs(r)) take('Equipment bought in earlier years', d);
  for (const i of P.items) if (i.doc_id) take('Personal tax items', docs.find((d) => d.id === i.doc_id));
  for (const d of docs.filter((d) => d.kind === 'donation' && inYear(d.date) && (onReturn.includes(d.person) || d.person == null))) take('Donation receipts', d);
  for (const d of docs.filter((d) => d.kind === 'contract' && mineDoc(d) && (!d.date || d.date <= `${Y}-12-31`))) take('Business contracts', d);
  // slips and notices: this year's, and those that arrive in the spring after it
  for (const d of docs.filter((d) => d.kind === 'tax' && mineDoc(d) && (inYear(d.date) || inYear(d.date, Y + 1)))) take(us ? 'Tax papers from the IRS, the state and others' : 'Tax papers from the CRA and others', d);
  for (const d of docs.filter((d) => mineDoc(d) && inYear(d.date))) take('Other documents', d);
  for (const [sub, d] of docSection) {
    const f = await files.doc(d.id);
    if (!f) { docFiles.delete(d.id); continue; }
    docFiles.set(d.id, put(`Documents/${sub}/${safeName(`${d.date || ''} ${d.title}`)}.${EXT[f.mime] || 'pdf'}`, f.data));
  }
  const photoFiles = new Map();
  for (const r of rows) {
    if (!r.receiptId || photoFiles.has(r.receiptId)) continue;
    const f = await files.receipt(r.receiptId);
    if (f) photoFiles.set(r.receiptId, put(`Receipt photos/${safeName(`${r.date} ${r.vendor}`, 60)} (receipt ${r.receiptId}).${EXT[f.mime] || 'jpg'}`, f.data));
  }
  const proofFor = (r) => [r.receiptId && photoFiles.get(r.receiptId), ...rowDocs(r).map((d) => docFiles.get(d.id))].filter(Boolean);

  // ---- spreadsheets ----
  const expenseCsv = us ? csv(['business', 'date', 'vendor', 'what', 'type', 'schedule_c_line', 'line_name', 'client_project', 'amount', 'business_pct', 'sales_tax_paid', 'deductible', 'proof_in_this_package'],
    rows.map((r) => [entName(r.entity), r.date, r.vendor, r.what, r.type === 'home' ? 'home office' : r.type, r.type === 'capital' ? '13' : r.type === 'home' ? '30' : scheduleCLine(r.line), r.type === 'capital' ? 'Equipment (depreciation and section 179)' : r.type === 'home' ? 'Business use of home' : usLineLabel(r.line), r.project, r.amount, r.pct, r.tax ?? '', r.deductible, proofFor(r).join('; ')]))
    : csv(['business', 'date', 'vendor', 'what', 'type', 't2125_line_or_cca_class', 'line_or_class_name', 'client_project', 'amount', 'business_pct', 'gst_hst_paid', 'gst_credit', 'deductible', 'proof_in_this_package'],
    rows.map((r) => [entName(r.entity), r.date, r.vendor, r.what, r.type === 'home' ? 'home office' : r.type, r.type === 'capital' ? `CCA class ${r.cls}` : r.line, r.type === 'capital' ? classLabel(r.cls) : lineLabel(r.line), r.project, r.amount, r.pct, r.tax ?? '', r.itc ?? '', r.deductible, proofFor(r).join('; ')]));
  const incomeCats = new Map((data.categories || []).filter((c) => c.kind === 'income' && c.entity != null && entIds.has(c.entity)).map((c) => [c.id, c]));
  const income = data.transactions.filter((t) => t.kind === 'income' && inYear(t.date) && incomeCats.has(t.category_id)).sort((a, b) => a.date.localeCompare(b.date));
  const incomeCsv = csv(['business', 'date', 'description', 'category', 'amount'], income.map((t) => [entName(incomeCats.get(t.category_id).entity), t.date, t.description, incomeCats.get(t.category_id).name, t.amount]));

  // ---- the summary ----
  const doc = new Pdf({ title: `${who.display_name} · tax year ${Y}`, footer: `${who.display_name} · tax year ${Y} · prepared ${fmtDate(today)}` });
  doc.title1(`Tax year ${Y}`);
  doc.p(`${who.display_name}. Prepared ${fmtDate(today)} from our household budget app.`, { size: 11 });
  doc.note('These are the app\'s own totals from our bank records, receipts and documents, organised the way the return asks for them. They\'re meant to save you time, not replace your judgement: please check them against the slips and receipts in this package.' + (Y >= +String(today).slice(0, 4) && today < `${Y}-12-31` ? ` The year isn't over yet: figures include data up to ${fmtDate(asOf)}.` : ''));

  doc.h1('Profile');
  doc.pairs([
    us ? ['Filing status', statusLabel(usFiler(data, person).status) + (spouse != null ? `, with ${(data.users || []).find((u) => u.id === spouse)?.display_name || ''}` : '')] : null,
    us ? ['State of residence on December 31', RES.state ? prov(RES.state) : 'Not recorded']
      : ['Province of residence on December 31', P.provinceDec31 ? prov(P.provinceDec31) : PROVINCES[who.province] ? `${prov(who.province)} (from Settings)` : 'Not recorded'],
    RES.moved ? ['Moved during the year', RES.livedIn ? RES.livedIn.map((x) => `${prov(x.state)} ${x.from ? `from ${fmtDate(x.from)}` : 'from Jan 1'}`).join(', ') : `${fmtDate(RES.moved.date)}${RES.moved.from ? `, ${prov(RES.moved.from)} to ${prov(RES.moved.to)}` : `, to ${prov(RES.moved.to)}`}`] : null,
    ['Self-employed businesses', biz.length ? biz.map(({ e }) => e.name).join(', ') : 'None this year'],
    gstSet[person]?.from ? ['GST/HST registration', `From ${fmtDate(gstSet[person].from)}${gstSet[person].zeroRated ? ', sales zero-rated' : ''}`] : null,
  ]);

  for (const { e, S } of biz) {
    if (us) {
      doc.h1(`Schedule C: ${e.name}`);
      doc.pairs([
        ['Line 1 · Gross receipts', m2(S.income), S.incomeCategories.length ? `Deposits in: ${S.incomeCategories.join(', ')}. Each deposit is in "Business income.csv".` : '', true],
        ...S.expenseLines.map((l) => [`Line ${l.line} · ${l.label}`, m2(l.amount)]),
        S.ccaTotal ? ['Line 13 · Depreciation and section 179', m2(S.ccaTotal), 'Equipment first used this year, written off in full (100% bonus depreciation, Form 4562). Vehicles have yearly limits.'] : null,
        ['Line 28 · Total expenses', m2(S.expenses + S.ccaTotal), '', true],
        S.home ? ['Line 30 · Business use of home (Form 8829)', m2(S.homeAllowed), [...S.homeLines.map((h) => `${h.what}: ${m2(h.amount)}`), S.homeCarry ? `${m2(S.homeCarry)} can't be used this year (it would create a loss) and carries over.` : ''].filter(Boolean).join(' · ')] : null,
        ['Line 31 · Net profit', m2(S.netIncome), '', true],
      ]);
      const capital = S.cca[0]?.items || [];
      if (capital.length) {
        doc.h2('Equipment first used this year');
        doc.table([{ label: 'Date', width: 1.1 }, { label: 'What', width: 3.6 }, { label: 'Business cost', align: 'right' }], capital.map((i) => [fmtDate(i.date), i.what, m2(i.amount)]));
      }
      const plain = S.rows.filter((r) => r.type === 'expense' && !r.share);
      const shares = Object.values(S.rows.filter((r) => r.share && r.type !== 'home').reduce((g, r) => { const x = g[r.what] || (g[r.what] = { what: r.what, line: r.line, n: 0, amount: 0, deductible: 0 }); x.n++; x.amount += r.amount; x.deductible += r.deductible; return g; }, {}));
      if (plain.length || shares.length) {
        doc.h2('Business expenses');
        doc.table([{ label: 'Date', width: 1.1 }, { label: 'Vendor', width: 1.8 }, { label: 'What', width: 2 }, { label: 'Line', width: 0.5 }, { label: 'Amount', align: 'right', width: 0.9 }, { label: 'Deductible', align: 'right', width: 0.9 }],
          [...plain.map((r) => [fmtDate(r.date), r.vendor, r.what + (r.pct !== 100 ? ` (${r.pct}% business)` : ''), scheduleCLine(r.line), m2(r.amount), m2(r.deductible)]),
            ...shares.map((x) => ['Whole year', `${x.n} payment${x.n === 1 ? '' : 's'}`, x.what, scheduleCLine(x.line), m2(r2(x.amount)), m2(r2(x.deductible))]),
            Object.assign(['Total', '', '', '', '', m2(S.expenses)], { bold: true })]);
        doc.note('Every purchase is listed on its own in "Business expenses.csv", with the receipt or document that backs it up. Sales tax paid is part of each cost.');
      }
      continue;
    }
    doc.h1(`Self-employment (T2125): ${e.name}`);
    doc.pairs([
      ['Gross business income (line 8299)', m2(S.income), S.incomeCategories.length ? `Deposits in: ${S.incomeCategories.join(', ')}. Each deposit is in "Business income.csv".` : '', true],
      ...S.expenseLines.map((l) => [`Line ${l.line} · ${l.label}`, m2(l.amount)]),
      ['Total expenses before CCA and home office', m2(S.expenses), '', true],
      S.home ? ['Business-use-of-home (line 9945)', m2(S.homeAllowed), [...S.homeLines.map((h) => `${h.what}: ${m2(h.amount)}`), S.homeCarry ? `${m2(S.homeCarry)} can't be used this year (it would create a loss) and carries forward.` : ''].filter(Boolean).join(' · ')] : null,
      ['Capital cost allowance (line 9936)', m2(S.ccaTotal), 'The most that can be claimed; see the schedule below.'],
      ['Net business income (line 9946)', m2(S.netIncome), '', true],
    ]);
    doc.note('GST that comes back as an input tax credit is left out of each cost, and costs paid before registering include their GST.');
    if (S.cca.length) {
      doc.h2('Capital cost allowance schedule');
      doc.table([{ label: 'Class', width: 2.4 }, { label: 'Start of year', align: 'right' }, { label: 'Additions', align: 'right' }, { label: 'First-year factor', align: 'right' }, { label: 'CCA (max)', align: 'right' }, { label: 'End of year', align: 'right' }],
        [...S.cca.map((c) => [`${c.cls} · ${classLabel(c.cls)}`, m2(c.opening), m2(c.additions), c.additions ? `${c.factor}×` : '', m2(c.cca), m2(c.closing)]),
          Object.assign(['Total', '', '', '', m2(S.ccaTotal), ''], { bold: true })]);
      if (S.cca.some((c) => c.brought)) doc.note('Some equipment was bought in an earlier year but first claimed this year; it joins the start-of-year balance at its business-use cost.');
      if (S.ccaWaiting.length) doc.note(`Bought but not claimed until a later year: ${S.ccaWaiting.map((w) => `${w.what} (${m2(w.amount)}, from ${w.from})`).join('; ')}.`);
    }
    const capital = S.rows.filter((r) => r.type === 'capital');
    if (capital.length) {
      doc.h2('Equipment bought this year');
      doc.table([{ label: 'Date', width: 1.1 }, { label: 'What', width: 3 }, { label: 'Class', width: 0.6 }, { label: 'Cost', align: 'right' }, { label: 'Business %', align: 'right', width: 0.8 }, { label: 'Added to class', align: 'right' }],
        capital.map((r) => [fmtDate(r.date), [r.what || r.vendor, r.vendor !== 'Equipment list' && r.what ? r.vendor : ''].filter(Boolean).join(' · '), r.cls, m2(r.amount), `${r.pct}%`, m2(r.deductible)]));
    }
    // the purchases, with part-business shares (utilities, phone…) folded into one line each
    const plain = S.rows.filter((r) => r.type === 'expense' && !r.share);
    const shares = Object.values(S.rows.filter((r) => r.share && r.type !== 'home').reduce((g, r) => { const x = g[r.what] || (g[r.what] = { what: r.what, line: r.line, n: 0, amount: 0, deductible: 0 }); x.n++; x.amount += r.amount; x.deductible += r.deductible; return g; }, {}));
    if (plain.length || shares.length) {
      doc.h2('Business expenses');
      doc.table([{ label: 'Date', width: 1.1 }, { label: 'Vendor', width: 1.8 }, { label: 'What', width: 2 }, { label: 'Line', width: 0.5 }, { label: 'Amount', align: 'right', width: 0.9 }, { label: 'Deductible', align: 'right', width: 0.9 }],
        [...plain.map((r) => [fmtDate(r.date), r.vendor, r.what + (r.pct !== 100 ? ` (${r.pct}% business)` : ''), r.line, m2(r.amount), m2(r.deductible)]),
          ...shares.map((x) => ['Whole year', `${x.n} payment${x.n === 1 ? '' : 's'}`, x.what, x.line, m2(r2(x.amount)), m2(r2(x.deductible))]),
          Object.assign(['Total', '', '', '', '', m2(S.expenses)], { bold: true })]);
      doc.note('Every purchase is listed on its own in "Business expenses.csv", with the receipt or document that backs it up.');
    }
  }

  // (the US split is already one entry a state, with unrecorded income under the Dec 31 state)
  if (us0 ? RES.split.length > 1 || RES.unknownBefore > 0 : RES.split.length > 1 || (RES.split.length === 1 && RES.state && RES.split[0].province !== RES.state)) {
    doc.h1(us ? 'Business income by state (part-year returns)' : 'Business income by province (T2203)');
    doc.p(us ? 'We moved during the year, so business income is split by where we lived when it was earned:' : 'The business office (a home office) moved with us, so business income is split by where it was earned:');
    doc.pairs(RES.split.map((s) => [prov(s.province === '?' ? RES.state : s.province), m2(s.income)]));
    if (RES.unknownBefore) doc.note(`${m2(RES.unknownBefore)} came in before the move, and where we lived then isn't recorded in the app, so it's counted above under ${prov(RES.state)}.`);
  }

  doc.h1('Personal items');
  const M = P.moving;
  const SL = plan?.studentLoans || [];
  const stillGoing = Y >= +String(today).slice(0, 4);
  const donations = docs.filter((d) => d.kind === 'donation' && inYear(d.date) && (onReturn.includes(d.person) || d.person == null));
  const by = P.by || {};
  const personal = us ? [
    by.us_wages ? ['Wages (W-2 box 1)', m2(by.us_wages), 'Should match the W-2s.'] : null,
    by.us_withheld ? ['Income tax withheld from wages', m2(by.us_withheld), 'Federal and state together.'] : null,
    by.sep ? ['SEP-IRA or solo 401(k) contributions', m2(by.sep)] : null,
    by.ira ? ['Traditional IRA contributions', m2(by.ira), 'How much is deductible depends on income if either spouse has a workplace plan.'] : null,
    by.hsa ? ['HSA contributions (Form 8889)', m2(by.hsa)] : null,
    by.health_ins ? ['Self-employed health insurance premiums (Form 7206)', m2(by.health_ins)] : null,
    ...SL.map((l) => [`Student loan interest: ${l.name}`, m2(stillGoing ? l.expected : l.paid), 'The lender\'s Form 1098-E has the exact figure.']),
    donations.length ? ['Cash gifts to charity with receipts', m2(r2(donations.reduce((a, d) => a + (d.amount || 0), 0))), `${donations.length} receipt${donations.length === 1 ? '' : 's'}, in Documents/Donation receipts. From 2026, up to $1,000 ($2,000 joint) without itemizing.`] : null,
    P.by.us_instalment ? ['Estimated tax paid toward this year', m2(P.by.us_instalment), 'Federal and state together; the payment due Jan 15 belongs to the year before.'] : null,
  ].filter(Boolean) : [
    P.fhsa ? ['FHSA contributions (Schedule 15)', m2(P.fhsa), 'Should match the T4FHSA slip. Can be deducted this year or carried forward.'] : null,
    P.rrsp ? ['RRSP contributions', m2(P.rrsp), 'Contributions made by the deadline next year can also count for this year.'] : null,
    M.total ? ['Moving expenses (T1-M, line 21900)', m2(M.total), [M.date ? `Moved ${fmtDate(M.date)}` : '', M.transport ? `transport and storage ${m2(M.transport)}` : '', M.vehicle ? `own vehicle ${m2(M.vehicle)}${M.km ? ` (${M.km} km)` : ''}` : '', M.meals ? `meals ${m2(M.meals)}` : '', M.lodging ? `lodging ${m2(M.lodging)}` : '', M.other ? `other ${m2(M.other)}` : '', M.incomeAfter != null ? `business income since the move ${m2(M.incomeAfter)}` : ''].filter(Boolean).join(' · ')] : null,
    ...SL.map((l) => [`Student loan interest (line 31900): ${l.name}`, m2(stillGoing ? l.expected : l.paid), stillGoing ? 'The app\'s estimate including the December payment; the lender\'s yearly statement has the exact figure.' : 'From the payments; the lender\'s yearly statement has the exact figure.']),
    P.tuition ? ['Unused federal tuition carried in', m2(P.tuition.amount), `From the notice of assessment entered for ${P.tuition.year}.`] : null,
    donations.length ? ['Charitable donations with official receipts (Schedule 9)', m2(r2(donations.reduce((a, d) => a + (d.amount || 0), 0))), `${donations.length} receipt${donations.length === 1 ? '' : 's'}, in Documents/Donation receipts.`] : null,
    P.instalments ? ['Tax instalments paid toward this year (line 47600)', m2(P.instalments)] : null,
  ].filter(Boolean);
  if (personal.length) doc.pairs(personal);
  else doc.p('None recorded for this year.');
  if (donations.length) doc.table([{ label: 'Date', width: 1 }, { label: 'Charity', width: 3 }, { label: 'Amount', align: 'right', width: 1 }], donations.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '')).map((d) => [fmtDate(d.date), d.vendor || d.title, m2(d.amount)]));
  if (P.items.length) {
    doc.h2('Each personal item');
    doc.table([{ label: 'Date', width: 1 }, { label: 'What', width: 2.5 }, { label: 'Amount', align: 'right', width: 1 }, { label: 'Note', width: 2 }],
      P.items.map((i) => [fmtDate(i.date), taxKindLabel(i.kind, us), m2(i.value), [i.kind === 'moving_vehicle' && i.km ? `${i.km} km × $${i.rate}/km` : '', i.tx_id && txById.get(i.tx_id) ? txById.get(i.tx_id).description : '', i.note || ''].filter(Boolean).join(' · ')]));
  }
  const owing = (data.taxItems || []).filter((i) => i.kind === (us ? 'us_tax_owing' : 'tax_owing') && (i.person == null || onReturn.includes(i.person)) && i.year < Y).sort((a, b) => a.year - b.year);
  if (owing.length) {
    doc.h2(us ? 'Earlier returns' : 'Earlier notices of assessment');
    // US: one figure a year, worked out as the reminders do (a joint total entered by both spouses counts once)
    // separate returns that year: one row each, so every figure matches a Form 1040
    const name = (id) => (data.users || []).find((u) => u.id === id)?.display_name || '';
    if (us) doc.pairs([...new Set(owing.map((i) => i.year))].flatMap((y) => {
      const R = returnParts(owing.filter((i) => i.year === y), (i) => i.amount ?? txById.get(i.tx_id)?.amount ?? 0, usFiler(data, person).jointYears.includes(y));
      if (R.same || R.people.length + (R.nobody ? 1 : 0) <= 1) return [[`Total tax for ${y}`, m2(R.same ? R.joint : R.people.reduce((a, x) => a + x.total, 0) + R.nobody)]];
      return [...R.people.map((x) => [`Total tax for ${y} (${name(x.person)})`, m2(x.total)]), ...(R.nobody ? [[`Total tax for ${y}`, m2(R.nobody)]] : [])];
    }));
    else doc.pairs(owing.map((i) => [`Net tax owing for ${i.year} (lines 43500 minus 43700)`, m2(i.amount)]));
  }

  if (G) {
    doc.h1(`GST/HST return (GST34): ${fmtDate(G.from)} to ${fmtDate(G.to)}`);
    doc.pairs([
      ['Line 101 · Sales and other revenue', m2(G.l101), G.salesFrom === 'tracked' ? 'Business income tracked in the app from the start of this period.' : G.salesFrom === 'entered' ? 'Entered by hand (not tracked in the app).' : 'Not entered yet.'],
      ['Line 103 · GST/HST collected', m2(G.l103), G.zeroRated ? 'Sales are zero-rated (services to a business outside Canada).' : ''],
      ['Line 106 · Input tax credits', m2(G.l106)],
      ['Line 109 · Net tax', m2(G.l109), G.refund ? 'A refund.' : '', true],
    ]);
    doc.note(`Registered from ${fmtDate(G.regFrom)}. Filed once a year: due ${fmtDate(G.fileBy)}${G.owing ? `, payment due ${fmtDate(G.payBy)}` : ''}.`);
    const its = G.items.filter((i) => i.gst || i.itc || i.rule === 'missing' || i.rule === 'needs value');
    if (its.length) doc.table([{ label: 'Date', width: 1 }, { label: 'Bought from', width: 1.6 }, { label: 'What', width: 2 }, { label: 'GST paid', align: 'right', width: 0.8 }, { label: 'Credit', align: 'right', width: 0.8 }, { label: 'Why', width: 2 }],
      [...its.map((i) => [fmtDate(i.date), i.vendor, i.what + (i.onHand ? ' (owned on the start date)' : ''), i.gst == null ? 'not entered' : m2(i.gst), m2(i.itc), ITC_RULES[i.rule] || i.rule]), Object.assign(['Line 106', '', '', '', m2(G.l106), ''], { bold: true })]);
  }

  if (plan && plan.country === 'US') {
    const E = plan.estimate;
    doc.h1('The app\'s own tax estimate (for comparison)');
    doc.pairs([
      [`Net business profit${plan.spouse != null ? ', both spouses' : ''}${plan.projected ? ' (projected for the full year)' : ''}`, m2(E.net)],
      E.wages ? ['Wages', m2(E.wages)] : null,
      E.interest ? ['Interest', m2(E.interest)] : null,
      E.dividends ? ['Dividends', m2(E.dividends), E.qualified ? `${m2(E.qualified)} qualified` : ''] : null,
      E.capital ? ['Capital gain or loss (net, after the $3,000 loss limit)', m2(E.capital)] : null,
      E.otherIncome ? ['Other income', m2(E.otherIncome)] : null,
      ['Adjusted gross income', m2(E.agi)],
      E.itemizing
        ? ['Itemized deductions (Schedule A)', m2(E.deduction), `state and local tax ${m2(E.itemized.salt)}, mortgage interest ${m2(E.itemized.mortgage)}, medical ${m2(E.itemized.medical)}, charity ${m2(E.itemized.gifts)}`]
        : ['Standard deduction', m2(E.standard), E.itemized?.total ? `itemizing would give ${m2(E.itemized.total)}` : ''],
      E.charity ? ['Cash gifts to charity (not itemizing)', m2(E.charity)] : null,
      E.senior ? ['Deduction for 65 or older', m2(E.senior)] : null,
      ['Qualified business income deduction', m2(E.qbi)],
      ['Taxable income', m2(E.taxable)],
      ['Federal income tax', m2(E.federal), [E.gainsTax ? `${m2(E.gainsTax)} at capital gains rates` : '', ...[['child', 'child tax credit'], ['care', 'child care credit'], ['education', 'education credits'], ['savers', 'saver\'s credit'], ['eitc', 'earned income credit']].filter(([k]) => E.credits?.[k]).map(([k, l]) => `less ${m2(E.credits[k])} ${l}`)].filter(Boolean).join(', ')],
      E.niit ? ['Net investment income tax', m2(E.niit)] : null,
      ['Self-employment tax', m2(E.seTotal)],
      E.addlMedicare ? ['Additional Medicare tax', m2(E.addlMedicare)] : null,
      ...E.states.map((x) => [`${prov(x.state)} tax`, m2(x.tax), E.states.length > 1 ? `${pct(x.share)} of business income` : '']),
      E.local ? ['Local income tax', m2(E.local)] : null,
      ['Total for the year', m2(E.total), '', true],
      E.withheld ? ['Withheld from wages', `-${m2(E.withheld)}`] : null,
      E.instalments ? ['Estimated payments already made', `-${m2(E.instalments)}`] : null,
      ['Left to pay', m2(E.owing), '', true],
    ]);
    doc.note('Federal income tax (standard deduction or itemizing, whichever is larger), investment income, self-employment tax, the QBI deduction, the child tax, child care, education, saver\'s and earned income credits, the net investment income tax, and state and local income tax, with the personal items above. It leaves out the premium tax credit and less common credits, and states\' own itemized deductions, so the real return will differ.');
  } else if (plan) {
    const E = plan.estimate;
    doc.h1('The app\'s own tax estimate (for comparison)');
    doc.pairs([
      [`Net business income${plan.projected ? ' (projected for the full year)' : ''}`, m2(E.net)],
      ['CPP on self-employment, both halves', m2(E.cpp.total)],
      ['Taxable income', m2(E.taxable)],
      ['Federal tax', m2(E.federal)],
      ...E.provincial.map((x) => [`${prov(x.province)} tax`, m2(x.tax), E.provincial.length > 1 ? `${pct(x.share)} of business income` : '']),
      ['Total for the year', m2(E.total), '', true],
      E.instalments ? ['Instalments already paid', `-${m2(E.instalments)}`] : null,
      ['Left to pay', m2(E.owing), '', true],
    ]);
    doc.note('Federal and provincial tax and CPP on business income only, with the FHSA, RRSP, moving costs, unused tuition and student loan interest above. It leaves out donations, other income and other credits, so the real return will differ.');
  }

  const checks = [];
  if (G?.missing.length) checks.push(`${G.missing.length} business cost${G.missing.length === 1 ? ' is' : 's are'} missing the GST paid, so the input tax credits may be incomplete.`);
  const unassigned = (data.entities || []).length > 1 ? businessReport({ ...base, from: `${Y}-01-01`, to: `${Y}-12-31` }).filter((r) => r.entity == null).length : 0;
  if (unassigned) checks.push(`${unassigned} business purchase${unassigned === 1 ? " isn't" : "s aren't"} assigned to a business, so ${unassigned === 1 ? "it's" : "they're"} not in the totals above.`);
  if (plan?.tuitionStale) checks.push(`The unused tuition on file is from ${P.tuition.year}; the latest notice of assessment may have a different amount.`);
  if (us && RES.moved && RES.livedIn?.[0]?.from && !RES.unknownBefore) checks.push('We moved during the year, but where we lived before the move isn\'t recorded in the app.');
  if (us && RES.unknownBefore) checks.push('We moved during the year, but where we lived before the move isn\'t recorded in the app, so income from before it is counted for the new state.');
  if (biz.some(({ S }) => S.income) && (us ? !RES.state : !P.provinceDec31 && !PROVINCES[who.province])) checks.push(us ? 'The state of residence isn\'t recorded in the app.' : 'The province of residence isn\'t recorded in the app.');
  if (checks.length) { doc.h1('Worth checking'); for (const c of checks) doc.p(`• ${c}`); }

  doc.h1('In this package');
  doc.pairs([
    ['Summary.pdf', 'this file'],
    ['Business expenses.csv', `${rows.length} row${rows.length === 1 ? '' : 's'}`, us ? 'Every business purchase, with its Schedule C line, deductible amount and the file that backs it up.' : 'Every business purchase, with its T2125 line or CCA class, GST, deductible amount and the file that backs it up.'],
    ['Business income.csv', `${income.length} deposit${income.length === 1 ? '' : 's'}`],
    ...[...new Set(docSection.filter(([, d]) => docFiles.get(d.id)).map(([s]) => s))].map((s) => [`Documents/${s}`, `${docSection.filter(([x, d]) => x === s && docFiles.get(d.id)).length} file(s)`]),
    photoFiles.size ? ['Receipt photos', `${photoFiles.size} photo${photoFiles.size === 1 ? '' : 's'}`] : null,
  ]);

  const summary = doc.toBuffer();
  const ordered = [
    { name: `${folder}/Summary.pdf`, data: summary },
    { name: `${folder}/Business expenses.csv`, data: Buffer.from(expenseCsv, 'utf8') },
    { name: `${folder}/Business income.csv`, data: Buffer.from(incomeCsv, 'utf8') },
    ...out,
  ];
  return { name: `${safeName(`${who.username} taxes ${Y}`).replace(/\s+/g, '-').toLowerCase()}.zip`, folder, files: ordered };
}

/** The package as zip bytes, plus its file name. */
export async function accountantZip(data, opts, files) {
  const pack = await accountantPack(data, opts, files);
  return { name: pack.name, data: makeZip(pack.files) };
}
