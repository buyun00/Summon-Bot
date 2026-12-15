import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { recordKey, runtimeFailure, runtimeRecords as R, activeRunStates, liveSessionStatuses } from '../storage/runtime-records.mjs';
import { transcriptPage } from '../context/projection.mjs';

export function locate(runtime, id) {
  for (const inbox of runtime.inboxes.values()) {
    const conversation = inbox.conversation(id);
    if (conversation) return { inbox, conversation };
  }
  return null;
}

export function inspectConversation(runtime, id, options) {
  const item = runtime.locate(id);
  return item ? runtime.inspectLocal(item.inbox, item.conversation, options) : { status: 'unknown', can_steer: false, can_continue: false };
}

export function conversationSummary(runtime, id) {
  const item = runtime.locate(id);
  return item ? runtime.runSummary(id, runtime.inputRun(item.inbox, item.conversation)) : null;
}

export function inputRun(runtime, inbox, conversation, runs) {
  const active = runtime.active.get(conversation.id);
  const latest = runs ? runtime.latestRun(runs, conversation.id)
    : active ? inbox.run(active.runId) : inbox.latestRun(conversation.id);
  if (conversation.kind !== 'room' || !latest || activeRunStates.has(latest.state) || runtime.active.has(conversation.id)) return latest;
  // A newer, completed fork does not remove a suspended fork's original inbox position.
  const suspended = (runs || inbox.runsInStates(['suspended'], conversation.id)).filter(run => run.state === 'suspended' &&
    (inbox.hasOpenWaits(run.id) || run.route_ids.some(id => inbox.store.getRecord(R.route, id)?.state === 'pending')));
  return runtime.latestRun(suspended, conversation.id) ||
    (latest.state !== 'suspended' ? latest : runs ? runtime.latestRun(runs.filter(run => run.state !== 'suspended'), conversation.id)
      : inbox.latestRun(conversation.id, true));
}

export function latestRun(runtime, runs, id) {
  const active = runtime.active.get(id);
  if (active) return runs.find(run => run.id === active.runId);
  return runs.reduce((latest, run) => !latest || (run.updated_at ?? '') >= (latest.updated_at ?? '') ? run : latest, null);
}

export function runSummary(runtime, id, run) {
  const active = runtime.active.get(id);
  const ended = !run || ['completed', 'cancelled', 'stopped', 'archived', 'access_revoked'].includes(run.state);
  const status = active ? 'running' : ended ? 'idle' : run.state;
  const error = !active && run?.error;
  return { status, ...(error?.message ? { last_error: { code: error.code || 'runtime_error', message: error.message } } : {}) };
}

export async function inspectPi(runtime, session, options) {
  const id = session.conversation_id || session.id;
  let inbox;
  try { inbox = await runtime.inbox(session.execution_actor.id, { create: false }); }
  catch (error) {
    if (error.code !== 'bot_inbox_unavailable') throw error;
    return { status: 'unknown', can_steer: false, can_continue: false, last_error: { code: error.code, message: error.message } };
  }
  const conversation = inbox?.conversation(id);
  return conversation ? runtime.inspectLocal(inbox, conversation, { ...options, sessionInput: true }) : { status: session.status || 'unknown', can_steer: false, can_continue: false };
}

export function piAtRest(runtime, session) {
  const id = session.conversation_id || session.id;
  const inbox = runtime.inboxes.get(session.execution_actor.id);
  return inbox?.conversation(id)?.session_id === session.id && !runtime.active.has(id) && !runtime.starting.has(id) &&
    inbox.runs(id).every(run => !activeRunStates.has(run.state));
}

export function localInputState(runtime, inbox, conversation, sessionInput, last) {
  const revision = inbox.conversation(conversation.id).input_revision;
  const active = runtime.active.get(conversation.id);
  const summary = runtime.runSummary(conversation.id, last);
  const canContinue = !active && !runtime.starting.has(conversation.id) &&
    (summary.status === 'idle' || summary.status === 'suspended' || sessionInput && summary.status === 'waiting');
  return { ...summary, can_steer: Boolean(active?.accepting), can_continue: canContinue, input_revision: revision };
}

export function collectSelfClones(runtime, inbox, currentConversation, activeRoomId = null, originRoomId = null) {
  const botId = inbox.botId;
  const allWork = runtime.platform.executions.botWork ? runtime.platform.executions.botWork(botId) : [];
  const candidates = inbox.store.listRecords(R.conversation).filter(c =>
    c.kind === 'room' && !c.session_id && c.id !== currentConversation.id &&
    c.space?.kind === 'room' && c.space.id !== activeRoomId);
  const items = [];
  for (const clone of candidates) {
    const rid = clone.space.id;
    const roomRec = runtime.platform.store.get('rooms', rid);
    if (!roomRec) continue;
    const runs = inbox.runs(clone.id);
    const lastRun = runtime.inputRun(inbox, clone, runs);
    const summaryState = runtime.runSummary(clone.id, lastRun);
    const cloneActiveSessions = allWork
      .filter(s => (s.owner_conversation_id === clone.id || s.origin_room?.id === rid) && liveSessionStatuses.has(s.status))
      .slice(-3)
      .map(s => ({
        session_id: s.id,
        engine: s.engine,
        status: s.status,
        ...(s.work_summary ? { work_summary: s.work_summary } : {}),
        ...(Array.isArray(s.recent_progress) && s.recent_progress.length ? { recent_progress: s.recent_progress.slice(-2) } : {}),
      }));
    let lastHostInput = null;
    let lastSelfConclusion = null;
    for (let i = runs.length - 1; i >= 0 && (!lastHostInput || !lastSelfConclusion); i--) {
      const r = runs[i];
      if (!lastSelfConclusion) {
        const sendCalls = inbox.calls(r.id).filter(call => call.tool === 'send' && typeof call.args?.text === 'string' && call.args.text.trim());
        if (sendCalls.length) {
          lastSelfConclusion = sendCalls.at(-1).args.text.replace(/\s+/g, ' ').trim().slice(0, 200);
        } else if (typeof r.result?.text === 'string' && r.result.text.trim()) {
          lastSelfConclusion = r.result.text.replace(/\s+/g, ' ').trim().slice(0, 180);
        }
      }
      if (!lastHostInput && Array.isArray(r.injected_event_ids)) {
        for (let j = r.injected_event_ids.length - 1; j >= 0; j--) {
          const ev = inbox.event(r.injected_event_ids[j]);
          if (ev?.author?.kind === 'user' && typeof ev.text === 'string' && ev.text.trim()) {
            lastHostInput = ev.text.replace(/\s+/g, ' ').trim().slice(0, 140);
            break;
          }
        }
      }
    }
    const persistedSummary = runtime.platform.store.get('room-public-history', rid)?.summary;
    const isOrigin = Boolean(originRoomId && rid === originRoomId);
    if (!runs.length && !cloneActiveSessions.length && !persistedSummary && !isOrigin) continue;
    const updatedMs = Date.parse(lastRun?.updated_at || clone.updated_at || roomRec.updatedAt || 0) || 0;
    items.push({
      _sortOrigin: isOrigin ? 1 : 0,
      _sortActive: (summaryState.status === 'running' || cloneActiveSessions.length > 0) ? 1 : 0,
      _updatedMs: updatedMs,
      conversation_id: clone.id,
      room_id: rid,
      room_name: roomRec.name || rid,
      ...(isOrigin ? { is_origin_room: true } : {}),
      ...(roomRec.archivedAt ? { archived: true } : {}),
      status: summaryState.status,
      ...(lastHostInput ? { last_host_input: lastHostInput } : {}),
      ...(lastSelfConclusion ? { last_self_conclusion: lastSelfConclusion } : {}),
      ...(persistedSummary ? { room_consensus_summary: String(persistedSummary).replace(/\s+/g, ' ').trim().slice(0, 220) } : {}),
      ...(cloneActiveSessions.length ? { active_sessions: cloneActiveSessions } : {}),
    });
  }
  return items
    .sort((a, b) => (b._sortOrigin - a._sortOrigin) || (b._sortActive - a._sortActive) || (b._updatedMs - a._updatedMs))
    .slice(0, 6)
    .map(({ _sortOrigin, _sortActive, _updatedMs, ...clean }) => clean);
}

export function inspectCloneInternal(runtime, inbox, conversation, { cursor, limit } = {}) {
  if (conversation.session_id || cursor || limit !== undefined) {
    return runtime.inspectLocal(inbox, conversation, {
      cursor,
      limit,
      sessionInput: Boolean(conversation.session_id),
      modelPage: true,
    });
  }
  const runs = inbox.runs(conversation.id);
  const last = runtime.inputRun(inbox, conversation, runs);
  const state = runtime.localInputState(inbox, conversation, false, last);
  const rid = conversation.space?.kind === 'room' ? conversation.space.id : null;
  const roomRec = rid ? runtime.platform.store.get('rooms', rid) : null;
  const publicSummary = rid ? runtime.platform.store.get('room-public-history', rid)?.summary || null : null;
  let recentRoomMessages = [];
  if (rid && roomRec) {
    try {
      const allMsgs = runtime.platform.room.roomMessages.all(rid).map(r => JSON.parse(r.data));
      recentRoomMessages = allMsgs.slice(-16).map(m => ({
        id: m.id,
        sender: m.senderId === 'user' ? userDisplayName(runtime.dataRoot) : (m.senderName || runtime.platform.actorLabel(m.senderId)),
        text: String(m.content || '').slice(0, 600),
        ...(m.promptResponse ? { prompt_response: m.promptResponse } : {}),
        time: m.createdAt,
      }));
    } catch {}
  }
  const recentInternalRuns = runs.slice(-5).map(r => {
    const calls = inbox.calls(r.id).map(c => ({
      id: c.id,
      tool: c.tool,
      state: c.state,
      ...(c.args?.work_summary ? { work_summary: c.args.work_summary } : {}),
      ...(c.result?.target ? { target: c.result.target } : {}),
    }));
    return {
      run_id: r.id,
      state: r.state,
      updated_at: r.updated_at,
      ...(calls.length ? { calls } : {}),
      ...(typeof r.result?.text === 'string' && r.result.text.trim() ? { internal_thought: r.result.text.slice(0, 600) } : {}),
    };
  });
  return {
    kind: 'conversation',
    id: conversation.id,
    self_clone: true,
    ...(rid ? { room: { id: rid, name: roomRec?.name || rid } } : {}),
    ...state,
    ...(publicSummary ? { room_consensus_summary: publicSummary } : {}),
    recent_room_messages: recentRoomMessages,
    recent_internal_runs: recentInternalRuns,
    next_cursor: 'start',
    note: '以上为你（同一 Bot 本体）在该分身的纯净群对话记录与内部执行脉络；如需逐条翻阅原始 transcript 可传 cursor:"start"。',
  };
}

const MODEL_PAGE_BUDGET_CHARS = 16_000;
const MODEL_FINAL_OUTPUT_ONLY_CAP = 24_000;
const MODEL_FINAL_OUTPUT_WITH_PAGE_CAP = 8_000;

function estimateRunningEntryChars(entry) {
  const rawSize = JSON.stringify(entry).length + 1;
  const msg = entry?.message;
  if (!msg || msg.role !== 'toolResult' || msg.isError) return rawSize;
  const rawText = msg.content?.[0]?.text;
  return typeof rawText === 'string' && rawText.length > 1_600 ? Math.min(rawSize, 1_400) : rawSize;
}

function selectRunningTailEntries(output, budgetChars, maxEntries = 3) {
  // Always return raw unmutated entries so fragment cursors generated by transcriptPage
  // stay byte-offset-consistent when the caller resumes with cursor:"fragment:...".
  const selected = [];
  let used = 0;
  for (let i = output.length - 1; i >= 0 && selected.length < maxEntries; i--) {
    const raw = output[i];
    const isNewest = i === output.length - 1;
    const estSize = estimateRunningEntryChars(raw);
    if (!isNewest && used + estSize > budgetChars) break;
    selected.unshift(raw);
    used += estSize;
  }
  return selected;
}

function parseTranscriptCursorKey(entryId) {
  try {
    const parsed = JSON.parse(entryId);
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'string' && Number.isSafeInteger(parsed[1]) && parsed[1] >= 0) {
      return { runId: parsed[0], seq: parsed[1] };
    }
  } catch {}
  return null;
}

function collectTranscriptTail(store, runs, maxEntries = 3) {
  const entries = [];
  for (let i = runs.length - 1; i >= 0 && entries.length < maxEntries; i--) {
    const run = runs[i];
    const needed = maxEntries - entries.length;
    const rows = store.getTranscriptTail(run.id, needed);
    for (let j = rows.length - 1; j >= 0 && entries.length < maxEntries; j--) {
      entries.unshift({ id: recordKey(run.id, rows[j].seq), run_id: run.id, message: rows[j].message });
    }
  }
  return entries;
}

function collectTranscriptSlice(store, runs, startRunIndex, startSeq, maxEntries) {
  const entries = [];
  for (let i = startRunIndex; i < runs.length && entries.length < maxEntries; i++) {
    const run = runs[i];
    const fromSeq = i === startRunIndex ? startSeq : 0;
    const needed = maxEntries - entries.length;
    const rows = store.getTranscriptSlice(run.id, fromSeq, needed);
    for (const row of rows) {
      entries.push({ id: recordKey(run.id, row.seq), run_id: run.id, message: row.message });
    }
  }
  return entries;
}

export function inspectLocal(runtime, inbox, conversation, { cursor, limit, sessionInput = false, modelPage = false } = {}) {
  const explicitLimit = Number.isSafeInteger(limit) && limit > 0;
  const effectiveLimit = explicitLimit ? limit : 25;
  const runs = inbox.runs(conversation.id);
  const last = runtime.inputRun(inbox, conversation, runs);
  const state = runtime.localInputState(inbox, conversation, sessionInput, last);
  const totalEntries = inbox.store.countTranscriptForRuns(runs.map(r => r.id));

  // When a parent Bot reads a Pi work Session without a pagination cursor,
  // return the concise final output (or last few entries while running)
  // within a strict character budget instead of loading all runs into memory.
  if (modelPage && sessionInput && !cursor && !explicitLimit) {
    const rawFinal = typeof last?.result?.text === 'string' && last.result.text.trim()
      ? last.result.text.trim()
      : undefined;
    if (rawFinal) {
      const truncated = rawFinal.length > MODEL_FINAL_OUTPUT_ONLY_CAP;
      return {
        ...state,
        output: truncated ? `${rawFinal.slice(0, MODEL_FINAL_OUTPUT_ONLY_CAP)}…[truncated]` : rawFinal,
        ...(truncated ? { output_truncated: true, output_characters: rawFinal.length } : {}),
        transcript_entries: totalEntries,
        next_cursor: totalEntries ? 'start' : null,
        note: '已返回该子会话的最终总结输出；仅在确需核查中间工具日志时再传 cursor:"start" 分页读取。',
      };
    }
    const stateSize = JSON.stringify(state).length;
    const tailBudget = Math.max(4_000, MODEL_PAGE_BUDGET_CHARS - stateSize);
    const tailRaw = collectTranscriptTail(inbox.store, runs, 3);
    const recentEntries = selectRunningTailEntries(tailRaw, tailBudget, 3);
    const page = transcriptPage(recentEntries, null, recentEntries.length || 3, totalEntries > recentEntries.length ? 'start' : null, {
      maxChars: tailBudget,
      fragmentChars: Math.min(8_000, tailBudget),
      compactMiddleTools: true,
    });
    return {
      ...state,
      transcript_page: true,
      transcript_entries: totalEntries,
      ...page,
    };
  }

  const isFragmentCursor = typeof cursor === 'string' && cursor.startsWith('fragment:');
  const normalizedCursor = cursor === 'start' ? null : cursor;
  let startRunIndex = 0;
  let startSeq = 0;
  let innerCursor = null;

  if (isFragmentCursor) {
    let entryId, offset = -1;
    try { [entryId, offset] = JSON.parse(cursor.slice(9)); } catch {}
    if (!Number.isSafeInteger(offset) || offset <= 0) throw runtimeFailure('cursor_expired', 'Invalid transcript offset');
    const parsed = parseTranscriptCursorKey(entryId);
    const runIndex = parsed ? runs.findIndex(r => r.id === parsed.runId) : -1;
    if (runIndex === -1) throw runtimeFailure('cursor_expired', 'The transcript cursor is not available');
    startRunIndex = runIndex;
    startSeq = parsed.seq;
    innerCursor = cursor;
  } else if (normalizedCursor != null) {
    const parsed = parseTranscriptCursorKey(normalizedCursor);
    const runIndex = parsed ? runs.findIndex(r => r.id === parsed.runId) : -1;
    if (runIndex === -1) throw runtimeFailure('cursor_expired', 'The transcript cursor is not available');
    const exact = inbox.store.getTranscriptSlice(parsed.runId, parsed.seq, 1);
    if (!exact.length || exact[0].seq !== parsed.seq) {
      throw runtimeFailure('cursor_expired', 'The transcript cursor is not available');
    }
    startRunIndex = runIndex;
    startSeq = parsed.seq + 1;
  }

  const windowEntries = collectTranscriptSlice(inbox.store, runs, startRunIndex, startSeq, effectiveLimit + 1);

  if (modelPage || isFragmentCursor) {
    const rawFinal = !cursor && typeof last?.result?.text === 'string' && last.result.text.trim()
      ? last.result.text.trim()
      : undefined;
    const outputText = rawFinal
      ? (rawFinal.length > MODEL_FINAL_OUTPUT_WITH_PAGE_CAP
          ? `${rawFinal.slice(0, MODEL_FINAL_OUTPUT_WITH_PAGE_CAP)}…[truncated]`
          : rawFinal)
      : undefined;
    const reservedChars = JSON.stringify(state).length + (outputText ? outputText.length : 0);
    const pageBudget = Math.max(4_000, MODEL_PAGE_BUDGET_CHARS - reservedChars);
    return {
      ...state,
      transcript_page: true,
      transcript_entries: totalEntries,
      ...(outputText !== undefined ? { output: outputText } : {}),
      ...transcriptPage(windowEntries, innerCursor, effectiveLimit, null, {
        maxChars: pageBudget,
        fragmentChars: Math.min(8_000, pageBudget),
        compactMiddleTools: modelPage && !isFragmentCursor,
      }),
    };
  }

  const hasMore = windowEntries.length > effectiveLimit;
  const slice = windowEntries.slice(0, effectiveLimit);
  const rawOutput = last?.result?.text;
  const text = cursor || typeof rawOutput !== 'string' ? undefined : rawOutput.slice(0, 256_000);
  return {
    ...state,
    messages: slice,
    output: text,
    next_cursor: hasMore ? slice.at(-1)?.id : null,
  };
}
