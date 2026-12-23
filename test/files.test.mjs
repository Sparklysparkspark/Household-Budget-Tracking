// Receipt photos and documents: readable names, moving to a chosen folder, and never deleting files the budget
// didn't make (a chosen folder may hold the person's own files too).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const D = require('../lib/db');
const R = require('../lib/receipts');
const DOC = require('../lib/documents');
const FILES = require('../lib/files');
const EXPORT = require('../lib/export');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const PDF = Buffer.from('%PDF-1.4\n% test\n%%EOF\n');

test('readable names, moving to a chosen folder, and leaving other files alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-files-'));
  const chosen = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-chosen-'));
  try {
    const db = D.open(dir);
    const rdir = R.init(db, dir), ddir = DOC.init(db, dir);
    const a = R.create(db, rdir, { store: 'Corner / Coffee', date: '2026-12-15', total: 41.5, image: JPEG.toString('base64'), items: [] }, null);
    const b = R.create(db, rdir, { store: 'Corner / Coffee', date: '2026-12-15', total: 41.5, image: JPEG.toString('base64'), items: [], allow_duplicate: true }, null);
    const doc = DOC.create(db, ddir, PDF, { title: 'Kettle warranty', date: '2026-11-02' }, null);
    const names = db.prepare('SELECT image FROM receipts ORDER BY id').all().map((r) => r.image);
    assert.deepEqual(names, ['2026-12-15 Corner Coffee 41.50.jpg', '2026-12-15 Corner Coffee 41.50 (2).jpg']);
    assert.equal(db.prepare('SELECT file FROM documents').get().file, '2026-11-02 Kettle warranty.pdf');

    // someone's own files already in the chosen folder
    fs.mkdirSync(path.join(chosen, 'receipts'), { recursive: true });
    fs.writeFileSync(path.join(chosen, 'receipts', 'my own scan.jpg'), 'mine');
    fs.writeFileSync(path.join(chosen, 'receipts', '2026-12-15 Corner Coffee 41.50.jpg'), 'also mine, same name');

    assert.equal(FILES.move(db, dir, chosen), 3);
    const to = FILES.dirsOf(chosen);
    // the clash got its own name; the person's file wasn't overwritten
    assert.equal(fs.readFileSync(path.join(to.receipts, '2026-12-15 Corner Coffee 41.50.jpg'), 'utf8'), 'also mine, same name');
    for (const r of db.prepare('SELECT image FROM receipts').all()) assert.ok(fs.readFileSync(path.join(to.receipts, r.image)).equals(JPEG));
    assert.ok(fs.readFileSync(path.join(to.documents, db.prepare('SELECT file FROM documents').get().file)).equals(PDF));
    assert.deepEqual(fs.readdirSync(path.join(dir, 'receipts')), []); // moved, not copied
    for (const { id } of db.prepare("SELECT id FROM receipts").all()) assert.ok(fs.existsSync(R.imagePath(db, to.receipts, id)));
    assert.ok(a && b && doc);

    // replacing the budget (Import everything) removes only its own files from the chosen folder
    FILES.removeKnown(db, to);
    assert.deepEqual(fs.readdirSync(to.receipts).sort(), ['2026-12-15 Corner Coffee 41.50.jpg', 'my own scan.jpg']);
    assert.ok(typeof EXPORT.restore === 'function');

    // a folder that isn't a full path is refused
    assert.throws(() => FILES.move(db, chosen, 'relative/folder'), /full path/);
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(chosen, { recursive: true, force: true }); }
});
