import { segmentTranscriptUnits, ACTION_RECEIPT_TOOLS, parseJsonFactType } from './transcript-units.mjs';
import { foldOversizedToolAndCallResults, readWatermarkEntries, persistFoldWatermark } from './transcript-watermark.mjs';
import { textMessage, contextTokens } from './projection.mjs';
import { extractToolTargetAndVersion, deduplicateGroupedFacts } from './transcript-folding.mjs';

function isContinuationStateMessage(msg) {
  return parseJsonFactType(msg) === 'context_continuation_state';
}

function compactEmergencyTurn({ job, tail, callByModelId, finish, base, preservedEntries }) {
  // Stage 4: Emergency compaction — ALWAYS keep the latest tool_group intact (keepRecentGroups = 1, even if
  // followed by an assistant_text message) so the model can read the tool output it just requested without
  // falling into a re-read loop. Drop linearly growing fork_public / room_meta chatter, older action units,
  // and older call_result facts while preserving ALL non-call_result essential facts (such as Pi current_event
  // task inputs, user corrections, bot_memory, open_children, and room_material_sources).
  const tightUnits = segmentTranscriptUnits(
    foldOversizedToolAndCallResults(base, 1, callByModelId, {
      threshold: 600,
      maxPreview: 320,
      forceAll: false,
      preservedEntries,
    }).messages,
  );
  const tightToolGroupIndices = [];
  const tightActionIndices = [];
  const callResultIndices = [];
  for (let u = 0; u < tightUnits.length; u++) {
    if (tightUnits[u].kind === 'tool_group') {
      tightToolGroupIndices.push(u);
      tightActionIndices.push(u);
    } else if (tightUnits[u].kind === 'assistant_text') {
      tightActionIndices.push(u);
    } else if (tightUnits[u].kind === 'essential' && tightUnits[u].messages.length === 1 && callResultFactCallId(tightUnits[u].messages[0])) {
      callResultIndices.push(u);
    }
  }
  const keepLastUnits = new Set([
    ...tightToolGroupIndices.slice(-1),
    ...tightActionIndices.slice(-1),
  ]);
  const keepRecentCallResults = new Set(callResultIndices.slice(-1));
  const coveredTightCallIds = collectRetainedCallResultIds(base);
  const staticMessages = [];
  const emergencyMessages = [];
  const droppedUnits = [];
  const retainedCallIds = [];
  const migratedByCallId = new Map();
  const fallbackOriginIds = new Set();
  let priorContinuationMsg = null;

  for (let u = 0; u < tightUnits.length; u++) {
    const unit = tightUnits[u];
    if (unit.kind === 'static_fact') {
      staticMessages.push(...unit.messages);
      continue;
    }
    if (unit.messages.length === 1 && isContinuationStateMessage(unit.messages[0])) {
      priorContinuationMsg = unit.messages[0];
      collectUnitOriginIds(unit, fallbackOriginIds);
      continue;
    }
    if (unit.messages.length === 1 && extractPriorLedgerEntries(unit.messages[0])) {
      collectUnitOriginIds(unit, fallbackOriginIds);
      droppedUnits.push(unit);
      continue;
    }
    const redundantCallId = (unit.kind === 'essential' || unit.kind === 'room_meta') && unit.messages.length === 1
      ? redundantCallReceiptStubCallId(unit.messages[0], coveredTightCallIds)
      : null;
    if (redundantCallId) {
      addOriginIdsForCall(migratedByCallId, redundantCallId, unit.messages[0].origin_event_ids);
      droppedUnits.push(unit);
      continue;
    }
    if (unit.unfinished || keepLastUnits.has(u)) {
      emergencyMessages.push(...unit.messages);
      if (unit.callIds?.length) retainedCallIds.push(...unit.callIds);
      continue;
    }
    if (unit.kind === 'essential') {
      const isCallResult = unit.messages.length === 1 && Boolean(callResultFactCallId(unit.messages[0]));
      if (!isCallResult || keepRecentCallResults.has(u)) {
        emergencyMessages.push(...unit.messages);
        continue;
      }
    }
    // Drop obsolete fork_public, room_meta, older action groups, and older call_result facts (preserving origin_event_ids).
    collectUnitOriginIds(unit, fallbackOriginIds);
    droppedUnits.push(unit);
  }

  const reusePriorContinuation = droppedUnits.length === 0 && Boolean(priorContinuationMsg);
  const continuationState = reusePriorContinuation ? null : buildContinuationState(job, droppedUnits, retainedCallIds);
  const continuationMessage = reusePriorContinuation ? priorContinuationMsg : textMessage(continuationState);
  const dynamicPrefix = migrateOriginIdsToRetained(
    [continuationMessage, ...emergencyMessages],
    migratedByCallId,
    fallbackOriginIds,
    0,
  );
  const compactedPrefix = [...staticMessages, ...dynamicPrefix];
  const privateTurn = [
    ...compactedPrefix,
    ...tail,
  ];
  return finish(
    { transcript: compactedPrefix, compactedPrefix, privateTurn, collapsedAll: true, nextStage: 5 },
    4, 'emergency_continuation_compact', retainedCallIds, continuationState,
  );
}

function pruneNarrativeTurn({ tail, callByModelId, stage, finish, base, preservedEntries, targetReductionTokens = null, calibrationRatio = 1 }) {
  const foldedBase = foldOversizedToolAndCallResults(base, 2, callByModelId, { threshold: 800, maxPreview: 360, preservedEntries }).messages;
  const units = segmentTranscriptUnits(foldedBase);
  const toolGroupIndices = [];
  const actionIndices = [];
  const callResultIndices = [];
  let lastActionReceiptIdx = -1;
  for (let u = 0; u < units.length; u++) {
    if (units[u].kind === 'tool_group' || units[u].kind === 'assistant_text') {
      if (units[u].kind === 'tool_group') toolGroupIndices.push(u);
      actionIndices.push(u);
      if (units[u].toolNames?.some(name => ACTION_RECEIPT_TOOLS.has(name))) {
        lastActionReceiptIdx = u;
      }
    } else if (units[u].kind === 'essential' && units[u].messages.length === 1 && callResultFactCallId(units[u].messages[0])) {
      callResultIndices.push(u);
    }
  }

  if (stage <= 3) {
    const progressiveTarget = Number.isFinite(targetReductionTokens) && targetReductionTokens > 0
      ? targetReductionTokens
      : null;
    const keepActionUnits = new Set([
      ...toolGroupIndices.slice(-1),
      ...actionIndices.slice(-2),
    ]);
    if (lastActionReceiptIdx >= 0) keepActionUnits.add(lastActionReceiptIdx);
    const keepCallResultUnits = new Set(callResultIndices.slice(-2));
    const coveredCallIds = collectRetainedCallResultIds(foldedBase);
    const staticMessages = [];
    const retainedMessages = [];
    const priorLedgerEntries = [];
    const summarizedLedger = [];
    const retainedCallIds = [];
    const migratedByCallId = new Map();
    const fallbackOriginIds = new Set();
    let droppedCount = 0;
    let reclaimedTokens = 0;
    let targetReached = false;
    for (let u = 0; u < units.length; u++) {
      const unit = units[u];
      if (unit.kind === 'static_fact') {
        staticMessages.push(...unit.messages);
        continue;
      }
      if (unit.messages.length === 1 && isContinuationStateMessage(unit.messages[0])) {
        // Keep existing continuation state intact across Stage 3 so Stage 4 can reuse it verbatim if nothing new drops.
        retainedMessages.push(...unit.messages);
        continue;
      }
      const priorLedger = unit.messages.length === 1
        ? extractPriorLedgerEntries(unit.messages[0])
        : null;
      if (priorLedger) {
        collectUnitOriginIds(unit, fallbackOriginIds);
        priorLedgerEntries.push(...priorLedger);
        continue;
      }
      const redundantCallId = (unit.kind === 'essential' || unit.kind === 'room_meta') && unit.messages.length === 1
        ? redundantCallReceiptStubCallId(unit.messages[0], coveredCallIds)
        : null;
      if (redundantCallId) {
        addOriginIdsForCall(migratedByCallId, redundantCallId, unit.messages[0].origin_event_ids);
        droppedCount++;
        reclaimedTokens += contextTokens(unit.messages, calibrationRatio);
        if (progressiveTarget !== null && reclaimedTokens >= progressiveTarget) targetReached = true;
        continue;
      }
      const isCallResult = unit.kind === 'essential' && unit.messages.length === 1 && Boolean(callResultFactCallId(unit.messages[0]));
      const keepEssential = unit.kind === 'essential' && (!isCallResult || keepCallResultUnits.has(u));
      const keep = targetReached || keepEssential || unit.unfinished || keepActionUnits.has(u);
      if (keep) {
        retainedMessages.push(...unit.messages);
        if (unit.callIds?.length) retainedCallIds.push(...unit.callIds);
      } else {
        droppedCount++;
        collectUnitOriginIds(unit, fallbackOriginIds);
        const entry = buildPrunedLedgerEntry(unit, callByModelId);
        const unitTok = contextTokens(unit.messages, calibrationRatio);
        const entryTok = entry ? contextTokens([textMessage(entry)], calibrationRatio) : 0;
        reclaimedTokens += Math.max(0, unitTok - entryTok);
        if (entry) summarizedLedger.push(entry);
        if (progressiveTarget !== null && reclaimedTokens >= progressiveTarget) targetReached = true;
      }
    }
    const mergedLedger = [...priorLedgerEntries, ...summarizedLedger];
    const ledgerNotice = mergedLedger.length
      ? [textMessage({ type: 'pruned_turn_ledger', summarized_turns: mergedLedger.slice(-24) })]
      : [];
    const dynamicBase = [...ledgerNotice, ...retainedMessages];
    const migratedDynamic = dynamicBase.length
      ? migrateOriginIdsToRetained(dynamicBase, migratedByCallId, fallbackOriginIds, 0)
      : (fallbackOriginIds.size
          ? [attachOriginEventIds(textMessage({ type: 'pruned_turn_ledger', summarized_turns: [] }), fallbackOriginIds)]
          : []);
    const compactedPrefix = [...staticMessages, ...migratedDynamic];
    const privateTurn = [...compactedPrefix, ...tail];
    if (droppedCount > 0 || summarizedLedger.length > 0 || retainedMessages.length + staticMessages.length < foldedBase.length) {
      // Pass full compactedPrefix (including ledgerNotice with migrated origin_event_ids) into transcript
      // so a same-turn escalation into Stage 4 preserves every migrated origin_event_id cleanly.
      return finish(
        { transcript: compactedPrefix, compactedPrefix, privateTurn, collapsedAll: false, nextStage: targetReached ? 3 : 4 },
        3, targetReached ? 'progressive_ledger_hysteresis' : 'summarize_older_keep_recent_actions', retainedCallIds,
      );
    }
  }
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
    guidance: '早先工作步骤已压缩至续做状态；请先依据 sent_messages、dispatched_work、recent_completed_actions 和最近保留的工具调用继续下一步，不要重复重读未变化对象或重复发同义消息。完整结果可用 summon_read({ref:{kind:"call",id}}) 回查。',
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

function callResultFactCallId(msg) {
  if (!msg?.runtime_fact) return null;
  const raw = msg.content?.[0]?.text;
  if (typeof raw !== 'string' || !raw.startsWith('{"type":"call_result"')) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed?.call_id || null;
  } catch {
    return null;
  }
}

function collectRetainedCallResultIds(messages) {
  const ids = new Set();
  for (const msg of messages || []) {
    const callId = callResultFactCallId(msg);
    if (callId) ids.add(callId);
  }
  return ids;
}

function redundantCallReceiptStubCallId(msg, coveredCallIds) {
  if (!coveredCallIds?.size || !msg || msg.role !== 'user' || !Array.isArray(msg.origin_event_ids) || !msg.origin_event_ids.length) return null;
  const raw = msg.content?.[0]?.text;
  if (typeof raw !== 'string' || !raw.startsWith('{"type":"current_event"')) return null;
  try {
    const parsed = JSON.parse(raw);
    const ev = parsed?.event;
    return ev?.type === 'call.receipt' && ev?.see_fact === 'call_result' && ev?.call_id && coveredCallIds.has(ev.call_id)
      ? ev.call_id
      : null;
  } catch {
    return null;
  }
}

function collectUnitOriginIds(unit, targetSet) {
  for (const msg of unit?.messages || []) {
    for (const id of msg?.origin_event_ids || []) targetSet.add(id);
  }
}

function addOriginIdsForCall(byCallId, callId, originIds) {
  if (!callId || !Array.isArray(originIds) || !originIds.length) return;
  let bucket = byCallId.get(callId);
  if (!bucket) {
    bucket = new Set();
    byCallId.set(callId, bucket);
  }
  for (const id of originIds) bucket.add(id);
}

function attachOriginEventIds(msg, ids) {
  if (!msg || !ids?.size) return msg;
  return {
    ...msg,
    origin_event_ids: [...new Set([...(msg.origin_event_ids || []), ...ids])],
  };
}

function migrateOriginIdsToRetained(messages, migratedByCallId, fallbackOriginIds, fallbackTargetIndex = 0) {
  if (!migratedByCallId.size && !fallbackOriginIds.size) return messages;
  const result = messages.map(msg => {
    if (!migratedByCallId.size) return msg;
    const callId = callResultFactCallId(msg);
    if (!callId || !migratedByCallId.has(callId)) return msg;
    const ids = migratedByCallId.get(callId);
    migratedByCallId.delete(callId);
    return attachOriginEventIds(msg, ids);
  });
  for (const ids of migratedByCallId.values()) {
    for (const id of ids) fallbackOriginIds.add(id);
  }
  if (fallbackOriginIds.size && result[fallbackTargetIndex]) {
    result[fallbackTargetIndex] = attachOriginEventIds(result[fallbackTargetIndex], fallbackOriginIds);
  }
  return result;
}

export function pruneOversizedTranscript(job, transcript, tail, stageOrKeep = 0, callByModelId = null, { maxStage = 4, targetReductionTokens = null, calibrationRatio = 1 } = {}) {
  // Progressive action-preserving pruning stages (0 -> 1 -> 2 -> 3 -> 4):
  // 0: Deduplicate superseded grouped runtime_fact snapshots only.
  // 1: Fold oversized older toolResult & call_result facts while keeping the last 4 atomic tool groups intact (and stripping bloated details).
  // 2: Fold oversized older toolResult & call_result facts while keeping the last 2 atomic tool groups intact.
  // 3: Summarize older narrative/tool units and obsolete room metadata into a structured ledger while preserving static prefix facts,
  //    active state facts, unfinished ops, the latest 2 complete assistant/tool groups, and the most recent send/dispatch receipt group.
  // 4: Emergency compaction while ALWAYS keeping the latest complete tool group intact so the model can read the result it just requested.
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

  if (stage <= 1 && maxStage >= 1) {
    const folded = foldOversizedToolAndCallResults(base, 4, callByModelId, { threshold: 1200, maxPreview: 520, preservedEntries });
    if (folded.foldedAny || base.length < transcript.length) {
      persistFoldWatermark(job, 1, folded.foldedKeys, { threshold: 1200, maxPreview: 520 }, folded.activeKeys);
      return finish(
        { transcript: folded.messages, compactedPrefix: folded.messages, privateTurn: [...folded.messages, ...tail], collapsedAll: false, nextStage: 2 },
        1, 'fold_older_tools_keep_4',
      );
    }
  }

  if (stage <= 2 && maxStage >= 2) {
    const folded2 = foldOversizedToolAndCallResults(base, 2, callByModelId, { threshold: 800, maxPreview: 360, preservedEntries });
    if (folded2.foldedAny) {
      persistFoldWatermark(job, 2, folded2.foldedKeys, { threshold: 800, maxPreview: 360 }, folded2.activeKeys);
      return finish(
        { transcript: folded2.messages, compactedPrefix: folded2.messages, privateTurn: [...folded2.messages, ...tail], collapsedAll: false, nextStage: 3 },
        2, 'fold_older_tools_keep_2',
      );
    }
  }

  if (maxStage <= 2) return null;

  const narrative = pruneNarrativeTurn({ tail, callByModelId, stage, finish, base, preservedEntries, targetReductionTokens, calibrationRatio });

  if (narrative) return narrative;
  if (maxStage < 4) return null;
  return compactEmergencyTurn({ job, tail, callByModelId, finish, base, preservedEntries });
}
