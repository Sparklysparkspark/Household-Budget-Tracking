// The Wrapped screen: one card at a time, like stories. Tap the right side (or →) for the next card,
// the left side (or ←) to go back, hold to pause. "See them all" lists every card on one page.

import { scene } from './wrapped-fx.js?v=1';

const STEP_MS = 9000;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fmt(v, f, money) {
  if (v == null) return '';
  if (f === 'money') return money(v);
  if (f === 'dec1') return (Math.round(v * 10) / 10).toLocaleString('en-CA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return Math.round(v).toLocaleString('en-CA');
}

function slideHtml(s, money, i, n, fx = false) {
  const sc = fx ? scene(s) : null;
  const list = s.list ? `<ol class="wr-list">${s.list.map((l, k) => `<li><span class="wr-rank">${k + 1}</span><span class="wr-label">${esc(l.label)}</span><span class="wr-val">${fmt(l.value, l.fmt, money)}${l.unit ? `<small>${l.unit === '%' ? '%' : ` ${esc(l.unit)}`}</small>` : ''}</span></li>`).join('')}</ol>` : '';
  // long numbers ($143,678) shrink to fit the card's width: the size comes from the finished number's length
  const big = s.value != null ? `<p class="wr-big"><span class="wr-num" style="--chars:${fmt(s.value, s.fmt, money).length}" data-to="${s.value}" data-fmt="${s.fmt}" aria-hidden="true">${fmt(s.value, s.fmt, money)}</span><span class="sr-only">${fmt(s.value, s.fmt, money)}</span>${s.unit ? `<span class="wr-unit">${esc(s.unit)}</span>` : ''}</p>` : '';
  const sum = s.summary ? `<div class="wr-sum">
      <div><h4>Top shops</h4><ol>${s.summary.shops.map((x) => `<li>${esc(x)}</li>`).join('')}</ol></div>
      <div><h4>Top categories</h4><ol>${s.summary.cats.map((x) => `<li>${esc(x)}</li>`).join('')}</ol></div>
      ${s.summary.saved != null ? `<div><h4>Saved</h4><p>${s.summary.saved}%</p></div>` : `<div><h4>Purchases</h4><p>${s.summary.purchases.toLocaleString('en-CA')}</p></div>`}
      <div><h4>No-spend days</h4><p>${s.summary.nospend.toLocaleString('en-CA')}</p></div>
    </div>` : '';
  return `<article class="wr-slide wr-t${s.theme}${s.summary ? ' wr-summary' : ''}${sc?.bottom ? ' wr-top' : ''}" data-id="${esc(s.id)}" aria-roledescription="card" aria-label="Card ${i + 1} of ${n}">
    <div class="wr-blob a" aria-hidden="true"></div><div class="wr-blob b" aria-hidden="true"></div>
    ${sc ? `<div class="wr-fx ${sc.cls}" aria-hidden="true">${sc.html}</div>` : ''}
    <div class="wr-body">
      <p class="wr-kicker">${esc(s.kicker)}</p>
      ${s.summary ? `${big}<p class="wr-text">${esc(s.body)}</p><h2 class="wr-title">${esc(s.title)}</h2>${sum}` : `${big}${s.title ? `<h2 class="wr-title">${esc(s.title)}</h2>` : ''}<p class="wr-text">${esc(s.body)}</p>${list}`}
      ${s.note ? `<p class="wr-note">${esc(s.note)}</p>` : ''}
    </div>
  </article>`;
}

// numbers count up when their card shows
function countUp(el, money) {
  const n = el.querySelector('.wr-num');
  if (!n || reduced()) return;
  const to = +n.dataset.to, f = n.dataset.fmt, t0 = performance.now(), dur = 1400;
  const tick = (now) => {
    if (!n.isConnected) return;
    const p = Math.min(1, (now - t0) / dur), e = 1 - (1 - p) ** 3;
    n.textContent = fmt(to * e, f, money);
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

let keyHandler = null;

/** Draws the year's Wrapped into `el`. w: what wrapped() returned. */
export function showWrapped(el, w, { money, view = 'story', onView }) {
  if (keyHandler) { document.removeEventListener('keydown', keyHandler); keyHandler = null; }
  if (!w.enough) {
    el.innerHTML = `<div class="card"><h2>${w.year} Wrapped</h2><p class="meta">Not enough purchases in ${w.year} yet. Come back once a few months of spending are in.</p></div>`;
    return;
  }
  const n = w.slides.length;
  const head = `<div class="wr-head"><h2>Your ${w.year} Wrapped</h2><div class="seg" role="group" aria-label="View">
      <button type="button" class="btn small ${view === 'story' ? 'primary' : ''}" data-view="story" aria-pressed="${view === 'story'}">Play</button>
      <button type="button" class="btn small ${view === 'all' ? 'primary' : ''}" data-view="all" aria-pressed="${view === 'all'}">See them all</button></div></div>`;
  if (view === 'all') {
    el.innerHTML = `${head}<div class="wr-grid">${w.slides.map((s, i) => slideHtml(s, money, i, n)).join('')}</div>`;
    el.querySelectorAll('[data-view]').forEach((b) => (b.onclick = () => onView(b.dataset.view)));
    return;
  }
  el.innerHTML = `${head}<div class="wr-stage">
    <div class="wr-phone" tabindex="0" role="region" aria-roledescription="story" aria-label="Wrapped, ${n} cards. Left and right arrows move between them, space pauses.">
      <div class="wr-bars" aria-hidden="true">${w.slides.map(() => '<span><i></i></span>').join('')}</div>
      <div class="wr-view" aria-live="polite"></div>
      <button type="button" class="wr-tap prev" aria-label="Previous card"></button>
      <button type="button" class="wr-tap next" aria-label="Next card"></button>
    </div>
    <div class="wr-controls">
      <button type="button" class="btn small" id="wrPrev" aria-label="Previous card">‹</button>
      <button type="button" class="btn small" id="wrPause">Pause</button>
      <button type="button" class="btn small" id="wrNext" aria-label="Next card">›</button>
      <span class="meta" id="wrCount" aria-hidden="true"></span>
    </div></div>`;
  el.querySelectorAll('[data-view]').forEach((b) => (b.onclick = () => onView(b.dataset.view)));

  const view$ = el.querySelector('.wr-view'), bars = [...el.querySelectorAll('.wr-bars i')];
  let i = 0, paused = reduced(), held = false, started = 0, elapsed = 0, raf = 0;
  const pauseBtn = el.querySelector('#wrPause'), phone = el.querySelector('.wr-phone');
  const freeze = () => phone.classList.toggle('paused', paused || held);
  const setPaused = (p) => { paused = p; freeze(); pauseBtn.textContent = p ? 'Play' : 'Pause'; if (!p) started = performance.now() - elapsed; };
  const show = (k) => {
    i = Math.max(0, Math.min(n - 1, k));
    view$.innerHTML = slideHtml(w.slides[i], money, i, n, true);
    countUp(view$, money);
    bars.forEach((b, j) => (b.style.width = j < i ? '100%' : '0%'));
    el.querySelector('#wrCount').textContent = `${i + 1} / ${n}`;
    elapsed = 0; started = performance.now();
  };
  const loop = (now) => {
    if (!el.isConnected || el.closest('[hidden]') || !view$.isConnected) return; // left the tab
    if (!paused && !held) {
      elapsed = now - started;
      bars[i].style.width = `${Math.min(100, (elapsed / STEP_MS) * 100)}%`;
      if (elapsed >= STEP_MS) { if (i < n - 1) show(i + 1); else setPaused(true); }
    } else started = now - elapsed;
    raf = requestAnimationFrame(loop);
  };
  const next = () => (i < n - 1 ? show(i + 1) : setPaused(true));
  const prev = () => show(i - 1);
  el.querySelector('.wr-tap.next').onclick = next;
  el.querySelector('.wr-tap.prev').onclick = prev;
  el.querySelector('#wrNext').onclick = next;
  el.querySelector('#wrPrev').onclick = prev;
  pauseBtn.onclick = () => setPaused(!paused);
  phone.addEventListener('focusin', (e) => { if (!paused && e.target.matches(':focus-visible')) setPaused(true); });
  let downAt = 0;
  phone.addEventListener('pointerdown', () => { downAt = performance.now(); held = true; freeze(); });
  const up = () => { held = false; freeze(); };
  phone.addEventListener('pointerup', up); phone.addEventListener('pointercancel', up); phone.addEventListener('pointerleave', up);
  // a long press only pauses: don't also move on
  phone.addEventListener('click', (e) => { if (performance.now() - downAt > 400) { e.stopPropagation(); e.preventDefault(); } }, true);
  keyHandler = (e) => {
    if (!el.isConnected || el.closest('[hidden]')) return;
    if (e.target.closest('input, select, textarea')) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
    else if (e.key === ' ' && e.target.closest('.wr-phone')) { e.preventDefault(); setPaused(!paused); }
  };
  document.addEventListener('keydown', keyHandler);
  setPaused(paused);
  show(0);
  cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
}
