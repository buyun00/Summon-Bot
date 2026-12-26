import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { TRANSIENT_EVENT_TYPES } from '../platform/delivery-records.mjs';

const DEFAULT_ARCHIVE_AGE_MS = 14 * 24 * 3600_000;
const DEFAULT_TRANSIENT_EVENT_TTL_MS = 24 * 3600_000;
const DEFAULT_MIN_PAYLOAD_BYTES = 4096;
// Strictly terminal statuses ONLY: never include 'unknown' (calls.mjs still treats 'unknown' as pending/awaiting late receipt!).
const TERMINAL_CALL_STATUS_SQL = "('completed','failed','cancelled','stopped','interrupted')";
const TERMINAL_OP_STATUS_SQL = "('completed','failed','cancelled','stopped','interrupted')";

function openArchiveDb(archivePath, { readOnly = false } = {}) {
  if (!readOnly) mkdirSync(dirname(archivePath), { recursive: true });
  const db = new DatabaseSync(archivePath, { readOnly });
  db.exec('PRAGMA busy_timeout=5000;');
  if (!readOnly) {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA auto_vacuum=INCREMENTAL;
      CREATE TABLE IF NOT EXISTS archived_records (
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (kind, id)
      );
      CREATE INDEX IF NOT EXISTS archived_records_kind_updated ON archived_records(kind, updated_at);
      CREATE TABLE IF NOT EXISTS archived_transcript_entries (
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        archived_at TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      ) WITHOUT ROWID;`);
  }
  return db;
}

function slimPlatformRecord(kind, raw, archivedAt) {
  const base = {
    id: raw.id,
    createdAt: raw.createdAt || raw.created_at || archivedAt,
    updatedAt: raw.updatedAt || raw.updated_at || archivedAt,
    archived_payload: true,
    archived_at: archivedAt,
    archive_ref: { db: 'archive.sqlite', kind, id: raw.id },
  };
  if (kind === 'platform-calls') {
    // Preserve EVERY control, permission, dedup, client retry, and receipt-routing field;
    // only offload bulky result/output bodies into archive.sqlite!
    const slimResult = raw.result && typeof raw.result === 'object'
      ? {
          archived_payload: true,
          ...(raw.result.status !== undefined ? { status: raw.result.status } : {}),
          ...(raw.result.code !== undefined ? { code: raw.result.code } : {}),
          ...(raw.result.error !== undefined ? { error: String(raw.result.error).slice(0, 320) } : {}),
          ...(raw.result.event !== undefined ? { event: raw.result.event } : {}),
          ...(raw.result.message?.id ? { message: { id: raw.result.message.id } } : {}),
        }
      : { archived_payload: true };
    return {
      ...base,
      ...(raw.kind ? { kind: raw.kind } : {}),
      ...(raw.tool ? { tool: raw.tool } : {}),
      ...(raw.status ? { status: raw.status } : {}),
      ...(raw.external !== undefined ? { external: raw.external } : {}),
      ...(raw.origin ? { origin: raw.origin } : {}),
      ...(raw.origin_bot !== undefined ? { origin_bot: raw.origin_bot } : {}),
      ...(raw.submitted_by ? { submitted_by: raw.submitted_by } : {}),
      ...(raw.initiating_principal ? { initiating_principal: raw.initiating_principal } : {}),
      ...(raw.execution_actor ? { execution_actor: raw.execution_actor } : {}),
      ...(raw.target !== undefined ? { target: raw.target } : {}),
      ...(raw.controls ? { controls: raw.controls } : {}),
      ...(raw.client_id !== undefined ? { client_id: raw.client_id } : {}),
      ...(raw.charge_account ? { charge_account: raw.charge_account } : {}),
      ...(raw.result_ref !== undefined ? { result_ref: raw.result_ref } : {}),
      return_refs: Array.isArray(raw.return_refs) ? raw.return_refs : [],
      ...(raw.source_event_ids ? { source_event_ids: raw.source_event_ids } : {}),
      ...(raw.shared_with ? { shared_with: raw.shared_with } : {}),
      ...(raw.shared_rooms ? { shared_rooms: raw.shared_rooms } : {}),
      ...(raw.result_access ? { result_access: raw.result_access } : {}),
      ...(raw.receipt_time ? { receipt_time: raw.receipt_time } : {}),
      ...(raw.safe_to_disconnect !== undefined ? { safe_to_disconnect: raw.safe_to_disconnect } : {}),
      ...(raw.dedup_key ? { dedup_key: raw.dedup_key } : {}),
      ...(raw.idempotency_key ? { idempotency_key: raw.idempotency_key } : {}),
      ...(raw.request_id ? { request_id: raw.request_id } : {}),
      result: slimResult,
    };
  }
  return {
    ...base,
    ...(raw.session_id ? { session_id: raw.session_id } : {}),
    ...(raw.call_id ? { call_id: raw.call_id } : {}),
    ...(raw.status ? { status: raw.status } : {}),
    ...(raw.input_revision !== undefined ? { input_revision: raw.input_revision } : {}),
    ...(raw.cwd ? { cwd: raw.cwd } : {}),
    ...(raw.protocol ? { protocol: raw.protocol } : {}),
    ...(raw.started_at ? { started_at: raw.started_at } : {}),
    ...(raw.finished_at ? { finished_at: raw.finished_at } : {}),
    ...(raw.native_session_id ? { native_session_id: raw.native_session_id } : {}),
    ...(raw.resumable !== undefined ? { resumable: raw.resumable } : {}),
    ...(raw.steer_mode ? { steer_mode: raw.steer_mode } : {}),
    ...(Number.isInteger(raw.exit_code) ? { exit_code: raw.exit_code } : {}),
    ...(raw.exit_signal ? { exit_signal: raw.exit_signal } : {}),
    ...(raw.error ? { error: String(raw.error).slice(0, 320) } : {}),
  };
}

// Safely archive heavy >14d terminal platform payloads (platform-calls, session-operations)
// to sibling archive.sqlite (2-phase: commit archive first, then slim hot record).
// Never deletes dedup/identity shells, never touches messages, never runs full VACUUM.
export function archiveColdPlatformRecords(store, {
  maxAgeMs = DEFAULT_ARCHIVE_AGE_MS,
  minPayloadBytes = DEFAULT_MIN_PAYLOAD_BYTES,
  batchLimit = 300,
} = {}) {
  if (!store?.db || store.closed || !store.path || store.path === ':memory:') return { archived: 0 };
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs - Math.max(3600_000, Number(maxAgeMs) || DEFAULT_ARCHIVE_AGE_MS)).toISOString();
  const limit = Math.max(1, Math.min(1000, Math.floor(Number(batchLimit) || 300)));
  const minBytes = Math.max(512, Math.floor(Number(minPayloadBytes) || DEFAULT_MIN_PAYLOAD_BYTES));

  const rawRows = store.db.prepare(`
    SELECT kind, id, created_at, updated_at, data
    FROM records
    WHERE updated_at < ?
      AND length(data) > ?
      AND json_extract(data, '$.archived_payload') IS NULL
      AND (
        (kind = 'platform-calls' AND json_extract(data, '$.status') IN ${TERMINAL_CALL_STATUS_SQL})
        OR (kind = 'session-operations' AND json_extract(data, '$.status') IN ${TERMINAL_OP_STATUS_SQL})
      )
    ORDER BY updated_at ASC
    LIMIT ?
  `).all(cutoffIso, minBytes, limit);

  if (!rawRows.length) return { archived: 0 };

  // Never archive the latest operation of a still-resumable session so kind:'next' always keeps
  // origin_exec_input, input_revision, and cwd directly in the hot record.
  const latestOpBySessionStmt = store.db.prepare(`
    SELECT id FROM records
    WHERE kind = 'session-operations' AND json_extract(data, '$.session_id') = ?
    ORDER BY COALESCE(json_extract(data, '$.input_revision'), 0) DESC, updated_at DESC
    LIMIT 1
  `);
  const rows = [];
  for (const row of rawRows) {
    if (row.kind === 'session-operations') {
      let parsed;
      try { parsed = JSON.parse(row.data); } catch { continue; }
      if (parsed?.resumable && parsed.session_id) {
        const latest = latestOpBySessionStmt.get(parsed.session_id);
        if (latest && latest.id === row.id) continue;
      }
    }
    rows.push(row);
  }
  if (!rows.length) return { archived: 0 };

  const archivePath = join(dirname(store.path), 'archive.sqlite');
  const archiveDb = openArchiveDb(archivePath);
  try {
    const putArchive = archiveDb.prepare(`
      INSERT INTO archived_records(kind, id, created_at, updated_at, archived_at, data)
      VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(kind, id) DO UPDATE SET updated_at=excluded.updated_at, archived_at=excluded.archived_at, data=excluded.data
    `);
    archiveDb.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows) {
        putArchive.run(row.kind, row.id, row.created_at, row.updated_at, nowIso, row.data);
      }
      archiveDb.exec('COMMIT');
    } catch (err) {
      archiveDb.exec('ROLLBACK');
      throw err;
    }
  } finally {
    archiveDb.close();
  }

  let archived = 0;
  const updateHot = store.db.prepare('UPDATE records SET data=? WHERE kind=? AND id=?');
  store.transaction(() => {
    for (const row of rows) {
      let parsed;
      try { parsed = JSON.parse(row.data); } catch { continue; }
      const slim = slimPlatformRecord(row.kind, parsed, nowIso);
      updateHot.run(JSON.stringify(slim), row.kind, row.id);
      archived++;
    }
  });
  return { archived, archivePath };
}

// Safely TTL-prune transient platform-events (call.receipt, work.tool, field.activate, etc.)
// once they are older than maxAgeMs AND have no active platform-deliveries referencing them.
export function pruneOldTransientEvents(store, {
  maxAgeMs = DEFAULT_TRANSIENT_EVENT_TTL_MS,
  batchLimit = 500,
} = {}) {
  if (!store?.db || store.closed) return { pruned: 0 };
  const transientTypes = [...TRANSIENT_EVENT_TYPES];
  if (!transientTypes.length) return { pruned: 0 };
  const cutoffIso = new Date(Date.now() - Math.max(3600_000, Number(maxAgeMs) || DEFAULT_TRANSIENT_EVENT_TTL_MS)).toISOString();
  const limit = Math.max(1, Math.min(2000, Math.floor(Number(batchLimit) || 500)));
  const placeholders = transientTypes.map(() => '?').join(',');
  const candidates = store.db.prepare(`
    SELECT e.id
    FROM records e
    WHERE e.kind = 'platform-events'
      AND e.updated_at < ?
      AND json_extract(e.data, '$.type') IN (${placeholders})
      AND NOT EXISTS (
        SELECT 1 FROM records d
        WHERE d.kind = 'platform-deliveries'
          AND json_extract(d.data, '$.event_id') = e.id
      )
    ORDER BY e.updated_at ASC
    LIMIT ?
  `).all(cutoffIso, ...transientTypes, limit);
  if (!candidates.length) return { pruned: 0 };
  const del = store.db.prepare("DELETE FROM records WHERE kind='platform-events' AND id=?");
  let pruned = 0;
  store.transaction(() => {
    for (const row of candidates) {
      pruned += Number(del.run(row.id).changes || 0);
    }
  });
  return { pruned };
}

// Archive a specific run's transcript_entries to sibling archive.sqlite before removing from hot DB.
export function archiveBotRunTranscript(botStore, storePath, runId) {
  if (!botStore?.db || botStore.closed || !storePath || storePath === ':memory:' || !runId) return 0;
  const entries = botStore.db.prepare(
    'SELECT run_id, seq, data FROM transcript_entries WHERE run_id=? ORDER BY seq',
  ).all(runId);
  if (!entries.length) return 0;
  const nowIso = new Date().toISOString();
  const archivePath = join(dirname(storePath), 'archive.sqlite');
  const archiveDb = openArchiveDb(archivePath);
  try {
    const putEntry = archiveDb.prepare(`
      INSERT OR REPLACE INTO archived_transcript_entries(run_id, seq, archived_at, data)
      VALUES(?, ?, ?, ?)
    `);
    archiveDb.exec('BEGIN IMMEDIATE');
    try {
      for (const e of entries) putEntry.run(e.run_id, e.seq, nowIso, e.data);
      archiveDb.exec('COMMIT');
    } catch (err) {
      archiveDb.exec('ROLLBACK');
      throw err;
    }
  } finally {
    archiveDb.close();
  }
  return entries.length;
}

// Safely archive >14d terminal Bot transcript_entries to sibling archive.sqlite
// before removing them from hot bot state.sqlite (never drops active or un-aged runs).
export function archiveColdBotTranscripts(botStore, storePath, {
  maxAgeMs = DEFAULT_ARCHIVE_AGE_MS,
  batchLimit = 100,
} = {}) {
  if (!botStore?.db || botStore.closed || !storePath || storePath === ':memory:') return { archivedRuns: 0, archivedEntries: 0 };
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs - Math.max(3600_000, Number(maxAgeMs) || DEFAULT_ARCHIVE_AGE_MS)).toISOString();
  const limit = Math.max(1, Math.min(500, Math.floor(Number(batchLimit) || 100)));

  const candidateRuns = botStore.db.prepare(`
    SELECT DISTINCT t.run_id AS run_id
    FROM transcript_entries t
    JOIN records r ON r.kind='run' AND r.id=t.run_id
    WHERE json_extract(r.data, '$.state') IN ('completed','stopped','cancelled','access_revoked','archived')
      AND COALESCE(json_extract(r.data, '$.updated_at'), json_extract(r.data, '$.created_at'), '') != ''
      AND COALESCE(json_extract(r.data, '$.updated_at'), json_extract(r.data, '$.created_at'), '') < ?
    LIMIT ?
  `).all(cutoffIso, limit).map(r => r.run_id);

  if (!candidateRuns.length) return { archivedRuns: 0, archivedEntries: 0 };

  const placeholders = candidateRuns.map(() => '?').join(',');
  const entries = botStore.db.prepare(`
    SELECT run_id, seq, data FROM transcript_entries
    WHERE run_id IN (${placeholders})
    ORDER BY run_id, seq
  `).all(...candidateRuns);

  const archivePath = join(dirname(storePath), 'archive.sqlite');
  if (entries.length) {
    const archiveDb = openArchiveDb(archivePath);
    try {
      const putEntry = archiveDb.prepare(`
        INSERT OR REPLACE INTO archived_transcript_entries(run_id, seq, archived_at, data)
        VALUES(?, ?, ?, ?)
      `);
      archiveDb.exec('BEGIN IMMEDIATE');
      try {
        for (const e of entries) {
          putEntry.run(e.run_id, e.seq, nowIso, e.data);
        }
        archiveDb.exec('COMMIT');
      } catch (err) {
        archiveDb.exec('ROLLBACK');
        throw err;
      }
    } finally {
      archiveDb.close();
    }
  }

  botStore.transaction(() => {
    for (const runId of candidateRuns) {
      botStore.deleteTranscript(runId);
    }
  });
  return { archivedRuns: candidateRuns.length, archivedEntries: entries.length, archivePath };
}

export function readArchivedRecord(storePath, kind, id) {
  if (!storePath || storePath === ':memory:' || !kind || !id) return null;
  const archivePath = join(dirname(storePath), 'archive.sqlite');
  if (!existsSync(archivePath)) return null;
  let db;
  try {
    db = openArchiveDb(archivePath, { readOnly: true });
    const row = db.prepare('SELECT data FROM archived_records WHERE kind=? AND id=?').get(String(kind), String(id));
    return row ? JSON.parse(row.data) : null;
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
  }
}

export function readArchivedTranscript(storePath, runId, { fromSeq = 0, limit = null, tail = null } = {}) {
  if (!storePath || storePath === ':memory:' || !runId) return [];
  const archivePath = join(dirname(storePath), 'archive.sqlite');
  if (!existsSync(archivePath)) return [];
  let db;
  try {
    db = openArchiveDb(archivePath, { readOnly: true });
    if (Number.isSafeInteger(tail) && tail > 0) {
      return db.prepare('SELECT seq, data FROM archived_transcript_entries WHERE run_id=? ORDER BY seq DESC LIMIT ?')
        .all(runId, tail).reverse().map(r => ({ seq: r.seq, message: JSON.parse(r.data) }));
    }
    if (Number.isSafeInteger(limit) && limit > 0) {
      return db.prepare('SELECT seq, data FROM archived_transcript_entries WHERE run_id=? AND seq>=? ORDER BY seq LIMIT ?')
        .all(runId, Math.max(0, Number(fromSeq) || 0), limit).map(r => ({ seq: r.seq, message: JSON.parse(r.data) }));
    }
    return db.prepare('SELECT seq, data FROM archived_transcript_entries WHERE run_id=? ORDER BY seq')
      .all(runId).map(r => ({ seq: r.seq, message: JSON.parse(r.data) }));
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch {}
  }
}

export function countArchivedTranscriptForRuns(storePath, runIds) {
  if (!storePath || storePath === ':memory:' || !Array.isArray(runIds) || !runIds.length) return 0;
  const archivePath = join(dirname(storePath), 'archive.sqlite');
  if (!existsSync(archivePath)) return 0;
  let db;
  try {
    db = openArchiveDb(archivePath, { readOnly: true });
    const placeholders = runIds.map(() => '?').join(',');
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM archived_transcript_entries WHERE run_id IN (${placeholders})`).get(...runIds);
    return Number(row?.cnt || 0);
  } catch {
    return 0;
  } finally {
    try { db?.close(); } catch {}
  }
}

// Clear matching archived platform records during explicit offline history cleanup (never touches usage/memory/files).
export function clearArchivedPlatformRecords(storePath, kinds = []) {
  if (!storePath || storePath === ':memory:' || !Array.isArray(kinds) || !kinds.length) return {};
  const archivePath = join(dirname(storePath), 'archive.sqlite');
  if (!existsSync(archivePath)) return {};
  const db = openArchiveDb(archivePath);
  try {
    const hasTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='archived_records'").get());
    if (!hasTable) return {};
    db.exec('PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
    const deleted = {};
    try {
      const del = db.prepare('DELETE FROM archived_records WHERE kind=?');
      for (const kind of kinds) {
        const count = Number(del.run(kind).changes);
        if (count) deleted[kind] = count;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);'); } catch {}
    return deleted;
  } finally {
    db.close();
  }
}

// Clear archived Bot transcript entries during explicit history cleanup (never touches usage/memory/files).
export function clearArchivedBotTranscripts(storePath) {
  if (!storePath || storePath === ':memory:') return 0;
  const archivePath = join(dirname(storePath), 'archive.sqlite');
  if (!existsSync(archivePath)) return 0;
  const db = openArchiveDb(archivePath);
  try {
    const hasTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='archived_transcript_entries'").get());
    if (!hasTable) return 0;
    db.exec('PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
    let removed = 0;
    try {
      removed = Number(db.prepare('DELETE FROM archived_transcript_entries').run().changes);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);'); } catch {}
    return removed;
  } finally {
    db.close();
  }
}
