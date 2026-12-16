'use strict';
// Household Budget for Mac, Windows and Linux. The same budget server the NAS runs, kept on this
// computer: its data lives in this app's own folder, and its window is the budget website.
// Phones (the iPhone and Android apps) reach it over the home network or Tailscale once paired by QR code.

const { app, BrowserWindow, Menu, Tray, shell, dialog, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

// HB_USER_DIR: a separate folder for trying the app out without touching the real budget
if (process.env.HB_USER_DIR) app.setPath('userData', process.env.HB_USER_DIR);
const userDir = app.getPath('userData');
const configFile = path.join(userDir, 'config.json');
const readConfig = () => { try { return JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch { return {}; } };
const writeConfig = (c) => { fs.mkdirSync(userDir, { recursive: true }); fs.writeFileSync(configFile, JSON.stringify(c, null, 2)); };

// A port that stays the same between runs, so paired phones keep finding it.
function freePort(start) {
  return new Promise((resolve) => {
    const tryPort = (p) => {
      const s = net.createServer();
      s.once('error', () => (p < start + 50 ? tryPort(p + 1) : resolve(0)));
      s.once('listening', () => s.close(() => resolve(p)));
      s.listen(p, '0.0.0.0');
    };
    tryPort(start);
  });
}

let win = null, tray = null, quitting = false, srv = null, port = 0;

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
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const home = `http://127.0.0.1:${port}/`;
  win.loadURL(home);
  // links to other sites (and file downloads like the CSV export are fine) open in the normal browser
  win.webContents.setWindowOpenHandler(({ url }) => { if (!url.startsWith(home)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(home)) { e.preventDefault(); shell.openExternal(url); } });
  // closing the window keeps the budget running in the background so paired phones can still send receipts
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault(); win.hide();
    const c = readConfig();
    if (!c.toldAboutTray && process.platform !== 'darwin') {
      writeConfig({ ...c, toldAboutTray: true });
      dialog.showMessageBox({ type: 'info', message: 'Household Budget is still running', detail: 'It keeps running in the system tray so your phones can send receipts. To close it completely, right-click the tray icon and choose Quit.' });
    }
  });
  win.on('closed', () => { win = null; });
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 18, height: 18 });
  tray = new Tray(icon);
  tray.setToolTip('Household Budget');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Household Budget', click: createWindow },
    { label: 'Show the data folder', click: () => shell.openPath(path.join(userDir, 'data')) },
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
  try { await startServer(); }
  catch (e) { dialog.showErrorBox('Household Budget could not start', String(e.message || e)); app.exit(1); return; }
  createTray();
  createWindow();
});
