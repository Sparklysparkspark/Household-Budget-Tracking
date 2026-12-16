'use strict';
// Copies the budget server (the same code the NAS runs) into the desktop app before it runs or is packaged.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const out = path.join(__dirname, 'server');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
for (const f of ['server.js', 'package.json']) fs.copyFileSync(path.join(root, f), path.join(out, f));
for (const d of ['lib', 'public']) fs.cpSync(path.join(root, d), path.join(out, d), { recursive: true });
console.log('Copied the budget server into desktop/server');
