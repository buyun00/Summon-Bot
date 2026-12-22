import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openReadOnlySqlite, redactText, cleanHostPath, parseTimestampIso, BLACKLIST_DIRS } from './history-files.mjs';

function findLatestCodexStateDb(codexHome) {
  if (!codexHome || !existsSync(codexHome)) return null;
  try {
    const candidates = readdirSync(codexHome)
      .map(name => {
        const match = /^state_(\d+)\.sqlite$/i.exec(name);
        return match ? { name, version: Number(match[1]), path: join(codexHome, name) } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.version - a.version);
    return candidates[0]?.path || null;
  } catch {
    return null;
  }
}

function countCodexDiskRollouts(codexHome) {
  const archivedDir = join(codexHome, 'archived_sessions');
  let archivedFiles = 0;
  if (existsSync(archivedDir)) {
    try {
      archivedFiles = readdirSync(archivedDir).filter(f => f.endsWith('.jsonl') || f.endsWith('.jsonl.zst')).length;
    } catch {}
  }
  return { archived_files: archivedFiles };
}

function isAutomatedCodexThread(source, title) {
  const src = String(source || '').trim().toLowerCase();
  const cleanTitle = String(title || '').trim();
  if (src === 'exec' || src.startsWith('{"subagent"')) return true;
  if (/^summon-exec\b/i.test(cleanTitle)) return true;
  return false;
}

export function readCodexSessionsPreview(codexHome, maxEntries = 200) {
  const diskCounts = countCodexDiskRollouts(codexHome);
  const stateDbPath = findLatestCodexStateDb(codexHome);
  const db = openReadOnlySqlite(stateDbPath);
  if (db) {
    try {
      const hasThreads = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='threads'").get();
      if (hasThreads) {
        const stats = db.prepare(`
          SELECT
            COUNT(*) AS total_threads,
            SUM(CASE WHEN archived = 1 THEN 1 ELSE 0 END) AS archived_threads,
            SUM(CASE WHEN LOWER(COALESCE(source,'')) NOT IN ('exec')
              AND COALESCE(source,'') NOT LIKE '{"subagent"%'
              AND LOWER(COALESCE(title,'')) NOT LIKE 'summon-exec%' THEN 1 ELSE 0 END) AS interactive_threads
          FROM threads
        `).get();
        const rows = db.prepare(`
          SELECT id, title, cwd, source, archived, created_at, updated_at, rollout_path
          FROM threads
          WHERE LOWER(COALESCE(source,'')) NOT IN ('exec')
            AND COALESCE(source,'') NOT LIKE '{"subagent"%'
            AND LOWER(COALESCE(title,'')) NOT LIKE 'summon-exec%'
          ORDER BY updated_at DESC
          LIMIT ?
        `).all(maxEntries);
        const sessions = rows.map(row => ({
          tool: 'codex',
          id: String(row.id || ''),
          title: redactText(String(row.title || '').split('\n')[0], 120),
          cwd: cleanHostPath(row.cwd || ''),
          updated_at: parseTimestampIso(row.updated_at || row.created_at),
          archived: Boolean(row.archived),
          rollout_path: cleanHostPath(row.rollout_path || ''),
        }));
        const totalInteractive = Number(stats?.interactive_threads || 0);
        const totalAll = Number(stats?.total_threads || 0);
        const archivedThreads = Number(stats?.archived_threads || 0);
        return {
          sessions,
          total_count: totalInteractive,
          returned_count: sessions.length,
          truncated: totalInteractive > sessions.length,
          details: {
            source_backend: 'state_db',
            total_threads_all: totalAll,
            interactive_threads: totalInteractive,
            active_threads: Math.max(0, totalAll - archivedThreads),
            archived_threads: archivedThreads,
            archived_rollout_files: diskCounts.archived_files,
          },
        };
      }
    } catch {} finally {
      try { db.close(); } catch {}
    }
  }

  return readCodexIndex(codexHome, maxEntries, diskCounts);
}

export function findCodexRolloutFile(codexHome, sessionId, hintedPath = '') {
  if (hintedPath) {
    const cleaned = cleanHostPath(hintedPath);
    if (cleaned && existsSync(cleaned)) return cleaned;
  }
  if (!sessionId) return null;
  const archivedDir = join(codexHome, 'archived_sessions');
  if (existsSync(archivedDir)) {
    try {
      const hit = readdirSync(archivedDir).find(name => (name.endsWith('.jsonl') || name.endsWith('.jsonl.zst')) && name.includes(sessionId));
      if (hit) return join(archivedDir, hit);
    } catch {}
  }
  const sessionsRoot = join(codexHome, 'sessions');
  if (!existsSync(sessionsRoot)) return null;
  const queue = [sessionsRoot];
  let visited = 0;
  while (queue.length && visited < 400) {
    const dir = queue.pop();
    visited++;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (BLACKLIST_DIRS.has(e.name)) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) queue.push(full);
      else if (e.isFile() && (e.name.endsWith('.jsonl') || e.name.endsWith('.jsonl.zst')) && e.name.includes(sessionId)) return full;
    }
  }
  return null;
}

function readCodexIndex(codexHome, maxEntries, diskCounts) {
  const allInteractive = [];
  const indexPath = join(codexHome, 'session_index.jsonl');
  if (existsSync(indexPath)) {
    try {
      const lines = readFileSync(indexPath, 'utf8').split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        try {
          const item = JSON.parse(line);
          if (!item || typeof item !== 'object') continue;
          const title = String(item.thread_name || item.title || '').trim();
          if (isAutomatedCodexThread(item.source, title)) continue;
          allInteractive.push({
            tool: 'codex',
            id: String(item.id || ''),
            title: redactText(title, 120),
            cwd: cleanHostPath(item.cwd || ''),
            updated_at: parseTimestampIso(item.updated_at || item.created_at),
          });
        } catch {}
      }
    } catch {}
  }
  const sessions = allInteractive.slice(-maxEntries).reverse();
  return {
    sessions,
    total_count: allInteractive.length,
    returned_count: sessions.length,
    truncated: allInteractive.length > sessions.length,
    details: {
      source_backend: 'session_index',
      archived_rollout_files: diskCounts.archived_files,
    },
  };
}
