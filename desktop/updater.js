'use strict';
// Updates from the GitHub releases. Mac, Windows and the Linux AppImage download a new version in the
// background and offer to restart into it; anything else (the Linux .deb, a copy run from the project folder)
// gets a "new version available" message with a link to the downloads page.

const { app, dialog, shell, net } = require('electron');

const REPO = 'Sparklysparkspark/Household-Budget-Tracking';
const PAGE = `https://github.com/${REPO}/releases/latest`;
const EVERY = 6 * 3600e3;

let log = () => {}, beforeInstall = () => {}, updater = null, manual = false, ready = null, told = new Set();

const selfUpdating = () => app.isPackaged && (process.platform === 'darwin' || process.platform === 'win32' || (process.platform === 'linux' && !!process.env.APPIMAGE));

// "1.10.0" is newer than "1.9.2"
function newer(a, b) {
  const p = (v) => String(v).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

function init(opts = {}) {
  log = opts.log || log;
  beforeInstall = opts.beforeInstall || beforeInstall;
  if (selfUpdating()) {
    ({ autoUpdater: updater } = require('electron-updater'));
    updater.autoDownload = true;
    // Windows and Linux builds aren't code-signed, so nothing but a hash from the same release vouches for an
    // update: install only when the person chooses Restart now. macOS checks the update's signature, so it can wait for quit.
    updater.autoInstallOnAppQuit = process.platform === 'darwin';
    updater.logger = { info: (m) => log(`update: ${m}`), warn: (m) => log(`update warn: ${m}`), error: (m) => log(`update error: ${m}`), debug: () => {} };
    // for testing an update without publishing one
    if (process.env.HB_UPDATE_URL) updater.setFeedURL({ provider: 'generic', url: process.env.HB_UPDATE_URL });
    updater.on('update-available', (i) => log(`update: ${i.version} available, downloading`));
    updater.on('update-not-available', () => { if (manual) dialog.showMessageBox({ type: 'info', message: 'Household Budget is up to date', detail: `You have the newest version, ${app.getVersion()}.` }); manual = false; });
    updater.on('update-downloaded', (i) => {
      ready = i.version; log(`update: ${i.version} downloaded`);
      if (process.env.HB_UPDATE_URL && process.env.HB_UPDATE_INSTALL === '1') { beforeInstall(); return updater.quitAndInstall(); } // test runs
      offerRestart(i.version);
    });
    updater.on('error', (e) => {
      log(`update error: ${e && e.message}`);
      if (manual) dialog.showMessageBox({ type: 'warning', buttons: ['Open the downloads page', 'OK'], defaultId: 1, message: 'Couldn\'t check for updates', detail: 'Check your internet connection, or download the newest version from the downloads page.' })
        .then((r) => { if (r.response === 0) shell.openExternal(PAGE); });
      manual = false;
    });
  }
  setTimeout(() => check(false), opts.delay ?? 15e3);
  setInterval(() => check(false), EVERY);
}

function offerRestart(version) {
  if (told.has(version) && !manual) return;
  told.add(version); manual = false;
  dialog.showMessageBox({ type: 'info', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1,
    message: `Household Budget ${version} is ready`, detail: process.platform === 'darwin'
      ? 'Restart to finish updating. Your budget isn\'t affected. Choosing Later installs it the next time you quit.'
      : 'Restart to finish updating. Your budget isn\'t affected. Choosing Later asks again the next time the app starts, or from Check for updates.' })
    .then((r) => { if (r.response === 0) { beforeInstall(); updater.quitAndInstall(); } });
}

// Without self-updating: ask GitHub for the newest release and point to it.
async function checkByHand() {
  try {
    const r = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const v = String((await r.json()).tag_name || '').replace(/^v/, '');
    if (v && newer(v, app.getVersion())) {
      if (told.has(v) && !manual) return;
      told.add(v);
      const res = await dialog.showMessageBox({ type: 'info', buttons: ['Download', 'Later'], defaultId: 0, cancelId: 1, message: `Household Budget ${v} is available`, detail: `You have ${app.getVersion()}. Download and install the new version; your budget is kept.` });
      if (res.response === 0) shell.openExternal(PAGE);
    } else if (manual) {
      dialog.showMessageBox({ type: 'info', message: 'Household Budget is up to date', detail: `You have the newest version, ${app.getVersion()}.` });
    }
  } catch (e) {
    log(`update check failed: ${e.message}`);
    if (manual) dialog.showMessageBox({ type: 'warning', message: 'Couldn\'t check for updates', detail: 'Check your internet connection and try again.' });
  }
  manual = false;
}

function check(byUser) {
  manual = !!byUser;
  if (ready && updater) return offerRestart(ready);
  if (updater) return updater.checkForUpdates().catch(() => {});
  return checkByHand();
}

module.exports = { init, check, newer };
