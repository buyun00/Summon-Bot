import {
  LIVING_MEMORY_PATCH_SPEC,
  LIVING_ROOM_MEMORY_RULES,
  MAX_LIVING_MEMORY_CHARS,
  applyLivingMemoryResponse,
  formatLivingMemoryForPrompt,
} from './living-memory.mjs';
import { contextTokens, formatRoomMessage, roomChatMessage, roomMessageInput, textMessage } from './projection.mjs';
import { runtimeFactSignature } from './prompt-context.mjs';
import { runtimeFailure } from '../storage/runtime-records.mjs';

export { LIVING_ROOM_MEMORY_RULES };

export const SYNC_ROOM_HISTORY_CAP_TOKENS = 250_000;

const PUBLIC_SUMMARY_PROMPT = [
  '你是 Summon Bot 的群活体记忆增量整理器。请对照上一版带编号的群活体记忆（`previous`）与新增公开对话（`history`），输出最小变更的增量编辑操作。',
  LIVING_ROOM_MEMORY_RULES,
  LIVING_MEMORY_PATCH_SPEC,
  '只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外说明：',
  '{"ops":[{"op":"add","section":"open_loops","text":"..."},{"op":"update","id":"L1","text":"..."},{"op":"remove","id":"L2"}]}',
].join('\n\n');

export function splitOversizedCompressionRecord(record, maxPayloadTokens, calibrationRatio = 1) {
  const limit = Math.max(256, maxPayloadTokens);
  if (contextTokens([textMessage({ history: [record] })], calibrationRatio) <= limit) {
    return [record];
  }
  const meta = {};
  let primaryKey = null;
  let primaryLen = 0;
  if (record && typeof record === 'object' && !Array.isArray(record)) {
    for (const [key, value] of Object.entries(record)) {
      if (typeof value === 'string' && value.length > primaryLen) {
        primaryKey = key;
        primaryLen = value.length;
      }
      try {
        if (JSON.stringify(value).length <= 512) meta[key] = value;
      } catch {}
    }
  }
  const rawText = primaryKey && primaryLen > 512 ? record[primaryKey] : JSON.stringify(record);
  const metaCopy = { ...meta };
  if (primaryKey) delete metaCopy[primaryKey];
  const makePart = (slice, part, total) => ({
    ...metaCopy,
    ...(primaryKey ? { [`${primaryKey}_part`]: slice } : { payload_part: slice }),
    oversized_split: true,
    part,
    total_parts: total,
  });

  // Find a character chunk length that fits cleanly inside the token limit
  let step = Math.max(128, Math.floor((limit * 2) / Math.max(1, calibrationRatio)));
  while (step > 64) {
    const sample = makePart(rawText.slice(0, step), 999, 999);
    if (contextTokens([textMessage({ history: [sample] })], calibrationRatio) <= limit) break;
    step = Math.max(64, Math.floor(step * 0.7));
  }

  const slices = [];
  let offset = 0;
  while (offset < rawText.length) {
    let end = Math.min(rawText.length, offset + step);
    // Shrink if multi-byte characters push this specific slice over limit
    while (end - offset > 32) {
      const candidate = makePart(rawText.slice(offset, end), slices.length + 1, 999);
      if (contextTokens([textMessage({ history: [candidate] })], calibrationRatio) <= limit) break;
      end = offset + Math.max(32, Math.floor((end - offset) * 0.75));
    }
    slices.push(rawText.slice(offset, end));
    offset = end;
  }
  return slices.map((slice, idx) => makePart(slice, idx + 1, slices.length));
}

export function supersededGroupedFactChars(transcript, tail) {
  const tailGroups = new Set();
  for (const msg of tail || []) {
    if (!msg?.runtime_fact) continue;
    const sig = runtimeFactSignature(msg.content?.[0]?.text);
    if (sig.group) tailGroups.add(sig.group);
  }
  const lastIndexByGroup = new Map();
  for (let i = 0; i < transcript.length; i++) {
    const msg = transcript[i];
    if (!msg?.runtime_fact) continue;
    const sig = runtimeFactSignature(msg.content?.[0]?.text);
    if (sig.group) lastIndexByGroup.set(sig.group, i);
  }
  let chars = 0;
  for (let i = 0; i < transcript.length; i++) {
    const msg = transcript[i];
    if (!msg?.runtime_fact) continue;
    const text = msg.content?.[0]?.text || '';
    const sig = runtimeFactSignature(text);
    if (sig.group && (tailGroups.has(sig.group) || lastIndexByGroup.get(sig.group) !== i)) {
      chars += text.length;
    }
  }
  return chars;
}

function deduplicateGroupedFacts(transcript, tail) {
  const tailGroups = new Set();
  for (const msg of tail || []) {
    if (!msg?.runtime_fact) continue;
    const sig = runtimeFactSignature(msg.content?.[0]?.text);
    if (sig.group) tailGroups.add(sig.group);
  }
  const lastIndexByGroup = new Map();
  for (let i = 0; i < transcript.length; i++) {
    const msg = transcript[i];
    if (!msg?.runtime_fact) continue;
    const sig = runtimeFactSignature(msg.content?.[0]?.text);
    if (sig.group) lastIndexByGroup.set(sig.group, i);
  }
  let removed = 0;
  const deduped = [];
  for (let i = 0; i < transcript.length; i++) {
    const msg = transcript[i];
    if (msg?.runtime_fact && !msg.static_prefix_fact) {
      const sig = runtimeFactSignature(msg.content?.[0]?.text);
      if (sig.group && (tailGroups.has(sig.group) || lastIndexByGroup.get(sig.group) !== i)) {
        removed++;
        continue;
      }
    }
    deduped.push(msg);
  }
  return { messages: deduped, removed };
}

function foldOversizedCallResultFact(msg) {
  const raw = msg?.content?.[0]?.text || '';
  if (raw.length <= 1600 || !raw.startsWith('{"type":"call_result"')) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.type !== 'call_result' || parsed.compacted_call_result) return null;
    const resultStr = typeof parsed.result === 'string' ? parsed.result : JSON.stringify(parsed.result ?? null);
    const compact = JSON.stringify({
      type: 'call_result',
      compacted_call_result: true,
      call_id: parsed.call_id,
      tool: parsed.tool,
      status: parsed.status,
      ...(parsed.target ? { target: parsed.target } : {}),
      ...(parsed.engine ? { engine: parsed.engine } : {}),
      ...(parsed.work_summary ? { work_summary: parsed.work_summary } : {}),
      ...(parsed.result_ref ? { result_ref: parsed.result_ref } : {}),
      preview: resultStr.slice(0, 600),
      characters: raw.length,
    });
    return { ...msg, content: [{ type: 'text', text: compact }] };
  } catch {
    return null;
  }
}

function extractCompactReadArgs(args) {
  if (!args || typeof args !== 'object') return null;
  const compact = {};
  if (args.ref) compact.ref = args.ref;
  if (typeof args.path === 'string' && args.path) compact.path = args.path;
  if (args.cursor !== undefined && args.cursor !== null) compact.cursor = args.cursor;
  if (args.limit !== undefined && args.limit !== null) compact.limit = args.limit;
  if (typeof args.stream === 'string' && args.stream) compact.stream = args.stream;
  return Object.keys(compact).length ? compact : null;
}

function extractToolTargetAndVersion(msg, callRec, parsedRaw = null) {
  const details = msg?.details && typeof msg.details === 'object' ? msg.details : null;
  const src = details || parsedRaw || callRec?.result || null;
  const args = callRec?.args && typeof callRec.args === 'object' ? callRec.args : null;
  let target = null;
  if (args?.ref?.kind && args?.ref?.id) {
    target = args.path ? `${args.ref.kind}:${args.ref.id}/${args.path}` : `${args.ref.kind}:${args.ref.id}`;
  } else if (typeof args?.path === 'string' && args.path) {
    target = args.path;
  } else if (src?.execution_ref?.kind && src?.execution_ref?.id) {
    target = `${src.execution_ref.kind}:${src.execution_ref.id}`;
  } else if (src?.target?.kind && src?.target?.id) {
    target = `${src.target.kind}:${src.target.id}`;
  } else if (src?.ref?.kind && src?.ref?.id) {
    target = src.path ? `${src.ref.kind}:${src.ref.id}/${src.path}` : `${src.ref.kind}:${src.ref.id}`;
  } else if (src?.message_id || src?.message?.id) {
    target = `msg:${src.message_id || src.message.id}`;
  } else if (src?.kind && src?.id) {
    target = `${src.kind}:${src.id}`;
  }
  const version = src?.revision
    ?? src?.input_revision
    ?? src?.sequence
    ?? src?.message?.sequence
    ?? src?.mtime_ms
    ?? src?.updated_at
    ?? null;
  return { target, version };
}

function slimFoldedToolDetails(msg, callByModelId = null) {
  const details = msg?.details;
  const callRec = callByModelId?.get?.(msg?.toolCallId) || null;
  const callId = callRec?.id || details?.result_ref?.id || null;
  const resultRef = callId ? { kind: 'call', id: callId } : (details?.result_ref || undefined);
  if (!details || typeof details !== 'object') {
    return resultRef ? { compacted_tool_result: true, result_ref: resultRef } : undefined;
  }
  if (details.content_status === 'image') {
    const slimImage = {
      compacted_tool_result: true,
      content_status: 'image',
      ...(resultRef ? { result_ref: resultRef } : {}),
    };
    for (const key of ['ref', 'id', 'file_id', 'workspace_id', 'path', 'revision', 'mtime_ms', 'size', 'name', 'mimeType', 'image_source', 'width', 'height']) {
      if (details[key] !== undefined) slimImage[key] = details[key];
    }
    return slimImage;
  }
  const slim = {
    compacted_tool_result: true,
    ...(resultRef ? { result_ref: resultRef } : {}),
  };
  for (const key of ['kind', 'id', 'status', 'code', 'sent', 'message_id', 'sequence', 'revision', 'input_revision', 'target', 'execution_ref', 'ref', 'path']) {
    if (details[key] !== undefined) slim[key] = details[key];
  }
  return slim;
}

function buildFoldedToolSummary(msg, raw, callByModelId = null, { maxPreview = 520 } = {}) {
  const callRec = callByModelId?.get?.(msg.toolCallId) || null;
  const callId = callRec?.id || msg.details?.result_ref?.id || null;
  const readArgs = msg.toolName === 'read' ? extractCompactReadArgs(callRec?.args) : null;
  let parsedRaw = null;
  if (typeof raw === 'string' && raw.startsWith('{') && raw.length <= 16_000) {
    try { parsedRaw = JSON.parse(raw); } catch {}
  }
  const { target, version } = extractToolTargetAndVersion(msg, callRec, parsedRaw);
  return JSON.stringify({
    compacted_tool_result: true,
    tool: msg.toolName,
    ...(msg.toolCallId ? { tool_call_id: msg.toolCallId } : {}),
    ...(callId ? { call_id: callId, result_ref: { kind: 'call', id: callId } } : {}),
    status: msg.isError ? 'error' : 'ok',
    ...(target ? { target } : {}),
    ...(version !== null && version !== undefined ? { version } : {}),
    ...(readArgs ? { read_args: readArgs } : {}),
    preview: raw.slice(0, maxPreview),
    characters: raw.length,
    ...(msg.toolName === 'read' && (callId || readArgs) ? {
      restore_hint: callId
        ? '完整读取结果已留存，排障如需回读可调 read({ref:{kind:"call",id:call_id}}) 或按 read_args 重读。'
        : '排障如需回读可按 read_args 重新调用 read。',
    } : {}),
  });
}

function foldToolResultMessage(msg, callByModelId = null, { threshold = 1200, maxPreview = 520, force = false } = {}) {
  const raw = msg.content?.[0]?.text || '';
  const alreadyCompacted = raw.startsWith('{"compacted_tool_result":true');
  const detailsBloated = msg.details && !msg.details.compacted_tool_result && (() => {
    try { return JSON.stringify(msg.details).length > threshold; } catch { return true; }
  })();
  if (!force && alreadyCompacted && !detailsBloated) return null;
  if (!force && raw.length <= threshold && !detailsBloated) return null;
  const nextDetails = slimFoldedToolDetails(msg, callByModelId);
  const nextText = (alreadyCompacted && !force)
    ? raw
    : buildFoldedToolSummary(msg, raw, callByModelId, { maxPreview });
  const next = {
    ...msg,
    content: [{ type: 'text', text: nextText }],
  };
  if (nextDetails !== undefined) next.details = nextDetails;
  else delete next.details;
  return next;
}

export function compactResumedTranscript(transcript, tail, { callByModelId = null, keepRecentReads = 3, readFoldThreshold = 2_400 } = {}) {
  const deduped = deduplicateGroupedFacts(transcript, tail);
  const readIndices = [];
  for (let i = 0; i < deduped.messages.length; i++) {
    const msg = deduped.messages[i];
    if (msg?.role === 'toolResult' && msg.toolName === 'read') readIndices.push(i);
  }
  const protectedReads = keepRecentReads > 0 ? new Set(readIndices.slice(-keepRecentReads)) : new Set();
  let foldedReads = 0;
  const messages = deduped.messages.map((msg, idx) => {
    if (msg?.role === 'toolResult' && msg.toolName === 'read' && !protectedReads.has(idx)) {
      const folded = foldToolResultMessage(msg, callByModelId, { threshold: readFoldThreshold, maxPreview: 600 });
      if (folded) {
        foldedReads++;
        return folded;
      }
    }
    return msg;
  });
  return { messages, removedFacts: deduped.removed, foldedReads };
}

function segmentTranscriptUnits(messages) {
  const units = [];
  let i = 0;
  while (i < messages.length) {
    const msg = messages[i];
    if (msg?.role === 'assistant') {
      const callIds = new Set((msg.content || []).filter(part => part?.type === 'toolCall' && part.id).map(part => part.id));
      if (callIds.size > 0) {
        const group = [msg];
        const remaining = new Set(callIds);
        let j = i + 1;
        while (j < messages.length && messages[j]?.role === 'toolResult' && remaining.has(messages[j].toolCallId)) {
          group.push(messages[j]);
          remaining.delete(messages[j].toolCallId);
          j++;
        }
        units.push({
          kind: 'tool_group',
          messages: group,
          callIds: [...callIds],
          toolNames: [...new Set((msg.content || []).filter(part => part?.type === 'toolCall').map(part => part.name).filter(Boolean))],
          unfinished: remaining.size > 0,
        });
        i = j;
        continue;
      }
      units.push({ kind: 'assistant_text', messages: [msg] });
      i++;
      continue;
    }
    if (msg?.role === 'toolResult') {
      units.push({ kind: 'orphan_tool_result', messages: [msg], toolNames: [msg.toolName].filter(Boolean) });
      i++;
      continue;
    }
    const isEssential = Boolean(msg?.origin_event_ids?.length || msg?.runtime_fact || msg?.fork_public_event || msg?.room_input_pointer);
    units.push({ kind: isEssential ? 'essential' : 'other', messages: [msg] });
    i++;
  }
  return units;
}

const ACTION_RECEIPT_TOOLS = new Set(['send', 'open_session', 'send_input', 'stop_session', 'update_task', 'save_file']);

function transcriptUnitKey(unit) {
  if (!unit) return null;
  if (unit.kind === 'tool_group') {
    if (Array.isArray(unit.callIds) && unit.callIds.length) return `tg:${unit.callIds.join(',')}`;
    const first = unit.messages?.[0];
    return `tg:${first?.timestamp || 0}:${(unit.toolNames || []).join(',')}`;
  }
  if (unit.kind === 'orphan_tool_result') {
    const first = unit.messages?.[0];
    return `otr:${first?.toolCallId || first?.timestamp || 0}`;
  }
  const first = unit.messages?.[0];
  if (first?.runtime_fact && typeof first?.content?.[0]?.text === 'string' && first.content[0].text.startsWith('{"type":"call_result"')) {
    try {
      const parsed = JSON.parse(first.content[0].text);
      if (parsed?.call_id) return `cf:${parsed.call_id}`;
    } catch {}
    const orig = Array.isArray(first.origin_event_ids) && first.origin_event_ids.length ? first.origin_event_ids.join(',') : (first.timestamp || 0);
    return `cf:${orig}`;
  }
  return null;
}

function readWatermarkEntries(wm) {
  const map = new Map();
  if (!wm || typeof wm !== 'object') return map;
  const fallbackThreshold = Number.isFinite(wm.threshold) ? wm.threshold : 1200;
  const fallbackMaxPreview = Number.isFinite(wm.maxPreview) ? wm.maxPreview : 520;
  if (wm.folded_entries && typeof wm.folded_entries === 'object') {
    for (const [key, cfg] of Object.entries(wm.folded_entries)) {
      if (!key) continue;
      map.set(key, {
        threshold: Number.isFinite(cfg?.threshold) ? cfg.threshold : fallbackThreshold,
        maxPreview: Number.isFinite(cfg?.maxPreview) ? cfg.maxPreview : fallbackMaxPreview,
      });
    }
  }
  if (Array.isArray(wm.folded_keys)) {
    for (const key of wm.folded_keys) {
      if (key && !map.has(key)) map.set(key, { threshold: fallbackThreshold, maxPreview: fallbackMaxPreview });
    }
  }
  return map;
}

export function applyPersistedFoldWatermark(job, messages, callByModelId = null) {
  const run = job?.inbox?.run?.(job.runId);
  const wm = run?.fold_watermark;
  const entries = readWatermarkEntries(wm);
  if (!entries.size || !Array.isArray(messages) || !messages.length) {
    return { messages, foldedAny: false, watermark: null };
  }
  const units = segmentTranscriptUnits(messages);
  let foldedAny = false;
  const next = [];
  for (const unit of units) {
    const key = transcriptUnitKey(unit);
    const cfg = key ? entries.get(key) : null;
    if (!cfg) {
      next.push(...unit.messages);
      continue;
    }
    const { threshold, maxPreview } = cfg;
    if (unit.kind === 'tool_group') {
      for (const msg of unit.messages) {
        if (msg?.role === 'toolResult') {
          const folded = foldToolResultMessage(msg, callByModelId, { threshold, maxPreview, force: false });
          if (folded) {
            foldedAny = true;
            next.push(folded);
            continue;
          }
        }
        next.push(msg);
      }
      continue;
    }
    if (unit.kind === 'orphan_tool_result') {
      const folded = foldToolResultMessage(unit.messages[0], callByModelId, { threshold, maxPreview, force: false });
      if (folded) {
        foldedAny = true;
        next.push(folded);
        continue;
      }
    }
    if (unit.messages[0]?.runtime_fact) {
      const compacted = foldOversizedCallResultFact(unit.messages[0]);
      if (compacted) {
        foldedAny = true;
        next.push(compacted);
        continue;
      }
    }
    next.push(...unit.messages);
  }
  return { messages: next, foldedAny, watermark: wm };
}

function persistFoldWatermark(job, stage, foldedKeys, { threshold, maxPreview }, activeKeys = null) {
  if (!job?.inbox?.putRun || !job?.runId || !foldedKeys.length) return;
  try {
    const prev = job.inbox.run?.(job.runId)?.fold_watermark;
    const prevMap = readWatermarkEntries(prev);
    const nextEntries = {};
    for (const [key, cfg] of prevMap.entries()) {
      if (!activeKeys || activeKeys.has(key)) nextEntries[key] = cfg;
    }
    for (const key of foldedKeys) {
      if (key && !(key in nextEntries)) {
        nextEntries[key] = { threshold, maxPreview };
      }
    }
    const mergedKeys = Object.keys(nextEntries);
    job.inbox.putRun({
      id: job.runId,
      fold_watermark: {
        stage: Math.max(Number(prev?.stage || 0), stage),
        threshold: prev?.threshold ? Math.min(prev.threshold, threshold) : threshold,
        maxPreview: prev?.maxPreview ? Math.min(prev.maxPreview, maxPreview) : maxPreview,
        folded_entries: nextEntries,
        folded_keys: mergedKeys,
      },
    });
  } catch {}
}

function foldOversizedToolAndCallResults(messages, keepRecentGroups = 4, callByModelId = null, { threshold = 1200, maxPreview = 520, forceAll = false, preservedEntries = null } = {}) {
  const units = segmentTranscriptUnits(messages);
  const activeKeys = new Set();
  const toolGroupIndices = [];
  const callFactIndices = [];
  for (let u = 0; u < units.length; u++) {
    const key = transcriptUnitKey(units[u]);
    if (key) activeKeys.add(key);
    if (units[u].kind === 'tool_group') toolGroupIndices.push(u);
    else if (units[u].messages[0]?.runtime_fact && units[u].messages[0]?.content?.[0]?.text?.startsWith('{"type":"call_result"')) {
      callFactIndices.push(u);
    }
  }
  const protectedGroups = keepRecentGroups > 0 ? new Set(toolGroupIndices.slice(-keepRecentGroups)) : new Set();
  const protectedCallFacts = keepRecentGroups > 0 ? new Set(callFactIndices.slice(-keepRecentGroups)) : new Set();
  let foldedAny = false;
  const foldedKeys = [];
  const next = [];
  for (let u = 0; u < units.length; u++) {
    const unit = units[u];
    const key = transcriptUnitKey(unit);
    const unitCfg = key && preservedEntries?.get?.(key) ? preservedEntries.get(key) : null;
    const effThreshold = unitCfg ? unitCfg.threshold : threshold;
    const effMaxPreview = unitCfg ? unitCfg.maxPreview : maxPreview;
    if (unit.kind === 'tool_group' && !protectedGroups.has(u)) {
      let unitFolded = false;
      for (const msg of unit.messages) {
        if (msg?.role === 'toolResult') {
          const folded = foldToolResultMessage(msg, callByModelId, { threshold: effThreshold, maxPreview: effMaxPreview, force: forceAll });
          if (folded) {
            foldedAny = true;
            unitFolded = true;
            next.push(folded);
            continue;
          }
        }
        next.push(msg);
      }
      if (unitFolded && key) foldedKeys.push(key);
      continue;
    }
    if (unit.kind === 'orphan_tool_result') {
      const folded = foldToolResultMessage(unit.messages[0], callByModelId, { threshold: effThreshold, maxPreview: effMaxPreview, force: forceAll });
      if (folded) {
        foldedAny = true;
        if (key) foldedKeys.push(key);
        next.push(folded);
        continue;
      }
    }
    if (!protectedCallFacts.has(u) && unit.messages[0]?.runtime_fact) {
      const compacted = foldOversizedCallResultFact(unit.messages[0]);
      if (compacted) {
        foldedAny = true;
        if (key) foldedKeys.push(key);
        next.push(compacted);
        continue;
      }
    }
    next.push(...unit.messages);
  }
  return { messages: next, foldedAny, foldedKeys, activeKeys };
}

function buildPrunedLedgerEntry(unit, callByModelId = null) {
  if (unit.kind === 'tool_group') {
    const resultsByCallId = new Map(unit.messages.filter(m => m.role === 'toolResult').map(m => [m.toolCallId, m]));
    const calls = (unit.messages[0]?.content || [])
      .filter(part => part?.type === 'toolCall')
      .map(part => {
        const resMsg = resultsByCallId.get(part.id) || null;
        const callRec = callByModelId?.get?.(part.id) || null;
        const raw = resMsg?.content?.[0]?.text || '';
        const { target, version } = extractToolTargetAndVersion(resMsg, callRec);
        return {
          tool: part.name,
          ...(callRec?.id ? { call_id: callRec.id } : {}),
          status: resMsg ? (resMsg.isError ? 'error' : 'ok') : (callRec?.state || 'pending'),
          ...(target ? { target } : {}),
          ...(version != null ? { version } : {}),
          ...(raw ? { preview: raw.slice(0, 140) } : {}),
        };
      });
    return { kind: 'tool_group', calls };
  }
  if (unit.kind === 'assistant_text') {
    const txt = (unit.messages[0]?.content || [])
      .filter(part => part?.type === 'text' && typeof part.text === 'string')
      .map(part => part.text)
      .join(' ')
      .trim();
    if (!txt) return null;
    return { kind: 'assistant_note', preview: txt.slice(0, 180) };
  }
  return null;
}

function buildContinuationState(job, compactedUnits, retainedCallIds) {
  const allCalls = job?.inbox?.calls?.(job.runId) || [];
  const sentMessages = [];
  const dispatchedWork = [];
  const recentDone = [];
  const openCalls = [];
  for (const call of allCalls) {
    const entry = {
      call_id: call.id,
      tool: call.tool,
      state: call.state,
      ...(call.result?.target ? { target: call.result.target } : {}),
      ...(call.result?.execution_ref ? { execution_ref: call.result.execution_ref } : {}),
      ...(call.result?.message?.id ? { message_id: call.result.message.id, sequence: call.result.message.sequence } : {}),
      ...(call.args?.ref ? { ref: call.args.ref } : {}),
      ...(call.args?.path ? { path: call.args.path } : {}),
    };
    if (call.tool === 'send' && call.result?.message?.id) sentMessages.push(entry);
    else if (['open_session', 'send_input', 'stop_session', 'update_task'].includes(call.tool)) dispatchedWork.push(entry);
    if (['prepared', 'submitting', 'submitted'].includes(call.state)) openCalls.push(entry);
    else recentDone.push(entry);
  }
  const hasOpenWaits = Boolean(job?.inbox?.hasOpenWaits?.(job.runId));
  return {
    type: 'context_continuation_state',
    run_id: job?.runId || null,
    retained_recent_call_ids: [...retainedCallIds].slice(-12),
    sent_messages: sentMessages.slice(-8),
    dispatched_work: dispatchedWork.slice(-8),
    recent_completed_actions: recentDone.slice(-12),
    pending_operations: openCalls.slice(-8),
    has_open_waits: hasOpenWaits,
    summarized_unit_count: compactedUnits.length,
    guidance: '早先工作步骤已压缩至续做状态；请先依据 sent_messages、dispatched_work、recent_completed_actions 和最近保留的工具调用继续下一步，不要重复重读未变化对象或重复发同义消息。完整结果可用 read({ref:{kind:"call",id}}) 回查。',
  };
}

function extractPriorLedgerEntries(msg) {
  const raw = msg?.content?.[0]?.text;
  if (typeof raw !== 'string' || !raw.startsWith('{"type":"pruned_turn_ledger"')) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.summarized_turns) ? parsed.summarized_turns : null;
  } catch {
    return null;
  }
}

function collectRetainedCallResultIds(messages) {
  const ids = new Set();
  for (const msg of messages || []) {
    if (!msg?.runtime_fact) continue;
    const raw = msg.content?.[0]?.text;
    if (typeof raw !== 'string' || !raw.startsWith('{"type":"call_result"')) continue;
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.call_id) ids.add(parsed.call_id);
    } catch {}
  }
  return ids;
}

function isRedundantCallReceiptStub(msg, coveredCallIds) {
  if (!coveredCallIds?.size || !msg || msg.role !== 'user' || !Array.isArray(msg.origin_event_ids) || !msg.origin_event_ids.length) return false;
  const raw = msg.content?.[0]?.text;
  if (typeof raw !== 'string' || !raw.startsWith('{"type":"current_event"')) return false;
  try {
    const parsed = JSON.parse(raw);
    const ev = parsed?.event;
    return Boolean(ev?.type === 'call.receipt' && ev?.see_fact === 'call_result' && ev?.call_id && coveredCallIds.has(ev.call_id));
  } catch {
    return false;
  }
}

export function pruneOversizedTranscript(job, transcript, tail, stageOrKeep = 0, callByModelId = null) {
  // Progressive action-preserving pruning stages (0 -> 1 -> 2 -> 3 -> 4):
  // 0: Deduplicate superseded grouped runtime_fact snapshots only.
  // 1: Fold oversized older toolResult & call_result facts while keeping the last 4 atomic tool groups intact (and stripping bloated details).
  // 2: Fold oversized older toolResult & call_result facts while keeping the last 2 atomic tool groups intact.
  // 3: Summarize older narrative/tool units into a structured ledger while STILL preserving essential facts, unfinished ops,
  //    the latest 2 complete assistant/tool groups, and the most recent send/dispatch receipt group.
  // 4: Emergency tight compaction of retained recent groups + structured continuation_state record so recent actions stay paired & visible.
  const stage = typeof stageOrKeep === 'number' ? stageOrKeep : 0;
  const tokensBefore = contextTokens([...transcript, ...tail]);

  const finish = (result, stageUsed, reason, retainedCallIds = [], continuationState = null) => {
    const tokensAfter = contextTokens(result.privateTurn);
    return {
      ...result,
      pruneMeta: {
        stage: stageUsed,
        reason,
        tokens_before: tokensBefore,
        tokens_after: tokensAfter,
        retained_call_ids: retainedCallIds.slice(-12),
        continuation_saved: Boolean(continuationState),
      },
      ...(continuationState ? { continuationState } : {}),
    };
  };

  if (stage <= 0) {
    const deduped = deduplicateGroupedFacts(transcript, tail);
    if (deduped.removed > 0) {
      return finish(
        { transcript: deduped.messages, compactedPrefix: deduped.messages, privateTurn: [...deduped.messages, ...tail], collapsedAll: false, nextStage: 1 },
        0, 'deduplicate_grouped_facts',
      );
    }
  }

  const base = deduplicateGroupedFacts(transcript, tail).messages;
  const preservedEntries = readWatermarkEntries(job?.inbox?.run?.(job.runId)?.fold_watermark);

  if (stage <= 1) {
    const folded = foldOversizedToolAndCallResults(base, 4, callByModelId, { threshold: 1200, maxPreview: 520, preservedEntries });
    if (folded.foldedAny || base.length < transcript.length) {
      persistFoldWatermark(job, 1, folded.foldedKeys, { threshold: 1200, maxPreview: 520 }, folded.activeKeys);
      return finish(
        { transcript: folded.messages, compactedPrefix: folded.messages, privateTurn: [...folded.messages, ...tail], collapsedAll: false, nextStage: 2 },
        1, 'fold_older_tools_keep_4',
      );
    }
  }

  if (stage <= 2) {
    const folded2 = foldOversizedToolAndCallResults(base, 2, callByModelId, { threshold: 800, maxPreview: 360, preservedEntries });
    if (folded2.foldedAny) {
      persistFoldWatermark(job, 2, folded2.foldedKeys, { threshold: 800, maxPreview: 360 }, folded2.activeKeys);
      return finish(
        { transcript: folded2.messages, compactedPrefix: folded2.messages, privateTurn: [...folded2.messages, ...tail], collapsedAll: false, nextStage: 3 },
        2, 'fold_older_tools_keep_2',
      );
    }
  }

  const foldedBase = foldOversizedToolAndCallResults(base, 2, callByModelId, { threshold: 800, maxPreview: 360, preservedEntries }).messages;
  const units = segmentTranscriptUnits(foldedBase);
  const actionIndices = [];
  let lastActionReceiptIdx = -1;
  for (let u = 0; u < units.length; u++) {
    if (units[u].kind === 'tool_group' || units[u].kind === 'assistant_text') {
      actionIndices.push(u);
      if (units[u].toolNames?.some(name => ACTION_RECEIPT_TOOLS.has(name))) {
        lastActionReceiptIdx = u;
      }
    }
  }

  if (stage <= 3) {
    const keepActionUnits = new Set(actionIndices.slice(-2));
    if (lastActionReceiptIdx >= 0) keepActionUnits.add(lastActionReceiptIdx);
    const coveredCallIds = collectRetainedCallResultIds(foldedBase);
    const retainedMessages = [];
    const priorLedgerEntries = [];
    const summarizedLedger = [];
    const retainedCallIds = [];
    for (let u = 0; u < units.length; u++) {
      const unit = units[u];
      const priorLedger = unit.kind === 'other' && unit.messages.length === 1
        ? extractPriorLedgerEntries(unit.messages[0])
        : null;
      if (priorLedger) {
        priorLedgerEntries.push(...priorLedger);
        continue;
      }
      if (unit.kind === 'essential' && unit.messages.length === 1 && isRedundantCallReceiptStub(unit.messages[0], coveredCallIds)) {
        continue;
      }
      const keep = unit.kind === 'essential' || unit.unfinished || keepActionUnits.has(u);
      if (keep) {
        retainedMessages.push(...unit.messages);
        if (unit.callIds?.length) retainedCallIds.push(...unit.callIds);
      } else {
        const entry = buildPrunedLedgerEntry(unit, callByModelId);
        if (entry) summarizedLedger.push(entry);
      }
    }
    const mergedLedger = [...priorLedgerEntries, ...summarizedLedger];
    const ledgerNotice = mergedLedger.length
      ? [textMessage({ type: 'pruned_turn_ledger', summarized_turns: mergedLedger.slice(-24) })]
      : [];
    const compactedPrefix = [...ledgerNotice, ...retainedMessages];
    const privateTurn = [...compactedPrefix, ...tail];
    if (summarizedLedger.length > 0 || retainedMessages.length < foldedBase.length) {
      return finish(
        { transcript: retainedMessages, compactedPrefix, privateTurn, collapsedAll: false, nextStage: 4 },
        3, 'summarize_older_keep_recent_actions', retainedCallIds,
      );
    }
  }

  // Stage 4: Tightest emergency compaction — shrink even the last retained group's payloads while preserving atomic pairing & continuation state.
  const tightUnits = segmentTranscriptUnits(
    foldOversizedToolAndCallResults(base, 0, callByModelId, { threshold: 240, maxPreview: 180, forceAll: true }).messages,
  );
  const tightActionIndices = [];
  for (let u = 0; u < tightUnits.length; u++) {
    if (tightUnits[u].kind === 'tool_group' || tightUnits[u].kind === 'assistant_text') tightActionIndices.push(u);
  }
  const keepLastUnit = new Set(tightActionIndices.slice(-1));
  const coveredTightCallIds = collectRetainedCallResultIds(base);
  const emergencyMessages = [];
  const droppedUnits = [];
  const retainedCallIds = [];
  for (let u = 0; u < tightUnits.length; u++) {
    const unit = tightUnits[u];
    if (unit.kind === 'other' && unit.messages.length === 1 && extractPriorLedgerEntries(unit.messages[0])) {
      droppedUnits.push(unit);
      continue;
    }
    if (unit.kind === 'essential' && unit.messages.length === 1 && isRedundantCallReceiptStub(unit.messages[0], coveredTightCallIds)) {
      droppedUnits.push(unit);
      continue;
    }
    if (unit.kind === 'essential' || unit.unfinished || keepLastUnit.has(u)) {
      emergencyMessages.push(...unit.messages);
      if (unit.callIds?.length) retainedCallIds.push(...unit.callIds);
    } else {
      droppedUnits.push(unit);
    }
  }
  const continuationState = buildContinuationState(job, droppedUnits, retainedCallIds);
  const compactedPrefix = [
    textMessage(continuationState),
    ...emergencyMessages,
  ];
  const privateTurn = [
    ...compactedPrefix,
    ...tail,
  ];
  return finish(
    { transcript: emergencyMessages, compactedPrefix, privateTurn, collapsedAll: true, nextStage: 5 },
    4, 'emergency_continuation_compact', retainedCallIds, continuationState,
  );
}

function extractCompressedRoomMemory(answer, previousSummary) {
  if (answer?.stopReason !== 'stop') return null;
  const raw = (answer.content || [])
    .filter(part => part.type === 'text')
    .map(part => part.text)
    .join('\n')
    .trim();
  if (!raw) return null;
  const applied = applyLivingMemoryResponse(raw, previousSummary, {
    maxChars: MAX_LIVING_MEMORY_CHARS,
    opsField: 'ops',
    fallbackTextField: 'room_memory',
  });
  if (!applied) return null;
  return { text: applied.empty ? '' : (applied.text || ''), empty: Boolean(applied.empty) };
}

const DEDUP_ALERT_EVENT_TYPES = new Set(['task.alert', 'session.alert', 'task.audit', 'task.escalation']);

function compactTailAlerts(tail) {
  if (!Array.isArray(tail) || !tail.length) return tail;
  const parsedAlerts = new Array(tail.length).fill(null);
  const lastIndexByKey = new Map();
  let changed = false;

  for (let i = 0; i < tail.length; i++) {
    const msg = tail[i];
    const text = msg?.role === 'user' && Array.isArray(msg.content) ? msg.content[0]?.text : null;
    if (typeof text !== 'string' || !text.startsWith('{"type":"current_event"')) continue;
    let parsed;
    try { parsed = JSON.parse(text); } catch { continue; }
    const ev = parsed?.event;
    if (!ev || !DEDUP_ALERT_EVENT_TYPES.has(ev.type)) continue;
    if (Array.isArray(ev.session_ids)) {
      ev.session_count = ev.session_ids.length;
      delete ev.session_ids;
      changed = true;
    }
    const key = `${ev.type}:${ev.task_id || ''}:${ev.target_session_id || ev.session_id || ''}`;
    if (lastIndexByKey.has(key)) changed = true;
    lastIndexByKey.set(key, i);
    parsedAlerts[i] = { key, parsed };
  }
  if (!changed) return tail;

  const mergedOriginIdsByWinner = new Map();
  const droppedCountByWinner = new Map();
  for (let i = 0; i < tail.length; i++) {
    const info = parsedAlerts[i];
    if (!info) continue;
    const winner = lastIndexByKey.get(info.key);
    if (winner === i) continue;
    const ids = mergedOriginIdsByWinner.get(winner) || [];
    if (Array.isArray(tail[i].origin_event_ids)) ids.push(...tail[i].origin_event_ids);
    mergedOriginIdsByWinner.set(winner, ids);
    droppedCountByWinner.set(winner, (droppedCountByWinner.get(winner) || 0) + 1);
  }

  const result = [];
  for (let i = 0; i < tail.length; i++) {
    const info = parsedAlerts[i];
    if (!info) {
      result.push(tail[i]);
      continue;
    }
    if (lastIndexByKey.get(info.key) !== i) continue;
    const dropped = droppedCountByWinner.get(i) || 0;
    if (dropped > 0) info.parsed.superseded_duplicate_alerts = dropped;
    const extraOriginIds = mergedOriginIdsByWinner.get(i) || [];
    const originIds = extraOriginIds.length
      ? [...new Set([...extraOriginIds, ...(tail[i].origin_event_ids || [])])]
      : tail[i].origin_event_ids;
    result.push({
      ...tail[i],
      ...(originIds ? { origin_event_ids: originIds } : {}),
      content: [{ type: 'text', text: JSON.stringify(info.parsed) }],
    });
  }
  return result;
}

// Only public Room messages and the previous public summary enter compression.
// Long-term user rules (selected_material_revisions) are preserved and never stripped first.
export async function fitRoomHistory(job, compress, system, transcript, tail, budget, boundary, calibrationRatio = 1, userName, callByModelId = null) {
  const effectiveBudget = Math.min(budget, SYNC_ROOM_HISTORY_CAP_TOKENS);
  const normalizedTail = compactTailAlerts(tail);
  const { publicRoom, history } = boundary;
  const room = publicRoom.room_id ?? job.conversation.space.id;
  const active = new Set(boundary.current.filter(e => e.type === 'message' && e.space?.id === room).map(e => e.id));
  const originals = history.map(event => ({
    ...roomChatMessage(event, userName),
    public_event_id: event.id,
  }));
  // Re-apply previously frozen fold watermark first so the historical prefix stays byte-stable across turns
  // (pure append without sliding-window Prompt Cache busting) until the active budget is crossed again.
  const initialFold = applyPersistedFoldWatermark(job, transcript, callByModelId);
  let currentTranscript = initialFold.messages;
  let privateTurn = [...currentTranscript, ...normalizedTail];
  let summary = publicRoom.summary;
  let start = 0;
  let pruneStage = 0;
  let lastPruneMeta = initialFold.foldedAny
    ? { stage: initialFold.watermark?.stage ?? 1, reason: 'cached_fold_watermark', retained_call_ids: [], continuation_saved: false }
    : null;
  let lastContinuationState = null;
  let compactedTranscriptPrefix = null;
  job.lastPruneMeta = null;
  job.lastCompactedTranscript = null;

  while (true) {
    while (start < history.length && history[start].sequence <= (summary?.sequence ?? 0)) start++;
    const suffix = originals.slice(start);
    const staticPrefixMessages = [];
    const dynamicPrivateTurn = [];
    for (const msg of privateTurn) {
      if (msg?.static_prefix_fact === true) staticPrefixMessages.push(msg);
      else dynamicPrivateTurn.push(msg);
    }
    const visiblePublicIds = new Set([
      ...suffix.map(message => message.public_event_id),
      ...dynamicPrivateTurn.filter(message => message.fork_public_event).map(message => message.public_event_id),
    ]);
    const coveredInputs = [...active].filter(id => !visiblePublicIds.has(id));
    const prefix = summary?.summary?.trim() ? [textMessage({
      type: 'derived_history',
      room,
      covered_through: summary.through,
      covered_through_sequence: summary.sequence ?? null,
      raw_history_handle: {
        read_room: { kind: 'room', id: room },
        search_events: { kind: 'event', scope: { kind: 'room', id: room } },
        note: `以上短期群摘要覆盖至 #${summary.sequence ?? '?'} 的历史对话；完整原始群历史永久留存数据库，如需核查任意原话、细节或早先决策，请直接用 read({ref:{kind:"room",id:"${room}"}}) 或 find({kind:"event",scope:{kind:"room",id:"${room}"},query:"..."}) 查阅原文。`,
      },
      text: summary.summary,
    }, summary.time)] : [];
    const coveredNotice = coveredInputs.length ? [{
      ...textMessage({ type: 'summarized_room_inputs', room,
        references: coveredInputs.map(id => ({ kind: 'event', id })) }),
      origin_event_ids: coveredInputs,
    }] : [];
    const fixed = [system, ...staticPrefixMessages, ...prefix, ...dynamicPrivateTurn, ...coveredNotice];
    if (contextTokens(fixed, calibrationRatio) + contextTokens(suffix, calibrationRatio) <= effectiveBudget) {
      publicRoom.usedSummary = summary ?? null;
      job.lastPruneMeta = lastPruneMeta;
      job.lastCompactedTranscript = compactedTranscriptPrefix;
      return [system, ...staticPrefixMessages, ...prefix, ...suffix, ...dynamicPrivateTurn, ...coveredNotice];
    }

    const suffixTokens = contextTokens(suffix, calibrationRatio);
    // 0a) First, if superseded grouped runtime_fact snapshots exist inside currentTranscript, deduplicate them before triggering any LLM compression.
    if (currentTranscript.length && pruneStage === 0) {
      const tokensBefore = contextTokens([...currentTranscript, ...normalizedTail], calibrationRatio);
      const deduped = deduplicateGroupedFacts(currentTranscript, normalizedTail);
      if (deduped.removed > 0) {
        currentTranscript = deduped.messages;
        compactedTranscriptPrefix = deduped.messages;
        privateTurn = [...currentTranscript, ...normalizedTail];
        lastPruneMeta = {
          stage: 0,
          reason: 'deduplicate_grouped_facts',
          tokens_before: tokensBefore,
          tokens_after: contextTokens(privateTurn, calibrationRatio),
          retained_call_ids: [],
          continuation_saved: false,
        };
        pruneStage = 1;
        continue;
      }
      pruneStage = 1;
    }

    // 0b) If overflow is driven by oversized tool outputs in the active transcript while only a tiny live room tail remains,
    // prune the oversized tool transcript first instead of wiping the fresh room tail.
    if (currentTranscript.length && pruneStage <= 4 && (suffix.length <= 15 || suffixTokens <= 12_000) &&
        contextTokens(currentTranscript, calibrationRatio) > suffixTokens) {
      const pruned = pruneOversizedTranscript(job, currentTranscript, normalizedTail, pruneStage, callByModelId);
      pruneStage = pruned.nextStage;
      lastPruneMeta = pruned.pruneMeta || lastPruneMeta;
      if (pruned.continuationState) lastContinuationState = pruned.continuationState;
      compactedTranscriptPrefix = pruned.compactedPrefix ?? pruned.transcript;
      currentTranscript = pruned.collapsedAll ? [] : pruned.transcript;
      privateTurn = pruned.privateTurn;
      continue;
    }

    // 1) Compress older public Room history in a large ~50% hysteresis chunk via incremental patch ops.
    const fixedTokens = contextTokens(fixed, calibrationRatio);
    const keep = Math.min(Math.floor(effectiveBudget * 0.45), Math.max(0, effectiveBudget - fixedTokens - 1024));
    let remaining = suffixTokens;
    const summarySystem = { role: 'system', timestamp: Date.now(), content: PUBLIC_SUMMARY_PROMPT };
    const formattedPrevious = formatLivingMemoryForPrompt(summary?.summary);
    const compressBaseTokens = contextTokens([summarySystem, textMessage({ previous: formattedPrevious, history: [] })], calibrationRatio) + 128;
    const compressAvailable = Math.max(512, budget - compressBaseTokens);
    const chunkCap = Math.min(Math.floor(effectiveBudget * 0.55), compressAvailable);
    const chunk = [];
    let used = 0;
    for (let i = start; i < history.length && remaining > keep; i++) {
      const formatted = formatRoomMessage(history[i], userName || '用户', { includeDetails: true });
      const cost = contextTokens([textMessage(formatted)], calibrationRatio);
      if (used + cost > compressAvailable && chunk.length === 0) break;
      if (chunk.length && used + cost > chunkCap) break;
      chunk.push(formatted);
      used += cost;
      remaining -= contextTokens([originals[i]], calibrationRatio);
    }

    if (chunk.length) {
      const answer = await compress([
        summarySystem,
        textMessage({ previous: formattedPrevious, history: chunk }),
      ]);
      job.check();
      const extracted = extractCompressedRoomMemory(answer, summary?.summary);
      if (!extracted) {
        const detail = answer?.errorMessage || (answer?.stopReason && answer.stopReason !== 'stop' ? `stopReason=${answer.stopReason}` : '');
        throw runtimeFailure('room_summary_incomplete', detail ? `Public Room compression did not return a complete summary (${detail})` : 'Public Room compression did not return a complete summary', 409);
      }
      const content = extracted.text;
      const last = history[start + chunk.length - 1];
      const published = publicRoom.save(summary, last.id, content);
      summary = published && published.sequence <= publicRoom.end ? published :
        { through: last.id, sequence: last.sequence, summary: content, time: Date.now() };
      publicRoom.onSummaryUpdated?.(summary);
      continue;
    }

    // 1b) If the next single public message alone exceeds compressAvailable, split it into bounded sequential segments so compression never overflows the model window.
    if (start < history.length && remaining > keep) {
      const targetEvent = history[start];
      const prevSummary = summary;
      let runningSummary = summary?.summary;
      const partBudget = Math.max(256, Math.min(Math.floor(budget * 0.45), compressAvailable));
      const parts = splitOversizedCompressionRecord(roomMessageInput(targetEvent), partBudget, calibrationRatio);
      for (const part of parts) {
        const answer = await compress([
          summarySystem,
          textMessage({ previous: formatLivingMemoryForPrompt(runningSummary), history: [part] }),
        ]);
        job.check();
        const extracted = extractCompressedRoomMemory(answer, runningSummary);
        if (!extracted) {
          const detail = answer?.errorMessage || (answer?.stopReason && answer.stopReason !== 'stop' ? `stopReason=${answer.stopReason}` : '');
          throw runtimeFailure('room_summary_incomplete', detail ? `Public Room compression did not return a complete summary (${detail})` : 'Public Room compression did not return a complete summary', 409);
        }
        runningSummary = extracted.text;
      }
      const published = publicRoom.save(prevSummary, targetEvent.id, runningSummary);
      summary = published && published.sequence <= publicRoom.end ? published :
        { through: targetEvent.id, sequence: targetEvent.sequence, summary: runningSummary, time: Date.now() };
      publicRoom.onSummaryUpdated?.(summary);
      continue;
    }

    // 2) Only if public history is fully compacted and the active turn's own transcript still exceeds the physical ceiling,
    // progressively prune older oversized tool outputs / call results while keeping recent action groups paired.
    if (currentTranscript.length && pruneStage <= 4) {
      const pruned = pruneOversizedTranscript(job, currentTranscript, normalizedTail, pruneStage, callByModelId);
      pruneStage = pruned.nextStage;
      lastPruneMeta = pruned.pruneMeta || lastPruneMeta;
      if (pruned.continuationState) lastContinuationState = pruned.continuationState;
      compactedTranscriptPrefix = pruned.compactedPrefix ?? pruned.transcript;
      currentTranscript = pruned.collapsedAll ? [] : pruned.transcript;
      privateTurn = pruned.privateTurn;
      continue;
    }

    // 3) Safety valve: if the soft sync cap (SYNC_ROOM_HISTORY_CAP_TOKENS) is smaller than the model's real input window
    // and we have already compacted history and pruned the transcript, allow fitting within the true physical budget.
    if (effectiveBudget < budget && contextTokens(fixed, calibrationRatio) + contextTokens(suffix, calibrationRatio) <= budget) {
      publicRoom.usedSummary = summary ?? null;
      job.lastPruneMeta = lastPruneMeta;
      job.lastCompactedTranscript = compactedTranscriptPrefix;
      return [system, ...staticPrefixMessages, ...prefix, ...suffix, ...dynamicPrivateTurn, ...coveredNotice];
    }

    job.lastPruneMeta = lastPruneMeta;
    if (lastContinuationState && job?.inbox?.putRun && job?.runId) {
      try {
        job.inbox.putRun({ id: job.runId, continuation_state: lastContinuationState });
      } catch {}
    }
    throw runtimeFailure(
      'context_limit',
      '当前关键工作依据与对话历史超出模型物理上下文上限，已保存续做状态并暂停当前动作，避免空白重试。',
      413,
      { ...(lastPruneMeta ? { prune_meta: lastPruneMeta } : {}), ...(lastContinuationState ? { continuation_state: lastContinuationState } : {}) },
    );
  }
}
