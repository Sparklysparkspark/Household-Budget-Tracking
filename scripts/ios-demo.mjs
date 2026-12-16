// Makes the iPhone app's demo budget (ios/HouseholdBudget/Demo/demo.json) from the made-up
// household in demo-data.mjs. Run it again whenever the website's data changes shape.
//   node scripts/ios-demo.mjs
// The app moves every date forward when it opens the demo, so it always looks recent.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-demo-'));
const PORT = 8000 + Math.floor(Math.random() * 900), BASE = `http://127.0.0.1:${PORT}`;
const LAST = '2026-12-15';
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: root, env: { ...process.env, DATA_DIR: dir, PORT: String(PORT), HOST: '127.0.0.1' } });
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));
try {
  let code;
  for (let i = 0; i < 50 && !code; i++) { await new Promise((r) => setTimeout(r, 100)); code = log.match(/setup code to create the first one: ([A-F0-9]+)/)?.[1]; }
  if (!code) throw new Error(`server didn't start:\n${log}`);
  execFileSync(process.execPath, [path.join(root, 'scripts/demo-data.mjs'), BASE, code, LAST], { stdio: 'inherit' });
  const login = await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'hf' }, body: JSON.stringify({ username: 'alex', password: 'demo-password-123' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const get = async (p) => (await fetch(BASE + p, { headers: { Cookie: cookie, 'X-Requested-With': 'hf' } })).json();
  const data = await get('/api/data');
  data.desktop = false;
  const out = { last: LAST, session: await get('/api/session'), data, categories: await get('/api/categories'), buckets: await get('/api/buckets'), receipts: await get('/api/receipts') };
  const file = path.join(root, 'ios/HouseholdBudget/Demo/demo.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out));
  console.log(`${file}: ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
} finally {
  server.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
