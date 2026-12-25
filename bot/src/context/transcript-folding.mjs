import { runtimeFactSignature } from './prompt-context.mjs';
import { collapseDeltaGroupsInTranscript, deltaGroupKey } from './prompt-state-delta.mjs';
import { parseFactPayload } from './prompt-facts.mjs';

export function supersededGroupedFactChars(transcript, tail) {
  const tailGroups = new Set();
  for (const msg of tail || []) {
    if (!msg?.runtime_fact) continue;
    const sig = runtimeFactSignature(msg.content?.[0]?.text);
    if (sig.group) tailGroups.add(sig.group);
  }
  const lastIndexByGroup = new Map();
  const countByDeltaGroup = new Map();
  for (let i = 0; i < transcript.length; i++) {
    const msg = transcript[i];
    if (!msg?.runtime_fact) continue;
    const parsed = parseFactPayload(msg);
    const dGroup = deltaGroupKey(parsed);
    if (dGroup) countByDeltaGroup.set(dGroup, (countByDeltaGroup.get(dGroup) || 0) + 1);
    const sig = runtimeFactSignature(msg.content?.[0]?.text);
    if (sig.group) lastIndexByGroup.set(sig.group, i);
  }
  let chars = 0;
  for (let i = 0; i < transcript.length; i++) {
    const msg = transcript[i];
    if (!msg?.runtime_fact || msg.static_prefix_fact || msg.origin_event_ids?.length) continue;
    const text = msg.content?.[0]?.text || '';
    const parsed = parseFactPayload(msg);
    const dGroup = deltaGroupKey(parsed);
    if (dGroup) {
      if (countByDeltaGroup.get(dGroup) > 1 && lastIndexByGroup.get(dGroup) !== i) chars += text.length;
      continue;
    }
    const sig = runtimeFactSignature(text);
    if (sig.group && (tailGroups.has(sig.group) || lastIndexByGroup.get(sig.group) !== i)) {
      chars += text.length;
    }
  }
  return chars;
}

export function deduplicateGroupedFacts(transcript, tail) {
  const collapsed = collapseDeltaGroupsInTranscript(transcript, tail);
  const working = collapsed.messages;
  const tailGroups = new Set();
  for (const msg of tail || []) {
    if (!msg?.runtime_fact) continue;
    const sig = runtimeFactSignature(msg.content?.[0]?.text);
    if (sig.group) tailGroups.add(sig.group);
  }
  const lastIndexByGroup = new Map();
  for (let i = 0; i < working.length; i++) {
    const msg = working[i];
    if (!msg?.runtime_fact) continue;
    const sig = runtimeFactSignature(msg.content?.[0]?.text);
    if (sig.group) lastIndexByGroup.set(sig.group, i);
  }
  let removed = collapsed.removed;
  const deduped = [];
  for (let i = 0; i < working.length; i++) {
    const msg = working[i];
    if (msg?.runtime_fact && !msg.static_prefix_fact && !msg.origin_event_ids?.length) {
      const parsed = parseFactPayload(msg);
      if (deltaGroupKey(parsed)) {
        deduped.push(msg);
        continue;
      }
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

export function foldOversizedCallResultFact(msg) {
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

export function extractToolTargetAndVersion(msg, callRec, parsedRaw = null) {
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
        ? '完整读取结果已留存，排障如需回读可调 summon_read({ref:{kind:"call",id:call_id}}) 或按 read_args 重读。'
        : '排障如需回读可按 read_args 重新调用 read。',
    } : {}),
  });
}

export function foldToolResultMessage(msg, callByModelId = null, { threshold = 1200, maxPreview = 520, force = false } = {}) {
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
