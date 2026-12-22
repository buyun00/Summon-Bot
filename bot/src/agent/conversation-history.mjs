import { contextTokens, textMessage } from '../context/projection.mjs';
import { applyPersistedFoldWatermark, pruneOversizedTranscript, splitOversizedCompressionRecord } from '../context/room-history.mjs';
import { runtimeFailure, runtimeRecords as R } from '../storage/runtime-records.mjs';

const NON_ROOM_SUMMARY_PROMPT = [
  'Summarize these authorized historical records for a later model request.',
  'Structure the summary into four sections:',
  '1) Active decisions, user constraints, and corrections (note any superseded terms);',
  '2) Open or in-flight work and actual call/session status;',
  '3) Completed outputs, files, and source references;',
  '4) Pending questions or blockers.',
].join(' ');

function selectHistoryChunk(system, current, prior, budget, calibrationRatio, currentTime, summary) {
  const fixedTokens = contextTokens([system, ...current], calibrationRatio);
  const keepTokens = Math.min(Math.floor(budget * 0.45), Math.max(0, budget - fixedTokens - 4000));
  let keep = prior.length, used = 0;
  while (keep > 0) {
    const cost = contextTokens([prior[keep - 1]], calibrationRatio);
    if (used + cost > keepTokens) break;
    used += cost;
    keep--;
  }
  if (keep === 0) return null;
  const summarySystem = { role: 'system', content: NON_ROOM_SUMMARY_PROMPT, timestamp: currentTime };
  const compressBaseTokens = contextTokens([summarySystem, textMessage({ previous: summary?.summary, history: [] })], calibrationRatio) + 128;
  const compressAvailable = Math.max(512, budget - compressBaseTokens);
  const chunkBudget = Math.min(Math.floor(budget * 0.55), compressAvailable);
  const chunk = [];
  let tokens = 0;
  for (const message of prior.slice(0, keep)) {
    const cost = contextTokens([message], calibrationRatio);
    if (cost > compressAvailable && chunk.length === 0) break;
    if (chunk.length && tokens + cost > chunkBudget) break;
    tokens += cost;
    chunk.push(message);
  }
  return { summarySystem, compressAvailable, chunk };
}

export async function fitConversation(job, compress, system, history, transcript, tail, budget, boundary, calibrationRatio = 1, callByModelId = null) {
  const currentTime = Date.now();
  job.lastCompactedTranscript = null;
  const initialFold = applyPersistedFoldWatermark(job, transcript, callByModelId);
  let currentTranscript = initialFold.messages;
  let current = [...currentTranscript, ...tail];
  const baseKey = job.conversation.id;
  const rawStored = job.inbox.store.getRecord(R.checkpoint, baseKey);
  const stored = rawStored && job.canRetainAuthorizationView(rawStored.view_revision, boundary.view_revision)
    ? rawStored
    : null;
  const prefix = value => value ? [textMessage({ type: 'derived_history', covered_through: value.through, text: value.summary }, value.time)] : [];
  const historyIds = history.map(message => message.public_event_id);
  let covered = stored ? historyIds.indexOf(stored.through) + 1 : 0;
  let summary = covered ? stored : null;
  let prior = history.slice(covered);
  let messages = [system, ...prefix(summary), ...prior, ...current];
  if (contextTokens(messages, calibrationRatio) <= budget) return messages;

  // 1) Iterative ~50% chunk compression of prior history (never silently drop messages with prior.slice(1) and never strip long-term rules first).
  while (prior.length && contextTokens(messages, calibrationRatio) > budget) {
    const selected = selectHistoryChunk(system, current, prior, budget, calibrationRatio, currentTime, summary);
    if (!selected) break;
    const { summarySystem, compressAvailable, chunk } = selected;
    if (chunk.length) {
      const checkpointPrompt = textMessage({ previous: summary?.summary, history: chunk.map(message => JSON.parse(message.content[0].text)) });
      const answer = await compress([summarySystem, checkpointPrompt]);
      job.check();
      const text = answer?.stopReason === 'stop' && answer.content.filter(part => part.type === 'text').map(part => part.text).join('\n').trim();
      if (!text) throw runtimeFailure('session_summary_incomplete', 'Conversation history compression did not return a complete summary', 409);
      covered += chunk.length;
      summary = { id: baseKey, through: historyIds[covered - 1], summary: text, time: currentTime, view_revision: boundary.view_revision };
      job.inbox.store.putRecord(R.checkpoint, summary);
      prior = prior.slice(chunk.length);
      messages = [system, ...prefix(summary), ...prior, ...current];
      continue;
    }

    // 1b) Single oversized history record exceeds compressAvailable: fold it in bounded sequential segments so compress() stays within the model window.
    let parsedRecord;
    try { parsedRecord = JSON.parse(prior[0].content[0].text); } catch { parsedRecord = { text: prior[0].content[0].text }; }
    const partBudget = Math.max(256, Math.min(Math.floor(budget * 0.45), compressAvailable));
    const parts = splitOversizedCompressionRecord(parsedRecord, partBudget, calibrationRatio);
    let runningSummary = summary?.summary;
    for (const part of parts) {
      const answer = await compress([
        summarySystem,
        textMessage({ previous: runningSummary, history: [part] }),
      ]);
      job.check();
      const text = answer?.stopReason === 'stop' && answer.content.filter(p => p.type === 'text').map(p => p.text).join('\n').trim();
      if (!text) throw runtimeFailure('session_summary_incomplete', 'Conversation history compression did not return a complete summary', 409);
      runningSummary = text;
    }
    covered += 1;
    summary = { id: baseKey, through: historyIds[covered - 1], summary: runningSummary, time: currentTime, view_revision: boundary.view_revision };
    job.inbox.store.putRecord(R.checkpoint, summary);
    prior = prior.slice(1);
    messages = [system, ...prefix(summary), ...prior, ...current];
  }

  if (contextTokens(messages, calibrationRatio) <= budget) {
    job.lastPruneMeta = null;
    return messages;
  }

  // 2) Only if prior history is fully compacted and the active turn's transcript still exceeds the physical ceiling,
  // share the exact same action-preserving pruning stages (0 -> 4) as room conversations.
  let pruneStage = 0;
  let lastPruneMeta = null;
  let lastContinuationState = null;
  let compactedTranscriptPrefix = null;
  while (currentTranscript.length && pruneStage <= 4 && contextTokens(messages, calibrationRatio) > budget) {
    const pruned = pruneOversizedTranscript(job, currentTranscript, tail, pruneStage, callByModelId);
    pruneStage = pruned.nextStage;
    lastPruneMeta = pruned.pruneMeta || lastPruneMeta;
    if (pruned.continuationState) lastContinuationState = pruned.continuationState;
    compactedTranscriptPrefix = pruned.compactedPrefix ?? pruned.transcript;
    currentTranscript = pruned.collapsedAll ? [] : pruned.transcript;
    current = pruned.privateTurn;
    messages = [system, ...prefix(summary), ...prior, ...current];
  }

  job.lastPruneMeta = lastPruneMeta;
  job.lastCompactedTranscript = compactedTranscriptPrefix;
  if (contextTokens(messages, calibrationRatio) <= budget) return messages;
  if (lastContinuationState && job?.inbox?.putRun && job?.runId) {
    try {
      job.inbox.putRun({ id: job.runId, continuation_state: lastContinuationState });
    } catch {}
  }
  throw runtimeFailure(
    'context_limit',
    '当前关键工作依据超出模型物理上下文上限，已保存续做状态并暂停当前动作，避免空白重试。',
    413,
    { ...(lastPruneMeta ? { prune_meta: lastPruneMeta } : {}), ...(lastContinuationState ? { continuation_state: lastContinuationState } : {}) },
  );
}
