import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { detectHostCommand, expandHomePath } from '../engines/service.mjs';

const BLACKLIST_DIRS = new Set([
  'node_modules', '.tmp', 'tmp', 'cache', 'Cache', 'GPUCache', 'Code Cache',
  'dist', 'build', 'target', '.git', 'secrets', 'logs', '__pycache__',
]);

const CREDENTIAL_FILE_RE = /(?:^|[\\/])(?:\.env(?:\.[^\\/]+)?|auth\.json|credentials\.json|model-credentials\.json|deployment\.json|apns\.json|relay\.json|.*\.(?:key|pem|p8|p12|pfx|jks))$/i;

const SECRET_SCRUB_PATTERNS = [
  /\b(?:Bearer|Basic)\s+[^\s,"'\\}]{8,}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(?:sk-|xai-|ghp_|gho_|ghu_|github_pat_|AIza|AKIA|xox[baprs]-)[A-Za-z0-9_-]{10,}\b/g,
  /-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----[\s\S]*?-----END[^\n]+-----/gi,
  /(["']?(?:access_token|refresh_token|api_key|apiKey|password|passwd|secret|token|cookie|private_key|authorization)["']?\s*[:=]\s*["']?)[^\s,"'\\}]{6,}/gi,
];

const DECISION_KEYWORD_RE = /(?:决定|约定|规则|不要|必须|改用|禁止|偏好|下次|优先|固定|统一|记住|红线|以后|不要再|别再|decided|decision|must|never|prefer|always|convention|rule|don't|do not)/i;

const RECENT_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

export function redactText(raw, maxLen = 600) {
  let text = String(raw || '').replace(/\r\n/g, '\n');
  for (const re of SECRET_SCRUB_PATTERNS) {
    text = text.replace(re, '[redacted]');
  }
  text = text.trim();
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

function normalizeCwdKey(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return '';
  const cleaned = cwd.trim().replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
}

function readCodexSessionsPreview(codexHome, maxEntries = 120) {
  const sessions = [];
  const indexPath = join(codexHome, 'session_index.jsonl');
  if (existsSync(indexPath)) {
    try {
      const lines = readFileSync(indexPath, 'utf8').split(/\r?\n/).filter(Boolean);
      for (const line of lines.slice(-maxEntries)) {
        try {
          const item = JSON.parse(line);
          if (!item || typeof item !== 'object') continue;
          const title = String(item.thread_name || item.title || '').trim();
          const source = String(item.source || '').toLowerCase();
          // Exclude exec-spawned automated sessions
          if (source === 'exec' || /^summon-exec\b/i.test(title)) continue;
          sessions.push({
            tool: 'codex',
            id: String(item.id || ''),
            title: redactText(title, 120),
            cwd: typeof item.cwd === 'string' ? item.cwd.trim() : '',
            updated_at: item.updated_at || item.created_at || null,
          });
        } catch {}
      }
    } catch {}
  }
  return sessions;
}

function readClaudeProjectsPreview(claudeHome, maxProjects = 40) {
  const sessions = [];
  const projectsDir = join(claudeHome, 'projects');
  if (!existsSync(projectsDir)) return sessions;
  try {
    const entries = readdirSync(projectsDir, { withFileTypes: true }).slice(0, maxProjects);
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
      sessions.push({
        tool: 'claude-code',
        id: entry.name,
        title: redactText(decodedName.split('/').at(-1) || entry.name, 100),
        cwd: existsSync(decodedName) ? decodedName : '',
        updated_at: latestMs ? new Date(latestMs).toISOString() : null,
        session_count: count,
        raw_dir: dir,
      });
    }
  } catch {}
  return sessions;
}

function readAgyConversationsPreview(agyHome, maxItems = 40) {
  const sessions = [];
  const brainDir = join(agyHome, 'brain');
  if (!existsSync(brainDir)) return sessions;
  try {
    const entries = readdirSync(brainDir, { withFileTypes: true })
      .filter(e => e.isDirectory() && !e.name.startsWith('.') && !BLACKLIST_DIRS.has(e.name));
    const withStat = entries.map(e => {
      const full = join(brainDir, e.name);
      let mtimeMs = 0;
      try { mtimeMs = statSync(full).mtimeMs; } catch {}
      return { name: e.name, full, mtimeMs };
    }).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, maxItems);

    for (const item of withStat) {
      let title = '';
      // Prefer reading lightweight .md artifact titles or first line without scanning full logs
      try {
        const mdFiles = readdirSync(item.full).filter(f => f.endsWith('.md') && !CREDENTIAL_FILE_RE.test(f));
        for (const f of mdFiles.slice(0, 2)) {
          const head = safeReadText(join(item.full, f), 400);
          const heading = head.split('\n').map(l => l.trim()).find(l => l.startsWith('#'));
          if (heading) {
            title = heading.replace(/^#+\s*/, '').trim();
            break;
          }
        }
      } catch {}
      if (!title) continue;
      sessions.push({
        tool: 'agy',
        id: item.name,
        title: redactText(title, 120),
        cwd: '',
        updated_at: item.mtimeMs ? new Date(item.mtimeMs).toISOString() : null,
        raw_dir: item.full,
      });
    }
  } catch {}
  return sessions;
}

function findCodexRolloutFile(codexHome, sessionId) {
  if (!sessionId) return null;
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
      else if (e.isFile() && e.name.endsWith('.jsonl') && e.name.includes(sessionId)) return full;
    }
  }
  return null;
}

function extractTurnsFromJsonl(filePath, maxTurns = 12) {
  if (!filePath || CREDENTIAL_FILE_RE.test(filePath) || !existsSync(filePath)) return [];
  let raw = '';
  try {
    const info = statSync(filePath);
    if (!info.isFile() || info.size > 12 * 1024 * 1024) return [];
    raw = readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }
  const userMessages = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || !line.startsWith('{')) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const role = obj?.payload?.role || obj?.message?.role || obj?.role || '';
    const isUser = role === 'user' || obj?.type === 'user_message' || obj?.payload?.type === 'user_message';
    if (!isUser) continue;
    let text = '';
    const content = obj?.payload?.message ?? obj?.payload?.content ?? obj?.message?.content ?? obj?.content ?? '';
    if (typeof content === 'string') text = content;
    else if (Array.isArray(content)) {
      text = content.map(p => (typeof p === 'string' ? p : (p?.text || p?.input_text || ''))).filter(Boolean).join('\n');
    }
    const clean = redactText(text, 420);
    if (!clean || clean.length < 4) continue;
    if (/^<environment_context>|^# AGENTS\.md instructions/i.test(clean)) continue;
    userMessages.push({
      at: obj.timestamp || obj.created_at || null,
      text: clean,
    });
  }
  if (userMessages.length <= maxTurns) return userMessages;
  // Prioritize first turn, last 3 turns, and turns matching decision/correction keywords.
  const picked = new Map();
  const add = idx => {
    if (idx >= 0 && idx < userMessages.length && !picked.has(idx)) picked.set(idx, userMessages[idx]);
  };
  add(0);
  add(1);
  for (let i = Math.max(0, userMessages.length - 3); i < userMessages.length; i++) add(i);
  for (let i = 2; i < userMessages.length - 3 && picked.size < maxTurns; i++) {
    if (DECISION_KEYWORD_RE.test(userMessages[i].text)) add(i);
  }
  return [...picked.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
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
    const list = readCodexSessionsPreview(codexHome);
    rawSessions.push(...list);
    collectRule('codex', join(codexHome, 'AGENTS.md'));
    tools.push({ id: 'codex', name: 'Codex', available: true, items_count: list.length });
  }
  if (allow('claude-code') && existsSync(claudeHome)) {
    const list = readClaudeProjectsPreview(claudeHome);
    rawSessions.push(...list);
    collectRule('claude-code', join(claudeHome, 'CLAUDE.md'));
    tools.push({ id: 'claude-code', name: 'Claude Code', available: true, items_count: list.length });
  }
  if (allow('agy') && existsSync(agyHome)) {
    const list = readAgyConversationsPreview(agyHome);
    rawSessions.push(...list);
    tools.push({ id: 'agy', name: 'Antigravity (AGY)', available: true, items_count: list.length });
  }
  if (allow('opencode') && existsSync(opencodeHome)) {
    tools.push({ id: 'opencode', name: 'OpenCode', available: true, items_count: 0 });
  }
  if (allow('grok') && existsSync(grokHome)) {
    tools.push({ id: 'grok', name: 'Grok', available: true, items_count: 0 });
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

  const projects = [...clusters.values()]
    .sort((a, b) => (b._lastMs - a._lastMs) || (b.session_count - a.session_count))
    .slice(0, 16)
    .map(({ _lastMs, _session_ids, ...proj }) => ({
      ...proj,
      activity: _lastMs && (nowMs - _lastMs <= RECENT_DAYS_MS) ? 'recent' : 'frequent',
      session_refs: _session_ids.slice(0, 6).map(r => `${r.tool}:${r.id}`),
    }));

  return {
    scanned_at: new Date().toISOString(),
    elapsed_ms: Date.now() - startedMs,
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

  const codexIndex = allowSource('codex') && existsSync(codexHome) ? readCodexSessionsPreview(codexHome, 250) : [];
  const results = [];

  for (const sel of selections) {
    const name = typeof sel === 'string' ? sel : String(sel?.name || sel?.cwd || sel?.id || '').trim();
    const cwd = typeof sel === 'object' && typeof sel.cwd === 'string' && sel.cwd.trim() ? sel.cwd.trim() : (typeof sel === 'string' && existsSync(sel) ? sel : '');
    const entry = {
      name: name || (cwd ? basename(cwd) : 'project'),
      ...(cwd ? { cwd } : {}),
      tech_stack: cwd ? detectTechStack(cwd) : [],
      docs: [],
      git: cwd ? readGitMeta(cwd) : null,
      session_excerpts: [],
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

    // Match relevant Codex sessions by cwd or name
    const cwdKey = normalizeCwdKey(cwd);
    const nameLower = name.toLowerCase();
    const matchedCodex = codexIndex.filter(s =>
      (cwdKey && normalizeCwdKey(s.cwd) === cwdKey)
      || (!cwdKey && nameLower && s.title.toLowerCase().includes(nameLower))
    ).slice(-maxSessionsPerProject);

    for (const s of matchedCodex) {
      const rollout = findCodexRolloutFile(codexHome, s.id);
      const turns = rollout ? extractTurnsFromJsonl(rollout, 10) : [];
      entry.session_excerpts.push({
        source: `codex:${s.id}`,
        title: s.title,
        updated_at: s.updated_at,
        turns,
      });
    }

    // Match explicit session_refs (e.g. agy:<id> or claude-code:<dir>)
    const refs = typeof sel === 'object' && Array.isArray(sel.session_refs) ? sel.session_refs : [];
    for (const ref of refs.slice(0, maxSessionsPerProject)) {
      const str = String(ref || '');
      if (str.startsWith('agy:') && allowSource('agy')) {
        const cid = str.replace(/^(?:agy:)+/, '');
        const dir = join(agyHome, 'brain', cid);
        if (existsSync(dir)) {
          try {
            const md = readdirSync(dir).find(f => f.endsWith('.md') && !CREDENTIAL_FILE_RE.test(f));
            if (md) {
              entry.session_excerpts.push({
                source: `agy:${cid}/${md}`,
                title: md,
                turns: [{ at: null, text: redactText(safeReadText(join(dir, md), 3000), 1200) }],
              });
            }
          } catch {}
        }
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
              const turns = extractTurnsFromJsonl(f.path, 10);
              if (turns.length) {
                entry.session_excerpts.push({
                  source: `claude-code:${dirName}/${f.name}`,
                  title: f.name,
                  updated_at: new Date(f.mtimeMs).toISOString(),
                  turns,
                });
              }
            }
          } catch {}
        }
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
