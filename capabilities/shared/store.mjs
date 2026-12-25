import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** Durable records with synchronous transactions for changes in one SQLite store. */
export class RecordStore {
  constructor(path) {
    this.path = path;
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.closed = false;
    this.db.exec(`PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000; PRAGMA cache_size=-64000; PRAGMA temp_store=MEMORY; PRAGMA wal_autocheckpoint=1000;
      CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL,id TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(kind,id));
      CREATE INDEX IF NOT EXISTS records_kind ON records(kind,created_at);
      CREATE INDEX IF NOT EXISTS records_kind_updated ON records(kind,updated_at);`);
    this._getStmt = this.db.prepare('SELECT data FROM records WHERE kind=? AND id=?');
    this._listStmt = this.db.prepare('SELECT data FROM records WHERE kind=? ORDER BY created_at,rowid');
    this._prefixStmt = this.db.prepare('SELECT data FROM records WHERE kind=? AND id>=? AND id<? ORDER BY id LIMIT ?');
    this._upsertStmt = this.db.prepare('INSERT INTO records VALUES(?,?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET updated_at=excluded.updated_at,data=excluded.data');
    this._removeStmt = this.db.prepare('DELETE FROM records WHERE kind=? AND id=?');
  }
  get(kind,id) { const row = this._getStmt.get(kind,String(id)); return row ? JSON.parse(row.data) : undefined; }
  list(kind) { return this._listStmt.all(kind).map(row => JSON.parse(row.data)); }
  listByIdPrefix(kind, prefix, limit = 16) {
    const clean = String(prefix || '');
    if (!clean) return [];
    const last = clean.charCodeAt(clean.length - 1);
    if (last >= 0xffff) return this.list(kind).filter(item => item.id?.startsWith(clean)).slice(0, limit);
    const end = clean.slice(0, -1) + String.fromCharCode(last + 1);
    return this._prefixStmt.all(kind, clean, end, limit).map(row => JSON.parse(row.data));
  }
  save(kind,value) {
    const id = String(value.id || randomUUID()), before = this.get(kind,id), now = new Date().toISOString();
    const record = { ...before, ...value, id, createdAt: before?.createdAt || value.createdAt || now, updatedAt: now };
    this._upsertStmt.run(kind,id,record.createdAt,now,JSON.stringify(record));
    return record;
  }
  replace(kind,value) {
    const id = String(value.id || randomUUID()), before = this.get(kind,id), now = new Date().toISOString();
    const record = { ...value, id, createdAt: before?.createdAt || value.createdAt || now, updatedAt: now };
    this._upsertStmt.run(kind,id,record.createdAt,now,JSON.stringify(record));
    return record;
  }
  import(kind,record) {
    if(typeof record?.id!=='string'||!record.id)throw new TypeError('Imported record requires id');
    const createdAt=record.createdAt||new Date().toISOString(),updatedAt=record.updatedAt||createdAt;
    this._upsertStmt.run(kind,record.id,createdAt,updatedAt,JSON.stringify(record));
    return record;
  }
  remove(kind,id) { return this._removeStmt.run(kind,id).changes > 0; }
  transaction(fn) {
    if (this.inTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE'); this.inTransaction = true;
    try { const value = fn(); if (value?.then) throw new Error('Transactions must be synchronous'); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; } finally { this.inTransaction = false; }
  }
  reclaimFreePages(maxPages = 256, { checkpoint = false } = {}) {
    if (this.closed) return;
    const pages = Math.max(1, Math.min(4096, Math.floor(Number(maxPages) || 256)));
    try { this.db.exec(`PRAGMA incremental_vacuum(${pages})`); } catch {}
    if (checkpoint) {
      try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
    }
  }
  close() { if (!this.closed) { this.db.close(); this.closed = true; } }
}
