import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, posix, resolve, sep } from 'node:path';
import { reject } from '../platform/contract.mjs';

const safeId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const textExts = new Set(['.md', '.txt', '.json', '.mjs', '.js', '.cjs', '.ts', '.py', '.sh', '.ps1', '.yaml', '.yml', '.toml']);

/** Single source of truth for protected Summon host directories (never writable as workspace/exec cwd). */
export function protectedRuntimeDirs(dataRoot, releaseRoot) {
  const root = resolve(dataRoot);
  const rel = resolve(releaseRoot);
  const installRoot = basename(dirname(rel)) === 'releases'
    ? dirname(dirname(rel))
    : basename(rel) === 'summon-runtime'
      ? dirname(rel)
      : rel;
  const dataProtected = ['config', 'capabilities', 'bots', 'engines', 'skills', 'knowledge', 'web', 'connectors', 'client-releases', 'history.json', 'installation.json', 'host-profile.md', 'host-experience.md', 'capabilities-memory.json']
    .map(name => join(root, name));
  return [...dataProtected, installRoot];
}

export function hostProfilePath(dataRoot) {
  return join(resolve(dataRoot), 'host-profile.md');
}

export function readHostProfile(dataRoot) {
  const file = hostProfilePath(dataRoot);
  try {
    if (!existsSync(file)) return { content: '', updated_at: null, mtime_ms: 0, size: 0 };
    const info = statSync(file);
    if (!info.isFile()) return { content: '', updated_at: null, mtime_ms: 0, size: 0 };
    const content = readFileSync(file, 'utf8');
    return { content, updated_at: info.mtime.toISOString(), mtime_ms: info.mtimeMs, size: Buffer.byteLength(content, 'utf8') };
  } catch {
    return { content: '', updated_at: null, mtime_ms: 0, size: 0 };
  }
}

export function writeHostProfile(dataRoot, content, { expectedMtimeMs = null } = {}) {
  if (typeof content !== 'string' || content.length > 8192 || content.includes('\0')) {
    reject('invalid_content', 'Host profile must be UTF-8 text of at most 8192 characters');
  }
  const normalized = content.replace(/\r\n/g, '\n').trim();
  const file = hostProfilePath(dataRoot);
  if (expectedMtimeMs !== null && existsSync(file)) {
    try {
      const currentMtime = statSync(file).mtimeMs;
      if (Math.abs(currentMtime - expectedMtimeMs) > 50) {
        return { skipped: true, conflict: true, mtime_ms: currentMtime };
      }
    } catch {}
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, normalized ? `${normalized}\n` : '', 'utf8');
  const info = statSync(file);
  return { content: normalized, updated_at: info.mtime.toISOString(), mtime_ms: info.mtimeMs, size: Buffer.byteLength(normalized, 'utf8') };
}

export function hostExperiencePath(dataRoot) {
  return join(resolve(dataRoot), 'host-experience.md');
}

export function readHostExperience(dataRoot) {
  const file = hostExperiencePath(dataRoot);
  try {
    if (!existsSync(file)) return { content: '', updated_at: null, mtime_ms: 0, size: 0 };
    const info = statSync(file);
    if (!info.isFile()) return { content: '', updated_at: null, mtime_ms: 0, size: 0 };
    const content = readFileSync(file, 'utf8');
    return { content, updated_at: info.mtime.toISOString(), mtime_ms: info.mtimeMs, size: Buffer.byteLength(content, 'utf8') };
  } catch {
    return { content: '', updated_at: null, mtime_ms: 0, size: 0 };
  }
}

export function writeHostExperience(dataRoot, content, { expectedMtimeMs = null } = {}) {
  if (typeof content !== 'string' || content.length > 16_384 || content.includes('\0')) {
    reject('invalid_content', 'Host experience must be UTF-8 text of at most 16384 characters');
  }
  const normalized = content.replace(/\r\n/g, '\n').trim();
  const file = hostExperiencePath(dataRoot);
  if (expectedMtimeMs !== null && existsSync(file)) {
    try {
      const currentMtime = statSync(file).mtimeMs;
      if (Math.abs(currentMtime - expectedMtimeMs) > 50) {
        return { skipped: true, conflict: true, mtime_ms: currentMtime };
      }
    } catch {}
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, normalized ? `${normalized}\n` : '', 'utf8');
  const info = statSync(file);
  return { content: normalized, updated_at: info.mtime.toISOString(), mtime_ms: info.mtimeMs, size: Buffer.byteLength(normalized, 'utf8') };
}

export function botRootDir(dataRoot, botId) {
  if (!safeId.test(botId)) reject('invalid_identity', 'Invalid Bot ID');
  return join(resolve(dataRoot), 'bots', botId);
}

export function botLocalDir(dataRoot, botId) {
  return join(botRootDir(dataRoot, botId), '.local');
}

export function botStateDbPath(dataRoot, botId) {
  return join(botLocalDir(dataRoot, botId), 'state.sqlite');
}

export function validateBotRelPath(relPath, { allowLocalState = false } = {}) {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.length > 300 || /[\\:\0\p{Cc}]/u.test(relPath)) {
    reject('invalid_path', 'Use a safe relative POSIX path inside the Bot folder');
  }
  const clean = relPath.trim().replace(/^\/+|\/+$/g, '');
  if (!clean) reject('invalid_path', 'Use a safe relative POSIX path inside the Bot folder');
  const parts = clean.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) {
    reject('invalid_path', 'Path cannot traverse outside the Bot folder');
  }
  if (!allowLocalState && parts[0] === '.local' && parts[1]?.startsWith('state.sqlite')) {
    reject('invalid_path', 'Cannot directly access Bot runtime database');
  }
  return clean;
}

export function ensureBotFolder(dataRoot, bot) {
  const root = botRootDir(dataRoot, bot.id);
  mkdirSync(join(root, 'skills'), { recursive: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, '.local', 'memory'), { recursive: true });
  syncBotMetaFiles(dataRoot, bot);
  return root;
}

export function syncBotMetaFiles(dataRoot, bot) {
  const root = botRootDir(dataRoot, bot.id);
  mkdirSync(root, { recursive: true });
  const meta = {
    id: bot.id,
    name: bot.name,
    public_duty: bot.public_duty || '',
    ...(bot.built_in_role?.id ? { role_id: bot.built_in_role.id } : {}),
    ...(bot.bundled_id ? { bundled_id: bot.bundled_id } : {}),
    ...(bot.model_provider ? { model_provider: bot.model_provider } : {}),
    ...(bot.avatar ? { avatar: bot.avatar } : {}),
    ...(bot.model ? { model: bot.model } : {}),
    env_slots: Array.isArray(bot.env_slots) ? bot.env_slots : [],
  };
  writeFileSync(join(root, 'bot.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');
  if (typeof bot.instructions === 'string') {
    writeFileSync(join(root, 'instructions.md'), bot.instructions, 'utf8');
  }
}

export function readBotFolderMeta(dataRoot, botId) {
  const file = join(botRootDir(dataRoot, botId), 'bot.json');
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return null;
}

export function readBotInstructions(dataRoot, bot) {
  const file = join(botRootDir(dataRoot, bot.id), 'instructions.md');
  try {
    if (existsSync(file)) return readFileSync(file, 'utf8');
  } catch {}
  return bot.instructions || '';
}

function walkRelativeFiles(baseDir, prefix = '', out = []) {
  if (!existsSync(baseDir)) return out;
  for (const entry of readdirSync(baseDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (prefix === '.local' && entry.name.startsWith('state.sqlite')) continue;
    const rel = prefix ? posix.join(prefix, entry.name) : entry.name;
    const abs = join(baseDir, entry.name);
    if (entry.isDirectory()) {
      walkRelativeFiles(abs, rel, out);
    } else if (entry.isFile()) {
      const info = statSync(abs);
      out.push({ path: rel, size: info.size, updated_at: info.mtime.toISOString() });
    }
  }
  return out;
}

export function listBotFolderFiles(dataRoot, botId) {
  const root = botRootDir(dataRoot, botId);
  if (!existsSync(root)) return [];
  return walkRelativeFiles(root);
}

export function readBotFolderFile(dataRoot, botId, relPath, { allowDirectory = false } = {}) {
  const clean = validateBotRelPath(relPath);
  const root = botRootDir(dataRoot, botId);
  const abs = resolve(root, clean);
  if (!abs.startsWith(root + sep)) reject('invalid_path', 'Path escapes Bot folder');
  if (!existsSync(abs)) reject('file_not_found', `Bot file not found: ${clean}`, 404);
  const info = statSync(abs);
  if (info.isDirectory()) {
    if (!allowDirectory) reject('file_not_found', `Bot file not found: ${clean}`, 404);
    const entries = walkRelativeFiles(abs, clean);
    return {
      path: clean,
      kind: 'directory',
      entries,
      ...(clean === '.local/memory' ? { memory_items: listBotMemoryItems(dataRoot, botId, entries) } : {}),
    };
  }
  if (!info.isFile()) reject('file_not_found', `Bot file not found: ${clean}`, 404);
  const content = readFileSync(abs, 'utf8');
  return { path: clean, content, size: Buffer.byteLength(content, 'utf8') };
}

export function writeBotFolderFile(dataRoot, botId, relPath, content) {
  const clean = validateBotRelPath(relPath);
  if (typeof content !== 'string' || content.length > 512_000 || content.includes('\0')) {
    reject('invalid_content', 'Bot folder file must be UTF-8 text up to 512 KB');
  }
  const root = botRootDir(dataRoot, botId);
  const abs = resolve(root, clean);
  if (!abs.startsWith(root + sep)) reject('invalid_path', 'Path escapes Bot folder');
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf8');
  return { path: clean, size: Buffer.byteLength(content, 'utf8') };
}

const directoryTextCache = new Map();
const botMemoryAdoptions = new Map(); // `${botId}:${relPath}` -> { reads, lastReadMs }

/** Record ONLY explicit active reads of Bot private memory (never automatic prompt injection). */
export function recordBotMemoryAdoption(botId, relPath) {
  if (!botId || !relPath) return;
  const key = `${botId}:${relPath}`;
  const prev = botMemoryAdoptions.get(key) || { reads: 0, lastReadMs: 0 };
  botMemoryAdoptions.set(key, { reads: prev.reads + 1, lastReadMs: Date.now() });
}

export function rankBotMemoryItems(botId, items, { queryText = '', limit = 16 } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (list.length <= limit && !queryText) return list;
  const clean = String(queryText || '').toLowerCase();
  const latin = clean.match(/[a-z0-9][a-z0-9_.-]{1,}/g) || [];
  const cjkSeqs = clean.match(/[\u4e00-\u9fff]{2,}/g) || [];
  const cjkBigrams = [];
  for (const seq of cjkSeqs) {
    for (let i = 0; i < seq.length - 1; i++) cjkBigrams.push(seq.slice(i, i + 2));
  }
  const terms = [...new Set([...latin, ...cjkBigrams])].slice(0, 64);
  const nowMs = Date.now();
  const scored = list.map(item => {
    const pathLower = String(item.path || '').toLowerCase();
    const bodyLower = String(item.content || '').slice(0, 1600).toLowerCase();
    let relScore = 0;
    for (const term of terms) {
      if (pathLower.includes(term)) relScore += term.length >= 3 ? 4 : 2.5;
      else if (bodyLower.includes(term)) relScore += term.length >= 3 ? 1.5 : 0.8;
    }
    const adopt = botMemoryAdoptions.get(`${botId}:${item.path}`);
    let heatScore = 0;
    if (adopt?.reads) {
      const ageMs = Math.max(0, nowMs - adopt.lastReadMs);
      const decay = Math.pow(0.5, ageMs / (30 * 24 * 3600 * 1000));
      heatScore = Math.log2(1 + adopt.reads) * 3.5 * decay;
    }
    const updatedMs = Date.parse(item.updated_at || 0) || 0;
    const ageDays = Math.max(0, (nowMs - updatedMs) / (24 * 3600 * 1000));
    const freshnessScore = Math.max(0, 1.5 - ageDays * 0.05);
    return { item, score: relScore + heatScore + freshnessScore, updatedMs };
  });
  scored.sort((a, b) => (b.score - a.score) || (b.updatedMs - a.updatedMs) || a.item.path.localeCompare(b.item.path));
  return scored.slice(0, limit).map(s => s.item);
}

function directoryText(root, subDir, folderFiles, maxFiles = 250) {
  const files = (folderFiles
    ? folderFiles.filter(file => file.path.startsWith(subDir + '/'))
    : walkRelativeFiles(join(root, subDir), subDir)
  ).filter(file => textExts.has(extname(file.path).toLowerCase()));
  // Prefer most recently updated files before applying safety cap so active memories are never cut off alphabetically
  files.sort((a, b) => (Date.parse(b.updated_at || 0) || 0) - (Date.parse(a.updated_at || 0) || 0) || a.path.localeCompare(b.path));
  const items = [];
  for (const file of files.slice(0, maxFiles)) {
    try {
      const abs = join(root, file.path);
      const cached = directoryTextCache.get(abs);
      let content;
      if (cached && cached.size === file.size && cached.updated_at === file.updated_at) {
        content = cached.content;
      } else {
        content = readFileSync(abs, 'utf8').trim().slice(0, 24_000);
        if (directoryTextCache.size >= 512) directoryTextCache.clear();
        directoryTextCache.set(abs, { size: file.size, updated_at: file.updated_at, content });
      }
      if (content) items.push({ path: file.path, content, updated_at: file.updated_at });
    } catch {}
  }
  return items;
}

export function collectBotContextBundle(dataRoot, botId) {
  const root = botRootDir(dataRoot, botId);
  const scriptsDir = join(root, 'scripts');
  const scripts = existsSync(scriptsDir) ? walkRelativeFiles(scriptsDir).map(f => posix.join('scripts', f.path)) : [];
  return {
    skills: directoryText(root, 'skills'),
    privateMemory: directoryText(root, '.local/memory'),
    scripts,
  };
}

export function listBotMemoryItems(dataRoot, botId, folderFiles) {
  const privateMemory = directoryText(botRootDir(dataRoot, botId), '.local/memory', folderFiles);
  return privateMemory.map(entry => ({
    id: entry.path,
    item_id: entry.path.replace(/^\.local\/memory\//, ''),
    path: entry.path,
    note: entry.content,
    applies_to: [{ kind: 'bot', id: botId }],
    updated_at: entry.updated_at,
  }));
}

export function bundledBotsRoot(releaseRoot) {
  return join(resolve(releaseRoot), 'bundled-bots');
}

export function listBundledBots(releaseRoot) {
  const root = bundledBotsRoot(releaseRoot);
  if (!existsSync(root)) return [];
  const items = [];
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const metaFile = join(dir, 'bot.json');
    if (!existsSync(metaFile)) continue;
    try {
      const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
      const instructions = existsSync(join(dir, 'instructions.md')) ? readFileSync(join(dir, 'instructions.md'), 'utf8') : '';
      const skills = walkRelativeFiles(join(dir, 'skills')).map(f => posix.join('skills', f.path));
      const scripts = walkRelativeFiles(join(dir, 'scripts')).map(f => posix.join('scripts', f.path));
      items.push({
        id: meta.id || entry.name,
        name: meta.name || entry.name,
        role_id: meta.role_id || 'default',
        public_duty: meta.public_duty || '',
        model_provider: meta.model_provider || null,
        env_slots: Array.isArray(meta.env_slots) ? meta.env_slots : [],
        instructions,
        skills,
        scripts,
        dir,
      });
    } catch {}
  }
  return items;
}

export function previewBundledBot(releaseRoot, bundledId) {
  const pkg = listBundledBots(releaseRoot).find(item => item.id === bundledId);
  if (!pkg) reject('bundled_bot_not_found', `Unknown bundled Bot: ${bundledId}`, 404);
  const readList = paths => paths.map(rel => {
    const abs = join(pkg.dir, rel);
    let content = '';
    try { content = readFileSync(abs, 'utf8'); } catch {}
    return { path: rel, content };
  });
  return {
    id: pkg.id,
    name: pkg.name,
    role_id: pkg.role_id,
    public_duty: pkg.public_duty,
    model_provider: pkg.model_provider,
    env_slots: pkg.env_slots,
    instructions: pkg.instructions,
    skills: readList(pkg.skills),
    scripts: readList(pkg.scripts),
  };
}

export function installBundledBotFiles(releaseRoot, dataRoot, bundledId, targetBotId) {
  const pkg = listBundledBots(releaseRoot).find(item => item.id === bundledId);
  if (!pkg) reject('bundled_bot_not_found', `Unknown bundled Bot: ${bundledId}`, 404);
  const targetDir = botRootDir(dataRoot, targetBotId);
  mkdirSync(join(targetDir, 'skills'), { recursive: true });
  mkdirSync(join(targetDir, 'scripts'), { recursive: true });
  mkdirSync(join(targetDir, '.local', 'memory'), { recursive: true });
  for (const name of ['skills', 'scripts']) {
    const src = join(pkg.dir, name);
    if (existsSync(src)) cpSync(src, join(targetDir, name), { recursive: true, force: true });
  }
  if (existsSync(join(pkg.dir, 'instructions.md'))) {
    writeFileSync(join(targetDir, 'instructions.md'), pkg.instructions, 'utf8');
  }
  return pkg;
}
