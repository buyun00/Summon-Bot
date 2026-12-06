import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { runtimeRecords as R } from './runtime-records.mjs';

const decode = row => row ? JSON.parse(row.data) : null;
const historyRecordKinds = [R.event, R.delivery, R.route, R.conversation, R.run, R.wait, R.call, R.transcript, R.checkpoint, R.input, R.fastRead];

/** SQLite stores original transcript entries and their independent processing positions. */
export class BotStore {
  constructor(path, { readOnly = false } = {}) {
    if (path !== ':memory:' && !readOnly) mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path, { readOnly });
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (version > 1) throw new Error(`Unsupported Bot data schema ${version}`);
      if (!readOnly) {
        this.db.exec(`PRAGMA journal_mode=WAL;
          CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(kind,id));
          CREATE INDEX IF NOT EXISTS runtime_route_state ON records(json_extract(data,'$.state')) WHERE kind='inbox-route';
          CREATE INDEX IF NOT EXISTS runtime_route_event ON records(json_extract(data,'$.event_id')) WHERE kind='inbox-route';
          CREATE INDEX IF NOT EXISTS runtime_run_conversation ON records(json_extract(data,'$.conversation_id')) WHERE kind='run';
          CREATE INDEX IF NOT EXISTS runtime_run_state_conversation ON records(json_extract(data,'$.state'),json_extract(data,'$.conversation_id')) WHERE kind='run';
          CREATE INDEX IF NOT EXISTS runtime_recoverable_suspended ON records(json_extract(data,'$.conversation_id'))
            WHERE kind='run' AND json_extract(data,'$.state')='suspended' AND json_extract(data,'$.error.code')='connection_forbidden';
          CREATE INDEX IF NOT EXISTS runtime_completed_prefix ON records(json_extract(data,'$.conversation_id'),json_extract(data,'$.public_prefix_end'))
            WHERE kind='run' AND json_extract(data,'$.state')='completed';
          CREATE INDEX IF NOT EXISTS runtime_latest_run ON records(json_extract(data,'$.conversation_id'),COALESCE(json_extract(data,'$.updated_at'),'')) WHERE kind='run';
          CREATE INDEX IF NOT EXISTS runtime_completed_run_time ON records(json_extract(data,'$.conversation_id'),julianday(json_extract(data,'$.created_at'))) WHERE kind='run' AND json_extract(data,'$.state')='completed';
          CREATE INDEX IF NOT EXISTS runtime_conversation_space ON records(json_extract(data,'$.space.id')) WHERE kind='conversation';
          CREATE INDEX IF NOT EXISTS runtime_unregistered ON records(id) WHERE kind='conversation' AND NOT COALESCE(json_extract(data,'$.registered'),0);
          CREATE INDEX IF NOT EXISTS runtime_wait_run ON records(json_extract(data,'$.run_id')) WHERE kind='wait';
          CREATE INDEX IF NOT EXISTS runtime_call_run ON records(json_extract(data,'$.run_id')) WHERE kind='call';
          CREATE INDEX IF NOT EXISTS runtime_delivery_event ON records(json_extract(data,'$.event_id')) WHERE kind='inbox-delivery';
          CREATE INDEX IF NOT EXISTS runtime_input_pending ON records(json_extract(data,'$.receipt_pending')) WHERE kind='pi-input';
          PRAGMA user_version=1;`);
        this.indexCompletedEvents();
      }
    } catch (error) { this.db.close(); throw error; }
  }

  indexCompletedEvents() {
    this.transaction(() => {
      // One run can acknowledge several events, and more than one run can cover the same event.
      const insertEvents = `INSERT OR IGNORE INTO runtime_completed_events(conversation_id,event_id,run_id)
        SELECT json_extract(r.data,'$.conversation_id'),event.value,r.id
        FROM records r, json_each(r.data,'$.processed_event_ids') event
        WHERE r.kind='run' AND json_extract(r.data,'$.state')='completed'
          AND json_extract(r.data,'$.conversation_id') IS NOT NULL AND event.type='text'`;
      const hasTable = Boolean(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='runtime_completed_events'").get());
      if (!hasTable) {
        this.db.exec(`CREATE TABLE runtime_completed_events(
            conversation_id TEXT NOT NULL,event_id TEXT NOT NULL,run_id TEXT NOT NULL,
            PRIMARY KEY(conversation_id,event_id,run_id)) WITHOUT ROWID;
          CREATE INDEX runtime_completed_events_by_run ON runtime_completed_events(run_id);
          ${insertEvents};`);
      }
      const triggerSql = this.db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='runtime_completed_events_insert'").get()?.sql || '';
      if (!triggerSql.includes("json_extract(r.data,'$.conversation_id') IS NOT NULL")) {
        this.db.exec(`DROP TRIGGER IF EXISTS runtime_completed_events_insert;
          DROP TRIGGER IF EXISTS runtime_completed_events_update;
          DROP TRIGGER IF EXISTS runtime_completed_events_delete;
          CREATE TRIGGER runtime_completed_events_insert AFTER INSERT ON records
            WHEN NEW.kind='run' AND json_extract(NEW.data,'$.state')='completed' BEGIN
            ${insertEvents} AND r.id=NEW.id;
          END;
          CREATE TRIGGER runtime_completed_events_update AFTER UPDATE OF data ON records
            WHEN NEW.kind='run' AND (json_extract(NEW.data,'$.state')='completed' OR json_extract(OLD.data,'$.state')='completed') BEGIN
            DELETE FROM runtime_completed_events WHERE run_id=OLD.id;
            ${insertEvents} AND r.id=NEW.id;
          END;
          CREATE TRIGGER runtime_completed_events_delete AFTER DELETE ON records
            WHEN OLD.kind='run' AND json_extract(OLD.data,'$.state')='completed' BEGIN
            DELETE FROM runtime_completed_events WHERE run_id=OLD.id;
          END;`);
      }
    });
  }

  transaction(work) {
    if (this.inTransaction) return work();
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      const value = work();
      if (value?.then) throw new TypeError('SQLite transactions must be synchronous');
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally { this.inTransaction = false; }
  }

  putRecord(kind, record) {
    if (typeof kind !== 'string' || !kind || typeof record?.id !== 'string' || !record.id) throw new TypeError('Record requires kind and ID');
    this.db.prepare('INSERT INTO records(kind,id,data) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data')
      .run(kind, record.id, JSON.stringify(record));
    return record;
  }

  getRecord(kind, id) { return decode(this.db.prepare('SELECT data FROM records WHERE kind=? AND id=?').get(kind, id)); }

  deleteRecord(kind, id) { return this.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind, id).changes > 0; }
  listRecords(kind) { return this.db.prepare('SELECT data FROM records WHERE kind=? ORDER BY rowid').all(kind).map(decode); }

  clearHistory() {
    return this.transaction(() => {
      const tables = {}, records = {};
      const remove = this.db.prepare('DELETE FROM records WHERE kind=?');
      for (const kind of historyRecordKinds) {
        const count = Number(remove.run(kind).changes);
        if (count) records[kind] = count;
      }
      return { tables, records };
    });
  }

  close() { if (!this.closed) { this.db.close(); this.closed = true; } }
}
