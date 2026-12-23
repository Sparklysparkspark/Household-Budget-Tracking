// Household Budget website: small helpers shared by every page.
// - header border once you scroll
// - the visitor's platform, to point download buttons at the right file
// - account pages: talk to the service API (same origin) with a bearer token kept in sessionStorage
(function () {
  'use strict';

  var TOKEN_KEY = 'hb.token';
  var DEVICE_KEY = 'hb.device';
  var RELEASES = 'https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ---------- header ---------- */
  var header = $('.site-header');
  if (header) {
    var onScroll = function () { header.classList.toggle('scrolled', window.scrollY > 4); };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  /* ---------- session ---------- */
  function token() { try { return sessionStorage.getItem(TOKEN_KEY); } catch (e) { return null; } }
  function setSession(t, deviceId) {
    try {
      sessionStorage.setItem(TOKEN_KEY, t);
      if (deviceId != null) sessionStorage.setItem(DEVICE_KEY, String(deviceId));
    } catch (e) { /* private mode: the page still works until it's closed */ }
  }
  function clearSession() {
    try { sessionStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(DEVICE_KEY); } catch (e) { /* ignore */ }
  }
  function myDeviceId() { try { return sessionStorage.getItem(DEVICE_KEY); } catch (e) { return null; } }

  // signed in: the header's "Sign in" becomes "Your account"
  if (token()) {
    $$('[data-account-link]').forEach(function (a) { a.textContent = 'Account'; a.href = 'account.html'; });
  }

  /* ---------- platform ---------- */
  function detectPlatform() {
    var ua = navigator.userAgent || '';
    var p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    if (/android/i.test(ua)) return 'android';
    if (/iPhone|iPad|iPod/.test(ua) || (/Mac/.test(p) && navigator.maxTouchPoints > 1)) return 'iphone';
    if (/Win/i.test(p) || /Windows/.test(ua)) return 'windows';
    if (/Mac/i.test(p) || /Macintosh/.test(ua)) return isIntelMac() ? 'mac-intel' : 'mac';
    if (/Linux|X11|CrOS/i.test(p + ua)) return 'linux';
    return null;
  }
  // Browsers don't say which chip a Mac has. The graphics name usually does ("Apple M2" vs "Intel ...").
  function isIntelMac() {
    try {
      var gl = document.createElement('canvas').getContext('webgl');
      var ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      var r = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
      return /Intel|AMD|Radeon/i.test(r) && !/Apple/i.test(r);
    } catch (e) { return false; }
  }

  var PLATFORMS = {
    mac: { label: 'Mac with Apple chip', file: 'Household-Budget-Mac-AppleChip.dmg', note: 'M1 and newer. Signed and checked by Apple.', group: 'mac', icon: 'apple' },
    'mac-intel': { label: 'Mac with Intel chip', file: 'Household-Budget-Mac-Intel.dmg', note: 'Older Macs with an Intel processor.', group: 'mac', icon: 'apple' },
    windows: { label: 'Windows', file: 'Household-Budget-Windows-Setup.exe', note: 'Windows 10 and 11.', group: 'windows', icon: 'windows' },
    linux: { label: 'Linux', file: 'Household-Budget-Linux.AppImage', note: 'Runs on most Linux systems. A .deb is below for Debian and Ubuntu.', group: 'linux', icon: 'linux' },
    android: { label: 'Android phone', file: 'Household-Budget-Android.apk', note: 'Android 8 or newer. Open the file on your phone to install it.', group: 'phones', icon: 'android' },
    iphone: { label: 'iPhone', file: null, note: 'The iPhone app is coming to the App Store soon. In the meantime, get the computer app below.', group: 'phones', icon: 'apple' }
  };

  var platform = detectPlatform();

  // download page: a big button for this visitor and a highlight on their group
  var picked = $('[data-picked]');
  if (picked && platform && PLATFORMS[platform]) {
    var info = PLATFORMS[platform];
    $('[data-picked-title]', picked).textContent = 'For your ' + info.label;
    $('[data-picked-note]', picked).textContent = info.note;
    var icon = $('#icon-' + info.icon);
    if (icon) $('[data-picked-icon]', picked).innerHTML = icon.innerHTML;
    var btn = $('[data-picked-btn]', picked);
    if (info.file) {
      btn.href = RELEASES + info.file;
      $('span', btn).textContent = 'Download';
    } else {
      btn.outerHTML = '<span class="soon">App Store (coming soon)</span>';
    }
    picked.hidden = false;
    var group = $('[data-group="' + info.group + '"]');
    if (group) {
      group.classList.add('is-yours');
      var h = $('h2', group);
      if (h) { var tag = document.createElement('span'); tag.className = 'yours'; tag.textContent = 'Your device'; h.appendChild(tag); }
    }
  }

  /* ---------- API ---------- */
  function api(method, path, body) {
    var headers = { 'Accept': 'application/json' };
    var t = token();
    if (t) headers['Authorization'] = 'Bearer ' + t;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(path, { method: method, headers: headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' })
      .then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try { data = text ? JSON.parse(text) : {}; } catch (e) { data = null; }
          if (!res.ok) {
            var err = new Error((data && data.error) || 'Something went wrong (' + res.status + '). Please try again.');
            err.status = res.status;
            throw err;
          }
          return data || {};
        });
      }, function () {
        throw new Error("Couldn't reach the service. Check your connection and try again.");
      });
  }

  function params() { return new URLSearchParams(location.search); }

  // only follow "next" links back into this site
  function safeNext(fallback) {
    var n = params().get('next');
    if (n && /^[a-z0-9-]+\.html(\?[^#]*)?$/i.test(n)) return n;
    return fallback;
  }

  function showMsg(el, text, kind) {
    if (!el) return;
    el.className = 'msg ' + (kind || 'error');
    el.textContent = text || '';
    if (text) el.setAttribute('role', kind === 'ok' ? 'status' : 'alert');
  }

  // run a request from a form: button disabled and busy until it's done; errors shown in the form's .msg
  function busy(btn, on, label) {
    if (!btn) return;
    if (on) {
      btn.dataset.label = btn.innerHTML;
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      btn.innerHTML = '<span class="spinner" aria-hidden="true"></span> ' + (label || 'Working...');
    } else {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      if (btn.dataset.label) btn.innerHTML = btn.dataset.label;
    }
  }

  function onSubmit(form, handler) {
    if (!form) return;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = $('button[type=submit]', form);
      var msg = $('.msg', form);
      showMsg(msg, '');
      busy(btn, true, btn && btn.dataset.busy);
      Promise.resolve()
        .then(function () { return handler(new FormData(form), form); })
        .then(function () { busy(btn, false); }, function (err) {
          busy(btn, false);
          showMsg(msg, err && err.message ? err.message : String(err));
        });
    });
  }

  function deviceName() {
    var map = { mac: 'Mac', 'mac-intel': 'Mac', windows: 'Windows', linux: 'Linux', android: 'Android', iphone: 'iPhone' };
    return 'Web browser' + (platform ? ' on ' + map[platform] : '');
  }

  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k === 'class') n.className = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }

  function fmtDate(v) {
    if (!v) return '';
    var d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
    if (isNaN(d)) return '';
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  /* ---------- pages ---------- */
  var page = document.body.getAttribute('data-page');

  if (page === 'signin') {
    if (params().get('reset') === '1') showMsg($('#signinForm .msg'), 'Your password is changed. Sign in with the new one.', 'ok');
    if (params().get('verified') === '1') showMsg($('#signinForm .msg'), 'Your email is confirmed. You can sign in now.', 'ok');
    var next = safeNext('account.html');
    var up = $('[data-signup-link]');
    if (up && next !== 'account.html') up.href = 'signup.html?next=' + encodeURIComponent(next);
    onSubmit($('#signinForm'), function (fd) {
      return api('POST', '/v1/login', {
        email: String(fd.get('email') || '').trim(),
        password: String(fd.get('password') || ''),
        device: { name: deviceName(), kind: 'desktop' }
      }).then(function (res) {
        // The login reply can include the household key (Recoverable mode). The website never needs it,
        // so it is not kept anywhere.
        setSession(res.token, res.device && res.device.id);
        location.href = next;
      });
    });
  }

  if (page === 'signup') {
    onSubmit($('#signupForm'), function (fd, form) {
      var pw = String(fd.get('password') || '');
      if (pw !== String(fd.get('password2') || '')) throw new Error("The two passwords don't match.");
      var email = String(fd.get('email') || '').trim();
      return api('POST', '/v1/signup', { name: String(fd.get('name') || '').trim(), email: email, password: pw })
        .then(function () {
          form.hidden = true;
          $('[data-sent-to]').textContent = email;
          $('#signupDone').hidden = false;
          var inLink = $('[data-signin-next]');
          var nx = safeNext(null);
          if (inLink && nx) inLink.href = 'signin.html?next=' + encodeURIComponent(nx);
          $('#signupDone [tabindex]').focus();
        });
    });
  }

  if (page === 'forgot') {
    onSubmit($('#forgotForm'), function (fd, form) {
      var email = String(fd.get('email') || '').trim();
      return api('POST', '/v1/password/forgot', { email: email }).then(function () {
        form.hidden = true;
        $('[data-sent-to]').textContent = email;
        $('#forgotDone').hidden = false;
        $('#forgotDone [tabindex]').focus();
      });
    });
  }

  if (page === 'reset') {
    var resetToken = params().get('token');
    if (!resetToken) {
      $('#resetForm').hidden = true;
      $('#resetMissing').hidden = false;
    }
    onSubmit($('#resetForm'), function (fd) {
      var pw = String(fd.get('password') || '');
      if (pw !== String(fd.get('password2') || '')) throw new Error("The two passwords don't match.");
      return api('POST', '/v1/password/reset', { token: resetToken, password: pw }).then(function () {
        clearSession();
        location.href = 'signin.html?reset=1';
      });
    });
  }

  if (page === 'verify') {
    var vToken = params().get('token');
    var setState = function (id) { $$('[data-state]').forEach(function (n) { n.hidden = n.getAttribute('data-state') !== id; }); };
    if (!vToken) setState('missing');
    else {
      setState('working');
      api('POST', '/v1/verify', { token: vToken }).then(function () { setState('done'); }, function (err) {
        $('[data-verify-error]').textContent = err.message;
        setState('failed');
      });
    }
  }

  if (page === 'invite') {
    var iToken = params().get('token');
    if (!iToken) {
      $('[data-state="missing"]').hidden = false;
    } else if (!token()) {
      var back = 'invite.html?token=' + encodeURIComponent(iToken);
      $('[data-signin-first]').href = 'signin.html?next=' + encodeURIComponent(back);
      $('[data-signup-first]').href = 'signup.html?next=' + encodeURIComponent(back);
      $('[data-state="signin"]').hidden = false;
    } else {
      $('[data-state="ready"]').hidden = false;
      api('GET', '/v1/me').then(function (me) {
        if (me.household && me.household.name) {
          $('[data-current-household]').textContent = 'You are in "' + me.household.name + '" now. Accepting moves you to the new household.';
        }
        if (me.account && me.account.email) $('[data-signed-in-as]').textContent = me.account.email;
      }, function (err) {
        if (err.status === 401) { clearSession(); location.reload(); }
      });
      onSubmit($('#inviteForm'), function () {
        return api('POST', '/v1/invites/accept', { token: iToken }).then(function (res) {
          $('[data-state="ready"]').hidden = true;
          var name = res.household && res.household.name;
          if (name) $('[data-joined-name]').textContent = name;
          $('[data-state="done"]').hidden = false;
          $('[data-state="done"] [tabindex]').focus();
        });
      });
    }
  }

  if (page === 'account') {
    if (!token()) { location.replace('signin.html?next=account.html'); return; }
    loadAccount();

    $('#signOut').addEventListener('click', function () {
      var b = this;
      busy(b, true, 'Signing out...');
      api('POST', '/v1/logout').catch(function () { /* signed out locally either way */ }).then(function () {
        clearSession();
        location.href = 'signin.html';
      });
    });

    onSubmit($('#deleteForm'), function (fd) {
      var pw = String(fd.get('password') || '');
      if (!$('#deleteConfirm').checked) throw new Error('Tick the box to confirm you understand what gets deleted.');
      return api('DELETE', '/v1/account', { password: pw }).then(function () {
        clearSession();
        $('#acct').hidden = true;
        $('#deleted').hidden = false;
        $('#deleted [tabindex]').focus();
      });
    });
  }

  function loadAccount() {
    var status = $('#acctStatus');
    status.hidden = false;
    api('GET', '/v1/me').then(function (me) {
      status.hidden = true;
      renderAccount(me);
      $('#acct').hidden = false;
    }, function (err) {
      if (err.status === 401) { clearSession(); location.replace('signin.html?next=account.html'); return; }
      status.innerHTML = '';
      status.appendChild(el('p', { class: 'msg error', role: 'alert', text: err.message }));
      var retry = el('button', { class: 'btn ghost small', type: 'button', text: 'Try again' });
      retry.style.marginTop = '12px';
      retry.addEventListener('click', function () { status.innerHTML = '<p class="muted"><span class="spinner" aria-hidden="true"></span> Loading your account...</p>'; loadAccount(); });
      status.appendChild(retry);
    });
  }

  var AVATAR_COLOURS = ['#1c64b8', '#a9480f', '#00715a', '#7a4bb0', '#9a6a00'];

  function renderAccount(me) {
    var a = me.account || {};
    $('[data-acct-name]').textContent = a.name || a.email || 'Your account';
    var facts = $('#acctFacts');
    facts.innerHTML = '';
    var addFact = function (k, v) { if (v) { facts.appendChild(el('dt', { text: k })); facts.appendChild(el('dd', { text: v })); } };
    addFact('Name', a.name);
    addFact('Email', a.email + (a.verified === false || a.emailVerified === false ? ' (not confirmed yet)' : ''));
    addFact('Member since', fmtDate(a.createdAt || a.created_at || a.created));

    // household
    var hh = me.household;
    var hFacts = $('#householdFacts');
    hFacts.innerHTML = '';
    if (hh) {
      $('[data-household-empty]').hidden = true;
      var mode = me.mode || hh.mode;
      var addH = function (k, v) { if (v) { hFacts.appendChild(el('dt', { text: k })); hFacts.appendChild(el('dd', { text: v })); } };
      addH('Name', hh.name);
      addH('Key mode', mode === 'private' ? 'Private: only your devices hold the key' : mode === 'recoverable' ? 'Recoverable: a password reset gets everything back' : mode);
    } else {
      $('[data-household-empty]').hidden = false;
    }

    var members = Array.isArray(me.members) ? me.members : [];
    var mList = $('#members');
    mList.innerHTML = '';
    members.forEach(function (m, i) {
      var label = m.name || m.email || 'Member';
      var isMe = (m.id != null && a.id != null && m.id === a.id) || (m.email && m.email === a.email);
      var av = el('span', { class: 'avatar', 'aria-hidden': 'true', text: label.trim().charAt(0).toUpperCase() });
      av.style.background = AVATAR_COLOURS[i % AVATAR_COLOURS.length];
      var who = el('div', { class: 'who' }, [
        el('strong', null, [label, isMe ? el('span', { class: 'pill', text: 'You' }) : null, m.role === 'owner' ? el('span', { class: 'pill', text: 'Owner' }) : null]),
        m.name && m.email ? el('span', { text: m.email }) : null
      ]);
      mList.appendChild(el('li', null, [av, who]));
    });
    $('#membersBox').hidden = !hh;
    $('[data-members-empty]').hidden = members.length > 0;

    // devices
    var devices = Array.isArray(me.devices) ? me.devices : [];
    var dList = $('#devices');
    dList.innerHTML = '';
    var mine = myDeviceId();
    devices.forEach(function (d) {
      var isThis = d.current === true || (mine != null && String(d.id) === mine);
      var icon = el('span', { class: 'dev-icon', 'aria-hidden': 'true' });
      icon.innerHTML = d.kind === 'phone'
        ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/></svg>'
        : '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2 19h20"/></svg>';
      var seen = fmtDate(d.lastSeenAt || d.lastSeen || d.last_seen);
      var added = fmtDate(d.createdAt || d.created_at);
      var bits = [d.kind === 'phone' ? 'Phone' : 'Computer'];
      if (seen) bits.push('last used ' + seen);
      else if (added) bits.push('added ' + added);
      if (d.pending) bits.push('waiting for approval');
      var owner = d.accountId != null && d.accountId !== a.id ? members.filter(function (m) { return m.id === d.accountId; })[0] : null;
      if (owner) bits.push('used by ' + (owner.name || owner.email));
      var who = el('div', { class: 'who' }, [
        el('strong', null, [d.name || 'Device', isThis ? el('span', { class: 'pill', text: 'This browser' }) : null]),
        el('span', { text: bits.join(' · ') })
      ]);
      var btn = el('button', { class: 'btn ghost small', type: 'button', text: 'Sign out this device' });
      btn.setAttribute('aria-label', 'Sign out ' + (d.name || 'this device'));
      btn.addEventListener('click', function () {
        if (!confirm('Sign out "' + (d.name || 'this device') + '"? It will need to sign in again to sync.')) return;
        var msg = $('#devicesMsg');
        showMsg(msg, '');
        busy(btn, true, 'Signing out...');
        api('DELETE', '/v1/devices/' + encodeURIComponent(d.id)).then(function () {
          if (isThis) { clearSession(); location.href = 'signin.html'; return; }
          var li = btn.closest('li');
          if (li) li.remove();
          showMsg(msg, '"' + (d.name || 'Device') + '" is signed out.', 'ok');
        }, function (err) {
          busy(btn, false);
          showMsg(msg, err.message);
        });
      });
      dList.appendChild(el('li', null, [icon, who, btn]));
    });
    $('[data-devices-empty]').hidden = devices.length > 0;
  }
})();
