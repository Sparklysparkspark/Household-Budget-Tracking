'use strict';
// Household Budget for Mac, Windows and Linux. Either:
// - "local": the same budget server the NAS runs, kept on this computer (data in this app's own folder).
//   Phones (the iPhone and Android apps) reach it over the home network or Tailscale once paired by QR code.
// - "remote": a window onto a budget server that's already running elsewhere (a NAS). Nothing is kept here.
// Chosen on first launch (choose.html), and changed any time with "Switch budget…".

const { app, BrowserWindow, Menu, Tray, shell, dialog, nativeImage, ipcMain, session, net } = require('electron');
const path = require('path');
const fs = require('fs');
const nodeNet = require('net');
const updates = require('./updater.js');


// HB_USER_DIR: a separate folder for trying the app out without touching the real budget
if (process.env.HB_USER_DIR) app.setPath('userData', process.env.HB_USER_DIR);
// one copy at a time (per data folder, so a test copy can run beside the real one)
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
const userDir = app.getPath('userData');
const configFile = path.join(userDir, 'config.json');
const readConfig = () => { try { return JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch { return {}; } };
const writeConfig = (c) => { fs.mkdirSync(userDir, { recursive: true }); fs.writeFileSync(configFile, JSON.stringify(c, null, 2)); };

// A small log in the app's folder (desktop.log), for working out connection problems.
function log(line) { try { fs.appendFileSync(path.join(userDir, 'desktop.log'), `${new Date().toISOString()} ${line}\n`); } catch {} }

// A port that stays the same between runs, so paired phones keep finding it.
function freePort(start) {
  return new Promise((resolve) => {
    const tryPort = (p) => {
      const s = nodeNet.createServer();
      s.once('error', () => (p < start + 50 ? tryPort(p + 1) : resolve(0)));
      s.once('listening', () => s.close(() => resolve(p)));
      s.listen(p, '0.0.0.0');
    };
    tryPort(start);
  });
}

let win = null, tray = null, quitting = false, srv = null, port = 0;
let home = null; // the address the window shows: this computer's own server, or the remote one

// "192.168.1.20:30080", "nas:30080/" or "http://nas:30080" -> "http://192.168.1.20:30080/"
function normalize(address) {
  let s = String(address || '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  try { const u = new URL(s); if (u.username || u.password) return null; return `${u.protocol}//${u.host}/`; } catch { return null; }
}

// Is a Household Budget server answering at this address? (4 seconds, like the phone apps)
// Uses Chromium's networking (net.fetch), like the window does: on macOS that's what asks for, and is covered
// by, the Local Network permission. Node's own fetch is blocked silently and never triggers the question.
async function probe(url) {
  try {
    const r = await net.fetch(url + 'api/session', { signal: AbortSignal.timeout(4000), headers: { 'X-Requested-With': 'hf' }, cache: 'no-store' });
    const j = await r.json().catch(() => null);
    log(`reached ${url}: HTTP ${r.status}`);
    // the same check as the phones: a 200 with JSON that says whether it needs setting up
    const isBudget = r.status === 200 && j !== null && typeof j === 'object' && typeof j.needsSetup === 'boolean';
    return isBudget ? { ok: true } : { ok: false, error: 'Something answered at that address, but it isn\'t a Household Budget server.' };
  } catch (e) {
    const msg = String(e.message || e);
    log(`couldn't reach ${url}: ${msg}`);
    // macOS with the Local Network permission off: the home network looks unreachable
    if (process.platform === 'darwin' && /ERR_ADDRESS_UNREACHABLE|ERR_NETWORK_ACCESS_DENIED|ERR_ACCESS_DENIED/.test(msg)) {
      return { ok: false, error: 'This Mac isn\'t letting Household Budget reach your home network. Open System Settings, Privacy & Security, Local Network, turn on Household Budget, then try again.' };
    }
    if (/ERR_NAME_NOT_RESOLVED/.test(msg)) return { ok: false, error: 'That name wasn\'t found. If it\'s a Tailscale name, check Tailscale is on.' };
    return { ok: false, error: e.name === 'TimeoutError' || e.name === 'AbortError' || /TIMED_OUT/.test(msg)
      ? 'No answer from that address. Check it, and that this computer is on the same network (or Tailscale is on).'
      : 'Couldn\'t connect to that address. Check it, and that the budget is running there.' };
  }
}

async function startServer() {
  const cfg = readConfig();
  port = await freePort(cfg.port || 30080);
  if (!port) throw new Error('No free network port was found for the budget.');
  if (port !== cfg.port) writeConfig({ ...cfg, port });
  process.env.DATA_DIR = path.join(userDir, 'data');
  process.env.HF_DESKTOP = '1';
  srv = require('./server/server.js');
  const { server, db, hooks } = srv;
  hooks.port = port;

  // Other devices get in only while a phone is paired or the pairing code is showing; anything else from the
  // network is hung up on before it's read. This computer itself is always let in.
  let pairUntil = 0;
  const phonesAllowed = () => Date.now() < pairUntil || db.prepare('SELECT COUNT(*) n FROM devices').get().n > 0;
  hooks.pairingOpened = async () => { pairUntil = Date.now() + 5.5 * 60e3; };
  hooks.devicesChanged = () => { pairUntil = 0; }; // a phone paired, was removed, or pairing was cancelled
  const loopback = (a) => /^(::ffff:)?127\.|^::1$/.test(a || '');
  server.prependListener('connection', (sock) => { if (!loopback(sock.remoteAddress) && !phonesAllowed()) sock.destroy(); });

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '0.0.0.0', resolve); });
}

function createWindow() {
  if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); return; }
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 380, minHeight: 500,
    title: 'Household Budget',
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#ffffff',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, 'preload.js') },
  });
  if (home) showBudget();
  guardLinks(win.webContents);
  // the budget's own new-window links (receipt photos, documents) open in a window of their own, with the same rules
  win.webContents.on('did-create-window', (child) => guardLinks(child.webContents));
  // the server can't be reached (away from home without Tailscale, NAS off): say so, with Retry
  win.webContents.on('did-fail-load', (e, code, desc, url, isMain) => {
    if (isMain && home && url.startsWith(home) && code !== -3) showChooser({ unreachable: home });
  });
  // closing the window keeps a local budget running in the background so paired phones can still send receipts
  win.on('close', (e) => {
    if (quitting) return;
    if (readConfig().mode === 'remote' && process.platform !== 'darwin') { quitting = true; app.quit(); return; }
    e.preventDefault(); win.hide();
    const c = readConfig();
    if (!c.toldAboutTray && process.platform !== 'darwin') {
      writeConfig({ ...c, toldAboutTray: true });
      dialog.showMessageBox({ type: 'info', message: 'Household Budget is still running', detail: 'It keeps running in the system tray so your phones can send receipts. To close it completely, right-click the tray icon and choose Quit.' });
    }
  });
  win.on('closed', () => { win = null; });
}

const ours = (url) => (home && url.startsWith(home)) || url.startsWith('file:');

// Only web and mail links go to the computer's own browser or mail app; anything else (file:, custom app
// schemes) is dropped, so a link in the budget can't start some other program.
function openOutside(url) {
  let proto = '';
  try { proto = new URL(url).protocol; } catch {}
  if (proto === 'https:' || proto === 'http:' || proto === 'mailto:') shell.openExternal(url);
  else log(`didn't open a ${proto || 'malformed'} link`);
}

// The budget's own pages stay in the app (new windows inherit the main window's locked-down settings);
// links to other sites open in the normal browser.
function guardLinks(wc) {
  wc.setWindowOpenHandler(({ url }) => {
    if (home && url.startsWith(home)) return { action: 'allow' };
    if (!ours(url)) openOutside(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => { if (!ours(url)) { e.preventDefault(); openOutside(url); } });
}

function showBudget() { if (win && home) win.loadURL(home); }
function showChooser(q = {}) {
  createWindow();
  win.loadFile(path.join(__dirname, 'choose.html'), { query: { ...q, current: readConfig().remote || '' } });
}

const fromChooser = (e) => (e.senderFrame?.url || '').startsWith('file:');
ipcMain.handle('budget:test', (e, address) => {
  if (!fromChooser(e)) return { ok: false };
  const url = normalize(address);
  return url ? probe(url) : { ok: false, error: 'That address doesn\'t look right. Example: 192.168.1.20:30080' };
});
ipcMain.handle('budget:choose', async (e, choice) => {
  if (!fromChooser(e)) return { ok: false };
  const cfg = readConfig();
  if (choice.mode === 'retry') { const r = await probe(home); if (r.ok) showBudget(); return r; }
  if (choice.mode === 'remote') {
    const url = normalize(choice.address);
    const r = url ? await probe(url) : { ok: false, error: 'That address doesn\'t look right.' };
    if (!r.ok) return r;
    writeConfig({ ...cfg, mode: 'remote', remote: url });
  } else writeConfig({ ...cfg, mode: 'local' });
  // start over in the new mode (a local server can't be stopped and swapped cleanly while it runs)
  if (cfg.mode) { app.relaunch(); quitting = true; app.exit(0); return { ok: true }; }
  await startMode();
  return { ok: true };
});

function switchBudget() {
  const c = readConfig();
  dialog.showMessageBox({ type: 'question', buttons: ['Switch', 'Cancel'], defaultId: 0, cancelId: 1, message: 'Switch to a different budget?',
    detail: c.mode === 'local' ? 'Your budget on this computer is kept; you can switch back to it any time.' : `You'll stop using the budget at ${c.remote}. Nothing there changes.` })
    .then(({ response }) => { if (response === 0) showChooser(); });
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const budgetItems = [
    { label: 'Switch budget…', click: switchBudget },
    ...(isMac ? [] : [{ label: 'Check for updates…', click: () => updates.check(true) }]),
    ...(readConfig().mode === 'local' ? [{ label: 'Show the data folder', click: () => shell.openPath(path.join(userDir, 'data')) }] : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ label: app.name, submenu: [{ role: 'about' }, { label: 'Check for updates…', click: () => updates.check(true) }, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] }] : []),
    { label: 'File', submenu: [...budgetItems, { type: 'separator' }, isMac ? { role: 'close' } : { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => win && (win.webContents.getURL().startsWith('file:') ? showBudget() : win.reload()) }, { role: 'togglefullscreen' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
    { role: 'windowMenu' },
  ]));
}

// Start whichever budget was chosen. Local: start the server here, with a tray icon so it keeps running
// for paired phones. Remote: just point the window at it.
async function startMode() {
  const cfg = readConfig();
  buildMenu();
  if (cfg.mode === 'remote') {
    createWindow(); // empty until the check below
    home = cfg.remote;
    // a server that's out of reach often gives no answer at all, so check for 4 seconds first rather than
    // leaving a blank window while the page waits
    if ((await probe(home)).ok) showBudget(); else showChooser({ unreachable: home });
    return;
  }
  await startServer();
  home = `http://127.0.0.1:${port}/`;
  if (!tray) createTray();
  createWindow();
  showBudget();
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 18, height: 18 });
  tray = new Tray(icon);
  tray.setToolTip('Household Budget');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Household Budget', click: createWindow },
    { label: 'Show the data folder', click: () => shell.openPath(path.join(userDir, 'data')) },
    { label: 'Switch budget…', click: switchBudget },
    { label: 'Check for updates…', click: () => updates.check(true) },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', createWindow);
}

app.on('second-instance', createWindow);
app.on('activate', createWindow);
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => {}); // keep running in the tray
app.on('will-quit', () => { try { srv?.server.close(); srv?.db.close(); } catch {} });

app.whenReady().then(async () => {
  // only the chooser page may use the app's own functions; the budget pages never get them. The one permission
  // given is notifications, for the budget's own pages, so tax reminders show (Electron asks this on every
  // notification even though the page is told notifications are allowed).
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => {
    const from = String(details?.requestingUrl || wc?.getURL() || '');
    cb(perm === 'notifications' && !!home && from.startsWith(home));
  });
  updates.init({ log, beforeInstall: () => { quitting = true; } });
  const cfg = readConfig();
  // installs from before this choice existed already have a local budget: keep it
  if (!cfg.mode && fs.existsSync(path.join(userDir, 'data', 'finance.db'))) writeConfig({ ...cfg, mode: 'local' });
  if (!readConfig().mode) { buildMenu(); return showChooser({ first: '1' }); }
  try { await startMode(); }
  catch (e) { dialog.showErrorBox('Household Budget could not start', String(e.message || e)); app.exit(1); }
});
