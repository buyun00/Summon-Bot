import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, posix, resolve, sep } from 'node:path';
import { reject } from '../platform/contract.mjs';

const INDEX_FILE_NAME = '_index.md';
const INDEXABLE_EXTS = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.toml']);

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
  const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  const heading = lines.find(l => l.startsWith('#'))?.replace(/^#+\s*/, '').trim();
  const title = heading || posix.basename(relPath, posix.extname(relPath));
  const summaryLines = lines
    .filter(l => !l.startsWith('#') && l !== '---')
    .slice(0, 3)
    .join(' ');
  const summary = summaryLines.slice(0, 220) || title;
  return { title, summary };
}

export class KnowledgeManager {
  constructor({ dataRoot }) {
    this.dataRoot = resolve(dataRoot);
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
      if (file.path === INDEX_FILE_NAME) continue;
      let raw = '';
      try {
        raw = file.size <= 512_000 ? readFileSync(file.abs, 'utf8') : readFileSync(file.abs, 'utf8').slice(0, 16_384);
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
        ...(includeSnippet ? { _text: raw.slice(0, 16_384) } : {}),
      });
    }
    return items.sort((a, b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0) || a.id.localeCompare(b.id));
  }

  indexPath() {
    return knowledgeIndexPath(this.dataRoot);
  }

  rebuildIndex({ bots = [], capabilities = [], vaultItems = [] } = {}) {
    this.ensureRoot();
    const cleanOneLine = text => String(text || '').replace(/\s+/g, ' ').replace(/\|/g, '｜').trim().slice(0, 140);
    const lines = [
      '# Summon 知识薄索引（按需直读，勿全文背诵）',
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
          lines.push(`- \`${hostProfile}\` | 宿主画像与偏好红线 | ${cleanOneLine(summary)}`);
          count++;
        }
      } catch {}
    }

    // 2. Shared knowledge markdown files
    for (const item of this.list()) {
      const abs = join(this.dir(), ...item.path.split('/'));
      const desc = item.summary && item.summary !== item.title ? `${item.title}：${item.summary}` : item.title;
      lines.push(`- \`${abs}\` | 共享知识 | ${cleanOneLine(desc)}`);
      count++;
    }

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
      lines.push('## 凭据保险箱目录（仅列替代符，执行器运行前自动替换并脱敏，明文不入上下文）');
      for (const item of vaultItems.slice(0, 60)) {
        const fieldSummary = (item.fields || [])
          .map(f => `${f.label || f.key}=\`${f.placeholder || `{{vault:${item.id}.${f.key}}}`}\`${f.env_name ? `(env:${f.env_name})` : ''}`)
          .join('，');
        const notePart = item.note ? ` · ${cleanOneLine(item.note)}` : '';
        lines.push(`- **${cleanOneLine(item.name)}** (\`${item.id}\`, ${cleanOneLine(item.category || 'general')})${notePart}：${fieldSummary}`);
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
