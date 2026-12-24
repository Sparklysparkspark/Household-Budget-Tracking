import { gstReturn, gstReg, ITC_RULES, lifeOf, guessLife, shopName, localDay, addDay, addMonths, esc, yearFraction, formsFor, PROVINCES, businessReport, taxSummary, personalTax, TAX_ITEM_KINDS, TAX_ITEM_KINDS_US, US_SIGNED_KINDS, caItems, taxKindLabel, T2125_LINES, US_STATES, regionName, scheduleCLine, usLineLabel, CCA_CLASSES, lineLabel, classLabel, splitGroceryBudget, buildModel, recurring, enrich, money, moneyIn, setHomeCurrency, MONTHS, flowPart } from './finance.js?v=25';
import { priceObservations, priceBook, overpaid, storeSavings, unitShow, parseSize, prefKey, STAPLES, WEIGHED } from './prices.js?v=2';
import { taxPlan, ratesFor, taxCountry } from './tax.js?v=9';
import { STATUSES, statusLabel, usFiler, usRatesFor, usFormsFor, usStateFor, usResidence } from './ustax.js?v=1';
import { upcomingInstalments } from './instalments.js?v=4';
import { loansToday, loanPayments, payMore, bestTarget, interestPaidIn } from './loans.js?v=3';
import { incomeByYear, yearOverYear, LADDERS, percentileOf, describePercentile } from './compare.js?v=2';
import { wrapped } from './wrapped.js?v=10';
import { showWrapped } from './wrapped-ui.js?v=7';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const m0 = (n) => money(n), m2 = (n) => money(n, 2);
// "1 transaction", "3 transactions"
const plural = (n, word, many = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : many}`;
// Type dropdowns: the saved values stay lowercase, the labels are capitalised
const KINDS = [['expense', 'Expense'], ['income', 'Income'], ['transfer', 'Transfer']];
const pct = (n, d = 0) => (n == null || !isFinite(n) ? '—' : `${(n * 100).toFixed(d)}%`);
const fmtDate = (d, o = { month: 'short', day: 'numeric', year: 'numeric' }) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { ...o, timeZone: 'UTC' }) : '');
// The server stamps changes in UTC, so an evening change would show as tomorrow: turn a stamp into the local day.
// Takes an ISO stamp ("...Z") or SQLite's "YYYY-MM-DD HH:MM:SS" (also UTC, just without the Z).
const stampDay = (x) => {
  if (!x || x.length <= 10) return x || '';
  const d = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(x) ? x : `${x.replace(' ', 'T')}Z`);
  return isNaN(d) ? x.slice(0, 10) : localDay(d);
};

const state = {
  data: null, model: null, tab: 'overview', charts: [],
  year: +new URLSearchParams(location.search).get('year') || null,
  tx: { q: '', month: '', week: '', by: localStorage.getItem('txBy') || 'month', chart: localStorage.getItem('txChart') || 'time', group: localStorage.getItem('txGroup') || 'cat', per: localStorage.getItem('txPer') || 'total', cat: '', view: 'all', limit: 200, since: '', ids: null, from: '' },
  csv: null,
};

// ---------- api ----------
async function api(path, opts = {}) {
  const res = await fetch(path, { credentials: 'same-origin', ...opts, headers: { 'X-Requested-With': 'hf', ...(opts.body && typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
  if (res.status === 401 && !path.startsWith('/api/login') && !path.startsWith('/api/setup')) { showAuth(); throw new Error('Please sign in'); }
  const ct = res.headers.get('content-type') || '';
  const body = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}
const post = (p, b) => api(p, { method: 'POST', body: JSON.stringify(b) });
const patch = (p, b) => api(p, { method: 'PATCH', body: JSON.stringify(b) });

// ---------- hide amounts ----------
// Wraps every dollar amount on the page in <span class="amt">, so "hide amounts"
// can blur them (and the charts) when someone else can see the screen.
const MONEY_RE = /-?(?:CA)?\$\s?[\d,]+(?:\.\d+)?[kKM]?/g;
function markMoney(root = document.body) {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const hits = [];
  while (walk.nextNode()) {
    const n = walk.currentNode;
    if (MONEY_RE.test(n.nodeValue) && !n.parentElement.closest('.amt, script, style, option, textarea, select')) hits.push(n);
    MONEY_RE.lastIndex = 0;
  }
  for (const n of hits) {
    const frag = document.createDocumentFragment();
    let last = 0;
    n.nodeValue.replace(MONEY_RE, (m, off) => {
      frag.append(n.nodeValue.slice(last, off));
      const s = document.createElement('span'); s.className = 'amt'; s.textContent = m; frag.append(s);
      last = off + m.length;
    });
    frag.append(n.nodeValue.slice(last));
    n.replaceWith(frag);
  }
}
const setPrivate = (on) => {
  document.body.classList.toggle('private', on);
  localStorage.setItem('hf-private', on ? '1' : '');
  const b = document.getElementById('privacyBtn');
  if (b) { b.setAttribute('aria-pressed', on); b.title = on ? 'Show amounts' : 'Hide amounts'; b.setAttribute('aria-label', b.title); }
};
// only look at what was just added, so big tables and chart tooltips stay fast
new MutationObserver((muts) => {
  for (const m of muts) for (const n of m.addedNodes) {
    if (n.nodeType === 1 && !n.classList.contains('amt')) markMoney(n);
    else if (n.nodeType === 3 && n.parentElement && !n.parentElement.classList.contains('amt')) markMoney(n.parentElement);
  }
  queueFades();
}).observe(document.documentElement, { childList: true, subtree: true });

// ---------- sideways scrolling and sticky rows ----------
// Tables and the tab row that scroll sideways get a fade on the edge that has more, so it's clear they scroll.
function updateFades(el) {
  const more = el.scrollWidth - el.clientWidth > 2;
  el.classList.toggle('fade-l', more && el.scrollLeft > 2);
  el.classList.toggle('fade-r', more && el.scrollLeft < el.scrollWidth - el.clientWidth - 2);
}
let fadeFrame = 0;
function queueFades() {
  if (fadeFrame) return;
  fadeFrame = requestAnimationFrame(() => {
    fadeFrame = 0;
    $$('.table-wrap, .tabs').forEach(updateFades);
    // where the sticky rows end: the top bar (when it sticks) and the tab row under it
    const bar = $('.topbar'), tabs = $('#tabs');
    const barH = bar && getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0;
    document.documentElement.style.setProperty('--topbar-h', `${barH}px`);
    document.documentElement.style.setProperty('--sticky-h', `${barH + (tabs?.offsetHeight || 0)}px`);
  });
}
document.addEventListener('scroll', (e) => { if (e.target.classList?.contains('table-wrap') || e.target.id === 'tabs') updateFades(e.target); }, true);
window.addEventListener('resize', queueFades);

// the toast stays in the page (it's hidden while empty) so screen readers announce each message
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.hidden = false; t.textContent = msg;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.textContent = ''), ms);
}
// ---------- budget groups (categories) for a new budget ----------
// A starter list to tick, rename and add to, with monthly amounts. Spending goes in groups; income has its own.
const STARTER_GROUPS = [
  ['Housing', 'Rent or mortgage, property tax', true], ['Groceries', '', true], ['Transport', 'Fuel, transit, parking, car costs', true],
  ['Bills and utilities', 'Power, water, heat', true], ['Phone and internet', '', true], ['Eating out', 'Restaurants, coffee, takeout', true],
  ['Fun', 'Hobbies, outings, entertainment', true], ['Giving', 'Church, charities', true, 'giving'], ['Insurance', '', false], ['Health', 'Pharmacy, dental, glasses', false],
  ['Debt payments', 'Loans, credit card interest', false], ['Clothing', '', false], ['Household supplies', '', false], ['Kids', '', false],
  ['Gifts', '', false], ['Subscriptions', 'Streaming, apps, memberships', false], ['Travel', '', false], ['Pets', '', false],
];
const STARTER_INCOME = [['Pay', 'Wages or business income', true, 'earned'], ['Paid back to you', 'Money others pay you back', true, 'reimbursement'], ['Other income', 'Gifts, refunds, interest', false, 'other']];
function openGroupsSetup() {
  const dlg = $('#groupsDialog'), f = $('#groupsForm');
  const have = new Set((state.data?.categories || []).map((c) => `${c.kind}:${c.name.toLowerCase()}`));
  const row = (kind, [name, hint, on, role], i) => have.has(`${kind}:${name.toLowerCase()}`) ? '' : `<tr>
    <td><input type="checkbox" name="on" value="${kind}${i}" ${on ? 'checked' : ''} aria-label="Use ${esc(name)}"></td>
    <td class="left"><input class="grp-name" data-k="${kind}${i}" data-role="${role || ''}" value="${esc(name)}" aria-label="Name">${hint ? ` <small class="meta">${esc(hint)}</small>` : ''}</td>
    <td>${kind === 'expense' ? `<input type="number" min="0" step="10" inputmode="decimal" class="grp-amt" data-k="${kind}${i}" placeholder="No limit" aria-label="Monthly amount for ${esc(name)}">` : ''}</td></tr>`;
  f.innerHTML = `<h2>Set up your budget groups</h2>
    <p>Every purchase goes into a group, like Groceries or Housing. Tick the ones that fit your household, rename any, and add a monthly amount if you want a budget for it (you can leave it blank). You can change all of this later in Settings.</p>
    <table class="cats groups-setup"><thead><tr><th></th><th class="left">Spending</th><th>Each month</th></tr></thead><tbody id="grpExp">${STARTER_GROUPS.map((g, i) => row('expense', g, i)).join('')}</tbody></table>
    <p class="btn-row"><input id="grpNew" placeholder="Another group, e.g. Tuition" aria-label="Add another group" maxlength="60"> <button type="button" class="btn small" id="grpAdd">Add</button></p>
    <table class="cats groups-setup"><thead><tr><th></th><th class="left">Income</th><th></th></tr></thead><tbody>${STARTER_INCOME.map((g, i) => row('income', g, i)).join('')}</tbody></table>
    <p class="btn-row"><button class="btn primary" value="save">Save these groups</button> <button class="btn ghost" value="skip" formnovalidate>Skip for now</button></p>`;
  let extra = 0;
  $('#grpAdd').onclick = () => {
    const name = $('#grpNew').value.trim(); if (!name) return;
    $('#grpExp').insertAdjacentHTML('beforeend', row('expense', [name, '', true], `x${extra++}`)); $('#grpNew').value = ''; $('#grpNew').focus();
  };
  $('#grpNew').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#grpAdd').click(); } };
  f.onsubmit = (e) => {
    e.preventDefault();
    const skip = e.submitter?.value === 'skip';
    const on = new Set(new FormData(f).getAll('on'));
    const groups = skip ? [] : $$('.grp-name', f).filter((n) => on.has(n.dataset.k) && n.value.trim()).map((n) => ({
      kind: n.dataset.k.startsWith('income') ? 'income' : 'expense', name: n.value.trim(), role: n.dataset.role || undefined,
      budget: $(`.grp-amt[data-k="${n.dataset.k}"]`, f)?.value || null,
    }));
    act(async () => { await post('/api/categories/starter', { groups }); dlg.close(); await reload(); }, skip ? null : 'Budget groups saved');
  };
  openDialog(dlg);
}

// opens a pop-up: named by its heading for screen readers, and focus goes back to what opened it
function openDialog(dlg) {
  const h = dlg.querySelector('h2, h3');
  if (h) { h.id ||= `${dlg.id}Title`; dlg.setAttribute('aria-labelledby', h.id); }
  if (dlg.open) return;
  const from = document.activeElement;
  dlg.addEventListener('close', () => { if (from && from !== document.body && from.isConnected) from.focus({ preventScroll: true }); }, { once: true });
  dlg.showModal();
}
async function act(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { toast(e.message, 5000); throw e; }
}

// ---------- auth ----------
async function boot() {
  try {
    const s = await api('/api/session');
    firstRun = { setupCode: s.setupCode || '', defaultService: s.defaultService || '' };
    if (!s.user) { showAuth(s.needsSetup); if (s.setupCode) { $('[name=setupCode]').value = s.setupCode; $('#setupCodeField').hidden = true; $('#authHelp').textContent = 'Your budget is kept on this computer. Pick a username and password for yourself; you can add a second person in Settings afterwards.'; } return; }
    state.me = s.user;
    $('#auth').hidden = true; $('#app').hidden = false;
    await reload();
    state.sync = await api('/api/sync').catch(() => null);
    if (state.sync?.billing) render();
    startDesktopReminders();
    // a brand-new budget: set up its budget groups before anything else, so it's clear they're needed
    const d = state.data;
    if (!d.settings.groupsSetUp && !d.transactions.length && !d.categories.some((c) => c.kind === 'expense')) openGroupsSetup();
  } catch (e) {
    // a server that can't be reached (or a load that failed) would otherwise leave a blank page
    showAuth();
    const err = $('#authError'); err.textContent = `Couldn't load your budget: ${e.message}`; err.hidden = false;
  }
}
// desktop app: tax instalment reminders as notifications, a week before each due date (the phone apps schedule their own)
let reminderTimer = null;
function startDesktopReminders() {
  if (!/Electron\//.test(navigator.userAgent) || typeof Notification === 'undefined' || reminderTimer) return;
  const check = async () => {
    let list;
    try { ({ reminders: list } = await api('/api/reminders')); } catch { return; }
    const today = localDay();
    for (const r of list) {
      const key = `hf-reminded:${state.me?.id}:${r.id}`;
      if (r.remindOn > today || r.due < today || localStorage.getItem(key)) continue;
      if (Notification.permission === 'default') await Notification.requestPermission();
      if (Notification.permission !== 'granted') return;
      new Notification(r.title, { body: r.body });
      localStorage.setItem(key, '1');
    }
  };
  check();
  reminderTimer = setInterval(check, 3600e3);
}
// First run: choose an account (the hosted service) or this computer only. setupCode is filled in on the desktop app.
let firstRun = { setupCode: '', defaultService: '' };
function showAuth(setup = false) {
  $('#app').hidden = true; $('#auth').hidden = false;
  $('#authChoice').hidden = !setup; $('#authForm').hidden = setup; $('#authHosted').hidden = true; $('#authBack').hidden = !setup;
  $('#userLabel').textContent = setup ? 'Username' : 'Username or email';
  $('#authTitle').textContent = setup ? 'Create the first account' : 'Sign in';
  $('#authHelp').textContent = setup ? 'Enter the setup code from the app\'s logs (TrueNAS: Apps → household-budget → Logs). You can add a second person in Settings afterwards.' : '';
  $('#setupCodeField').hidden = !setup; $('#nameField').hidden = !setup;
  $('#authBtn').textContent = setup ? 'Create account' : 'Sign in';
  $('#authForm').dataset.mode = setup ? 'setup' : 'login';
  $('[name=password]', $('#authForm')).autocomplete = setup ? 'new-password' : 'current-password';
}
$('#chooseLocal').onclick = () => { $('#authChoice').hidden = true; $('#authForm').hidden = false; };
$('#chooseHosted').onclick = () => {
  $('#authChoice').hidden = true; const box = $('#authHosted'); box.hidden = false;
  hostedForm(box, { setupCode: firstRun.setupCode, defaultService: firstRun.defaultService, askCode: !firstRun.setupCode, onBack: () => { box.hidden = true; $('#authChoice').hidden = false; }, onDone: () => boot() });
};
$('#authBackLink').onclick = (e) => { e.preventDefault(); $('#authForm').hidden = true; $('#authChoice').hidden = false; };

/**
 * Sign in to your account, or make one. Signing in sets everything up: a new account's budget is the one on this
 * computer; an account that has one already brings it here (asking first if this computer has its own).
 */
function hostedForm(box, { setupCode = '', defaultService = '', askCode = false, onBack, onDone, heading = true }) {
  let mode = 'signin', other = !defaultService;
  const draw = (msg) => {
    box.innerHTML = `<form class="hosted-form" autocomplete="on">
      ${heading ? `<h1>${mode === 'signin' ? 'Sign in to your account' : 'Create an account'}</h1>` : ''}
      ${msg ? `<p class="notice">${msg}</p>` : ''}
      ${askCode ? '<label class="field">Setup code<input name="setupCode" autocomplete="off" spellcheck="false" required></label><p class="meta">Printed in the app\'s logs the first time it starts.</p>' : ''}
      ${mode === 'signup' ? '<label class="field">Your name<input name="name" autocomplete="name" required></label>' : ''}
      <label class="field">Email<input name="email" type="email" autocomplete="username" required></label>
      <label class="field">Password<input name="password" type="password" autocomplete="${mode === 'signin' ? 'current-password' : 'new-password'}" minlength="8" required></label>
      ${other ? `<label class="field">Service address<input name="service" type="url" placeholder="https://…" ${defaultService ? '' : 'required'}></label>` : ''}
      <p class="error" role="alert" hidden></p>
      <p><button class="btn primary">${mode === 'signin' ? 'Sign in' : 'Create account'}</button></p>
      <p class="meta">${mode === 'signin' ? 'New here? <a href="#" data-k="signup">Create an account</a>' : 'Have an account? <a href="#" data-k="signin">Sign in</a>'}
        ${defaultService && !other ? ' · <a href="#" data-k="other">Use a different service</a>' : ''}${onBack ? ' · <a href="#" data-k="back">Back</a>' : ''}</p>
    </form>`;
    const f = $('form', box), err = $('.error', box);
    $$('[data-k]', box).forEach((a) => (a.onclick = (e) => {
      e.preventDefault();
      if (a.dataset.k === 'back') return onBack();
      if (a.dataset.k === 'other') other = true; else mode = a.dataset.k;
      draw();
    }));
    f.onsubmit = async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(f)); v.setupCode = v.setupCode || setupCode;
      const btn = $('button', f); btn.disabled = true; err.hidden = true;
      try {
        if (mode === 'signup') {
          await post('/api/hosted/signup', v);
          mode = 'signin'; draw(`We sent a link to <b>${esc(v.email)}</b>. Open it to confirm your email, then sign in here.`);
          return;
        }
        let r = await post('/api/hosted/start', v);
        if (r.choose) {
          if (!confirm(`Your account already has a budget (${r.household}). Use it on this computer? The budget that's here now is kept as a backup file.`)) { btn.disabled = false; return; }
          r = await post('/api/hosted/start', { ...v, replace: true });
        }
        onDone();
      } catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; }
    };
  };
  draw();
}

$('#authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  const err = $('#authError'); err.hidden = true;
  try {
    await post(e.target.dataset.mode === 'setup' ? '/api/setup' : '/api/login', f);
    e.target.reset(); boot();
  } catch (x) { err.textContent = x.message; err.hidden = false; }
});
setPrivate(!!localStorage.getItem('hf-private'));
$('#privacyBtn').onclick = () => setPrivate(!document.body.classList.contains('private'));
$('#logoutBtn').onclick = async () => { await post('/api/logout', {}); clearInterval(reminderTimer); reminderTimer = null; location.hash = ''; showAuth(); };

// ---------- load & render ----------
async function reload() {
  state.data = await api('/api/data');
  rebuild();
}
function rebuild() {
  const d = state.data;
  setHomeCurrency(d.settings.currency);
  document.body.classList.toggle('no-ca-tax', !taxOn());
  state.cats = new Map(d.categories.map((c) => [c.id, c]));
  state.users = new Map(d.users.map((u) => [u.id, u.display_name]));
  state.shopNames = new Map((d.shopNames || []).map((s) => [s.key, s.name]));
  state.receiptByTx = new Map();
  for (const r of d.receipts) if (r.tx_id) { if (!state.receiptByTx.has(r.tx_id)) state.receiptByTx.set(r.tx_id, []); state.receiptByTx.get(r.tx_id).push(r); }
  state.model = buildModel(d, { year: state.year, taxFor: taxByMonth });
  render();
}

function render() {
  const M = state.model;
  $('#tooltip').hidden = true; // a pop-up from the last screen's chart
  state.charts.forEach((c) => c.destroy()); state.charts = [];
  $('#yearSelect').innerHTML = (M.years.length ? M.years : [M.year]).map((y) => `<option ${y === M.year ? 'selected' : ''}>${y}</option>`).join('');
  const last = state.data.transactions[0];
  $('#meta').textContent = `${state.me.display_name} · ${state.data.transactions.length.toLocaleString()} transactions${last ? ` · latest ${fmtDate(last.date)}` : ''}`;
  const tab = (location.hash || '#overview').slice(1).split('?')[0], was = state.tab;
  state.tab = $(`[data-page="${tab}"]`) ? tab : 'overview';
  if (was !== state.tab) window.scrollTo(0, 0);   // a new tab starts at its top
  $$('#tabs a').forEach((a) => {
    if (a.dataset.tab !== state.tab) return a.removeAttribute('aria-current');
    a.setAttribute('aria-current', 'page');
    // on a phone the tab row scrolls sideways: keep the open tab in view
    const nav = $('#tabs'), r = a.getBoundingClientRect(), n = nav.getBoundingClientRect();
    if (r.left < n.left || r.right > n.right) nav.scrollLeft += r.left - n.left - 16;
  });
  $$('[data-page]').forEach((s) => (s.hidden = s.dataset.page !== state.tab));
  if (!state.data.transactions.length && !['import', 'settings', 'business', 'documents', 'loans'].includes(state.tab)) return renderEmpty();
  ({ overview: renderOverview, transactions: renderTransactions, reimbursements: renderReimb, receipts: renderReceipts, business: renderBusiness, documents: renderDocuments, insights: renderInsights, wrapped: renderWrapped, loans: renderLoans, import: renderImport, settings: renderSettings })[state.tab]();
}
function renderEmpty() {
  $(`#tab-${state.tab}`).innerHTML = `<div class="card empty-state"><h2>No transactions yet</h2><p>Start by importing your budget spreadsheet (for history) or a CSV from your bank.</p><p><a class="btn primary" href="#import">Go to Import</a></p></div>`;
}
window.addEventListener('hashchange', () => state.data && render());
$('#yearSelect').onchange = (e) => { state.year = +e.target.value; const u = new URL(location); u.searchParams.set('year', state.year); history.replaceState(null, '', u); rebuild(); };

// ---------- charts ----------
const chartMeta = new WeakMap();
function htmlTooltip(ctx) {
  const tip = $('#tooltip'), t = ctx.tooltip;
  if (!t || t.opacity === 0) { tip.hidden = true; return; }
  const meta = chartMeta.get(ctx.chart) || {};
  const rows = (t.dataPoints || []).filter((p) => p.raw != null).map((p) => {
    const one = (v) => (Array.isArray(v) ? v[p.dataIndex] : v);
    const c = one(p.dataset._swatch) || (p.chart.config.type === 'doughnut' ? one(p.dataset.backgroundColor) : one(p.dataset.borderColor) || one(p.dataset.backgroundColor));
    return `<div class="t-row"><span class="k"><i class="swatch" style="background:${c}"></i>${esc(p.dataset.label)}</span><span class="v">${m0(p.raw)}</span></div>`;
  });
  const idx = t.dataPoints?.[0]?.dataIndex;
  tip.innerHTML = `<div class="t-title">${esc(t.title?.[0] || '')}</div>${rows.join('')}${meta.extra && idx != null ? meta.extra(idx) : ''}`;
  tip.hidden = false;
  const r = ctx.chart.canvas.getBoundingClientRect();
  let x = r.left + t.caretX + 14, y = r.top + t.caretY - 10;
  if (x + tip.offsetWidth > innerWidth - 8) x = r.left + t.caretX - tip.offsetWidth - 14;
  if (y + tip.offsetHeight > innerHeight - 8) y = innerHeight - tip.offsetHeight - 8;
  tip.style.left = `${Math.max(8, x)}px`; tip.style.top = `${Math.max(8, y)}px`;
}
function chartOpts(extra = {}) {
  const t2 = css('--text-secondary');
  return {
    responsive: true, maintainAspectRatio: false, animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: { legend: { display: false }, tooltip: { enabled: false, external: htmlTooltip } },
    scales: {
      x: { grid: { display: false }, ticks: { color: t2 }, border: { color: css('--border') }, ...(extra.x || {}) },
      y: { grid: { color: css('--grid') }, border: { display: false }, ticks: { color: t2, callback: (v) => (Math.abs(v) >= 1000 ? `$${+(v / 1000).toFixed(v % 1000 ? 1 : 0)}k` : `$${v}`) }, ...(extra.y || {}) },
    },
    ...(extra.options || {}),
  };
}
// a chart is a picture to a screen reader: give it a name that says what it shows
function describeChart(canvas, config) {
  const base = canvas.dataset.label ??= canvas.getAttribute('aria-label') || 'Chart';
  const sets = (config.data?.datasets || []).map((d) => d.label).filter(Boolean);
  const labels = (config.data?.labels || []).map((l) => (Array.isArray(l) ? l.join(' ') : String(l)));
  const named = config.type === 'doughnut' ? 'Slices' : config.options?.indexAxis === 'y' ? 'Bars' : '';
  const span = named ? (labels.length ? ` ${named}: ${labels.slice(0, 12).join(', ')}${labels.length > 12 ? ' and more' : ''}.` : '') : labels.length > 1 ? ` From ${labels[0]} to ${labels[labels.length - 1]}.` : '';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `${base}.${sets.length ? ` Shows ${sets.join(', ')}.` : ''}${span}`);
}
function makeChart(canvas, config, meta = {}) {
  describeChart(canvas, config);
  const c = new Chart(canvas, config); chartMeta.set(c, meta);
  canvas.addEventListener('mouseleave', () => ($('#tooltip').hidden = true));
  state.charts.push(c); return c;
}
// The chart pop-up is one box for the whole page. A touch screen has no "mouse left the chart", so it
// also closes on a click or tap anywhere else, a scroll, Escape or leaving the window (and the chart forgets the point, so tapping
// it again opens it again).
function hideTip() {
  const tip = $('#tooltip');
  if (tip.hidden) return;
  tip.hidden = true;
  for (const c of state.charts) { c.setActiveElements([]); c.tooltip?.setActiveElements([], { x: 0, y: 0 }); c.update('none'); }
}
document.addEventListener('pointerdown', (e) => { if (!state.charts.some((c) => c.canvas === e.target)) hideTip(); }, true);
addEventListener('scroll', hideTip, { capture: true, passive: true });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });
addEventListener('blur', hideTip); // switched to another window or app
const bar = (o) => ({ type: 'bar', borderRadius: 3, borderSkipped: 'start', borderWidth: 0, categoryPercentage: 0.72, barPercentage: 0.92, ...o });

// ---------- overview ----------
// tax estimates for everyone who owns a business, for a year (null entries dropped)
// Canadian tax help (estimates, GST, forms, the accountant zip) can be switched off in Settings
const taxOn = () => state.data?.settings?.canadaTax !== false;
// tithing is optional (Settings > Tithe); new budgets start with it off
const titheOn = () => state.data?.settings?.titheOn !== false;
// which country's tax help: Canada (the default) or the United States
const isUS = () => taxCountry(state.data) === 'US';
const regions = () => (isUS() ? US_STATES : PROVINCES);
// a purchase's tag (stored as a T2125 line) as it reads for the household's country
const tagLabel = (l) => (isUS() ? usLineLabel(l) : lineLabel(l));
const tagCode = (l) => (isUS() ? `Sch C ${scheduleCLine(l)}` : l);
// Canadian screens ignore a US state left over from United States tax help
const caProv = (c) => (c && PROVINCES[c] ? c : null);
const plainClass = (l) => (isUS() ? l.replace(/ \(\d+%\)$/, '') : l);
function taxPlans(year, { always = false } = {}) {
  if (!taxOn() && !always) return [];
  const d = state.data, asOf = d.transactions.reduce((m, t) => (t.date > m ? t.date : m), '');
  const owners = [...new Set((d.entities || []).map((e) => e.owner).filter(Boolean))];
  return owners.map((person) => taxPlan(d, { person, year, asOf })).filter(Boolean);
}
// tax to set aside on business income, by month, for everyone with a business (the tithe is on income after it)
function taxByMonth(year) {
  const out = new Map();
  for (const p of taxPlans(year)) for (const [k, v] of p.byMonth) out.set(k, (out.get(k) || 0) + p.rate * v);
  return out;
}
const afterTaxOn = () => localStorage.getItem('afterTax') !== '0';

// ---------- price book ----------
// worked out once per load of the data: every staple bought, the book, and the receipts where you paid more
let priceState = null;
function prices() {
  const d = state.data;
  if (priceState && priceState.data === d) return priceState;
  const obs = priceObservations(d.receipts, d.priceItems || []);
  const over = new Map();
  for (const x of overpaid(obs)) { if (!over.has(x.o.receiptId)) over.set(x.o.receiptId, []); over.get(x.o.receiptId).push(x); }
  return (priceState = { data: d, obs, book: priceBook(obs, localDay()), over, save: storeSavings(obs, localDay()) });
}
const perUnit = (o) => { const [k, u] = unitShow(o.product, o.unit); return `${m2(o.perUnit * k)}${u}`; };
const unitOfProduct = (name) => prices().book.find((b) => b.product === name)?.unit || (STAPLES.find((x) => x[0] === name) || [])[1] || null;
const sizeText = (o) => (o.size == null ? '' : o.unit === 'each' ? String(o.size) : o.unit === 'L' ? (o.size < 1 ? `${Math.round(o.size * 1000)}ml` : `${+o.size.toFixed(3)}L`) : o.size < 1 ? `${Math.round(o.size * 1000)}g` : `${+o.size.toFixed(3)}kg`);
function priceRow(o) {
  return `<tr data-pstore="${esc(o.store)}" data-pitem="${esc(o.item)}"><td class="left wrap">${esc(o.itemName)}<br><span class="muted">${esc(o.store)} · ${m2(o.amount)}${o.qty > 1 ? ` for ${o.qty}` : ''} · ${fmtDate(o.date, { month: 'short', day: 'numeric' })}</span></td>
    <td class="left"><input class="p-product" list="productList" value="${esc(o.product)}" aria-label="Staple"></td>
    <td class="left">${WEIGHED.has(o.product) ? '<input class="p-size" value="" placeholder="sold by weight" disabled aria-label="Sold by weight">' : `<input class="p-size" value="${esc(sizeText(o))}" placeholder="4L, 454g, 12" aria-label="Size of one">`}</td>
    <td class="left nowrap"><button type="button" class="btn small primary" data-psave>Save</button> <button type="button" class="btn small ghost" data-pignore title="Leave this item out of the price book">Not a staple</button></td></tr>`;
}
function priceCard() {
  const P = prices();
  if (!P.book.length) return '';
  const ask = P.book.flatMap((b) => b.needSize);
  const priced = P.book.filter((b) => b.stores.length);
  const show = (b, st) => { const [k, u] = unitShow(b.product, b.unit); return `${m2(st.usual * k)}${u}`; };
  const seen = new Map(); for (const o of P.obs) seen.set(prefKey(o.store, o.item), o);
  return `<div class="card" id="prices"><div class="section-title"><div><h2>Price book</h2>
      <p>Staples from your receipts, compared per litre, kilo or item at each store (the usual price over the last year). The more receipts you scan, the better it gets.</p></div></div>
    ${P.save.total >= 1 ? `<p class="banner">Buying ${P.save.items.map((i) => `${esc(i.product.toLowerCase())} at ${esc(i.cheapest.store)}`).join(', ')} would save about ${m0(P.save.total)} a month.</p>` : ''}
    ${priced.length ? `<div class="table-wrap"><table class="price-book"><thead><tr><th class="left">Staple</th><th class="left">Cheapest</th><th class="left">Elsewhere</th><th>Last bought</th></tr></thead><tbody>
      ${priced.map((b) => `<tr><td class="left">${esc(b.product)}</td><td class="left">${b.cheapest ? `<b>${esc(b.cheapest.store)}</b> ${show(b, b.cheapest)}` : `${esc(b.stores[0].store)} ${show(b, b.stores[0])} <span class="muted">(only store so far)</span>`}</td>
        <td class="left wrap">${b.stores.slice(1).map((st) => `${esc(st.store)} ${show(b, st)}`).join(' · ') || '<span class="muted">none yet</span>'}</td><td>${fmtDate(b.last, { month: 'short', day: 'numeric' })}</td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted">No prices yet: fill in a few sizes below.</p>'}
    ${P.book.some((b) => b.weighed && !b.stores.length) ? `<p class="meta">${P.book.filter((b) => b.weighed && !b.stores.length).map((b) => esc(b.product)).join(', ')}: sold by weight, and your receipts don't show the weight, so they can't be compared yet.</p>` : ''}
    <datalist id="productList">${[...new Set([...P.book.map((b) => b.product), ...STAPLES.map((x) => x[0])])].map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
    ${ask.length ? `<h3 style="margin-top:14px">How big is one? (${ask.length})</h3><p class="meta">Asked once for each item at each store. Write the size of one pack: 4L, 2L, 454g, 1kg, or a count like 12 for eggs. Fix the staple name if it's wrong, or mark it "Not a staple".</p>
      <div class="table-wrap"><table class="price-ask"><tbody>${ask.map(priceRow).join('')}</tbody></table></div>` : ''}
    <details style="margin-top:12px"><summary>All grouped items (${seen.size})</summary>
      <div class="table-wrap"><table class="price-ask"><tbody>${[...seen.values()].sort((a, b) => a.product.localeCompare(b.product) || a.store.localeCompare(b.store)).map(priceRow).join('')}</tbody></table></div></details>
  </div>`;
}
function bindPriceCard(el) {
  const save = (tr, ignore) => act(async () => {
    const product = $('.p-product', tr).value.trim(), sizeIn = $('.p-size', tr).value.trim();
    const body = { store: tr.dataset.pstore, item: tr.dataset.pitem, ignore };
    if (!ignore) {
      if (!product) throw new Error('Which staple is it? Or press "Not a staple".');
      const known = unitOfProduct(product);
      const sz = sizeIn ? parseSize(sizeIn, known) : null;
      if (sizeIn && !sz) throw new Error(`Couldn't read "${sizeIn}". Write it like 4L, 454g, 1.5kg or 12.`);
      if (sz && known && sz.unit !== known) throw new Error(`${product} is compared per ${known === 'each' ? 'item' : known}, so give the size in ${known === 'L' ? 'litres or ml' : known === 'kg' ? 'kilos, grams or pounds' : 'a count'}.`);
      Object.assign(body, { product, unit: known || sz?.unit, size: sz ? Math.round(sz.size * 10000) / 10000 : null });
      if (!body.unit) throw new Error('Add a unit to the size (like 1L, 500g or 12) so a new staple can be compared.');
    }
    await api('/api/price-items', { method: 'PUT', body: JSON.stringify(body) });
    await reload();
  }, ignore ? 'Left out of the price book' : 'Saved');
  $$('[data-psave]', el).forEach((b) => (b.onclick = () => save(b.closest('tr'), false)));
  $$('[data-pignore]', el).forEach((b) => (b.onclick = () => save(b.closest('tr'), true)));
}


// ---------- big purchases ----------
function bigCard(M) {
  const B = M.bigPurchases;
  if (!B.items.length) return '';
  const shown = B.inYear.length ? B.inYear : B.items.filter((i) => i.active);
  return `<div class="card" id="big"><div class="section-title"><div><h2>Big purchases · ${M.year}</h2>
      <p>Things that last for years. They're left out of everyday spending, averages and budget suggestions, and spread over their life instead. Saved still counts them, because the money did go out.</p></div></div>
    <div class="kpis compact">
      <div class="kpi"><div class="label">Bought in ${M.year}</div><div class="value">${m0(B.yearTotal)}</div><div class="sub">${B.inYear.length} purchase${B.inYear.length === 1 ? '' : 's'}</div></div>
      <div class="kpi"><div class="label">Set aside each month</div><div class="value">${m0(B.setAside)}</div><div class="sub">to replace everything still in use when it wears out</div></div>
    </div>
    <div class="table-wrap"><table><thead><tr><th class="left">What</th><th>Cost</th><th>Years</th><th>A month</th></tr></thead><tbody>
      ${shown.map((i) => `<tr data-tx="${i.id}"><td class="left wrap"><a href="#" data-opentx="${i.id}">${esc(i.name)}</a><br><span class="muted">${fmtDate(i.date)} · ${esc(i.category)}<span class="phone-only"> · ${m0(i.amount)}</span></span></td><td>${m0(i.amount)}</td><td class="nowrap lasts"><input type="number" class="life-in" data-life-tx="${i.id}" min="0" max="50" step="1" value="${i.life}" aria-label="Years ${esc(i.name)} lasts"><span class="unit"> yr</span></td><td class="nowrap">${m2(i.perMonth)}</td></tr>`).join('')}
    </tbody></table></div>
    <p class="meta">Change how many years something lasts right in the table (0 takes it off the list). Mark a new one from its transaction ("Big purchase?") or from the suggestions. Business equipment counts on its own.</p></div>`;
}
// On a touch screen a checkbox alone in a table cell is too small to hit: a tap anywhere in the cell toggles it.
document.addEventListener('click', (e) => {
  const td = e.target.tagName === 'TD' && e.target;
  const box = td && td.children.length === 1 && td.firstElementChild.matches('input[type=checkbox]') && td.firstElementChild;
  if (box && !box.disabled) { box.click(); }
});

// ---------- income by year ----------
// earned income categories with at least one year of money in them (transactions or imported history)
function incomeYearCats() {
  const d = state.data;
  return d.categories.filter((c) => c.kind === 'income' && c.role === 'earned' && !c.archived)
    .map((c) => ({ c, rows: incomeByYear({ transactions: d.transactions, history: d.incomeHistory || [], categoryId: c.id }) }))
    .filter((x) => x.rows.length).sort((a, b) => b.rows.reduce((s, r) => s + r.total, 0) - a.rows.reduce((s, r) => s + r.total, 0));
}
function incomeYearsCard() {
  const cats = incomeYearCats();
  if (!cats.length) return '';
  const pick = cats.find((x) => x.c.id === state.incomeCat) || cats[0];
  const last = state.data.transactions.reduce((m, t) => (t.date > m ? t.date : m), '');
  const cur = +last.slice(0, 4), through = +last.slice(5, 7) - 1;
  const Y = yearOverYear(pick.rows, { currentYear: cur, throughMonth: through });
  state.incomeYears = { Y, cur, through };
  const hist = Y.some((r) => r.from === 'history');
  return `<div class="card"><div class="section-title"><div><h2>Income by year</h2><p>Running total through each year, so you can see where you are against the same point last year.${hist ? ' Earlier years come from imported pay history; they only appear here.' : ''}</p></div>
      ${cats.length > 1 ? `<select id="incomeCat" aria-label="Income category">${cats.map((x) => `<option value="${x.c.id}" ${x === pick ? 'selected' : ''}>${esc(x.c.name)}</option>`).join('')}</select>` : ''}</div>
    <div class="grid-2 tight"><div class="chart-wrap short"><canvas id="incomeYearsChart" aria-label="Running total of ${esc(pick.c.name)} income by month, one line per year"></canvas></div>
    <table class="year-table"><thead><tr><th class="left">Year</th><th>Total</th><th>vs the year before</th></tr></thead><tbody>
      ${Y.map((r, i) => `<tr><td class="left"><i class="swatch" style="background:${yearColor(i)}"></i>${r.year}${r.partial ? ` <span class="muted">to ${MONTHS[through]}</span>` : ''}</td><td>${m0(r.partial ? r.cum[through] : r.total)}</td>
        <td>${r.growth == null ? '<span class="muted">—</span>' : `<b class="${r.growth >= 0 ? 'good' : 'bad'}">${r.growth >= 0 ? '+' : ''}${pct(r.growth)}</b>${r.partial ? ` <span class="muted">vs ${m0(r.prevSamePoint)} by ${MONTHS[through]} ${r.year - 1}</span>` : ''}`}</td></tr>`).join('')}
    </tbody></table></div></div>`;
}
const yearColor = (i) => css(`--series-${(i % 6) + 1}`);
function bindIncomeYears(el) {
  if ($('#incomeCat', el)) $('#incomeCat', el).onchange = (e) => { state.incomeCat = +e.target.value; renderOverview(); };
  const I = state.incomeYears;
  if (!I || !$('#incomeYearsChart', el)) return;
  makeChart($('#incomeYearsChart', el), {
    type: 'line',
    data: { labels: MONTHS.map((m) => m.slice(0, 3)), datasets: I.Y.map((r, i) => ({ label: String(r.year), data: r.cum.map((v, k) => (r.year === I.cur && k > I.through ? null : v)),
      borderColor: yearColor(i), backgroundColor: yearColor(i), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4 })) },
    options: chartOpts(),
  });
}

// ---------- how you compare ----------
// Everyone's yearly income for the comparison: business owners from the tax plan (profit, before and after tax),
// other earned income (e.g. a paycheque) as take-home, a year still going scaled up to twelve months.
function comparePeople(year) {
  const d = state.data, last = d.transactions.reduce((m, t) => (t.date > m ? t.date : m), '');
  const f = yearFraction(last, year);   // the same scaling the tax plan uses
  const out = taxPlans(year).map((p) => ({ name: state.users.get(p.person) || 'You', before: p.projNet, after: p.projNet - (p.ownTax ?? p.estimate.total), how: 'business profit' }));
  for (const c of d.categories.filter((x) => x.kind === 'income' && x.role === 'earned' && !x.business && !x.archived)) {
    const got = d.transactions.filter((t) => t.kind === 'income' && t.category_id === c.id && t.date.startsWith(String(year))).reduce((a, t) => a + t.amount, 0);
    if (got >= 3000) out.push({ name: c.name, before: got / f, after: got / f, how: 'take-home pay' });
  }
  return { people: out, projected: f < 1 };
}
function compareCard(year) {
  const { people, projected } = comparePeople(year);
  if (!people.length) return '';
  const before = people.reduce((a, p) => a + p.before, 0), after = people.reduce((a, p) => a + p.after, 0), each = after / people.length;
  const row = (name, amount, canada, world) => `<tr><td class="left">${name}</td><td>${amount}</td><td class="left">${canada}</td><td class="left">${world}</td></tr>`;
  return `<div class="card"><h2>How you compare · ${year}</h2>
    <p>Where this year's income sits among people in Canada and around the world.${projected ? ' The year isn\'t over, so it\'s scaled up to twelve months.' : ''}</p>
    <div class="table-wrap"><table class="compare"><thead><tr><th class="left">Who</th><th>Income used</th><th class="left">In Canada</th><th class="left">In the world</th></tr></thead><tbody>
      ${people.map((p) => row(`${esc(p.name)} <span class="muted">(${p.how})</span>`, `${m0(p.before)}${p.after !== p.before ? ` <span class="muted">· ${m0(p.after)} after tax</span>` : ''}`,
        describePercentile(percentileOf(p.before, LADDERS.canadaPerson)), describePercentile(percentileOf(p.after, LADDERS.worldPerson)))).join('')}
      ${people.length > 1 ? row('<b>Household</b>', `${m0(before)} <span class="muted">· ${m0(each)} each after tax</span>`,
        `${describePercentile(percentileOf(before, LADDERS.canadaHousehold))} of households`, describePercentile(percentileOf(each, LADDERS.worldPerson))) : ''}
    </tbody></table></div>
    <p class="meta">Approximate. Canada compares income before tax (a take-home figure sits a little low here), using Statistics Canada's 2021 Census and 2023 tax-filer figures for people and its 2024 Canadian Income Survey for households. The world compares income after tax per person, using the World Bank's 2024 figures adjusted for living costs. All are raised to 2026 prices.</p>
  </div>`;
}
function renderOverview() {
  const M = state.model, T = M.tithe;
  const el = $('#tab-overview');
  // business income has no tax taken off: estimate it and, if asked, show income and savings after it
  const plans = taxPlans(M.year), AT = plans.length > 0 && afterTaxOn();
  const taxIn = (key) => M.months.find((m) => m.key === key)?.tax || 0;
  const doneTax = M.months.filter((m) => m.complete).reduce((a, m) => a + taxIn(m.key), 0) / (M.avg.months || 1);
  const A = AT ? { ...M.avg, earned: M.avg.earned - doneTax, income: M.avg.income - doneTax, saved: M.avg.saved - doneTax } : M.avg;
  if (AT) A.savingsRate = A.income ? A.saved / A.income : null;
  const setAside = plans.reduce((a, p) => a + p.setAsideSoFar, 0), bill = plans.filter((p, i) => !(p.spouse != null && plans.slice(0, i).some((q) => q.person === p.spouse && q.spouse === p.person))).reduce((a, p) => a + p.estimate.owing, 0);   // a joint return once
  const top = M.insights.slice(0, 3);
  const catRows = M.categories.filter((c) => c.ytd || c.budget).map((c) => {
    const ratio = c.budget ? c.avg / c.budget : null;
    return `<tr data-cat="${c.id}" class="clickable">
      <td>${esc(c.name)}</td>
      <td>${c.budget ? m0(c.budget) : '<span class="muted">—</span>'}</td>
      <td>${m0(c.thisMonth)}</td>
      <td><b>${m0(c.avg)}</b></td>
      <td>${m0(c.typical)}</td>
      <td class="barcell">${c.budget ? `<div class="bar small" title="${pct(ratio)} of budget"><i style="width:${Math.min(100, ratio * 100)}%;background:${ratio > 1.1 ? 'var(--critical)' : ratio > 0.9 ? 'var(--warning)' : 'var(--good)'}"></i></div>` : ''}</td>
      <td>${m0(c.ytd)}</td>
      <td class="muted">${c.flowYTD > 0.5 ? m0(c.flowYTD) : ''}</td>
    </tr>`;
  }).join('');

  el.innerHTML = `
    ${planBanner()}
    ${M.uncategorized ? `<div class="banner">${M.uncategorized} transaction${M.uncategorized === 1 ? ' needs' : 's need'} a category. <a href="#transactions" data-view="uncat">Sort them →</a></div>` : ''}
    <div class="group-label">${M.year} · monthly averages over ${A.months} finished month${A.months === 1 ? '' : 's'}${plans.length ? ` <label class="check group-check"><input type="checkbox" id="ovAfterTax" ${AT ? 'checked' : ''}> after tax</label>` : ''}</div>
    <div class="kpis${titheOn() ? (plans.length ? ' five' : '') : plans.length ? '' : ' three'}">
      <div class="kpi"><div class="label">Earned income${AT ? ' after tax' : ''}</div><div class="value">${m0(A.earned)}</div><div class="sub">a month · ${AT ? `${m0(M.avg.earned)} before tax · ` : ''}${m0(M.ytd.earned)} so far this year${AT ? ' before tax' : ''}</div></div>
      <div class="kpi"><div class="label">Your spending</div><div class="value">${m0(A.spending)}</div><div class="sub">a month. Leaves out ${m0(A.flowOut)}/mo of purchases that were paid back (a plain total would say ${m0(A.gross)})${A.big > 0.5 ? `, and ${m0(A.big)}/mo of big purchases (below)` : ''}</div></div>
      <div class="kpi"><div class="label">Saved</div><div class="value">${m0(A.saved)}</div><div class="sub">a month · ${pct(A.savingsRate)} of income, after ${AT ? 'tax, ' : ''}spending and giving${M.ytd.taxPaid > 0.5 ? `. Income tax paid in ${M.year}: ${m0(M.ytd.taxPaid)}, not counted as spending` : ''}</div></div>
      ${titheOn() ? `<div class="kpi tithe"><div class="label">Tithe (${pct(T.pct)} of earned income${T.afterTax ? ' after tax' : ''})</div><div class="value">${m0(T.owedYTD)}</div>
        <div class="sub">${T.hasGivingCategory ? `${m0(T.givenYTD)} given · <b class="${T.balance > 1 ? 'neg' : 'pos'}">${T.balance > 1 ? `${m0(T.balance)} left` : T.balance < -1 ? `${m0(-T.balance)} ahead` : 'all given'}</b>` : 'Add a "Giving" category in Settings to track what you give'}${T.thisMonthOwed != null ? `<br>This month: ${m0(T.thisMonthOwed)} on ${m0(T.thisMonthOwed / T.pct)} earned so far` : ''}</div></div>` : ''}
      ${plans.length ? `<div class="kpi"><div class="label">Tax to set aside</div><div class="value">${m0(setAside)}</div>
        <div class="sub">${plans.map((p) => `${pct(p.rate, 1)} of ${esc(state.users.get(p.person) || '')}'s business income`).join(' · ')} so far this year<br>Estimated ${M.year} bill ${m0(bill)}${plans.some((p) => p.projected) ? ' (full year)' : ''}, due ${plans[0]?.country === 'US' ? 'Apr 15' : 'Apr 30'}, ${M.year + 1} · <a href="#business">details</a></div></div>` : ''}
    </div>

    <div class="card">
      <div class="section-title"><div><h2>Month by month · ${M.year}</h2><p>Earned income${AT ? ' (after the tax to set aside on business income)' : ''}, your own spending (paid-back purchases left out), and giving. Tap or hover over a month for details.</p></div></div>
      <div class="chart-wrap"><canvas id="monthChart" aria-label="Income, spending and giving by month"></canvas></div>
      <div class="legend"><span><i class="swatch" style="background:var(--series-1)"></i>Earned income</span><span><i class="swatch" style="background:var(--series-2)"></i>Your spending</span><span><i class="swatch" style="background:var(--series-3)"></i>Giving</span>${titheOn() ? '<span><i class="swatch line"></i>Tithe owed</span>' : ''}</div>
    </div>

    ${top.length ? `<div class="card"><div class="section-title"><div><h2>Top suggestions</h2><p>Biggest yearly impact first.</p></div><a href="#insights">All suggestions →</a></div>
      <div class="insights">${top.map(insightCard).join('')}</div></div>` : ''}

    <div class="card">
      <div class="section-title"><div><h2>Spending by category</h2><p>Your own spending only. "Typical" is the middle month, so one big purchase doesn't skew it. Click a row to see its transactions.</p></div></div>
      <div class="table-wrap"><table class="spend">
        <thead><tr><th>Category</th><th>Budget</th><th>This month</th><th>Avg / month</th><th>Typical</th><th class="barcell">vs budget</th><th>${M.year} total</th><th title="Paid back by someone else, not counted">Paid back</th></tr></thead>
        <tbody>${catRows}</tbody>
        <tfoot><tr class="total"><td>Total</td><td>${m0(M.categories.reduce((s, c) => s + (c.budget || 0), 0))}</td><td>${m0(M.categories.reduce((s, c) => s + c.thisMonth, 0))}</td><td><b>${m0(A.spending)}</b></td><td></td><td></td><td>${m0(M.ytd.spending)}</td><td class="muted">${m0(M.flowYTD)}</td></tr></tfoot>
      </table></div>
    </div>
    ${bigCard(M)}

    <div class="${titheOn() ? 'grid-2' : ''}">
      ${titheOn() ? `<div class="card">
        <h2>Tithe · ${M.year}</h2>
        <p>${pct(T.pct)} of earned income (${esc(earnedNames())})${T.afterTax ? ', after the tax set aside on business income' : ''}${T.allowIn ? ', plus allowance left over' : ''}. Given = expenses in a "Giving" category.</p>
        ${T.allowIn || T.allowOut ? `<p class="meta allowance-line">${esc(allowNames())}: ${m0(T.allowIn)} received, ${m0(T.allowOut)} spent on ${esc(allowCovers())}, <b>${m0(T.allowExcess)} left over</b> (extra income; ${m0(T.allowExcess * T.pct)} of the tithe).</p>` : ''}
        <div class="chart-wrap short"><canvas id="titheChart" aria-label="Tithe owed and given, running total by month"></canvas></div>
        <div class="legend"><span><i class="swatch line"></i>Owed (running total)</span><span><i class="swatch" style="background:var(--series-3)"></i>Given (running total)</span></div>
      </div>` : ''}
      <div class="card">
        <h2>Paid back</h2>
        <p>Purchases made for others. They're kept out of spending, and the money back is kept out of income.</p>
        <div class="kpis compact">
          <div class="kpi"><div class="label">Paid for others (${M.year})</div><div class="value">${m0(M.flowYTD)}</div></div>
          <div class="kpi"><div class="label">Paid back (${M.year})</div><div class="value">${m0(M.reimbYTD)}</div></div>
          <div class="kpi"><div class="label">Still owed to you</div><div class="value">${m0(M.owedToYou)}</div></div>
        </div>
        <p style="margin-top:10px"><a href="#reimbursements">See who owes what →</a>${M.suggestions.length ? ` · <b>${M.suggestions.length}</b> purchases to check` : ''}</p>
      </div>
    </div>
    ${incomeYearsCard()}
    ${compareCard(M.year)}`;
  bindIncomeYears(el);
  $$('#big [data-opentx]', el).forEach((a) => (a.onclick = (e) => { e.preventDefault(); openTx(+a.dataset.opentx); }));
  $$('#big .life-in', el).forEach((inp) => (inp.onchange = () => act(async () => {
    const v = inp.value === '' ? null : +inp.value;
    if (v != null && !(v >= 0 && v <= 50)) throw new Error('Years must be between 0 and 50');
    const t = state.data.transactions.find((x) => x.id === +inp.dataset.lifeTx);
    await patch(`/api/transactions/${t.id}`, { patch: { life_years: v }, version: t.version });
    await reload();
  })));

  const s1 = css('--series-1'), s2 = css('--series-2'), s3 = css('--series-3');
  makeChart($('#monthChart'), {
    data: {
      labels: MONTHS,
      datasets: [
        ...(titheOn() ? [{ type: 'line', label: 'Tithe owed', data: M.months.map((m) => (m.hasData ? m.titheOwed : null)), borderColor: css('--target'), borderDash: [5, 4], borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, order: 0 }] : []),
        bar({ label: AT ? 'Earned income after tax' : 'Earned income', data: M.months.map((m) => (m.hasData ? m.earned - (AT ? taxIn(m.key) : 0) : null)), backgroundColor: s1, order: 1 }),
        bar({ label: 'Your spending', data: M.months.map((m) => (m.hasData ? m.spending : null)), backgroundColor: s2, order: 1 }),
        bar({ label: 'Giving', data: M.months.map((m) => (m.hasData ? m.giving : null)), backgroundColor: s3, order: 1 }),
      ],
    },
    options: chartOpts(),
  }, { extra: (i) => { const m = M.months[i]; const tx = AT ? taxIn(m.key) : 0; return m.hasData ? `<div class="t-sep"></div>${tx ? `<div class="t-row"><span class="k">Tax set aside</span><span class="v">${m0(tx)}</span></div>` : ''}<div class="t-row"><span class="k">Saved${AT ? ' after tax' : ''}</span><span class="v">${m0(m.saved - tx)}</span></div>${m.flowOut ? `<div class="t-row"><span class="k">Paid for others (left out)</span><span class="v">${m0(m.flowOut)}</span></div>` : ''}${m.reimbIn ? `<div class="t-row"><span class="k">Paid back to you (left out)</span><span class="v">${m0(m.reimbIn)}</span></div>` : ''}${m.otherIn ? `<div class="t-row"><span class="k">Other money in</span><span class="v">${m0(m.otherIn)}</span></div>` : ''}` : ''; } });
  if ($('#titheChart')) makeChart($('#titheChart'), {
    type: 'line',
    data: { labels: MONTHS, datasets: [
      { label: 'Owed', data: M.months.map((m) => (m.hasData || m.complete ? m.cumOwed : null)), borderColor: css('--target'), borderDash: [5, 4], borderWidth: 2, pointRadius: 0, pointHoverRadius: 4 },
      { label: 'Given', data: M.months.map((m) => (m.hasData || m.complete ? m.cumGiven : null)), borderColor: s3, backgroundColor: s3, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4 },
    ] },
    options: chartOpts(),
  });
  $$('tr[data-cat]', el).forEach((tr) => (tr.onclick = () => { state.tx = { ...state.tx, week: '', cat: tr.dataset.cat, view: 'all', month: '', since: '', ids: null }; location.hash = 'transactions'; }));
  if ($('#ovAfterTax')) $('#ovAfterTax').onchange = (e) => { localStorage.setItem('afterTax', e.target.checked ? '1' : '0'); renderOverview(); };
  bindInsightButtons(el);
  bindViewLinks(el);
}
const allowNames = () => state.data.categories.filter((c) => c.kind === 'income' && c.role === 'allowance').map((c) => c.name).join(', ');
const allowCovers = () => state.data.categories.filter((c) => c.kind === 'income' && c.role === 'allowance' && c.covers).map((c) => state.cats.get(c.covers)?.name).filter(Boolean).join(', ') || 'what it pays for';
const earnedNames = () => state.data.categories.filter((c) => c.kind === 'income' && c.role === 'earned' && !c.archived).map((c) => c.name).join(', ') || 'none set';
function bindViewLinks(el) { $$('[data-view]', el).forEach((a) => (a.onclick = () => { state.tx = { ...state.tx, week: '', view: a.dataset.view, cat: '', month: '', since: '', ids: null }; })); }

// ---------- insights ----------
const KIND_LABEL = { prices: 'Prices', big: 'Big purchase', tithe: 'Tithe', reimb: 'Paid back', budget: 'Budget', trend: 'Trend', fees: 'Fees', subs: 'Subscriptions', trim: 'Save' };
function insightCard(x) {
  return `<div class="insight ${x.kind}">
    <div class="insight-head"><span class="tag">${KIND_LABEL[x.kind] || ''}</span>${x.impact ? `<span class="impact">${m0(x.impact)} <span class="muted">${esc(x.label ?? '/yr')}</span></span>` : ''}</div>
    <h3>${esc(x.title)}</h3><p>${esc(x.detail)}</p>
    <div class="actions">${x.action ? `<button class="btn small primary" data-apply="${x.action.categoryId}" data-budget="${x.action.budget}">Set budget to ${m0(x.action.budget)}</button>` : ''}${(x.see || []).map((s, k) => `<button class="btn small" data-see="${esc(x.id)}" data-k="${k}">${esc(s.label)}</button>`).join('')}${(x.see || []).filter((s) => s.cat && hasReceipts(s.cat)).slice(0, 1).map((s) => `<button class="btn small ghost" data-receipts="${s.cat}">What it went on</button>`).join('')}${x.link ? `<a class="btn small" href="${x.link}">Open</a>` : ''}${x.markBig ? `<button class="btn small primary" data-bigtx="${x.markBig.id}" data-life="${x.markBig.life}">Big purchase, lasts ${x.markBig.life} years</button><button class="btn small" data-bigtx="${x.markBig.id}" data-life="0">Not a big purchase</button><button class="btn small ghost" data-openx="${x.markBig.id}">Change the years…</button>` : `<button class="btn small ghost" data-dismiss="${esc(x.id)}">Dismiss</button>`}</div>
  </div>`;
}
// a category whose expenses have scanned receipts (so the Receipts page can break it down)
const hasReceipts = (catId) => state.data.receipts.some((r) => r.tx_id && state.data.transactions.find((t) => t.id === r.tx_id)?.category_id === catId);
function bindInsightButtons(el) {
  // take you to the transactions behind a suggestion
  $$('[data-see]', el).forEach((b) => (b.onclick = () => {
    const s = (state.model.insights.find((x) => x.id === b.dataset.see)?.see || [])[+b.dataset.k]; if (!s) return;
    state.tx = { ...state.tx, week: '', q: '', month: '', view: 'all', cat: s.cat ? String(s.cat) : '', since: s.since || '', ids: s.ids || null, from: s.ids || s.since ? b.closest('.insight')?.querySelector('h3')?.textContent || '' : '', limit: 200 };
    location.hash = 'transactions';
  }));
  $$('[data-receipts]', el).forEach((b) => (b.onclick = () => { state.receiptCat = +b.dataset.receipts; state.bk = { ...(state.bk || {}), year: 'all', header: String(state.model.year) }; state.subPick = null; location.hash = 'receipts'; }));
  $$('[data-apply]', el).forEach((b) => (b.onclick = () => act(async () => { await patch(`/api/categories/${b.dataset.apply}`, { budget: +b.dataset.budget }); await reload(); }, 'Budget updated')));
  $$('[data-bigtx]', el).forEach((b) => (b.onclick = () => act(async () => {
    const t = state.data.transactions.find((x) => x.id === +b.dataset.bigtx);
    await patch(`/api/transactions/${t.id}`, { patch: { life_years: +b.dataset.life }, version: t.version });
    await reload();
  })));
  $$('[data-openx]', el).forEach((b) => (b.onclick = () => openTx(+b.dataset.openx)));
  $$('[data-dismiss]', el).forEach((b) => (b.onclick = () => act(async () => { const d = [...(state.data.settings.dismissed || []), b.dataset.dismiss]; await post('/api/settings', { dismissed: d }); state.data.settings.dismissed = d; rebuild(); }, 'Dismissed')));
}
// ---------- year in review ----------
function renderWrapped() {
  const M = state.model;
  // up to the latest thing entered (not today: days with nothing entered yet would count as spending nothing)
  const latest = state.data.transactions.reduce((m, t) => (t.date > m ? t.date : m), '');
  const w = wrapped(state.data, { year: M.year, today: latest && latest < M.today ? latest : M.today });
  showWrapped($('#tab-wrapped'), w, { money: m0, view: state.wrView || 'story', onView: (v) => { state.wrView = v; renderWrapped(); } });
}

function renderInsights() {
  const M = state.model;
  const all = enrich(state.data);
  const rec = recurring(all, M.curMonth);
  $('#tab-insights').innerHTML = `
    <div class="card"><h2>Suggestions</h2><p>Places to save, budgets that don't match how you actually spend, and things to follow up. Based on your own spending (paid-back purchases left out), mostly over the last 6 finished months.</p>
      <div class="insights" style="margin-top:12px">${M.insights.map(insightCard).join('') || '<p class="muted">Nothing to flag right now.</p>'}</div>
      ${(state.data.settings.dismissed || []).length ? `<p class="meta" style="margin-top:10px">${state.data.settings.dismissed.length} dismissed · <a href="#" id="undismiss">show them again</a></p>` : ''}
    </div>
    <div class="card"><h2>Repeating charges</h2><p>Same place, similar amount, in at least 3 of the last 6 months.</p>
      <div class="table-wrap"><table><thead><tr><th>Charge</th><th>Category</th><th>Months</th><th>Usual amount</th><th>Per month</th><th>Per year</th><th>Last</th></tr></thead>
      <tbody>${rec.map((r) => `<tr><td>${esc(r.name.slice(0, 48))}</td><td>${esc(r.category)}</td><td>${r.months}/6</td><td>${m2(r.typical)}</td><td>${m0(r.monthly)}</td><td><b>${m0(r.yearly)}</b></td><td>${fmtDate(r.last)}</td></tr>`).join('') || '<tr><td colspan="7">None found yet.</td></tr>'}</tbody></table></div>
    </div>`;
  bindInsightButtons($('#tab-insights'));
  const u = $('#undismiss'); if (u) u.onclick = (e) => { e.preventDefault(); act(async () => { await post('/api/settings', { dismissed: [] }); state.data.settings.dismissed = []; rebuild(); }); };
}

// ---------- transactions ----------
function catOptions(kind, selected, { blank = 'Needs category' } = {}) {
  const cs = state.data.categories.filter((c) => c.kind === kind && (!c.archived || c.id === selected));
  return `<option value="">${blank}</option>${cs.map((c) => `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}`;
}
// the readable shop name for a transaction ('' when there isn't one): yours first, then the built-in list
const shopOf = (t) => shopName(t, state.shopNames);
// attach files straight to a transaction, no details form: a receipt (a donation slip or invoice going by its category)
const FILE_OK = (f) => /^(application\/pdf|image\/(jpeg|png|heic|heif))$/.test(f.type) || /\.(pdf|jpe?g|png|heic|heif)$/i.test(f.name);
async function attachFiles(t, files) {
  const ok = [...files].filter(FILE_OK);
  if (!ok.length) { toast('Drop a PDF or a photo (JPEG, PNG or HEIC)'); return 0; }
  const kind = t.category_id && state.cats.get(t.category_id)?.role === 'giving' ? 'donation' : t.biz ? 'invoice' : 'receipt';
  for (const f of ok) await api('/api/documents', { method: 'POST', body: f, headers: { 'X-Meta': encodeURIComponent(JSON.stringify({ kind, tx_id: t.id, date: t.date, amount: t.amount, vendor: shopOf(t) || t.description, original_name: f.name })) } });
  await reload();
  return ok.length;
}
// dropping a file on a row attaches it to that transaction
function dropTarget(node, onFiles) {
  node.ondragover = (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); node.classList.add('dropping'); } };
  node.ondragleave = (e) => { if (!node.contains(e.relatedTarget)) node.classList.remove('dropping'); };
  node.ondrop = (e) => { e.preventDefault(); node.classList.remove('dropping'); onFiles(e.dataTransfer.files); };
}
function txMatches(t) {
  const f = state.tx;
  if (f.ids) { if (!f.ids.includes(t.id)) return false; }
  else if (f.since) { if (t.date < f.since) return false; }
  else if (f.week) { if (t.date < f.week || t.date > addDay(mondayOf(f.week), 6)) return false; }
  else if (f.month && !t.date.startsWith(f.month)) return false;
  else if (!f.month && !t.date.startsWith(String(state.model.year))) return false;
  if (f.cat && String(t.category_id) !== String(f.cat)) return false;
  if (f.view === 'uncat' && (t.kind === 'transfer' || t.category_id)) return false;
  if (f.view === 'expense' && t.kind !== 'expense') return false;
  if (f.view === 'income' && t.kind !== 'income') return false;
  if (f.view === 'flow' && !(t.reimb_from || (t.kind === 'income' && state.cats.get(t.category_id)?.role === 'reimbursement'))) return false;
  if (f.view === 'receipt' && !state.receiptByTx.has(t.id)) return false;
  if (f.view === 'transfer' && t.kind !== 'transfer') return false;
  if (f.q) { const q = f.q.toLowerCase(); if (!`${shopOf(t)} ${t.description} ${t.note} ${t.account} ${t.amount} ${t.reimb_from || ''}`.toLowerCase().includes(q)) return false; }
  return true;
}
const mondayOf = (d) => { const x = new Date(`${d}T12:00:00Z`); return addDay(d, -((x.getUTCDay() + 6) % 7)); };
// the bars above the list: what the filtered transactions add up to, week by week or month by month, by category
function txChartData(rows) {
  const f = state.tx, M = state.model, by = f.by || 'month';
  const income = f.view === 'income';
  const money = rows.filter((t) => t.kind === (income ? 'income' : 'expense') && !isTaxPayment(t)).map((t) => ({ t, v: income ? t.amount : t.amount - flowPart(t) })).filter((x) => x.v > 0);
  // the period the list covers
  let lo, hi;
  if (f.ids || f.since) { const ds = money.map((x) => x.t.date).sort(); lo = ds[0]; hi = ds.at(-1); }
  else if (f.week) { lo = f.week; hi = addDay(f.week, 6); }
  else if (f.month) { lo = `${f.month}-01`; hi = new Date(Date.UTC(+f.month.slice(0, 4), +f.month.slice(5), 0)).toISOString().slice(0, 10); }
  else { lo = `${M.year}-01-01`; hi = `${M.year}-12-31`; }
  if (!lo) return null;
  const weekly = by === 'week' || ((f.month || f.week) && !f.ids && !f.since);
  const keys = [];
  // weeks start on Monday, except the first one, which starts on the first day shown (Mar 1, not Feb 23)
  if (weekly) for (let d = lo; d <= hi; d = addDay(mondayOf(d), 7)) keys.push(d);
  else for (let m = lo.slice(0, 7); m <= hi.slice(0, 7); m = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 1)).toISOString().slice(0, 7)) keys.push(m);
  const keyOf = (d) => (weekly ? (mondayOf(d) < lo ? lo : mondayOf(d)) : d.slice(0, 7));
  // biggest six categories get their own colour, the rest fold into Other
  const catName = (t) => (t.category_id ? state.cats.get(t.category_id)?.name || 'Other' : 'Needs category');
  const totals = new Map();
  for (const x of money) totals.set(catName(x.t), (totals.get(catName(x.t)) || 0) + x.v);
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
  const named = ranked.filter((n) => n !== 'Other').slice(0, 6);
  const series = [...named, ...(ranked.some((n) => !named.includes(n)) ? ['Other'] : [])];
  const grid = new Map(series.map((n) => [n, new Map()]));
  for (const x of money) {
    const n = named.includes(catName(x.t)) ? catName(x.t) : 'Other', k = keyOf(x.t.date);
    grid.get(n).set(k, (grid.get(n).get(k) || 0) + x.v);
  }
  // colours in a fixed order by size; the grey ones (Other, Needs category) don't use up a slot
  let slot = 0;
  const color = (n) => (n === 'Other' || n === 'Needs category' ? css('--text-tertiary') : css(`--series-${++slot}`));
  const label = (k) => (weekly ? fmtDate(k, { month: 'short', day: 'numeric' }) : fmtDate(`${k}-15`, { month: 'short', ...(lo.slice(0, 4) !== hi.slice(0, 4) ? { year: '2-digit' } : {}) }));
  return { weekly, income, keys, labels: keys.map(label), series: series.map((n) => ({ name: n, color: color(n), values: keys.map((k) => grid.get(n).get(k) || null) })) };
}
// where the money went, as shares: by category or by shop, over everything the filters show
// How many months the Transactions filters cover, counting this month only up to today: what "a month on average" divides by.
// null when the list isn't a stretch of time (a week, or picked transactions).
function txMonthSpan() {
  const f = state.tx, today = localDay();
  if (f.ids || f.week) return null;
  const year = String(state.model.year);
  const first = state.data.transactions.reduce((m, t) => (t.date < m ? t.date : m), '9999');
  let from = f.since || (f.month ? `${f.month}-01` : `${year}-01-01`);
  if (first > from) from = first;
  let to = f.month ? addDay(`${addMonths(f.month, 1)}-01`, -1) : f.since ? today : `${year}-12-31`;
  if (to > today) to = today;
  const days = (new Date(`${to}T12:00:00Z`) - new Date(`${from}T12:00:00Z`)) / 864e5 + 1;
  return days > 0 ? Math.max(days / (365.25 / 12), 0.25) : null;
}

// income tax sent to the government isn't spending, so the spending charts leave it out
const isTaxPayment = (t) => t.kind === 'expense' && state.cats.get(t.category_id)?.role === 'tax';
function txShareData(rows, group) {
  const f = state.tx, income = f.view === 'income';
  const span = f.per === 'avg' ? txMonthSpan() : null;
  // averages show everyday spending: big purchases are left out (they're spread over their life on the Overview)
  const money = rows.filter((t) => t.kind === (income ? 'income' : 'expense') && !isTaxPayment(t) && !(span && !income && lifeOf(t)))
    .map((t) => ({ t, v: (income ? t.amount : t.amount - flowPart(t)) / (span || 1) })).filter((x) => x.v > 0);
  const title = (k) => k.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  const keyOf = group === 'shop' ? (t) => shopOf(t) || (t.shop_key ? title(t.shop_key) : t.description) : (t) => (t.category_id ? state.cats.get(t.category_id)?.name || 'Other' : 'Needs category');
  const g = new Map();
  for (const x of money) { const k = keyOf(x.t), e = g.get(k) || { name: k, total: 0, ids: [], cat: x.t.category_id || null }; e.total += x.v; e.ids.push(x.t.id); g.set(k, e); }
  const all = [...g.values()].sort((a, b) => b.total - a.total), total = all.reduce((a, e) => a + e.total, 0);
  return { income, total, all, span };
}
// fold the tail into one grey "Other" so colours stay readable (the six biggest get their own)
function foldShare(all, keep) {
  const head = all.slice(0, keep), tail = all.slice(keep);
  return tail.length ? [...head, { name: tail.length === 1 ? tail[0].name : `Other (${tail.length})`, total: tail.reduce((a, e) => a + e.total, 0), ids: tail.flatMap((e) => e.ids), other: tail.length > 1, cat: tail.length === 1 ? tail[0].cat : null }] : head;
}
function renderTransactions() {
  const f = state.tx, M = state.model;
  const rows = state.data.transactions.filter(txMatches);
  const shown = rows.slice(0, f.limit);
  const totalOut = rows.filter((t) => t.kind === 'expense' && !isTaxPayment(t)).reduce((s, t) => s + t.amount - flowPart(t), 0);
  const taxOut = rows.filter(isTaxPayment).reduce((s, t) => s + t.amount, 0);
  const totalIn = rows.filter((t) => t.kind === 'income').reduce((s, t) => s + t.amount, 0);
  const el = $('#tab-transactions');
  const CD = txChartData(rows);
  const SH = f.chart !== 'time' ? txShareData(rows, f.group) : null;
  const PIE = SH && f.chart === 'pie' ? foldShare(SH.all, 6) : null, RANK = SH && f.chart === 'ranked' ? foldShare(SH.all, 15) : null;
  const grey = (e) => e.other || e.name === 'Needs category' || e.name === 'Other';
  if (PIE) { let slot = 0; PIE.forEach((e) => (e.color = grey(e) ? css('--text-tertiary') : css(`--series-${++slot}`))); }
  el.innerHTML = `
    <div class="card">
      <div class="filters">
        <input type="search" id="txQ" placeholder="Search description, note, amount…" value="${esc(f.q)}" aria-label="Search">
        <select id="txMonth" aria-label="Month"><option value="">All of ${M.year}</option>${MONTHS.map((n, i) => { const k = `${M.year}-${String(i + 1).padStart(2, '0')}`; return `<option value="${k}" ${f.month === k ? 'selected' : ''}>${n} ${M.year}</option>`; }).join('')}</select>
        <select id="txCat" aria-label="Category"><option value="">All categories</option>${state.data.categories.map((c) => `<option value="${c.id}" ${String(c.id) === String(f.cat) ? 'selected' : ''}>${esc(c.name)}${c.kind === 'income' ? ' (income)' : ''}</option>`).join('')}</select>
        <select id="txView" aria-label="Show">${[['all', 'Everything'], ['expense', 'Expenses'], ['income', 'Income'], ['uncat', 'Needs category'], ['flow', 'Paid back'], ['receipt', 'Has receipt'], ['transfer', 'Transfers (ignored)']].map(([v, l]) => `<option value="${v}" ${f.view === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      </div>
      ${f.ids || f.since ? `<p class="banner" style="margin-top:10px">${f.ids ? (f.from && /^(imported|at )/.test(f.from) ? 'The transactions' : 'The charges behind the suggestion') : `Since ${fmtDate(f.since)}, the months the suggestion looked at`}${f.from ? `: ${esc(f.from)}` : ''}. <a href="#" id="txClearFrom">Show everything</a>${f.from && f.from.startsWith('imported') && rows.length ? `<br><button class="btn small primary" id="txStep" style="margin-top:8px">Step through them one by one</button> <span class="meta">Check each category, split mixed orders and attach receipts as you go. You can also drop a receipt file onto any row.</span>` : ''}</p>` : ''}
      ${f.week ? `<p class="banner" style="margin-top:10px">${fmtDate(f.week)} to ${fmtDate(addDay(mondayOf(f.week), 6))}. <a href="#" id="txClearWeek">Show the whole ${f.month ? 'month' : 'year'}</a></p>` : ''}
      <p class="meta" style="margin:8px 0">${plural(rows.length, 'transaction')} · out ${m0(totalOut)} (your share)${taxOut ? ` · income tax ${m0(taxOut)}` : ''} · in ${m0(totalIn)}</p>
      ${CD && CD.series.length ? `<div class="section-title" style="margin-top:6px"><div><h3 style="margin:0">${CD.income ? 'Money in' : 'Your spending'}, ${f.chart === 'pie' ? `share by ${f.group === 'shop' ? 'shop' : 'category'}` : f.chart === 'ranked' ? `by ${f.group === 'shop' ? 'shop' : 'category'}, biggest first` : CD.weekly ? 'week by week' : 'month by month'}${SH?.span ? ', a month on average' : ''}</h3><p>Follows the filters above. ${SH?.span ? `Averaged over ${SH.span.toFixed(1)} months${SH.income ? '' : '; big purchases and what was paid back are left out'}. ` : ''}${f.chart === 'time' ? `Click a bar to list just that ${CD.weekly ? 'week' : 'month'}.` : `Click a ${f.chart === 'pie' ? 'slice' : 'bar'} to list just those transactions.`}</p></div>
        <div class="chart-controls"><select id="txChartKind" aria-label="Chart">${[['time', 'Over time'], ['pie', 'Pie'], ['ranked', 'Ranked']].map(([v, l]) => `<option value="${v}" ${f.chart === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        ${f.chart === 'time' ? (f.month || f.week ? '' : `<select id="txBy" aria-label="Group by"><option value="month" ${CD.weekly ? '' : 'selected'}>By month</option><option value="week" ${CD.weekly ? 'selected' : ''}>By week</option></select>`)
          : `${txMonthSpan() ? `<select id="txPer" aria-label="Amounts"><option value="total" ${f.per !== 'avg' ? 'selected' : ''}>Total</option><option value="avg" ${f.per === 'avg' ? 'selected' : ''}>Average a month</option></select>` : ''}<select id="txGroup" aria-label="Split by"><option value="cat" ${f.group !== 'shop' ? 'selected' : ''}>By category</option><option value="shop" ${f.group === 'shop' ? 'selected' : ''}>By shop</option></select>`}</div></div>
        ${f.chart === 'time' ? `<div class="chart-wrap short"><canvas id="txChart" aria-label="Transactions by ${CD.weekly ? 'week' : 'month'} and category"></canvas></div>
        <div class="legend">${CD.series.map((s) => `<span><i class="swatch" style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`
        : f.chart === 'pie' ? `<div class="pie-row"><div class="chart-wrap pie"><canvas id="txChart" aria-label="Share of ${SH.income ? 'money in' : 'spending'} by ${f.group === 'shop' ? 'shop' : 'category'}"></canvas></div>
          <table class="pie-legend"><tbody>${PIE.map((e, k) => `<tr data-slice="${k}" class="clickable"><td class="left"><i class="swatch" style="background:${e.color}"></i>${esc(e.name)}</td><td>${m0(e.total)}</td><td class="muted">${pct(e.total / SH.total)}</td></tr>`).join('')}
            <tr class="total"><td class="left">${SH.span ? 'Total a month' : 'Total'}</td><td>${m0(SH.total)}</td><td></td></tr></tbody></table></div>`
        : `<div class="chart-wrap" style="height:${Math.max(160, RANK.length * 28 + 40)}px"><canvas id="txChart" aria-label="${SH.income ? 'Money in' : 'Spending'} by ${f.group === 'shop' ? 'shop' : 'category'}, biggest first"></canvas></div>`}` : ''}
      <div class="bulk" id="bulk" hidden><span id="bulkCount"></span>
        <select id="bulkCat" aria-label="Set category for selected"><option value="">Set category…</option>${state.data.categories.filter((c) => !c.archived).map((c) => `<option value="${c.id}">${esc(c.name)}${c.kind === 'income' ? ' (income)' : ''}</option>`).join('')}</select>
        <select id="bulkBiz" aria-label="Business for selected"><option value="">Business…</option>${(state.data.entities || []).map((e) => `<option value="${e.id}">Business expense: ${esc(e.name)}</option>`).join('') || '<option value="yes">Business expense</option>'}<option value="none">Not business</option></select>
        <button class="btn small" id="bulkTransfer">Mark as transfer</button></div>
      <div class="table-wrap"><table class="tx">
        <thead><tr><th class="check"><input type="checkbox" id="selAll" aria-label="Select all"></th><th>Date</th><th class="left">Description</th><th>Amount</th><th class="left">Category</th><th class="left">Note</th><th></th></tr></thead>
        <tbody>${shown.map(txRow).join('') || '<tr><td colspan="7" class="left">Nothing matches.</td></tr>'}</tbody>
      </table></div>
      ${rows.length > shown.length ? `<p style="margin-top:10px"><button class="btn" id="more">Show more (${rows.length - shown.length} left)</button></p>` : ''}
    </div>`;
  const rerender = () => { f.limit = 200; renderTransactions(); };
  $('#txQ').oninput = (e) => { f.q = e.target.value; clearTimeout(state.qT); state.qT = setTimeout(() => { rerender(); const q = $('#txQ'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }, 250); };
  $('#txMonth').onchange = (e) => { f.month = e.target.value; f.week = ''; f.since = ''; f.ids = null; rerender(); };
  if ($('#txClearWeek')) $('#txClearWeek').onclick = (e) => { e.preventDefault(); f.week = ''; rerender(); };
  if ($('#txChartKind')) $('#txChartKind').onchange = (e) => { f.chart = e.target.value; localStorage.setItem('txChart', f.chart); rerender(); };
  if ($('#txPer')) $('#txPer').onchange = (e) => { f.per = e.target.value; localStorage.setItem('txPer', f.per); rerender(); };
  if ($('#txGroup')) $('#txGroup').onchange = (e) => { f.group = e.target.value; localStorage.setItem('txGroup', f.group); rerender(); };
  // a slice or ranked bar narrows the list to those transactions
  const pick = (e) => {
    if (!e) return;
    if (f.group !== 'shop' && !e.other) { if (e.name === 'Needs category') f.view = 'uncat'; else if (e.cat) f.cat = String(e.cat); rerender(); return; }
    f.ids = e.ids; f.from = `at ${e.name}`; rerender();
  };
  if (PIE && PIE.length) {
    makeChart($('#txChart'), { type: 'doughnut',
      data: { labels: PIE.map((e) => e.name), datasets: [{ label: SH.income ? 'Money in' : 'Spent', data: PIE.map((e) => Math.round(e.total)), backgroundColor: PIE.map((e) => e.color), borderColor: css('--surface-1'), borderWidth: 2, hoverOffset: 4 }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, cutout: '55%', plugins: { legend: { display: false }, tooltip: { enabled: false, external: htmlTooltip } },
        onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; }, onClick: (e, els) => els.length && pick(PIE[els[0].index]) },
    }, { extra: (i) => `<div class="t-row"><span class="k">Share</span><span class="v">${pct(PIE[i].total / SH.total)}</span></div>` });
    $$('[data-slice]', el).forEach((tr) => (tr.onclick = () => pick(PIE[+tr.dataset.slice])));
  }
  if (RANK && RANK.length) {
    makeChart($('#txChart'), {
      data: { labels: RANK.map((e) => e.name), datasets: [bar({ label: SH.income ? 'Money in' : 'Spent', data: RANK.map((e) => Math.round(e.total)), backgroundColor: RANK.map((e) => (grey(e) ? css('--text-tertiary') : css('--series-1'))), borderSkipped: 'start' })] },
      options: { ...chartOpts({ y: { grid: { display: false }, ticks: { color: css('--text-secondary'), autoSkip: false } }, x: { grid: { color: css('--grid') }, ticks: { color: css('--text-secondary'), callback: (v) => (Math.abs(v) >= 1000 ? `$${+(v / 1000).toFixed(v % 1000 ? 1 : 0)}k` : `$${v}`) } } }), indexAxis: 'y',
        interaction: { mode: 'index', axis: 'y', intersect: false },
        onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; }, onClick: (e, els) => els.length && pick(RANK[els[0].index]) },
    }, { extra: (i) => `<div class="t-row"><span class="k">Share</span><span class="v">${pct(RANK[i].total / SH.total)}</span></div>` });
  }
  if ($('#txBy')) $('#txBy').onchange = (e) => { f.by = e.target.value; localStorage.setItem('txBy', f.by); rerender(); };
  if (CD && CD.series.length && f.chart === 'time') {
    makeChart($('#txChart'), {
      data: { labels: CD.labels, datasets: CD.series.map((s) => bar({ label: s.name, data: s.values, backgroundColor: s.color, stack: 'x', borderSkipped: false, borderRadius: 2 })) },
      options: { ...chartOpts({ x: { stacked: true, ticks: { color: css('--text-secondary'), autoSkip: true, maxRotation: 0 } }, y: { stacked: true } }),
        onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; },
        onClick: (e, els) => { if (!els.length) return; const k = CD.keys[els[0].index]; if (CD.weekly) { f.week = k; } else { f.month = k; f.week = ''; } f.ids = null; f.since = ''; rerender(); } },
    }, { extra: (i) => { const tot = CD.series.reduce((a, s) => a + (s.values[i] || 0), 0); return `<div class="t-sep"></div><div class="t-row"><span class="k">Total</span><span class="v">${m0(tot)}</span></div>`; } });
  }
  if ($('#txClearFrom')) $('#txClearFrom').onclick = (e) => { e.preventDefault(); f.since = ''; f.ids = null; f.from = ''; f.cat = ''; f.week = ''; rerender(); };
  $('#txCat').onchange = (e) => { f.cat = e.target.value; rerender(); };
  if ($('#txStep')) $('#txStep').onclick = () => {
    state.review = { ids: [...rows].filter((t) => t.kind !== 'transfer').sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id).map((t) => t.id) };
    if (state.review.ids.length) openTx(state.review.ids[0]);
  };
  $$('tr[data-tx]', el).forEach((tr) => dropTarget(tr, async (files) => {
    const t = state.data.transactions.find((x) => x.id === +tr.dataset.tx);
    try { const n = await attachFiles(t, files); if (n) toast(`Attached ${n === 1 ? 'it' : `${n} files`} to ${shopOf(t) || t.description}`); } catch (x) { toast(x.message, 5000); }
  }));
  $('#txView').onchange = (e) => { f.view = e.target.value; rerender(); };
  if ($('#more')) $('#more').onclick = () => { f.limit += 300; renderTransactions(); };
  // if the save fails, put the dropdown back to the saved category (act has already shown the error)
  $$('select[data-catfor]', el).forEach((s) => (s.onchange = () => saveTx(+s.dataset.catfor, { category_id: s.value ? +s.value : null }).catch(() => {
    const t = state.data.transactions.find((x) => x.id === +s.dataset.catfor);
    s.value = t?.category_id ?? ''; s.classList.toggle('needs', !state.cats.get(t?.category_id));
  })));
  $$('tr[data-tx] td.open', el).forEach((td) => (td.onclick = () => openTx(+td.parentElement.dataset.tx)));
  const sel = () => $$('input[data-sel]:checked', el).map((c) => +c.dataset.sel);
  const upd = () => { const n = sel().length; $('#bulk').hidden = !n; $('#bulkCount').textContent = `${n} selected`; };
  $$('input[data-sel]', el).forEach((c) => (c.onchange = upd));
  $('#selAll').onchange = (e) => { $$('input[data-sel]', el).forEach((c) => (c.checked = e.target.checked)); upd(); };
  $('#bulkCat').onchange = (e) => {
    const v = e.target.value; if (!v) return;
    const name = state.cats.get(+v)?.name || 'that category';
    if (!confirm(`Set ${plural(sel().length, 'transaction')} to ${name}?`)) { e.target.value = ''; return; }
    act(async () => { await post('/api/transactions/bulk', { ids: sel(), patch: { category_id: +v } }); await reload(); }, 'Updated');
  };
  $('#bulkBiz').onchange = (e) => { const v = e.target.value; if (!v) return;
    const p = v === 'none' ? { biz: null, biz_entity: null } : { biz: 'expense', biz_entity: v === 'yes' ? null : +v };
    act(async () => { await post('/api/transactions/bulk', { ids: sel(), patch: p }); await reload(); }, v === 'none' ? 'Unmarked' : 'Marked as business'); };
  $('#bulkTransfer').onclick = () => {
    const n = sel().length;
    if (!confirm(n === 1 ? 'Mark 1 transaction as a transfer? Its category is cleared.' : `Mark ${n.toLocaleString()} transactions as transfers? Their categories are cleared.`)) return;
    act(async () => { await post('/api/transactions/bulk', { ids: sel(), patch: { kind: 'transfer', category_id: null } }); await reload(); }, 'Marked as transfers');
  };
}
const splitParts = (id) => state.data.transactions.filter((x) => x.split_of === id);
function txRow(t) {
  const c = state.cats.get(t.category_id);
  const flow = t.reimb_from ? `<span class="tag ok" title="Paid back by ${esc(t.reimb_from)}">${esc(t.reimb_from)} pays ${t.reimb_amount != null && t.reimb_amount !== t.amount ? m2(t.reimb_amount) : 'back'}</span>` : t.reimb_suggested ? `<span class="tag warn" title="Might be paid back">${esc(t.reimb_suggested)}?</span>` : '';
  const rc = state.receiptByTx.get(t.id), what = esc(`${shopOf(t) || t.description}, ${fmtDate(t.date, { month: 'short', day: 'numeric' })}`);
  return `<tr data-tx="${t.id}" class="${t.kind}">
    <td class="check"><input type="checkbox" data-sel="${t.id}" aria-label="Select ${what}"></td>
    <td class="open nowrap">${fmtDate(t.date, { month: 'short', day: 'numeric' })}</td>
    <td class="left open wrap">${shopOf(t) ? `<b>${esc(shopOf(t))}</b> <span class="muted bank-text">${esc(t.description)}</span>` : esc(t.description)}${t.account ? ` <span class="muted">· ${esc(t.account)}</span>` : ''} ${flow}${lifeOf(t) ? ` <span class="tag" title="Big purchase: spread over about ${lifeOf(t)} years">Big</span>` : ''}${rc ? ' <span class="tag" title="Receipt attached" role="img" aria-label="Receipt attached">🧾</span>' : ''}${docsFor(t.id).length ? ` <span class="tag" title="${docsFor(t.id).length} document(s) attached" role="img" aria-label="${docsFor(t.id).length} document(s) attached">📎</span>` : ''}${t.split_of ? ' <span class="tag" title="One part of a bank charge that was split up">Split part</span>' : splitParts(t.id).length ? ' <span class="tag" title="The rest of a bank charge that was split up">Split</span>' : ''}${t.biz ? ` <span class="tag biz" title="${t.biz === 'capital' ? 'Capital purchase' : 'Business expense'}">${t.biz === 'capital' ? 'Capital' : 'Business'}${t.biz_entity ? ` · ${esc(entName(t.biz_entity))}` : ''}</span>` : ''}</td>
    <td class="open ${t.kind === 'income' ? 'pos' : ''}">${t.kind === 'income' ? '+' : t.kind === 'transfer' ? '' : ''}${m2(t.amount)}${t.orig_currency ? `<small class="orig" title="Rate ${t.fx_rate}">${moneyIn(t.orig_amount, t.orig_currency)}</small>` : ''}</td>
    <td class="left">${t.kind === 'transfer' ? '<span class="muted">Transfer</span>' : `<select data-catfor="${t.id}" aria-label="Category for ${what}" class="${c ? '' : 'needs'}">${catOptions(t.kind, t.category_id)}</select>`}</td>
    <td class="left open wrap muted">${esc(t.note)}</td>
    <td class="open"><button class="btn small ghost" aria-label="Edit ${what}">Edit</button></td>
  </tr>`;
}
async function saveTx(id, p, quiet) {
  const t = state.data.transactions.find((x) => x.id === id);
  const r = await act(() => patch(`/api/transactions/${id}`, { patch: p, version: t?.version }), quiet ? null : 'Saved');
  Object.assign(t, p, { version: r.version });
  rebuild();
}

// ---------- splitting one charge into parts ----------
// The bank shows one charge; the parts each get their own category (and business settings).
// The original keeps what's left, so totals never change.
function splitBlock(t) {
  if (!t.id || t.kind === 'transfer') return '';
  if (t.split_of) {
    const o = state.data.transactions.find((x) => x.id === t.split_of);
    const whole = o ? o.amount + splitParts(o.id).reduce((a, x) => a + x.amount, 0) : null;
    return `<p class="banner">Part of a split charge${whole != null ? ` (the bank shows ${m2(whole)})` : ''}. ${o ? `<a href="#" data-opentx="${o.id}">Open the original</a>` : ''}</p>`;
  }
  const parts = splitParts(t.id);
  const whole = t.amount + parts.reduce((a, x) => a + x.amount, 0);
  return `<fieldset class="splitset">
      <legend>Split this charge</legend>
      ${parts.length ? `<p class="meta">The bank shows ${m2(whole)}. ${m2(t.amount)} stays here; split off:</p>
        <ul class="split-parts">${parts.map((x) => `<li><a href="#" data-opentx="${x.id}">${m2(x.amount)} · ${esc(state.cats.get(x.category_id)?.name || 'Needs category')}${x.note ? ` · ${esc(x.note)}` : ''}${x.biz ? ' · business' : ''}</a></li>`).join('')}</ul>`
        : '<p class="meta">When one charge covers things in different categories (an Amazon order, say), split off each part. What you don\'t split off stays on this charge.</p>'}
      <div id="splitRows"></div>
      <p class="split-actions"><button type="button" class="btn small" id="splitAdd">+ Add a part</button>
        <span class="meta" id="splitLeft"></span>
        <button type="button" class="btn small primary" id="splitSave" hidden>Save the split</button></p>
    </fieldset>`;
}
function bindSplit(t, f) {
  $$('[data-opentx]', f).forEach((a) => (a.onclick = (e) => { e.preventDefault(); $('#txDialog').close(); openTx(+a.dataset.opentx); }));
  const add = $('#splitAdd', f);
  if (!add) return;
  const rows = $('#splitRows', f);
  const kind = t.kind === 'income' ? 'income' : 'expense';
  const left = () => {
    const used = $$('.split-row [name=split_amount]', rows).reduce((a, i) => a + (+i.value || 0), 0);
    const rest = Math.round((t.amount - used) * 100) / 100;
    $('#splitLeft', f).textContent = rows.children.length ? `${m2(rest)} stays on this charge` : '';
    $('#splitLeft', f).classList.toggle('bad', rest <= 0);
    $('#splitSave', f).hidden = !rows.children.length;
  };
  add.onclick = () => {
    const r = document.createElement('div');
    r.className = 'split-row form-grid';
    r.innerHTML = `<label class="field">Amount<input type="number" step="0.01" min="0.01" name="split_amount" placeholder="0.00"></label>
      <label class="field">Category<select name="split_cat">${catOptions(kind, t.category_id)}</select></label>
      <label class="field">Note<input type="text" name="split_note" placeholder="What it was"></label>
      ${kind === 'expense' ? `<label class="field">Business?<select name="split_biz"><option value="">No</option>${(state.data.entities || []).length ? state.data.entities.map((e) => `<option value="${e.id}">${esc(e.name)}</option>`).join('') : '<option value="yes">Yes</option>'}</select></label>` : ''}
      <button type="button" class="btn small ghost split-del" aria-label="Remove this part">Remove</button>`;
    rows.append(r);
    $('[name=split_amount]', r).oninput = left;
    $('.split-del', r).onclick = () => { r.remove(); left(); };
    $('[name=split_amount]', r).focus();
    left();
  };
  $('#splitSave', f).onclick = () => {
    const parts = $$('.split-row', rows).map((r) => {
      const b = $('[name=split_biz]', r)?.value || '';
      return { amount: +$('[name=split_amount]', r).value, category_id: $('[name=split_cat]', r).value ? +$('[name=split_cat]', r).value : null, note: $('[name=split_note]', r).value,
        ...(b ? { biz: 'expense', biz_entity: /^\d+$/.test(b) ? +b : null } : {}) };
    });
    if (parts.some((p) => !(p.amount > 0))) return toast('Give each part an amount');
    act(async () => { await post(`/api/transactions/${t.id}/split`, { parts, version: t.version }); $('#txDialog').close(); await reload(); if (state.review?.ids.includes(t.id)) openTx(t.id); }, 'Split saved');
  };
}

// ---------- add / edit dialog ----------
$('#addBtn').onclick = () => openTx(null);
function openTx(id) {
  const t = id ? state.data.transactions.find((x) => x.id === id) : { date: localDay(), description: '', amount: '', kind: 'expense', category_id: null, note: '', account: '' };
  const people = [...new Set(state.data.transactions.map((x) => x.reimb_from).filter(Boolean))].sort();
  const rc = id ? state.receiptByTx.get(id) || [] : [];
  const by = id ? `Added by ${esc(state.users.get(t.created_by) || 'import')}${t.updated_by && t.updated_at ? ` · last changed by ${esc(state.users.get(t.updated_by) || '?')} ${fmtDate(stampDay(t.updated_at))}` : ''}` : '';
  const rv = id && state.review?.ids.includes(id) ? { ids: state.review.ids, i: state.review.ids.indexOf(id) } : null;
  // a new purchase starts in the currency this person usually pays in (Settings); an existing one in its own
  const home = state.data.settings.currency || 'CAD', mine = state.data.users.find((u) => u.id === state.me.id)?.currency;
  const cur0 = t.orig_currency || (id ? home : mine || home);
  const f = $('#txForm');
  f.innerHTML = `
    <h2>${id ? 'Edit transaction' : 'Add transaction'}${rv ? ` <span class="tag">${rv.i + 1} of ${rv.ids.length}</span>` : ''}</h2>
    <div class="form-grid">
      <label class="field">Date<input type="date" name="date" value="${t.date}" required></label>
      <label class="field">Type<select name="kind">${KINDS.map(([k, l]) => `<option value="${k}" ${t.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field wide">Description<input type="text" name="description" value="${esc(t.description)}" required></label>
      ${id && t.shop_key ? (() => { const n = state.data.transactions.filter((x) => x.shop_key === t.shop_key).length;
        return `<label class="field wide">Shop name<input type="text" name="shop_name" maxlength="80" value="${esc(state.shopNames.get(t.shop_key) || '')}" placeholder="${esc(shopName({ description: t.description }) || 'A name you will recognise')}"><small>Shown instead of the bank's text on ${n > 1 ? `all ${n} charges` : 'this charge and future ones'} from this shop. The bank's text is kept.</small></label>`; })() : ''}
      <label class="field">Amount<span class="with-cur"><input type="number" step="0.01" name="amount" value="${cur0 === home ? t.amount : t.orig_amount ?? ''}" required><select name="currency" aria-label="Currency">${currencyOptions(cur0)}</select></span><small>Money out for expenses, money in for income. A refund is a negative expense.</small></label>
      <label class="field fx-only" ${cur0 === home ? 'hidden' : ''}>Exchange rate<input type="number" step="any" min="0" name="fx_rate" value="${t.orig_currency ? t.fx_rate : ''}" ${cur0 === home ? '' : 'required'}><small class="fx-note"></small></label>
      <label class="field">Category<select name="category_id">${catOptions(t.kind === 'income' ? 'income' : 'expense', t.category_id)}</select></label>
      <label class="field wide">Note<input type="text" name="note" value="${esc(t.note)}"></label>
      <label class="field">Account<input type="text" name="account" value="${esc(t.account)}"></label>
    </div>
    <fieldset class="flow" ${t.kind === 'expense' ? '' : 'hidden'}>
      <legend>Paid back by someone?</legend>
      <p class="meta">If someone pays you back for this, it's left out of your spending (only the part they pay).</p>
      <div class="form-grid">
        <label class="field">Who<input type="text" name="reimb_from" list="peopleList" value="${esc(t.reimb_from || '')}" placeholder="${esc(t.reimb_suggested || 'Nobody')}"><datalist id="peopleList">${people.map((p) => `<option value="${esc(p)}">`).join('')}</datalist></label>
        <label class="field">How much<input type="number" step="0.01" name="reimb_amount" value="${t.reimb_amount ?? ''}" placeholder="All of it"></label>
      </div>
    </fieldset>
    <fieldset class="bigset" ${t.kind === 'expense' ? '' : 'hidden'}>
      <legend>Big purchase?</legend>
      <p class="meta">Something that lasts for years: a phone, a monitor, a set of pots. It's kept out of everyday spending and spread over its life on the Overview.</p>
      <label class="field">Lasts about (years)<input type="number" name="life_years" min="0" max="50" step="1" value="${t.life_years ?? (lifeOf(t) || '')}" placeholder="${`Not a big purchase${t.amount >= 400 ? ` (about ${guessLife(`${t.note || ''} ${t.description}`)} if it is)` : ''}`}"><small>${t.life_years == null && lifeOf(t) ? 'Counted automatically as business equipment; change the years if you like. ' : ''}Leave blank to let the app decide. 0 means it's not a big purchase.</small></label>
    </fieldset>
    <fieldset class="bizset" ${t.kind === 'expense' ? '' : 'hidden'}>
      <legend>For your business?</legend>
      <p class="meta">Marked purchases go on the Business page, for expense reports and your taxes.</p>
      <div class="chips" role="radiogroup" aria-label="Which business">
        <label class="chip"><input type="radio" name="biz_pick" value="" ${t.biz ? '' : 'checked'}> No</label>
        ${(state.data.entities || []).length ? state.data.entities.map((e) => `<label class="chip"><input type="radio" name="biz_pick" value="${e.id}" ${t.biz && (t.biz_entity === e.id || (!t.biz_entity && state.data.entities.length === 1)) ? 'checked' : ''}> ${esc(e.name)}</label>`).join('')
          : `<label class="chip"><input type="radio" name="biz_pick" value="yes" ${t.biz ? 'checked' : ''}> Yes</label>`}
        ${t.biz && t.biz_entity == null && state.data.entities?.length > 1 ? '<span class="meta">Pick which business</span>' : ''}
      </div>
      <div class="form-grid">
        <label class="field biz-only">Kind<select name="biz">${[['expense', 'Business expense'], ['capital', 'Capital purchase (equipment)']].map(([v, l]) => `<option value="${v}" ${(t.biz || 'expense') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="field biz-only">Tax line / CCA class<select name="biz_class">${bizClassOptions(t.biz, t.biz_class)}</select></label>
        <label class="field biz-only">Business share %<input type="number" name="biz_pct" min="1" max="100" step="1" value="${t.biz_pct ?? ''}" placeholder="100"><small>e.g. 50 for a phone you also use personally</small></label>
        <label class="field biz-only">Client or project<input type="text" name="biz_project" list="projectList" value="${esc(t.biz_project || '')}" placeholder="Optional"><datalist id="projectList">${[...new Set(state.data.transactions.map((x) => x.biz_project).filter(Boolean))].map((p) => `<option value="${esc(p)}">`).join('')}</datalist></label>
        <label class="field ${(state.data.shares || []).some((s) => s.category_id === t.category_id) ? '' : 'biz-only'}">GST/HST paid<input type="number" step="0.01" name="biz_tax" value="${t.biz_tax ?? t.receipt_gst ?? ''}" placeholder="Optional"><small>${t.biz_tax == null && t.receipt_gst != null ? 'Filled in from the receipt. ' : ''}For input tax credits, if you're registered (0 if none you can claim)</small></label>
      </div>
    </fieldset>
    ${splitBlock(t)}
    ${id ? `<div class="receipt-mini" id="txDocs">${docsFor(id).map((d) => `<a class="btn small" href="/api/documents/${d.id}/file" target="_blank" rel="noopener">${DOC_ICON[d.kind]} ${esc(d.title)}</a>`).join('')}<button type="button" class="btn small" id="txQuick">📎 Attach a receipt</button><button type="button" class="btn small ghost" id="txAttach">Attach with details…</button><input type="file" id="txFile" accept=".pdf,.jpg,.jpeg,.png,.heic,application/pdf,image/*" multiple hidden></div><p class="meta">Or drop receipt files anywhere on this window.</p>` : ''}
    ${rc.length ? `<div class="receipt-mini">${rc.map((r) => `<button type="button" class="btn small" data-receipt="${r.id}">🧾 Receipt: ${esc(r.store || 'receipt')} ${r.total != null ? m2(r.total) : ''} · ${r.items.length} items</button>`).join('')}</div>` : ''}
    <p class="meta">${by}</p>
    <div class="dialog-actions">
      ${id ? `<button type="button" class="btn danger" id="txDelete">${t.split_of ? 'Remove this part' : 'Delete'}</button>` : ''}
      <span style="flex:1"></span>
      ${rv ? `${rv.i > 0 ? '<button type="button" class="btn" id="txPrev">Previous</button>' : ''}<button type="button" class="btn" id="txSkip">Skip</button>` : ''}
      <button type="button" class="btn" id="txCancel">${rv ? 'Stop reviewing' : 'Cancel'}</button>
      <button type="submit" class="btn primary">${rv ? (rv.i + 1 < rv.ids.length ? 'Save &amp; next' : 'Save &amp; finish') : 'Save'}</button>
    </div>`;
  const kindSel = $('[name=kind]', f);
  kindSel.onchange = () => { $('[name=category_id]', f).innerHTML = catOptions(kindSel.value === 'income' ? 'income' : 'expense', null); $('.flow', f).hidden = kindSel.value !== 'expense'; $('.bizset', f).hidden = kindSel.value !== 'expense'; $('.bigset', f).hidden = kindSel.value !== 'expense'; };
  const bizSel = $('[name=biz]', f);
  const picked = () => $('[name=biz_pick]:checked', f)?.value || '';
  const showBiz = () => { $$('.biz-only', f).forEach((el) => (el.hidden = !picked())); $('[name=biz_class]', f).innerHTML = bizClassOptions(bizSel.value, $('[name=biz_class]', f).value); };
  bizSel.onchange = showBiz; $$('[name=biz_pick]', f).forEach((r) => (r.onchange = showBiz)); showBiz();
  bindCurrency(f, home);
  // Cancel, Escape or a click outside: ask before throwing away anything typed
  const snap = () => JSON.stringify([...new FormData(f)].map(([k, v]) => [k, typeof v === 'string' ? v : v.name]));
  const start = snap(), dlg = $('#txDialog');
  dlg.canClose = () => snap() === start || confirm('Discard your changes?');
  dlg.oncancel = (e) => { if (!dlg.canClose()) e.preventDefault(); };
  $('#txCancel').onclick = () => { if (!dlg.canClose()) return; if (rv) state.review = null; dlg.close(); };
  // reviewing an import: move along the list (skipping any that were deleted on the way)
  const go = (j, step = 1) => {
    $('#txDialog').close();
    const ids = state.review?.ids || [];
    for (; j >= 0 && j < ids.length; j += step) if (state.data.transactions.some((x) => x.id === ids[j])) return openTx(ids[j]);
    if (step > 0) { state.review = null; toast('Done: you have been through every transaction from this import', 5000); }
  };
  if ($('#txSkip')) $('#txSkip').onclick = () => go(rv.i + 1);
  if ($('#txPrev')) $('#txPrev').onclick = () => go(rv.i - 1, -1);
  // attach receipts without leaving the window
  const quick = async (files) => {
    try {
      const n = await attachFiles(t, files);
      if (!n) return;
      toast(`Attached ${n === 1 ? 'it' : `${n} files`}`);
      $$('#txDocs a', f).forEach((a) => a.remove());
      $('#txDocs', f)?.insertAdjacentHTML('afterbegin', docsFor(id).map((d) => `<a class="btn small" href="/api/documents/${d.id}/file" target="_blank" rel="noopener">${DOC_ICON[d.kind]} ${esc(d.title)}</a>`).join(''));
    } catch (x) { toast(x.message, 5000); }
  };
  if ($('#txQuick')) { $('#txQuick').onclick = () => $('#txFile').click(); $('#txFile').onchange = (e) => { quick(e.target.files); e.target.value = ''; }; }
  if (id) dropTarget(f, quick); else { f.ondragover = f.ondragleave = f.ondrop = null; }
  if ($('#txAttach')) $('#txAttach').onclick = () => { $('#txDialog').close(); openDoc(null, { tx_id: id, date: t.date, amount: t.amount, vendor: t.description, kind: t.category_id && state.cats.get(t.category_id)?.role === 'giving' ? 'donation' : t.biz ? 'invoice' : 'receipt' }); };
  $$('[data-receipt]', f).forEach((b) => (b.onclick = () => { $('#txDialog').close(); openReceipt(+b.dataset.receipt); }));
  bindSplit(t, f);
  if ($('#txDelete')) $('#txDelete').onclick = () => confirm(t.split_of ? 'Remove this part? Its amount goes back onto the original charge.' : splitParts(id).length ? `Delete this charge and its ${splitParts(id).length} split part(s)?` : 'Delete this transaction?') && act(async () => { await api(`/api/transactions/${id}`, { method: 'DELETE' }); $('#txDialog').close(); await reload(); }, 'Deleted');
  f.onsubmit = (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    const body = { date: v.date, kind: v.kind, description: v.description, amount: +v.amount, category_id: v.kind === 'transfer' || !v.category_id ? null : +v.category_id, note: v.note, account: v.account,
      reimb_from: v.kind === 'expense' && v.reimb_from ? v.reimb_from : null, reimb_amount: v.kind === 'expense' && v.reimb_from && v.reimb_amount !== '' ? +v.reimb_amount : null };
    if (body.reimb_from) body.reimb_suggested = null;
    // paid in another currency: the server works out the budget amount from the rate
    if (v.currency && v.currency !== home) Object.assign(body, { orig_currency: v.currency, orig_amount: +v.amount, fx_rate: +v.fx_rate, amount: Math.round(+v.amount * +v.fx_rate * 100) / 100 });
    else body.orig_currency = null;
    body.life_years = v.kind === 'expense' && v.life_years !== '' && v.life_years != null ? +v.life_years : null;
    const biz = v.kind === 'expense' && v.biz_pick ? v.biz || 'expense' : null;
    Object.assign(body, { biz, biz_entity: biz && /^\d+$/.test(v.biz_pick) ? +v.biz_pick : null, biz_class: biz ? v.biz_class || null : null, biz_pct: biz && v.biz_pct !== '' ? +v.biz_pct : null, biz_project: biz ? v.biz_project || null : null, biz_tax: v.biz_tax != null && v.biz_tax !== '' ? +v.biz_tax : null });
    act(async () => {
      if (id) await patch(`/api/transactions/${id}`, { patch: body, version: t.version }); else await post('/api/transactions', body);
      if (id && t.shop_key && v.shop_name != null && v.shop_name.trim() !== (state.shopNames.get(t.shop_key) || '')) await api('/api/shop-names', { method: 'PUT', body: JSON.stringify({ key: t.shop_key, name: v.shop_name }) });
      $('#txDialog').close(); await reload();
      if (rv) go(rv.i + 1);
    }, 'Saved');
  };
  openDialog($('#txDialog'));
}

// Currency picker: the budget's currency, this person's usual one and ones already used come first, then every currency.
const currencyName = (() => { let dn; try { dn = new Intl.DisplayNames(['en'], { type: 'currency' }); } catch { /* old browser */ } return (c) => dn?.of(c) || c; })();
function currencyOptions(sel) {
  const d = state.data, home = d.settings.currency || 'CAD';
  const top = [...new Set([home, ...d.users.map((u) => u.currency), ...d.transactions.map((t) => t.orig_currency), sel].filter(Boolean))];
  let all = [];
  try { all = Intl.supportedValuesOf('currency'); } catch { all = ['CAD', 'USD', 'EUR', 'GBP', 'EGP']; }
  const opt = (c) => `<option value="${c}" ${c === sel ? 'selected' : ''}>${c} · ${esc(currencyName(c))}</option>`;
  return `${top.map(opt).join('')}<optgroup label="All currencies">${all.filter((c) => !top.includes(c)).map(opt).join('')}</optgroup>`;
}
// Show the rate row for a foreign currency, fill in today's rate, and say what lands in the budget.
function bindCurrency(f, home) {
  const sel = $('[name=currency]', f), rate = $('[name=fx_rate]', f), amt = $('[name=amount]', f), note = $('.fx-note', f), row = $('.fx-only', f);
  const show = () => {
    const foreign = sel.value !== home;
    row.hidden = !foreign; rate.required = foreign;
    note.textContent = foreign && +rate.value > 0 ? `1 ${sel.value} = ${+rate.value} ${home}${amt.value !== '' ? ` · ${money(Math.round(+amt.value * +rate.value * 100) / 100, 2)} in your budget` : ''}` : foreign ? `How many ${home} one ${sel.value} was worth` : '';
  };
  const fetchRate = async () => {
    const want = sel.value;
    if (want === home) return;
    try { const r = await api(`/api/fx?from=${want}&to=${home}`); if (sel.value === want && rate.value === '') { rate.value = r.rate; show(); note.textContent += ` (rate for ${fmtDate(r.day)}${r.stale ? ', the latest the app has' : ''})`; } }
    catch (x) { if (sel.value === want) note.textContent = x.message; }
  };
  sel.onchange = () => { rate.value = ''; show(); fetchRate(); };
  rate.oninput = amt.oninput = show;
  show();
  if (sel.value !== home && rate.value === '') fetchRate();
}

// ---------- reimbursements ----------
function renderReimb() {
  const M = state.model;
  const el = $('#tab-reimbursements');
  const people = M.ledger.filter((p) => p.items.length || p.received.length);
  const unknown = people.find((p) => p.name === 'Unknown');
  el.innerHTML = `
    <div class="card explain">
      <h2>Purchases you were paid back for</h2>
      <p>When you buy something for someone else (or for work) and they pay you back, it isn't really your spending. Mark it as paid back and:</p>
      <ul><li>the purchase (or just the part they pay) is <b>left out of your spending and averages</b>,</li><li>the money they send back is <b>left out of your income</b>,</li><li>and you can see who still owes you.</li></ul>
      <p>To mark one, open the transaction and fill in "Paid back by". If they only pay part, enter how much.</p>
    </div>
    ${M.suggestions.length ? `<div class="card"><h2>Check these: paid back?</h2><p>Purchases whose note names someone. Confirm the ones that were (or will be) paid back.</p>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th class="left">Purchase</th><th>Amount</th><th class="left">Note</th><th class="left">Who</th><th></th></tr></thead><tbody>
      ${M.suggestions.map((t) => `<tr><td>${fmtDate(t.date)}</td><td class="left wrap">${esc(t.description)}</td><td>${m2(t.amount)}</td><td class="left wrap">${esc(t.note)}</td><td class="left"><input type="text" value="${esc(t.reimb_suggested)}" data-who="${t.id}" aria-label="Who pays back" size="12"></td>
        <td class="nowrap"><button class="btn small primary" data-yes="${t.id}">Paid back</button> <button class="btn small ghost" data-no="${t.id}">No</button></td></tr>`).join('')}
      </tbody></table></div></div>` : ''}
    <div class="card"><h2>Who owes what</h2><p>Positive = still owed to you. Negative = they sent more than the purchases marked for them. Find those purchases and mark them (usually under Electronics, Travel or Gifts), or open the person and settle up.</p>
      <div class="table-wrap"><table class="owed"><thead><tr><th class="left">Person</th><th>Purchases</th><th>Paid for them</th><th>Paid back</th><th>Balance</th><th>Last</th></tr></thead><tbody>
      ${people.map((p) => `<tr class="clickable" data-person="${esc(p.name)}"><td class="left"><b>${esc(p.name)}</b></td><td>${p.items.length}</td><td>${m2(p.owedAll)}</td><td>${m2(p.paidAll)}</td><td class="${p.balance > 0.005 ? 'neg' : p.balance < -0.005 ? 'warn-text' : 'pos'}"><b>${Math.abs(p.balance) < 0.005 ? 'Settled' : m2(p.balance)}</b>${p.settledThrough ? `<br><small class="muted">settled up to ${fmtDate(p.settledThrough)}</small>` : ''}</td><td>${fmtDate(p.last)}</td></tr>
        <tr class="detail" data-detail="${esc(p.name)}" hidden><td colspan="6" class="left">${personDetail(p)}</td></tr>`).join('') || '<tr><td colspan="6">Nothing marked yet.</td></tr>'}
      </tbody></table></div>
      ${unknown ? '<p class="meta" style="margin-top:8px">"Unknown" means the note said it would be paid back but not by whom. Open each one and fill in the name.</p>' : ''}
    </div>`;
  $$('[data-yes]', el).forEach((b) => (b.onclick = () => { const who = $(`[data-who="${b.dataset.yes}"]`).value.trim() || 'Unknown'; saveTx(+b.dataset.yes, { reimb_from: who, reimb_suggested: null }); }));
  $$('[data-no]', el).forEach((b) => (b.onclick = () => saveTx(+b.dataset.no, { reimb_suggested: null }, true)));
  $$('tr[data-person]', el).forEach((tr) => (tr.onclick = () => { const d = $(`tr[data-detail="${CSS.escape(tr.dataset.person)}"]`, el); d.hidden = !d.hidden; }));
  $$('[data-open]', el).forEach((a) => (a.onclick = (e) => { e.stopPropagation(); openTx(+a.dataset.open); }));
  const settle = (name, through) => act(async () => { await post('/api/settings', { settle: { name, through } }); await reload(); }, through ? 'Settled up' : 'Undone');
  $$('[data-settle]', el).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); settle(b.dataset.settle, $(`[data-settle-date="${CSS.escape(b.dataset.settle)}"]`, el).value); }));
  $$('[data-unsettle]', el).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); settle(b.dataset.unsettle, null); }));
  $$('.settle-row input', el).forEach((i) => (i.onclick = (e) => e.stopPropagation()));
}
function personDetail(p) {
  const rows = [...p.items.map((t) => ({ t, out: true })), ...p.received.map((t) => ({ t, out: false }))].sort((a, b) => a.t.date.localeCompare(b.t.date));
  const done = (t) => p.settledThrough && t.date <= p.settledThrough;
  const today = localDay();
  const settleRow = `<p class="settle-row">Squared up with ${esc(p.name)}? Everything up to <input type="date" data-settle-date="${esc(p.name)}" value="${p.settledThrough || today}" aria-label="Settled up to"> counts as settled, and anything after it still counts.
    <button type="button" class="btn small" data-settle="${esc(p.name)}">Settle up</button>${p.settledThrough ? ` <button type="button" class="btn small ghost" data-unsettle="${esc(p.name)}">Undo</button>` : ''}</p>`;
  return `${settleRow}<table class="inner"><tbody>${rows.map(({ t, out }) => `<tr class="${done(t) ? 'muted' : ''}"><td>${fmtDate(t.date)}${done(t) ? ' <small>settled</small>' : ''}</td><td class="left wrap"><a href="#reimbursements" data-open="${t.id}">${esc(t.description.slice(0, 50))}</a> <span class="muted">${esc(t.note)}</span></td><td class="${out ? '' : 'pos'}">${out ? `paid ${m2(t.flowOut)}${t.flowOut !== t.amount ? ` of ${m2(t.amount)}` : ''}` : `got back ${m2(t.amount)}`}</td></tr>`).join('')}</tbody></table>`;
}

// ---------- receipts ----------
// Receipts matched to a purchase outside groceries (hardware, car parts) stay out of the grocery buckets.
const isGroceryReceipt = (r) => {
  const t = r.tx_id && state.data.transactions.find((x) => x.id === r.tx_id);
  if (!t || t.category_id == null) return true;
  return /grocer/i.test(state.cats.get(t.category_id)?.name || '');
};
const otherCount = () => { const o = state.data.buckets.find((b) => b.builtin === 'other')?.name || 'Other'; return state.data.receipts.reduce((n, r) => n + r.items.filter((i) => i.subcategory === o && i.category_id == null).length, 0); };
// receipts that look wrong: saved twice, or linked to a charge of a different amount
function receiptIssues(d, txById) {
  const out = [], seen = new Map(), linkedTx = new Set(d.receipts.map((r) => r.tx_id).filter(Boolean));
  for (const r of d.receipts) {
    if (r.date && r.total != null) {
      const k = `${String(r.store || '').trim().toLowerCase()}|${r.date}|${r.total}`;
      if (seen.has(k)) out.push({ r, why: `looks like a second copy of receipt #${seen.get(k)} (same store, date and total)` }); else seen.set(k, r.id);
    }
    const t = r.tx_id && txById.get(r.tx_id);
    if (!r.date) out.push({ r, why: 'has no date (it was probably not read from the photo)' });
    else if (t && Math.abs(new Date(r.date) - new Date(t.date)) > 10 * 864e5) out.push({ r, why: `is dated ${fmtDate(r.date)} but its charge is ${fmtDate(t.date)}: is the year or month misread?` });
    if (t && r.total != null && Math.abs(r.total - t.amount) > 1 && !d.transactions.some((x) => x.split_of === t.id) && !t.split_of)
      out.push({ r, why: `total ${m2(r.total)} doesn't match its charge, ${esc(t.description)} on ${fmtDate(t.date)} for ${m2(t.amount)}` });
    // the items should come to the total, or a little under it (sales tax is at most 15% here, on liquor)
    const items = r.items.reduce((a, i) => a + i.amount, 0);
    if (r.total != null && r.items.length && items > r.total + 0.05)
      out.push({ r, why: `items add up to ${m2(items)}, more than its total of ${m2(r.total)}: some were probably read twice or wrong` });
    else if (r.total != null && r.items.length && r.total - items > 1 && items < r.total * 0.85)
      out.push({ r, why: `items add up to only ${m2(items)} of its ${m2(r.total)} total: some were probably missed` });
    // a misread date hides the real charge, so look by amount, whatever the date
    const twin = r.total != null && (!t || t.source === 'receipt') && sameAmountCharge(d, r.total, t?.id, linkedTx);
    if (twin) out.push({ r, why: t
      ? `its charge was made from the receipt, but the bank has ${esc(twin.description)} on ${fmtDate(twin.date)} for the same amount: the same purchase? Match the receipt to it and delete the receipt's own charge.`
      : `isn't matched, and ${esc(twin.description)} on ${fmtDate(twin.date)} is the same amount with no receipt: is it this one?` });
  }
  return out;
}
// A bank charge (not one made from a receipt) for exactly this amount that has no receipt yet, within about a year.
function sameAmountCharge(d, amount, notId, linkedTx) {
  return d.transactions.find((x) => x.id !== notId && x.kind === 'expense' && x.source !== 'receipt' && Math.abs(x.amount - amount) <= 0.011 && !linkedTx.has(x.id));
}
function renderReceipts() {
  const d = state.data, M = state.model;
  const el = $('#tab-receipts');
  const txById = new Map(d.transactions.map((t) => [t.id, t]));
  // unmatched receipts only nag for the year you're looking at (picked at the top of the page)
  const unlinkedAll = d.receipts.filter((r) => !r.tx_id);
  const unlinked = unlinkedAll.filter((r) => (r.date || r.created_at || '').startsWith(String(M.year)));
  const unlinkedOther = unlinkedAll.length - unlinked.length;
  // breakdown: receipts linked to expenses in a category this year
  // grocery buckets for one month, from every receipt (whatever bank category it was under)
  // the bank's date wins when the receipt is matched (the phone sometimes misreads a year as 2030 or 2012)
  const rcMonthDate = (r) => txById.get(r.tx_id)?.date || r.date || stampDay(r.created_at);
  const rcMonth = (r) => rcMonthDate(r).slice(0, 7);
  const months = [...new Set(d.receipts.map(rcMonth).filter(Boolean))].sort().reverse();
  const years = [...new Set(months.map((m) => m.slice(0, 4)))];
  // period: a year ("2026") with an optional month ("2026-10"), a year range, or all time
  // starts on the year picked at the top (when it has receipts), and follows it when that changes
  const hy = String(state.model.year);
  const bk = state.bk || (state.bk = { year: years.includes(hy) ? hy : years[0], month: '', from: years.at(-1), to: years[0], header: hy });
  if (bk.header !== hy) { bk.header = hy; if (years.includes(hy)) { bk.year = hy; bk.month = ''; } }
  if (bk.year !== 'range' && bk.year !== 'all' && !years.includes(bk.year)) bk.year = years[0];
  if (bk.month && !months.includes(bk.month)) bk.month = '';
  if (!years.includes(bk.from)) bk.from = years.at(-1);
  if (!years.includes(bk.to)) bk.to = years[0];
  const lo = bk.from < bk.to ? bk.from : bk.to, hi = bk.from < bk.to ? bk.to : bk.from;
  const month = bk.year === 'all' ? 'all' : bk.year === 'range' ? `r:${lo}-${hi}` : bk.month && bk.month.startsWith(bk.year) ? bk.month : 'y:' + bk.year;
  const isMonth = !!month && !month.includes(':') && month !== 'all';
  const inPeriod = (m) => !!m && (month === 'all' || (month.startsWith('r:') ? m.slice(0, 4) >= lo && m.slice(0, 4) <= hi : month.startsWith('y:') ? m.startsWith(month.slice(2)) : m === month));
  // "What the money went on" follows the same period as the grocery buckets
  const catSel = state.receiptCat || (d.categories.find((c) => /grocer/i.test(c.name)) || {}).id;
  const linked = d.receipts.filter((r) => r.tx_id && txById.get(r.tx_id)?.category_id === catSel && inPeriod(txById.get(r.tx_id).date.slice(0, 7)));
  const bySub = new Map();
  const subItems = new Map(); // bar -> the receipt items in it
  const copyKey = (r) => (r.date && r.total != null ? `${String(r.store || '').trim().toLowerCase()}|${r.date}|${r.total}` : `id${r.id}`);
  const firstOf = new Map(); for (const r of linked) if (!firstOf.has(copyKey(r))) firstOf.set(copyKey(r), r.id);
  for (const r of linked.filter((x) => firstOf.get(copyKey(x)) === x.id)) for (const i of r.items) { // a second copy of the same receipt isn't counted twice
    const k = i.category_id != null ? state.cats.get(i.category_id)?.name || i.subcategory : i.subcategory;
    bySub.set(k, (bySub.get(k) || 0) + i.amount);
    if (!subItems.has(k)) subItems.set(k, []); subItems.get(k).push({ r, i });
  }
  const subs = [...bySub.entries()].sort((a, b) => b[1] - a[1]);
  // spent in this bank category over the same period, for the "receipts cover" line
  const catTotal = d.transactions.filter((t) => t.kind === 'expense' && t.category_id === catSel && inPeriod(t.date.slice(0, 7))).reduce((a, t) => a + t.amount, 0);
  const covered = [...new Set(linked.map((r) => r.tx_id))].reduce((s, id) => s + (txById.get(id)?.amount || 0), 0); // a charge counts once, however many receipts point at it
  const rcIssues = receiptIssues(d, txById);
  const linkedAll = d.receipts.filter((r) => r.tx_id), shownRc = state.rcAll ? linkedAll : linkedAll.filter((r) => inPeriod(rcMonth(r)));
  // what was spent with no receipt goes in its own grey bar, last, so the bars add up to the whole category
  const NO_RECEIPT = 'Uncategorized (no receipt)';
  const noReceipt = Math.max(0, catTotal - covered);
  const bars = noReceipt >= 0.5 && subs.length ? [...subs, [NO_RECEIPT, noReceipt]] : subs;
  const periodMonths = new Set(d.receipts.filter((r) => isGroceryReceipt(r) && inPeriod(rcMonth(r))).map(rcMonth)).size || 1;
  const spentBy = new Map();
  for (const r of d.receipts) if (inPeriod(rcMonth(r)) && isGroceryReceipt(r)) for (const i of r.items) if (!i.biz && i.category_id == null) spentBy.set(i.subcategory, (spentBy.get(i.subcategory) || 0) + i.amount);
  const bRows = d.buckets.filter((b) => b.budget || spentBy.get(b.name));
  const bSpent = [...spentBy.values()].reduce((a, v) => a + v, 0);
  const bBudget = d.buckets.reduce((a, b) => a + (b.budget || 0), 0);
  const bucketBar = (spent, budget) => { if (!budget) return ''; const r = spent / budget; return `<div class="bar small" title="${pct(r)} of budget"><i style="width:${Math.min(100, r * 100)}%;background:${r > 1.05 ? 'var(--critical)' : r > 0.85 ? 'var(--warning)' : 'var(--good)'}"></i></div>`; };
  const monthName = (m) => m === 'all' ? 'All time' : m.startsWith('r:') ? (lo === hi ? lo : `${lo} to ${hi}`) : m.startsWith('y:') ? `All of ${m.slice(2)}` : new Date(m + '-15T12:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const periodText = (m) => m === 'all' ? 'all your receipts' : m.startsWith('r:') ? `receipts dated ${lo === hi ? 'in ' + lo : `from ${lo} to ${hi}`}` : m.startsWith('y:') ? `receipts dated in ${m.slice(2)}` : `receipts dated in ${monthName(m)}`;
  // whole-year / all-time views compare against a budget for the months that have receipts
  const budgetFor = (b) => (b || 0) * (isMonth ? 1 : periodMonths);
  el.innerHTML = `
    <div class="card">
      <div class="section-title"><div><h2>Grocery buckets</h2><p>What your scanned receipts went on, by bucket. Set budgets and edit buckets in Settings.</p></div>
        ${months.length ? `<div class="period-pick">
          <select id="bkYear" aria-label="Year">${years.map((y) => `<option value="${y}" ${bk.year === y ? 'selected' : ''}>${y}</option>`).join('')}<option value="range" ${bk.year === 'range' ? 'selected' : ''}>Year range…</option><option value="all" ${bk.year === 'all' ? 'selected' : ''}>All time</option></select>
          ${bk.year === 'range' ? `<select id="bkFrom" aria-label="From year">${years.map((y) => `<option ${y === bk.from ? 'selected' : ''}>${y}</option>`).join('')}</select><span class="muted">to</span><select id="bkTo" aria-label="To year">${years.map((y) => `<option ${y === bk.to ? 'selected' : ''}>${y}</option>`).join('')}</select>`
            : bk.year !== 'all' ? `<select id="bkMonth" aria-label="Month"><option value="">Whole year</option>${months.filter((m) => m.startsWith(bk.year)).map((m) => `<option value="${m}" ${m === bk.month ? 'selected' : ''}>${new Date(m + '-15T12:00').toLocaleDateString(undefined, { month: 'long' })}</option>`).join('')}</select>` : ''}
        </div>` : ''}</div>
      ${bRows.length && months.length ? `<div class="table-wrap"><table class="buckets"><thead><tr><th class="left">Bucket</th><th>Spent</th>${isMonth ? '' : '<th>Per month</th>'}<th>Budget${isMonth ? '' : ` (${periodMonths} mo)`}</th><th class="barcell">vs budget</th></tr></thead><tbody>
        ${bRows.map((b) => { const sp = spentBy.get(b.name) || 0, bu = budgetFor(b.budget); return `<tr><td class="left">${esc(b.name)}</td><td>${m2(sp)}</td>${isMonth ? '' : `<td>${m2(sp / periodMonths)}</td>`}<td>${bu ? m0(bu) : '<span class="muted">none</span>'}</td><td class="barcell">${bucketBar(sp, bu)}</td></tr>`; }).join('')}
        ${['essential', 'treat'].map((pri) => { const bs = d.buckets.filter((b) => b.priority === pri); const sp = bs.reduce((a, b) => a + (spentBy.get(b.name) || 0), 0), bu = bs.reduce((a, b) => a + budgetFor(b.budget), 0); return sp || bu ? `<tr class="subtotal"><td class="left">${pri === 'essential' ? 'Essentials' : 'Treats'}</td><td>${m2(sp)}</td>${isMonth ? '' : `<td>${m2(sp / periodMonths)}</td>`}<td>${bu ? m0(bu) : ''}</td><td class="barcell">${bucketBar(sp, bu)}</td></tr>` : ''; }).join('')}
        <tr class="total"><td class="left">Total</td><td>${m2(bSpent)}</td>${isMonth ? '' : `<td>${m2(bSpent / periodMonths)}</td>`}<td>${bBudget ? m0(budgetFor(bBudget)) : ''}</td><td class="barcell">${bucketBar(bSpent, budgetFor(bBudget))}</td></tr>
        </tbody></table></div><p class="meta">Item prices before tax, from ${periodText(month)}. Only receipts you've scanned are counted.${isMonth ? '' : ` "Per month" and the budget use the ${periodMonths} month${periodMonths === 1 ? '' : 's'} that have grocery receipts.`}</p>
          ${otherCount() ? `<p class="meta">${otherCount()} item${otherCount() === 1 ? ' is' : 's are'} in Other. <button type="button" class="btn small" id="rcResort">Try sorting them again</button> Anything you put in Other yourself stays put.</p>` : ''}`
        : '<p class="muted" style="margin-top:8px">No receipts yet. Scan one with the iPhone app.</p>'}
    </div>
    <div class="card">
      <div class="section-title"><div><h2>What the money went on</h2><p>Buckets for receipts linked to expenses in this bank category, ${monthName(month)}. Change the period at the top of Grocery buckets.</p></div>
        <select id="rcCat" aria-label="Category">${d.categories.filter((c) => c.kind === 'expense').map((c) => `<option value="${c.id}" ${c.id === catSel ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
      ${subs.length ? `<div class="chart-wrap" style="height:${Math.max(160, bars.length * 30 + 50)}px"><canvas id="subChart" aria-label="Receipt spending by bucket"></canvas></div>
        ${linked.reduce((a, r) => a + (r.total ?? txById.get(r.tx_id)?.amount ?? 0), 0) > catTotal + 0.5 ? `<p class="banner warn">Receipts add up to more than was spent here. That usually means a receipt was saved twice or linked to the wrong charge${rcIssues.length ? ': see "Check these receipts" below' : ''}.</p>` : ''}
        <p class="meta">Receipts cover ${m0(covered)} of ${m0(catTotal)} spent (${pct(catTotal ? covered / catTotal : 0)}). The grey bar is what was spent without a scanned receipt; the more receipts you scan, the smaller it gets. Click a bar to see what's in it.</p>
        <div id="subList"></div>` : `<p class="muted" style="margin-top:8px">No receipts linked in this category yet. Scan receipts with the iPhone app, or add a photo below.</p>`}
    </div>
    ${priceCard()}
    ${unlinked.length ? `<div class="card"><h2>Receipts waiting for a match</h2><p>No single expense clearly matched these (the bank may not have posted it yet). Pick the right one.</p>
      <div class="receipt-grid">${unlinked.map(receiptCard).join('')}</div>${unlinkedOther ? `<p class="meta" style="margin-top:8px">${unlinkedOther} more from other years. Pick that year at the top to see them.</p>` : ''}</div>` : ''}
    ${rcIssues.length ? `<div class="card"><h2>Check these receipts</h2><p>These look wrong. Open one to fix its date, total or items, match it to the right charge, or delete it if it's a copy.</p>
      <ul class="issue-list">${rcIssues.map((x) => `<li><button class="btn small" data-rc="${x.r.id}">🧾 ${esc(x.r.store || 'Receipt')} ${x.r.total != null ? m2(x.r.total) : ''}</button> <span>${x.why}</span></li>`).join('')}</ul></div>` : ''}
    <div class="card"><div class="section-title"><div><h2>${state.rcAll ? 'All receipts' : `Receipts, ${esc(monthName(month))}`}</h2><p>${shownRc.length} receipt${shownRc.length === 1 ? '' : 's'}${state.rcAll ? '' : ` (by the date of the charge they're linked to)`}${shownRc.length > 400 ? ', newest 400 shown' : ''}. <a href="#" id="rcAll">${state.rcAll ? 'Only show the period picked above' : `Show all ${linkedAll.length}`}</a></p></div>
      <label class="btn primary file-btn">Add a photo<input type="file" accept="image/*" capture="environment" id="rcFile" class="sr-only"></label></div>
      <div class="receipt-grid">${shownRc.slice(0, 400).map(receiptCard).join('') || '<p class="muted">None in this period.</p>'}</div>
    </div>`;
  $('#rcAll').onclick = (e) => { e.preventDefault(); state.rcAll = !state.rcAll; renderReceipts(); };
  $('#rcCat').onchange = (e) => { state.receiptCat = +e.target.value; state.subPick = null; renderReceipts(); };
  if ($('#rcResort')) $('#rcResort').onclick = () => act(async () => { const r = await post('/api/receipts/resort', {}); toast(r.moved ? `Moved ${r.moved} item${r.moved === 1 ? '' : 's'} out of Other.${r.left ? ` ${r.left} still there: open the receipt to pick a bucket or category.` : ''}` : 'Nothing more could be sorted. Open the receipt to pick a bucket or category.', 6000); await reload(); });
  if ($('#bkYear')) $('#bkYear').onchange = (e) => { bk.year = e.target.value; bk.month = ''; renderReceipts(); };
  if ($('#bkMonth')) $('#bkMonth').onchange = (e) => { bk.month = e.target.value; renderReceipts(); };
  if ($('#bkFrom')) $('#bkFrom').onchange = (e) => { bk.from = e.target.value; renderReceipts(); };
  if ($('#bkTo')) $('#bkTo').onchange = (e) => { bk.to = e.target.value; renderReceipts(); };
  $$('[data-rc]', el).forEach((b) => (b.onclick = () => openReceipt(+b.dataset.rc)));
  bindPriceCard(el);
  $('#rcFile').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    // a photo the browser can't read (HEIC on some browsers) throws in shrinkImage: act shows the error
    const r = await act(async () => post('/api/receipts', { image: await shrinkImage(file) }), 'Photo added').catch(() => null);
    if (!r) return;
    await reload(); openReceipt(r.receipt.id);
  };
  if (subs.length) {
    const palette = ['--series-1', '--series-2', '--series-3', '--series-4'].map(css);
    makeChart($('#subChart'), { type: 'bar', data: { labels: bars.map((s) => s[0]), datasets: [bar({ label: 'Spent', data: bars.map((s) => s[1]), backgroundColor: bars.map((s) => (s[0] === NO_RECEIPT ? css('--text-tertiary') : palette[0])) })] },
      options: { ...chartOpts({ y: { grid: { display: false }, ticks: { color: css('--text-secondary'), autoSkip: false } }, x: { grid: { color: css('--grid') }, ticks: { color: css('--text-secondary'), callback: (v) => `$${v}` } } }), indexAxis: 'y',
        // sideways bars: pick the bar on the mouse's row (the default looks along the x axis, so it picked the wrong one)
        interaction: { mode: 'index', axis: 'y', intersect: false },
        onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; },
        onClick: (e, els) => { if (!els.length) return; const name = bars[els[0].index][0]; if (name === NO_RECEIPT) noReceiptList(); else showSubList(name); } } });
    if (state.subPick && subItems.has(state.subPick)) showSubList(state.subPick);
  }
  // the grey bar: this category's expenses in the period that have no receipt linked
  function noReceiptList() {
    const withReceipt = new Set(linked.map((r) => r.tx_id));
    const ids = d.transactions.filter((t) => t.kind === 'expense' && t.category_id === catSel && inPeriod(t.date.slice(0, 7)) && !withReceipt.has(t.id)).map((t) => t.id);
    state.tx = { ...state.tx, week: '', q: '', month: '', view: 'all', cat: '', since: '', ids, from: `${state.cats.get(catSel)?.name || 'Category'} with no receipt`, limit: 500 };
    location.hash = 'transactions';
  }
  // the items behind one bar, biggest first, each with a link to its receipt
  function showSubList(name) {
    state.subPick = name;
    const rows = (subItems.get(name) || []).slice().sort((a, b) => b.i.amount - a.i.amount);
    const total = rows.reduce((a, x) => a + x.i.amount, 0);
    $('#subList').innerHTML = `<div class="sub-list"><div class="section-title"><h3>${esc(name)} · ${m2(total)} · ${rows.length} item${rows.length === 1 ? '' : 's'}</h3><button type="button" class="btn small ghost" id="subClose" aria-label="Close">×</button></div>
      <div class="table-wrap"><table><thead><tr><th class="left">Date</th><th class="left">Store</th><th class="left">Item</th><th>Amount</th><th class="left">Bucket or category</th><th></th></tr></thead><tbody>
      ${rows.map(({ r, i }) => `<tr><td class="left nowrap">${fmtDate(rcMonthDate(r))}</td><td class="left">${esc(r.store || txById.get(r.tx_id)?.description || 'Receipt')}</td><td class="left">${esc(i.name)}</td><td>${m2(i.amount)}</td><td class="left">${whereSelect(i, `data-subrc="${r.id}" data-k="${r.items.indexOf(i)}"`)}</td><td><button type="button" class="btn small ghost" data-open="${r.id}">Open receipt</button></td></tr>`).join('')}
      </tbody></table></div></div>`;
    $('#subClose').onclick = () => { state.subPick = null; $('#subList').innerHTML = ''; };
    $$('#subList [data-open]').forEach((b) => (b.onclick = () => openReceipt(+b.dataset.open)));
    // change one item's bucket or category right here; the app learns it for next time
    $$('#subList select[data-subrc]').forEach((sel) => (sel.onchange = () => act(async () => {
      const r = d.receipts.find((x) => x.id === +sel.dataset.subrc);
      const items = r.items.map((x) => ({ name: x.name, code: x.code, amount: x.amount, subcategory: x.subcategory, category_id: x.category_id ?? null, biz: x.biz ?? null }));
      Object.assign(items[+sel.dataset.k], itemWhere(sel.value));
      await patch(`/api/receipts/${r.id}`, { items });
      await reload();
    }, 'Moved')));
  }
}
function receiptCard(r) {
  const t = r.tx_id && state.data.transactions.find((x) => x.id === r.tx_id);
  return `<button type="button" class="receipt-card" data-rc="${r.id}">
    ${r.has_image ? `<img src="/api/receipts/${r.id}/image" alt="" loading="lazy">` : '<div class="noimg">🧾</div>'}
    <div><b>${esc(r.store || 'Receipt')}</b> ${r.total != null ? m2(r.total) : ''}${r.currency && r.orig_total != null ? ` <span class="meta">(${moneyIn(r.orig_total, r.currency)})</span>` : ''}<br><span class="meta">${fmtDate(r.date)} · ${r.items.length} items</span>
    ${t ? `<br><span class="tag ok">${esc(t.description.slice(0, 26))}</span>` : '<br><span class="tag warn">Not matched</span>'}${prices().over.has(r.id) ? ' <span class="tag warn" title="Something on it cost more here than at another store">Paid more</span>' : ''}</div></button>`;
}
// Downscale photos taken in the browser before upload (phones take huge photos).
async function shrinkImage(file, max = 2000) {
  const img = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}
async function openReceipt(id) {
  const r = await api(`/api/receipts/${id}`);
  const cands = await api(`/api/receipts/${id}/candidates`);
  const t = r.tx_id && state.data.transactions.find((x) => x.id === r.tx_id);
  const subs = state.data.buckets.map((b) => b.name);
  const body = $('#receiptBody');
  body.innerHTML = `
    <div class="receipt-layout">
      ${r.has_image ? `<a href="/api/receipts/${r.id}/image" target="_blank" class="receipt-img"><img src="/api/receipts/${r.id}/image" alt="Receipt photo"></a>` : ''}
      <form id="rcForm">
        <h2>Receipt</h2>
        <div class="form-grid">
          <label class="field">Store<input name="store" value="${esc(r.store)}"></label>
          <label class="field">Date<input type="date" name="date" value="${r.date || ''}"></label>
          <label class="field">Total<input type="number" step="0.01" name="total" value="${r.total ?? ''}"></label>
        </div>
        ${(r.taxes || []).length ? `<p class="meta">Tax on the receipt: ${r.taxes.map((x) => `${esc(x.name)} ${m2(x.amount)}`).join(' · ')}${r.gst != null ? ` (GST/HST you can claim: ${m2(r.gst)})` : ''}</p>` : ''}
        <h3 style="margin-top:12px">Matches expense</h3>
        <select name="tx_id" class="wide-select"><option value="">Not matched yet</option>
          ${t && !cands.some((c) => c.id === t.id) ? `<option value="${t.id}" selected>${fmtDate(t.date)} · ${esc(t.description.slice(0, 40))} · ${m2(t.amount)}</option>` : ''}
          ${cands.map((c) => `<option value="${c.id}" ${c.id === r.tx_id ? 'selected' : ''}>${fmtDate(c.date)} · ${esc(c.description.slice(0, 40))} · ${m2(c.amount)}${c.has_receipt ? ' (has a receipt)' : ''}${c.source === 'receipt' ? ' (made from a receipt)' : ''}${c.far ? ' · same amount, different date' : ''}</option>`).join('')}
        </select>
        ${(prices().over.get(r.id) || []).length ? `<p class="banner warn">Cheaper elsewhere: ${prices().over.get(r.id).map((x) => `${esc(x.o.product)} ${perUnit(x.o)} here vs ${perUnit(x.best)} at ${esc(x.best.store)} (${fmtDate(x.best.date, { month: 'short', day: 'numeric' })}), about ${m2(x.extra)} more`).join('; ')}.</p>` : ''}
        <h3 style="margin-top:12px">Items</h3>
        <table class="items"><thead><tr><th class="left">Item</th><th>Amount</th><th class="left">Bucket</th><th class="left">Business</th><th></th></tr></thead><tbody id="rcItems">
          ${r.items.map((i) => itemRow(i, subs)).join('')}
        </tbody></table>
        <p><button type="button" class="btn small" id="rcAddItem">+ Item</button> <span class="meta" id="rcSum"></span></p>
        ${(state.data.entities || []).length > 1 ? `<label class="field">Business items count toward<select name="biz_entity"><option value="">${t?.biz_entity ? `Same as the purchase (${esc(entName(t.biz_entity))})` : 'Choose…'}</option>${state.data.entities.map((e) => `<option value="${e.id}" ${r.biz_entity === e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></label>` : ''}
        ${!r.tx_id ? `<p class="meta">No bank transaction yet? It stays here and is matched automatically when one is imported. If you paid cash, <button type="button" class="btn small" id="rcCash">Paid cash: add the expense</button></p>` : ''}
        <div class="dialog-actions"><button type="button" class="btn danger" id="rcDelete">Delete</button><span style="flex:1"></span><button type="button" class="btn" id="rcClose">Close</button><button type="submit" class="btn primary">Save</button></div>
      </form>
    </div>`;
  const sumUp = () => { const s = $$('#rcItems [name=iamount]').reduce((a, i) => a + (+i.value || 0), 0); $('#rcSum').textContent = `Items add up to ${m2(s)}`; };
  sumUp(); $('#rcItems').oninput = sumUp;
  $('#rcAddItem').onclick = () => { $('#rcItems').insertAdjacentHTML('beforeend', itemRow({ name: '', amount: '', subcategory: subs[subs.length - 1] || 'Other' }, subs)); };
  $('#rcItems').onclick = (e) => { if (e.target.matches('[data-rm]')) { e.target.closest('tr').remove(); sumUp(); } };
  $('#rcClose').onclick = () => $('#receiptDialog').close();
  if ($('#rcCash')) $('#rcCash').onclick = () => act(async () => { await post(`/api/receipts/${id}/cash`, {}); $('#receiptDialog').close(); await reload(); }, 'Added a cash expense for this receipt');
  $('#rcDelete').onclick = () => confirm('Delete this receipt and its photo?') && act(async () => { await api(`/api/receipts/${id}`, { method: 'DELETE' }); $('#receiptDialog').close(); await reload(); }, 'Deleted');
  $('#rcForm').onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const items = $$('#rcItems tr').map((tr) => ({ name: $('[name=iname]', tr).value, code: tr.dataset.code || null, amount: +$('[name=iamount]', tr).value, ...itemWhere($('[name=isub]', tr).value), biz: $('[name=ibiz]', tr).value || null })).filter((i) => i.name);
    act(async () => { await patch(`/api/receipts/${id}`, { store: f.get('store'), date: f.get('date'), total: f.get('total'), tx_id: f.get('tx_id') ? +f.get('tx_id') : null, items, ...(f.has('biz_entity') ? { biz_entity: f.get('biz_entity') ? +f.get('biz_entity') : null } : {}) }); $('#receiptDialog').close(); await reload(); }, 'Receipt saved');
  };
  openDialog($('#receiptDialog'));
}
// the item's dropdown holds both grocery buckets and spending categories
// one item's bucket-or-category menu (grocery buckets, then spending categories)
function whereSelect(i, attrs = '') {
  const subs = state.data.buckets.map((b) => b.name);
  return `<select ${attrs} aria-label="Bucket or category"><optgroup label="Grocery buckets">${[...new Set([...subs, i.subcategory].filter(Boolean))].map((s) => `<option ${i.category_id == null && s === i.subcategory ? 'selected' : ''}>${esc(s)}</option>`).join('')}</optgroup>
    <optgroup label="Spending categories">${state.data.categories.filter((c) => c.kind === 'expense' && c.role === 'spending' && !c.archived).map((c) => `<option value="cat:${c.id}" ${i.category_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup></select>`;
}
const itemWhere = (v) => (v.startsWith('cat:') ? { subcategory: null, category_id: +v.slice(4) } : { subcategory: v, category_id: null });
const itemRow = (i, subs) => `<tr data-code="${esc(i.code || '')}"><td class="left"><input name="iname" value="${esc(i.name)}" aria-label="Item" title="${i.code ? 'Store item number ' + esc(i.code) : ''}"></td><td><input name="iamount" type="number" step="0.01" value="${i.amount}" aria-label="Amount" class="amt"></td>
  <td class="left"><select name="isub" aria-label="Bucket or category"><optgroup label="Grocery buckets">${[...new Set([...subs, i.subcategory])].map((s) => `<option ${i.category_id == null && s === i.subcategory ? 'selected' : ''}>${esc(s)}</option>`).join('')}</optgroup>
    <optgroup label="Spending categories">${state.data.categories.filter((c) => c.kind === 'expense' && c.role === 'spending' && !c.archived).map((c) => `<option value="cat:${c.id}" ${i.category_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup></select></td>
  <td class="left"><select name="ibiz" aria-label="Business" class="ibiz">${bizChoices(i.biz).map(([v, l]) => `<option value="${esc(v)}" ${(i.biz || '') === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td><td><button type="button" class="btn small ghost" data-rm aria-label="Remove">×</button></td></tr>`;

// ---------- import ----------
function renderImport() {
  const d = state.data;
  const el = $('#tab-import');
  el.innerHTML = `
    <div class="card"><h2>Bank CSV</h2>
      <p>Download transactions from your bank as CSV (Comma Separated Values) and pick the file. The app works out the columns, suggests categories from what you chose before, and skips anything already imported.</p>
      <div class="form-grid" style="margin-top:10px">
        <label class="field">Account name<input id="csvAccount" placeholder="e.g. Chequing, Visa" value="${esc(state.csv?.account || '')}"><small>Shown next to each transaction.</small></label>
        <div class="field">CSV file<label class="btn file-btn">Choose a CSV file<input type="file" id="csvFile" accept=".csv,text/csv" class="sr-only"></label><small id="csvName">${state.csv?.filename ? esc(state.csv.filename) : 'No file chosen'}</small></div>
      </div>
      <div id="csvPreview"></div>
    </div>
    <div class="card"><h2>Budget spreadsheet</h2>
      <p>Import the "Household Budget" workbook (.xlsx) once to bring in its history, categories and budgets. Importing it again only adds rows that aren't already here.</p>
      <p style="margin-top:10px"><label class="btn file-btn">Choose the spreadsheet (.xlsx)<input type="file" id="xlsxFile" accept=".xlsx" class="sr-only"></label></p>
    </div>
    <div class="card"><h2>Import history</h2><div class="table-wrap"><table><thead><tr><th class="left">When</th><th class="left">File</th><th class="left">Account</th><th>Added</th><th>Skipped</th><th class="left">By</th><th></th></tr></thead>
      <tbody>${d.imports.map((i) => `<tr><td class="left">${fmtDate(stampDay(i.at))}</td><td class="left">${esc(i.filename)}</td><td class="left">${esc(i.account)}</td><td>${i.added}</td><td>${i.skipped}</td><td class="left">${esc(i.by_name || '')}</td><td class="nowrap">${(() => { const tx = d.transactions.filter((t) => t.import_id === i.id), un = tx.filter((t) => t.kind !== 'transfer' && !t.category_id).length;
        return `${tx.length ? `<button class="btn small" data-review="${i.id}">Review</button>${un ? ` <span class="tag warn">${un} need a category</span>` : ''} ` : ''}<button class="btn small ghost" data-unimport="${i.id}">Remove</button>`; })()}</td></tr>`).join('') || '<tr><td colspan="7">Nothing imported yet.</td></tr>'}</tbody></table></div></div>`;
  // review one import: its transactions on the Transactions page, where categories can be fixed in place
  $$('[data-review]', el).forEach((b) => (b.onclick = () => {
    const imp = d.imports.find((i) => i.id === +b.dataset.review);
    const ids = d.transactions.filter((t) => t.import_id === imp.id).map((t) => t.id);
    state.tx = { ...state.tx, week: '', q: '', month: '', cat: '', view: 'all', since: '', ids, from: `imported ${fmtDate(stampDay(imp.at))} from ${imp.filename}`, limit: 500 };
    location.hash = 'transactions';
  }));
  // undo an import: every transaction it added goes (after saying how many, and how many were changed since)
  $$('[data-unimport]', el).forEach((b) => (b.onclick = () => {
    const imp = d.imports.find((i) => i.id === +b.dataset.unimport);
    const tx = d.transactions.filter((t) => t.import_id === imp.id);
    const changed = tx.filter((t) => t.version > 1).length;
    const msg = tx.length
      ? `Remove the ${tx.length} transaction${tx.length === 1 ? '' : 's'} added by ${imp.filename} on ${fmtDate(stampDay(imp.at))}?${changed ? `\n\n${changed} of them ${changed === 1 ? 'has' : 'have'} been changed since (a category, note, split or business detail); those changes go too.` : ''}\n\nReceipts and documents linked to them are kept. Importing the file again brings them back.`
      : `Remove ${imp.filename} from the history? It has no transactions left.`;
    if (!confirm(msg)) return;
    act(async () => { const r = await api(`/api/imports/${imp.id}`, { method: 'DELETE' }); await reload(); return r; }, 'Import removed');
  }));
  $('#xlsxFile').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const r = await act(() => api('/api/import/workbook', { method: 'POST', body: f, headers: { 'X-Filename': encodeURIComponent(f.name) } }));
    toast(`Added ${r.added}, skipped ${r.skipped} already here. ${r.flagged} marked as paid back, ${r.suggested} to check.`, 7000);
    await reload();
  };
  $('#csvFile').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    state.csv = { filename: f.name, text: await f.text(), account: $('#csvAccount').value };
    $('#csvName').textContent = f.name;
    await csvPreview();
  };
  if (state.csv?.preview) drawCsvPreview();
}
async function csvPreview(mapping) {
  state.csv.preview = await act(() => post('/api/import/csv/preview', { filename: state.csv.filename, text: state.csv.text, account: state.csv.account, mapping }));
  drawCsvPreview();
}
// redrawing replaces the table, so put the scroll back where it was (the table's own and the page's)
function drawCsvPreview() {
  const box = $('#csvPreview .scroll-y'), top = box ? box.scrollTop : 0, y = window.scrollY;
  drawCsvPreviewNow();
  const nb = $('#csvPreview .scroll-y'); if (nb) nb.scrollTop = top;
  window.scrollTo(0, y);
}
function drawCsvPreviewNow() {
  const P = state.csv.preview, m = P.mapping;
  const col = (name, val, allowNone) => `<select data-map="${name}">${allowNone ? `<option value="-1" ${val < 0 ? 'selected' : ''}>(none)</option>` : ''}${P.headers.map((h, i) => `<option value="${i}" ${val === i ? 'selected' : ''}>${esc(h)}</option>`).join('')}</select>`;
  const inc = P.rows.filter((r) => r.include).length;
  // which rows to show, and in what order (the amount range and sort only change the view)
  const C = state.csv, lo = C.min === '' || C.min == null ? null : +C.min, hi = C.max === '' || C.max == null ? null : +C.max;
  const shown = P.rows.map((r, i) => ({ r, i }))
    .filter(({ r }) => (lo == null || r.amount >= lo) && (hi == null || r.amount <= hi) && (!C.needsOnly || (r.include && r.kind !== 'transfer' && !r.category_id)));
  const by = { big: (a, b) => b.r.amount - a.r.amount, small: (a, b) => a.r.amount - b.r.amount, new: (a, b) => b.r.date.localeCompare(a.r.date) || a.i - b.i, old: (a, b) => a.r.date.localeCompare(b.r.date) || a.i - b.i }[C.sort];
  if (by) shown.sort(by);
  $('#csvPreview').innerHTML = `
    <h3 style="margin-top:14px">Columns ${P.savedMapping ? '<span class="tag ok">remembered from last time</span>' : ''}</h3>
    <div class="form-grid">
      <label class="field">Date${col('date', m.date)}</label>
      <label class="field">Date format<select data-map="dateFormat">${[['mdy', 'Month/Day/Year'], ['dmy', 'Day/Month/Year'], ['ymd', 'Year-Month-Day']].map(([v, l]) => `<option value="${v}" ${m.dateFormat === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field">Description${col('description', m.description)}</label>
      <label class="field">Amount (one column)${col('amount', m.amount, true)}</label>
      <label class="field">Money out column${col('debit', m.debit, true)}</label>
      <label class="field">Money in column${col('credit', m.credit, true)}</label>
      <label class="field">In the amount column<select data-map="negativeIsOut"><option value="1" ${m.negativeIsOut ? 'selected' : ''}>negative = money out</option><option value="0" ${!m.negativeIsOut ? 'selected' : ''}>positive = money out (credit cards)</option></select></label>
    </div>
    ${P.errors.length ? `<p class="error">${P.errors.length} line(s) couldn't be read, e.g. line ${P.errors[0].line}: ${esc(P.errors[0].reason)}.</p>` : ''}
    <h3 style="margin-top:14px" id="csvCount">${plural(P.rows.length, 'transaction')} · ${inc} to import</h3>
    <p class="meta">Already-imported rows are unticked. "Possible duplicate" means the same amount within 3 days is already here (e.g. from the spreadsheet).</p>
    <div class="form-grid" style="margin:8px 0">
      <label class="field">Order<select id="csvSort">${[['file', 'As in the file'], ['big', 'Biggest amount first'], ['small', 'Smallest amount first'], ['new', 'Newest first'], ['old', 'Oldest first']].map(([v, l]) => `<option value="${v}" ${(state.csv.sort || 'file') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field">Amount from<input type="number" id="csvMin" min="0" step="1" placeholder="any" value="${state.csv.min ?? ''}"></label>
      <label class="field">Amount to<input type="number" id="csvMax" min="0" step="1" placeholder="any" value="${state.csv.max ?? ''}"></label>
      <label class="check"><input type="checkbox" id="csvNeeds" ${state.csv.needsOnly ? 'checked' : ''}> Only rows that need a category</label>
    </div>
    ${shown.length < P.rows.length ? `<p class="meta">Showing ${shown.length} of ${P.rows.length}. Rows you can't see are still imported if they're ticked.</p>` : ''}
    <div class="table-wrap scroll-y"><table class="csv-rows"><thead><tr><th class="check">Import</th><th>Date</th><th class="left">Description</th><th>Amount</th><th class="left">Type</th><th class="left">Category</th><th class="left"></th></tr></thead><tbody>
      ${shown.map(({ r, i }) => `<tr class="${r.include ? '' : 'future'}"><td class="check"><input type="checkbox" data-inc="${i}" ${r.include ? 'checked' : ''} aria-label="Import"></td><td class="nowrap">${r.date}</td><td class="left wrap">${esc(r.description)}</td><td class="${r.kind === 'income' ? 'pos' : ''}">${m2(r.amount)}</td>
        <td class="left"><select data-kind="${i}">${KINDS.map(([k, l]) => `<option value="${k}" ${r.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
        <td class="left">${r.kind === 'transfer' ? '' : `<select data-rcat="${i}" class="${r.category_id ? '' : 'needs'}">${catOptions(r.kind, r.category_id)}</select>`}</td>
        <td class="left meta">${r.exact ? 'already imported' : r.possibleDuplicate ? `possible duplicate of ${esc(r.possibleDuplicate.slice(0, 40))}` : ''}</td></tr>`).join('')}
    </tbody></table></div>
    <p style="margin-top:12px"><button class="btn primary" id="csvGo">Import ${plural(inc, 'transaction')}</button> <button class="btn" id="csvCancel">Cancel</button></p>`;
  $$('[data-map]').forEach((s) => (s.onchange = () => {
    const next = { ...m };
    for (const x of $$('[data-map]')) next[x.dataset.map] = x.dataset.map === 'dateFormat' ? x.value : x.dataset.map === 'negativeIsOut' ? x.value === '1' : +x.value;
    if (s.dataset.map === 'amount' && next.amount >= 0) { next.debit = -1; next.credit = -1; }
    if ((s.dataset.map === 'debit' || s.dataset.map === 'credit') && +s.value >= 0) next.amount = -1;
    csvPreview(next);
  }));
  // ticking a row only changes that row and the counts: nothing is redrawn, so nothing moves
  $$('[data-inc]').forEach((c) => (c.onchange = () => {
    P.rows[+c.dataset.inc].include = c.checked;
    c.closest('tr').classList.toggle('future', !c.checked);
    const n = P.rows.filter((r) => r.include).length;
    $('#csvCount').textContent = `${plural(P.rows.length, 'transaction')} · ${n} to import`;
    $('#csvGo').textContent = `Import ${plural(n, 'transaction')}`;
  }));
  $$('[data-kind]').forEach((s) => (s.onchange = () => { const r = P.rows[+s.dataset.kind]; r.kind = s.value; r.category_id = null; drawCsvPreview(); }));
  // picking a category fills in the other rows from the same shop (ones you haven't picked yourself),
  // and Enter, Tab or choosing from the list moves on to the next row that still needs one
  const pick = (s) => {
    const i = +s.dataset.rcat, r = P.rows[i], v = s.value ? +s.value : null;
    r.category_id = v; r.picked = !!v; // skipping past an empty one leaves it open to be filled in
    s.classList.toggle('needs', !v);
    let n = 0;
    if (v && r.shop_key) P.rows.forEach((o, j) => {
      if (j === i || o.picked || o.kind !== r.kind || o.shop_key !== r.shop_key || o.category_id === v) return;
      o.category_id = v; n++;
      const other = $(`[data-rcat="${j}"]`);
      if (other) { other.value = String(v); other.classList.remove('needs'); other.classList.add('matched'); }
    });
    if (n) toast(`Also set ${n} more from the same shop.`, 2500);
  };
  const next = (s) => {
    const sel = [...$$('[data-rcat]')], at = sel.indexOf(s);
    const target = sel.slice(at + 1).find((x) => P.rows[+x.dataset.rcat].include && !x.value);
    if (!target) { $('#csvGo').focus(); return; }
    target.focus();
    target.scrollIntoView({ block: 'center' });
    try { target.showPicker(); } catch { /* browsers without showPicker: it's focused, so the arrow keys or Space open it */ }
  };
  $$('[data-rcat]').forEach((s) => {
    s.onkeydown = (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') s.dataset.arrow = '1'; // changing with the arrows on a closed list isn't a choice yet
      if ((e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) && !e.isComposing) { e.preventDefault(); delete s.dataset.arrow; pick(s); next(s); }
    };
    s.onchange = () => { pick(s); if (s.dataset.arrow) delete s.dataset.arrow; else next(s); };
  });
  $('#csvSort').onchange = (e) => { state.csv.sort = e.target.value; drawCsvPreview(); };
  $('#csvMin').onchange = (e) => { state.csv.min = e.target.value; drawCsvPreview(); };
  $('#csvMax').onchange = (e) => { state.csv.max = e.target.value; drawCsvPreview(); };
  $('#csvNeeds').onchange = (e) => { state.csv.needsOnly = e.target.checked; drawCsvPreview(); };
  $('#csvCancel').onclick = () => { state.csv = null; renderImport(); };
  $('#csvGo').onclick = () => act(async () => {
    const r = await post('/api/import/csv/commit', { filename: state.csv.filename, account: $('#csvAccount').value, signature: P.signature, mapping: P.mapping, rows: P.rows });
    state.csv = null; toast(`Imported ${r.added}${r.skipped ? `, skipped ${r.skipped} already here` : ''}.${r.receiptsMatched ? ` Matched ${r.receiptsMatched} waiting receipt${r.receiptsMatched === 1 ? '' : 's'}.` : ''}`, 5000); await reload();
  });
}

// ---------- settings ----------
// ---------- documents ----------
const DOC_KINDS = [['donation', 'Donation tax receipt'], ['warranty', 'Warranty / proof of purchase'], ['invoice', 'Invoice or bill'], ['tax', 'Tax slip (T4, T5, RRSP…)'], ['receipt', 'Receipt'], ['contract', 'Business contract'], ['other', 'Other']];
const DOC_ICON = { donation: '💝', warranty: '🛡️', invoice: '📄', tax: '🏛️', receipt: '🧾', contract: '📝', other: '📁' };
const docKind = (k) => (DOC_KINDS.find((x) => x[0] === k) || DOC_KINDS[DOC_KINDS.length - 1])[1];
const docsFor = (txId) => (state.data.documents || []).filter((d) => d.tx_id === txId);
const daysUntil = (iso) => Math.round((new Date(iso + 'T00:00:00') - new Date(localDay() + 'T00:00:00')) / 864e5);
function warrantyTag(d) {
  if (d.kind === 'contract') return contractTag(d);
  if (!d.expires) return '';
  const n = daysUntil(d.expires);
  return n < 0 ? `<span class="tag" title="Ended ${fmtDate(d.expires)}">Warranty ended</span>` : `<span class="tag ${n <= 60 ? 'warn' : 'ok'}" title="Until ${fmtDate(d.expires)}">Warranty ${n <= 60 ? `ends in ${n} days` : `until ${fmtDate(d.expires)}`}</span>`;
}
// a contract's status: not started, running (until its end date, or ongoing), ending soon, ended
function contractTag(d) {
  if (d.date && daysUntil(d.date) > 0) return `<span class="tag" title="Starts ${fmtDate(d.date)}">Starts ${fmtDate(d.date)}</span>`;
  if (!d.expires) return '<span class="tag ok" title="No end date">Ongoing</span>';
  const n = daysUntil(d.expires);
  return n < 0 ? `<span class="tag" title="Ended ${fmtDate(d.expires)}">Ended ${fmtDate(d.expires)}</span>` : `<span class="tag ${n <= 60 ? 'warn' : 'ok'}" title="Until ${fmtDate(d.expires)}">${n <= 60 ? `Ends in ${n} day${n === 1 ? '' : 's'}` : `Until ${fmtDate(d.expires)}`}</span>`;
}
const contractsEndingSoon = (all) => all.filter((x) => x.kind === 'contract' && x.expires && daysUntil(x.expires) >= 0 && daysUntil(x.expires) <= 60);
function renderDocuments() {
  const d = state.data, el = $('#tab-documents');
  const all = d.documents || [];
  const F = state.docF || (state.docF = { kind: '', year: '', q: '' });
  const years = [...new Set(all.map((x) => (x.date || x.created_at).slice(0, 4)))].sort().reverse();
  const q = F.q.trim().toLowerCase();
  const shown = all.filter((x) => (!F.kind || x.kind === F.kind) && (!F.year || (x.date || x.created_at).startsWith(F.year))
    && (!q || `${x.title} ${x.vendor} ${x.note} ${x.original_name || ''}`.toLowerCase().includes(q)));
  const soon = all.filter((x) => x.kind !== 'contract' && x.expires && daysUntil(x.expires) >= 0 && daysUntil(x.expires) <= 60);
  const ending = contractsEndingSoon(all);
  const txOf = (id) => d.transactions.find((t) => t.id === id);
  el.innerHTML = `
    <div class="card drop-zone" id="docDrop">
      <div class="section-title"><div><h2>Documents</h2><p>Donation tax receipts, warranties, invoices, tax slips and business contracts in one place. Print an email to PDF, or snap a photo, and drop it here. Link it to the purchase so it's there when you need proof.</p></div>
        <div><input type="file" id="docFile" accept="application/pdf,image/*" multiple hidden><button type="button" class="btn primary" id="docAdd">+ Add documents</button></div></div>
      ${ending.length ? `<p class="notice">📝 ${ending.length === 1 ? 'A contract ends' : `${ending.length} contracts end`} in the next 60 days: ${ending.map((x) => `${esc(x.title)} (${fmtDate(x.expires)})`).join(', ')}.</p>` : ''}
      ${soon.length ? `<p class="notice">🛡️ ${soon.length} warrant${soon.length === 1 ? 'y ends' : 'ies end'} in the next 60 days: ${soon.map((x) => esc(x.title)).join(', ')}.</p>` : ''}
      <div class="form-grid doc-filters">
        <label class="field">Type<select id="dfKind"><option value="">All types</option>${DOC_KINDS.map(([k, l]) => `<option value="${k}" ${F.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="field">Year<select id="dfYear"><option value="">All years</option>${years.map((y) => `<option ${F.year === y ? 'selected' : ''}>${y}</option>`).join('')}</select></label>
        <label class="field wide">Search<input type="search" id="dfQ" value="${esc(F.q)}" placeholder="Title, store, charity, note"></label>
      </div>
      ${shown.length ? `<div class="table-wrap"><table><thead><tr><th class="left">Date</th><th class="left">Document</th><th class="left">From</th><th>Amount</th><th class="left">Purchase</th><th></th></tr></thead><tbody>
        ${shown.map((x) => { const t = x.tx_id && txOf(x.tx_id); return `<tr>
          <td class="left nowrap">${x.date ? fmtDate(x.date) : '<span class="muted">no date</span>'}</td>
          <td class="left wrap">${DOC_ICON[x.kind] || ''} ${x.has_file ? `<a href="/api/documents/${x.id}/file" target="_blank" rel="noopener">${esc(x.title)}</a>` : esc(x.title)} <span class="muted">· ${docKind(x.kind)}${x.entity ? ` · ${esc(entName(x.entity))}` : ''}${x.person ? ` · ${esc(state.users.get(x.person) || '')}` : ''}</span> ${warrantyTag(x)}${x.note ? `<br><span class="muted">${esc(x.note)}</span>` : ''}</td>
          <td class="left">${esc(x.vendor)}</td>
          <td>${x.amount != null ? m2(x.amount) : ''}</td>
          <td class="left">${t ? `<button class="btn small ghost" data-tx="${t.id}">${fmtDate(t.date, { month: 'short', day: 'numeric' })} · ${esc(t.description.slice(0, 24))}</button>` : x.kind === 'contract' ? '' : '<span class="muted">not linked</span>'}</td>
          <td class="nowrap">${x.has_file ? `<a class="btn small ghost" href="/api/documents/${x.id}/file?download=1" aria-label="Download">⬇</a>` : ''} <button class="btn small ghost" data-doc="${x.id}">Edit</button></td></tr>`; }).join('')}
        </tbody></table></div>` : `<p class="muted">${all.length ? 'Nothing matches.' : `No documents yet. ${matchMedia('(pointer: coarse)').matches ? 'Use "+ Add documents" to choose files.' : 'Drag PDFs or photos onto this box, or use "+ Add documents".'}`}</p>`}
    </div>`;
  const rerender = (k, v) => { F[k] = v; renderDocuments(); };
  $('#dfKind').onchange = (e) => rerender('kind', e.target.value);
  $('#dfYear').onchange = (e) => rerender('year', e.target.value);
  $('#dfQ').oninput = debounce((e) => { F.q = e.target.value; renderDocuments(); const i = $('#dfQ'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 250);
  $('#docAdd').onclick = () => $('#docFile').click();
  $('#docFile').onchange = (e) => queueDocs([...e.target.files]);
  $$('[data-doc]', el).forEach((b) => (b.onclick = () => openDoc(+b.dataset.doc)));
  $$('[data-tx]', el).forEach((b) => (b.onclick = () => openTx(+b.dataset.tx)));
  const zone = $('#docDrop');
  zone.ondragover = (e) => { e.preventDefault(); zone.classList.add('dragging'); };
  zone.ondragleave = () => zone.classList.remove('dragging');
  zone.ondrop = (e) => { e.preventDefault(); zone.classList.remove('dragging'); queueDocs([...e.dataTransfer.files]); };
}
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
// several files: ask for each one's details in turn
function queueDocs(files) {
  const ok = files.filter((f) => /pdf|image/.test(f.type) || /\.(pdf|jpe?g|png|heic)$/i.test(f.name));
  if (ok.length < files.length) toast('Only PDFs and photos can be added.');
  const next = () => { const f = ok.shift(); if (f) openDoc(null, { file: f, kind: state.docF?.kind || '' }, next); };
  next();
}
// purchases that might match a document (same amount, or close in date)
function txCandidates(amount, date, cur) {
  const exp = state.data.transactions.filter((t) => t.kind === 'expense');
  const near = (t) => (date ? Math.abs(new Date(t.date) - new Date(date)) / 864e5 : 0);
  let c = amount ? exp.filter((t) => Math.abs(t.amount - amount) < 0.015) : [];
  if (date) c = c.length ? c.sort((a, b) => near(a) - near(b)) : exp.filter((t) => near(t) <= 7).sort((a, b) => near(a) - near(b));
  if (!amount && !date) c = exp.slice(0, 40);
  const list = c.slice(0, 25);
  if (cur && !list.some((t) => t.id === cur)) { const t = state.data.transactions.find((x) => x.id === cur); if (t) list.unshift(t); }
  return list;
}
function openDoc(id, preset = {}, after) {
  const x = id ? state.data.documents.find((d) => d.id === id) : { kind: preset.kind || '', title: preset.file ? preset.file.name.replace(/\.[a-z0-9]+$/i, '') : '', vendor: preset.vendor || '', date: preset.date || '', amount: preset.amount ?? '', expires: '', note: '', tx_id: preset.tx_id ?? null, entity: preset.entity ?? null };
  const f = $('#docForm');
  const txOpts = (amount, date, cur) => `<option value="">Not linked</option>${txCandidates(amount, date, cur).map((t) => `<option value="${t.id}" ${t.id === cur ? 'selected' : ''}>${fmtDate(t.date)} · ${esc(t.description.slice(0, 40))} · ${m2(t.amount)}</option>`).join('')}`;
  f.innerHTML = `
    <h2>${id ? 'Edit document' : 'Add document'}</h2>
    ${preset.file ? `<p class="meta">📎 ${esc(preset.file.name)} · ${(preset.file.size / 1024 / 1024).toFixed(1)} MB</p>` : !id ? `<label class="field">File<input type="file" name="file" accept="application/pdf,image/*" required></label>` : ''}
    <div class="form-grid">
      <label class="field">Type<select name="kind" required>${!x.kind ? '<option value="">Choose…</option>' : ''}${DOC_KINDS.map(([k, l]) => `<option value="${k}" ${x.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field wide">Title<input type="text" name="title" value="${esc(x.title)}" placeholder="e.g. Dell monitor, 2026 church receipt"></label>
      <label class="field">From<input type="text" name="vendor" value="${esc(x.vendor)}" placeholder="Store, charity or employer"></label>
      <label class="field">Date<input type="date" name="date" value="${x.date || ''}"><small class="contract-only">When the contract starts</small></label>
      ${(state.data.entities || []).length ? `<label class="field contract-only">Business<select name="entity"><option value="">None</option>${state.data.entities.map((e) => `<option value="${e.id}" ${x.entity === e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></label>` : ''}
      <label class="field contract-only">Ends<input type="date" name="ends" value="${x.kind === 'contract' ? x.expires || '' : ''}"><small>Leave empty if it has no end date</small></label>
      <label class="field">Amount<input type="number" step="0.01" name="amount" value="${x.amount ?? ''}" placeholder="Optional"><small class="donation-only">The eligible amount on the official receipt</small></label>
      <label class="field warranty-only">Warranty until<input type="date" name="expires" value="${x.expires || ''}"></label>
      <label class="field wide not-contract">Purchase it's for<select name="tx_id">${txOpts(x.amount, x.date, x.tx_id)}</select><small>Matches by amount first, then by date</small></label>
      ${state.data.users.length > 1 ? `<label class="field">Whose<select name="person">${userOpts(x.person ?? (x.kind === 'donation' || x.kind === 'tax' ? null : null), 'Shared')}</select><small>Who claims it, e.g. the name on a donation receipt</small></label>` : ''}
      <label class="field wide">Note<input type="text" name="note" value="${esc(x.note)}" placeholder="Serial number, order number, what it covers"></label>
    </div>
    <div class="dialog-actions">
      ${id ? '<button type="button" class="btn danger" id="docDelete">Delete</button>' : ''}
      <span style="flex:1"></span>
      <button type="button" class="btn" id="docCancel">${after ? 'Skip' : 'Cancel'}</button>
      <button type="submit" class="btn primary">${id ? 'Save' : 'Upload'}</button>
    </div>`;
  const kind = $('[name=kind]', f);
  const showKind = () => { $$('.warranty-only', f).forEach((e) => (e.hidden = kind.value !== 'warranty')); $$('.contract-only', f).forEach((e) => (e.hidden = kind.value !== 'contract')); $$('.not-contract', f).forEach((e) => (e.hidden = kind.value === 'contract')); $$('.donation-only', f).forEach((e) => (e.hidden = kind.value !== 'donation')); };
  kind.onchange = showKind; showKind();
  const refreshTx = () => { const s = $('[name=tx_id]', f); const cur = +s.value || null; s.innerHTML = txOpts(+$('[name=amount]', f).value || null, $('[name=date]', f).value, cur); };
  $('[name=amount]', f).onchange = refreshTx; $('[name=date]', f).onchange = refreshTx;
  const close = () => { $('#docDialog').close(); if (after) after(); };
  $('#docCancel').onclick = close;
  if ($('#docDelete')) $('#docDelete').onclick = () => confirm('Delete this document and its file?') && act(async () => { await api(`/api/documents/${id}`, { method: 'DELETE' }); $('#docDialog').close(); await reload(); }, 'Deleted');
  f.onsubmit = (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    const meta = { person: v.person ? +v.person : null, kind: v.kind, title: v.title, vendor: v.vendor, date: v.date, amount: v.amount, expires: v.kind === 'warranty' ? v.expires : v.kind === 'contract' ? v.ends : '', note: v.note, tx_id: v.kind === 'contract' ? null : v.tx_id || null, entity: v.kind === 'contract' && v.entity ? +v.entity : null };
    const file = preset.file || (v.file && v.file.size ? v.file : null);
    act(async () => {
      if (id) await patch(`/api/documents/${id}`, meta);
      else await api('/api/documents', { method: 'POST', body: file, headers: { 'X-Meta': encodeURIComponent(JSON.stringify({ ...meta, original_name: file?.name })) } });
      $('#docDialog').close(); await reload(); if (after) after();
    }, id ? 'Saved' : 'Uploaded');
  };
  openDialog($('#docDialog'));
}

// ---------- business ----------
const shareWhen = (s) => (s.from_date && s.to_date ? `${fmtDate(s.from_date)} to ${fmtDate(s.to_date)}` : s.from_date ? `From ${fmtDate(s.from_date)}` : s.to_date ? `Until ${fmtDate(s.to_date)}` : 'Always');
// the business's contracts, newest first, with where each one stands
function contractsCard(entity) {
  const cs = (state.data.documents || []).filter((x) => x.kind === 'contract' && (entity == null || x.entity === entity))
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return `<div class="card no-print-controls" id="bzContracts">
      <div class="section-title"><div><h2>Contracts</h2><p>Your agreements with clients, with when each one starts and ends. The Documents tab warns you 60 days before one ends.</p></div>
        <div><button type="button" class="btn" id="bzAddContract">+ Add a contract</button></div></div>
      ${cs.length ? `<div class="table-wrap"><table><thead><tr><th class="left">Contract</th><th class="left">With</th>${entity == null ? '<th class="left">Business</th>' : ''}<th class="left">Starts</th><th class="left">Status</th><th class="left">Key terms</th><th></th></tr></thead><tbody>
        ${cs.map((x) => `<tr><td class="left wrap">${x.has_file ? `<a href="/api/documents/${x.id}/file" target="_blank" rel="noopener">${esc(x.title)}</a>` : esc(x.title)}</td><td class="left">${esc(x.vendor)}</td>${entity == null ? `<td class="left">${esc(entName(x.entity)) || '<span class="muted">none</span>'}</td>` : ''}<td class="left nowrap">${x.date ? fmtDate(x.date) : ''}</td><td class="left nowrap">${contractTag(x)}</td><td class="left wrap muted">${esc(x.note)}</td><td><button class="btn small ghost" data-doc="${x.id}">Edit</button></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">No contracts yet.</p>'}
    </div>`;
}
// equipment entered directly: things bought before they were tracked here, and the first year each is claimed
const claimDefault = () => { const n = new Date(); return n.getMonth() < 4 ? n.getFullYear() - 1 : n.getFullYear(); };
function equipmentCard(entity) {
  const d = state.data, ents = d.entities || [];
  const list = (d.assets || []).filter((a) => entity == null || a.entity === entity);
  const ed = (d.assets || []).find((a) => a.id === state.assetEdit) || null;
  const docs = (d.documents || []).filter((x) => x.kind !== 'contract').sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const docName = (id) => docs.find((x) => x.id === id);
  const claimed = (a) => a.claim_from || +a.date.slice(0, 4);
  return `<div class="card no-print-controls" id="bzEquip">
      <div class="section-title"><div><h2>Equipment list</h2><p>Business equipment that isn't a transaction here: things bought before you tracked them in this app, paid in cash, or brought into the business later. Each one is written off over the years in the tax summary below, starting in its first claimed year.</p></div></div>
      ${list.length ? `<div class="table-wrap"><table><thead><tr><th class="left">Item</th>${entity == null && ents.length > 1 ? '<th class="left">Business</th>' : ''}<th class="left">Bought</th><th>Cost</th><th>Business %</th><th class="left">Class</th><th class="left">First claimed</th><th class="left">Receipt</th><th></th></tr></thead><tbody>
        ${list.map((a) => { const doc = a.doc_id ? docName(a.doc_id) : null; return `<tr><td class="left wrap">${esc(a.name)}${a.note ? `<div class="muted">${esc(a.note)}</div>` : ''}</td>${entity == null && ents.length > 1 ? `<td class="left">${esc(entName(a.entity)) || '<span class="muted">none</span>'}</td>` : ''}<td class="left nowrap">${fmtDate(a.date)}</td><td>${m2(a.cost)}</td><td>${a.pct}%</td><td class="left" title="${esc(a.cls === 'plan' ? 'Claimed as an expense over the months it covers' : classLabel(a.cls))}">${a.cls === 'plan' ? `Service plan, ${a.months} months` : `Class ${esc(a.cls)}`}</td><td class="left">${claimed(a)}</td><td class="left">${doc ? (doc.has_file ? `<a href="/api/documents/${doc.id}/file" target="_blank" rel="noopener">${esc(doc.title)}</a>` : esc(doc.title)) : '<span class="muted">none</span>'}</td><td class="nowrap"><button class="btn small ghost" data-asedit="${a.id}">Edit</button><button class="btn small ghost" data-asdel="${a.id}" aria-label="Remove">×</button></td></tr>`; }).join('')}
        <tr class="total"><td class="left">Total</td>${entity == null && ents.length > 1 ? '<td></td>' : ''}<td></td><td>${m2(list.reduce((s, a) => s + a.cost, 0))}</td><td colspan="5"></td></tr>
        </tbody></table></div>` : '<p class="muted">Nothing on the list yet.</p>'}
      <h3 style="margin-top:12px">${ed ? `Edit: ${esc(ed.name)}` : 'Add equipment'}</h3>
      <div class="form-grid asset-form">
        <label class="field">What it is<input id="asName" value="${esc(ed?.name || '')}" placeholder="e.g. Office chair (used)"></label>
        ${ents.length > 1 ? `<label class="field">Business<select id="asEnt">${ents.map((e) => `<option value="${e.id}" ${(ed ? ed.entity : entity ?? ents[0].id) === e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></label>` : ''}
        <label class="field">Bought on<input type="date" id="asDate" value="${ed?.date || ''}"></label>
        <label class="field">Cost (with tax)<input type="number" id="asCost" min="0" step="0.01" value="${ed?.cost ?? ''}"></label>
        <label class="field">Business %<input type="number" id="asPct" min="1" max="100" step="1" value="${ed?.pct ?? 100}"></label>
        <label class="field">${isUS() ? 'Kind' : 'CCA class'}<select id="asCls">${CCA_CLASSES.map(([c, l]) => `<option value="${c}" ${(ed?.cls || '8') === c ? 'selected' : ''}>${isUS() ? esc(plainClass(l)) : `Class ${c}: ${esc(l)}`}</option>`).join('')}<option value="plan" ${ed?.cls === 'plan' ? 'selected' : ''}>Service plan or extended warranty (claimed over the months it covers)</option></select></label>
        <label class="field" id="asMonthsF" ${ed?.cls === 'plan' ? '' : 'hidden'}>Months covered<input type="number" id="asMonths" min="1" max="120" step="1" value="${ed?.months ?? 36}"></label>
        <label class="field" ${isUS() ? 'hidden' : ''}>GST paid<input type="number" id="asGst" min="0" step="0.01" value="${ed?.gst ?? ''}" placeholder="from the receipt"></label>
        <label class="field" ${isUS() ? 'hidden' : ''}>Value when GST registration started<input type="number" id="asRegValue" min="0" step="0.01" value="${ed?.reg_value ?? ''}" placeholder="only if owned before"></label>
        <label class="field">First year claimed<input type="number" id="asFrom" min="1990" max="2100" step="1" value="${ed ? claimed(ed) : claimDefault()}"></label>
        <label class="field">Receipt on file<select id="asDoc"><option value="">None</option>${docs.map((x) => `<option value="${x.id}" ${ed?.doc_id === x.id ? 'selected' : ''}>${esc(x.title)}${x.date ? ` (${fmtDate(x.date)})` : ''}</option>`).join('')}</select></label>
        <label class="field">Note<input id="asNote" value="${esc(ed?.note || '')}" placeholder="optional"></label>
        <p><button type="button" class="btn primary" id="asSave">${ed ? 'Save' : 'Add to the list'}</button>${ed ? ' <button type="button" class="btn ghost" id="asCancel">Cancel</button>' : ''}</p>
      </div>
      <p class="meta">${isUS() ? '"First year claimed" is the tax year you start using it for the business. In the US, equipment bought after January 19, 2025 can be written off in full that year (100% bonus depreciation, Form 4562). Cars have yearly limits; ask your tax preparer before claiming a vehicle in full.' : '"First year claimed" is the first tax year you write it off. If you didn\'t claim it on earlier returns, set it to the year you start (it then counts at its full cost from that year). If it\'s the year you bought it, the normal first-year rule applies.'} A service plan isn't equipment: each year gets the share of its cost for the months it covers that year, as an ordinary expense.</p>
    </div>`;
}
function bindEquipment(entity) {
  const d = state.data;
  $$('[data-asedit]').forEach((b) => (b.onclick = () => { state.assetEdit = +b.dataset.asedit; renderBusiness(); $('#asName')?.focus(); }));
  $$('[data-asdel]').forEach((b) => (b.onclick = () => confirm('Remove this from the equipment list?') && act(async () => { await api(`/api/assets/${b.dataset.asdel}`, { method: 'DELETE' }); if (state.assetEdit === +b.dataset.asdel) state.assetEdit = null; await reload(); }, 'Removed')));
  if ($('#asCancel')) $('#asCancel').onclick = () => { state.assetEdit = null; renderBusiness(); };
  $('#asCls').onchange = () => { $('#asMonthsF').hidden = $('#asCls').value !== 'plan'; };
  $('#asSave').onclick = () => {
    const body = { name: $('#asName').value, date: $('#asDate').value, cost: $('#asCost').value, pct: $('#asPct').value, cls: $('#asCls').value, months: $('#asCls').value === 'plan' ? +$('#asMonths').value : null, gst: $('#asGst').value, reg_value: $('#asRegValue').value,
      claim_from: $('#asFrom').value ? +$('#asFrom').value : null, doc_id: $('#asDoc').value ? +$('#asDoc').value : null, note: $('#asNote').value,
      entity: $('#asEnt') ? +$('#asEnt').value : entity ?? (d.entities || [])[0]?.id ?? null };
    const id = state.assetEdit;
    act(async () => { if (id) await patch(`/api/assets/${id}`, body); else await post('/api/assets', body); state.assetEdit = null; await reload(); }, id ? 'Saved' : 'Added');
  };
}
// GST/HST: the registration, and the year's return with the credit on each business cost
function gstCard(filer, year) {
  const d = state.data, gst = d.settings?.gst || {}, reg = gstReg(gst, filer.id);
  const R = reg ? gstReturn({ transactions: d.transactions, receipts: d.receipts, categories: d.categories, entities: d.entities || [], shares: d.shares || [], assets: d.assets || [], person: filer.id, year, gst }) : null;
  const ruleTag = (i) => `<span class="${i.rule === 'missing' || i.rule === 'needs value' ? 'neg' : 'muted'}">${esc(ITC_RULES[i.rule] || i.rule)}</span>`;
  const open = (i) => (i.txId ? `<a href="#" data-opentx="${i.txId}">${esc(i.vendor)}</a>` : esc(i.vendor));
  const line = (n, l, v, b) => `<tr${b ? ' class="total"' : ''}><td class="left">Line ${n} · ${l}</td><td>${v}</td></tr>`;
  return `<div class="card no-print-controls" id="bzGst">
      <div class="section-title"><div><h2>GST/HST · ${esc(filer.display_name)}</h2><p>GST registration covers the person, so every business they own is on one return. You have to register once sales pass $30,000 over four calendar quarters in a row (zero-rated sales count); registration starts after the end of the month following that quarter.</p></div></div>
      <div class="form-grid asset-form">
        <label class="field">Registered from<input type="date" id="gstFrom" value="${reg?.from || ''}"></label>
        <label class="check"><input type="checkbox" id="gstZero" ${reg?.zeroRated ? 'checked' : ''}> My sales are zero-rated (for example, services to a business outside Canada), so I charge 0%</label>
        <p><button type="button" class="btn" id="gstSave">Save</button></p>
      </div>
      ${!reg ? '<p class="meta">Not registered. Enter the date your registration starts to see your returns and the GST you get back.</p>' : !R ? `<p class="meta">Registration starts ${fmtDate(reg.from)}, after ${year}.</p>` : `
      <h3 style="margin-top:12px">Return for ${fmtDate(R.from)} to ${fmtDate(R.to)} (GST34, filed once a year)</h3>
      <div class="grid-2"><div>
        <table><tbody>
          ${line(101, 'Sales and other revenue', m2(R.l101))}
          ${line(103, 'GST/HST collected', m2(R.l103))}
          ${line(105, 'Total GST/HST and adjustments', m2(R.l105))}
          ${line(106, 'Input tax credits (GST you paid on business costs)', m2(R.l106))}
          ${line(108, 'Total input tax credits', m2(R.l108))}
          ${line(109, 'Net tax', m2(R.l109), true)}
          ${R.refund ? line(114, 'Refund claimed', `<b>${m2(R.refund)}</b>`, true) : R.owing ? line(115, 'Amount to pay', `<b>${m2(R.owing)}</b>`, true) : ''}
        </tbody></table>
        <p class="meta">File by ${fmtDate(R.fileBy)}${R.owing ? `; pay by ${fmtDate(R.payBy)}` : ''}. Online through CRA My Business Account (GST/HST NETFILE).</p>
      </div><div>
        ${R.salesFrom === 'tracked' ? `<p class="meta">Line 101 is the business income tracked here from ${fmtDate(R.from)}.</p>` : `
        <label class="field">Sales from ${fmtDate(R.from)} to ${fmtDate(R.to)} (not tracked here)<input type="number" id="gstSales" min="0" step="0.01" value="${reg.sales?.[year] ?? ''}"></label>
        <p><button type="button" class="btn small" id="gstSalesSave">Save sales</button></p>`}
        ${R.missing.length ? `<p class="notice">${R.missing.length} business cost${R.missing.length === 1 ? ' needs' : 's need'} the GST paid (or the value on the start date) before the credits are complete.</p>` : ''}
        <p class="meta">GST you get back isn't also an expense: costs after the start date count without it in the tax summary.</p>
      </div></div>
      ${R.items.length ? `<div class="table-wrap"><table><thead><tr><th class="left">Date</th><th class="left">Bought from</th><th class="left">What</th><th>GST paid</th><th>Business %</th><th>Credit</th><th class="left">Why</th></tr></thead><tbody>
        ${R.items.map((i) => `<tr><td class="left nowrap">${fmtDate(i.date)}</td><td class="left">${open(i)}</td><td class="left wrap">${esc(i.what)}${i.onHand ? ' <span class="muted">(owned on the start date)</span>' : ''}</td><td>${i.gst == null ? '<span class="neg">?</span>' : m2(i.gst)}</td><td>${i.pct}%</td><td>${m2(i.itc)}</td><td class="left wrap">${ruleTag(i)}</td></tr>`).join('')}
        <tr class="total"><td class="left" colspan="5">Line 106 · input tax credits</td><td>${m2(R.l106)}</td><td></td></tr>
      </tbody></table></div>` : ''}
      <p class="meta">Enter the GST on each cost from its receipt: open the purchase and fill in "GST/HST paid" (0 if there was none you can claim, such as a cost billed to someone else or charged by a foreign online service). For the equipment list, edit the item.</p>`}
    </div>`;
}
function bindGst(filer, year) {
  const el = $('#bzGst');
  if (!el) return;
  $('#gstSave').onclick = () => act(async () => { await post('/api/settings', { gst: { person: filer.id, from: $('#gstFrom').value || null, zeroRated: $('#gstZero').checked } }); await reload(); }, 'Saved');
  if ($('#gstSalesSave')) $('#gstSalesSave').onclick = () => act(async () => { await post('/api/settings', { gst: { person: filer.id, sales: { [year]: $('#gstSales').value } } }); await reload(); }, 'Saved');
  $$('[data-opentx]', el).forEach((a) => (a.onclick = (e) => { e.preventDefault(); openTx(+a.dataset.opentx); }));
}
// personal tax items: things on your return that aren't part of the business statement
// what each US personal item is, under the form
const US_HINTS = {
  sep: 'Contributions for this year to a SEP-IRA, or the employer part of a solo 401(k). They come off income for both income tax and the QBI deduction. A SEP can be up to 20% of net self-employment earnings; it can be made until the filing deadline.',
  ira: 'Traditional IRA contributions for this year (up to $7,500, more at 50 and over). If you or your spouse has a retirement plan at work, how much is deductible depends on income: check before counting it all.',
  hsa: 'Your own HSA contributions (not through a paycheck) with a high-deductible health plan: up to $4,400 for yourself or $8,750 for family in 2026.',
  health_ins: 'Medical, dental and long-term care premiums you paid for yourself and your family, when nobody\'s employer plan could cover you. Deducted on Form 7206, no more than the business profit.',
  us_wages: 'Box 1 of the W-2 from a job (yours, or your spouse\'s on a joint return). For this year, enter what you expect for the whole year. Wages use up the Social Security limit first, so they lower the self-employment tax at high incomes.',
  us_withheld: 'Federal income tax withheld (W-2 box 2) plus state income tax withheld (box 17). For this year, what you expect for the whole year. It counts toward what you owe and the estimated payments.',
  us_instalment: 'Estimated tax payments toward this year, to the IRS (Direct Pay, EFTPS) or your state. The payment due Jan 15 belongs to the year before.',
  residence: 'Add one for the state you lived in before the move (any date on or before Jan 1) and one for the day you moved. The estimate splits business income between the states.',
  us_tax_owing: 'Last year\'s "total tax" from your Form 1040. Separate returns last year: one item each. A joint return last year: enter it once, and tick "(that year) was a joint return too" in Settings. Paying at least that much this year (110% when last year\'s AGI was over $150,000) through withholding and estimated payments avoids a penalty. Leave the date blank.',
  us_agi: 'Last year\'s adjusted gross income from your Form 1040 (one each if you filed separately; once for a joint return). It decides whether paying 100% or 110% of last year\'s tax is enough to avoid a penalty.',
  us_interest: 'Taxable interest from banks and bonds (1099-INT box 1). For this year, what you expect for the whole year. Interest from municipal bonds isn\'t taxed federally: leave it out.',
  us_dividends: 'Total ordinary dividends (1099-DIV box 1a). Add the qualified part as well, as its own item, so it gets the lower rate.',
  us_qualified: 'The qualified part of your dividends (1099-DIV box 1b). It\'s already inside the box 1a total; this item only tells the estimate which part gets the 0%, 15% or 20% rate.',
  us_gain_long: 'Gains on stocks, funds or property held more than a year, less what you paid (1099-B). A loss is a negative amount. Long-term gains get the 0%, 15% or 20% rate. Your main home: up to $250,000 of gain ($500,000 joint) is usually tax free, so leave that out.',
  us_gain_short: 'Gains on things held a year or less, taxed like ordinary income. A loss is a negative amount. Net losses come off other income up to $3,000 a year.',
  us_other_income: 'Other taxable income: unemployment (1099-G), rental profit, prizes, a taxable part of Social Security. Use a negative amount for a rental loss you can deduct.',
  us_mortgage: 'Mortgage interest on your main home or a second home (Form 1098 box 1), on up to $750,000 of loans. Include mortgage insurance premiums (box 5): deductible again from 2026, though less above $100,000 of income. Only helps if your itemized deductions add up to more than the standard deduction; the estimate picks whichever is larger.',
  us_property_tax: 'Property tax on your home. With your state and local income tax it\'s capped at $40,400 ($20,200 married filing separately), less at very high incomes. The state income tax part is worked out for you.',
  us_medical: 'Medical, dental and vision costs you paid that insurance didn\'t: only the part over 7.5% of your income counts, and only when you itemize. Self-employed health insurance premiums go under their own item instead.',
  us_charity: 'Gifts to charity that aren\'t saved as donation receipts in Documents (those are counted already). Without itemizing, up to $1,000 ($2,000 joint) of cash gifts comes off; when itemizing, gifts over 0.5% of income count.',
  us_childcare: 'Daycare, before and after school care or day camp for children under 13 (or a dependent who can\'t care for themself), paid so you could work. Up to $3,000 for one child, $6,000 for two or more. Money from a dependent care FSA at work doesn\'t count.',
  us_aotc: 'Tuition, fees and course materials for one student in their first four years of college (Form 1098-T), you or a dependent. Add one item per student: each can get up to $2,500, and 40% of it is paid even if you owe no tax.',
  us_llc: 'Tuition for anything else: graduate school, or courses to improve job skills (Form 1098-T). 20% of up to $10,000 a return. Doesn\'t apply to a student already counted for the first-four-years credit.',
};
function personalCard(filer, year) {
  const d = state.data, items = (d.taxItems || []).filter((i) => i.person == null || i.person === filer.id);
  const list = items.filter((i) => (i.kind === 'residence' ? i.date <= `${year}-12-31` : i.year === year)).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const ed = items.find((i) => i.id === state.taxEdit) || null;
  const kind = state.taxKind || ed?.kind || (isUS() ? 'sep' : 'fhsa');
  const tx = new Map(d.transactions.map((t) => [t.id, t]));
  const yearTx = d.transactions.filter((t) => t.kind === 'expense' && t.date.startsWith(String(year))).sort((a, b) => b.date.localeCompare(a.date));
  const docs = (d.documents || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const us = isUS(), KINDS0 = us ? TAX_ITEM_KINDS_US : TAX_ITEM_KINDS;
  // an item from the other country's list keeps its kind when edited (it isn't silently turned into the first option)
  const KINDS = ed && !KINDS0.some(([k]) => k === ed.kind) ? [...KINDS0, [ed.kind, taxKindLabel(ed.kind, !us)]] : KINDS0;
  const val = (i) => (i.kind === 'residence' ? `${regionName(i.province)}` : m2(i.amount ?? tx.get(i.tx_id)?.amount ?? 0));
  const detail = (i) => [i.kind === 'moving_vehicle' && i.km ? `${i.km} km × $${i.rate}/km` : '', i.tx_id && tx.get(i.tx_id) ? `from ${esc(tx.get(i.tx_id).description)}` : '', esc(i.note)].filter(Boolean).join(' · ');
  const doc = (id) => docs.find((x) => x.id === id);
  return `<div class="card no-print-controls" id="bzPersonal">
      <div class="section-title"><div><h2>Personal tax items · ${esc(filer.display_name)} · ${year}</h2><p>${us ? 'Things that go on your return but not on Schedule C: retirement and HSA contributions, health insurance you pay for yourself, wages and tax withheld from a job, estimated tax you paid, and the date you moved to a new state. They feed the estimate and the filing checklist below.' : 'Things that go on your return but not on the business statement: FHSA and RRSP contributions, moving costs, tax instalments you paid, and the date you moved to a new province. They feed the filing checklist below.'}</p></div></div>
      ${list.length ? `<div class="table-wrap"><table><thead><tr><th class="left">Date</th><th class="left">What</th><th>Amount</th><th class="left">Details</th><th class="left">Proof</th><th></th></tr></thead><tbody>
        ${list.map((i) => { const x = i.doc_id ? doc(i.doc_id) : null; return `<tr><td class="left nowrap">${i.date ? fmtDate(i.date) : ''}</td><td class="left">${esc(taxKindLabel(i.kind, us))}</td><td>${val(i)}</td><td class="left wrap muted">${detail(i)}</td><td class="left">${x ? (x.has_file ? `<a href="/api/documents/${x.id}/file" target="_blank" rel="noopener">${esc(x.title)}</a>` : esc(x.title)) : '<span class="muted">none</span>'}</td><td class="nowrap"><button class="btn small ghost" data-txedit="${i.id}">Edit</button><button class="btn small ghost" data-txdel="${i.id}" aria-label="Remove">×</button></td></tr>`; }).join('')}
        </tbody></table></div>` : '<p class="muted">Nothing added for this year yet.</p>'}
      <h3 style="margin-top:12px">${ed ? 'Edit item' : 'Add an item'}</h3>
      <div class="form-grid asset-form">
        <label class="field">What it is<select id="tiKind">${KINDS.map(([k, l]) => `<option value="${k}" ${k === kind ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label class="field">Date<input type="date" id="tiDate" value="${ed?.date || ''}"></label>
        ${kind === 'residence' ? `<label class="field">${us ? 'State' : 'Province'}<select id="tiProv">${(() => { const cur = ed?.province || state.data.users.find((u) => u.id === filer.id)?.province || (us ? '' : 'BC'); const R = regions(); return `${R[cur] ? '' : `<option value="" selected>${us ? 'Pick a state' : 'Pick a province'}</option>`}${Object.entries(R).map(([p, n]) => `<option value="${p}" ${cur === p ? 'selected' : ''}>${n}</option>`).join('')}`; })()}</select></label>`
          : kind === 'moving_vehicle' ? `<label class="field">Distance (km)<input type="number" id="tiKm" min="0" step="1" value="${ed?.km ?? ''}"></label><label class="field">CRA rate per km<input type="number" id="tiRate" min="0" step="0.005" value="${ed?.rate ?? ''}" placeholder="from canada.ca"></label>`
          : `<label class="field">Amount<input type="number" id="tiAmt" ${US_SIGNED_KINDS.includes(kind) ? '' : 'min="0"'} step="0.01" value="${ed?.tx_id && !ed.amount ? '' : ed?.amount ?? ''}" placeholder="or pick a transaction"></label>
             <label class="field">Or from a transaction<select id="tiTx"><option value="">None</option>${yearTx.map((t) => `<option value="${t.id}" ${ed?.tx_id === t.id ? 'selected' : ''}>${fmtDate(t.date, { month: 'short', day: 'numeric' })} · ${esc(t.description.slice(0, 40))} · ${m2(t.amount)}</option>`).join('')}</select></label>`}
        <label class="field">Proof on file<select id="tiDoc"><option value="">None</option>${docs.map((x) => `<option value="${x.id}" ${ed?.doc_id === x.id ? 'selected' : ''}>${esc(x.title)}${x.date ? ` (${fmtDate(x.date)})` : ''}</option>`).join('')}</select></label>
        <label class="field">Note<input id="tiNote" value="${esc(ed?.note || '')}" placeholder="optional"></label>
        <p><button type="button" class="btn primary" id="tiSave">${ed ? 'Save' : 'Add'}</button>${ed ? ' <button type="button" class="btn ghost" id="tiCancel">Cancel</button>' : ''}</p>
      </div>
      <p class="meta">${us ? US_HINTS[kind] || '' : kind === 'moving_vehicle' ? 'Driving your own vehicle: the CRA publishes a cents-per-km rate for each province every year (search "moving expenses kilometre rates"); use the rate for the province the drive started in. That rate covers your own car\'s gas, so don\'t also add that gas.'
        : kind === 'residence' ? 'Add one for the province you lived in before the move (any date on or before Jan 1) and one for the day you moved. The checklist uses them to split business income between provinces.'
        : kind.startsWith('moving_') ? 'Moving costs count when you moved at least 40 km closer to where you work (for you, the home office). They can only be deducted from income earned at the new home.'
        : kind === 'instalment' ? 'Payments you sent the CRA toward this year\'s tax. They come off what you owe, and the instalment reminders count them.'
        : kind === 'tax_owing' ? 'From the notice of assessment for this tax year: "Total payable" (line 43500) minus "Total income tax deducted" (line 43700). Leave the date blank. The instalment reminders use the last two years to work out what the CRA expects.' : 'Contributions made by Dec 31 count for this year. Keep the confirmation; the bank also sends a tax slip.'}</p>
    </div>`;
}
function bindPersonal(filer, year) {
  $$('[data-txedit]').forEach((b) => (b.onclick = () => { state.taxEdit = +b.dataset.txedit; state.taxKind = null; renderBusiness(); }));
  $$('[data-txdel]').forEach((b) => (b.onclick = () => confirm('Remove this item?') && act(async () => { await api(`/api/tax-items/${b.dataset.txdel}`, { method: 'DELETE' }); if (state.taxEdit === +b.dataset.txdel) state.taxEdit = null; await reload(); }, 'Removed')));
  $('#tiKind').onchange = (e) => { state.taxKind = e.target.value; renderBusiness(); };
  if ($('#tiCancel')) $('#tiCancel').onclick = () => { state.taxEdit = null; state.taxKind = null; renderBusiness(); };
  $('#tiSave').onclick = () => {
    const v = (id) => ($(id) ? $(id).value : '');
    const date = v('#tiDate'), kind = $('#tiKind').value;
    // the tax year is the one being viewed (an RRSP or FHSA payment in Jan to Mar can count for the year before);
    // only a move belongs to the year of its date
    const body = { person: filer.id, kind, date: date || null, year: kind === 'residence' && date ? +date.slice(0, 4) : year, amount: v('#tiAmt') || null,
      km: v('#tiKm') || null, rate: v('#tiRate') || null, province: v('#tiProv') || null, tx_id: v('#tiTx') ? +v('#tiTx') : null, doc_id: v('#tiDoc') ? +v('#tiDoc') : null, note: v('#tiNote') };
    const id = state.taxEdit;
    act(async () => { if (id) await patch(`/api/tax-items/${id}`, body); else await post('/api/tax-items', body); state.taxEdit = null; state.taxKind = null; await reload(); }, id ? 'Saved' : 'Added');
  };
}
// the next tax instalment, shown with this year's estimate
function instalmentNote(filer, year) {
  const today = localDay();
  if (year !== +today.slice(0, 4)) return '';
  const x = upcomingInstalments(state.data, { person: filer.id, today, count: 1 })[0];
  if (!x) return '';
  const up = (n) => m0(Math.ceil(n)), more = x.share - x.minimum >= 1;
  const what = x.minimum >= 1
    ? `pay at least <b>${up(x.minimum)}</b> to avoid interest${more ? `. About <b>${up(x.share)}</b> keeps the next April bill small` : ''}`
    : `you've paid enough to avoid interest. About <b>${up(x.share)}</b> more keeps the next April bill small`;
  return `<h3>Next tax instalment</h3>
        <p><b>${fmtDate(x.due)}</b>, toward ${x.year}: ${what}.</p>
        <p class="meta">The phone and desktop apps remind you a week before. Add each payment above as "Tax instalment paid to the CRA" so the amounts stay right. To avoid interest the app follows the CRA's rule (the smallest of its three ways of counting), using last year's tax from "Net tax owing" items or the app's own estimate.</p>`;
}
// estimated tax for the year, from the business numbers and personal items
function taxCard(filer, year) {
  const p = taxPlans(year).find((x) => x.person === filer.id);
  if (!p) return '';
  if (p.country === 'US') return usTaxCard(filer, year, p);
  const E = p.estimate, row = (l, v, hint = '', cls = '') => `<tr class="${cls}"><td class="left" style="white-space:normal">${l}${hint ? `<div class="muted">${hint}</div>` : ''}</td><td class="nowrap">${v}</td></tr>`;
  const D = E.deductions;
  return `<div class="card no-print-controls" id="bzTax">
      <div class="section-title"><div><h2>Estimated tax · ${esc(filer.display_name)} · ${year}</h2><p>No tax comes off business income when it's paid, so this is what to set aside for the April bill. An estimate to plan with, using ${E.rates.year} rates${E.rates.exact ? '' : ` (${year} rates aren't in the app yet)`}.</p></div></div>
      <div class="grid-2"><div>
      <div class="table-wrap"><table><tbody>
        ${row(`Net business income${p.projected ? ' (projected for the full year)' : ''}`, m2(E.net), p.projected ? `${m2(p.net)} so far, with data up to ${fmtDate(p.asOf)}` : '')}
        ${row(`${E.pension || 'CPP'}, both halves`, m2(E.cpp.total), 'Self-employed people pay the employee and employer share. Part of it is deducted from income below, the rest is a credit.')}
        ${row(`Less: ${E.pension || 'CPP'} deduction`, `−${m2(E.cpp.deduction)}`)}
        ${E.qpip?.total ? row('QPIP premium (Quebec parental insurance)', m2(E.qpip.total)) + row('Less: QPIP deduction', `−${m2(E.qpip.deduction)}`) : ''}
        ${D.fhsa ? row('Less: FHSA', `−${m2(D.fhsa)}`) : ''}${D.rrsp ? row('Less: RRSP', `−${m2(D.rrsp)}`) : ''}${D.moving ? row('Less: moving expenses', `−${m2(D.moving)}`) : ''}
        ${row('Taxable income', `<b>${m2(E.taxable)}</b>`, '', 'total')}
        ${row('Federal tax', m2(E.federal), [E.abatement ? `After the 16.5% Quebec abatement (${m2(E.abatement)})` : '', E.tuitionUsed ? `After using ${m2(E.tuitionUsed)} of unused tuition${E.tuitionLeft ? ` (${m2(E.tuitionLeft)} left for later years)` : ''}` : '', E.studentCredit >= 0.5 ? `Federal and provincial tax are ${m2(E.studentCredit)} lower for ${m2(E.studentInterest)} of student loan interest${p.projected ? ' (expected for the year)' : ''}` : ''].filter(Boolean).join('. '))}
        ${E.provincial.map((x) => row(`${PROVINCES[x.province] || x.province} tax`, m2(x.tax), [E.provincial.length > 1 ? `${pct(x.share)} of business income earned while the office was there` : '', x.surtax || x.healthPremium ? `Includes ${m2(x.surtax || 0)} Ontario surtax and ${m2(x.healthPremium || 0)} Ontario Health Premium` : ''].filter(Boolean).join('. '))).join('')}
        ${row(E.pension || 'CPP', m2(E.cpp.total))}
        ${E.qpip?.total ? row('QPIP', m2(E.qpip.total)) : ''}
        ${row('Total for the year', `<b>${m2(E.total)}</b>`, '', 'total')}
        ${E.instalments ? row('Already paid (instalments)', `−${m2(E.instalments)}`) : ''}
        ${row(`Left to pay by Apr 30, ${year + 1}`, `<b>${m2(E.owing)}</b>`, '', 'total')}
      </tbody></table></div>
      </div><div>
        <h3>Set aside</h3>
        <p><b>${pct(p.rate, 1)}</b> of every business payment. So far this year that's <b>${m2(p.setAsideSoFar)}</b> of ${m2(p.gross)} received.</p>
        ${p.rateFrom ? `<p class="meta">That's ${p.rateFrom}'s rate: this early in the year, a few payments can't say much about the whole year. It switches to this year's own estimate in April.</p>` : ''}
        <p class="meta">Each extra dollar of business income costs about ${pct(E.marginal)} in tax and CPP; each extra dollar of FHSA or RRSP saves about ${pct(E.rrspSaves)}.</p>
        ${instalmentNote(filer, year)}
        ${p.missingTuition ? '<p class="notice">Got unused tuition? Add "Unused tuition carried in" above, from your last notice of assessment. It can cut your federal tax a lot.</p>' : ''}
        ${p.tuitionStale ? `<p class="notice">The unused tuition on file is from ${p.personal.tuition.year}. Add this year's amount from your latest notice of assessment; until then it isn't counted.</p>` : ''}
        ${(E.notes || []).map((n) => `<p class="meta">${esc(n)}</p>`).join('')}
        <p class="meta">Counts federal and provincial tax and CPP (QPP in Quebec) on business income, the FHSA, RRSP and moving costs listed above, unused federal tuition, and interest on student loans from the Loans page. Leaves out other income (interest, investments), other credits, and low-income reductions, so the real figure can differ by a few hundred dollars.</p>
      </div></div>
    </div>`;
}
// the return, section by section in the order tax software asks, with the number for each box
function checklistCard(filer, year) {
  // only this person's own businesses, the same ones their tax estimate counts
  const d = state.data, ents = (d.entities || []).filter((e) => e.owner === filer.id);
  const base = { transactions: d.transactions, receipts: d.receipts, categories: d.categories, documents: d.documents || [], year, entities: d.entities || [], shares: d.shares || [], assets: d.assets || [], gst: isUS() ? {} : d.settings?.gst || {} };   // no GST credits on a US return
  const active = (list) => list.map((e) => ({ e, S: taxSummary({ ...base, entity: e.id }) })).filter(({ S }) => S.income || S.rows.length || S.cca.length);
  const biz = active(ents);
  const orphans = active((d.entities || []).filter((e) => e.owner == null)).map(({ e }) => e.name);
  const P = personalTax({ items: caItems(d.taxItems || []), transactions: d.transactions, year, person: filer.id, incomeRows: biz.flatMap(({ S }) => S.incomeRows) });
  const row = (label, value, hint = '') => `<tr><td class="left">${label}${hint ? `<div class="muted">${hint}</div>` : ''}</td><td class="nowrap">${value}</td></tr>`;
  const sec = (n, title, body) => `<h3 style="margin-top:16px">${n}. ${title}</h3>${body}`;
  const tbl = (rows) => `<div class="table-wrap"><table><tbody>${rows.join('')}</tbody></table></div>`;
  const prov = (p) => PROVINCES[p] || p;
  let n = 0;
  const parts = [];
  parts.push(sec(++n, 'Profile', tbl([
    row('Province of residence on December 31', P.provinceDec31 ? `<b>${prov(P.provinceDec31)}</b>` : '<span class="muted">add a "Moved to a province" item</span>'),
    P.moved ? row('Did you move in the year?', `<b>Yes</b>, ${fmtDate(P.moved.date)}${P.moved.from ? ` from ${prov(P.moved.from)}` : ''}`) : '',
  ])));
  parts.push(sec(++n, 'Auto-fill my return', '<p>Sign in to CRA through the software\'s "Auto-fill my return". It brings in your slips (T4FHSA, T4, RRSP receipts), unused tuition, RRSP room and instalments the CRA has on record. Check them against the numbers below.</p>'));
  for (const { e, S } of biz) {
    const lines = [row('Gross business income (line 8299)', `<b>${m2(S.income)}</b>`)];
    for (const l of S.expenseLines) lines.push(row(`Line ${l.line} · ${esc(l.label)}`, m2(l.amount)));
    if (S.homeAllowed) lines.push(row('Business-use-of-home (line 9945)', m2(S.homeAllowed), 'Enter it as one total amount rather than a percentage of rent; the share changed during the year.'));
    for (const c of S.cca) lines.push(row(`CCA class ${esc(c.cls)} (${c.rate != null ? Math.round(c.rate * 100) + '%' : '?'})`, `${m2(c.cca)}`, `Start of year ${m2(c.opening)}${c.additions ? ` · added ${m2(c.additions)}` : ''}${c.brought ? ' · if there\'s no "start of year" box, enter the start-of-year amount as an addition with the full-year rule' : ''}`));
    lines.push(row('Net business income (line 9946)', `<b>${m2(S.netIncome)}</b>`, 'The software works this out; it should match.'));
    parts.push(sec(++n, `Self-employment (T2125): ${esc(e.name)}`, tbl(lines)));
  }
  if (P.split.length > 1 || (P.split.length === 1 && P.provinceDec31 && P.split[0].province !== P.provinceDec31)) {
    parts.push(sec(++n, 'Business in more than one province (T2203)', `<p class="meta">Your business had its office in more than one province this year, so its income is split by where the office was. Tell the software the business had a permanent establishment in each, and give the gross income for each:</p>${tbl(P.split.map((s) => row(s.province === '?' ? 'Before your first "Moved to" item' : prov(s.province), m2(s.income))))}`));
  }
  if (P.fhsa) parts.push(sec(++n, 'FHSA (Schedule 15)', tbl([row('Contributions this year', `<b>${m2(P.fhsa)}</b>`, 'Deduct it all this year, or carry some forward to a year your income is higher. Should match your T4FHSA slip.')])));
  if (P.rrsp) parts.push(sec(++n, 'RRSP (line 20800)', tbl([row('Contributions for this year', `<b>${m2(P.rrsp)}</b>`, 'Contributions made Jan 1 to the deadline next year can also count for this year.')])));
  if (P.moving.total) {
    const M = P.moving;
    parts.push(sec(++n, 'Moving expenses (T1-M, line 21900)', tbl([
      M.date ? row('Date of move', fmtDate(M.date)) : '',
      M.transport ? row('Transport and storage (movers, truck rental, truck fuel)', m2(M.transport)) : '',
      M.vehicle ? row('Your own vehicle', m2(M.vehicle), M.km ? `${M.km} km at the CRA rate` : '') : '',
      M.meals ? row('Meals on the way', m2(M.meals)) : '', M.lodging ? row('Hotels and temporary living', m2(M.lodging)) : '', M.other ? row('Other costs', m2(M.other)) : '',
      row('Total moving expenses', `<b>${m2(M.total)}</b>`, M.incomeAfter != null ? `Can't be more than the income earned at the new home (${m2(M.incomeAfter)} of business income since the move, before expenses).` : ''),
    ])));
  }
  const SL = taxPlans(year).find((x) => x.person === filer.id)?.studentLoans || [];
  if (SL.length) {
    const still = year === new Date().getFullYear();
    parts.push(sec(++n, 'Interest paid on student loans (line 31900)', tbl([
      ...SL.map((l) => row(esc(l.name), `<b>${m2(still ? l.expected : l.paid)}</b>`, still ? `${m2(l.paid)} paid so far, plus the December payment` : '')),
      SL.length > 1 ? row('Total', `<b>${m2(SL.reduce((a, l) => a + (still ? l.expected : l.paid), 0))}</b>`) : '',
    ]) + '<p class="meta">These are the app\'s estimates from your payments. Enter the exact figure from each lender\'s yearly interest statement (in your online student loan account, early in the new year). A credit, so it only lowers tax you owe. Interest you don\'t need this year can be carried forward up to five years instead (claim it in a later year). Only government student loans count, not a bank line of credit.</p>'));
  }
  if (P.instalments) parts.push(sec(++n, 'Instalments paid (line 47600)', tbl([row('Paid to the CRA toward this year', `<b>${m2(P.instalments)}</b>`)])));
  parts.push(sec(++n, 'Separately: GST/HST return', `<p class="meta">GST is filed on its own return, not on the income tax return.${biz.some(({ S }) => S.tax) ? ` GST paid on business purchases this year: <b>${m2(biz.reduce((a, { S }) => a + S.tax, 0))}</b> (input tax credits once registered).` : ''}</p>`));
  return `<div class="card no-print-controls" id="bzChecklist">
      <div class="section-title"><div><h2>Filing checklist · ${esc(filer.display_name)} · ${year}</h2><p>Your return in the order tax software (Wealthsimple Tax and others) asks for it, with the number for each box. It organises your numbers; it isn't tax advice.</p></div></div>
      ${orphans.length ? `<p class="notice">${esc(orphans.join(', '))} ${orphans.length === 1 ? 'has' : 'have'} no owner, so ${orphans.length === 1 ? "it's" : "they're"} in nobody's tax estimate. Set ${orphans.length === 1 ? 'its' : 'their'} owner in Settings.</p>` : ''}
      ${parts.join('')}
    </div>`;
}
// ---------- US tax help ----------
const usRow = (l, v, hint = '', cls = '') => `<tr class="${cls}"><td class="left" style="white-space:normal">${l}${hint ? `<div class="muted">${hint}</div>` : ''}</td><td class="nowrap">${v}</td></tr>`;
// the numbers for Schedule C, for whoever or whatever is picked at the top of the page
function usNumbersCard(S, filer, scopeName) {
  const d = state.data, F = filer ? usFiler(d, filer.id) : { status: 'single', children: 0, otherDeps: 0 };
  // on a joint return, both spouses' items (with nobody-attached ones counted once)
  const onReturn = filer ? (F.spouse != null ? [filer.id, F.spouse] : [filer.id]) : [];
  const P = { by: {} };
  onReturn.forEach((id, n) => { for (const [k, v] of Object.entries(personalTax({ items: (d.taxItems || []).filter((i) => n === 0 || i.person != null), transactions: d.transactions, year: S.year, person: id }).by)) P.by[k] = (P.by[k] || 0) + v; });
  const RES = filer ? usResidence(d, filer.id, S.year) : null;
  const forms = usFormsFor({ states: RES && RES.states.length > 1 ? RES.states : null, state: filer ? RES.state : null, status: F.status, year: S.year, hasBusiness: S.income > 0 || S.rows.length > 0, hasCapital: S.cca.length > 0, hasHome: S.home > 0, hasHealthIns: !!P.by.health_ins, hasChildren: F.children + F.otherDeps > 0, hasDonations: S.donations > 0 || S.donationReceipts.length > 0 || !!P.by.us_charity, by: P.by, estimate: filer ? taxPlans(S.year, { always: true }).find((x) => x.person === filer.id || x.spouse === filer.id)?.estimate : null });   // (shown even with tax help off)
  const eq = S.cca[0];
  return `<div class="card no-print-controls ca-tax">
      <div class="section-title"><div><h2>Tax year ${S.year}: numbers to fill in${scopeName ? ` · ${esc(scopeName)}` : ''}</h2><p>For Schedule C (profit or loss from business) and your Form 1040. This organises your numbers; it isn't tax advice, so check the lines against the current form or with your tax preparer.</p></div></div>
      <div class="grid-2">
        <div>
          <h3>Business income</h3>
          ${S.incomeCategories.length ? `<table><tbody><tr><td class="left">Line 1 · Gross receipts (${esc(S.incomeCategories.join(', '))})</td><td><b>${m2(S.income)}</b></td></tr></tbody></table>`
            : '<p class="meta">In Settings, add your business and pick which income categories are its business income.</p>'}
          <h3 style="margin-top:14px">Expenses (Schedule C Part II)</h3>
          ${S.expenseLines.length || eq ? `<table><tbody>${S.expenseLines.map((l) => `<tr><td class="left">Line ${l.line} · ${esc(l.label)}</td><td>${m2(l.amount)}</td></tr>`).join('')}
            ${eq ? `<tr><td class="left">Line 13 · Depreciation and section 179 (equipment)</td><td>${m2(eq.cca)}</td></tr>` : ''}
            <tr class="total"><td class="left">Line 28 · Total expenses</td><td>${m2(S.expenses + S.ccaTotal)}</td></tr></tbody></table>` : '<p class="meta">No business expenses marked for this year.</p>'}
          ${S.home ? `<h3 style="margin-top:14px">Business use of your home (Form 8829)</h3><table><tbody>${S.homeLines.map((h) => `<tr><td class="left">${esc(h.what)}</td><td>${m2(h.amount)}</td></tr>`).join('')}
            <tr class="total"><td class="left">Line 30 · claim this year</td><td>${m2(S.homeAllowed)}</td></tr>
            ${S.homeCarry ? `<tr><td class="left">Carried over to next year</td><td>${m2(S.homeCarry)}</td></tr>` : ''}</tbody></table>
            <p class="meta">Home office costs can't create a loss; the rest carries over. The simplified method ($5 a square foot, up to 300) may give more for a small office with low rent.</p>` : ''}
          ${S.incomeCategories.length || S.rows.length ? `<h3 style="margin-top:14px">Bottom line</h3><table><tbody>
            <tr><td class="left">Gross income</td><td>${m2(S.income)}</td></tr>
            <tr><td class="left">Expenses</td><td>−${m2(S.expenses + S.ccaTotal)}</td></tr>
            ${S.homeAllowed ? `<tr><td class="left">Business use of home (line 30)</td><td>−${m2(S.homeAllowed)}</td></tr>` : ''}
            <tr class="total"><td class="left">Line 31 · Net profit</td><td><b>${m2(S.netIncome)}</b></td></tr></tbody></table>` : ''}
        </div>
        <div>
          <h3>Forms to fill in${filer ? ` · ${esc(filer.display_name)}${usStateFor(d, filer.id, S.year) ? `, ${esc(regionName(usStateFor(d, filer.id, S.year)))}` : ''}` : ''}</h3>
          <ul class="doc-list">${forms.forms.map(([n, what]) => `<li><b>${esc(n)}</b>: ${esc(what)}</li>`).join('')}</ul>
          ${forms.notes.map((n) => `<p class="meta">${esc(n)}</p>`).join('')}
          <h3 style="margin-top:14px">Equipment (Form 4562)</h3>
          ${eq ? `<p class="meta">Equipment bought after January 19, 2025 can be written off in full the year it's first used (100% bonus depreciation). Cars have yearly limits ($20,300 the first year for one first used in 2026); a vehicle here is counted in full, so check with your tax preparer.</p>
            <div class="table-wrap"><table><tbody>${eq.items.map((i) => `<tr><td class="left">${esc(i.what)} <span class="muted">${fmtDate(i.date)}</span></td><td>${m2(i.amount)}</td></tr>`).join('')}
            <tr class="total"><td class="left">Line 13 · total</td><td>${m2(eq.cca)}</td></tr></tbody></table></div>` : (S.ccaWaiting.length ? '' : '<p class="meta">No equipment first used for this business this year.</p>')}
          ${S.ccaWaiting.length ? `<p class="meta">Starting in a later year (from the equipment list): ${S.ccaWaiting.map((w) => `${esc(w.what)} ${m2(w.amount)} from ${w.from}`).join(' · ')}.</p>` : ''}
          <h3 style="margin-top:14px">Sales tax paid on business purchases</h3>
          <p>${S.tax ? `<b>${m2(S.tax)}</b>, already part of the costs above.` : '<span class="meta">None entered.</span>'}</p>
          <h3 style="margin-top:14px">Gifts to charity</h3>
          <p>${S.donations ? `<b>${m2(S.donations)}</b> given in ${S.year} (your "Giving" categories).` : '<span class="meta">No giving recorded for this year.</span>'}</p>
          ${S.year >= 2026 ? `<p class="meta">From 2026, cash gifts to charities come off taxable income even without itemizing: up to $1,000, or $2,000 on a joint return. Keep a receipt; one from the charity is required for any gift of $250 or more. The estimate counts the donation receipts uploaded on the <a href="#documents">Documents</a> page.</p>` : '<p class="meta">Gifts to charity only count if you itemize deductions instead of taking the standard deduction.</p>'}
        </div>
      </div>
    </div>`;
}
// the next estimated tax payment, shown with this year's estimate
function usInstalmentNote(filer) {
  const today = localDay();
  const x = upcomingInstalments(state.data, { person: filer.id, today, count: 1 })[0];
  if (!x) return '';
  const up = (n) => m0(Math.ceil(n)), more = x.share - x.minimum >= 1;
  const what = x.minimum >= 1
    ? `pay at least <b>${up(x.minimum)}</b> to avoid a penalty${more ? `. About <b>${up(x.share)}</b> keeps next April's bill small` : ''}`
    : `you've paid enough to avoid a penalty. About <b>${up(x.share)}</b> more keeps next April's bill small`;
  return `<h3>Next estimated tax payment</h3>
        <p><b>${fmtDate(x.due)}</b>, toward ${x.year}: ${what}.</p>
        <p class="meta">${(() => { const F = usFiler(state.data, filer.id); return F.spouse != null && F.spouse < filer.id && (state.data.entities || []).some((e) => e.owner === F.spouse) ? `On your joint return, the phone and desktop reminders go to ${esc(state.users.get(F.spouse) || 'your spouse')}.` : 'The phone and desktop apps remind you a week before.'; })()} Add each payment above as "Estimated tax paid" so the amounts stay right. To avoid a penalty the app uses the smaller of 90% of this year's tax or 100% of last year's (110% above $150,000 of income), from "Total tax on last year's Form 1040" items or the app's own estimate. Most states with an income tax want estimated payments on the same dates.</p>`;
}
// estimated tax for the year (the whole return's, for a joint return)
function usTaxCard(filer, year, p) {
  const E = p.estimate, D = E.deductions, row = usRow, joint = p.spouse != null;
  const spouseName = joint ? state.users.get(p.spouse) || 'your spouse' : '';
  const names = joint ? p.people.map((x) => state.users.get(x.id) || '') : [];
  return `<div class="card no-print-controls" id="bzTax">
      <div class="section-title"><div><h2>Estimated tax · ${esc(filer.display_name)}${joint ? ` and ${esc(spouseName)}` : ''} · ${year}</h2><p>No tax comes off business income when it's paid, so this is what to set aside for estimated payments and the April bill. ${esc(statusLabel(E.status))}. An estimate to plan with, using ${E.rates.year} rates${E.rates.exact ? '' : ` (${year} rates aren't all in the app yet)`}.</p></div></div>
      <div class="grid-2"><div>
      <div class="table-wrap"><table><tbody>
        ${row(`Net business profit${joint ? ', both of you' : ''}${p.projected ? ' (projected for the full year)' : ''}`, m2(E.net), p.projected ? `${m2(joint ? p.joint.net : p.net)} so far, with data up to ${fmtDate(p.asOf)}` : '')}
        ${E.wages ? row('Wages from a job (W-2)', m2(E.wages)) : ''}
        ${E.interest ? row('Interest', m2(E.interest)) : ''}${E.dividends ? row('Dividends', m2(E.dividends), E.qualified ? `${m2(E.qualified)} of it qualified (lower rate)` : '') : ''}
        ${E.capital ? row(E.capital < 0 ? 'Capital loss (up to $3,000 a year)' : 'Capital gains', E.capital < 0 ? `−${m2(-E.capital)}` : m2(E.capital)) : ''}
        ${E.otherIncome ? row('Other income', E.otherIncome < 0 ? `−${m2(-E.otherIncome)}` : m2(E.otherIncome)) : ''}
        ${row('Less: half of the self-employment tax', `−${m2(E.seHalf)}`)}
        ${D.sep ? row('Less: SEP-IRA or solo 401(k)', `−${m2(D.sep)}`) : ''}${D.healthIns ? row('Less: self-employed health insurance', `−${m2(D.healthIns)}`) : ''}
        ${D.ira ? row('Less: traditional IRA', `−${m2(D.ira)}`) : ''}${D.hsa ? row('Less: HSA', `−${m2(D.hsa)}`) : ''}
        ${D.student ? row('Less: student loan interest', `−${m2(D.student)}`, p.projected ? 'Expected for the year, from the Loans page' : 'From the Loans page') : ''}
        ${row('Adjusted gross income', `<b>${m2(E.agi)}</b>`, '', 'total')}
        ${E.itemizing
          ? row('Less: itemized deductions', `−${m2(E.deduction)}`, [E.itemized.salt && `state and local tax ${m2(E.itemized.salt)}`, E.itemized.mortgage && `mortgage interest ${m2(E.itemized.mortgage)}`, E.itemized.medical && `medical over 7.5% of income ${m2(E.itemized.medical)}`, E.itemized.gifts && `charity ${m2(E.itemized.gifts)}`].filter(Boolean).join(', ') + `. More than the ${m2(E.standard)} standard deduction.`)
          : row(`Less: standard deduction (${esc(statusLabel(E.status).toLowerCase())})`, `−${m2(E.standard)}`, E.itemized.total ? `More than itemizing (${m2(E.itemized.total)})` : '')}
        ${E.charity ? row('Less: cash gifts to charity', `−${m2(E.charity)}`) : ''}
        ${E.senior ? row('Less: deduction for 65 or older', `−${m2(E.senior)}`) : ''}
        ${row('Less: qualified business income deduction', `−${m2(E.qbi)}`, '20% of business profit, phased out at high incomes')}
        ${row('Taxable income', `<b>${m2(E.taxable)}</b>`, '', 'total')}
        ${row('Federal income tax', m2(E.federal), [E.gainsTax ? `includes ${m2(E.gainsTax)} at the capital gains rates` : '', ...[['child', 'child tax credit'], ['care', 'child care credit'], ['education', 'education credits'], ['savers', 'saver\'s credit'], ['eitc', 'earned income credit']].filter(([k]) => E.credits[k]).map(([k, l]) => `${m2(E.credits[k])} ${l}`)].filter(Boolean).join('; ').replace(/; (\$|−)/, '; after $1').replace(/^(\$[\d,.]+ )/, 'After $1'))}
        ${E.niit ? row('Net investment income tax', m2(E.niit), '3.8% on investment income over the threshold') : ''}
        ${row('Self-employment tax', m2(E.seTotal), `Social Security and Medicare, both halves: 15.3% on 92.35% of profit${joint && E.se.filter((x) => x.total).length > 1 ? ` (${E.se.map((x, i) => `${esc(names[i])} ${m2(x.total)}`).join(', ')})` : ''}`)}
        ${E.addlMedicare ? row('Additional Medicare tax', m2(E.addlMedicare), '0.9% on earnings over the threshold') : ''}
        ${E.states.map((x) => row(`${esc(regionName(x.state))} tax`, m2(x.tax), E.states.length > 1 ? `${pct(x.share)} of business income earned while living there` : '')).join('')}
        ${!E.states.length ? row('State tax', '<span class="muted">set your state</span>') : ''}
        ${E.local ? row('Local income tax', m2(E.local)) : ''}
        ${row('Total for the year', `<b>${m2(E.total)}</b>`, '', 'total')}
        ${E.withheld ? row('Already withheld from wages', `−${m2(E.withheld)}`) : ''}
        ${E.instalments ? row('Already paid (estimated payments)', `−${m2(E.instalments)}`) : ''}
        ${row(`Left to pay by Apr 15, ${year + 1}`, `<b>${m2(E.owing)}</b>`, '', 'total')}
      </tbody></table></div>
      </div><div>
        <h3>Set aside</h3>
        <p><b>${pct(p.rate, 1)}</b> of every business payment. So far this year that's <b>${m2(p.setAsideSoFar)}</b> of ${m2(p.gross)} received${joint ? ` by ${esc(filer.display_name)}` : ''}.</p>
        ${p.rateFrom ? `<p class="meta">That's ${p.rateFrom}'s rate: this early in the year, a few payments can't say much about the whole year. It switches to this year's own estimate in April.</p>` : ''}
        ${E.withheld ? '<p class="meta">Tax withheld from wages is taken off first, so the rate only covers what the paychecks don\'t.</p>' : ''}
        <p class="meta">Each extra dollar of business income costs about ${pct(E.marginal)} in tax; each extra dollar into a SEP-IRA saves about ${pct(E.sepSaves)}.</p>
        ${usInstalmentNote(filer)}
        ${(E.notes || []).map((n) => `<p class="meta">${esc(n)}</p>`).join('')}
        <p class="meta">Counts federal income tax (standard deduction or itemizing, whichever is larger), self-employment tax, the QBI deduction, investment income, the child tax, child care, education, saver's and earned income credits, state income tax and the local rate in Settings, and the personal items above. Leaves out the premium tax credit and other less common credits, so the real figure can differ.</p>
      </div></div>
    </div>`;
}
// the return, form by form, with the number for each box
function usChecklistCard(filer, year) {
  const d = state.data, p = taxPlans(year).find((x) => x.person === filer.id || x.spouse === filer.id);
  const F = usFiler(d, filer.id), who = F.spouse != null ? [filer.id, F.spouse] : [filer.id];
  const base = { transactions: d.transactions, receipts: d.receipts, categories: d.categories, documents: d.documents || [], year, entities: d.entities || [], shares: d.shares || [], assets: d.assets || [], country: 'US' };
  const biz = (d.entities || []).filter((e) => who.includes(e.owner)).map((e) => ({ e, S: taxSummary({ ...base, entity: e.id }) })).filter(({ S }) => S.income || S.rows.length || S.cca.length);
  const orphans = (d.entities || []).filter((e) => e.owner == null).map((e) => e.name);
  const P = personalTax({ items: d.taxItems || [], transactions: d.transactions, year, person: filer.id, incomeRows: biz.filter(({ e }) => e.owner === filer.id).flatMap(({ S }) => S.incomeRows) });
  const RES = usResidence(d, filer.id, year);   // where the return lived: both spouses' moves
  // items with nobody attached count once for the return, not once per spouse
  const sumBy = (k) => who.reduce((a, id, n) => a + (personalTax({ items: (d.taxItems || []).filter((i) => n === 0 || i.person != null), transactions: d.transactions, year, person: id }).by[k] || 0), 0);
  const row = (label, value, hint = '') => `<tr><td class="left">${label}${hint ? `<div class="muted">${hint}</div>` : ''}</td><td class="nowrap">${value}</td></tr>`;
  const sec = (n, title, body) => `<h3 style="margin-top:16px">${n}. ${title}</h3>${body}`;
  const tbl = (rows) => `<div class="table-wrap"><table><tbody>${rows.filter(Boolean).join('')}</tbody></table></div>`;
  const E = p?.estimate;
  let n = 0;
  const parts = [];
  parts.push(sec(++n, 'Profile', tbl([
    row('Filing status', `<b>${esc(statusLabel(F.status))}</b>${F.spouse != null ? ` with ${esc(state.users.get(F.spouse) || '')}` : ''}`),
    row('State of residence on December 31', usStateFor(d, filer.id, year) ? `<b>${esc(US_STATES[usStateFor(d, filer.id, year)])}</b>` : '<span class="muted">set your state in Settings</span>'),
    RES.moved ? row('Moved during the year?', `<b>Yes</b>: ${RES.livedIn.map((x) => `${esc(regionName(x.state))} ${x.from ? `from ${fmtDate(x.from)}` : 'from Jan 1'}`).join(', ')}${RES.livedIn[0]?.from ? ' (add a "Moved to a state" item for where you lived before, dated on or before Jan 1)' : ''}`, 'File a part-year return in each state.') : '',
    F.children || F.otherDeps ? row('Dependents', `${F.children} under 17${F.otherDeps ? `, ${F.otherDeps} other` : ''}`) : '',
  ])));
  if (sumBy('us_wages')) parts.push(sec(++n, 'Wages (W-2)', tbl([row('Wages, box 1', `<b>${m2(sumBy('us_wages'))}</b>`, 'Should match the W-2s; tax software imports them.'), sumBy('us_withheld') ? row('Income tax withheld', m2(sumBy('us_withheld'))) : ''])));
  for (const { e, S } of biz) {
    const lines = [row('Line 1 · Gross receipts', `<b>${m2(S.income)}</b>`)];
    for (const l of S.expenseLines) lines.push(row(`Line ${l.line} · ${esc(l.label)}`, m2(l.amount)));
    if (S.ccaTotal) lines.push(row('Line 13 · Depreciation and section 179', m2(S.ccaTotal), 'From Form 4562: equipment first used this year, written off in full.'));
    if (S.homeAllowed) lines.push(row('Line 30 · Business use of home', m2(S.homeAllowed), 'From Form 8829, or use the simplified method.'));
    lines.push(row('Line 31 · Net profit', `<b>${m2(S.netIncome)}</b>`, 'The software works this out; it should match.'));
    parts.push(sec(++n, `Schedule C: ${esc(e.name)}${who.length > 1 ? ` (${esc(state.users.get(e.owner) || '')})` : ''}`, tbl(lines)));
  }
  if (E) {
    parts.push(sec(++n, 'Schedule SE (self-employment tax)', tbl(E.se.map((x, i) => !x.total ? '' : row(`${E.se.length > 1 ? `${esc(state.users.get(p.people[i]?.id) || '')}: ` : ''}net earnings (92.35% of profit)`, m2(x.earnings), `Self-employment tax ${m2(x.total)}; half of it (${m2(x.half)}) is deducted on Schedule 1.`)))));
    const D = E.deductions;
    const adj = [row('Deductible part of self-employment tax', m2(E.seHalf)), D.sep ? row('SEP, SIMPLE and qualified plans', m2(D.sep)) : '', D.healthIns ? row('Self-employed health insurance (Form 7206)', m2(D.healthIns)) : '',
      D.hsa ? row('HSA deduction (Form 8889)', m2(D.hsa)) : '', D.ira ? row('IRA deduction', m2(D.ira)) : '', D.student ? row('Student loan interest', m2(D.student), 'Enter the exact figure from each lender\'s Form 1098-E.') : ''];
    parts.push(sec(++n, 'Schedule 1: adjustments to income', tbl(adj)));
    parts.push(sec(++n, 'Form 8995: qualified business income deduction', tbl([row('Deduction', `<b>${m2(E.qbi)}</b>`, 'The software works it out from your Schedule C; it should be close.')])));
    if (E.charity) parts.push(sec(++n, 'Schedule 1-A: cash gifts to charity', tbl([row('Deduction without itemizing', `<b>${m2(E.charity)}</b>`, 'Cash gifts to qualifying charities, not donor-advised funds.')])));
    if (E.childCredit) parts.push(sec(++n, 'Schedule 8812: child tax credit', tbl([row('Credit', `<b>${m2(E.childCredit)}</b>`)])));
    if (E.instalments) parts.push(sec(++n, 'Estimated tax payments', tbl([row('Paid toward this year (federal and state)', `<b>${m2(E.instalments)}</b>`, 'Enter federal and state payments separately; IRS online account shows the federal ones.')])));
    if (E.states.length) parts.push(sec(++n, `State return${E.states.length > 1 ? 's' : ''}`, tbl(E.states.map((x) => row(`${esc(regionName(x.state))}${E.states.length > 1 ? ` (${pct(x.share)} of the year's business income)` : ''}`, m2(x.tax), 'Most state returns start from your federal adjusted gross income.')))));
  }
  return `<div class="card no-print-controls" id="bzChecklist">
      <div class="section-title"><div><h2>Filing checklist · ${esc(filer.display_name)} · ${year}</h2><p>Your return in the order tax software (TurboTax, FreeTaxUSA, H&amp;R Block and others) asks for it, with the number for each box. It organises your numbers; it isn't tax advice.</p></div></div>
      ${orphans.length ? `<p class="notice">${esc(orphans.join(', '))} ${orphans.length === 1 ? 'has' : 'have'} no owner, so ${orphans.length === 1 ? "it's" : "they're"} in nobody's tax estimate. Set ${orphans.length === 1 ? 'its' : 'their'} owner in Settings.</p>` : ''}
      ${parts.join('')}
    </div>`;
}
const entName = (id) => (state.data.entities || []).find((e) => e.id === id)?.name || '';
const userOpts = (cur, none = 'Nobody in particular') => `<option value="">${none}</option>${state.data.users.map((u) => `<option value="${u.id}" ${u.id === cur ? 'selected' : ''}>${esc(u.display_name)}</option>`).join('')}`;
const ITEM_BIZ = [['', '—'], ['expense:8811', 'Business: supplies'], ['expense:8810', 'Business: office'], ['expense:9270', 'Business: other'],
  ['capital:50', 'Capital: computer gear'], ['capital:8', 'Capital: furniture/equipment'], ['capital:12', 'Capital: small tools/software']];
// The list, plus the item's own value when it isn't in it (the phone saves a bare "expense", or another T2125 line),
// so the dropdown shows it and saving the receipt keeps it.
const bizChoices = (cur) => {
  if (!cur || ITEM_BIZ.some(([v]) => v === cur)) return ITEM_BIZ;
  const [type, code] = cur.split(':');
  const label = type === 'expense' ? (code ? `Business: ${tagLabel(code)}` : 'Business expense')
    : type === 'capital' ? `Capital: ${classLabel(code)}` : cur;
  return [...ITEM_BIZ, [cur, label]];
};
const bizClassOptions = (type, cur) => (type === 'capital' ? CCA_CLASSES.map(([c, l]) => [c, isUS() ? plainClass(l) : `Class ${c}: ${l}`]) : T2125_LINES.map(([l, label]) => [l, isUS() ? `${scheduleCLine(l)}: ${usLineLabel(l)}` : `${l}: ${label}`]))
  .map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
function renderBusiness() {
  const d = state.data, el = $('#tab-business');
  const years = [...new Set([...d.transactions, ...(d.assets || [])].map((t) => +t.date.slice(0, 4)).concat((d.taxItems || []).map((i) => i.year)))].sort((a, b) => b - a);
  const thisYear = new Date().getFullYear();
  const B = state.biz || (state.biz = { year: years.includes(state.model.year) ? state.model.year : thisYear, from: '', to: '', project: '', photos: true, entity: null, person: null, header: state.model.year });
  // the tax year follows the year picked at the top when that changes
  if (B.header !== state.model.year) { B.header = state.model.year; B.year = state.model.year; B.from = ''; B.to = ''; }
  const from = B.from || `${B.year}-01-01`, to = B.to || `${B.year}-12-31`;
  const ents = d.entities || [];
  const scope = { entity: B.entity, person: B.person, entities: ents, shares: d.shares || [], categories: d.categories, assets: d.assets || [], gst: isUS() ? {} : d.settings?.gst || {} };   // no GST credits on a US return
  const rows = businessReport({ transactions: d.transactions, receipts: d.receipts, from, to, project: B.project, ...scope });
  const S = taxSummary({ transactions: d.transactions, receipts: d.receipts, categories: d.categories, year: B.year, documents: d.documents || [], ...scope, country: taxCountry(d) });
  const unassigned = ents.length > 1 ? businessReport({ transactions: d.transactions, receipts: d.receipts, from, to, entities: ents }).filter((r) => r.entity == null).length : 0;
  const scopeName = B.entity ? entName(B.entity) : B.person ? state.users.get(B.person) : '';
  const filer = d.users.find((u) => u.id === (B.person ?? (B.entity ? ents.find((e) => e.id === B.entity)?.owner : null) ?? state.me.id));
  const F = formsFor({ province: caProv(filer?.province), hasBusiness: S.income > 0 || S.rows.length > 0, hasCapital: S.cca.length > 0, hasHome: S.home > 0, hasDonations: S.donations > 0 || S.donationReceipts.length > 0, gstPaid: S.tax > 0 });
  const projects = [...new Set(d.transactions.map((t) => t.biz_project).filter(Boolean))].sort();
  const tot = (k) => rows.reduce((a, r) => a + (r[k] || 0), 0);
  // part-business shares (rent, phone…) fold into one line per category unless asked for each payment
  const shown = B.eachShare ? rows : [...rows.filter((r) => !r.share), ...Object.values(rows.filter((r) => r.share).reduce((g, r) => {
    const k = r.what; const x = g[k] || (g[k] = { ...r, date: r.date, vendor: '', amount: 0, deductible: 0, n: 0, receiptId: null });
    x.amount += r.amount; x.deductible = Math.round((x.deductible + r.deductible) * 100) / 100; x.n++; x.vendor = `${x.n} payment${x.n === 1 ? '' : 's'}`; return g; }, {}))].sort((a, b) => (a.share ? 1 : 0) - (b.share ? 1 : 0) || a.date.localeCompare(b.date));
  const typeLabel = (r) => (r.type === 'capital' ? (isUS() ? `${taxOn() ? 'Sch C 13 · ' : ''}Equipment` : `Capital · ${esc(classLabel(r.cls))}`) : r.type === 'home' ? `${taxOn() ? (isUS() ? 'Sch C 30 · ' : '9945 · ') : ''}Business-use-of-home` : `${taxOn() ? `${tagCode(r.line)} · ` : ''}${esc(tagLabel(r.line))}`);
  el.innerHTML = `
    <div class="card no-print-controls">
      <div class="section-title"><div><h2>Business purchases</h2><p>Everything you've marked as a business expense or capital purchase: on a transaction (Edit → For your business?) or on a single receipt item.</p></div></div>
      <div class="form-grid biz-filters">
        ${ents.length ? `<label class="field">Business<select id="bzEntity"><option value="">All businesses</option>${ents.map((e) => `<option value="${e.id}" ${B.entity === e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></label>` : ''}
        ${d.users.length > 1 ? `<label class="field">Person<select id="bzPerson">${userOpts(B.person, 'Everyone')}</select></label>` : ''}
        <label class="field">Tax year<select id="bzYear">${[...new Set([thisYear, ...years])].map((y) => `<option ${y === B.year ? 'selected' : ''}>${y}</option>`).join('')}</select></label>
        <label class="field">From<input type="date" id="bzFrom" value="${from}"></label>
        <label class="field">To<input type="date" id="bzTo" value="${to}"></label>
        <label class="field">Client or project<select id="bzProject"><option value="">All</option>${projects.map((p) => `<option ${p === B.project ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></label>
        <label class="check"><input type="checkbox" id="bzEach" ${B.eachShare ? 'checked' : ''}> List each home office / part-business payment</label>
        <label class="check"><input type="checkbox" id="bzPhotos" ${B.photos ? 'checked' : ''}> Attach receipt photos when printing</label>
        <p class="btn-row"><button type="button" class="btn" id="bzCsv">Download CSV</button> <button type="button" class="btn primary" id="bzPrint">Print / save as PDF</button></p>
      </div>
    </div>
    ${filer && taxOn() ? `<div class="card no-print-controls" id="bzAccountant">
      <div class="section-title"><div><h2>For your accountant · ${esc(filer.display_name)} · ${B.year}</h2><p>One zip file with everything for the ${B.year} return: a summary PDF (${isUS() ? 'the Schedule C numbers, equipment, the tax estimate and personal items like retirement contributions, wages and estimated payments' : 'the business statement, equipment write-offs, GST and personal items like FHSA, moving and donations'}), the business purchases and income as spreadsheets, and every document and receipt photo that backs them up. Pick the person and tax year above.</p></div></div>
      <p class="btn-row"><a class="btn primary" href="/api/accountant.zip?person=${filer.id}&amp;year=${B.year}" download>Download for my accountant</a></p>
      <p class="meta">It's made on ${d.desktop ? 'this computer' : 'your NAS'} when you click, and nothing is sent anywhere else. Look it over before you pass it on: it includes the files linked to these purchases.</p>
    </div>` : ''}
    ${contractsCard(B.entity)}
    ${equipmentCard(B.entity)}
    <div class="card print-report">
      <h2 class="print-only">Expense report${scopeName ? ` · ${esc(scopeName)}` : ''}${B.project ? ` · ${esc(B.project)}` : ''}</h2>
      ${unassigned ? `<p class="notice">${unassigned} business purchase${unassigned === 1 ? " isn't" : "s aren't"} assigned to a business yet, so ${unassigned === 1 ? "it's" : "they're"} only counted under "All businesses". Open ${unassigned === 1 ? 'it' : 'them'} and tap the business.</p>` : ''}
      <p class="meta">${fmtDate(from)} to ${fmtDate(to)} · ${rows.length} item${rows.length === 1 ? '' : 's'}</p>
      ${rows.length ? `<div class="table-wrap"><table class="biz-table"><thead><tr><th class="left">Date</th><th class="left">Vendor</th><th class="left">What</th><th class="left">Type</th><th class="left">Client / project</th><th>Amount</th><th>Business %</th><th>Deductible</th><th>GST/HST</th><th class="left">Receipt</th></tr></thead><tbody>
        ${shown.map((r) => `<tr><td class="left nowrap">${r.n ? `${fmtDate(from, { month: 'short', year: 'numeric' })} to ${fmtDate(to, { month: 'short', year: 'numeric' })}` : fmtDate(r.date)}</td><td class="left">${esc(r.vendor)}</td><td class="left">${esc(r.what)}</td><td class="left">${typeLabel(r)}</td><td class="left">${esc(r.project)}</td><td>${m2(r.amount)}</td><td>${r.pct}%</td><td>${m2(r.deductible)}</td><td>${r.tax != null ? m2(r.tax) : ''}</td><td class="left">${r.receiptId ? `<button class="btn small ghost" data-rc="${r.receiptId}">🧾 #${r.receiptId}</button>` : '<span class="muted">none</span>'}</td></tr>`).join('')}
        <tr class="total"><td class="left" colspan="5">Total</td><td>${m2(tot('amount'))}</td><td></td><td>${m2(tot('deductible'))}</td><td>${tot('tax') ? m2(tot('tax')) : ''}</td><td></td></tr>
        </tbody></table></div>` : '<p class="muted">Nothing marked in this period yet. Open a transaction and choose "For your business?", or mark an item on a receipt.</p>'}
      ${rows.some((r) => r.txId && docsFor(r.txId).length) ? `<p class="meta">Documents on file: ${rows.filter((r) => r.txId).flatMap((r) => docsFor(r.txId).map((d) => `<a href="/api/documents/${d.id}/file" target="_blank" rel="noopener">${esc(d.title)}</a> (${esc(r.vendor)})`)).join(' · ')}</p>` : ''}
      ${B.photos ? `<div class="print-only receipt-photos">${[...new Set(rows.map((r) => r.receiptId).filter(Boolean))].map((id) => `<figure><img src="/api/receipts/${id}/image" alt=""><figcaption>Receipt #${id}</figcaption></figure>`).join('')}${rows.flatMap((r) => (r.txId ? docsFor(r.txId) : [])).filter((d) => d.mime && d.mime.startsWith('image/')).map((d) => `<figure><img src="/api/documents/${d.id}/file" alt=""><figcaption>${esc(d.title)}</figcaption></figure>`).join('')}</div>` : ''}
    </div>
    ${isUS() ? usNumbersCard(S, filer, scopeName) : `<div class="card no-print-controls ca-tax">
      <div class="section-title"><div><h2>Tax year ${S.year}: numbers to fill in${scopeName ? ` · ${esc(scopeName)}` : ''}</h2><p>For the T2125 (self-employed income) and your return. This organises your numbers; it isn't tax advice, so check the line numbers against the current form or with your accountant.</p></div></div>
      <div class="grid-2">
        <div>
          <h3>Business income</h3>
          ${S.incomeCategories.length ? `<table><tbody><tr><td class="left">Gross business income (${esc(S.incomeCategories.join(', '))})</td><td><b>${m2(S.income)}</b></td></tr></tbody></table>`
            : '<p class="meta">In Settings, add your business and pick which income categories are its business income.</p>'}
          <h3 style="margin-top:14px">Business expenses (T2125 Part 5)</h3>
          ${S.expenseLines.length ? `<table><tbody>${S.expenseLines.map((l) => `<tr><td class="left">Line ${l.line} · ${esc(l.label)}</td><td>${m2(l.amount)}</td></tr>`).join('')}
            <tr class="total"><td class="left">Total expenses (before CCA)</td><td>${m2(S.expenses)}</td></tr></tbody></table>` : '<p class="meta">No business expenses marked for this year.</p>'}
          ${S.home ? `<h3 style="margin-top:14px">Business-use-of-home (T2125 Part 7)</h3><table><tbody>${S.homeLines.map((h) => `<tr><td class="left">${esc(h.what)}</td><td>${m2(h.amount)}</td></tr>`).join('')}
            <tr class="total"><td class="left">Line 9945 · claim this year</td><td>${m2(S.homeAllowed)}</td></tr>
            ${S.homeCarry ? `<tr><td class="left">Carried forward to next year</td><td>${m2(S.homeCarry)}</td></tr>` : ''}</tbody></table>
            ${S.homeCarry ? '<p class="meta">Home office costs can\'t create or increase a business loss, so the rest carries forward.</p>' : ''}` : ''}
          ${S.incomeCategories.length || S.rows.length ? `<h3 style="margin-top:14px">Bottom line</h3><table><tbody>
            <tr><td class="left">Gross business income</td><td>${m2(S.income)}</td></tr>
            <tr><td class="left">Expenses</td><td>−${m2(S.expenses)}</td></tr>
            ${S.ccaTotal ? `<tr><td class="left">Capital cost allowance (line 9936)</td><td>−${m2(S.ccaTotal)}</td></tr>` : ''}
            ${S.homeAllowed ? `<tr><td class="left">Business-use-of-home (line 9945)</td><td>−${m2(S.homeAllowed)}</td></tr>` : ''}
            <tr class="total"><td class="left">Net business income (line 9946)</td><td><b>${m2(S.netIncome)}</b></td></tr></tbody></table>` : ''}
        </div>
        <div>
          <h3>Forms to fill in${filer ? ` · ${esc(filer.display_name)}${caProv(filer.province) ? `, ${PROVINCES[filer.province]}` : ''}` : ''}</h3>
          <ul class="doc-list">${F.forms.map(([n, what]) => `<li><b>${esc(n)}</b>: ${esc(what)}</li>`).join('')}</ul>
          ${F.notes.map((n) => `<p class="meta">${esc(n)}</p>`).join('')}
          <h3 style="margin-top:14px">Capital cost allowance (T2125 Area A)</h3>
          ${S.cca.length ? `<p class="meta">Equipment is written off over several years, not all at once. This is the most you can claim for ${S.year}; what's left carries to next year.</p>
            <div class="table-wrap"><table class="cca"><thead><tr><th class="left">Class</th><th>Start of year</th><th>Added</th><th>Rate</th><th>CCA</th><th>End of year</th></tr></thead><tbody>
            ${S.cca.map((c) => `<tr><td class="left" title="${esc(classLabel(c.cls))}">${esc(c.cls)}</td><td>${m2(c.opening)}</td><td>${m2(c.additions)}</td><td>${c.rate != null ? Math.round(c.rate * 100) + '%' : '?'}${c.additions && c.factor !== 1 ? ` <span class="muted">(${c.factor === 0.5 ? 'half-year rule' : '1.5× first year'})</span>` : ''}</td><td>${m2(c.cca)}</td><td>${m2(c.closing)}</td></tr>`).join('')}
            <tr class="total"><td class="left" colspan="4">Line 9936 · total CCA</td><td>${m2(S.ccaTotal)}</td><td></td></tr></tbody></table></div>
            ${S.cca.some((c) => c.brought) ? `<p class="meta">Start of year includes ${m2(S.cca.reduce((a, c) => a + c.brought, 0))} of equipment bought in earlier years and claimed for the first time in ${S.year}.</p>` : ''}
            ${S.cca.some((c) => c.rate == null) ? '<p class="meta">Some purchases have no CCA class set; open them and pick one.</p>' : ''}
            <p class="meta">Purchases on or after Apr 16, 2024 in classes 44, 46 and 50 may qualify for immediate expensing if that measure became law; ask your accountant before claiming more than shown.</p>` : (S.ccaWaiting.length ? '' : '<p class="meta">No equipment bought for this business yet.</p>')}
          ${S.ccaWaiting.length ? `<p class="meta">Not claimed until a later year (from the equipment list): ${S.ccaWaiting.map((w) => `${esc(w.what)} ${m2(w.amount)} from ${w.from}`).join(' · ')}.</p>` : ''}
          <h3 style="margin-top:14px">GST/HST paid on business purchases</h3>
          <p>${S.tax ? `<b>${m2(S.tax)}</b>${S.itc ? `, of which <b>${m2(S.itc)}</b> comes back as input tax credits. The expenses above already leave that part out.` : ' (input tax credits, if you\'re registered for GST/HST)'}` : '<span class="meta">None entered.</span>'}</p>
          <h3 style="margin-top:14px">Charitable donations</h3>
          <p>${S.donations ? `<b>${m2(S.donations)}</b> given in ${S.year} (your "Giving" categories).` : '<span class="meta">No giving recorded for this year.</span>'}</p>
          ${(() => { const dr = S.donationReceipts, sum = S.donationReceipted;
            return dr.length ? `<p>Official receipts on file: <b>${m2(sum)}</b> from ${dr.length} receipt${dr.length === 1 ? '' : 's'}. That's the number to claim (line 34900, via Schedule 9).</p><ul class="doc-list">${dr.map((x) => `<li><a href="/api/documents/${x.id}/file" target="_blank" rel="noopener">${esc(x.vendor || x.title)}</a> ${x.amount != null ? m2(x.amount) : ''}${x.person ? ` <span class="muted">· ${esc(state.users.get(x.person) || '')}</span>` : ''}</li>`).join('')}</ul>`
              : `<p class="meta">No official donation receipts uploaded for ${S.year} yet. Add them on the <a href="#documents">Documents</a> page; only receipted gifts can be claimed.</p>`; })()}
        </div>
      </div>
    </div>
    `}
    ${filer && taxOn() ? (isUS() ? '' : gstCard(filer, B.year)) + personalCard(filer, B.year) + taxCard(filer, B.year) + (isUS() ? usChecklistCard(filer, B.year) : checklistCard(filer, B.year)) : ''}`;
  const set = (k, v) => { B[k] = v; renderBusiness(); };
  if ($('#bzEntity')) $('#bzEntity').onchange = (e) => { B.person = null; set('entity', e.target.value ? +e.target.value : null); };
  if ($('#bzPerson')) $('#bzPerson').onchange = (e) => { B.entity = null; set('person', e.target.value ? +e.target.value : null); };
  $('#bzYear').onchange = (e) => { B.from = ''; B.to = ''; set('year', +e.target.value); };
  $('#bzFrom').onchange = (e) => set('from', e.target.value);
  $('#bzTo').onchange = (e) => set('to', e.target.value);
  $('#bzProject').onchange = (e) => set('project', e.target.value);
  $('#bzEach').onchange = (e) => set('eachShare', e.target.checked);
  $('#bzAddContract').onclick = () => openDoc(null, { kind: 'contract', entity: B.entity });
  $$('#bzContracts [data-doc]', el).forEach((b) => (b.onclick = () => openDoc(+b.dataset.doc)));
  bindEquipment(B.entity);
  if (filer && taxOn()) { bindPersonal(filer, B.year); if (!isUS()) bindGst(filer, B.year); }
  $('#bzPhotos').onchange = (e) => set('photos', e.target.checked);
  $$('[data-rc]', el).forEach((b) => (b.onclick = () => openReceipt(+b.dataset.rc)));
  $('#bzPrint').onclick = () => window.print();
  $('#bzCsv').onclick = () => {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const us = isUS();
    const lines = [`date,vendor,what,type,${us ? 'schedule_c_line' : 't2125_line_or_cca_class'},category,client_project,amount,business_pct,deductible,${us ? 'sales_tax' : 'gst_hst'},receipt`];
    for (const r of rows) lines.push([r.date, q(r.vendor), q(r.what), r.type, us ? (r.type === 'capital' ? '13' : r.type === 'home' ? '30' : scheduleCLine(r.line)) : r.type === 'capital' ? `CCA ${r.cls}` : r.line, q(r.type === 'capital' ? (us ? 'Equipment' : classLabel(r.cls)) : tagLabel(r.line)), q(r.project), r.amount, r.pct, r.deductible, r.tax ?? '', r.receiptId ? `#${r.receiptId}` : ''].join(','));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
    a.download = `business-expenses-${from}-to-${to}${B.project ? '-' + B.project.replace(/\W+/g, '-') : ''}.csv`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
}

// The grocery budget to split: one you've set here, else your Groceries
// category budget, else what you typically spend on groceries.
function groceryDefault() {
  const S = state.data.settings;
  if (S.groceryBudget) return { value: S.groceryBudget, hint: 'Saved.' };
  const cat = state.model.categories.find((c) => /grocer/i.test(c.name));
  if (cat && cat.budget) return { value: cat.budget, hint: `Your ${cat.name} category budget.` };
  if (cat && cat.recentAvg) return { value: Math.round(cat.recentAvg / 10) * 10, hint: `What you've averaged on ${cat.name} lately.` };
  return { value: '', hint: '' };
}
// Light / dark for this computer (theme.js applies it before the page draws). The phone apps follow the phone.
const THEMES = [['system', 'Match this device'], ['light', 'Light'], ['dark', 'Dark']];
const inPhoneApp = () => document.documentElement.classList.contains('in-app') || /; wv\)/.test(navigator.userAgent);
function currentTheme() { try { return localStorage.getItem('hb-theme') || 'system'; } catch { return 'system'; } }
function setTheme(t) {
  try { if (t === 'system') localStorage.removeItem('hb-theme'); else localStorage.setItem('hb-theme', t); } catch { /* not saved, still applied */ }
  if (t === 'system') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t);
}

// US filing settings for the signed-in person: filing status, who a joint return is with, dependents, a local tax rate
function usFilingSettings() {
  const d = state.data, me = state.me.id, F = usFiler(d, me), mine = d.settings?.usTax?.[me] || {};
  const others = d.users.filter((u) => u.id !== me);
  const shown = mine.status || F.status;   // what they picked (a pending invitation is estimated separately, but still shows as joint)
  // joint returns count once both people pick each other: someone who picked you, or someone you picked who hasn't yet
  const inviter = F.spouse == null ? d.users.find((u) => u.id !== me && d.settings?.usTax?.[u.id]?.status === 'married_joint' && +d.settings.usTax[u.id].spouse === me) : null;
  const waitingOn = F.spouse == null && mine.spouse != null ? d.users.find((u) => u.id === +mine.spouse) : null;
  return `<h3 style="margin-top:14px">How you file</h3>
      <div class="form-grid">
        <label class="field">Filing status<select id="usStatus">${STATUSES.map(([k, l]) => `<option value="${k}" ${shown === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        ${shown === 'married_joint' && others.length ? `<label class="field">Jointly with<select id="usSpouse"><option value="">Someone not in this budget</option>${others.map((u) => `<option value="${u.id}" ${(F.spouse ?? (mine.spouse != null ? +mine.spouse : null)) === u.id ? 'selected' : ''}>${esc(u.display_name)}</option>`).join('')}</select></label>` : ''}
        <label class="field">Children under 17<input type="number" id="usKids" min="0" max="20" step="1" value="${F.children}"></label>
        <label class="field">Other dependents<input type="number" id="usDeps" min="0" max="20" step="1" value="${F.otherDeps}"></label>
        <label class="check"><input type="checkbox" id="usSenior" ${mine.senior ? 'checked' : ''}> I'm 65 or older (by Dec 31)</label>
        ${F.spouse != null ? [2, 1].map((back) => { const y = new Date().getFullYear() - back; return `<label class="check"><input type="checkbox" class="usJointYear" data-year="${y}" ${F.jointYears.includes(y) ? 'checked' : ''}> ${y} was a joint return too</label>`; }).join('') : ''}
        ${shown === 'married_joint' && F.spouse == null && F.pending == null ? `<label class="check"><input type="checkbox" id="usSpouseSenior" ${mine.spouseSenior ? 'checked' : ''}> My spouse is 65 or older</label>` : ''}
        <label class="field">Local income tax %<input type="number" id="usLocal" min="0" max="20" step="0.001" value="${F.local ? Math.round(F.local * 100000) / 1000 : ''}" placeholder="0"><small>City or county income tax, if yours has one (for example New York City, Philadelphia, Ohio cities, Maryland counties).</small></label>
      </div>
      <p class="meta">${inviter ? `<b>${esc(inviter.display_name)} would like to file jointly with you.</b> To accept, pick Married filing jointly and ${esc(inviter.display_name)} under "Jointly with". ` : ''}${waitingOn ? `Waiting for ${esc(waitingOn.display_name)} to pick you in their own Settings. Until then your estimate covers only you, worked out as married filing separately so it doesn't set too little aside. ` : ''}${F.spouse != null ? `One return covers you and ${esc(state.users.get(F.spouse) || '')}. ` : ''}${shown === 'married_joint' ? 'A joint return adds up both of your business profit, wages and deductions, so put both people\'s numbers in the app. If your spouse isn\'t in this budget, add their wages and tax withheld as your own personal tax items.' : 'Head of household is for unmarried people paying more than half the cost of a home for a qualifying person.'}</p>`;
}
function renderSettings() {
  const d = state.data, S = d.settings;
  const roleOpts = (c) => (c.kind === 'expense' ? [['spending', 'Spending'], ['giving', titheOn() ? 'Giving (counts as tithe given)' : 'Giving'], ['tax', 'Income tax payments (not spending)']] : [['earned', titheOn() ? 'Earned (tithe applies)' : 'Earned'], ['allowance', titheOn() ? 'Allowance (tithe only on what\'s left over)' : 'Allowance (pays for one kind of spending)'], ['reimbursement', 'Paid back to you (not income)'], ['other', titheOn() ? 'Other money in (no tithe)' : 'Other money in']]).map(([v, l]) => `<option value="${v}" ${c.role === v ? 'selected' : ''}>${l}</option>`).join('');
  const catTable = (kind) => `<div class="table-wrap"><table class="cats" data-order="${kind}"><thead><tr><th class="order" title="Drag a row, or use the arrows, to change the order">Order</th><th class="left">Name</th>${kind === 'expense' ? '<th>Monthly budget</th>' : '<th title="Self-employed / contractor income, for the tax summary">Business income for</th>'}<th class="left">Counts as</th><th>Hidden</th></tr></thead><tbody>
    ${d.categories.filter((c) => c.kind === kind).map((c, i, list) => `<tr data-catid="${c.id}"><td class="order nowrap"><span class="drag" draggable="true" title="Drag to move" aria-hidden="true">⠿</span><button type="button" class="btn small ghost" data-move="-1" aria-label="Move ${esc(c.name)} up" ${i ? '' : 'disabled'}>▲</button><button type="button" class="btn small ghost" data-move="1" aria-label="Move ${esc(c.name)} down" ${i < list.length - 1 ? '' : 'disabled'}>▼</button></td><td class="left"><input value="${esc(c.name)}" data-f="name" aria-label="Name"></td>${kind === 'expense' ? `<td><input type="number" step="5" min="0" value="${c.budget ?? ''}" data-f="budget" placeholder="none" aria-label="Budget" class="amt"></td>` : `<td><select data-f="entity" aria-label="Business income for"><option value="">Not business income</option>${(d.entities || []).map((e) => `<option value="${e.id}" ${c.entity === e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></td>`}<td class="left"><select data-f="role" aria-label="Counts as">${roleOpts(c)}</select>${c.role === 'allowance' ? ` <select data-f="covers" aria-label="Pays for"><option value="">Pays for…</option>${d.categories.filter((x) => x.kind === 'expense' && !x.archived).map((x) => `<option value="${x.id}" ${c.covers === x.id ? 'selected' : ''}>pays for ${esc(x.name)}</option>`).join('')}</select>` : ''}</td><td><input type="checkbox" data-f="archived" ${c.archived ? 'checked' : ''} aria-label="Hidden"></td></tr>`).join('')}
    </tbody></table></div>
    <p style="margin-top:8px"><input id="new-${kind}" placeholder="New ${kind} category" aria-label="New category"> <button class="btn small" data-newcat="${kind}">Add</button></p>`;
  $('#tab-settings').innerHTML = `
    <div class="grid-2">
    <div class="card"><h2>Money and tax</h2>
      <div class="form-grid" style="margin-top:10px">
        <label class="field">Budget currency<select id="homeCur">${currencyOptions(S.currency || 'CAD')}</select><small>Every total and budget is in this.</small></label>
        <label class="field">I usually pay in<select id="myCur"><option value="">The budget currency</option>${currencyOptions(d.users.find((u) => u.id === state.me.id)?.currency || '')}</select><small>New purchases and scanned receipts start in this. Change it when you travel; the app converts to the budget currency.</small></label>
      </div>
      <label class="field" style="margin-top:12px">Tax help<select id="taxHelp">
        <option value="" ${!taxOn() ? 'selected' : ''}>Off</option><option value="CA" ${taxOn() && !isUS() ? 'selected' : ''}>Canada</option><option value="US" ${taxOn() && isUS() ? 'selected' : ''}>United States</option></select></label>
      <p class="meta">${isUS() ? 'Estimated federal and state tax and what to set aside, self-employment tax, quarterly estimated payments, the Schedule C numbers and the zip for your tax preparer.' : 'Tax estimates and what to set aside, GST/HST, the forms to fill in and the zip for your accountant.'} Turn it off if neither applies to you; business purchase reports stay.</p>
      ${taxOn() ? `      <h3 style="margin-top:14px">${isUS() ? 'Your state' : 'Your province or territory'}</h3>
      <p class="meta">${isUS() ? 'Picks the state income tax and the state return. Only the state is stored, not your address.' : 'Picks the provincial tax form and sales tax notes. Only the province is stored, not your address.'}</p>
      <p><select id="myProvince" aria-label="${isUS() ? 'State' : 'Province or territory'}"><option value="">Not set</option>${Object.entries(regions()).map(([k, n]) => `<option value="${k}" ${d.users.find((u) => u.id === state.me.id)?.province === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
        ${d.users.filter((u) => u.id !== state.me.id).map((u) => `<span class="meta" style="display:block;margin-top:4px">${esc(u.display_name)}: ${regions()[u.province] || 'not set'} (they set their own)</span>`).join('')}</p>
      ${isUS() ? usFilingSettings() : ''}` : ''}
    </div>
      <div class="card"><h2>Tithe</h2>
        <label class="check" style="margin-top:6px"><input type="checkbox" id="titheOn" ${titheOn() ? 'checked' : ''}> Track a tithe</label>
        <p class="meta">${titheOn() ? 'Worked out on income in categories marked "Earned". Giving = expenses in categories marked "Giving".' : 'Off: the overview, charts and suggestions leave tithing out. Giving still shows as its own kind of spending.'}</p>
        ${titheOn() ? `<div class="form-grid" style="margin-top:10px"><label class="field">Tithe %<input type="number" step="0.5" min="0" max="100" id="tithePct" value="${(S.tithePct * 100).toFixed(1).replace(/\.0$/, '')}"></label></div>` : ''}</div>
      <div class="card"><h2>Your car</h2><p>For Wrapped: how far the year's gas would take you. The fuel use is the combined L/100 km on the car's rating.</p>
        <div class="form-grid" style="margin-top:10px"><label class="field">Car<input id="carName" maxlength="60" placeholder="e.g. 2015 Honda Civic" value="${esc(S.car?.name || '')}"></label><label class="field">L/100 km<input type="number" step="0.1" min="1" max="40" id="carL100" placeholder="e.g. 9" value="${S.car?.l100 ?? ''}"></label></div></div>
      <div class="card"><h2>People</h2>
        <div class="table-wrap"><table><tbody>${d.users.map((u) => `<tr><td class="left">${esc(u.display_name)}</td><td class="left muted">${esc(u.username)}</td></tr>`).join('')}</tbody></table></div>
        <details style="margin-top:10px"><summary>Add a person</summary><form id="addUser" class="form-grid">
          <label class="field">Name<input name="displayName" required></label><label class="field">Username<input name="username" autocapitalize="none" required></label>
          <label class="field">Password<input name="password" type="password" minlength="10" autocomplete="new-password" required><small>At least 10 characters. They can change it later.</small></label>
          <p><button class="btn primary">Add</button></p></form></details>
        <details style="margin-top:8px"><summary>Change my password</summary><form id="chPw" class="form-grid">
          <label class="field">Current<input name="current" type="password" autocomplete="current-password" required></label><label class="field">New<input name="next" type="password" minlength="10" autocomplete="new-password" required></label>
          <p><button class="btn primary">Change</button></p></form></details>
      </div>
    </div>
    <div class="card"><h2>Expense categories</h2><p>Set a monthly budget to get "over budget" warnings and suggestions. <button type="button" class="btn small ghost" id="openGroups">Suggest more groups</button></p>${catTable('expense')}</div>
    <div class="card"><h2>Grocery buckets</h2><p>Receipt items are sorted into these, like a grocery list: Produce, Household supplies and so on. The description tells the iPhone app what belongs in each one. A monthly budget shows up on the Receipts page. Changing an item's bucket on a receipt teaches the app for next time.</p>
      <div class="split-box">
        <h3>Split my grocery budget</h3>
        <p class="meta">Essentials are funded first. Treats get at most the share you set, and Other at most 5%. The split starts from a typical household and leans on your own receipts as you scan more.</p>
        <div class="form-grid split-form">
          <label class="field">Grocery budget / month<input type="number" step="10" min="0" id="grocTotal" value="${groceryDefault().value}"><small>${esc(groceryDefault().hint)}</small></label>
          <label class="field">Treats up to<span class="with-unit"><input type="number" step="1" min="0" max="100" id="treatPct" value="${Math.round((S.treatPct ?? 0.1) * 100)}">%</span></label>
          <p><button type="button" class="btn primary" id="splitBtn">Split it for me</button></p>
        </div>
        <div id="splitPreview"></div>
      </div>
      <div class="table-wrap"><table class="cats"><thead><tr><th class="left">Bucket</th><th class="left">Priority</th><th class="left">What goes in it</th><th>Monthly budget</th><th></th></tr></thead><tbody>
      ${d.buckets.map((b, i) => `<tr data-bkid="${b.id}"><td class="left"><input value="${esc(b.name)}" data-bf="name" aria-label="Bucket name" ${b.builtin === 'other' ? 'disabled' : ''}></td>
        <td class="left"><select data-bf="priority" aria-label="Priority">${[['essential', 'Essential'], ['treat', 'Treat'], ['other', 'Other']].map(([v, l]) => `<option value="${v}" ${b.priority === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
        <td class="left"><input value="${esc(b.description)}" data-bf="description" aria-label="What goes in it" class="wide"></td>
        <td><input type="number" step="5" min="0" value="${b.budget ?? ''}" data-bf="budget" placeholder="none" aria-label="Budget" class="amt"></td>
        <td class="nowrap">${b.builtin === 'other' ? '' : `<button class="btn small ghost" data-bmove="-1" aria-label="Move up" ${i === 0 ? 'disabled' : ''}>↑</button><button class="btn small ghost" data-bmove="1" aria-label="Move down">↓</button><button class="btn small ghost" data-bdel aria-label="Remove">×</button>`}</td></tr>`).join('')}
      </tbody></table></div>
      <p style="margin-top:8px"><input id="newBucket" placeholder="New bucket, e.g. Costco bulk" aria-label="New bucket"> <button class="btn small" id="addBucket">Add</button></p></div>
    <div class="card"><h2>Businesses</h2><p>The businesses (or other things) you keep expenses for, and who files taxes for each. Pick one with a tap when you mark a purchase as business; the Business page can then show each one, or each person, on its own.</p>
      ${(d.entities || []).length ? `<div class="table-wrap"><table class="cats"><thead><tr><th class="left">Name</th><th class="left">Whose</th><th></th></tr></thead><tbody>
        ${d.entities.map((e) => `<tr data-entid="${e.id}"><td class="left"><input value="${esc(e.name)}" data-ef="name" aria-label="Name" class="wide"></td><td class="left"><select data-ef="owner" aria-label="Whose">${userOpts(e.owner, 'Nobody')}</select></td><td><button class="btn small ghost" data-entdel aria-label="Delete">×</button></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="meta">None yet. Add one, e.g. "My contracting".</p>'}
      <p style="margin-top:8px"><input id="newEnt" placeholder="New business" aria-label="New business"> <select id="newEntOwner" aria-label="Whose">${userOpts(state.me.id, 'Nobody')}</select> <button class="btn small" id="addEnt">Add</button></p>
      <p class="meta">Then pick, under Income categories below, which income is business income for each.</p>
      <h3 style="margin-top:14px">Working from home and part-business costs</h3>
      <p class="meta">Count part of a whole category: e.g. 10% of Rent and Utilities if your office is 10% of your home (business-use-of-home, line 9945), or 50% of Internet (line 9220). Every purchase in the category is counted at that share.</p>
      ${(d.shares || []).length ? `<div class="table-wrap"><table class="cats"><thead><tr>${(d.entities || []).length > 1 ? '<th class="left">Business</th>' : ''}<th class="left">Category</th><th>Business share</th><th class="left">When</th><th class="left">Goes on</th><th></th></tr></thead><tbody>
        ${d.shares.map((s) => `<tr>${(d.entities || []).length > 1 ? `<td class="left">${esc(entName(s.entity) || 'Any')}</td>` : ''}<td class="left">${esc(state.cats.get(s.category_id)?.name || '?')}</td><td>${s.pct}%</td><td class="left nowrap">${shareWhen(s)}</td><td class="left">${s.line === '9945' ? 'Business-use-of-home (9945)' : `${s.line} · ${esc(lineLabel(s.line))}`}</td><td><button class="btn small ghost" data-sharedel="${s.id}" aria-label="Remove">×</button></td></tr>`).join('')}
      </tbody></table></div>` : ''}
      <p class="share-add">${(d.entities || []).length > 1 ? `<select id="shEnt" aria-label="Business">${d.entities.map((e) => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select>` : ''}
        <select id="shCat" aria-label="Category">${d.categories.filter((c) => c.kind === 'expense' && !c.archived).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
        <input type="number" id="shPct" min="1" max="100" step="1" placeholder="%" aria-label="Business share percent" style="width:70px">
        <select id="shLine" aria-label="Goes on"><option value="9945">Business-use-of-home (rent, heat, power, home insurance)</option><option value="9220">9220 · Telephone and utilities (internet, phone)</option>${T2125_LINES.filter(([l]) => l !== '9220').map(([l, n]) => `<option value="${l}">${l} · ${esc(n)}</option>`).join('')}</select>
        <label class="meta">from <input type="date" id="shFrom" aria-label="Share starts"></label> <label class="meta">to <input type="date" id="shTo" aria-label="Share ends"></label>
        <button class="btn small" id="shAdd">Add</button></p>
      <p class="meta">Leave the dates empty if the share never changes. When it does (you moved, the office got bigger), set an end date on the old share and add a new one from the next day.</p></div>
    <div class="card"><h2>Income categories</h2><p>${titheOn() ? '"Earned" counts toward tithe.' : '"Earned" is pay and business income.'} "Paid back to you" is left out of income (it covers purchases you made for others).</p>${catTable('income')}</div>
    <div class="card" id="phonesCard"><h2>Phones</h2><p>Pair the Household Budget app on a phone by scanning a code: no address or password to type. A paired phone stays signed in until you remove it here.</p>
      <div id="phoneList" class="meta">Loading…</div>
      <p style="margin-top:10px"><button class="btn small" id="pairBtn">Pair a phone</button></p>
      <div id="pairBox" class="pair-box" hidden></div></div>
    <div class="card" id="syncCard"><h2>Your account</h2>
      <div id="syncBox" class="meta">Loading…</div></div>
    ${inPhoneApp() ? '' : `<div class="card"><h2>Appearance</h2>
      <div class="form-grid" style="margin-top:10px"><label class="field">Light or dark<select id="themePick">${THEMES.map(([v, l]) => `<option value="${v}" ${currentTheme() === v ? 'selected' : ''}>${l}</option>`).join('')}</select><small>Saved on this computer only. "Match this device" follows its own light or dark setting.</small></label></div></div>`}
    <div class="card"><h2>Your data</h2><p>App version ${esc(d.version || '')}. Everything is stored ${d.desktop ? 'on this computer' : 'on your server'} in one database file.</p>
      <p class="btn-row" style="margin-top:10px"><a class="btn primary" href="/api/export.zip" download>Download everything</a> <button type="button" class="btn" id="importAll">Import everything…</button><input type="file" id="importFile" accept=".zip,application/zip" hidden> <a class="btn ghost" href="/api/export.csv">Transactions only (CSV)</a></p>
      <p class="meta">One zip with a spreadsheet of every table, every document and receipt photo, and a file another copy of Household Budget can import. Use it to move to another computer, your own server or the hosted service, or to take your data elsewhere. Importing one replaces this whole budget; a copy of the old one is kept next to it.</p>
      <h3 style="margin-top:12px">Where receipt photos and documents are kept</h3><div id="filesBox" class="meta">Loading…</div>
      <h3 style="margin-top:12px">Recent changes</h3><div id="auditList" class="meta">Loading…</div></div>`;
  loadFilesFolder().catch((e) => { const el = $('#filesBox'); if (el) el.textContent = `Couldn't load: ${e.message}`; });
  $('#importAll').onclick = () => $('#importFile').click();
  $('#importFile').onchange = async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file || !confirm(`Replace this whole budget with "${file.name}"? Everything here now is swapped for what's in the zip (a copy of the current budget is kept). Everyone signs in again with the passwords from that budget.`)) return;
    toast('Importing…', 60000);
    try {
      const r = await fetch('/api/import/everything', { method: 'POST', headers: { 'X-Requested-With': 'hf', 'Content-Type': 'application/zip' }, body: file });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Import failed (${r.status})`);
      alert(`Imported ${(j.counts.transactions || 0).toLocaleString()} transactions. Sign in again with a password from that budget.`);
      location.hash = ''; location.reload();
    } catch (x) { toast(x.message, 6000); }
  };
  $('#carName').onchange = $('#carL100').onchange = () => { const l = $('#carL100').value; act(async () => { await post('/api/settings', { car: l === '' ? null : { name: $('#carName').value, l100: +l } }); await reload(); }, l === '' ? 'Saved (add the L/100 km to use it)' : 'Saved'); };
  $('#titheOn').onchange = (e) => act(async () => { await post('/api/settings', { titheOn: e.target.checked }); await reload(); }, 'Saved');
  if ($('#tithePct')) $('#tithePct').onchange = (e) => act(async () => { await post('/api/settings', { tithePct: +e.target.value / 100 }); await reload(); }, 'Saved');
  // category order: the arrows move one place; dragging the handle moves a row anywhere in its table
  const saveOrder = (table, focus) => act(async () => {
    await post('/api/categories/order', { kind: table.dataset.order, ids: $$('tr[data-catid]', table).map((r) => +r.dataset.catid) });
    await reload();
    // keep the keyboard on the row that moved (its other arrow once it reaches the top or bottom)
    if (focus) ($(`tr[data-catid="${focus.id}"] [data-move="${focus.dir}"]:not([disabled])`) || $(`tr[data-catid="${focus.id}"] [data-move="${-focus.dir}"]`))?.focus();
  }, 'Order saved');
  $$('[data-move]').forEach((b) => (b.onclick = () => {
    const tr = b.closest('tr'), dir = +b.dataset.move, other = dir < 0 ? tr.previousElementSibling : tr.nextElementSibling;
    if (!other) return;
    if (dir < 0) other.before(tr); else other.after(tr);
    saveOrder(tr.closest('table'), { id: tr.dataset.catid, dir });
  }));
  let dragged = null, before = '';
  $$('table[data-order] .drag').forEach((h) => {
    h.ondragstart = (e) => { dragged = h.closest('tr'); before = $$('tr[data-catid]', dragged.closest('table')).map((r) => r.dataset.catid).join(); dragged.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragged.dataset.catid); e.dataTransfer.setDragImage(dragged, 20, 20); };
    h.ondragend = () => {
      if (!dragged) return;
      const tr = dragged, table = tr.closest('table'); dragged = null; tr.classList.remove('dragging');
      if ($$('tr[data-catid]', table).map((r) => r.dataset.catid).join() !== before) saveOrder(table);
    };
  });
  $$('table[data-order] tr[data-catid]').forEach((tr) => {
    tr.ondragover = (e) => {
      if (!dragged || dragged === tr || dragged.parentNode !== tr.parentNode) return;
      e.preventDefault();
      const box = tr.getBoundingClientRect();
      if (e.clientY < box.top + box.height / 2) tr.before(dragged); else tr.after(dragged);
    };
    tr.ondrop = (e) => e.preventDefault();
  });
  $$('tr[data-catid] [data-f]').forEach((inp) => (inp.onchange = () => {
    const id = inp.closest('tr').dataset.catid, f = inp.dataset.f;
    const v = inp.type === 'checkbox' ? inp.checked : f === 'entity' || f === 'covers' ? (inp.value ? +inp.value : null) : f === 'budget' ? (inp.value === '' ? null : +inp.value) : inp.value;
    act(async () => { await patch(`/api/categories/${id}`, { [f]: v }); await reload(); }, 'Saved');
  }));
  $$('tr[data-entid] [data-ef]').forEach((inp) => (inp.onchange = () => {
    const id = inp.closest('tr').dataset.entid, f = inp.dataset.ef;
    act(async () => { await patch(`/api/entities/${id}`, { [f]: f === 'owner' ? (inp.value ? +inp.value : null) : inp.value }); await reload(); }, 'Saved');
  }));
  $$('[data-entdel]').forEach((b) => (b.onclick = () => confirm('Delete this business? Purchases marked for it stay marked as business, just not under any business.') && act(async () => { await api(`/api/entities/${b.closest('tr').dataset.entid}`, { method: 'DELETE' }); await reload(); }, 'Deleted')));
  if ($('#myProvince')) $('#myProvince').onchange = (e) => act(async () => { await patch('/api/me', { province: e.target.value || null }); await reload(); }, 'Saved');
  $('#homeCur').onchange = (e) => {
    if (!confirm(`Show the budget in ${e.target.value}? Amounts already entered aren't converted: change this before you add much.`)) { e.target.value = S.currency || 'CAD'; return; }
    act(async () => { await post('/api/settings', { currency: e.target.value }); await reload(); }, 'Saved');
  };
  $('#myCur').onchange = (e) => act(async () => { await patch('/api/me', { currency: e.target.value || null }); await reload(); }, 'Saved');
  if ($('#themePick')) $('#themePick').onchange = (e) => { setTheme(e.target.value); render(); };
  $('#taxHelp').onchange = (e) => act(async () => { await post('/api/settings', { taxCountry: e.target.value }); state.biz = null; await reload(); }, 'Saved');
  const usSave = (body) => act(async () => { await post('/api/settings', { usTax: { person: state.me.id, ...body } }); await reload(); }, 'Saved');
  if ($('#usStatus')) $('#usStatus').onchange = (e) => usSave({ status: e.target.value, ...(e.target.value === 'married_joint' ? {} : { spouse: null }) });
  if ($('#usSpouse')) $('#usSpouse').onchange = (e) => usSave({ spouse: e.target.value ? +e.target.value : null });
  if ($('#usKids')) $('#usKids').onchange = (e) => usSave({ children: +e.target.value || 0 });
  if ($('#usDeps')) $('#usDeps').onchange = (e) => usSave({ otherDeps: +e.target.value || 0 });
  if ($('#usSenior')) $('#usSenior').onchange = (e) => usSave({ senior: e.target.checked });
  $$('.usJointYear').forEach((c) => (c.onchange = (e) => usSave({ jointYear: { year: +e.target.dataset.year, on: e.target.checked } })));
  if ($('#usSpouseSenior')) $('#usSpouseSenior').onchange = (e) => usSave({ spouseSenior: e.target.checked });
  if ($('#usLocal')) $('#usLocal').onchange = (e) => usSave({ local: (+e.target.value || 0) / 100 });
  $('#shAdd').onclick = () => act(async () => { await post('/api/shares', { entity: $('#shEnt') ? +$('#shEnt').value : (d.entities || [])[0]?.id ?? null, category_id: +$('#shCat').value, pct: +$('#shPct').value, line: $('#shLine').value, from_date: $('#shFrom').value || null, to_date: $('#shTo').value || null }); await reload(); }, 'Saved');
  $$('[data-sharedel]').forEach((b) => (b.onclick = () => act(async () => { await api(`/api/shares/${b.dataset.sharedel}`, { method: 'DELETE' }); await reload(); }, 'Removed')));
  $('#addEnt').onclick = () => { const name = $('#newEnt').value.trim(); if (name) act(async () => { await post('/api/entities', { name, owner: $('#newEntOwner').value ? +$('#newEntOwner').value : null }); await reload(); }, 'Added'); };
  $$('[data-newcat]').forEach((b) => (b.onclick = () => { const kind = b.dataset.newcat, name = $(`#new-${kind}`).value.trim(); if (name) act(async () => { await post('/api/categories', { kind, name }); await reload(); }, 'Added'); }));
  $$('tr[data-bkid] [data-bf]').forEach((inp) => (inp.onchange = () => {
    const id = inp.closest('tr').dataset.bkid, f = inp.dataset.bf;
    act(async () => { await patch(`/api/buckets/${id}`, { [f]: f === 'budget' ? (inp.value === '' ? null : +inp.value) : inp.value }); await reload(); }, 'Saved');
  }));
  $$('tr[data-bkid] [data-bmove]').forEach((b) => (b.onclick = () => act(async () => { await patch(`/api/buckets/${b.closest('tr').dataset.bkid}`, { move: +b.dataset.bmove }); await reload(); })));
  $$('tr[data-bkid] [data-bdel]').forEach((b) => (b.onclick = () => {
    const name = $('[data-bf=name]', b.closest('tr')).value;
    if (confirm(`Remove the "${name}" bucket? Items in it move to Other.`)) act(async () => { await api(`/api/buckets/${b.closest('tr').dataset.bkid}`, { method: 'DELETE' }); await reload(); }, 'Removed');
  }));
  const saveSplitInputs = () => post('/api/settings', { groceryBudget: $('#grocTotal').value === '' ? null : +$('#grocTotal').value, treatPct: (+$('#treatPct').value || 0) / 100 });
  $('#splitBtn').onclick = () => {
    const total = +$('#grocTotal').value, treatPct = (+$('#treatPct').value || 0) / 100;
    if (!(total > 0)) return toast('Enter a monthly grocery budget first');
    const plan = splitGroceryBudget({ total, treatPct, buckets: d.buckets, receipts: d.receipts.filter(isGroceryReceipt) });
    const label = { essential: 'Essential', treat: 'Treat', other: 'Other' };
    $('#splitPreview').innerHTML = `<div class="table-wrap"><table><thead><tr><th class="left">Bucket</th><th class="left">Priority</th><th>Now</th><th>Proposed</th><th class="left">Based on</th></tr></thead><tbody>
      ${plan.map((o) => { const now = d.buckets.find((b) => b.id === o.id).budget; return `<tr><td class="left">${esc(o.name)}</td><td class="left">${label[o.priority]}</td><td>${now ? m0(now) : '<span class="muted">none</span>'}</td><td><b>${o.budget ? m0(o.budget) : '<span class="muted">$0</span>'}</b></td><td class="left meta">${o.budget ? o.basis : ''}</td></tr>`; }).join('')}
      <tr class="total"><td class="left">Total</td><td></td><td></td><td>${m0(plan.reduce((a, o) => a + o.budget, 0))}</td><td></td></tr></tbody></table></div>
      <p style="margin-top:8px"><button type="button" class="btn primary" id="applySplit">Use these budgets</button> <button type="button" class="btn ghost" id="cancelSplit">Cancel</button></p>`;
    $('#cancelSplit').onclick = () => { $('#splitPreview').innerHTML = ''; };
    $('#applySplit').onclick = () => act(async () => {
      await saveSplitInputs();
      for (const o of plan) await patch(`/api/buckets/${o.id}`, { budget: o.budget || null });
      await reload();
    }, 'Budgets set');
  };
  $('#grocTotal').onchange = $('#treatPct').onchange = () => saveSplitInputs();
  $('#addBucket').onclick = () => { const name = $('#newBucket').value.trim(); if (name) act(async () => { await post('/api/buckets', { name }); await reload(); }, 'Added'); };
  $('#addUser').onsubmit = (e) => { e.preventDefault(); act(async () => { await post('/api/users', Object.fromEntries(new FormData(e.target))); await reload(); }, 'Person added'); };
  $('#chPw').onsubmit = (e) => { e.preventDefault(); act(async () => { await post('/api/password', Object.fromEntries(new FormData(e.target))); e.target.reset(); }, 'Password changed'); };
  if ($('#openGroups')) $('#openGroups').onclick = () => openGroupsSetup();
  loadSync().catch((e) => { const el = $('#syncBox'); if (el) el.textContent = `Couldn't load: ${e.message}`; });
  loadPhones().catch((e) => { const el = $('#phoneList'); if (el) el.textContent = `Couldn't load the phones: ${e.message}`; });
  $('#pairBtn').onclick = () => startPairing();
  api('/api/audit').then((rows) => { $('#auditList').innerHTML = rows.slice(0, 40).map((a) => `${fmtDate(stampDay(a.at))} · ${esc(a.who || 'system')} · ${esc(a.action)}`).join('<br>') || 'Nothing yet.'; })
    .catch((e) => { const el = $('#auditList'); if (el) el.textContent = `Couldn't load the history: ${e.message}`; });
}

// ---------- loans ----------
const monthName = (ym, o = { month: 'short', year: 'numeric' }) => (ym ? new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-CA', { ...o, timeZone: 'UTC' }) : '');
const yearsMonths = (n) => { const y = Math.floor(n / 12), m = n % 12; return [y && `${y} year${y === 1 ? '' : 's'}`, m && `${m} month${m === 1 ? '' : 's'}`].filter(Boolean).join(', ') || 'no time'; };
function loanForm(l = {}) {
  const today = localDay();
  return `<form class="loan-form form-grid" data-loanform="${l.id || ''}">
    <label class="field">Name<input name="name" required maxlength="80" placeholder="e.g. Canada Student Loan" value="${esc(l.name || '')}"></label>
    <label class="field">Amount owing<input name="balance" type="number" step="0.01" min="0" required placeholder="from the lender's site" value="${l.balance ?? ''}"></label>
    <label class="field">As of<input name="as_of" type="date" required value="${l.as_of || today}"></label>
    <label class="field">Interest rate %<input name="rate" type="number" step="0.001" min="0" max="60" placeholder="0" value="${l.rate ?? ''}"></label>
    <label class="field">Monthly payment<input name="payment" type="number" step="0.01" min="0" required value="${l.payment ?? ''}"></label>
    <label class="field">Original amount<input name="original" type="number" step="0.01" min="0" placeholder="optional" value="${l.original ?? ''}"></label>
    <label class="field">Bank payments say<input name="match" maxlength="120" placeholder="e.g. NSLSC" value="${esc(l.match || '')}"></label>
    <label class="field">Whose loan<select name="owner">${userOpts(l.id ? l.owner : state.me?.id, 'Nobody in particular')}</select></label>
    <label class="check"><input type="checkbox" name="floating" ${l.floating ? 'checked' : ''}> Floating rate</label>
    <label class="check" style="grid-column:1 / -1"><input type="checkbox" name="student" ${l.id && l.student ? 'checked' : ''}> Government student loan (its interest is a tax credit)</label>
    <p class="meta wide">"Bank payments say": words from the payment's description in your bank imports (separate several with commas). The app takes each one found after the "as of" date off the balance.</p>
    <p class="wide"><button class="btn small primary">${l.id ? 'Save' : 'Add loan'}</button> ${l.id ? `<button type="button" class="btn small ghost" data-loancancel>Cancel</button> <button type="button" class="btn small ghost danger" data-loandel="${l.id}">Delete loan</button>` : ''}</p>
  </form>`;
}
function renderLoans() {
  const el = $('#tab-loans'), d = state.data, today = localDay(), month = today.slice(0, 7);
  const all = d.loans || [];
  const L = loansToday(all.filter((l) => !l.closed), d.transactions, today);
  if (!L.length) {
    el.innerHTML = `<div class="card"><h2>Loans</h2><p>Add a loan (a student loan, car loan, line of credit) to see what's left to pay, when it'll be paid off, and what paying more each month saves in interest.</p>
      <p class="meta">Copy the amount owing, interest rate and monthly payment from the lender's website.</p>${loanForm()}</div>`;
    return bindLoans(el);
  }
  const owing = L.reduce((a, l) => a + l.balance, 0), monthly = L.reduce((a, l) => a + l.payment, 0);
  const pcts = [0.1, 0.25, 0.5, 1];
  const custom = state.loanExtra ?? Math.round(monthly * 0.25);
  const extras = [...pcts.map((p) => Math.round(monthly * p)), custom].filter((v, i, a) => v > 0 && a.indexOf(v) === i).sort((a, b) => a - b);
  const PM = payMore(L, { start: month, extras }), base = PM.base;
  const chosen = PM.options.find((o) => o.extra === custom) || PM.options[0];
  const target = bestTarget(L), zero = L.filter((l) => !l.rate);
  const paidYear = L.map((l) => loanPayments(l, d.transactions).filter((p) => p.date.startsWith(today.slice(0, 4)))).flat();
  const advice = target ? `<p><b>Put any extra on the ${esc(target.name)}</b> (${target.rate}%${target.floating ? ', floating' : ''}): it's the one charging the most interest${zero.length ? `. The ${zero.map((z) => esc(z.name)).join(' and ')} charge${zero.length === 1 ? 's' : ''} no interest, so paying ${zero.length === 1 ? 'it' : 'them'} early saves nothing` : ''}. The plans below do this, then move the extra to the next loan once it's paid off.</p>` : '<p>None of these loans charge interest, so paying more only makes them end sooner; it saves no money.</p>';
  el.innerHTML = `
    <div class="kpis">
      <div class="kpi"><div class="label">Owing today</div><div class="value">${m0(owing)}</div><div class="sub">estimated, across ${L.length} loan${L.length === 1 ? '' : 's'}</div></div>
      <div class="kpi"><div class="label">Monthly payments</div><div class="value">${m0(monthly)}</div><div class="sub">${paidYear.length ? `${m0(paidYear.reduce((a, p) => a + p.amount, 0))} paid in ${today.slice(0, 4)}` : 'no payments found this year'}</div></div>
      <div class="kpi"><div class="label">Debt-free</div><div class="value">${base.never ? 'Never' : monthName(base.debtFree)}</div><div class="sub">${base.never ? 'a payment doesn\'t cover its interest' : `in ${yearsMonths(base.months)} at today's rates`}</div></div>
      <div class="kpi"><div class="label">Interest still to pay</div><div class="value">${m0(base.interest)}</div><div class="sub">if you keep paying the same</div></div>
    </div>

    <div class="card">
      <div class="section-title"><div><h2>Pay more each month</h2><p>What paying extra does: how much sooner you're debt-free, and how much interest you save.</p></div>
        <label class="field-inline loan-extra">Extra each month $<input type="number" id="loanExtra" min="0" step="10" value="${custom}" style="width:100px"></label></div>
      ${advice}
      ${chosen ? `<p class="loan-headline">Paying <b>${m0(chosen.extra)} more</b> a month (${m0(monthly + chosen.extra)} in all), you'd be debt-free in <b>${monthName(chosen.plan.debtFree, { month: 'long', year: 'numeric' })}</b>, ${yearsMonths(chosen.monthsSooner)} sooner, and save <b>${m0(chosen.interestSaved)}</b> in interest.</p>` : ''}
      <div class="table-wrap"><table class="paymore"><thead><tr><th class="left">Pay each month</th><th>Debt-free</th><th>Sooner by</th><th>Interest</th><th>You save</th></tr></thead><tbody>
        <tr><td class="left">${m0(monthly)} <span class="meta">now</span></td><td>${monthName(base.debtFree)}</td><td></td><td>${m0(base.interest)}</td><td></td></tr>
        ${PM.options.map((o) => `<tr class="${o === chosen ? 'sel' : ''}"><td class="left">${m0(monthly + o.extra)} <span class="meta">+${m0(o.extra)}${pcts.some((p) => Math.round(monthly * p) === o.extra) ? ` (${Math.round(o.extra / monthly * 100)}% more)` : ''}</span></td><td>${monthName(o.plan.debtFree)}</td><td>${yearsMonths(o.monthsSooner)}</td><td>${m0(o.plan.interest)}</td><td class="good-text">${m0(o.interestSaved)}</td></tr>`).join('')}
      </tbody></table></div>
      <div class="legend-row"><span><i style="background:${css('--series-1')}"></i>Paying ${m0(monthly)} a month</span>${chosen ? `<span><i style="background:${css('--series-2')}"></i>Paying ${m0(monthly + chosen.extra)}</span>` : ''}</div>
      <div class="chart-wrap"><canvas id="loanChart" aria-label="Total owed over time, now and paying more"></canvas></div>
      <p class="meta">Dates use today's interest rates; a floating rate can change them. Interest on government student loans can also be claimed as a tax credit (line 31900).</p>
    </div>

    ${L.map((l) => {
      const p = base.loans.find((x) => x.id === l.id) || {};
      const paid = l.original ? Math.max(0, Math.min(1, 1 - l.balance / l.original)) : null;
      return `<div class="card loan" data-loan="${l.id}">
        <div class="section-title"><div><h2>${esc(l.name)}</h2><p>${l.rate ? `${l.rate}% ${l.floating ? 'floating' : 'fixed'}, ${m2(l.balance * l.rate / 100 / 365)} a day in interest` : 'No interest'} · ${m2(l.payment)} a month</p></div>
          <button class="btn small ghost" data-loanedit="${l.id}">Edit</button></div>
        <div class="loan-grid">
          <div><div class="label">Owing today</div><div class="value">${m2(l.balance)}</div><div class="meta">${m2(l.balanceEntered)} on ${fmtDate(l.as_of)}${l.paidSince ? `, less ${m2(l.paidSince)} paid since` : ''}${l.interestSince >= 0.01 ? `, plus ${m2(l.interestSince)} interest` : ''}</div></div>
          <div><div class="label">Paid off</div><div class="value">${p.paidOff ? monthName(p.paidOff) : '—'}</div><div class="meta">${p.months ? `${yearsMonths(p.months)} of payments left` : ''}</div></div>
          <div><div class="label">Interest left</div><div class="value">${m0(p.interest || 0)}</div><div class="meta">at today's rate</div></div>
        </div>
        ${paid != null ? `<div class="progress"><div class="row"><span>${Math.round(paid * 100)}% paid off</span><span class="muted">${m0(l.original - l.balance)} of ${m0(l.original)}</span></div><div class="bar"><i style="width:${(paid * 100).toFixed(1)}%;background:${css('--series-3')}"></i></div></div>` : ''}
        ${(() => {
          if (!l.student || !l.rate) return '';
          const y = +today.slice(0, 4), I = interestPaidIn(l, d.transactions, y, today);
          if (!I.payments) return '';
          if (isUS()) return `<p class="loan-tax">Interest paid in ${y}: about <b>${m2(I.paid)}</b>${I.expected > I.paid + 0.5 ? ` so far, <b>${m2(I.expected)}</b> by Dec 31` : ''}. Up to $2,500 of it comes off your income (Schedule 1, student loan interest deduction), less at higher incomes and none when married filing separately. Use the figure on the lender's Form 1098-E.</p>`;
          // the credit rates from tax.js: federal plus the owner's province (BC when it isn't set, as in tax.js)
          const R = ratesFor(y), P = R.provinces[(d.users || []).find((u) => u.id === l.owner)?.province] || R.provinces.BC;
          return `<p class="loan-tax">Interest paid in ${y}: about <b>${m2(I.paid)}</b>${I.expected > I.paid + 0.5 ? ` so far, <b>${m2(I.expected)}</b> by Dec 31` : ''}. Claim it on your tax return (line 31900, interest paid on student loans); it's worth about <b>${m0(I.expected * (R.federal.credit + P.credit))}</b> off your tax. Use the exact figure from the lender's yearly interest statement.</p>`;
        })()}
        <p class="meta" style="margin-top:10px">${l.match ? `${loanPayments(l, d.transactions).length} payments found in your bank imports ("${esc(l.match)}").` : 'Add the words its bank payments say (Edit) to take them off the balance automatically.'} Update the amount owing now and then from the lender's site to keep it exact.</p>
        <div class="loan-edit" hidden>${loanForm(all.find((x) => x.id === l.id))}</div>
      </div>`;
    }).join('')}

    <div class="card"><h2>Add a loan</h2>${loanForm()}</div>`;

  const lbl = base.schedule.map((s) => s.month);
  const withExtra = chosen ? chosen.plan.schedule : [];
  makeChart($('#loanChart'), {
    type: 'line',
    data: { labels: ['Today', ...lbl.map((m) => monthName(m))], datasets: [
      { label: `Paying ${m0(monthly)}`, data: [owing, ...base.schedule.map((s) => s.total)], borderColor: css('--series-1'), backgroundColor: css('--series-1'), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4 },
      ...(chosen ? [{ label: `Paying ${m0(monthly + chosen.extra)}`, data: [owing, ...lbl.map((_, i) => (i < withExtra.length ? withExtra[i].total : i === withExtra.length ? 0 : null))], borderColor: css('--series-2'), backgroundColor: css('--series-2'), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4 }] : []),
    ] },
    options: chartOpts({ x: { ticks: { color: css('--text-secondary'), autoSkip: true, autoSkipPadding: 16, maxTicksLimit: 10, maxRotation: 0 } } }),
  });
  bindLoans(el);
}
function bindLoans(el) {
  const ex = $('#loanExtra', el);
  if (ex) ex.onchange = () => { state.loanExtra = Math.max(0, Math.round(+ex.value || 0)); renderLoans(); };
  $$('[data-loanedit]', el).forEach((b) => (b.onclick = () => { const box = $('.loan-edit', b.closest('.loan')); box.hidden = !box.hidden; }));
  $$('[data-loancancel]', el).forEach((b) => (b.onclick = () => { b.closest('.loan-edit').hidden = true; }));
  $$('[data-loandel]', el).forEach((b) => (b.onclick = () => { if (confirm('Delete this loan? Its bank payments stay; only the loan is removed from this page.')) act(async () => { await api(`/api/loans/${b.dataset.loandel}`, { method: 'DELETE' }); await reload(); }, 'Deleted'); }));
  $$('[data-loanform]', el).forEach((f) => (f.onsubmit = (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f)); v.floating = !!v.floating; v.student = !!v.student;
    const id = f.dataset.loanform;
    act(async () => { await api(id ? `/api/loans/${id}` : '/api/loans', { method: id ? 'PUT' : 'POST', body: JSON.stringify(v) }); await reload(); }, id ? 'Saved' : 'Loan added');
  }));
}

// ---------- phones ----------
let pairTimer = null;
const ago = (t) => { if (!t) return 'never'; const m = Math.round((Date.now() - new Date(t)) / 60e3); return m < 2 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : fmtDate(stampDay(t)); };
// The folder receipt photos and documents are saved in. Any folder this computer (or the NAS) can write to,
// so the archive can be opened in a file browser; files are named by date, store and amount.
async function loadFilesFolder() {
  const el = $('#filesBox'); if (!el) return;
  const F = await api('/api/files-folder');
  el.innerHTML = `<p><code>${esc(F.folder)}</code>${F.isStandard ? ' (with the rest of your data)' : ''}, in its <b>receipts</b> and <b>documents</b> folders. Files are named by date and store, like "2026-12-15 Corner Coffee 41.50.jpg".</p>
    <form id="filesForm" class="btn-row"><input name="folder" placeholder="${state.data?.desktop ? '/Users/you/Documents/Budget files' : '/receipts'}" aria-label="Folder to use" style="min-width:22em" required> <button class="btn">Move files there</button>${F.isStandard ? '' : ' <button type="button" class="btn ghost small" id="filesStd">Back to the data folder</button>'}</form>
    <p class="meta">${state.data?.desktop ? 'Any folder on this computer, typed in full.' : 'A folder inside the app, like /receipts: on a NAS, map one of your shares to it first (see the install guide).'} Files already saved are moved there and renamed; nothing else in the folder is touched.</p>`;
  const go = (body) => act(async () => { const r = await post('/api/files-folder', body); await loadFilesFolder(); return r; }).then((r) => toast(`Moved ${r.moved} file${r.moved === 1 ? '' : 's'}`));
  $('#filesForm').onsubmit = (e) => { e.preventDefault(); const folder = new FormData(e.target).get('folder'); if (confirm(`Move every receipt photo and document to ${folder}?`)) go({ folder }); };
  if ($('#filesStd')) $('#filesStd').onclick = () => { if (confirm('Move every receipt photo and document back to the data folder?')) go({ standard: true }); };
}

// The household's hosted plan (only when the hosted service takes payments): a line for Settings, a banner for the overview.
const DAY_MS = 86400e3;
function planLine(b) {
  if (!b) return '';
  if (b.state === 'free') return 'Hosted sync: free.';
  if (b.state === 'trial') return `Hosted sync: free trial until ${fmtDate(new Date(b.trialEndsAt).toISOString().slice(0, 10))}.`;
  if (b.state === 'paid') return `Hosted sync: paid until ${fmtDate(new Date(b.paidUntil).toISOString().slice(0, 10))}${b.renews ? ', renews automatically' : ", won't renew"}.`;
  return '';
}
function planBanner() {
  const S = state.sync; const b = S?.billing; if (!b || !S.accountUrl) return '';
  const link = `<a href="${esc(S.accountUrl)}" target="_blank" rel="noopener">Subscribe on the website →</a>`;
  if (b.state === 'paused') return `<div class="banner warn">Hosted sync is paused, so your other devices aren't getting changes from here. Everything here is safe, and changes are kept and sent once your household subscribes. ${link}</div>`;
  if (b.state === 'trial' && b.trialEndsAt - Date.now() < 5 * DAY_MS) return `<div class="banner">Hosted sync's free trial ends ${fmtDate(new Date(b.trialEndsAt).toISOString().slice(0, 10))}. It's CA$15 a year for the whole household. ${link}</div>`;
  return '';
}

// Your account: signed out, the sign-in / create-account form; signed in, how syncing is going and invites.
async function loadSync() {
  const el = $('#syncBox'); if (!el) return;
  const S = await api('/api/sync');
  state.sync = S;
  const here = state.data?.desktop ? 'this computer' : 'your server';
  if (!S.syncing) {
    el.innerHTML = `<p>Sign in to keep this budget on all your computers and phones. A new account starts with the budget on ${here}, and ${here} keeps a full copy${state.data?.desktop ? '' : ', so it stays a backup'}. Already have an account? Signing in here adds ${here} to your household.</p><div id="syncForm"></div>`;
    hostedForm($('#syncForm'), { defaultService: S.defaultService, heading: false, onDone: () => location.reload() });
    return;
  }
  if (S.needsSignIn) {
    // the service ended this computer's sign-in: usually the password was changed on another device
    el.innerHTML = `<p class="notice">Your account (<b>${esc(S.email)}</b>) signed ${here} out, usually because the password was changed. Type your account password to carry on syncing.</p>
      <form id="syncRe" class="btn-row"><input name="password" type="password" autocomplete="current-password" aria-label="Account password" placeholder="Account password" required> <button class="btn primary">Sign in again</button></form>
      <p><button type="button" class="btn ghost small" id="syncOut">Sign out of the account on ${here}</button></p>`;
    $('#syncRe').onsubmit = (e) => { e.preventDefault(); act(async () => { await post('/api/sync/reconnect', Object.fromEntries(new FormData(e.target))); await loadSync(); }, 'Signed in again'); };
    $('#syncOut').onclick = () => { if (confirm(`Sign out of your account on ${here}? The budget stays here as it is now.`)) act(async () => { await post('/api/sync/signout', {}); await loadSync(); }, 'Signed out'); };
    return;
  }
  const when = S.lastSync ? `synced ${ago(S.lastSync)}` : 'not synced yet';
  const b = S.billing;
  const paused = b?.state === 'paused';
  const subscribe = S.accountUrl ? `<a class="btn small" href="${esc(S.accountUrl)}" target="_blank" rel="noopener">${paused || b?.state === 'trial' ? 'Subscribe on the website' : 'Plan and billing on the website'}</a>` : '';
  el.innerHTML = `<p>Signed in as <b>${esc(S.email)}</b> · ${when}${S.pending ? ` · ${S.pending} change${S.pending === 1 ? '' : 's'} waiting to send` : ''}</p>
    ${paused ? `<p class="notice">Hosted sync is paused for your household${b.paidUntil ? '' : ' because the free trial ended'}. Changes from ${here} are kept and sent once it's paid (CA$15 a year for the whole household). Nothing here is lost.</p>` : ''}
    ${b && !paused ? `<p class="meta">${esc(planLine(b))}</p>` : ''}
    ${b && b.state !== 'free' && subscribe ? `<p class="btn-row">${subscribe}</p>` : ''}
    ${S.lastError ? `<p class="notice">Couldn't sync: ${esc(S.lastError)}</p>` : ''}
    <p class="meta">Sign in here and on your phones with this email and your account password.</p>
    <p class="btn-row"><input id="syncInvite" type="email" placeholder="Their email" aria-label="Email to invite"> <button type="button" class="btn" id="syncInv">Invite someone</button></p>
    <p class="btn-row"><button type="button" class="btn ghost small" id="syncNow">Sync now</button> <button type="button" class="btn ghost small" id="syncOut">Sign out of the account on ${here}</button></p>`;
  $('#syncNow').onclick = () => act(async () => { await post('/api/sync/now', {}); await reload(); await loadSync(); }, 'Synced');
  $('#syncInv').onclick = () => act(async () => { await post('/api/sync/invite', { email: $('#syncInvite').value }); $('#syncInvite').value = ''; }, 'Invite sent. They make an account from the email, then sign in.');
  $('#syncOut').onclick = () => { if (confirm(`Sign out of your account on ${here}? The budget stays here as it is now; changes from your other devices stop arriving.`)) act(async () => { await post('/api/sync/signout', {}); await loadSync(); }, 'Signed out'); };
}

async function loadPhones() {
  const el = $('#phoneList'); if (!el) return null;
  const r = await api('/api/devices');
  el.innerHTML = r.devices.length ? `<table class="cats"><tbody>${r.devices.map((d) => `<tr><td class="left">${esc(d.name)} <span class="meta">· ${esc(d.person)} · last used ${ago(d.last_seen)}</span></td><td><button class="btn small ghost" data-unpair="${d.id}">Remove</button></td></tr>`).join('')}</tbody></table>` : 'No phones paired yet.';
  $$('[data-unpair]', el).forEach((b) => (b.onclick = () => { if (confirm('Remove this phone? It will be signed out and need pairing again.')) act(async () => { await api(`/api/devices/${b.dataset.unpair}`, { method: 'DELETE' }); await loadPhones(); }, 'Removed'); }));
  return r;
}
async function startPairing() {
  clearInterval(pairTimer);
  const box = $('#pairBox'); box.hidden = false; box.textContent = 'Making a code…';
  let r;
  try { r = await post('/api/pair-codes', {}); } catch (e) { box.textContent = e.message; return; }
  const before = (await api('/api/devices')).devices.length;
  const code = `${r.payload.code.slice(0, 3)} ${r.payload.code.slice(3)}`;
  box.innerHTML = `<div class="pair-qr">${r.qr}</div>
    <div><p><b>On the phone:</b> open Household Budget and tap <b>Scan pairing code</b>, then point it at this code.</p>
    <p class="meta">Or type the code <b class="pair-code">${code}</b> with one of these addresses: ${r.payload.addresses.map(esc).join(', ') || 'none found'}</p>
    <p class="meta" id="pairLeft"></p><p><button class="btn small ghost" id="pairCancel">Cancel</button></p></div>`;
  $('#pairCancel').onclick = () => { clearInterval(pairTimer); box.hidden = true; api('/api/pair-codes', { method: 'DELETE' }).catch(() => {}); };
  const tick = async () => {
    if (!document.body.contains(box)) return clearInterval(pairTimer);
    const left = Math.round((r.expires - Date.now()) / 1000);
    if (left <= 0) { clearInterval(pairTimer); box.innerHTML = '<p>That code has expired.</p><p><button class="btn small" id="pairAgain">Make a new code</button></p>'; $('#pairAgain').onclick = () => startPairing(); return; }
    $('#pairLeft').textContent = `The code works once and expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}.`;
    if (left % 3 === 0) {
      const d = await loadPhones().catch(() => null);
      if (d && d.devices.length > before) { clearInterval(pairTimer); box.innerHTML = `<p class="ok-text">Paired: ${esc(d.devices[d.devices.length - 1].name)}. You're all set.</p>`; }
    }
  };
  tick(); pairTimer = setInterval(tick, 1000);
}

boot();

// Clicking the dimmed area around a pop-up closes it. Both the press and the release have to be
// outside, so selecting text inside and letting go outside doesn't close it.
for (const dlg of document.querySelectorAll('dialog.sheet')) {
  const outside = (e) => { const r = dlg.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
  let downOutside = false;
  dlg.addEventListener('mousedown', (e) => { downOutside = e.target === dlg && outside(e); });
  dlg.addEventListener('click', (e) => { if (downOutside && e.target === dlg && outside(e) && (!dlg.canClose || dlg.canClose())) dlg.close(); downOutside = false; });
}
