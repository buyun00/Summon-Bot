import { readRoomMemory, mutateRoomMemory, readHostProfile, mutateHostProfile, readHostExperience,
  mutateHostExperience } from '../../../capabilities/memory/store.mjs';
import { validateKnowledgeRelPath } from '../../../capabilities/knowledge/service.mjs';
import { posix, resolve, sep, dirname } from 'node:path';
import { existsSync, readFileSync, statSync, mkdirSync, writeFileSync } from 'node:fs';

function formatDateTag(ts = Date.now()) {
  try {
    return new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

function mergeMarkdownSection(existing, sectionHeading, newBody, replaces = '') {
  const cleanHeading = sectionHeading.replace(/^#+\s*/, '').trim();
  const lines = existing.split('\n');
  const headingRe = /^##\s+(.+?)\s*$/;
  let startIdx = -1;
  let endIdx = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(headingRe);
    if (!m) continue;
    if (startIdx >= 0) {
      endIdx = i;
      break;
    }
    if (m[1].trim().toLowerCase() === cleanHeading.toLowerCase()) {
      startIdx = i;
    }
  }
  const newEntriesRaw = newBody.replace(/^##\s+[^\n]+\n*/m, '').trim();
  const newEntryLines = newEntriesRaw ? newEntriesRaw.split('\n') : [];
  if (startIdx >= 0) {
    const sectionHeader = lines[startIdx];
    const existingSectionLines = lines.slice(startIdx + 1, endIdx);
    const replaceNeedle = String(replaces || '').trim().toLowerCase();
    let mergedSection;
    if (replaceNeedle) {
      let replaced = false;
      const out = [];
      for (const line of existingSectionLines) {
        if (!replaced && line.toLowerCase().includes(replaceNeedle)) {
          out.push(...newEntryLines);
          replaced = true;
        } else {
          out.push(line);
        }
      }
      if (!replaced) out.push('', ...newEntryLines);
      mergedSection = out;
    } else {
      const existingSet = new Set(existingSectionLines.map(l => l.trim().toLowerCase()).filter(Boolean));
      const toAdd = newEntryLines.filter(l => {
        const t = l.trim().toLowerCase();
        return !t || !existingSet.has(t);
      });
      if (!toAdd.some(l => l.trim())) return existing + '\n';
      const trimmedExisting = [...existingSectionLines];
      while (trimmedExisting.length && !trimmedExisting.at(-1).trim()) trimmedExisting.pop();
      mergedSection = [...trimmedExisting, ...(trimmedExisting.length ? [''] : []), ...toAdd];
    }
    return [...lines.slice(0, startIdx), sectionHeader, '', ...mergedSection, '', ...lines.slice(endIdx)]
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim() + '\n';
  }
  const bodyLines = newBody.startsWith('## ') ? newBody.split('\n') : [`## ${cleanHeading}`, '', ...newBody.split('\n')];
  return `${existing}\n\n${bodyLines.join('\n')}\n`.replace(/\n{3,}/g, '\n\n');
}

export function applyProjectMemoryOps(dream, roomId, items, beforeSnap = null) {
  if (!Array.isArray(items) || !items.length) return false;
  const ops = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const remove = item.remove === true || item.op === 'remove' || item.op === 'delete';
    const topic = typeof item.topic === 'string' ? item.topic.trim() : '';
    const section = typeof item.section === 'string' ? item.section.trim() : '';
    const replaces = typeof item.replaces === 'string' ? item.replaces.trim() : '';
    const rawText = typeof (item.text ?? item.rule ?? item.content) === 'string'
      ? String(item.text ?? item.rule ?? item.content).replace(/\s+/g, ' ').trim()
      : '';
    if (!topic && !(remove && replaces)) continue;
    if (!remove && !rawText) continue;
    if (dream.hasSecret(topic) || dream.hasSecret(section) || dream.hasSecret(replaces) || dream.hasSecret(rawText)) continue;
    ops.push({
      ...(topic ? { topic } : {}),
      ...(section ? { section } : {}),
      ...(rawText ? { text: rawText } : {}),
      ...(replaces ? { replaces } : {}),
      ...(remove ? { remove: true } : {}),
    });
  }
  if (!ops.length) return false;
  try {
    const res = dream.applySlottedOpsWithMergeRetry(
      () => readRoomMemory(dream.platform.dataRoot, roomId),
      (batch, opts) => mutateRoomMemory(dream.platform.dataRoot, roomId, batch, opts),
      ops,
      beforeSnap,
    );
    if (res?.skipped || !res?.changed) return false;
    try { dream.platform.emit?.('room_memory', { roomId }); } catch {}
    return true;
  } catch {
    return false;
  }
}

export function applyHostProfileAppends(dream, items, beforeSnap = null) {
  if (!Array.isArray(items) || !items.length) return false;
  const ops = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const remove = item.remove === true || item.op === 'remove';
    const rawText = typeof (item.text ?? item.rule) === 'string'
      ? String(item.text ?? item.rule).replace(/\s+/g, ' ').trim()
      : '';
    const section = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim() : '';
    const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim() : '';
    const topic = typeof item.topic === 'string' && item.topic.trim()
      ? item.topic.trim()
      : (section ? section.slice(0, 32) : rawText.slice(0, 24));
    if (!topic && !(remove && replaces)) continue;
    if (!remove && !rawText) continue;
    if (dream.hasSecret(rawText) || dream.hasSecret(section) || dream.hasSecret(replaces) || dream.hasSecret(topic)) continue;
    ops.push({
      ...(topic ? { topic } : {}),
      ...(section ? { section } : {}),
      ...(rawText ? { text: rawText } : {}),
      ...(replaces ? { replaces } : {}),
      ...(remove ? { remove: true } : {}),
    });
  }
  if (!ops.length) return false;
  try {
    const res = dream.applySlottedOpsWithMergeRetry(
      () => readHostProfile(dream.platform.dataRoot),
      (batch, opts) => mutateHostProfile(dream.platform.dataRoot, batch, opts),
      ops,
      beforeSnap,
    );
    if (res?.skipped || !res?.changed) return false;
    try {
      dream.platform.rebuildKnowledgeIndex?.();
      dream.platform.emit?.('host_profile');
    } catch {}
    return true;
  } catch {
    return false;
  }
}

export function applyHostExperienceOps(dream, items, beforeSnap = null) {
  if (!Array.isArray(items) || !items.length) return false;
  const ops = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const remove = item.remove === true || item.op === 'remove' || item.op === 'delete';
    const rawText = typeof item.text === 'string' ? item.text.replace(/\s+/g, ' ').trim() : '';
    const section = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim() : '';
    const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim() : '';
    const topic = typeof item.topic === 'string' && item.topic.trim()
      ? item.topic.trim()
      : (replaces ? replaces.slice(0, 32) : rawText.slice(0, 24));
    if (!topic && !(remove && replaces)) continue;
    if (!remove && !rawText) continue;
    if (dream.hasSecret(rawText) || dream.hasSecret(replaces) || dream.hasSecret(topic)) continue;
    ops.push({
      ...(topic ? { topic } : {}),
      ...(section ? { section } : {}),
      ...(rawText ? { text: rawText } : {}),
      ...(replaces ? { replaces } : {}),
      ...(remove ? { remove: true } : {}),
    });
  }
  if (!ops.length) return false;
  try {
    const res = dream.applySlottedOpsWithMergeRetry(
      () => readHostExperience(dream.platform.dataRoot),
      (batch, opts) => mutateHostExperience(dream.platform.dataRoot, batch, opts),
      ops,
      beforeSnap,
    );
    if (res?.skipped || !res?.changed) return false;
    try {
      dream.platform.rebuildKnowledgeIndex?.();
      dream.platform.emit?.('host_experience');
    } catch {}
    return true;
  } catch {
    return false;
  }
}

export function applyKnowledgeUpdates(dream, items, { projectOnly = false, evergreenOnly = false } = {}) {
  const updated = [];
  const failed = [];
  if (!Array.isArray(items) || !items.length || !dream.platform.knowledge) return { updated, failed };
  const dateTag = formatDateTag();

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rawPath = typeof item.path === 'string' ? item.path.trim() : '';
    const rawContent = typeof item.content === 'string' ? item.content.replace(/\r\n/g, '\n').trim() : '';
    const summary = typeof item.summary === 'string' ? item.summary.replace(/\s+/g, ' ').trim() : '';
    const section = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim() : '';
    const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim() : '';
    const mode = item.mode === 'replace' ? 'replace' : 'merge';
    if (!rawPath) continue;
    if (!rawContent) {
      failed.push(rawPath);
      continue;
    }

    let relPath;
    try {
      relPath = validateKnowledgeRelPath(rawPath);
    } catch {
      failed.push(rawPath);
      continue;
    }
    if (relPath === '_index.md' || !relPath.toLowerCase().endsWith('.md')) { failed.push(rawPath); continue; }
    if (projectOnly && !relPath.startsWith('projects/')) { failed.push(rawPath); continue; }
    if (evergreenOnly && relPath.startsWith('projects/')) { failed.push(rawPath); continue; }
    if (dream.hasSecret(relPath) || dream.hasSecret(summary) || dream.hasSecret(rawContent)) { failed.push(rawPath); continue; }

    try {
      let nextDoc;
      if (dream.platform.knowledge.exists(relPath)) {
        const existing = dream.platform.knowledge.read(relPath).content.replace(/\r\n/g, '\n').trim();
        if (existing.includes(rawContent)) continue;
        if (mode === 'replace') {
          nextDoc = rawContent.startsWith('#') ? `${rawContent}\n` : `# ${summary || posix.basename(relPath, '.md')}\n\n${rawContent}\n`;
        } else if (section) {
          nextDoc = mergeMarkdownSection(existing, section, rawContent, replaces);
        } else {
          const firstH2 = rawContent.match(/^##\s+(.+)$/m)?.[1]?.trim();
          if (firstH2) {
            nextDoc = mergeMarkdownSection(existing, firstH2, rawContent, replaces);
          } else {
            const heading = summary ? `## ${summary}（${dateTag}）` : `## 补充记录（${dateTag}）`;
            nextDoc = mergeMarkdownSection(existing, heading, rawContent, replaces);
          }
        }
      } else {
        const title = summary || posix.basename(relPath, '.md');
        nextDoc = rawContent.startsWith('#') ? `${rawContent}\n` : `# ${title}\n\n${rawContent}\n`;
      }
      if (nextDoc.length > 500_000) { failed.push(rawPath); continue; }
      dream.platform.knowledge.write(relPath, nextDoc);
      dream.platform.rebuildKnowledgeIndex?.();
      updated.push(relPath);
    } catch {
      failed.push(rawPath);
    }
  }
  return { updated, failed };
}

export function applyRoomDocUpdates(dream, roomId, items, { currentDocStartMtimeMs = null } = {}) {
  const updated = [];
  const failed = [];
  if (!Array.isArray(items) || !items.length) return { updated, failed };
  const roomWs = dream.platform.roomWorkspaces?.(roomId)?.roomWorkspace || null;
  if (!roomWs?.path || roomWs.write === false) {
    for (const item of items) {
      if (typeof item?.path === 'string' && item.path.trim()) failed.push(item.path.trim());
    }
    return { updated, failed };
  }
  const docsRoot = resolve(roomWs.path, 'docs');
  const dateTag = formatDateTag();
  let liveCurrentMtimeMs = currentDocStartMtimeMs;

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rawPath = typeof item.path === 'string' ? item.path.trim().replace(/\\/g, '/').replace(/^\/+/, '') : '';
    const rawContent = typeof item.content === 'string' ? item.content.replace(/\r\n/g, '\n').trim() : '';
    const summary = typeof item.summary === 'string' ? item.summary.replace(/\s+/g, ' ').trim() : '';
    const section = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim() : '';
    const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim() : '';
    if (!rawPath) continue;
    if (!rawContent) { failed.push(rawPath); continue; }
    const stripped = rawPath.startsWith('docs/') ? rawPath.slice(5) : rawPath;
    if (!stripped || !stripped.toLowerCase().endsWith('.md') || stripped.includes('..') || /[\\:\0]/.test(stripped)) { failed.push(rawPath); continue; }
    const absTarget = resolve(docsRoot, stripped);
    if (!absTarget.startsWith(docsRoot + sep)) { failed.push(rawPath); continue; }
    if (dream.hasSecret(stripped) || dream.hasSecret(summary) || dream.hasSecret(rawContent)) { failed.push(rawPath); continue; }

    // Protect living index docs/CURRENT.md from full-file background replace & stale concurrent overwrite!
    const isCurrentIndex = stripped.toLowerCase() === 'current.md';
    const mode = isCurrentIndex ? 'merge' : (item.mode === 'replace' ? 'replace' : 'merge');

    try {
      let nextDoc;
      if (existsSync(absTarget)) {
        const liveMtime = statSync(absTarget).mtimeMs;
        const modifiedConcurrently = Boolean(isCurrentIndex && liveCurrentMtimeMs != null && liveMtime > liveCurrentMtimeMs);
        const existing = readFileSync(absTarget, 'utf8').replace(/\r\n/g, '\n').trim();
        if (existing.includes(rawContent)) continue;
        const targetHeading = section.replace(/^#+\s*/, '').trim() || rawContent.match(/^##\s+(.+)$/m)?.[1]?.trim() || '';
        const headingExistsInLive = Boolean(
          targetHeading && existing.split('\n').some(line => {
            const m = line.match(/^##\s+(.+)$/);
            return Boolean(m && m[1].trim().toLowerCase() === targetHeading.toLowerCase());
          }),
        );
        if (modifiedConcurrently && headingExistsInLive) {
          // Foreground modified CURRENT.md while background ran and this section already exists live:
          // record as failed so commitConsolidation preserves L1 project_memory and retries cleanly without losing facts!
          failed.push(rawPath);
          continue;
        }
        if (modifiedConcurrently && !section) {
          const heading = summary ? `## 后台增量同步：${summary}（${dateTag}）` : `## 后台增量同步（${dateTag}）`;
          nextDoc = mergeMarkdownSection(existing, heading, rawContent, '');
        } else if (mode === 'replace') {
          nextDoc = rawContent.startsWith('#') ? `${rawContent}\n` : `# ${summary || posix.basename(stripped, '.md')}\n\n${rawContent}\n`;
        } else if (section) {
          nextDoc = mergeMarkdownSection(existing, section, rawContent, modifiedConcurrently ? '' : replaces);
        } else {
          const firstH2 = rawContent.match(/^##\s+(.+)$/m)?.[1]?.trim();
          if (firstH2) {
            nextDoc = mergeMarkdownSection(existing, firstH2, rawContent, modifiedConcurrently ? '' : replaces);
          } else {
            const heading = summary ? `## ${summary}（${dateTag}）` : `## 补充记录（${dateTag}）`;
            nextDoc = mergeMarkdownSection(existing, heading, rawContent, '');
          }
        }
      } else {
        const title = summary || posix.basename(stripped, '.md');
        nextDoc = rawContent.startsWith('#') ? `${rawContent}\n` : `# ${title}\n\n${rawContent}\n`;
      }
      if (nextDoc.length > 500_000) { failed.push(rawPath); continue; }
      mkdirSync(dirname(absTarget), { recursive: true });
      writeFileSync(absTarget, nextDoc, 'utf8');
      if (isCurrentIndex) {
        try { liveCurrentMtimeMs = statSync(absTarget).mtimeMs; } catch {}
      }
      updated.push(`docs/${stripped}`);
    } catch {
      failed.push(rawPath);
    }
  }
  return { updated, failed };
}
