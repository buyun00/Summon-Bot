import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, posix, resolve, sep } from 'node:path';
import { reject } from '../platform/contract.mjs';

const INDEX_FILE_NAME = '_index.md';
const ADOPTION_FILE_NAME = '.adoption.json';
const INDEXABLE_EXTS = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.toml']);
const ADOPTION_HALF_LIFE_MS = 30 * 24 * 3600 * 1000;

export function extractRelevanceTerms(text) {
  const clean = String(text || '').toLowerCase();
  const latin = clean.match(/[a-z0-9][a-z0-9_.-]{1,}/g) || [];
  const unspaced = clean.match(/\p{Lo}{2,}/gu) || [];
  const bigrams = [];
  for (const seq of unspaced) {
    for (let i = 0; i < seq.length - 1; i++) bigrams.push(seq.slice(i, i + 2));
  }
  return [...new Set([...latin, ...bigrams])];
}

export function knowledgeDataRoot(dataRoot) {
  return join(resolve(dataRoot), 'knowledge');
}

export function knowledgeIndexPath(dataRoot) {
  return join(knowledgeDataRoot(dataRoot), INDEX_FILE_NAME);
}

export function validateKnowledgeRelPath(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.length > 300 || /[\\:\0\p{Cc}]/u.test(relPath)) {
    reject('invalid_path', 'Use a safe relative POSIX path inside the shared knowledge folder');
  }
  const clean = relPath.trim().replace(/^\/+|\/+$/g, '');
  if (!clean) reject('invalid_path', 'Specify a relative file path inside the shared knowledge folder');
  const parts = clean.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /^\.env(?:\.|$)/i.test(p))) {
    reject('invalid_path', 'Invalid or disallowed path inside the shared knowledge folder');
  }
  return clean;
}

function walkFiles(baseDir, prefix = '', out = []) {
  if (!existsSync(baseDir)) return out;
  for (const entry of readdirSync(baseDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? posix.join(prefix, entry.name) : entry.name;
    const abs = join(baseDir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(abs, rel, out);
    } else if (entry.isFile()) {
      const info = statSync(abs);
      out.push({ path: rel, abs, size: info.size, updated_at: info.mtime.toISOString() });
    }
  }
  return out;
}

function summarizeFile(relPath, raw) {
  const normalized = String(raw || '').replace(/\r\n/g, '\n');
  let explicitSummary = null;
  let explicitTitle = null;
  if (normalized.startsWith('---\n')) {
    const endIdx = normalized.indexOf('\n---', 4);
    if (endIdx > 4) {
      const fm = normalized.slice(4, endIdx);
      const sumMatch = fm.match(/^summary\s*:\s*(.+)$/mi);
      if (sumMatch && sumMatch[1].trim()) explicitSummary = sumMatch[1].trim().replace(/^["']|["']$/g, '');
      const titleMatch = fm.match(/^title\s*:\s*(.+)$/mi);
      if (titleMatch && titleMatch[1].trim()) explicitTitle = titleMatch[1].trim().replace(/^["']|["']$/g, '');
    }
  }
  const lines = normalized.split('\n').map(l => l.trim()).filter(Boolean);
  const heading = lines.find(l => /^#+\s+/.test(l))?.replace(/^#+\s*/, '').trim();
  const title = explicitTitle || heading || posix.basename(relPath, posix.extname(relPath));
  return { title, summary: explicitSummary || '' };
}

export class KnowledgeManager {
  constructor({ dataRoot }) {
    this.dataRoot = resolve(dataRoot);
    this.adoptionCache = null;
  }

  adoptionPath() {
    return join(this.dir(), ADOPTION_FILE_NAME);
  }

  readAdoptions() {
    if (this.adoptionCache) return this.adoptionCache;
    try {
      const p = this.adoptionPath();
      if (existsSync(p)) {
        const parsed = JSON.parse(readFileSync(p, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          this.adoptionCache = parsed;
          return this.adoptionCache;
        }
      }
    } catch {}
    this.adoptionCache = {};
    return this.adoptionCache;
  }

  /**
   * Record ONLY explicit active adoption (e.g. Bot/user calling read/save).
   * NEVER call this during automatic prompt injection.
   */
  recordAdoption(relPath) {
    try {
      const clean = validateKnowledgeRelPath(relPath);
      if (clean === INDEX_FILE_NAME || clean === ADOPTION_FILE_NAME) return;
      const map = this.readAdoptions();
      const prev = map[clean] || { reads: 0, last_read_at: null };
      map[clean] = {
        reads: (Number(prev.reads) || 0) + 1,
        last_read_at: new Date().toISOString(),
      };
      this.ensureRoot();
      const p = this.adoptionPath();
      const tmp = `${p}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(map, null, 2) + '\n', 'utf8');
      try { renameSync(tmp, p); } catch {
        try { rmSync(p, { force: true }); renameSync(tmp, p); } catch {
          try { rmSync(tmp, { force: true }); } catch {}
          writeFileSync(p, JSON.stringify(map, null, 2) + '\n', 'utf8');
        }
      }
    } catch {}
  }

  /**
   * Static, KV-cache-friendly knowledge split for Run-start injection:
   * - evergreen: root cross-project docs only (path + title, sorted stably by path, max 20)
   * - projectDocs: projects/<slug>/* docs matching current room/workspace/projectMemory references (path + title, max 10)
   */
  listForContext({ roomName = '', projectSlug = '', workspaceName = '', workspacePath = '', workspaces = [], projectMemoryContent = '', maxEvergreen = 20, maxProject = 10 } = {}) {
    const all = this.list();
    const evergreenAll = all
      .filter(item => !item.path.startsWith('projects/'))
      .sort((a, b) => a.path.localeCompare(b.path));
    const projectAll = all
      .filter(item => item.path.startsWith('projects/'))
      .sort((a, b) => a.path.localeCompare(b.path));

    const norm = v => String(v || '').trim().toLowerCase().replace(/[\s_./-]+/g, '');
    const explicitSlugs = new Set();
    if (projectSlug) {
      const ps = norm(projectSlug);
      if (ps) explicitSlugs.add(ps);
    }
    for (const m of String(projectMemoryContent || '').matchAll(/projects\/([a-z0-9._-]+)/gi)) {
      const slug = norm(m[1]);
      if (slug) explicitSlugs.add(slug);
    }

    const baseName = p => (p ? String(p).replace(/\\/g, '/').split('/').filter(Boolean).pop() || '' : '');
    const rawWsTerms = [workspaceName, baseName(workspacePath)];
    if (Array.isArray(workspaces)) {
      for (const ws of workspaces) {
        if (!ws) continue;
        if (ws.name) rawWsTerms.push(ws.name);
        if (ws.path) rawWsTerms.push(baseName(ws.path));
      }
    }
    const wsAnchors = [...new Set(rawWsTerms.map(norm).filter(s => s.length >= 3))];
    const roomNorm = norm(roomName);

    const matchedProjectDocs = [];
    const candidateProjectDocs = [];
    for (const item of projectAll) {
      const rest = item.path.slice('projects/'.length);
      const firstSeg = rest.includes('/') ? rest.slice(0, rest.indexOf('/')) : rest.replace(/\.[^.]+$/, '');
      const slugNorm = norm(firstSeg);
      if (!slugNorm || slugNorm.length < 2) continue;
      const confirmedByLink = explicitSlugs.has(slugNorm)
        || wsAnchors.some(a => a === slugNorm || a.replace(/^ws/, '') === slugNorm || (slugNorm.length >= 4 && a.startsWith(slugNorm)));
      if (confirmedByLink) {
        matchedProjectDocs.push({ ...item, match_basis: explicitSlugs.has(slugNorm) ? 'explicit_project_link' : 'bound_workspace' });
      } else if (roomNorm && (roomNorm === slugNorm || (slugNorm.length >= 3 && (roomNorm.includes(slugNorm) || slugNorm.includes(roomNorm))))) {
        // Similar room names provide candidates only — never auto-treat as confirmed project facts (P1.2).
        candidateProjectDocs.push({ ...item, match_basis: 'room_name_candidate' });
      }
    }

    const evergreen = evergreenAll.map(({ path, title, summary, size, updated_at }) => ({ path, title, ...(summary ? { summary } : {}), size, updated_at }));
    const projectDocs = matchedProjectDocs.map(({ path, title, summary, size, updated_at, match_basis }) => ({ path, title, ...(summary ? { summary } : {}), size, updated_at, match_basis }));
    const projectCandidates = candidateProjectDocs.map(({ path, title, summary, size, updated_at, match_basis }) => ({ path, title, ...(summary ? { summary } : {}), size, updated_at, match_basis }));
    return {
      evergreen,
      projectDocs,
      projectCandidates,
      totalCount: all.length,
      evergreenTotal: evergreenAll.length,
      projectMatchedTotal: matchedProjectDocs.length,
    };
  }

  dir() {
    return knowledgeDataRoot(this.dataRoot);
  }

  ensureRoot() {
    mkdirSync(this.dir(), { recursive: true });
  }

  exists(relPath) {
    try {
      const clean = validateKnowledgeRelPath(relPath);
      const root = this.dir();
      const abs = resolve(root, clean);
      return abs.startsWith(root + sep) && existsSync(abs) && statSync(abs).isFile();
    } catch {
      return false;
    }
  }

  list({ includeSnippet = false } = {}) {
    const root = this.dir();
    if (!existsSync(root)) return [];
    const items = [];
    for (const file of walkFiles(root)) {
      if (file.path === INDEX_FILE_NAME || file.path === ADOPTION_FILE_NAME) continue;
      let raw = '';
      try {
        raw = readFileSync(file.abs, 'utf8');
      } catch {
        continue;
      }
      const { title, summary } = summarizeFile(file.path, raw);
      items.push({
        kind: 'knowledge',
        id: file.path,
        path: file.path,
        title,
        summary,
        size: file.size,
        updated_at: file.updated_at,
        ...(includeSnippet ? { _text: raw } : {}),
      });
    }
    return items.sort((a, b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0) || a.id.localeCompare(b.id));
  }

  indexPath() {
    return knowledgeIndexPath(this.dataRoot);
  }

  rebuildIndex({ bots = [], capabilities = [], vaultItems = [], releaseRoot = null, searchConnections = [], knownTools = null } = {}) {
    this.ensureRoot();
    const cleanOneLine = (text, maxLen = 160) => String(text || '').replace(/\s+/g, ' ').replace(/\|/g, '｜').trim().slice(0, maxLen);
    const lines = [
      '# Summon 知识与本机能力薄索引（Bot 与工作引擎共读，按需直读/直调）',
      '',
      '格式：`绝对路径 | 归属/主题 | 适用场景摘要`',
      '',
    ];
    let count = 0;

    // 1. Host profile
    const hostProfile = join(this.dataRoot, 'host-profile.md');
    if (existsSync(hostProfile)) {
      try {
        const raw = readFileSync(hostProfile, 'utf8').trim();
        if (raw) {
          const { summary } = summarizeFile('host-profile.md', raw);
          lines.push(`- \`${hostProfile}\` | 宿主画像与个人底线 | ${cleanOneLine(summary)}`);
          count++;
        }
      } catch {}
    }

    // 1b. Host living experience (shared preferences, billing principles & operational lessons)
    const hostExp = join(this.dataRoot, 'host-experience.md');
    if (existsSync(hostExp)) {
      try {
        const raw = readFileSync(hostExp, 'utf8').trim();
        if (raw) {
          const { summary } = summarizeFile('host-experience.md', raw);
          lines.push(`- \`${hostExp}\` | 本机活经验（用户取向/套餐原则与工具实操避坑） | ${cleanOneLine(summary)}`);
          count++;
        }
      } catch {}
    }

    // 1c. Capabilities objective memory
    const capMemory = join(this.dataRoot, 'capabilities-memory.json');
    if (existsSync(capMemory)) {
      lines.push(`- \`${capMemory}\` | 本机工具客观档案 | 已装工作引擎、CLI 路径、MCP 与技能实测清单`);
      count++;
    }

    // 1d. Native hosted search CLI entrypoint for running Work Engines
    if (releaseRoot) {
      const searchCli = join(resolve(releaseRoot), 'capabilities', 'services', 'summon-native-search.mjs');
      if (existsSync(searchCli)) {
        const connHints = Array.isArray(searchConnections) && searchConnections.length
          ? searchConnections.map(c => `${c.id}(${[c.web_search ? 'web' : '', c.x_search ? 'x' : ''].filter(Boolean).join('/')})`).join('、')
          : '无已适配原生搜索连接';
        lines.push(`- \`node "${searchCli}" --source web|x --query "<关键词>" [--connection "<id>"]\` | 可选宿主原生搜索入口（工作引擎优先使用自身搜索/网页工具；仅显式需要宿主原生连接时调用，绝不经此入口再次派工） | 宿主连接：${cleanOneLine(connHints)}`);
        count++;
      }
    }

    if (knownTools && typeof knownTools === 'object') {
      const entries = Object.entries(knownTools).filter(([, v]) => typeof v === 'string' && !v.startsWith('missing')).slice(0, 24);
      if (entries.length) {
        lines.push('');
        lines.push('## 已记住本机 CLI');
        for (const [k, v] of entries) {
          lines.push(`- \`${k}\` | ${cleanOneLine(v, 360)}`);
          count++;
        }
        lines.push('');
      }
    }

    // 2. Shared evergreen knowledge markdown files only (single-project docs live in knowledge/projects/<slug>/)
    const evergreenDocs = this.list()
      .filter(item => !item.path.startsWith('projects/'))
      .sort((a, b) => a.path.localeCompare(b.path));
    for (const item of evergreenDocs) {
      const abs = join(this.dir(), ...item.path.split('/'));
      const desc = item.summary && item.summary !== item.title ? `${item.title}：${item.summary}` : item.title;
      lines.push(`- \`${abs}\` | 长青共享知识 | ${cleanOneLine(desc, 180)}`);
      count++;
    }
    lines.push(`- \`${join(this.dir(), 'projects')}\` | 单项目专题文档目录 | 按项目子目录存放，当前项目活规矩请优先读取环境变量 SUMMON_PROJECT_MEMORY_FILE`);

    // 3. Active Bot public skills docs
    const botsRoot = join(this.dataRoot, 'bots');
    const botList = Array.isArray(bots) && bots.length
      ? bots.filter(b => b && !b.archivedAt).map(b => ({ id: b.id, name: b.name || b.id }))
      : (existsSync(botsRoot)
          ? readdirSync(botsRoot, { withFileTypes: true })
              .filter(e => e.isDirectory())
              .map(e => {
                let name = e.name;
                try {
                  const meta = JSON.parse(readFileSync(join(botsRoot, e.name, 'bot.json'), 'utf8'));
                  if (meta?.name) name = meta.name;
                } catch {}
                return { id: e.name, name };
              })
          : []);
    for (const bot of botList) {
      const skillsDir = join(botsRoot, bot.id, 'skills');
      if (!existsSync(skillsDir)) continue;
      for (const file of walkFiles(skillsDir)) {
        if (!INDEXABLE_EXTS.has(extname(file.path).toLowerCase())) continue;
        try {
          const raw = readFileSync(file.abs, 'utf8').slice(0, 8192);
          if (!raw.trim()) continue;
          const { title, summary } = summarizeFile(file.path, raw);
          const desc = summary && summary !== title ? `${title}：${summary}` : title;
          lines.push(`- \`${file.abs}\` | 专员技能(${cleanOneLine(bot.name)}) | ${cleanOneLine(desc)}`);
          count++;
        } catch {}
      }
    }

    // 4. Platform capabilities SKILL.md
    const capsDir = join(this.dataRoot, 'skills');
    const capEntries = Array.isArray(capabilities) && capabilities.length
      ? capabilities.filter(c => c && c.enabled !== false)
      : (existsSync(capsDir)
          ? readdirSync(capsDir, { withFileTypes: true })
              .filter(e => e.isDirectory() && existsSync(join(capsDir, e.name, 'SKILL.md')))
              .map(e => ({ id: e.name, name: e.name, description: '' }))
          : []);
    for (const cap of capEntries) {
      const skillFile = join(capsDir, cap.id, 'SKILL.md');
      if (!existsSync(skillFile)) continue;
      let desc = cap.description || '';
      if (!desc) {
        try {
          const { title, summary } = summarizeFile('SKILL.md', readFileSync(skillFile, 'utf8').slice(0, 4096));
          desc = summary || title;
        } catch {}
      }
      lines.push(`- \`${skillFile}\` | 平台能力(${cleanOneLine(cap.name || cap.id)}) | ${cleanOneLine(desc || cap.id)}`);
      count++;
    }

    // 5. Vault catalog (placeholders only — plaintext values NEVER enter _index.md)
    if (Array.isArray(vaultItems) && vaultItems.length) {
      lines.push('');
      lines.push('## 凭据保险箱目录（仅列句柄；优先用 open_session 的 api_grants / env 安全注入，明文不入上下文）');
      for (const item of vaultItems.slice(0, 60)) {
        const fieldSummary = (item.fields || [])
          .map(f => `${f.label || f.key}=\`${f.placeholder || `{{vault:${item.id}.${f.key}}}`}\`${f.env_name ? `(env:${f.env_name})` : ''}`)
          .join('，');
        const notePart = item.note ? ` · ${cleanOneLine(item.note)}` : '';
        const hostPart = item.http_policy?.allowed_hosts?.length
          ? ` · allowed_hosts:${item.http_policy.allowed_hosts.join(',')}`
          : '';
        lines.push(`- **${cleanOneLine(item.name)}** (\`${item.id}\`, ${cleanOneLine(item.category || 'general')})${notePart}${hostPart}：${fieldSummary}`);
        count++;
      }
    }

    if (count === 0) {
      lines.push('- （当前暂无已沉淀文档）');
    }

    const indexFile = this.indexPath();
    const content = lines.join('\n') + '\n';
    const tmp = `${indexFile}.${process.pid}.tmp`;
    writeFileSync(tmp, content, 'utf8');
    try {
      renameSync(tmp, indexFile);
    } catch {
      try {
        rmSync(indexFile, { force: true });
        renameSync(tmp, indexFile);
      } catch {
        try { rmSync(tmp, { force: true }); } catch {}
        writeFileSync(indexFile, content, 'utf8');
      }
    }
    return { path: indexFile, count };
  }

  read(relPath) {
    const clean = validateKnowledgeRelPath(relPath);
    const root = this.dir();
    const abs = resolve(root, clean);
    if (!abs.startsWith(root + sep)) reject('invalid_path', 'Path escapes shared knowledge folder');
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      reject('knowledge_not_found', `Shared knowledge file not found: ${clean}`, 404);
    }
    const info = statSync(abs);
    const content = readFileSync(abs, 'utf8');
    const { title, summary } = summarizeFile(clean, content);
    return {
      kind: 'knowledge',
      id: clean,
      path: clean,
      title,
      summary,
      content,
      size: info.size,
      updated_at: info.mtime.toISOString(),
    };
  }

  write(relPath, content) {
    const clean = validateKnowledgeRelPath(relPath);
    if (clean === INDEX_FILE_NAME) {
      reject('invalid_path', `${INDEX_FILE_NAME} is automatically generated by Summon and cannot be edited manually`, 403);
    }
    if (typeof content !== 'string' || content.length > 512_000 || content.includes('\0')) {
      reject('invalid_content', 'Knowledge file must be UTF-8 text up to 512 KB');
    }
    const root = this.dir();
    const abs = resolve(root, clean);
    if (!abs.startsWith(root + sep)) reject('invalid_path', 'Path escapes shared knowledge folder');
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
    const info = statSync(abs);
    const { title, summary } = summarizeFile(clean, content);
    try { this.rebuildIndex(); } catch {}
    return {
      kind: 'knowledge',
      id: clean,
      path: clean,
      title,
      summary,
      size: info.size,
      updated_at: info.mtime.toISOString(),
    };
  }
}
