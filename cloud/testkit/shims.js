// In-memory stand-ins for Cloudflare D1 and R2, so the Worker can be tested with plain `node --test`.
// They cover only what src/index.js uses.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

class Statement {
  constructor(db, sql, args = []) {
    this.db = db;
    this.sql = sql;
    this.args = args;
  }
  bind(...args) {
    for (const a of args) if (a === undefined) throw new Error('D1_TYPE_ERROR: undefined cannot be bound');
    return new Statement(this.db, this.sql, args);
  }
  _rows() {
    return this.db.prepare(this.sql).all(...this.args);
  }
  async first(column) {
    const row = this._rows()[0];
    if (!row) return null;
    return column ? row[column] : { ...row };
  }
  async all() {
    return { results: this._rows().map((r) => ({ ...r })), success: true, meta: {} };
  }
  async run() {
    if (/\bRETURNING\b/i.test(this.sql)) {
      const results = this._rows();
      return { results, success: true, meta: { changes: results.length } };
    }
    const r = this.db.prepare(this.sql).run(...this.args);
    return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

export class D1Shim {
  constructor(schemaPath) {
    this.db = new DatabaseSync(':memory:');
    this.db.exec('PRAGMA foreign_keys = ON;'); // D1 enforces foreign keys
    if (schemaPath) this.db.exec(readFileSync(schemaPath, 'utf8'));
  }
  prepare(sql) {
    return new Statement(this.db, sql);
  }
  async batch(statements) {
    this.db.exec('BEGIN');
    try {
      const out = [];
      for (const s of statements) out.push(await s.run());
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
  async exec(sql) {
    this.db.exec(sql);
  }
  // Test convenience: synchronous query.
  q(sql, ...args) {
    return this.db.prepare(sql).all(...args);
  }
}

function toBytes(value) {
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (typeof value === 'string') return new TextEncoder().encode(value);
  throw new Error('R2 shim: unsupported value type');
}

export class R2Shim {
  constructor() {
    this.map = new Map();
  }
  async put(key, value) {
    const bytes = toBytes(value);
    this.map.set(key, bytes);
    return { key, size: bytes.length };
  }
  async head(key) {
    const b = this.map.get(key);
    return b ? { key, size: b.length } : null;
  }
  async get(key) {
    const b = this.map.get(key);
    if (!b) return null;
    return {
      key,
      size: b.length,
      get body() {
        return new ReadableStream({ start(c) { c.enqueue(new Uint8Array(b)); c.close(); } });
      },
      arrayBuffer: async () => b.slice().buffer,
    };
  }
  async delete(keys) {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.map.delete(k);
  }
  async list({ prefix = '', cursor, limit = 1000 } = {}) {
    const all = [...this.map.keys()].filter((k) => k.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0;
    const page = all.slice(start, start + limit);
    const truncated = start + limit < all.length;
    return {
      objects: page.map((key) => ({ key, size: this.map.get(key).length })),
      truncated,
      cursor: truncated ? String(start + limit) : undefined,
    };
  }
  keys(prefix = '') {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }
}
