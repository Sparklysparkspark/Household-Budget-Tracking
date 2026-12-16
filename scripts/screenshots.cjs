// Screenshots for the README, from a budget filled by scripts/demo-data.mjs (made-up data only).
//   cd desktop && npx electron ../scripts/screenshots.cjs http://127.0.0.1:8099 ../docs/img
// Takes each page in light and dark. Edit SHOTS to change what's captured.
const { app, BrowserWindow, nativeTheme } = require('electron');
const fs = require('fs');
const path = require('path');

const [BASE, OUT] = process.argv.slice(-2);
const SHOTS = [
  // name, page, width, height, what to scroll to (optional), run before capture (optional)
  ['overview', 'overview', 1440, 900],
  ['transactions', 'transactions', 1440, 900],
  ['loans', 'loans', 1440, 900, null, "document.querySelector('#loanExtra') && (document.querySelector('#loanExtra').value = 150, document.querySelector('#loanExtra').onchange())"],
  ['wrapped', 'wrapped', 1440, 900, null, "document.querySelector('#tab-wrapped [data-view=all]').click()"],
  ['tax', 'business', 1440, 900, '#bzTax'],
  ['suggestions', 'insights', 1440, 900],
  ['paid-back', 'reimbursements', 1440, 900],
  ['phone', 'overview', 390, 844],
];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const login = await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'hf' }, body: JSON.stringify({ username: 'alex', password: 'demo-password-123' }) });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0].split('=');
  const { session } = require('electron');
  await session.defaultSession.cookies.set({ url: BASE, name: cookie[0], value: cookie[1] });
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, useContentSize: true });
  let n = 0;
  for (const theme of ['light', 'dark']) {
    nativeTheme.themeSource = theme;
    for (const [name, page, w, h, scrollTo, before] of SHOTS) {
      win.setContentSize(w, h);
      await win.loadURL(`${BASE}/?shot=${++n}#${page}`).catch(() => win.loadURL(`${BASE}/?shot=${++n}#${page}`));
      await wait(1800);
      if (before) { await wait(1200); await win.webContents.executeJavaScript(before); await wait(1500); }
      if (scrollTo) { await win.webContents.executeJavaScript(`(() => { const e = document.querySelector(${JSON.stringify(scrollTo)}); if (e) scrollTo(0, e.getBoundingClientRect().top + scrollY - (document.querySelector('header')?.offsetHeight || 0) - 70); })()`); await wait(600); }
      const img = await win.webContents.capturePage();
      const file = path.join(OUT, `${name}${theme === 'dark' ? '-dark' : ''}.png`);
      fs.writeFileSync(file, img.toPNG());
      console.log(file);
    }
  }
  app.quit();
});
