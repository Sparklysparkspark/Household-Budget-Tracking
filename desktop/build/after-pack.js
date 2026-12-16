'use strict';
// macOS: Electron does its networking in "<App> Helper.app" programs inside the app. Each needs the Local
// Network usage text too, or macOS blocks them from the home network without ever asking (and the app never
// shows up under Privacy & Security, Local Network). Runs after packing, before signing.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const crypto = require('crypto');

// Every app built on the same Electron version ships byte-identical programs, so macOS (which tells programs
// apart by the UUID inside them) files Household Budget's Local Network access under "Electron". Give each of
// our programs its own UUID: the same on every build, so a permission once given carries over to updates.
function setUuid(file, seed) {
  const b = fs.readFileSync(file);
  const patch = (off) => {
    if (b.readUInt32LE(off) !== 0xfeedfacf) return 0; // 64-bit Mach-O only
    const ncmds = b.readUInt32LE(off + 16);
    let p = off + 32, n = 0;
    for (let i = 0; i < ncmds; i++) {
      const cmd = b.readUInt32LE(p), size = b.readUInt32LE(p + 4);
      if (cmd === 0x1b) { // LC_UUID
        const id = crypto.createHash('sha256').update(`${seed}:${b.readUInt32LE(off + 4)}`).digest().subarray(0, 16);
        id[6] = (id[6] & 0x0f) | 0x40; id[8] = (id[8] & 0x3f) | 0x80;
        id.copy(b, p + 8); n++;
      }
      p += size;
    }
    return n;
  };
  let n = 0;
  if (b.readUInt32BE(0) === 0xcafebabe) { // universal: one Mach-O per architecture
    for (let i = 0, k = b.readUInt32BE(4); i < k; i++) n += patch(b.readUInt32BE(8 + i * 20 + 8));
  } else n = patch(0);
  if (!n) throw new Error(`no UUID found in ${file}`);
  fs.writeFileSync(file, b);
}

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'darwin') return;
  const text = ctx.packager.config.mac?.extendInfo?.NSLocalNetworkUsageDescription;
  const appId = ctx.packager.appInfo.id;
  const app = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.app`);
  const main = path.join(app, 'Contents', 'MacOS', ctx.packager.appInfo.productFilename);
  setUuid(main, `${appId}:main`);
  const frameworks = path.join(app, 'Contents', 'Frameworks');
  for (const name of fs.readdirSync(frameworks).filter((n) => n.endsWith('.app'))) {
    const helper = path.join(frameworks, name, 'Contents');
    if (text) execFileSync('/usr/bin/plutil', ['-replace', 'NSLocalNetworkUsageDescription', '-string', text, path.join(helper, 'Info.plist')]);
    const exe = path.join(helper, 'MacOS', name.replace(/\.app$/, ''));
    setUuid(exe, `${appId}:${name}`);
  }
};
