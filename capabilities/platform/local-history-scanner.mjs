import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';
import { detectHostCommand, expandHomePath } from '../engines/service.mjs';
import { redactText as kernelRedactText } from '../shared/redaction.mjs';

const BLACKLIST_DIRS = new Set([
  'node_modules', '.tmp', 'tmp', 'cache', 'Cache', 'GPUCache', 'Code Cache',
  'dist', 'build', 'target', '.git', 'secrets', 'logs', '__pycache__',
]);

const CREDENTIAL_FILE_RE = /(?:^|[\\/])(?:\.env(?:\.[^\\/]+)?|auth\.json|credentials\.json|model-credentials\.json|deployment\.json|vault\.(?:json|enc|key(?:\.dpapi)?)|apns\.json|relay\.json|.*\.(?:key|pem|p8|p12|pfx|jks))$/i;

const DECISION_KEYWORD_RE = /(?:决定|约定|规则|不要|必须|改用|禁止|偏好|下次|优先|固定|统一|记住|红线|以后|不要再|别再|decided|decision|must|never|prefer|always|convention|rule|don't|do not)/i;

const RECENT_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

export function redactText(raw, maxLen = 600) {
  const text = kernelRedactText(String(raw || '').replace(/\r\n/g, '\n')).trim();
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

function safeReadText(filePath, maxBytes = 16_384) {
  if (!filePath || CREDENTIAL_FILE_RE.test(filePath) || !existsSync(filePath)) return '';
  try {
    const info = statSync(filePath);
    if (!info.isFile()) return '';
    return readFileSync(filePath, 'utf8').slice(0, maxBytes);
  } catch {
    return '';
  }
}

function detectTechStack(dirPath) {
  if (!dirPath || !existsSync(dirPath)) return [];
  const stack = [];
  const checks = [
    ['package.json', 'Node.js/JS'],
    ['tsconfig.json', 'TypeScript'],
    ['Cargo.toml', 'Rust'],
    ['pyproject.toml', 'Python'],
    ['requirements.txt', 'Python'],
    ['go.mod', 'Go'],
    ['pom.xml', 'Java'],
    ['build.gradle', 'Gradle/Android'],
    ['build.gradle.kts', 'Kotlin/Android'],
    ['Package.swift', 'Swift'],
    ['src-tauri/Cargo.toml', 'Tauri'],
    ['Assets', 'Unity'],
  ];
  for (const [marker, label] of checks) {
    if (existsSync(join(dirPath, marker)) && !stack.includes(label)) stack.push(label);
  }
  return stack.slice(0, 6);
}

function readGitMeta(dirPath) {
  if (!dirPath || !existsSync(join(dirPath, '.git'))) return null;
  try {
    const branch = execFileSync('git', ['-C', dirPath, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      timeout: 700,
      windowsHide: true,
      encoding: 'utf8',
    }).trim();
    const logOut = execFileSync('git', ['-C', dirPath, 'log', '-n', '6', '--pretty=format:%ad | %s', '--date=short'], {
      timeout: 700,
      windowsHide: true,
      encoding: 'utf8',
    }).trim();
    const recentCommits = logOut ? logOut.split(/\r?\n/).map(line => redactText(line, 140)).filter(Boolean) : [];
    return { branch: branch || 'main', recent_commits: recentCommits };
  } catch {
    return { branch: null, recent_commits: [] };
  }
}

function cleanHostPath(raw) {
  if (typeof raw !== 'string') return '';
  let p = raw.trim();
  if (!p) return '';
  if (p.startsWith('\\\\?\\UNC\\')) p = `\\\\${p.slice(8)}`;
  else if (p.startsWith('\\\\?\\')) p = p.slice(4);
  return p.replace(/[\\/]+$/, '');
}

function normalizeCwdKey(cwd) {
  const cleaned = cleanHostPath(cwd);
  if (!cleaned) return '';
  return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
}

function parseTimestampIso(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const str = String(value).trim();
  if (!str || str.startsWith('0001-01-01')) return null;
  if (/^\d{10,13}$/.test(str)) return parseTimestampIso(Number(str));
  const ms = Date.parse(str);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function parseWorkspaceUri(uri) {
  if (typeof uri !== 'string' || !uri.trim()) return '';
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith('file://')) return cleanHostPath(trimmed);
  try {
    return cleanHostPath(fileURLToPath(trimmed));
  } catch {
    try {
      const decoded = decodeURIComponent(trimmed.replace(/^file:\/\/\/?/i, ''));
      return cleanHostPath(decoded);
    } catch {
      return '';
    }
  }
}

function pickPrimaryWorkspaceFromUris(rawUris) {
  let uris = [];
  if (Array.isArray(rawUris)) uris = rawUris;
  else if (typeof rawUris === 'string' && rawUris.trim()) {
    try {
      const parsed = JSON.parse(rawUris);
      if (Array.isArray(parsed)) uris = parsed;
    } catch {}
  }
  const homeKey = normalizeCwdKey(homedir());
  let fallback = '';
  for (const uri of uris) {
    const path = parseWorkspaceUri(uri);
    if (!path) continue;
    if (!fallback) fallback = path;
    if (normalizeCwdKey(path) !== homeKey) return path;
  }
  return fallback;
}

function openReadOnlySqlite(dbPath) {
  if (!dbPath || !existsSync(dbPath)) return null;
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}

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

function readCodexSessionsPreview(codexHome, maxEntries = 200) {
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

function readClaudeProjectsPreview(claudeHome, maxProjects = 40) {
  const all = [];
  const projectsDir = join(claudeHome, 'projects');
  if (!existsSync(projectsDir)) {
    return { sessions: [], total_count: 0, returned_count: 0, truncated: false };
  }
  try {
    const entries = readdirSync(projectsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || BLACKLIST_DIRS.has(entry.name)) continue;
      const dir = join(projectsDir, entry.name);
      let latestMs = 0;
      let count = 0;
      try {
        for (const f of readdirSync(dir, { withFileTypes: true })) {
          if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
          count++;
          const m = statSync(join(dir, f.name)).mtimeMs;
          if (m > latestMs) latestMs = m;
        }
      } catch {}
      if (!count) continue;
      const decodedName = entry.name.replace(/--+/g, '/').replace(/^-/, '');
      all.push({
        tool: 'claude-code',
        id: entry.name,
        title: redactText(decodedName.split('/').at(-1) || entry.name, 100),
        cwd: existsSync(decodedName) ? cleanHostPath(decodedName) : '',
        updated_at: latestMs ? new Date(latestMs).toISOString() : null,
        session_count: count,
        raw_dir: dir,
      });
    }
  } catch {}
  all.sort((a, b) => (Date.parse(b.updated_at || 0) || 0) - (Date.parse(a.updated_at || 0) || 0));
  const sessions = all.slice(0, maxProjects);
  return {
    sessions,
    total_count: all.length,
    returned_count: sessions.length,
    truncated: all.length > sessions.length,
  };
}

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

function agyHomesList(agyHome) {
  const home = homedir();
  const roots = [
    { kind: 'desktop', dir: agyHome || join(home, '.gemini', 'antigravity') },
    { kind: 'cli', dir: join(home, '.gemini', 'antigravity-cli') },
  ];
  return roots.filter(r => r.dir && existsSync(r.dir));
}

function readAgyConversationsPreview(agyHome, maxItems = 120) {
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

function findCodexRolloutFile(codexHome, sessionId, hintedPath = '') {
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

const CORRECTION_OR_OUTCOME_RE = /(?:改用|改成|换成|不要|否决|失败|报错|已解决|已跑通|最终方案|结论|原因|fixed|resolved|failed|rejected|conclusion|workaround|root cause|deployed|connected)/i;

function readBoundedJsonlText(filePath, { maxDirectBytes = 12 * 1024 * 1024, headBytes = 2 * 1024 * 1024, tailBytes = 6 * 1024 * 1024 } = {}) {
  const info = statSync(filePath);
  if (!info.isFile()) return null;
  if (filePath.endsWith('.zst')) {
    const compressed = readFileSync(filePath);
    const full = zstdDecompressSync(compressed).toString('utf8');
    if (full.length <= maxDirectBytes) {
      return { raw: full, fileSizeBytes: info.size, truncated: false, readRange: 'full' };
    }
    const headCut = full.lastIndexOf('\n', headBytes);
    const tailStart = full.indexOf('\n', Math.max(headBytes, full.length - tailBytes));
    const headPart = headCut > 0 ? full.slice(0, headCut) : full.slice(0, headBytes);
    const tailPart = tailStart > 0 ? full.slice(tailStart + 1) : full.slice(-tailBytes);
    return { raw: `${headPart}\n${tailPart}`, fileSizeBytes: info.size, truncated: true, readRange: 'head+tail' };
  }
  if (info.size <= maxDirectBytes) {
    return { raw: readFileSync(filePath, 'utf8'), fileSizeBytes: info.size, truncated: false, readRange: 'full' };
  }
  const fd = openSync(filePath, 'r');
  try {
    const headLen = Math.min(headBytes, info.size);
    const headBuf = Buffer.alloc(headLen);
    readSync(fd, headBuf, 0, headLen, 0);
    const tailLen = Math.min(tailBytes, Math.max(0, info.size - headLen));
    const tailBuf = Buffer.alloc(tailLen);
    if (tailLen > 0) readSync(fd, tailBuf, 0, tailLen, info.size - tailLen);
    const headStr = headBuf.toString('utf8');
    const tailStr = tailBuf.toString('utf8');
    const headEnd = headStr.lastIndexOf('\n');
    const tailStart = tailStr.indexOf('\n');
    const cleanHead = headEnd > 0 ? headStr.slice(0, headEnd) : headStr;
    const cleanTail = tailStart >= 0 ? tailStr.slice(tailStart + 1) : tailStr;
    return { raw: `${cleanHead}\n${cleanTail}`, fileSizeBytes: info.size, truncated: true, readRange: 'head+tail' };
  } finally {
    closeSync(fd);
  }
}

function extractMessageTextFromJsonl(obj) {
  const content = obj?.payload?.message ?? obj?.payload?.content ?? obj?.message?.content ?? obj?.content ?? '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(p => {
        if (typeof p === 'string') return p;
        if (!p || typeof p !== 'object') return '';
        if (p.type === 'tool_use' || p.type === 'toolCall' || p.type === 'thinking') return '';
        return p.text || p.input_text || p.output_text || '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function extractTurnsFromJsonlDetailed(filePath, maxTurns = 16) {
  const empty = { turns: [], coverage: { bidirectional: true, file_size_bytes: 0, truncated: false, read_range: 'missing', total_messages: 0 } };
  if (!filePath || CREDENTIAL_FILE_RE.test(filePath) || !existsSync(filePath)) return empty;
  let loaded;
  try {
    loaded = readBoundedJsonlText(filePath);
  } catch {
    return empty;
  }
  if (!loaded) return empty;
  const messages = [];
  for (const line of loaded.raw.split(/\r?\n/)) {
    if (!line || !line.startsWith('{')) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const rawRole = String(obj?.payload?.role || obj?.message?.role || obj?.role || '').toLowerCase();
    const isUser = rawRole === 'user' || obj?.type === 'user_message' || obj?.payload?.type === 'user_message';
    const isAssistant = rawRole === 'assistant' || obj?.type === 'agent_message' || obj?.payload?.type === 'agent_message';
    if (!isUser && !isAssistant) continue;
    // Skip internal wrapper messages or pure tool calls with no public reply text
    const text = extractMessageTextFromJsonl(obj);
    const clean = redactText(text, isAssistant ? 560 : 420);
    // #13: Keep short high-signal rejections/stops ("不要", "先停", "不对") — only drop 1-char noise.
    if (!clean || clean.length < 2) continue;
    if (/^<environment_context>|^# AGENTS\.md instructions|^<INSTRUCTIONS>|^<SYSTEM_MESSAGE>/i.test(clean)) continue;
    messages.push({
      role: isUser ? 'user' : 'assistant',
      at: obj.timestamp || obj.created_at || null,
      text: clean,
      ...(DECISION_KEYWORD_RE.test(clean) ? { decision_hit: true } : {}),
      ...(CORRECTION_OR_OUTCOME_RE.test(clean) ? { outcome_or_correction: true } : {}),
    });
  }
  let selected = messages;
  if (messages.length > maxTurns) {
    // Preserve opening pair, closing turns (including final assistant conclusions), and high-signal decision/outcome/correction turns.
    const picked = new Map();
    const add = idx => {
      if (idx >= 0 && idx < messages.length && !picked.has(idx)) picked.set(idx, messages[idx]);
    };
    add(0);
    add(1);
    for (let i = Math.max(0, messages.length - 5); i < messages.length; i++) add(i);
    for (let i = 2; i < messages.length - 5 && picked.size < maxTurns; i++) {
      if (messages[i].decision_hit || messages[i].outcome_or_correction) add(i);
    }
    selected = [...picked.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  }
  return {
    turns: selected,
    coverage: {
      bidirectional: true,
      file_size_bytes: loaded.fileSizeBytes,
      truncated: loaded.truncated || messages.length > selected.length,
      read_range: loaded.readRange,
      total_messages: messages.length,
      selected_messages: selected.length,
    },
  };
}

function readAgyFtsTurnsDetailed(agyHome, conversationId, maxTurns = 14) {
  const empty = { turns: [], coverage: { bidirectional: false, has_agent_body: false, chunk_count: 0, truncated: false, read_range: 'missing' } };
  if (!conversationId) return empty;
  for (const root of agyHomesList(agyHome)) {
    const db = openReadOnlySqlite(join(root.dir, 'conversation_summaries.db'));
    if (!db) continue;
    try {
      const hasFts = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversations_fts'").get();
      if (!hasFts) continue;
      const colNames = new Set(db.prepare('PRAGMA table_info(conversations_fts)').all().map(c => c.name));
      const agentCol = colNames.has('agent_body') ? 'agent_body' : (colNames.has('assistant_body') ? 'assistant_body' : null);
      const selectCols = ['chunk_index', 'user_body', ...(agentCol ? [agentCol] : []), 'last_modified_time'].join(', ');
      const rows = db.prepare(`SELECT ${selectCols} FROM conversations_fts WHERE conversation_id = ? ORDER BY chunk_index ASC LIMIT 12`).all(conversationId);
      if (!rows.length) continue;
      const items = [];
      for (const row of rows) {
        const chunkIndex = row.chunk_index ?? null;
        const at = parseTimestampIso(row.last_modified_time);
        const uBody = String(row.user_body || '').trim();
        if (uBody.length >= 4) {
          for (const part of uBody.split(/\r?\n+/).map(s => s.trim()).filter(s => s.length >= 4).slice(0, 4)) {
            items.push({ role: 'user', chunk_index: chunkIndex, provenance: 'agy_fts_chunk', at, text: redactText(part, 420) });
          }
        }
        if (agentCol && row[agentCol]) {
          const aBody = String(row[agentCol] || '').trim();
          if (aBody.length >= 4) {
            // Preserve chunk-level provenance without guessing artificial Q/A pairings.
            items.push({ role: 'assistant', chunk_index: chunkIndex, provenance: 'agy_fts_chunk', at, text: redactText(aBody, 560) });
          }
        }
      }
      if (!items.length) continue;
      let selected = items;
      if (items.length > maxTurns) {
        const picked = new Map();
        const add = idx => { if (idx >= 0 && idx < items.length && !picked.has(idx)) picked.set(idx, items[idx]); };
        add(0);
        add(1);
        for (let i = Math.max(0, items.length - 4); i < items.length; i++) add(i);
        for (let i = 2; i < items.length - 4 && picked.size < maxTurns; i++) {
          if (DECISION_KEYWORD_RE.test(items[i].text) || CORRECTION_OR_OUTCOME_RE.test(items[i].text)) add(i);
        }
        selected = [...picked.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
      }
      return {
        turns: selected,
        coverage: {
          bidirectional: Boolean(agentCol),
          has_agent_body: Boolean(agentCol),
          chunk_count: rows.length,
          truncated: items.length > selected.length || rows.length >= 12,
          read_range: rows.length >= 12 ? 'first_12_chunks' : 'all_chunks',
        },
      };
    } catch {} finally {
      try { db.close(); } catch {}
    }
  }
  return empty;
}

const HIGH_SIGNAL_LOCAL_TOOLS = Object.freeze([
  // AI / Agent CLIs & coding companions (not yet registered as engines)
  { id: 'cursor', name: 'Cursor', category: 'ai', commands: ['cursor'], dirs: ['~/.cursor'], watch: [{ path: '~/.cursor/skills', recursive: true }] },
  { id: 'windsurf', name: 'Windsurf', category: 'ai', commands: ['windsurf'], dirs: ['~/.windsurf', '~/.codeium/windsurf'] },
  { id: 'gemini-cli', name: 'Gemini CLI', category: 'ai', commands: ['gemini'], dirs: ['~/.gemini'] },
  { id: 'aider', name: 'Aider', category: 'ai', commands: ['aider'] },
  { id: 'goose', name: 'Goose', category: 'ai', commands: ['goose'], dirs: ['~/.config/goose'] },
  { id: 'qwen-code', name: 'Qwen Code', category: 'ai', commands: ['qwen'], dirs: ['~/.qwen'] },
  { id: 'copilot-cli', name: 'GitHub Copilot CLI', category: 'ai', commands: ['gh-copilot', 'copilot'] },
  { id: 'ollama', name: 'Ollama', category: 'ai', commands: ['ollama'], dirs: ['~/.ollama'] },
  { id: 'lmstudio', name: 'LM Studio', category: 'ai', commands: ['lms'], dirs: ['~/.lmstudio'] },
  { id: 'trae', name: 'Trae', category: 'ai', commands: ['trae'], dirs: ['~/.trae'] },
  { id: 'kiro', name: 'Kiro', category: 'ai', commands: ['kiro'], dirs: ['~/.kiro'] },
  { id: 'workbuddy', name: 'WorkBuddy', category: 'ai', commands: ['workbuddy'], dirs: ['~/.workbuddy'] },
  // Media / Audio / Video / Doc / Creative high-signal CLIs
  { id: 'ffmpeg', name: 'FFmpeg', category: 'media', commands: ['ffmpeg'], hint: '音视频剪辑、转码、抽帧与合并处理' },
  { id: 'whisper', name: 'Whisper', category: 'media', commands: ['whisper', 'faster-whisper', 'whisper-cli'], hint: '本地语音转文字、音视频字幕与带时间码中文纪要转录' },
  { id: 'yt-dlp', name: 'yt-dlp', category: 'media', commands: ['yt-dlp'], hint: '在线视频与音频下载、字幕提取' },
  { id: 'pandoc', name: 'Pandoc', category: 'doc', commands: ['pandoc'], hint: 'Markdown/Word/PDF/HTML 文档格式转换' },
  { id: 'libreoffice', name: 'LibreOffice', category: 'doc', commands: ['soffice', 'libreoffice'], hint: 'Office 文档/表格/PPT 批量转换与导出 PDF' },
  { id: 'imagemagick', name: 'ImageMagick', category: 'media', commands: ['magick'], hint: '图片批量缩放、格式转换与合成处理' },
  { id: 'playwright', name: 'Playwright', category: 'dev', commands: ['playwright'], hint: '浏览器自动化、网页截图与端到端交互' },
  { id: 'blender', name: 'Blender', category: 'creative', commands: ['blender'], hint: '3D 建模、渲染与脚本批处理' },
  { id: 'godot', name: 'Godot', category: 'creative', commands: ['godot', 'godot4'], hint: 'Godot 游戏引擎命令行构建与导出' },
  { id: 'gh', name: 'GitHub CLI', category: 'dev', commands: ['gh'], hint: 'GitHub PR、Issue、Actions 与 Release 管理' },
  { id: 'docker', name: 'Docker', category: 'dev', commands: ['docker'], hint: '容器镜像构建与本地服务编排' },
]);

/**
 * High-signal light discovery of local AI/dev/media tools (never dumps hundreds of OS binaries).
 * Returns tools not already registered in engines/ with honest runtime_shape: "discovered".
 */
export function discoverLocalTools({ registeredEngines = [] } = {}) {
  const registeredIds = new Set();
  const registeredCmds = new Set();
  for (const eng of (Array.isArray(registeredEngines) ? registeredEngines : [])) {
    if (eng?.id) registeredIds.add(String(eng.id).toLowerCase());
    if (eng?.command) registeredCmds.add(String(eng.command).toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, ''));
  }

  const found = [];
  for (const spec of HIGH_SIGNAL_LOCAL_TOOLS) {
    if (registeredIds.has(spec.id)) continue;
    if ((spec.commands || []).some(c => registeredCmds.has(c.toLowerCase()))) continue;
    let detectedPath = '';
    for (const cmd of (spec.commands || [])) {
      const p = detectHostCommand(cmd);
      if (p) {
        detectedPath = p;
        break;
      }
    }
    let detectedDir = '';
    if (!detectedPath && Array.isArray(spec.dirs)) {
      for (const rawDir of spec.dirs) {
        const abs = expandHomePath(rawDir);
        if (abs && existsSync(abs)) {
          detectedDir = abs;
          break;
        }
      }
    }
    // Avoid false-positive for ~/.gemini when only antigravity is registered
    if (spec.id === 'gemini-cli' && !detectedPath) continue;
    if (!detectedPath && !detectedDir) continue;
    found.push({
      id: spec.id,
      name: spec.name,
      category: spec.category,
      runtime_shape: 'discovered',
      ...(detectedPath ? { path: detectedPath } : { path: detectedDir }),
      note: spec.hint
        ? `${spec.hint}（${detectedPath ? '本机已发现可执行入口，调用前按需只读确认用法' : '本机发现工具目录，调用前按需确认入口'}）`
        : (detectedPath ? '本机已发现可执行入口，调用前请按需只读确认用法' : '本机发现工具目录，调用前请按需确认入口'),
      ...(Array.isArray(spec.watch) ? { watch_paths: spec.watch } : {}),
    });
  }
  return found;
}

/**
 * Lightweight pre-consent presence check: ONLY checks which local AI tool folders/commands exist (0 session/project reads).
 */
export function detectAvailableTools({ engines = [] } = {}) {
  const home = homedir();
  const seen = new Set();
  const tools = [];
  const addTool = (id, name, pathOrDir) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    tools.push({ id, name, available: true, ...(pathOrDir ? { path: pathOrDir } : {}) });
  };

  if (Array.isArray(engines) && engines.length) {
    for (const eng of engines) {
      const ha = eng.history_adapter;
      const envDir = ha?.env_home && process.env[ha.env_home] ? process.env[ha.env_home] : '';
      const dir = envDir || (ha?.home ? expandHomePath(ha.home) : '');
      if ((dir && existsSync(dir)) || eng.installed) {
        addTool(eng.id, eng.name || eng.id, eng.detected_path || dir);
      }
    }
  } else {
    const fallbackCandidates = [
      ['codex', 'Codex', process.env.CODEX_HOME || join(home, '.codex')],
      ['claude-code', 'Claude Code', process.env.CLAUDE_CONFIG_DIR || join(home, '.claude')],
      ['agy', 'Antigravity (AGY)', join(home, '.gemini', 'antigravity')],
      ['opencode', 'OpenCode', join(home, '.opencode')],
      ['grok', 'Grok', process.env.GROK_HOME || join(home, '.grok')],
    ];
    for (const [id, name, dir] of fallbackCandidates) {
      if (existsSync(dir)) addTool(id, name, dir);
    }
  }

  for (const disc of discoverLocalTools({ registeredEngines: engines })) {
    if (disc.category === 'ai') addTool(disc.id, disc.name, disc.path);
  }

  return {
    scanned_at: new Date().toISOString(),
    tools,
    global_rules: [],
    projects: [],
  };
}

/**
 * Stage 1 (<1s, 0 tokens): fast deterministic read-only preview of local AI tools & active works.
 */
export function quickPreview({ sources = null, dataRoot = null } = {}) {
  const startedMs = Date.now();
  const home = homedir();
  const wanted = Array.isArray(sources) && sources.length ? new Set(sources.map(s => String(s).toLowerCase())) : null;
  const allow = id => !wanted || wanted.has(id);

  const codexHome = process.env.CODEX_HOME || join(home, '.codex');
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const agyHome = join(home, '.gemini', 'antigravity');
  const opencodeHome = join(home, '.opencode');
  const grokHome = process.env.GROK_HOME || join(home, '.grok');

  const tools = [];
  const globalRules = [];
  const rawSessions = [];

  const collectRule = (source, filePath) => {
    if (!existsSync(filePath) || CREDENTIAL_FILE_RE.test(filePath)) return;
    try {
      const info = statSync(filePath);
      if (info.isFile() && info.size > 0) {
        globalRules.push({ source, path: filePath, chars: info.size });
      }
    } catch {}
  };

  if (allow('codex') && existsSync(codexHome)) {
    const res = readCodexSessionsPreview(codexHome);
    rawSessions.push(...res.sessions);
    collectRule('codex', join(codexHome, 'AGENTS.md'));
    tools.push({
      id: 'codex',
      name: 'Codex',
      available: true,
      items_count: res.returned_count,
      total_count: res.total_count,
      returned_count: res.returned_count,
      truncated: res.truncated,
      ...(res.details ? { details: res.details } : {}),
    });
  }
  if (allow('claude-code') && existsSync(claudeHome)) {
    const res = readClaudeProjectsPreview(claudeHome);
    rawSessions.push(...res.sessions);
    collectRule('claude-code', join(claudeHome, 'CLAUDE.md'));
    tools.push({
      id: 'claude-code',
      name: 'Claude Code',
      available: true,
      items_count: res.returned_count,
      total_count: res.total_count,
      returned_count: res.returned_count,
      truncated: res.truncated,
    });
  }
  if (allow('agy') && agyHomesList(agyHome).length) {
    const res = readAgyConversationsPreview(agyHome);
    rawSessions.push(...res.sessions);
    tools.push({
      id: 'agy',
      name: 'Antigravity (AGY)',
      available: true,
      items_count: res.returned_count,
      total_count: res.total_count,
      returned_count: res.returned_count,
      truncated: res.truncated,
      ...(res.details ? { details: res.details } : {}),
    });
  }
  if (allow('opencode') && existsSync(opencodeHome)) {
    tools.push({ id: 'opencode', name: 'OpenCode', available: true, items_count: 0, total_count: 0, returned_count: 0, truncated: false });
  }
  if (allow('grok') && existsSync(grokHome)) {
    tools.push({ id: 'grok', name: 'Grok', available: true, items_count: 0, total_count: 0, returned_count: 0, truncated: false });
  }

  // Cluster by normalized cwd when present, otherwise preserve as standalone discussion topic.
  const clusters = new Map();
  const nowMs = Date.now();
  for (const s of rawSessions) {
    const cwdKey = normalizeCwdKey(s.cwd);
    const hasCwd = Boolean(cwdKey && existsSync(s.cwd));
    const key = hasCwd ? `cwd:${cwdKey}` : `topic:${s.tool}:${(s.title || s.id).toLowerCase().slice(0, 48)}`;
    const existing = clusters.get(key);
    const ts = Date.parse(s.updated_at || 0) || 0;
    const countInc = Number.isSafeInteger(s.session_count) ? s.session_count : 1;
    if (existing) {
      existing.session_count += countInc;
      if (ts > existing._lastMs) {
        existing._lastMs = ts;
        existing.last_active_at = s.updated_at;
      }
      if (!existing.sources.includes(s.tool)) existing.sources.push(s.tool);
      if (s.title && existing.sample_titles.length < 4 && !existing.sample_titles.includes(s.title)) {
        existing.sample_titles.push(s.title);
      }
      if (s.id) existing._session_ids.push({ tool: s.tool, id: s.id, raw_dir: s.raw_dir || null });
    } else {
      const isRepo = hasCwd && existsSync(join(s.cwd, '.git'));
      clusters.set(key, {
        id: hasCwd ? `proj:${basename(s.cwd)}` : `topic:${s.id.slice(0, 12)}`,
        name: hasCwd ? basename(s.cwd) : (s.title || '未命名主题'),
        kind: isRepo ? 'repo' : (hasCwd ? 'directory' : 'topic'),
        ...(hasCwd ? { cwd: s.cwd, tech_stack: detectTechStack(s.cwd) } : {}),
        session_count: countInc,
        last_active_at: s.updated_at || null,
        sources: [s.tool],
        sample_titles: s.title ? [s.title] : [],
        _lastMs: ts,
        _session_ids: s.id ? [{ tool: s.tool, id: s.id, raw_dir: s.raw_dir || null }] : [],
      });
    }
  }

  const totalProjects = clusters.size;
  const projects = [...clusters.values()]
    .sort((a, b) => (b._lastMs - a._lastMs) || (b.session_count - a.session_count))
    .slice(0, 16)
    .map(({ _lastMs, _session_ids, ...proj }) => ({
      ...proj,
      activity: _lastMs && (nowMs - _lastMs <= RECENT_DAYS_MS) ? 'recent' : 'frequent',
      session_refs: _session_ids.slice(0, 6).map(r => `${r.tool}:${r.id}`),
    }));
  const anyToolTruncated = tools.some(t => t.truncated);

  return {
    scanned_at: new Date().toISOString(),
    elapsed_ms: Date.now() - startedMs,
    total_count: tools.reduce((sum, t) => sum + (t.total_count ?? t.items_count ?? 0), 0),
    returned_count: tools.reduce((sum, t) => sum + (t.returned_count ?? t.items_count ?? 0), 0),
    truncated: anyToolTruncated || totalProjects > projects.length,
    total_projects: totalProjects,
    returned_projects: projects.length,
    tools,
    global_rules: globalRules.map(r => ({ source: r.source, path: r.path, chars: r.chars })),
    projects,
    ...(dataRoot ? { data_root: resolve(dataRoot) } : {}),
  };
}

/**
 * Stage 2: Targeted deep read ONLY on user-selected projects/directories/rules.
 */
export function readProjectDeep(projectSelections = [], { sources = null, includeGlobalRules = true, maxSessionsPerProject = 4 } = {}) {
  const home = homedir();
  const codexHome = process.env.CODEX_HOME || join(home, '.codex');
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const agyHome = join(home, '.gemini', 'antigravity');

  const selections = Array.isArray(projectSelections) ? projectSelections.slice(0, 8) : [];
  const explicitSources = Array.isArray(sources) && sources.length
    ? new Set(sources.map(s => String(s).toLowerCase()))
    : null;
  const inferredSources = new Set();
  for (const sel of selections) {
    if (sel && typeof sel === 'object') {
      if (Array.isArray(sel.sources)) {
        for (const s of sel.sources) inferredSources.add(String(s).toLowerCase());
      }
      if (Array.isArray(sel.session_refs)) {
        for (const ref of sel.session_refs) {
          const head = String(ref || '').split(':')[0].toLowerCase();
          if (head) inferredSources.add(head);
        }
      }
    }
  }
  const allowedSources = explicitSources || (inferredSources.size ? inferredSources : null);
  const allowSource = id => !allowedSources || allowedSources.has(id);

  const globalRules = [];
  if (includeGlobalRules) {
    for (const [source, filePath] of [
      ['codex', join(codexHome, 'AGENTS.md')],
      ['claude-code', join(claudeHome, 'CLAUDE.md')],
    ]) {
      if (!allowSource(source)) continue;
      const content = safeReadText(filePath, 6000);
      if (content) {
        globalRules.push({ source, path: filePath, excerpt: redactText(content, 2400) });
      }
    }
  }

  const codexPreview = allowSource('codex') && existsSync(codexHome) ? readCodexSessionsPreview(codexHome, 600) : { sessions: [] };
  const codexIndex = codexPreview.sessions;
  const agyPreview = allowSource('agy') && agyHomesList(agyHome).length ? readAgyConversationsPreview(agyHome, 400) : { sessions: [] };
  const agyIndex = agyPreview.sessions;
  const results = [];

  for (const sel of selections) {
    const name = typeof sel === 'string' ? sel : String(sel?.name || sel?.cwd || sel?.id || '').trim();
    const cwd = cleanHostPath(typeof sel === 'object' && typeof sel.cwd === 'string' && sel.cwd.trim() ? sel.cwd.trim() : (typeof sel === 'string' && existsSync(sel) ? sel : ''));
    const entry = {
      name: name || (cwd ? basename(cwd) : 'project'),
      ...(cwd ? { cwd } : {}),
      tech_stack: cwd ? detectTechStack(cwd) : [],
      docs: [],
      git: cwd ? readGitMeta(cwd) : null,
      session_excerpts: [],
      missing_sources: [],
    };

    if (cwd && existsSync(cwd)) {
      for (const docName of ['AGENTS.md', 'AGENTS.zh-CN.md', 'CLAUDE.md', 'README.md', 'README.zh-CN.md']) {
        const docPath = join(cwd, docName);
        const text = safeReadText(docPath, 5000);
        if (text) {
          entry.docs.push({ file: docName, excerpt: redactText(text, 2000) });
          if (entry.docs.length >= 2) break;
        }
      }
    }

    // Match relevant Codex sessions by cwd or name (newest first from state_db / session_index)
    const cwdKey = normalizeCwdKey(cwd);
    const nameLower = name.toLowerCase();
    const matchedCodex = codexIndex.filter(s =>
      (cwdKey && normalizeCwdKey(s.cwd) === cwdKey)
      || (!cwdKey && nameLower && s.title.toLowerCase().includes(nameLower))
    ).slice(0, maxSessionsPerProject);

    const seenCodexIds = new Set();
    for (const s of matchedCodex) {
      seenCodexIds.add(s.id);
      const rollout = findCodexRolloutFile(codexHome, s.id, s.rollout_path);
      if (!rollout) {
        entry.missing_sources.push({ source: `codex:${s.id}`, reason: 'rollout_file_not_found' });
        continue;
      }
      const { turns, coverage } = extractTurnsFromJsonlDetailed(rollout, 16);
      entry.session_excerpts.push({
        source: `codex:${s.id}`,
        title: s.title,
        updated_at: s.updated_at,
        turns,
        coverage,
      });
    }

    // Match AGY conversations by cwd or name as well as explicit session_refs
    const seenAgyIds = new Set();
    const appendAgyExcerpt = (cid, fallbackTitle = '', updatedAt = null) => {
      if (!cid || seenAgyIds.has(cid)) return;
      seenAgyIds.add(cid);
      const { turns: ftsTurns, coverage } = readAgyFtsTurnsDetailed(agyHome, cid, 14);
      if (ftsTurns.length) {
        entry.session_excerpts.push({
          source: `agy:${cid}`,
          title: fallbackTitle || `AGY ${cid.slice(0, 8)}`,
          updated_at: updatedAt,
          turns: ftsTurns,
          coverage,
        });
        return;
      }
      for (const root of agyHomesList(agyHome)) {
        const dir = join(root.dir, 'brain', cid);
        if (!existsSync(dir)) continue;
        try {
          const md = readdirSync(dir).find(f => f.endsWith('.md') && !CREDENTIAL_FILE_RE.test(f));
          if (md) {
            entry.session_excerpts.push({
              source: `agy:${cid}/${md}`,
              title: fallbackTitle || md,
              updated_at: updatedAt,
              turns: [{ role: 'assistant', provenance: 'agy_brain_artifact', at: updatedAt, text: redactText(safeReadText(join(dir, md), 3000), 1200) }],
              coverage: { bidirectional: false, read_range: 'brain_md_excerpt', truncated: true },
            });
            return;
          }
        } catch {}
      }
      entry.missing_sources.push({ source: `agy:${cid}`, reason: 'agy_fts_and_brain_unavailable' });
    };

    // Match explicit session_refs (e.g. codex:<id>, agy:<id>, or claude-code:<dir>)
    const refs = typeof sel === 'object' && Array.isArray(sel.session_refs) ? sel.session_refs : [];
    for (const ref of refs.slice(0, maxSessionsPerProject)) {
      const str = String(ref || '');
      if (str.startsWith('codex:') && allowSource('codex')) {
        const sid = str.replace(/^(?:codex:)+/, '');
        if (!sid || seenCodexIds.has(sid)) continue;
        seenCodexIds.add(sid);
        const meta = codexIndex.find(item => item.id === sid);
        const rollout = findCodexRolloutFile(codexHome, sid, meta?.rollout_path);
        const detailed = rollout ? extractTurnsFromJsonlDetailed(rollout, 16) : null;
        if (detailed?.turns?.length || meta) {
          entry.session_excerpts.push({
            source: `codex:${sid}`,
            title: meta?.title || sid,
            updated_at: meta?.updated_at || null,
            turns: detailed?.turns || [],
            coverage: detailed?.coverage || { bidirectional: false, read_range: 'missing', truncated: false },
          });
        } else {
          entry.missing_sources.push({ source: `codex:${sid}`, reason: 'rollout_file_not_found' });
        }
      } else if (str.startsWith('agy:') && allowSource('agy')) {
        const cid = str.replace(/^(?:agy:)+/, '');
        const meta = agyIndex.find(item => item.id === cid);
        appendAgyExcerpt(cid, meta?.title || '', meta?.updated_at || null);
      } else if (str.startsWith('claude-code:') && allowSource('claude-code')) {
        const dirName = str.replace(/^claude-code:(?:claude:)?/, '');
        const projDir = join(claudeHome, 'projects', dirName);
        if (existsSync(projDir)) {
          try {
            const jsonlFiles = readdirSync(projDir, { withFileTypes: true })
              .filter(f => f.isFile() && f.name.endsWith('.jsonl'))
              .map(f => ({ name: f.name, path: join(projDir, f.name), mtimeMs: statSync(join(projDir, f.name)).mtimeMs }))
              .sort((a, b) => b.mtimeMs - a.mtimeMs)
              .slice(0, 2);
            for (const f of jsonlFiles) {
              const { turns, coverage } = extractTurnsFromJsonlDetailed(f.path, 16);
              if (turns.length) {
                entry.session_excerpts.push({
                  source: `claude-code:${dirName}/${f.name}`,
                  title: f.name,
                  updated_at: new Date(f.mtimeMs).toISOString(),
                  turns,
                  coverage,
                });
              }
            }
          } catch {}
        } else {
          entry.missing_sources.push({ source: `claude-code:${dirName}`, reason: 'project_dir_not_found' });
        }
      }
    }

    if (allowSource('agy') && seenAgyIds.size < maxSessionsPerProject) {
      const matchedAgy = agyIndex.filter(s =>
        !seenAgyIds.has(s.id)
        && ((cwdKey && normalizeCwdKey(s.cwd) === cwdKey) || (!cwdKey && nameLower && s.title.toLowerCase().includes(nameLower)))
      );
      for (const s of matchedAgy) {
        if (seenAgyIds.size >= maxSessionsPerProject) break;
        appendAgyExcerpt(s.id, s.title, s.updated_at);
      }
    }

    results.push(entry);
  }

  return {
    scanned_at: new Date().toISOString(),
    global_rules: globalRules,
    projects: results,
  };
}
