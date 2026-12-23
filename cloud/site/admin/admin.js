// The admin site: orders (from Paddle), households and gift codes. Cloudflare Access signs you in; the service
// checks that sign-in on every request.
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  function api(method, path, body) {
    var headers = { Accept: 'application/json', 'X-Requested-With': 'admin' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(path, { method: method, headers: headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' })
      .then(function (res) {
        return res.text().then(function (t) {
          var d = null; try { d = t ? JSON.parse(t) : {}; } catch (e) { d = null; }
          if (!res.ok || d === null) throw new Error((d && d.error) || (res.status === 403 || d === null ? 'Your sign-in has ended. Reload the page to sign in again.' : 'Something went wrong (' + res.status + ').'));
          return d;
        });
      }, function () { throw new Error("Couldn't reach the service. Check your connection."); });
  }

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (attrs[k] == null) return;
      if (k === 'text') n.textContent = attrs[k]; else if (k === 'class') n.className = attrs[k]; else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c != null && c !== false && c !== '') n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function td(kids, cls, label) { return el('td', { class: cls || null, 'data-label': label || null }, kids); }
  function sub(text) { return text ? el('span', { class: 'sub', text: text }) : null; }
  function badge(text, kind) { return el('span', { class: 'badge ' + (kind || 'b-muted'), text: text }); }
  function date(ms) { return ms ? new Date(ms).toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' }) : ''; }
  function money(minor, cur) {
    if (minor == null) return '';
    var n = Number(minor) / 100;
    try { return n.toLocaleString('en-CA', { style: 'currency', currency: cur || 'CAD' }); } catch (e) { return n.toFixed(2) + ' ' + (cur || ''); }
  }
  function say(box, text, error) { box.hidden = !text; box.className = 'alert' + (error ? ' alert-error' : ''); box.setAttribute('role', error ? 'alert' : 'status'); box.textContent = text || ''; }
  function top(text, error) { say($('#topMsg'), text, error); if (text) window.scrollTo({ top: 0, behavior: 'smooth' }); }
  function btn(label, cls) { return el('button', { class: 'btn btn-sm ' + (cls || 'btn-secondary'), type: 'button', text: label }); }
  function working(b, on, label) { if (on) { b.dataset.l = b.textContent; b.disabled = true; b.textContent = label || 'Working…'; } else { b.disabled = false; if (b.dataset.l) b.textContent = b.dataset.l; } }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  /* ---------- pages ---------- */
  function showTab() {
    var name = (location.hash || '#orders').slice(1);
    if (!$('#tab-' + name)) name = 'orders';
    ['orders', 'households', 'gifts'].forEach(function (t) {
      $('#tab-' + t).hidden = t !== name;
      var a = $('[data-tab="' + t + '"]');
      if (t === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    say($('#topMsg'), '');
  }
  window.addEventListener('hashchange', showTab);
  showTab();

  var state = { households: [], billing: true, orders: [], next: null, gifts: [] };
  function count(name, n) { $('[data-count="' + name + '"]').textContent = n == null ? '' : String(n); }

  /* ---------- summary (Orders page) ---------- */
  function stats() {
    var box = $('#stats'); box.innerHTML = '';
    var c = { trial: 0, paid: 0, free: 0, paused: 0 }, renewing = 0;
    state.households.forEach(function (h) { var s = h.billing ? h.billing.state : 'free'; c[s] = (c[s] || 0) + 1; if (s === 'paid' && h.billing.renews) renewing++; });
    var paidOrders = state.orders.filter(function (o) { return (o.status === 'completed' || o.status === 'paid') && !o.refunded; });
    var takings = paidOrders.reduce(function (a, o) { return a + Number(o.total || 0) - Number(o.tax || 0); }, 0);
    [['Paying households', c.paid], ['On trial', c.trial], ['Free', c.free], ['Paused', c.paused],
      ['Renewing a year', money(renewing * 1500, 'CAD')], ['Paid in, before tax', money(takings, 'CAD')]].forEach(function (x) {
      box.appendChild(el('div', { class: 'stat' }, [el('span', { class: 'k', text: x[0] }), el('span', { class: 'v', text: String(x[1]) })]));
    });
  }

  /* ---------- orders ---------- */
  var STATUS = { completed: ['Paid', 'b-ok'], paid: ['Paid', 'b-ok'], billed: ['Billed', 'b-blue'], past_due: ['Past due', 'b-warn'], canceled: ['Cancelled', 'b-bad'] };
  function orderRow(o) {
    var st = STATUS[o.status] || [o.status, 'b-muted'];
    var acts = td([], 'acts');
    if (o.status === 'completed' || o.status === 'paid') {
      var inv = btn('Invoice');
      inv.addEventListener('click', function () {
        working(inv, true, 'Opening…');
        var w = window.open('', '_blank');
        api('GET', '/api/orders/' + o.id + '/invoice').then(function (r) { working(inv, false); if (w) w.location = r.url; else location.href = r.url; },
          function (e) { working(inv, false); if (w) w.close(); top(e.message, true); });
      });
      acts.appendChild(inv);
      if (!o.refunded) { var ref = btn('Refund', 'btn-danger'); ref.addEventListener('click', function () { openRefund(o); }); acts.appendChild(ref); }
    }
    return el('tr', null, [
      td([el('strong', { text: date(o.at) }), sub(o.invoice ? 'Invoice ' + o.invoice : '')], 'nowrap'),
      td([o.customer ? (o.customer.name || o.customer.email) : 'Unknown', o.customer && o.customer.name ? sub(o.customer.email) : null], 'c-wide'),
      td([o.household ? (o.household.name || 'Deleted household') : '—'], 'c-wide', 'Household'),
      td([o.origin === 'subscription_recurring' ? 'Renewal' : o.subscription ? 'New subscription' : 'One-off'], 'c-wide', 'Kind'),
      td([money(o.total, o.currency), sub(o.tax && Number(o.tax) ? 'incl. tax ' + money(o.tax, o.currency) : '')], 'num c-wide'),
      td([badge(st[0], st[1]), o.refunded ? ' ' : null, o.refunded ? badge('Refunded ' + money(o.refunded, o.currency), 'b-bad') : null], 'c-side'),
      acts,
    ]);
  }
  function renderOrders() {
    var body = $('#orders'); body.innerHTML = '';
    state.orders.forEach(function (o) { body.appendChild(orderRow(o)); });
    $('#ordersEmpty').hidden = state.orders.length > 0;
    $('#ordersEmptyText').textContent = state.billing ? 'When someone subscribes, their payment shows up here.' : "Payments aren't set up on the service, so there are no orders.";
    $('#ordersLine').textContent = state.orders.length ? 'Showing ' + plural(state.orders.length, 'order') + ', newest first' + (state.next ? '. There are older ones.' : '.') : 'No orders yet.';
    $('#ordersMore').hidden = !state.next;
    count('orders', state.orders.length + (state.next ? '+' : ''));
    stats();
  }
  function loadOrders(more) {
    return api('GET', '/api/orders' + (more && state.next ? '?after=' + encodeURIComponent(state.next) : '')).then(function (r) {
      state.billing = r.billing;
      state.orders = more ? state.orders.concat(r.orders) : r.orders;
      state.next = r.next;
      renderOrders();
    });
  }
  $('#ordersMore').addEventListener('click', function () {
    var b = this; working(b, true, 'Loading…');
    loadOrders(true).then(function () { working(b, false); }, function (e) { working(b, false); top(e.message, true); });
  });

  var refunding = null;
  function openRefund(o) {
    refunding = o;
    $('#refundWhat').textContent = money(o.total, o.currency) + ' back to ' + (o.customer ? o.customer.email : 'the customer') + (o.household && o.household.name ? ' (' + o.household.name + ')' : '') + ', paid ' + date(o.at) + '.';
    var f = $('#refundForm');
    f.elements.stop.checked = !!o.subscription; f.elements.stop.disabled = !o.subscription;
    say($('#refundMsg'), '');
    $('#refundDlg').showModal();
  }
  $('#refundForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = this, b = $('button[type=submit]', f), o = refunding;
    working(b, true, 'Refunding…');
    api('POST', '/api/orders/' + o.id + '/refund', { reason: f.elements.reason.value, stop: f.elements.stop.checked, subscription: o.subscription || undefined }).then(function (r) {
      working(b, false); $('#refundDlg').close();
      top('Refund sent to Paddle' + (r.status === 'pending_approval' ? ' (waiting for their review, usually quick)' : '') + '.' + (r.stopped ? ' The subscription has ended.' : ''));
      setTimeout(function () { loadOrders(); loadHouseholds(); }, 2500);
    }, function (err) { working(b, false); say($('#refundMsg'), err.message, true); });
  });

  /* ---------- households ---------- */
  var PLAN = { trial: ['Trial', 'b-blue'], paid: ['Paid', 'b-ok'], free: ['Free', 'b-free'], paused: ['Paused', 'b-warn'] };
  function planText(h) {
    var b = h.billing; if (!b) return '';
    if (b.state === 'trial') return 'until ' + date(b.trialEndsAt);
    if (b.state === 'paid') return 'until ' + date(b.paidUntil) + (b.renews ? ', renews' : ", won't renew");
    if (b.state === 'free') return h.freeNote || '';
    return b.paidUntil ? 'paid until ' + date(b.paidUntil) : 'trial ended ' + date(b.trialEndsAt);
  }
  var freeing = null;
  function renderHouseholds() {
    var q = $('#hhSearch').value.trim().toLowerCase(), plan = $('#hhPlan').value;
    var list = state.households.filter(function (h) {
      if (plan && (!h.billing || h.billing.state !== plan)) return false;
      return !q || (h.name + ' ' + h.members.map(function (m) { return m.name + ' ' + m.email; }).join(' ')).toLowerCase().indexOf(q) >= 0;
    });
    var body = $('#households'); body.innerHTML = '';
    list.forEach(function (h) {
      var p = h.billing ? PLAN[h.billing.state] : ['No billing', 'b-muted'];
      var b = btn(h.free ? 'Undo free' : 'Make free for life');
      b.addEventListener('click', function () {
        if (!h.free) { freeing = h; $('#freeWhat').textContent = '"' + h.name + '" will sync free for good, whatever its trial or payments say.'; say($('#freeMsg'), ''); $('#freeDlg').showModal(); return; }
        if (!confirm('Stop "' + h.name + '" being free? It goes back to its trial, paid date or paused.')) return;
        working(b, true, 'Saving…');
        api('POST', '/api/households/' + encodeURIComponent(h.id), { free: false }).then(function () { top('"' + h.name + '" is no longer free.'); return loadHouseholds(); },
          function (e) { working(b, false); top(e.message, true); });
      });
      body.appendChild(el('tr', null, [
        td([el('strong', { text: h.name }), sub(h.mode === 'private' ? 'Private key' : 'Recoverable key')]),
        td(h.members.length ? h.members.map(function (m) { return el('span', { class: 'sub', text: m.name + ' · ' + m.email + (m.role === 'owner' ? ' (owner)' : '') }); }) : [sub('No members')], 'c-wide'),
        td([badge(p[0], p[1]), sub(planText(h))], 'c-side'),
        td([String(h.devices)], 'num', 'Devices'),
        td([(Math.round((h.storageBytes || 0) / 104857.6) / 10) + ' MB'], 'num', 'Storage'),
        td([date(h.createdAt)], 'nowrap', 'Since'),
        td([b], 'acts'),
      ]));
    });
    $('#hhEmpty').hidden = list.length > 0;
    $('#hhLine').textContent = list.length === state.households.length ? plural(state.households.length, 'household') : list.length + ' of ' + plural(state.households.length, 'household');
    count('households', state.households.length);
  }
  function loadHouseholds() {
    return api('GET', '/api/households').then(function (r) { state.households = r.households || []; renderHouseholds(); stats(); });
  }
  $('#hhSearch').addEventListener('input', renderHouseholds);
  $('#hhPlan').addEventListener('change', renderHouseholds);
  $('#freeForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = this, b = $('button[type=submit]', f), h = freeing;
    working(b, true, 'Saving…');
    api('POST', '/api/households/' + encodeURIComponent(h.id), { free: true, note: f.elements.note.value }).then(function () {
      working(b, false); $('#freeDlg').close(); top('"' + h.name + '" now syncs free for life.'); return loadHouseholds();
    }, function (err) { working(b, false); say($('#freeMsg'), err.message, true); });
  });

  /* ---------- gift codes ---------- */
  function renderGifts() {
    var body = $('#gifts'); body.innerHTML = '';
    state.gifts.forEach(function (c) {
      var copy = btn('Copy');
      copy.addEventListener('click', function () {
        navigator.clipboard.writeText(c.code).then(function () { copy.textContent = 'Copied'; setTimeout(function () { copy.textContent = 'Copy'; }, 1500); },
          function () { top('Copy failed: the code is ' + c.code); });
      });
      var del = btn('Delete', 'btn-danger');
      del.addEventListener('click', function () {
        if (!confirm('Delete gift code ' + c.code + '? Households that already used it stay free.')) return;
        api('DELETE', '/api/gift-codes/' + encodeURIComponent(c.code)).then(loadGifts, function (e) { top(e.message, true); });
      });
      body.appendChild(el('tr', null, [
        td([el('strong', { class: 'code', text: c.code }), sub('made ' + date(c.createdAt))], 'nowrap'),
        td([c.note || '—'], 'c-wide', 'For'),
        td([c.usesLeft > 0 ? String(c.usesLeft) : badge('Used up', 'b-muted')], 'num c-side'),
        td([c.usedBy || '—', sub(c.usedAt ? date(c.usedAt) : '')], 'c-wide nowrap', 'Used by'),
        td([copy, del], 'acts'),
      ]));
    });
    $('#giftsEmpty').hidden = state.gifts.length > 0;
    $('#giftsLine').textContent = state.gifts.length ? plural(state.gifts.length, 'code') : '';
    count('gifts', state.gifts.length);
  }
  function loadGifts() { return api('GET', '/api/gift-codes').then(function (r) { state.gifts = r.codes || []; renderGifts(); }); }
  $('#giftMake').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = this, b = $('button[type=submit]', f);
    working(b, true, 'Making…');
    api('POST', '/api/gift-codes', { note: f.elements.note.value, uses: Number(f.elements.uses.value || 1) }).then(function (r) {
      working(b, false); f.reset();
      say($('#giftMsg'), 'New code ' + r.code + (r.note ? ' for ' + r.note : '') + '. Send it to them; they type it under "Hosted sync plan" on Your account.');
      return loadGifts();
    }, function (err) { working(b, false); say($('#giftMsg'), err.message, true); });
  });

  $$('dialog [data-close]').forEach(function (b) { b.addEventListener('click', function () { b.closest('dialog').close(); }); });

  /* ---------- start ---------- */
  api('GET', '/api/me').then(function (r) { $('#who').textContent = r.email; }, function (e) { $('#who').textContent = ''; top(e.message, true); });
  [loadHouseholds(), loadOrders(), loadGifts()].forEach(function (p) { p.catch(function (e) { top(e.message, true); }); });
})();
