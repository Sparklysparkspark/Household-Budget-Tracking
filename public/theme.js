// Light or dark. Loaded before the page draws, so a forced choice never flashes the other one.
// "system" (no saved choice) follows the device's own setting through the CSS media query.
// Settings > Appearance saves a choice per computer; the phone apps always follow the phone.
(function () {
  var t = null;
  try { t = localStorage.getItem('hb-theme'); } catch (e) { /* storage blocked: follow the device */ }
  if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
})();
