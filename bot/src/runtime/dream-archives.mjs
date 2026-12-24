import { readRoomMemory, mutateRoomMemory, readHostProfile, mutateHostProfile, readHostExperience,
  mutateHostExperience } from '../../../capabilities/memory/store.mjs';
import { validateKnowledgeRelPath } from '../../../capabilities/knowledge/service.mjs';
import { writeRoomDocAtomic } from '../../../capabilities/platform/project-workspaces.mjs';
import { posix, resolve, sep } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';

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
  if (!Array.isArray(items) || !items.length) return { changed: false, failed: false };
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
    const claimType = ['instruction', 'preference'].includes(item.claim_type) ? item.claim_type : null;
    const entryKind = typeof item.entry_kind === 'string' && item.entry_kind.trim() ? item.entry_kind.trim() : null;
    ops.push({
      ...(topic ? { topic } : {}),
      ...(section ? { section } : {}),
      ...(claimType ? { claim_type: claimType } : {}),
      ...(entryKind ? { entry_kind: entryKind } : {}),
      ...(rawText ? { text: rawText } : {}),
      ...(replaces ? { replaces } : {}),
      ...(remove ? { remove: true } : {}),
    });
  }
  if (!ops.length) return { changed: false, failed: false };
  try {
    const res = dream.applySlottedOpsWithMergeRetry(
      () => readRoomMemory(dream.platform.dataRoot, roomId),
      (batch, opts) => mutateRoomMemory(dream.platform.dataRoot, roomId, batch, opts),
      ops,
      beforeSnap,
    );
    const partialOrConflict = Boolean(res?.conflict || res?.partial_conflict);
    if (res?.changed && !res?.skipped) {
      try { dream.platform.emit?.('room_memory', { roomId }); } catch {}
    }
    return { changed: Boolean(res?.changed && !res?.skipped), failed: partialOrConflict };
  } catch {
    return { changed: false, failed: true };
  }
}

export function applyHostProfileAppends(dream, items, beforeSnap = null) {
  if (!Array.isArray(items) || !items.length) return { changed: false, failed: false };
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
    const claimType = ['instruction', 'preference'].includes(item.claim_type) ? item.claim_type : null;
    const entryKind = typeof item.entry_kind === 'string' && item.entry_kind.trim() ? item.entry_kind.trim() : null;
    ops.push({
      ...(topic ? { topic } : {}),
      ...(section ? { section } : {}),
      ...(claimType ? { claim_type: claimType } : {}),
      ...(entryKind ? { entry_kind: entryKind } : {}),
      ...(rawText ? { text: rawText } : {}),
      ...(replaces ? { replaces } : {}),
      ...(remove ? { remove: true } : {}),
    });
  }
  if (!ops.length) return { changed: false, failed: false };
  try {
    const res = dream.applySlottedOpsWithMergeRetry(
      () => readHostProfile(dream.platform.dataRoot),
      (batch, opts) => mutateHostProfile(dream.platform.dataRoot, batch, opts),
      ops,
      beforeSnap,
    );
    if (res?.conflict || res?.partial_conflict) {
      if (res?.changed && !res?.skipped) {
        try {
          dream.platform.rebuildKnowledgeIndex?.();
          dream.platform.emit?.('host_profile');
        } catch {}
      }
      return { changed: Boolean(res?.changed && !res?.skipped), failed: true };
    }
    if (res?.skipped || !res?.changed) return { changed: false, failed: false };
    try {
      dream.platform.rebuildKnowledgeIndex?.();
      dream.platform.emit?.('host_profile');
    } catch {}
    return { changed: true, failed: false };
  } catch {
    return { changed: false, failed: true };
  }
}

export function applyHostExperienceOps(dream, items, beforeSnap = null) {
  if (!Array.isArray(items) || !items.length) return { changed: false, failed: false };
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
    const claimType = ['instruction', 'preference'].includes(item.claim_type) ? item.claim_type : null;
    const entryKind = typeof item.entry_kind === 'string' && item.entry_kind.trim() ? item.entry_kind.trim() : null;
    ops.push({
      ...(topic ? { topic } : {}),
      ...(section ? { section } : {}),
      ...(claimType ? { claim_type: claimType } : {}),
      ...(entryKind ? { entry_kind: entryKind } : {}),
      ...(rawText ? { text: rawText } : {}),
      ...(replaces ? { replaces } : {}),
      ...(remove ? { remove: true } : {}),
    });
  }
  if (!ops.length) return { changed: false, failed: false };
  try {
    const res = dream.applySlottedOpsWithMergeRetry(
      () => readHostExperience(dream.platform.dataRoot),
      (batch, opts) => mutateHostExperience(dream.platform.dataRoot, batch, opts),
      ops,
      beforeSnap,
    );
    if (res?.conflict || res?.partial_conflict) {
      if (res?.changed && !res?.skipped) {
        try {
          dream.platform.rebuildKnowledgeIndex?.();
          dream.platform.emit?.('host_experience');
        } catch {}
      }
      return { changed: Boolean(res?.changed && !res?.skipped), failed: true };
    }
    if (res?.skipped || !res?.changed) return { changed: false, failed: false };
    try {
      dream.platform.rebuildKnowledgeIndex?.();
      dream.platform.emit?.('host_experience');
    } catch {}
    return { changed: true, failed: false };
  } catch {
    return { changed: false, failed: true };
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
            const heading = summary ? `## ${summary} (${dateTag})` : `## ${dateTag}`;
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

export async function applyRoomDocUpdates(dream, roomId, items, { docStartMtimes = null } = {}) {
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
  const trackedMtimes = new Map(docStartMtimes instanceof Map ? docStartMtimes : []);

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rawPath = typeof item.path === 'string' ? item.path.trim().replace(/\\/g, '/').replace(/^\/+/, '') : '';
    const rawContent = typeof item.content === 'string' ? item.content.replace(/\r\n/g, '\n').trim() : '';
    const summary = typeof item.summary === 'string' ? item.summary.replace(/\s+/g, ' ').trim() : '';
    const section = typeof item.section === 'string' ? item.section.replace(/\s+/g, ' ').trim() : '';
    const replaces = typeof item.replaces === 'string' ? item.replaces.replace(/\s+/g, ' ').trim() : '';
    if (!rawPath) continue;
    if (!rawContent) { failed.push(rawPath); continue; }
    const stripped = rawPath.toLowerCase().startsWith('docs/') ? rawPath.slice(5) : rawPath;
    if (!stripped || !stripped.toLowerCase().endsWith('.md') || stripped.includes('..') || /[\\:\0]/.test(stripped)) { failed.push(rawPath); continue; }
    const absTarget = resolve(docsRoot, stripped);
    if (!absTarget.startsWith(docsRoot + sep)) { failed.push(rawPath); continue; }
    if (dream.hasSecret(stripped) || dream.hasSecret(summary) || dream.hasSecret(rawContent)) { failed.push(rawPath); continue; }

    // Format-free docs: ALL room docs (including docs/CURRENT.md) freely allow replace OR merge!
    const mode = item.mode === 'replace' ? 'replace' : 'merge';
    const relKey = `docs/${stripped}`.toLowerCase();
    const expectedMtimeMs = trackedMtimes.has(relKey) ? trackedMtimes.get(relKey) : 0;

    try {
      let nextDoc;
      if (existsSync(absTarget)) {
        const existing = readFileSync(absTarget, 'utf8').replace(/\r\n/g, '\n').trim();
        if (mode === 'replace') {
          if (existing === rawContent) continue;
          nextDoc = rawContent.startsWith('#') ? `${rawContent}\n` : `# ${summary || posix.basename(stripped, '.md')}\n\n${rawContent}\n`;
        } else {
          if (existing.includes(rawContent)) continue;
          if (section) {
            nextDoc = mergeMarkdownSection(existing, section, rawContent, replaces);
          } else {
            const firstH2 = rawContent.match(/^##\s+(.+)$/m)?.[1]?.trim();
            if (firstH2) {
              nextDoc = mergeMarkdownSection(existing, firstH2, rawContent, replaces);
            } else {
              const heading = summary ? `## ${summary} (${dateTag})` : `## ${dateTag}`;
              nextDoc = mergeMarkdownSection(existing, heading, rawContent, '');
            }
          }
        }
      } else {
        const title = summary || posix.basename(stripped, '.md');
        nextDoc = rawContent.startsWith('#') ? `${rawContent}\n` : `# ${title}\n\n${rawContent}\n`;
      }
      if (nextDoc.length > 500_000) { failed.push(rawPath); continue; }
      const written = await writeRoomDocAtomic(roomWs.path, `docs/${stripped}`, nextDoc, {
        expectedMtimeMs,
        redact: dream.runtime?.clean,
      });
      if (!written?.ok) {
        // On concurrent modification conflict (or secret block), abort stale write so commitConsolidation
        // preserves L1 memory and defers to re-read latest disk contents cleanly.
        failed.push(rawPath);
        continue;
      }
      trackedMtimes.set(relKey, written.mtime_ms);
      updated.push(written.path);
    } catch {
      failed.push(rawPath);
    }
  }
  return { updated, failed };
}
