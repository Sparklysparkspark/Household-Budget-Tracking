'use strict';
// Where receipt photos and documents are kept, and what they're called. By default they're in the data folder;
// on a computer or NAS of your own you can choose another folder (Settings, Your data), so the archive can be
// opened in a file browser. Files get readable names: "2026-12-15 Corner Coffee 41.50.jpg".
const fs = require('node:fs');
const path = require('node:path');

const KINDS = { receipts: { table: 'receipts', col: 'image' }, documents: { table: 'documents', col: 'file' } };

// letters, numbers, spaces and simple punctuation only: safe on Windows, macOS, Linux and NAS shares
const safe = (s, max = 50) => String(s || '').normalize('NFKC').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, max).trim();

/** A readable name for a row's file, not used yet by another file in the folder. */
function nameFor(kind, row, ext, dir, current) {
  const base = kind === 'receipts'
    ? [row.date || 'undated', safe(row.store) || 'Receipt', Number.isFinite(row.total) && row.total != null ? Number(row.total).toFixed(2) : ''].filter(Boolean).join(' ')
    : [row.date || 'undated', safe(row.title) || safe(row.vendor) || 'Document'].filter(Boolean).join(' ');
  for (let n = 1; ; n++) {
    const name = `${base}${n > 1 ? ` (${n})` : ''}.${ext}`;
    if (name === current || !fs.existsSync(path.join(dir, name))) return name;
  }
}

const dirsOf = (base) => ({ receipts: path.join(base, 'receipts'), documents: path.join(base, 'documents') });

/** The file names the budget knows about, per folder: the only files it may ever delete. */
function known(db) {
  const out = {};
  for (const [k, { table, col }] of Object.entries(KINDS)) out[k] = db.prepare(`SELECT ${col} AS f FROM ${table} WHERE ${col} IS NOT NULL AND ${col} != ''`).all().map((r) => path.basename(r.f));
  return out;
}
/** Delete the budget's own files from its folders (before its data is replaced); anything else there stays. */
function removeKnown(db, dirs) {
  const list = known(db);
  for (const k of Object.keys(KINDS)) for (const f of list[k]) fs.rmSync(path.join(dirs[k], f), { force: true });
}

/** Whether a folder can be used: an absolute path that exists or can be made, and can be written to. */
function check(base) {
  if (!path.isAbsolute(base)) throw Object.assign(new Error('Type the full path of the folder, starting with / (or C:\\ on Windows).'), { status: 400 });
  for (const d of Object.values(dirsOf(base))) fs.mkdirSync(d, { recursive: true });
  const probe = path.join(dirsOf(base).receipts, `.write-test-${process.pid}`);
  try { fs.writeFileSync(probe, 'ok'); fs.rmSync(probe); } catch { throw Object.assign(new Error("The app can't save files in that folder. Check it exists and the app is allowed to write there."), { status: 400 }); }
}

/**
 * Move every receipt photo and document from one place to another, giving each a readable name. Copies first and
 * checks each copy, then points the rows at the new names, and only then deletes the old files.
 */
function move(db, fromBase, toBase) {
  check(toBase);
  const from = dirsOf(fromBase), to = dirsOf(toBase);
  const plan = [];
  for (const [k, { table, col }] of Object.entries(KINDS)) {
    const rows = db.prepare(`SELECT * FROM ${table} WHERE ${col} IS NOT NULL AND ${col} != ''`).all();
    for (const r of rows) {
      const old = path.join(from[k], path.basename(r[col]));
      if (!fs.existsSync(old)) continue; // a file not here yet (still coming from another device)
      const name = nameFor(k, r, path.extname(old).slice(1) || 'bin', to[k], path.resolve(from[k]) === path.resolve(to[k]) ? path.basename(r[col]) : null);
      const dest = path.join(to[k], name);
      if (path.resolve(old) !== path.resolve(dest)) {
        fs.copyFileSync(old, dest, fs.constants.COPYFILE_EXCL);
        if (fs.statSync(dest).size !== fs.statSync(old).size) throw new Error(`Copying ${path.basename(old)} didn't work`);
      }
      plan.push({ table, col, id: r.id, name, old, dest });
    }
  }
  const upd = {};
  db.exec('BEGIN');
  try {
    for (const p of plan) (upd[p.table] ||= db.prepare(`UPDATE ${p.table} SET ${p.col} = ? WHERE id = ?`)).run(p.name, p.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); for (const p of plan) if (p.old !== p.dest) fs.rmSync(p.dest, { force: true }); throw e; }
  for (const p of plan) if (path.resolve(p.old) !== path.resolve(p.dest)) fs.rmSync(p.old, { force: true });
  return plan.length;
}

module.exports = { safe, nameFor, dirsOf, known, removeKnown, check, move };
