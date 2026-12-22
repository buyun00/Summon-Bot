import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { detectHostCommand, expandHomePath } from '../engines/service.mjs';
import { CREDENTIAL_FILE_RE, normalizeCwdKey, detectTechStack, RECENT_DAYS_MS } from './history-files.mjs';
import { readCodexSessionsPreview } from './history-codex.mjs';
import { readClaudeProjectsPreview } from './history-claude.mjs';
import { agyHomesList, readAgyConversationsPreview } from './history-agy.mjs';

export { redactText } from './history-files.mjs';
export { readProjectDeep } from './history-projects.mjs';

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

  const { tools, globalRules, rawSessions } = collectSessionPreviews({ allow, codexHome, claudeHome, agyHome, opencodeHome, grokHome });

  // Cluster by normalized cwd when present, otherwise preserve as standalone discussion topic.
  const { totalProjects, projects } = clusterProjects(rawSessions);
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

function collectSessionPreviews({ allow, codexHome, claudeHome, agyHome, opencodeHome, grokHome }) {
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
  return { tools, globalRules, rawSessions };
}

function clusterProjects(rawSessions) {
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
  return { totalProjects, projects };
}
