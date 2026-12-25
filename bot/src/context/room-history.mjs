import { LIVING_ROOM_MEMORY_RULES, LIVING_MEMORY_PATCH_SPEC, formatLivingMemoryForPrompt,
  applyLivingMemoryResponse, MAX_LIVING_MEMORY_CHARS } from './living-memory.mjs';
import { contextTokens, textMessage, roomChatMessage, formatRoomMessage, roomMessageInput } from './projection.mjs';
import { applyPersistedFoldWatermark } from './transcript-watermark.mjs';
import { runtimeFailure } from '../storage/runtime-records.mjs';
import { deduplicateGroupedFacts } from './transcript-folding.mjs';
import { pruneOversizedTranscript } from './transcript-pruning.mjs';
import { isEphemeralRoomMetaMessage, parseJsonFactType } from './transcript-units.mjs';

export { supersededGroupedFactChars, compactResumedTranscript } from './transcript-folding.mjs';
export { applyPersistedFoldWatermark } from './transcript-watermark.mjs';
export { pruneOversizedTranscript } from './transcript-pruning.mjs';

export { LIVING_ROOM_MEMORY_RULES } from './living-memory.mjs';

export const SYNC_ROOM_HISTORY_CAP_TOKENS = 250_000;
const COMPACTION_HYSTERESIS_RATIO = 0.60;
const MIN_POST_COMPACT_RUNWAY_RATIO = 0.72;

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

function beginHistoryWindow({ job, transcript, tail, budget, boundary, userName, callByModelId }) {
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
  return { effectiveBudget, normalizedTail, publicRoom, history, room, active, originals, currentTranscript,
  privateTurn, summary, start, pruneStage, lastPruneMeta, lastContinuationState, compactedTranscriptPrefix };
}

function composeHistoryWindow({ system, room, active, originals, privateTurn, summary, start }) {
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
      note: `以上短期群摘要覆盖至 #${summary.sequence ?? '?'} 的历史对话；完整原始群历史永久留存数据库，如需核查任意原话、细节或早先决策，请直接用 summon_read({ref:{kind:"room",id:"${room}"}}) 或 summon_find({kind:"event",scope:{kind:"room",id:"${room}"},query:"..."}) 查阅原文。`,
    },
    text: summary.summary,
  }, summary.time)] : [];
  const coveredNotice = coveredInputs.length ? [{
    ...textMessage({ type: 'summarized_room_inputs', room,
      references: coveredInputs.map(id => ({ kind: 'event', id })) }),
    origin_event_ids: coveredInputs,
  }] : [];
  const fixed = [system, ...staticPrefixMessages, ...prefix, ...dynamicPrivateTurn, ...coveredNotice];
  return { suffix, staticPrefixMessages, dynamicPrivateTurn, prefix, coveredNotice, fixed };
}

function planCompressionChunk({ budget, calibrationRatio, userName, effectiveBudget, targetBudget, history, originals, summary, start, fixed, suffixTokens }) {
  // 1) Compress older public Room history in a large hysteresis chunk via incremental patch ops so one compaction
  // leaves >= 35-40% append-only runway before the next ceiling hit.
  const fixedTokens = contextTokens(fixed, calibrationRatio);
  const goalBudget = Math.min(effectiveBudget, targetBudget || effectiveBudget);
  const keep = Math.min(Math.floor(effectiveBudget * 0.35), Math.max(0, goalBudget - fixedTokens - 1024));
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
  return { keep, remaining, summarySystem, formattedPrevious, compressAvailable, chunk };
}

async function compressHistoryChunk({ job, compress, publicRoom, history, summary, start, summarySystem, formattedPrevious, chunk }) {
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
  return summary;
}

async function compressOversizedEvent({ job, compress, budget, calibrationRatio, publicRoom, history, summary, start, summarySystem,
  compressAvailable }) {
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
  return summary;
}

function rejectOversizedHistory(job, lastPruneMeta, lastContinuationState) {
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

function pruneSupersededFacts(calibrationRatio, normalizedTail, currentTranscript, pruneStage) {
  // 0a) First, if superseded grouped runtime_fact snapshots exist inside currentTranscript, deduplicate them before triggering any LLM compression.
  if (currentTranscript.length && pruneStage === 0) {
    const tokensBefore = contextTokens([...currentTranscript, ...normalizedTail], calibrationRatio);
    const deduped = deduplicateGroupedFacts(currentTranscript, normalizedTail);
    if (deduped.removed > 0) {
      currentTranscript = deduped.messages;
      const compactedTranscriptPrefix = deduped.messages;
      const privateTurn = [...currentTranscript, ...normalizedTail];
      const lastPruneMeta = {
        stage: 0,
        reason: 'deduplicate_grouped_facts',
        tokens_before: tokensBefore,
        tokens_after: contextTokens(privateTurn, calibrationRatio),
        retained_call_ids: [],
        continuation_saved: false,
      };
      pruneStage = 1;
      return { currentTranscript, compactedTranscriptPrefix, privateTurn, lastPruneMeta, pruneStage };
    }
    pruneStage = 1;
  }
  return { pruneStage };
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

function rolloverForkPublicEvents({ currentTranscript, normalizedTail, publicRoom, history, originals, summary, start, active, userName, calibrationRatio }) {
  if (!Array.isArray(currentTranscript) || !currentTranscript.length) return null;
  const canAdvance = Boolean(publicRoom?.locked && typeof publicRoom.advancePrefix === 'function');
  let maxForkSeq = 0;
  const seqByMsgIndex = new Map();
  for (let i = 0; i < currentTranscript.length; i++) {
    const msg = currentTranscript[i];
    if (!msg?.fork_public_event) continue;
    const seq = Number.isSafeInteger(msg.public_event_sequence)
      ? msg.public_event_sequence
      : (publicRoom?.sequenceOf?.(msg.public_event_id) ?? null);
    if (Number.isSafeInteger(seq)) {
      seqByMsgIndex.set(i, seq);
      if (seq > maxForkSeq) maxForkSeq = seq;
    }
  }
  // Never advance publicRoom.end past brand-new fork_public_event messages still sitting in normalizedTail.
  let minTailForkSeq = Infinity;
  for (const msg of normalizedTail || []) {
    if (!msg?.fork_public_event) continue;
    const seq = Number.isSafeInteger(msg.public_event_sequence)
      ? msg.public_event_sequence
      : (publicRoom?.sequenceOf?.(msg.public_event_id) ?? null);
    if (Number.isSafeInteger(seq) && seq < minTailForkSeq) minTailForkSeq = seq;
  }
  const safeRolloverEnd = Number.isFinite(minTailForkSeq) ? Math.min(maxForkSeq, minTailForkSeq - 1) : maxForkSeq;
  let nextHistory = history;
  let nextOriginals = originals;
  let nextSummary = summary;
  let nextStart = start;
  let effectiveEnd = publicRoom?.end ?? 0;

  if (canAdvance && safeRolloverEnd > effectiveEnd) {
    const advanced = publicRoom.advancePrefix(safeRolloverEnd, summary);
    if (advanced) {
      nextHistory = advanced.history;
      nextSummary = advanced.summary;
      effectiveEnd = advanced.end;
      nextOriginals = nextHistory.map(event => ({
        ...roomChatMessage(event, userName),
        public_event_id: event.id,
      }));
      nextStart = 0;
    }
  }

  // Keep only the single newest incoming_message_details from currentTranscript; older details and stale room_meta
  // are archived (full original messages + details remain permanently in the room DB and enter World A compression).
  let lastIncomingDetailsIdx = -1;
  for (let i = currentTranscript.length - 1; i >= 0; i--) {
    if (parseJsonFactType(currentTranscript[i]) === 'incoming_message_details') {
      lastIncomingDetailsIdx = i;
      break;
    }
  }

  const retained = [];
  const droppedOriginIds = new Set();
  let removedCount = 0;
  for (let i = 0; i < currentTranscript.length; i++) {
    const msg = currentTranscript[i];
    if (msg?.fork_public_event) {
      const seq = seqByMsgIndex.get(i);
      if (Number.isSafeInteger(seq) && seq <= effectiveEnd) {
        removedCount++;
        for (const id of msg.origin_event_ids || []) droppedOriginIds.add(id);
        continue;
      }
    }
    if (isEphemeralRoomMetaMessage(msg)) {
      const hasActiveOrigin = Array.isArray(msg.origin_event_ids) && msg.origin_event_ids.some(id => active.has(id));
      const keepLatestDetails = i === lastIncomingDetailsIdx && effectiveEnd > 0;
      if (!hasActiveOrigin && !keepLatestDetails) {
        removedCount++;
        for (const id of msg.origin_event_ids || []) droppedOriginIds.add(id);
        continue;
      }
    }
    retained.push(msg);
  }

  if (removedCount === 0 && nextEndUnchanged(effectiveEnd, publicRoom?.end ?? 0, nextHistory === history)) {
    return null;
  }

  if (droppedOriginIds.size && retained.length) {
    const targetIdx = retained.findIndex(m => m && m.static_prefix_fact !== true);
    const idx = targetIdx >= 0 ? targetIdx : 0;
    retained[idx] = {
      ...retained[idx],
      origin_event_ids: [...new Set([...(retained[idx].origin_event_ids || []), ...droppedOriginIds])],
    };
  }

  const tokensBefore = contextTokens([...currentTranscript, ...normalizedTail], calibrationRatio);
  const nextPrivateTurn = [...retained, ...normalizedTail];
  return {
    currentTranscript: retained,
    compactedTranscriptPrefix: retained,
    privateTurn: nextPrivateTurn,
    history: nextHistory,
    originals: nextOriginals,
    summary: nextSummary,
    start: nextStart,
    lastPruneMeta: {
      stage: 0,
      reason: 'rollover_public_prefix',
      tokens_before: tokensBefore,
      tokens_after: contextTokens(nextPrivateTurn, calibrationRatio),
      retained_call_ids: [],
      continuation_saved: false,
    },
  };
}

function nextEndUnchanged(effectiveEnd, prevEnd, sameHistory) {
  return effectiveEnd === prevEnd && sameHistory;
}

// Only public Room messages and the previous public summary enter compression.
// Long-term user rules (selected_material_revisions) are preserved and never stripped first.
export async function fitRoomHistory(job, compress, system, transcript, tail, budget, boundary, calibrationRatio = 1, userName, callByModelId = null) {
  let { effectiveBudget, normalizedTail, publicRoom, history, room, active, originals, currentTranscript,
    privateTurn, summary, start, pruneStage, lastPruneMeta, lastContinuationState, compactedTranscriptPrefix } = beginHistoryWindow({ job, transcript, tail, budget, boundary, userName, callByModelId });
  const hysteresisTarget = Math.floor(effectiveBudget * COMPACTION_HYSTERESIS_RATIO);
  const minRunwayCeiling = Math.floor(effectiveBudget * MIN_POST_COMPACT_RUNWAY_RATIO);
  let triggeredCompaction = false;
  let rolloverAttempted = false;
  let progressiveStage3Attempted = false;

  while (true) {
    while (start < history.length && history[start].sequence <= (summary?.sequence ?? 0)) start++;
    const { suffix, staticPrefixMessages, dynamicPrivateTurn, prefix, coveredNotice, fixed } = composeHistoryWindow({ system, room, active, originals, privateTurn, summary, start });
    const suffixTokens = contextTokens(suffix, calibrationRatio);
    const totalTokens = contextTokens(fixed, calibrationRatio) + suffixTokens;

    // Pure Append-Only fast path: never touch the historical prefix while still under the cap.
    if (!triggeredCompaction && totalTokens <= effectiveBudget) {
      publicRoom.usedSummary = summary ?? null;
      job.lastPruneMeta = lastPruneMeta;
      job.lastCompactedTranscript = compactedTranscriptPrefix;
      return [system, ...staticPrefixMessages, ...prefix, ...suffix, ...dynamicPrivateTurn, ...coveredNotice];
    }

    triggeredCompaction = true;

    // Hysteresis goal met: we carved out >= 40% fresh append-only runway — freeze & return!
    if (totalTokens <= hysteresisTarget) {
      publicRoom.usedSummary = summary ?? null;
      job.lastPruneMeta = lastPruneMeta;
      job.lastCompactedTranscript = compactedTranscriptPrefix;
      return [system, ...staticPrefixMessages, ...prefix, ...suffix, ...dynamicPrivateTurn, ...coveredNotice];
    }

    // 0a) Deduplicate superseded grouped runtime_fact snapshots before heavier compaction.
    const deduped = pruneSupersededFacts(calibrationRatio, normalizedTail, currentTranscript, pruneStage);
    pruneStage = deduped.pruneStage;
    if (deduped.privateTurn) {
      ({ currentTranscript, compactedTranscriptPrefix, privateTurn, lastPruneMeta } = deduped);
      continue;
    }

    // 0b) Checkpoint rollover: fold mid-run fork_public_event messages back into World A (advancing public_prefix_end)
    // and sweep stale room metadata so World A's incremental summarizer can cleanly compress long-lived waiting runs.
    if (!rolloverAttempted) {
      rolloverAttempted = true;
      const rolled = rolloverForkPublicEvents({
        currentTranscript, normalizedTail, publicRoom, history, originals, summary, start, active, userName, calibrationRatio,
      });
      if (rolled) {
        ({ currentTranscript, compactedTranscriptPrefix, privateTurn, history, originals, summary, start, lastPruneMeta } = rolled);
        continue;
      }
    }

    // 0c) If overflow is driven by oversized tool outputs in the active transcript while only a tiny live room tail remains,
    // gently fold older tool results (Stages 1..2) before compressing the fresh room tail.
    if (currentTranscript.length && pruneStage <= 2 && (suffix.length <= 15 || suffixTokens <= 12_000) &&
        contextTokens(currentTranscript, calibrationRatio) > suffixTokens) {
      const pruned = pruneOversizedTranscript(job, currentTranscript, normalizedTail, pruneStage, callByModelId, { maxStage: 2 });
      if (pruned) {
        pruneStage = pruned.nextStage;
        lastPruneMeta = pruned.pruneMeta || lastPruneMeta;
        if (pruned.continuationState) lastContinuationState = pruned.continuationState;
        compactedTranscriptPrefix = pruned.compactedPrefix ?? pruned.transcript;
        currentTranscript = pruned.collapsedAll ? [] : pruned.transcript;
        privateTurn = pruned.privateTurn;
        continue;
      }
      pruneStage = 3;
    }

    // 1) Before calling the compression LLM, adopt a newer persisted DB room summary at zero LLM cost
    //    (e.g. when a sticky cross-run summary hits budget and another Bot has already compressed further).
    if (typeof publicRoom.adoptStoredSummary === 'function') {
      const adopted = publicRoom.adoptStoredSummary(summary);
      if (adopted) {
        history = adopted.history;
        summary = adopted.summary;
        originals = history.map(event => ({
          ...roomChatMessage(event, userName),
          public_event_id: event.id,
        }));
        start = 0;
        continue;
      }
    }

    // 1b) Compress older public Room history in a large hysteresis chunk targeting ~60% total window usage.
    const { keep, remaining, summarySystem, formattedPrevious, compressAvailable, chunk } = planCompressionChunk({
      budget, calibrationRatio, userName, effectiveBudget, targetBudget: hysteresisTarget, history, originals, summary, start, fixed, suffixTokens,
    });

    if (chunk.length) {
      summary = await compressHistoryChunk({ job, compress, publicRoom, history, summary, start, summarySystem, formattedPrevious, chunk });
      continue;
    }

    // 1b) If the next single public message alone exceeds compressAvailable, split it into bounded sequential segments so compression never overflows the model window.
    if (start < history.length && remaining > keep) {
      summary = await compressOversizedEvent({ job, compress, budget, calibrationRatio, publicRoom, history, summary, start, summarySystem,
        compressAvailable });
      continue;
    }

    // 2a) Gentle tool folding (Stages 1..2) to achieve the hysteresis runway target when still above ~60%.
    if (currentTranscript.length && pruneStage <= 2) {
      const pruned = pruneOversizedTranscript(job, currentTranscript, normalizedTail, pruneStage, callByModelId, { maxStage: 2 });
      if (pruned) {
        pruneStage = pruned.nextStage;
        lastPruneMeta = pruned.pruneMeta || lastPruneMeta;
        if (pruned.continuationState) lastContinuationState = pruned.continuationState;
        compactedTranscriptPrefix = pruned.compactedPrefix ?? pruned.transcript;
        currentTranscript = pruned.collapsedAll ? [] : pruned.transcript;
        privateTurn = pruned.privateTurn;
        continue;
      }
      pruneStage = 3;
    }

    // Only stop early after gentle compaction (dedup + rollover + public summary + Stages 1..2)
    // when we carved out real append-only runway (<= 72% of effectiveBudget, >= ~70K headroom).
    // Stopping right under effectiveBudget (e.g. 215K/250K) causes 2-turn KV-cache thrashing loops.
    if (totalTokens <= minRunwayCeiling) {
      publicRoom.usedSummary = summary ?? null;
      job.lastPruneMeta = lastPruneMeta;
      job.lastCompactedTranscript = compactedTranscriptPrefix;
      return [system, ...staticPrefixMessages, ...prefix, ...suffix, ...dynamicPrivateTurn, ...coveredNotice];
    }

    // 2a-bis) High-water runway recovery: whenever above minRunwayCeiling (whether <= or > effectiveBudget),
    // progressively fold ONLY the oldest Stage 3 narrative/tool units down to hysteresisTarget (~60%)
    // before ever considering full Stage 3 or destructive Stage 4.
    if (currentTranscript.length && pruneStage <= 3 && !progressiveStage3Attempted) {
      progressiveStage3Attempted = true;
      const neededReduction = Math.max(0, totalTokens - hysteresisTarget);
      const pruned = pruneOversizedTranscript(job, currentTranscript, normalizedTail, 3, callByModelId, {
        maxStage: 3,
        targetReductionTokens: neededReduction,
        calibrationRatio,
      });
      if (pruned) {
        pruneStage = pruned.nextStage;
        lastPruneMeta = pruned.pruneMeta || lastPruneMeta;
        if (pruned.continuationState) lastContinuationState = pruned.continuationState;
        compactedTranscriptPrefix = pruned.compactedPrefix ?? pruned.transcript;
        currentTranscript = pruned.collapsedAll ? [] : pruned.transcript;
        privateTurn = pruned.privateTurn;
        continue;
      }
    }

    // If gentle + progressive Stage 3 exhausted everything fold-able while safely under effectiveBudget,
    // stop here rather than entering emergency Stage 4.
    if (totalTokens <= effectiveBudget) {
      publicRoom.usedSummary = summary ?? null;
      job.lastPruneMeta = lastPruneMeta;
      job.lastCompactedTranscript = compactedTranscriptPrefix;
      return [system, ...staticPrefixMessages, ...prefix, ...suffix, ...dynamicPrivateTurn, ...coveredNotice];
    }

    // 2b) Destructive Stages 3..4 only if STILL over effectiveBudget after public history & gentle folding are exhausted.
    if (currentTranscript.length && pruneStage <= 4) {
      const pruned = pruneOversizedTranscript(job, currentTranscript, normalizedTail, pruneStage, callByModelId, { maxStage: 4, calibrationRatio });
      if (pruned) {
        pruneStage = pruned.nextStage;
        lastPruneMeta = pruned.pruneMeta || lastPruneMeta;
        if (pruned.continuationState) lastContinuationState = pruned.continuationState;
        compactedTranscriptPrefix = pruned.compactedPrefix ?? pruned.transcript;
        currentTranscript = pruned.collapsedAll ? [] : pruned.transcript;
        privateTurn = pruned.privateTurn;
        continue;
      }
      pruneStage = 5;
    }

    // 3) Safety valve: if the soft sync cap (SYNC_ROOM_HISTORY_CAP_TOKENS) is smaller than the model's real input window
    // and we have already compacted history and pruned the transcript, allow fitting within the true physical budget.
    if (effectiveBudget < budget && totalTokens <= budget) {
      publicRoom.usedSummary = summary ?? null;
      job.lastPruneMeta = lastPruneMeta;
      job.lastCompactedTranscript = compactedTranscriptPrefix;
      return [system, ...staticPrefixMessages, ...prefix, ...suffix, ...dynamicPrivateTurn, ...coveredNotice];
    }

    return rejectOversizedHistory(job, lastPruneMeta, lastContinuationState);
  }
}
