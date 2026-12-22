import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CREDENTIAL_FILE_RE, safeReadText, openReadOnlySqlite, pickPrimaryWorkspaceFromUris, cleanHostPath, parseTimestampIso, redactText, BLACKLIST_DIRS } from './history-files.mjs';

function extractBrainFallbackTitle(dirPath) {
  if (!dirPath || !existsSync(dirPath)) return '';
  try {
    const mdFiles = readdirSync(dirPath).filter(f => f.endsWith('.md') && !CREDENTIAL_FILE_RE.test(f));
    for (const f of mdFiles.slice(0, 3)) {
      const head = safeReadText(join(dirPath, f), 500);
      const lines = head.split('\n').map(l => l.trim()).filter(Boolean);
      const heading = lines.find(l => l.startsWith('#'));
      if (heading) return heading.replace(/^#+\s*/, '').trim();
      if (lines[0]) return lines[0].replace(/^[-*>\s]+/, '').trim();
    }
  } catch {}
  return '';
}

export function agyHomesList(agyHome) {
  const home = homedir();
  const roots = [
    { kind: 'desktop', dir: agyHome || join(home, '.gemini', 'antigravity') },
    { kind: 'cli', dir: join(home, '.gemini', 'antigravity-cli') },
  ];
  return roots.filter(r => r.dir && existsSync(r.dir));
}

export function readAgyConversationsPreview(agyHome, maxItems = 120) {
  const roots = agyHomesList(agyHome);
  const byId = new Map();
  let desktopCount = 0;
  let cliCount = 0;
  let brainOnlyCount = 0;

  const mergeConv = item => {
    if (!item?.id) return;
    const prev = byId.get(item.id);
    if (!prev) {
      byId.set(item.id, item);
      return;
    }
    const prevTs = Date.parse(prev.updated_at || 0) || 0;
    const nextTs = Date.parse(item.updated_at || 0) || 0;
    byId.set(item.id, {
      ...prev,
      ...(nextTs >= prevTs ? { updated_at: item.updated_at || prev.updated_at } : {}),
      title: prev.title || item.title,
      cwd: prev.cwd || item.cwd,
      raw_dir: prev.raw_dir || item.raw_dir,
      step_count: Math.max(prev.step_count || 0, item.step_count || 0),
    });
  };

  for (const root of roots) {
    ({ desktopCount, cliCount } = readAgyIndex({ root, desktopCount, cliCount, mergeConv }));

    const brainRoot = join(root.dir, 'brain');
    if (existsSync(brainRoot)) {
      try {
        for (const e of readdirSync(brainRoot, { withFileTypes: true })) {
          if (!e.isDirectory() || e.name.startsWith('.') || BLACKLIST_DIRS.has(e.name)) continue;
          if (byId.has(e.name)) continue;
          const full = join(brainRoot, e.name);
          let mtimeMs = 0;
          try { mtimeMs = statSync(full).mtimeMs; } catch {}
          const title = extractBrainFallbackTitle(full);
          if (!title) continue;
          brainOnlyCount++;
          mergeConv({
            tool: 'agy',
            id: e.name,
            title: redactText(title, 120),
            cwd: '',
            updated_at: mtimeMs ? new Date(mtimeMs).toISOString() : null,
            raw_dir: full,
          });
        }
      } catch {}
    }
  }

  const all = [...byId.values()].sort((a, b) => (Date.parse(b.updated_at || 0) || 0) - (Date.parse(a.updated_at || 0) || 0));
  const sessions = all.slice(0, maxItems);
  const withWorkspaceCount = all.filter(item => Boolean(item.cwd)).length;
  return {
    sessions,
    total_count: all.length,
    returned_count: sessions.length,
    truncated: all.length > sessions.length,
    details: {
      desktop_summaries: desktopCount,
      cli_summaries: cliCount,
      brain_only: brainOnlyCount,
      with_workspace_count: withWorkspaceCount,
    },
  };
}

export function readAgyFtsTurnsDetailed(agyHome, conversationId) {
  const empty = { turns: [], file_path: null, coverage: { bidirectional: false, has_agent_body: false, chunk_count: 0, truncated: false, read_range: 'missing' } };
  if (!conversationId) return empty;
  for (const root of agyHomesList(agyHome)) {
    const dbPath = join(root.dir, 'conversation_summaries.db');
    const db = openReadOnlySqlite(dbPath);
    if (!db) continue;
    try {
      const hasFts = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversations_fts'").get();
      if (!hasFts) continue;
      const colNames = new Set(db.prepare('PRAGMA table_info(conversations_fts)').all().map(c => c.name));
      const agentCol = colNames.has('agent_body') ? 'agent_body' : (colNames.has('assistant_body') ? 'assistant_body' : null);
      const selectCols = ['chunk_index', 'user_body', ...(agentCol ? [agentCol] : []), 'last_modified_time'].join(', ');
      const rows = db.prepare(`SELECT ${selectCols} FROM conversations_fts WHERE conversation_id = ? ORDER BY chunk_index ASC`).all(conversationId);
      if (!rows.length) continue;
      const items = [];
      for (const row of rows) {
        const chunkIndex = row.chunk_index ?? null;
        const at = parseTimestampIso(row.last_modified_time);
        const uBody = String(row.user_body || '').trim();
        if (uBody) {
          items.push({ role: 'user', chunk_index: chunkIndex, provenance: 'agy_fts_chunk', at, text: redactText(uBody) });
        }
        if (agentCol && row[agentCol]) {
          const aBody = String(row[agentCol] || '').trim();
          if (aBody) {
            items.push({ role: 'assistant', chunk_index: chunkIndex, provenance: 'agy_fts_chunk', at, text: redactText(aBody) });
          }
        }
      }
      if (!items.length) continue;
      return {
        turns: items,
        file_path: dbPath,
        coverage: {
          bidirectional: Boolean(agentCol),
          has_agent_body: Boolean(agentCol),
          file_path: dbPath,
          chunk_count: rows.length,
          truncated: false,
          read_range: 'all_chunks',
        },
      };
    } catch {} finally {
      try { db.close(); } catch {}
    }
  }
  return empty;
}

function readAgyIndex({ root, desktopCount, cliCount, mergeConv }) {
  const dbPath = join(root.dir, 'conversation_summaries.db');
  const db = openReadOnlySqlite(dbPath);
  if (db) {
    try {
      const hasSummaries = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_summaries'").get();
      if (hasSummaries) {
        const hasFts = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversations_fts'").get());
        const ftsFirstById = new Map();
        if (hasFts) {
          try {
            for (const row of db.prepare('SELECT conversation_id, title, workspace, substr(user_body, 1, 200) AS user_head FROM conversations_fts WHERE chunk_index = 0').all()) {
              if (row?.conversation_id) ftsFirstById.set(row.conversation_id, row);
            }
          } catch {}
        }
        const rows = db.prepare(`
            SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris,
                   parent_conversation_id, nesting_depth, last_user_input_time
            FROM conversation_summaries
            ORDER BY last_modified_time DESC
          `).all();
        for (const row of rows) {
          const cid = String(row.conversation_id || '').trim();
          if (!cid) continue;
          if ((row.nesting_depth || 0) > 0 && row.parent_conversation_id) continue;
          const fts = ftsFirstById.get(cid);
          const brainDir = join(root.dir, 'brain', cid);
          const hasBrain = existsSync(brainDir);
          let title = String(row.title || '').trim()
            || String(fts?.title || '').trim()
            || String(row.preview || '').split('\n').map(l => l.trim()).find(Boolean)
            || String(fts?.user_head || '').split('\n').map(l => l.trim()).find(Boolean)
            || (hasBrain ? extractBrainFallbackTitle(brainDir) : '');
          const stepCount = Number(row.step_count || 0);
          if (!title && stepCount <= 0 && !hasBrain) continue;
          const cwd = pickPrimaryWorkspaceFromUris(row.workspace_uris) || cleanHostPath(fts?.workspace || '');
          const updatedAt = parseTimestampIso(row.last_modified_time) || parseTimestampIso(row.last_user_input_time);
          if (root.kind === 'desktop') desktopCount++;
          else cliCount++;
          mergeConv({
            tool: 'agy',
            id: cid,
            title: redactText(title || `AGY 会话 ${cid.slice(0, 8)}`, 120),
            cwd,
            updated_at: updatedAt,
            step_count: stepCount,
            raw_dir: hasBrain ? brainDir : null,
          });
        }
      }
    } catch {} finally {
      try { db.close(); } catch {}
    }
  }
  return { desktopCount, cliCount };
}
