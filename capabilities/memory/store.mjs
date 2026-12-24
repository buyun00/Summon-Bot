import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { reject } from '../platform/contract.mjs';
import { detectPlaintextSecret } from '../shared/redaction.mjs';

export const MEMORY_SCOPES = Object.freeze(['room', 'host_experience', 'host_profile']);

export const MEMORY_ENTRY_KINDS = Object.freeze(['user_rule', 'env_fact', 'assistant_proposal', 'transient_failure']);

export const ROOM_SECTIONS = Object.freeze([
  '项目基线与现状',
  '生效口径与红线',
  '实操避坑与探针口径',
]);

export const HOST_EXPERIENCE_SECTIONS = Object.freeze([
  '用户取向与资源原则',
  '工具实操与避坑经验',
]);

export const HOST_PROFILE_SECTIONS = Object.freeze([
  '身份与沟通偏好',
  '通用工程与交互红线',
  '通知与上浮偏好',
]);

export const ROOM_GC_SOFT_CHARS = 3500;
export const ROOM_GC_SOFT_ENTRIES = 15;

export const MEMORY_LIMITS = Object.freeze({
  room: Object.freeze({
    softChars: ROOM_GC_SOFT_CHARS,
    softEntries: ROOM_GC_SOFT_ENTRIES,
    defaultSection: '实操避坑与探针口径',
    sections: ROOM_SECTIONS,
  }),
  host_experience: Object.freeze({
    defaultSection: '工具实操与避坑经验',
    sections: HOST_EXPERIENCE_SECTIONS,
  }),
  host_profile: Object.freeze({
    defaultSection: '通用工程与交互红线',
    sections: HOST_PROFILE_SECTIONS,
  }),
});

export function isRoomMemoryOverSoftWatermark(content, entryCount) {
  const chars = typeof content === 'string' ? content.length : 0;
  return chars > ROOM_GC_SOFT_CHARS || Number(entryCount || 0) >= ROOM_GC_SOFT_ENTRIES;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SEMANTIC_ROOM_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const SLOT_LINE_RE = /^[-*•]\s+\[([\p{L}\p{N}][\p{L}\p{N}._-]{0,47})\]\s*(.+)$/iu;
const BULLET_LINE_RE = /^[-*•]\s+(.+)$/;

const sleepSyncBuf = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  try {
    Atomics.wait(sleepSyncBuf, 0, 0, Math.max(1, ms));
  } catch {}
}

function atomicWriteUtf8Sync(file, normalizedContent, { expectedMtimeMs = null } = {}) {
  if (expectedMtimeMs !== null && existsSync(file)) {
    try {
      const currentMtime = statSync(file).mtimeMs;
      if (Math.abs(currentMtime - expectedMtimeMs) > 50) {
        return { skipped: true, conflict: true, mtime_ms: currentMtime };
      }
    } catch {}
  }
  mkdirSync(dirname(file), { recursive: true });
  const payload = normalizedContent ? `${normalizedContent}\n` : '';
  const tmpFile = `${file}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  writeFileSync(tmpFile, payload, 'utf8');
  let lastErr = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      renameSync(tmpFile, file);
      lastErr = null;
      break;
    } catch (error) {
      lastErr = error;
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code) || attempt >= 5) {
        break;
      }
      sleepSync(20 * (attempt + 1));
    }
  }
  if (lastErr) {
    try { rmSync(tmpFile, { force: true }); } catch {}
    throw lastErr;
  }
  const info = statSync(file);
  return {
    content: normalizedContent,
    updated_at: info.mtime.toISOString(),
    mtime_ms: info.mtimeMs,
    size: Buffer.byteLength(normalizedContent, 'utf8'),
  };
}

function readUtf8FileSnap(file) {
  try {
    if (!existsSync(file)) return { content: '', updated_at: null, mtime_ms: 0, size: 0 };
    const info = statSync(file);
    if (!info.isFile()) return { content: '', updated_at: null, mtime_ms: 0, size: 0 };
    const content = readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim();
    return {
      content,
      updated_at: info.mtime.toISOString(),
      mtime_ms: info.mtimeMs,
      size: Buffer.byteLength(content, 'utf8'),
    };
  } catch {
    return { content: '', updated_at: null, mtime_ms: 0, size: 0 };
  }
}

export function hostProfilePath(dataRoot) {
  return join(resolve(dataRoot), 'host-profile.md');
}

export function hostExperiencePath(dataRoot) {
  return join(resolve(dataRoot), 'host-experience.md');
}

export function roomsMemoryDir(dataRoot) {
  return join(resolve(dataRoot), 'memory', 'rooms');
}

function roomKeyMapPath(dataRoot) {
  return join(roomsMemoryDir(dataRoot), '_map.json');
}

function readRoomKeyMap(dataRoot) {
  const mapFile = roomKeyMapPath(dataRoot);
  try {
    if (!existsSync(mapFile)) return {};
    const parsed = JSON.parse(readFileSync(mapFile, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}
  return {};
}

function writeRoomKeyMap(dataRoot, map) {
  const mapFile = roomKeyMapPath(dataRoot);
  const serialized = JSON.stringify(map, null, 2);
  atomicWriteUtf8Sync(mapFile, serialized);
}

/**
 * Resolve a collision-safe short filename stem for a room ID (never exposing 36-char UUIDs in file paths).
 * Built-in semantic room IDs (e.g. room-default-summon) retain their readable name;
 * UUID rooms use their 8-char prefix (expanding only if a real hash collision occurs in _map.json).
 */
export function resolveRoomMemoryKey(dataRoot, roomId, { persist = false } = {}) {
  const raw = String(roomId || '').trim();
  if (!raw) reject('invalid_room_id', 'Invalid room ID for memory storage');
  const map = readRoomKeyMap(dataRoot);
  for (const [existingKey, mappedId] of Object.entries(map)) {
    if (mappedId === raw) return existingKey;
  }

  let candidate = '';
  if (UUID_RE.test(raw)) {
    const compact = raw.replace(/-/g, '').toLowerCase();
    candidate = compact.slice(0, 8);
    let len = 8;
    while (map[candidate] && map[candidate] !== raw && len < compact.length) {
      len += 4;
      candidate = compact.slice(0, len);
    }
  } else if (SAFE_SEMANTIC_ROOM_RE.test(raw)) {
    candidate = raw;
  } else {
    candidate = raw.replace(/[^a-zA-Z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'room';
  }

  let finalKey = candidate;
  let suffix = 2;
  while (map[finalKey] && map[finalKey] !== raw) {
    finalKey = `${candidate}-${suffix++}`;
  }

  if (persist && map[finalKey] !== raw) {
    map[finalKey] = raw;
    try { writeRoomKeyMap(dataRoot, map); } catch {}
  }
  return finalKey;
}

export function roomMemoryPath(dataRoot, roomId, options = {}) {
  const key = resolveRoomMemoryKey(dataRoot, roomId, options);
  return join(roomsMemoryDir(dataRoot), `${key}.md`);
}

export function roomMemoryRelPath(dataRoot, roomId, options = {}) {
  const key = resolveRoomMemoryKey(dataRoot, roomId, options);
  return posix.join('memory', 'rooms', `${key}.md`);
}

export function normalizeTopicSlug(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^\[+|\]+$/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s/\\:：]+/g, '-')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '');
  if (!cleaned || cleaned.length > 48) {
    reject('invalid_memory_topic', '记忆主题槽位 topic 必须是 1–48 字符的简洁标识（如 work-engine-policy、pvp-server-prod）');
  }
  return cleaned;
}

export function normalizeSectionName(scope, rawSection) {
  const cfg = MEMORY_LIMITS[scope];
  if (!cfg) reject('invalid_memory_scope', `不支持的记忆作用域：${scope}`);
  const raw = String(rawSection || '').replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
  if (!raw) return cfg.defaultSection;
  // Preserve any custom language-free Markdown ## section heading instead of snapping to fixed Chinese headings.
  return raw.slice(0, 80);
}

export function assertNoSecrets(text) {
  const hit = detectPlaintextSecret(String(text || ''), { strict: false });
  if (hit) {
    reject('memory_secret_forbidden', `记忆中禁止写入明文密钥或凭据（检测到${hit.label}）；请使用凭据保险箱（{{vault:<id>.<key>}}）引用，明文仅存保险箱。`);
  }
}

export function assertGlobalScopeHygiene() {
  // No natural-language or project-specific regex restrictions on memory scope writes.
}

export function assertMemoryEntryPolicy(scope, _section, _text, { entryKind = null, claimType = null } = {}) {
  // Language-independent structured check: transient failures cannot directly become durable rules or host_profile entries.
  if (entryKind === 'transient_failure' && (claimType === 'instruction' || scope === 'host_profile')) {
    reject('transient_failure_not_rule', '一次临时失败或偶发拒答不能直接升级为长期用户规则或红线；请核实真实权限/环境后再记录到实操避坑或保留在案例中。');
  }
}

function cleanEntryText(rawText, topic = '') {
  let cleaned = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/^(?:[-*•]\s*)+/, '')
    .replace(/\s*\n+\s*/g, '；')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (topic) {
    const escaped = topic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(`^(?:\\[${escaped}\\]\\s*)+`, 'i'), '').trim();
  }
  return cleaned;
}

/**
 * Parse a Markdown memory document into structured sections while preserving
 * human-written free bullets, raw lines, and custom sections verbatim.
 */
export function parseMemoryDocument(rawContent, scope) {
  const cfg = MEMORY_LIMITS[scope];
  if (!cfg) reject('invalid_memory_scope', `不支持的记忆作用域：${scope}`);

  const sectionOrder = [];
  const sections = new Map();
  const ensureSection = name => {
    if (!sections.has(name)) {
      sections.set(name, []);
      sectionOrder.push(name);
    }
    return sections.get(name);
  };
  const preamble = [];
  let activeSection = null;

  const lines = String(rawContent || '').replace(/\r\n/g, '\n').split('\n');
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^##\s+/.test(trimmed)) {
      activeSection = trimmed.replace(/^##\s+/, '').trim();
      ensureSection(activeSection);
      continue;
    }

    if (!activeSection) {
      // Top-level heading or unsectioned human bullets before any `##`
      const slotMatch = trimmed.match(SLOT_LINE_RE);
      if (slotMatch) {
        activeSection = cfg.defaultSection;
        const topic = slotMatch[1].toLowerCase();
        const text = slotMatch[2].trim();
        if (text) ensureSection(activeSection).push({ kind: 'slot', topic, text });
      } else {
        preamble.push(rawLine.trimEnd());
      }
      continue;
    }

    const list = ensureSection(activeSection);
    const slotMatch = trimmed.match(SLOT_LINE_RE);
    if (slotMatch) {
      const topic = slotMatch[1].toLowerCase();
      const text = slotMatch[2].trim();
      if (text) {
        const dupIdx = list.findIndex(item => item.kind === 'slot' && item.topic === topic);
        if (dupIdx >= 0) list[dupIdx] = { kind: 'slot', topic, text };
        else list.push({ kind: 'slot', topic, text });
      }
      continue;
    }

    const bulletMatch = trimmed.match(BULLET_LINE_RE);
    if (bulletMatch) {
      const text = bulletMatch[1].trim();
      if (text) list.push({ kind: 'bullet', text });
      continue;
    }

    list.push({ kind: 'raw', text: rawLine.trimEnd() });
  }

  return { scope, preamble, sectionOrder, sections };
}

export function renderMemoryDocument(doc) {
  const blocks = [];
  if (doc.preamble?.length) {
    blocks.push(doc.preamble.join('\n').trim());
  }
  for (const title of doc.sectionOrder) {
    const items = doc.sections.get(title) || [];
    if (!items.length) continue;
    const lines = [`## ${title}`];
    for (const item of items) {
      if (item.kind === 'slot') lines.push(`- [${item.topic}] ${item.text}`);
      else if (item.kind === 'bullet') lines.push(`- ${item.text}`);
      else if (item.text) lines.push(item.text);
    }
    blocks.push(lines.join('\n'));
  }
  return blocks.filter(Boolean).join('\n\n').trim();
}

export function listMemoryEntries(rawContent, scope) {
  const doc = parseMemoryDocument(rawContent, scope);
  const out = [];
  for (const rawLine of doc.preamble || []) {
    const trimmed = String(rawLine || '').trim();
    const bulletMatch = trimmed.match(BULLET_LINE_RE);
    if (bulletMatch && bulletMatch[1].trim()) {
      out.push({ section: MEMORY_LIMITS[scope].defaultSection, topic: null, text: bulletMatch[1].trim() });
    }
  }
  for (const section of doc.sectionOrder) {
    for (const item of doc.sections.get(section) || []) {
      if (item.kind === 'slot') {
        out.push({ section, topic: item.topic, text: item.text });
      } else if (item.kind === 'bullet') {
        out.push({ section, topic: null, text: item.text });
      }
    }
  }
  return out;
}

function countSectionEntries(items) {
  return (items || []).filter(item => item.kind === 'slot' || item.kind === 'bullet').length;
}

function listAllTopics(doc) {
  const topics = [];
  for (const section of doc.sectionOrder) {
    for (const item of doc.sections.get(section) || []) {
      if (item.kind === 'slot') topics.push(item.topic);
    }
  }
  return topics;
}

function findSlotLocation(doc, topic) {
  for (const section of doc.sectionOrder) {
    const list = doc.sections.get(section) || [];
    const index = list.findIndex(item => item.kind === 'slot' && item.topic === topic);
    if (index >= 0) return { section, index, item: list[index] };
  }
  return null;
}

function findReplaceLocation(doc, needleRaw) {
  const needle = String(needleRaw || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!needle || needle.length < 2) return null;
  // Prefer exact topic match first
  const byTopic = findSlotLocation(doc, needle.replace(/^\[+|\]+$/g, ''));
  if (byTopic) return byTopic;

  // Prefer legacy unslotted bullets (including preamble bullets) before touching formal [topic] slots
  const unslottedMatches = [];
  const slottedMatches = [];
  for (const section of doc.sectionOrder) {
    const list = doc.sections.get(section) || [];
    for (let index = 0; index < list.length; index++) {
      const item = list[index];
      if (item.kind === 'bullet' && item.text.toLowerCase().includes(needle)) {
        unslottedMatches.push({ section, index, item });
      } else if (item.kind === 'slot' && item.text.toLowerCase().includes(needle)) {
        slottedMatches.push({ section, index, item });
      }
    }
  }
  for (let index = 0; index < (doc.preamble || []).length; index++) {
    const m = String(doc.preamble[index] || '').trim().match(BULLET_LINE_RE);
    if (m && m[1].toLowerCase().includes(needle)) {
      unslottedMatches.push({ section: '__preamble__', index, item: { kind: 'bullet', text: m[1].trim() } });
    }
  }

  if (unslottedMatches.length === 1) return unslottedMatches[0];
  if (unslottedMatches.length > 1) return { ambiguous: true, candidates: unslottedMatches };
  if (slottedMatches.length === 1) return slottedMatches[0];
  if (slottedMatches.length > 1) return { ambiguous: true, candidates: slottedMatches };
  return null;
}

function resolveFileForScope(dataRoot, scope, roomId, { persistKey = false } = {}) {
  if (scope === 'host_profile') return hostProfilePath(dataRoot);
  if (scope === 'host_experience') return hostExperiencePath(dataRoot);
  if (scope === 'room') {
    if (!roomId) reject('invalid_room_id', 'room scope requires roomId');
    return roomMemoryPath(dataRoot, roomId, { persist: persistKey });
  }
  reject('invalid_memory_scope', `不支持的记忆作用域：${scope}`);
}

export function readMemory(dataRoot, scope, { roomId = null } = {}) {
  const file = resolveFileForScope(dataRoot, scope, roomId, { persistKey: false });
  const snap = readUtf8FileSnap(file);
  const entries = listMemoryEntries(snap.content, scope);
  return {
    scope,
    file_path: file,
    ...(scope === 'room' ? { rel_path: roomMemoryRelPath(dataRoot, roomId), needs_gc: isRoomMemoryOverSoftWatermark(snap.content, entries.length) } : {}),
    ...snap,
    entry_count: entries.length,
    entries,
  };
}

/**
 * Summarize a memory document as a directory + concise topic index (no body text inlined).
 * Uses only explicit section titles and [topic] tags — never blind head slicing of entry bodies.
 */
export function summarizeMemoryCatalog(dataRoot, scope, { roomId = null } = {}) {
  const mem = readMemory(dataRoot, scope, { roomId });
  if (!mem.content) {
    return { exists: false, scope, file_path: mem.file_path, ...(mem.rel_path ? { rel_path: mem.rel_path } : {}), size: 0, entry_count: 0, sections: [] };
  }
  const doc = parseMemoryDocument(mem.content, scope);
  const sections = [];
  for (const title of doc.sectionOrder) {
    const items = doc.sections.get(title) || [];
    if (!items.length) continue;
    const topics = items.filter(i => i.kind === 'slot').map(i => i.topic);
    const bulletCount = items.filter(i => i.kind === 'slot' || i.kind === 'bullet').length;
    sections.push({ title, entry_count: bulletCount, topics });
  }
  return {
    exists: true,
    scope,
    file_path: mem.file_path,
    ...(mem.rel_path ? { rel_path: mem.rel_path } : {}),
    size: mem.size,
    updated_at: mem.updated_at,
    entry_count: mem.entry_count,
    sections,
  };
}

export function writeMemoryRaw(dataRoot, scope, content, { roomId = null, expectedMtimeMs = null, skipSecretCheck = false } = {}) {
  const cfg = MEMORY_LIMITS[scope];
  if (!cfg) reject('invalid_memory_scope', `不支持的记忆作用域：${scope}`);
  if (typeof content !== 'string' || content.includes('\0')) {
    reject('invalid_content', '记忆内容必须是合法 UTF-8 文本');
  }
  const normalized = content.replace(/\r\n/g, '\n').trim();
  if (!skipSecretCheck && normalized) assertNoSecrets(normalized);
  const file = resolveFileForScope(dataRoot, scope, roomId, { persistKey: true });
  const written = atomicWriteUtf8Sync(file, normalized, { expectedMtimeMs });
  if (written.skipped) return written;
  const entries = listMemoryEntries(written.content, scope);
  return {
    scope,
    file_path: file,
    ...(scope === 'room' ? { rel_path: roomMemoryRelPath(dataRoot, roomId), needs_gc: isRoomMemoryOverSoftWatermark(written.content, entries.length) } : {}),
    ...written,
    entry_count: entries.length,
    entries,
  };
}

/**
 * Apply one or more atomic [topic]-slotted mutations to a memory layer.
 * - Rejects plaintext secrets (security boundary).
 * - Imposes NO artificial entry/section/total character caps and never truncates.
 * - Preserves human-written free bullets and custom sections.
 */
export function mutateMemory(dataRoot, scope, opsInput, {
  roomId = null,
  expectedMtimeMs = null,
  strict = true,
  allowGlobalHygieneBypass = false,
} = {}) {
  const cfg = MEMORY_LIMITS[scope];
  if (!cfg) reject('invalid_memory_scope', `不支持的记忆作用域：${scope}`);
  const ops = Array.isArray(opsInput) ? opsInput : [opsInput];
  if (!ops.length) reject('invalid_arguments', '至少需要提供一条记忆变更操作');

  const file = resolveFileForScope(dataRoot, scope, roomId, { persistKey: false });
  const before = readUtf8FileSnap(file);
  if (expectedMtimeMs !== null && before.mtime_ms && Math.abs(before.mtime_ms - expectedMtimeMs) > 50) {
    return { skipped: true, conflict: true, mtime_ms: before.mtime_ms };
  }

  const doc = parseMemoryDocument(before.content, scope);
  const appliedOps = [];
  const rejectedOps = [];

  const handleFailure = (code, message, op, status = 400) => {
    if (strict) reject(code, message, status);
    rejectedOps.push({ code, message, topic: op?.topic || null });
  };

  const describeCandidates = matches => matches
    .slice(0, 5)
    .map(m => (m.item?.topic ? `[${m.item.topic}]` : `"${String(m.item?.text || '').slice(0, 28)}…"`))
    .join('、');

  for (const rawOp of ops) {
    if (!rawOp || typeof rawOp !== 'object') continue;
    const isRemove = rawOp.remove === true || rawOp.op === 'remove' || rawOp.op === 'delete';

    if (isRemove) {
      let loc = null;
      if (typeof rawOp.topic === 'string' && rawOp.topic.trim()) {
        let slug = '';
        try { slug = normalizeTopicSlug(rawOp.topic); } catch (err) {
          handleFailure(err.code || 'invalid_memory_topic', err.message, rawOp);
          continue;
        }
        loc = findSlotLocation(doc, slug);
      }
      if (!loc && typeof rawOp.replaces === 'string' && rawOp.replaces.trim()) {
        loc = findReplaceLocation(doc, rawOp.replaces);
      }
      if (!loc && typeof rawOp.text === 'string' && rawOp.text.trim()) {
        loc = findReplaceLocation(doc, rawOp.text);
      }
      if (loc?.ambiguous) {
        handleFailure(
          'memory_replaces_ambiguous',
          `匹配关键词命中了多条记忆（${describeCandidates(loc.candidates)}），为防误删已拒绝；请直接传精确的 topic 槽位名。`,
          rawOp,
          409,
        );
        continue;
      }
      if (loc) {
        if (loc.section === '__preamble__') doc.preamble.splice(loc.index, 1);
        else doc.sections.get(loc.section).splice(loc.index, 1);
        appliedOps.push({ op: 'remove', topic: loc.item.topic || rawOp.topic || null, section: loc.section });
      } else {
        appliedOps.push({ op: 'remove', topic: rawOp.topic || null, section: null, unchanged: true });
      }
      continue;
    }

    let topic;
    try {
      topic = normalizeTopicSlug(rawOp.topic);
    } catch (err) {
      handleFailure(err.code || 'invalid_memory_topic', err.message, rawOp);
      continue;
    }

    const text = cleanEntryText(rawOp.text ?? rawOp.content ?? '', topic);
    if (!text) {
      handleFailure('invalid_arguments', '记忆正文 text 不能为空（如需删除请传 remove: true）', rawOp);
      continue;
    }

    const sectionForPolicy = normalizeSectionName(scope, rawOp.section);
    const entryKind = MEMORY_ENTRY_KINDS.includes(rawOp.entry_kind) ? rawOp.entry_kind : null;
    const claimType = ['instruction', 'preference'].includes(rawOp.claim_type) ? rawOp.claim_type : null;
    try {
      assertNoSecrets(text);
      assertMemoryEntryPolicy(scope, sectionForPolicy, text, { entryKind, claimType });
    } catch (err) {
      handleFailure(err.code || 'invalid_memory_content', err.message, rawOp);
      continue;
    }

    const existingByTopic = findSlotLocation(doc, topic);
    const existingByReplace = !existingByTopic && typeof rawOp.replaces === 'string' && rawOp.replaces.trim()
      ? findReplaceLocation(doc, rawOp.replaces)
      : null;
    if (existingByReplace?.ambiguous) {
      handleFailure(
        'memory_replaces_ambiguous',
        `replaces="${rawOp.replaces}" 命中了多条记忆（${describeCandidates(existingByReplace.candidates)}），为防误改已拒绝；请直接传目标条目的精确 topic 或更长短语。`,
        rawOp,
        409,
      );
      continue;
    }
    const match = existingByTopic || existingByReplace;

    const targetSection = rawOp.section
      ? normalizeSectionName(scope, rawOp.section)
      : (match && match.section !== '__preamble__' ? match.section : cfg.defaultSection);
    if (!doc.sections.has(targetSection)) {
      doc.sections.set(targetSection, []);
      doc.sectionOrder.push(targetSection);
    }

    const targetList = doc.sections.get(targetSection);
    const nextItem = { kind: 'slot', topic, text };

    if (match) {
      if (match.section === targetSection) {
        doc.sections.get(match.section)[match.index] = nextItem;
      } else {
        if (match.section === '__preamble__') doc.preamble.splice(match.index, 1);
        else doc.sections.get(match.section).splice(match.index, 1);
        targetList.push(nextItem);
      }
      appliedOps.push({ op: 'update', topic, section: targetSection });
    } else {
      // Exact duplicate body check across same section
      const lower = text.toLowerCase();
      const dupBody = targetList.find(item => (item.kind === 'slot' || item.kind === 'bullet') && item.text.toLowerCase() === lower);
      if (dupBody) {
        if (dupBody.kind === 'bullet') {
          dupBody.kind = 'slot';
          dupBody.topic = topic;
          appliedOps.push({ op: 'upgrade', topic, section: targetSection });
        } else {
          appliedOps.push({ op: 'noop', topic: dupBody.topic, section: targetSection, unchanged: true });
        }
        continue;
      }
      targetList.push(nextItem);
      appliedOps.push({ op: 'add', topic, section: targetSection });
    }
  }

  const rendered = renderMemoryDocument(doc);

  const changed = rendered !== before.content;
  if (!changed) {
    const entries = listMemoryEntries(before.content, scope);
    return {
      scope,
      ...(scope === 'room' ? { rel_path: roomMemoryRelPath(dataRoot, roomId), needs_gc: isRoomMemoryOverSoftWatermark(before.content, entries.length) } : {}),
      ...before,
      changed: false,
      applied: appliedOps,
      ...(rejectedOps.length ? { rejected: rejectedOps } : {}),
      entry_count: entries.length,
      entries,
    };
  }

  const targetFile = resolveFileForScope(dataRoot, scope, roomId, { persistKey: true });
  const written = atomicWriteUtf8Sync(targetFile, rendered, { expectedMtimeMs });
  if (written.skipped) return written;
  const entries = listMemoryEntries(written.content, scope);
  return {
    scope,
    ...(scope === 'room' ? { rel_path: roomMemoryRelPath(dataRoot, roomId), needs_gc: isRoomMemoryOverSoftWatermark(written.content, entries.length) } : {}),
    ...written,
    changed: true,
    applied: appliedOps,
    ...(rejectedOps.length ? { rejected: rejectedOps } : {}),
    entry_count: entries.length,
    entries,
  };
}

// Convenience typed wrappers for the 3 layers
export function readHostProfile(dataRoot) {
  return readMemory(dataRoot, 'host_profile');
}

export function writeHostProfile(dataRoot, content, options = {}) {
  return writeMemoryRaw(dataRoot, 'host_profile', content, options);
}

export function mutateHostProfile(dataRoot, ops, options = {}) {
  return mutateMemory(dataRoot, 'host_profile', ops, options);
}

export function readHostExperience(dataRoot) {
  return readMemory(dataRoot, 'host_experience');
}

export function writeHostExperience(dataRoot, content, options = {}) {
  return writeMemoryRaw(dataRoot, 'host_experience', content, options);
}

export function mutateHostExperience(dataRoot, ops, options = {}) {
  return mutateMemory(dataRoot, 'host_experience', ops, options);
}

export function readRoomMemory(dataRoot, roomId) {
  return readMemory(dataRoot, 'room', { roomId });
}

export function writeRoomMemory(dataRoot, roomId, content, options = {}) {
  return writeMemoryRaw(dataRoot, 'room', content, { ...options, roomId });
}

export function mutateRoomMemory(dataRoot, roomId, ops, options = {}) {
  return mutateMemory(dataRoot, 'room', ops, { ...options, roomId });
}
