'use strict';
const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const show = (el, text) => { el.textContent = text || ''; el.hidden = !text; };
const busy = (btn, on, text) => { btn.disabled = on; if (text) btn.textContent = text; };

if (q.get('unreachable')) {
  $('down').hidden = false; $('pick').hidden = true;
  $('downAddr').textContent = q.get('unreachable');
}
if (q.get('current')) $('address').value = q.get('current').replace(/^http:\/\//, '').replace(/\/$/, '');
if (!q.get('first') && !q.get('unreachable')) $('title').textContent = 'Switch budget';

$('retry').onclick = async () => {
  busy($('retry'), true, 'Trying…'); show($('downErr'));
  const r = await window.budget.choose({ mode: 'retry' });
  if (!r.ok) { show($('downErr'), r.error); busy($('retry'), false, 'Try again'); }
};
$('other').onclick = () => { $('down').hidden = true; $('pick').hidden = false; $('title').textContent = 'Switch budget'; };

$('remoteForm').onsubmit = async (e) => {
  e.preventDefault();
  show($('remoteErr'));
  busy($('connect'), true, 'Connecting…');
  const r = await window.budget.choose({ mode: 'remote', address: $('address').value });
  if (!r.ok) { show($('remoteErr'), r.error); busy($('connect'), false, 'Connect'); }
};
$('local').onclick = async () => {
  busy($('local'), true, 'Starting…');
  const r = await window.budget.choose({ mode: 'local' });
  if (!r.ok) busy($('local'), false, 'Use this computer');
};
