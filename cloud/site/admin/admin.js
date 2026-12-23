// The admin site: orders (from Paddle), households and gift codes. Cloudflare Access signs you in;
// the service checks that sign-in on every request.
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };

  function api(method, path, body) {
    var headers = { Accept: 'application/json', 'X-Requested-With': 'admin' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(path, { method: method, headers: headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' })
      .then(function (res) {
        return res.text().then(function (t) {
          var d = null; try { d = t ? JSON.parse(t) : {}; } catch (e) { d = null; }
          if (!res.ok) throw new Error((d && d.error) || (res.status === 403 ? 'Your sign-in has ended. Reload the page to sign in again.' : 'Something went wrong (' + res.status + ').'));
          return d || {};
        });
      }, function () { throw new Error("Couldn't reach the service. Check your connection."); });
  }

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k]; else if (k === 'class') n.className = attrs[k]; else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c != null && c !== false) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function td(kids, cls) { return el('td', cls ? { class: cls } : null, kids); }
  function sub(text) { return text ? el('span', { class: 'sub', text: text }) : null; }
  function date(ms) { return ms ? new Date(ms).toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' }) : ''; }
  function money(minor, cur) {
    if (minor == null) return '';
    var n = Number(minor) / 100;
    try { return n.toLocaleString('en-CA', { style: 'currency', currency: cur || 'CAD' }); } catch (e) { return n.toFixed(2) + ' ' + (cur || ''); }
  }
  function msg(node, text, kind) { node.className = 'msg ' + (kind || 'error'); node.textContent = text || ''; }
  function btn(label, cls) { return el('button', { class: 'btn small ' + (cls || 'ghost'), type: 'button', text: label }); }
  function working(b, on, label) { if (on) { b.dataset.l = b.textContent; b.disabled = true; b.textContent = label || 'Working...'; } else { b.disabled = false; b.textContent = b.dataset.l || b.textContent; } }

  /* ---------- tabs ---------- */
  function showTab() {
    var name = (location.hash || '#orders').slice(1);
    if (!$('#tab-' + name)) name = 'orders';
    ['orders', 'households', 'gifts'].forEach(function (t) {
      $('#tab-' + t).hidden = t !== name;
      var a = $('[data-tab="' + t + '"]');
      if (t === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
  }
  window.addEventListener('hashchange', showTab);
  showTab();

  /* ---------- summary ---------- */
  var state = { households: [], billing: false, orders: [], next: null, gifts: [] };
  function tiles() {
    var t = $('#tiles'); t.innerHTML = '';
    var c = { trial: 0, paid: 0, free: 0, paused: 0 }, renewing = 0;
    state.households.forEach(function (h) { var s = h.billing ? h.billing.state : 'free'; c[s] = (c[s] || 0) + 1; if (s === 'paid' && h.billing.renews) renewing++; });
    [['Households', state.households.length], ['Paying', c.paid], ['On trial', c.trial], ['Free', c.free], ['Paused', c.paused],
      ['Renewing yearly', renewing ? money(renewing * 1500, 'CAD') : money(0, 'CAD')]].forEach(function (x) {
      t.appendChild(el('div', { class: 'tile' }, [el('div', { class: 'k', text: x[0] }), el('div', { class: 'v', text: String(x[1]) })]));
    });
  }

  /* ---------- orders ---------- */
  var STATUS = { completed: ['Paid', 'good'], paid: ['Paid', 'good'], billed: ['Billed', ''], past_due: ['Past due', 'warn'], canceled: ['Cancelled', 'bad'] };
  function orderRow(o) {
    var st = STATUS[o.status] || [o.status, ''];
    var pills = [el('span', { class: 'pill ' + st[1], text: st[0] })];
    if (o.refunded) pills.push(' ', el('span', { class: 'pill bad', text: 'Refunded ' + money(o.refunded, o.currency) }));
    var acts = td([], 'acts');
    if (o.invoice || o.status === 'completed' || o.status === 'paid') {
      var inv = btn('Invoice');
      inv.addEventListener('click', function () {
        working(inv, true, 'Opening...');
        var w = window.open('', '_blank');
        api('GET', '/api/orders/' + o.id + '/invoice').then(function (r) { working(inv, false); if (w) w.location = r.url; else location.href = r.url; },
          function (e) { working(inv, false); if (w) w.close(); msg($('#topMsg'), e.message); });
      });
      acts.appendChild(inv);
    }
    if ((o.status === 'completed' || o.status === 'paid') && !o.refunded) {
      var ref = btn('Refund');
      ref.addEventListener('click', function () { openRefund(o); });
      acts.appendChild(ref);
    }
    return el('tr', null, [
      td([date(o.at), sub(o.invoice)]),
      td([o.customer ? (o.customer.name || o.customer.email) : 'Unknown', o.customer && o.customer.name ? sub(o.customer.email) : null]),
      td([o.household ? (o.household.name || 'Deleted household') : '']),
      td([o.origin === 'subscription_recurring' ? 'Renewal' : o.subscription ? 'New subscription' : 'One-off']),
      td([money(o.total, o.currency), sub(o.tax && Number(o.tax) ? 'tax ' + money(o.tax, o.currency) : '')], 'num'),
      td(pills), acts,
    ]);
  }
  function renderOrders() {
    var body = $('#orders'); body.innerHTML = '';
    state.orders.forEach(function (o) { body.appendChild(orderRow(o)); });
    $('#ordersEmpty').hidden = state.orders.length > 0;
    $('#ordersEmpty').textContent = state.billing ? 'No orders yet.' : 'Payments are not set up on the service yet, so there are no orders.';
    $('#ordersMore').hidden = !state.next;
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
    var b = this; working(b, true, 'Loading...');
    loadOrders(true).then(function () { working(b, false); }, function (e) { working(b, false); msg($('#topMsg'), e.message); });
  });

  var refunding = null;
  function openRefund(o) {
    refunding = o;
    $('#refundWhat').textContent = money(o.total, o.currency) + ' to ' + (o.customer ? o.customer.email : 'the customer') + (o.household && o.household.name ? ' (' + o.household.name + ')' : '') + ', paid ' + date(o.at) + '.';
    var f = $('#refundForm');
    f.elements.stop.checked = !!o.subscription; f.elements.stop.disabled = !o.subscription;
    msg($('.msg', f), '');
    $('#refundDlg').showModal();
  }
  $('#refundDlg [data-close]').addEventListener('click', function () { $('#refundDlg').close(); });
  $('#refundForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = this, b = $('button[type=submit]', f), o = refunding;
    working(b, true, 'Refunding...');
    api('POST', '/api/orders/' + o.id + '/refund', { reason: f.elements.reason.value, stop: f.elements.stop.checked, subscription: o.subscription || undefined }).then(function (r) {
      working(b, false);
      $('#refundDlg').close();
      msg($('#topMsg'), 'Refund sent to Paddle' + (r.status === 'pending_approval' ? ' (waiting for their review, usually quick)' : '') + '.' + (r.stopped ? ' The subscription has ended.' : ''), 'ok');
      setTimeout(function () { loadOrders(); loadHouseholds(); }, 2500);
    }, function (err) { working(b, false); msg($('.msg', f), err.message); });
  });

  /* ---------- households ---------- */
  var PLAN = { trial: ['Trial', ''], paid: ['Paid', 'good'], free: ['Free', 'good'], paused: ['Paused', 'warn'] };
  function planText(h) {
    var b = h.billing; if (!b) return '';
    if (b.state === 'trial') return 'until ' + date(b.trialEndsAt);
    if (b.state === 'paid') return 'until ' + date(b.paidUntil) + (b.renews ? ', renews' : ", won't renew");
    if (b.state === 'free') return h.freeNote || '';
    return b.paidUntil ? 'paid until ' + date(b.paidUntil) : 'trial ended ' + date(b.trialEndsAt);
  }
  function renderHouseholds() {
    var q = $('#hhSearch').value.trim().toLowerCase();
    var list = state.households.filter(function (h) {
      return !q || (h.name + ' ' + h.members.map(function (m) { return m.name + ' ' + m.email; }).join(' ')).toLowerCase().indexOf(q) >= 0;
    });
    var body = $('#households'); body.innerHTML = '';
    list.forEach(function (h) {
      var p = h.billing ? PLAN[h.billing.state] : ['No billing', ''];
      var b = btn(h.free ? 'Undo free' : 'Make free for life');
      b.addEventListener('click', function () {
        var payload = { free: !h.free };
        if (payload.free) {
          var note = prompt('Make "' + h.name + '" free for life. Note for yourself (who it is):', 'Family');
          if (note === null) return; payload.note = note;
        } else if (!confirm('Stop "' + h.name + '" being free? It goes back to its trial, paid date or paused.')) return;
        working(b, true, 'Saving...');
        api('POST', '/api/households/' + encodeURIComponent(h.id), payload).then(loadHouseholds, function (e) { working(b, false); msg($('#topMsg'), e.message); });
      });
      body.appendChild(el('tr', null, [
        td([el('strong', { text: h.name }), sub(h.mode === 'private' ? 'Private key' : 'Recoverable key')]),
        td(h.members.length ? h.members.map(function (m) { return el('span', { class: 'sub', text: m.name + ' <' + m.email + '>' + (m.role === 'owner' ? ' · owner' : '') }); }) : [sub('No members')]),
        td([el('span', { class: 'pill ' + p[1], text: p[0] }), sub(planText(h))]),
        td([String(h.devices)], 'num'),
        td([(Math.round((h.storageBytes || 0) / 104857.6) / 10) + ' MB'], 'num'),
        td([date(h.createdAt)]),
        td([b], 'acts'),
      ]));
    });
    $('#hhEmpty').hidden = list.length > 0;
  }
  function loadHouseholds() {
    return api('GET', '/api/households').then(function (r) { state.households = r.households || []; renderHouseholds(); tiles(); });
  }
  $('#hhSearch').addEventListener('input', renderHouseholds);

  /* ---------- gift codes ---------- */
  function renderGifts() {
    var body = $('#gifts'); body.innerHTML = '';
    state.gifts.forEach(function (c) {
      var copy = btn('Copy');
      copy.addEventListener('click', function () { navigator.clipboard.writeText(c.code).then(function () { copy.textContent = 'Copied'; setTimeout(function () { copy.textContent = 'Copy'; }, 1500); }); });
      var del = btn('Delete');
      del.addEventListener('click', function () {
        if (!confirm('Delete gift code ' + c.code + '? Households that already used it stay free.')) return;
        api('DELETE', '/api/gift-codes/' + encodeURIComponent(c.code)).then(loadGifts, function (e) { msg($('#topMsg'), e.message); });
      });
      body.appendChild(el('tr', null, [
        td([el('span', { class: 'code', text: c.code })]), td([c.note || '']), td([String(c.usesLeft)], 'num'),
        td([c.usedBy || '', sub(c.usedAt ? date(c.usedAt) : '')]), td([date(c.createdAt)]), td([copy, del], 'acts'),
      ]));
    });
    $('#giftsEmpty').hidden = state.gifts.length > 0;
  }
  function loadGifts() { return api('GET', '/api/gift-codes').then(function (r) { state.gifts = r.codes || []; renderGifts(); }); }
  $('#giftMake').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = this, b = $('button', f), m = $('.msg', f);
    working(b, true, 'Making...');
    api('POST', '/api/gift-codes', { note: f.elements.note.value, uses: Number(f.elements.uses.value || 1) }).then(function (r) {
      working(b, false); f.reset();
      msg(m, 'New code ' + r.code + (r.note ? ' for ' + r.note : '') + '. Send it to them; they type it under "Hosted sync plan" on Your account.', 'ok');
      loadGifts();
    }, function (err) { working(b, false); msg(m, err.message); });
  });

  /* ---------- start ---------- */
  api('GET', '/api/me').then(function (r) { $('#who').textContent = r.email; }, function () {});
  [loadHouseholds(), loadOrders(), loadGifts()].forEach(function (p) { p.catch(function (e) { msg($('#topMsg'), e.message); }); });
})();
