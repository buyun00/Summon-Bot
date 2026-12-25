import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  clearArchivedBotTranscripts,
  countArchivedTranscriptForRuns,
  readArchivedTranscript,
} from '../../../capabilities/shared/cold-archive.mjs';
import { runtimeRecords as R } from './runtime-records.mjs';

const decode = row => row ? JSON.parse(row.data) : null;
const historyRecordKinds = [R.event, R.delivery, R.route, R.conversation, R.run, R.wait, R.call, R.transcript, R.checkpoint, R.input, R.fastRead];

/** SQLite stores active run transcript entries and independent processing positions. */
export class BotStore {
  constructor(path, { readOnly = false } = {}) {
    this.path = path;
    if (path !== ':memory:' && !readOnly) mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path, { readOnly });
    this.closed = false;
    this._nextSeq = new Map();
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA cache_size=-32000; PRAGMA temp_store=MEMORY;');
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (version > 2) throw new Error(`Unsupported Bot data schema ${version}`);
      if (!readOnly) {
        this.db.exec(`PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=1000;
          CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(kind,id));
          CREATE TABLE IF NOT EXISTS transcript_entries(
            run_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            data TEXT NOT NULL,
            PRIMARY KEY(run_id, seq)
          ) WITHOUT ROWID;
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
          PRAGMA user_version=2;`);
        this.indexCompletedEvents();
        this._putRecordStmt = this.db.prepare('INSERT INTO records(kind,id,data) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data');
        this._deleteRecordStmt = this.db.prepare('DELETE FROM records WHERE kind=? AND id=?');
        this._insertTranscriptStmt = this.db.prepare('INSERT INTO transcript_entries(run_id,seq,data) VALUES(?,?,?)');
        this._deleteTranscriptStmt = this.db.prepare('DELETE FROM transcript_entries WHERE run_id=?');
      }
      this._getRecordStmt = this.db.prepare('SELECT data FROM records WHERE kind=? AND id=?');
      this._listRecordsStmt = this.db.prepare('SELECT data FROM records WHERE kind=? ORDER BY rowid');
      this._maxTranscriptSeqStmt = this.db.prepare('SELECT COALESCE(MAX(seq), -1) AS max_seq FROM transcript_entries WHERE run_id=?');
      this._getTranscriptStmt = this.db.prepare('SELECT data FROM transcript_entries WHERE run_id=? ORDER BY seq');
      this._countTranscriptStmt = this.db.prepare('SELECT COUNT(*) AS cnt FROM transcript_entries WHERE run_id=?');
      this._sliceTranscriptStmt = this.db.prepare('SELECT seq, data FROM transcript_entries WHERE run_id=? AND seq>=? ORDER BY seq LIMIT ?');
      this._tailTranscriptStmt = this.db.prepare('SELECT seq, data FROM transcript_entries WHERE run_id=? ORDER BY seq DESC LIMIT ?');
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
          CREATE INDEX runtime_completed_events_by_event ON runtime_completed_events(event_id);
          ${insertEvents};`);
      } else {
        this.db.exec('CREATE INDEX IF NOT EXISTS runtime_completed_events_by_event ON runtime_completed_events(event_id);');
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
    this._putRecordStmt.run(kind, record.id, JSON.stringify(record));
    return record;
  }

  getRecord(kind, id) { return decode(this._getRecordStmt.get(kind, id)); }

  deleteRecord(kind, id) { return this._deleteRecordStmt.run(kind, id).changes > 0; }
  listRecords(kind) { return this._listRecordsStmt.all(kind).map(decode); }

  appendTranscriptEntry(runId, message) {
    let seq = this._nextSeq.get(runId);
    if (seq === undefined) {
      seq = Number(this._maxTranscriptSeqStmt.get(runId)?.max_seq ?? -1) + 1;
    }
    this._insertTranscriptStmt.run(runId, seq, JSON.stringify(message));
    this._nextSeq.set(runId, seq + 1);
    return seq;
  }

  getTranscript(runId) {
    const hot = this._getTranscriptStmt.all(runId).map(decode);
    if (hot.length) return hot;
    return readArchivedTranscript(this.path, runId).map(r => r.message);
  }

  hasHotTranscript(runId) {
    return Number(this._countTranscriptStmt.get(runId)?.cnt ?? 0) > 0;
  }

  countTranscript(runId) {
    const hot = Number(this._countTranscriptStmt.get(runId)?.cnt ?? 0);
    if (hot > 0) return hot;
    return countArchivedTranscriptForRuns(this.path, [runId]);
  }

  countTranscriptForRuns(runIds) {
    if (!runIds?.length) return 0;
    const placeholders = runIds.map(() => '?').join(',');
    const hotRows = this.db.prepare(`SELECT run_id, COUNT(*) AS cnt FROM transcript_entries WHERE run_id IN (${placeholders}) GROUP BY run_id`).all(...runIds);
    let total = 0;
    const hotRunIds = new Set();
    for (const r of hotRows) {
      total += Number(r.cnt || 0);
      hotRunIds.add(r.run_id);
    }
    const missingIds = runIds.filter(id => !hotRunIds.has(id));
    if (missingIds.length) {
      total += countArchivedTranscriptForRuns(this.path, missingIds);
    }
    return total;
  }

  getTranscriptSlice(runId, fromSeq = 0, limit = 25) {
    const hot = this._sliceTranscriptStmt.all(runId, fromSeq, limit).map(row => ({ seq: row.seq, message: JSON.parse(row.data) }));
    if (hot.length) return hot;
    if (Number(this._countTranscriptStmt.get(runId)?.cnt ?? 0) > 0) return [];
    return readArchivedTranscript(this.path, runId, { fromSeq, limit });
  }

  getTranscriptTail(runId, limit = 3) {
    const hot = this._tailTranscriptStmt.all(runId, limit).reverse().map(row => ({ seq: row.seq, message: JSON.parse(row.data) }));
    if (hot.length) return hot;
    return readArchivedTranscript(this.path, runId, { tail: limit });
  }

  deleteTranscript(runId) {
    this._nextSeq.delete(runId);
    const changes = Number(this._deleteTranscriptStmt.run(runId).changes);
    this.deleteRecord(R.transcript, runId);
    return changes;
  }

  clearHistory() {
    const hot = this.transaction(() => {
      const tables = {}, records = {};
      const remove = this.db.prepare('DELETE FROM records WHERE kind=?');
      for (const kind of historyRecordKinds) {
        const count = Number(remove.run(kind).changes);
        if (count) records[kind] = count;
      }
      const entriesRemoved = Number(this.db.prepare('DELETE FROM transcript_entries').run().changes);
      this._nextSeq.clear();
      if (entriesRemoved) tables.transcript_entries = entriesRemoved;
      return { tables, records };
    });
    const archivedRemoved = clearArchivedBotTranscripts(this.path);
    if (archivedRemoved) hot.tables.archived_transcript_entries = archivedRemoved;
    return hot;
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
