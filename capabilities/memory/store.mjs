import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { reject } from '../platform/contract.mjs';
import { detectPlaintextSecret } from '../shared/redaction.mjs';

export const MEMORY_SCOPES = Object.freeze(['room', 'host_experience', 'host_profile']);

export const MEMORY_ENTRY_KINDS = Object.freeze(['user_rule', 'env_fact', 'assistant_proposal', 'transient_failure']);

const TRANSIENT_FAILURE_RULE_RE = /(?:刚才|刚刚|本次|此次|一次|偶发|临时).{0,16}(?:报错|失败|超时|拒答|限流|429|503|timeout|rate.?limit|refused)/i;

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
    maxEntryChars: 320,
    maxPerSection: 60,
    maxTotalChars: 24000,
    softChars: ROOM_GC_SOFT_CHARS,
    softEntries: ROOM_GC_SOFT_ENTRIES,
    defaultSection: '实操避坑与探针口径',
    sections: ROOM_SECTIONS,
  }),
  host_experience: Object.freeze({
    maxEntryChars: 320,
    maxPerSection: 40,
    maxTotalChars: 16000,
    defaultSection: '工具实操与避坑经验',
    sections: HOST_EXPERIENCE_SECTIONS,
  }),
  host_profile: Object.freeze({
    maxEntryChars: 240,
    maxPerSection: 32,
    maxTotalChars: 12000,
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
const SLOT_LINE_RE = /^[-*•]\s+\[([a-z0-9\u4e00-\u9fff][a-z0-9\u4e00-\u9fff._-]{0,47})\]\s*(.+)$/i;
const BULLET_LINE_RE = /^[-*•]\s+(.+)$/;

const GLOBAL_SINGLE_PROJECT_PATTERNS = [
  { label: '单轮次编号', re: /(?:第\s*\d+\s*轮|\br\d{1,3}[a-z]?\b(?=[^a-z0-9]|$))/i },
  { label: '单项目版本/切版号', re: /\b(?:pvp-v\d+|v\d+\.\d+\.\d+[-_]r\d+|cutover)\b/i },
  { label: '单群/当前阶段语境', re: /(?:本群|本轮验收|当前阶段|本项目阶段)/ },
  { label: '具体业务节点/探针号', re: /(?:HandSlot_\d|PvpErrorText|qagh92kqa)/i },
];

const PROFILE_TEMP_PORT_RE = /(?:localhost|127\.0\.0\.1|192\.168\.\d+\.\d+):\d{4,5}\b/i;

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
    .replace(/[^a-z0-9\u4e00-\u9fff._-]+/g, '-')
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
  const raw = String(rawSection || '').trim();
  if (!raw) return cfg.defaultSection;
  if (cfg.sections.includes(raw)) return raw;

  if (scope === 'room') {
    if (/基线|现状|部署|线上|版本|架构|baseline|status|infra|deploy/i.test(raw)) return '项目基线与现状';
    if (/口径|红线|规矩|原则|约束|验收|规范|rule|policy|redline|contract/i.test(raw)) return '生效口径与红线';
    return '实操避坑与探针口径';
  }
  if (scope === 'host_experience') {
    if (/取向|偏好|套餐|额度|资源|原则|路由|pref|policy|resource|routing/i.test(raw)) return '用户取向与资源原则';
    return '工具实操与避坑经验';
  }
  if (scope === 'host_profile') {
    if (/身份|称呼|沟通|风格|语气|画像|identity|style|profile/i.test(raw)) return '身份与沟通偏好';
    if (/通知|上浮|静音|提醒|surface|notify|alert/i.test(raw)) return '通知与上浮偏好';
    return '通用工程与交互红线';
  }
  return cfg.defaultSection;
}

export function assertNoSecrets(text) {
  const hit = detectPlaintextSecret(String(text || ''), { strict: false });
  if (hit) {
    reject('memory_secret_forbidden', `记忆中禁止写入明文密钥或凭据（检测到${hit.label}）；请使用凭据保险箱（{{vault:<id>.<key>}}）引用，明文仅存保险箱。`);
  }
}

export function assertGlobalScopeHygiene(scope, topic, text) {
  if (scope === 'room') return;
  const combined = `${topic || ''} ${text || ''}`;
  for (const { label, re } of GLOBAL_SINGLE_PROJECT_PATTERNS) {
    if (re.test(combined)) {
      reject(
        'memory_scope_mismatch',
        `全局记忆（${scope}）仅存跨项目原则与本机通用避坑，检测到单项目/轮次特征（${label}）；请改用 record_memory({ scope: "room", topic, text }) 写入当前群的项目活规矩板。`,
      );
    }
  }
  if (scope === 'host_profile' && PROFILE_TEMP_PORT_RE.test(combined)) {
    reject(
      'memory_scope_mismatch',
      '个人画像（host_profile）不记录临时本机/局域网端口；若属项目基线请写入 scope: "room"，若属跨项目本机工具经验请写入 scope: "host_experience"。',
    );
  }
}

export function assertMemoryEntryPolicy(scope, section, text, { entryKind = null } = {}) {
  const isRuleSection = section === '生效口径与红线' || section === '通用工程与交互红线' || scope === 'host_profile';
  if (entryKind === 'transient_failure' && isRuleSection) {
    reject('transient_failure_not_rule', '一次临时失败或偶发拒答不能直接升级为长期用户规则或红线；请核实真实权限/环境后再记录到实操避坑或保留在案例中。');
  }
  if (isRuleSection && TRANSIENT_FAILURE_RULE_RE.test(String(text || ''))) {
    reject('transient_failure_not_rule', '检测到单次偶发失败/限流/拒答表述，禁止自动写入长期规则或红线；请确认属于明确用户规则或复现的稳定环境事实后再写入。');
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

  const sectionOrder = [...cfg.sections];
  const sections = new Map(cfg.sections.map(name => [name, []]));
  const preamble = [];
  let activeSection = null;

  const lines = String(rawContent || '').replace(/\r\n/g, '\n').split('\n');
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^##\s+/.test(trimmed)) {
      const headingText = trimmed.replace(/^##\s+/, '').trim();
      const canonical = cfg.sections.includes(headingText)
        ? headingText
        : (
          (scope === 'room' && /^(?:项目基线与现状|生效口径与红线|实操避坑与探针口径)$/.test(headingText))
          || (scope === 'host_experience' && /^(?:用户取向与资源原则|工具实操与避坑经验)$/.test(headingText))
          || (scope === 'host_profile' && /^(?:身份与沟通偏好|通用工程与交互红线|通知与上浮偏好)$/.test(headingText))
            ? headingText
            : null
        );
      if (canonical) {
        activeSection = canonical;
      } else if (scope === 'host_experience' && /取向|偏好|套餐|额度|资源|pref/i.test(headingText)) {
        activeSection = '用户取向与资源原则';
      } else if (scope === 'host_experience' && /工具|实操|避坑|经验/i.test(headingText)) {
        activeSection = '工具实操与避坑经验';
      } else {
        activeSection = headingText;
        if (!sections.has(activeSection)) {
          sections.set(activeSection, []);
          sectionOrder.push(activeSection);
        }
      }
      continue;
    }

    if (!activeSection) {
      // Top-level heading or unsectioned human bullets before any `##`
      const slotMatch = trimmed.match(SLOT_LINE_RE);
      if (slotMatch) {
        activeSection = cfg.defaultSection;
        const topic = slotMatch[1].toLowerCase();
        const text = slotMatch[2].trim();
        if (text) sections.get(activeSection).push({ kind: 'slot', topic, text });
      } else {
        preamble.push(rawLine.trimEnd());
      }
      continue;
    }

    const list = sections.get(activeSection);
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
    ...(scope === 'room' ? { rel_path: roomMemoryRelPath(dataRoot, roomId), needs_gc: isRoomMemoryOverSoftWatermark(snap.content, entries.length) } : {}),
    ...snap,
    entry_count: entries.length,
    entries,
  };
}

export function writeMemoryRaw(dataRoot, scope, content, { roomId = null, expectedMtimeMs = null, skipSecretCheck = false } = {}) {
  const cfg = MEMORY_LIMITS[scope];
  if (!cfg) reject('invalid_memory_scope', `不支持的记忆作用域：${scope}`);
  if (typeof content !== 'string' || content.includes('\0')) {
    reject('invalid_content', '记忆内容必须是合法 UTF-8 文本');
  }
  const normalized = content.replace(/\r\n/g, '\n').trim();
  if (normalized.length > cfg.maxTotalChars) {
    reject(
      'memory_capacity_exceeded',
      `内容长度 ${normalized.length} 字超过 ${scope} 上限 ${cfg.maxTotalChars} 字；请删减过时条目或将详细手册外置至知识库后保留精炼指针。`,
    );
  }
  if (!skipSecretCheck && normalized) assertNoSecrets(normalized);
  const file = resolveFileForScope(dataRoot, scope, roomId, { persistKey: true });
  const written = atomicWriteUtf8Sync(file, normalized, { expectedMtimeMs });
  if (written.skipped) return written;
  const entries = listMemoryEntries(written.content, scope);
  return {
    scope,
    ...(scope === 'room' ? { rel_path: roomMemoryRelPath(dataRoot, roomId), needs_gc: isRoomMemoryOverSoftWatermark(written.content, entries.length) } : {}),
    ...written,
    entry_count: entries.length,
    entries,
  };
}

/**
 * Apply one or more atomic [topic]-slotted mutations to a memory layer.
 * - Rejects oversized entries (400 memory_entry_too_long) — NEVER silently truncates.
 * - Rejects secrets and single-project noise on global scopes.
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
    if (text.length > cfg.maxEntryChars) {
      handleFailure(
        'memory_entry_too_long',
        `记忆条目「${topic}」长度 ${text.length} 字，超过单条上限 ${cfg.maxEntryChars} 字（系统禁止静默腰斩）。请将详细步骤/长手册用 save_file 写入文档，此处仅保留 1 句核心断言 + 文件路径指针。`,
        rawOp,
      );
      continue;
    }

    const sectionForPolicy = normalizeSectionName(scope, rawOp.section);
    const entryKind = MEMORY_ENTRY_KINDS.includes(rawOp.entry_kind) ? rawOp.entry_kind : null;
    try {
      assertNoSecrets(text);
      if (!allowGlobalHygieneBypass) assertGlobalScopeHygiene(scope, topic, text);
      assertMemoryEntryPolicy(scope, sectionForPolicy, text, { entryKind });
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
        if (countSectionEntries(targetList) >= cfg.maxPerSection) {
          const topics = listAllTopics(doc).slice(0, 12).join(', ');
          handleFailure(
            'memory_capacity_exceeded',
            `分区「${targetSection}」已达上限 ${cfg.maxPerSection} 条；请先覆写或删除旧槽位（当前槽位：${topics || '无'}）。`,
            rawOp,
          );
          continue;
        }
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
      if (countSectionEntries(targetList) >= cfg.maxPerSection) {
        const topics = listAllTopics(doc).slice(0, 12).join(', ');
        handleFailure(
          'memory_capacity_exceeded',
          `分区「${targetSection}」已达上限 ${cfg.maxPerSection} 条；请用已有 topic 原地覆盖或传 remove:true 清理过时条目（当前槽位：${topics || '无'}）。`,
          rawOp,
        );
        continue;
      }
      targetList.push(nextItem);
      const previewRendered = renderMemoryDocument(doc);
      if (previewRendered.length > cfg.maxTotalChars) {
        targetList.pop();
        const topics = listAllTopics(doc).slice(0, 12).join(', ');
        handleFailure(
          'memory_capacity_exceeded',
          `写入「${topic}」后总长将达 ${previewRendered.length} 字，超过 ${scope} 上限 ${cfg.maxTotalChars} 字；请用已有 topic 原地覆盖或先删除过时条目（当前槽位：${topics || '无'}）。`,
          rawOp,
        );
        continue;
      }
      appliedOps.push({ op: 'add', topic, section: targetSection });
    }
  }

  const rendered = renderMemoryDocument(doc);
  if (rendered.length > cfg.maxTotalChars) {
    if (strict) {
      reject(
        'memory_capacity_exceeded',
        `更新后总长 ${rendered.length} 字超过 ${scope} 上限 ${cfg.maxTotalChars} 字；请精炼条目或移除过时槽位。`,
      );
    }
    return { skipped: true, reason: 'capacity_exceeded', rejected: rejectedOps };
  }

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
