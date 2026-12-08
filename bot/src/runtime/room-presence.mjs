import { executionRef as conversationRef, now, recordKey, runtimeRecords as R, sessionRef, activeRunStates, liveSessionStatuses } from '../storage/runtime-records.mjs';
import { compactActivityText, ensureDoingText } from './tool-activity.mjs';

export function roomLivePresence(runtime, roomId) {
  if (!roomId) return [];
  const nowMs = Date.now();
  const byBot = new Map();
  for (const job of runtime.active.values()) {
    if (job.conversation?.kind !== 'room' || job.conversation?.space?.id !== roomId || job.conversation?.session_id || job.signal?.aborted) continue;
    const live = runtime.liveActivities.get(recordKey(roomId, job.botId));
    const convLive = runtime.conversationActivities.get(job.conversation.id);
    const botRec = runtime.platform.store.get('platform-bots', job.botId);
    byBot.set(job.botId, {
      bot_id: job.botId,
      bot_name: botRec?.name || job.botId,
      phase: live?.phase || convLive?.phase || 'thinking',
      text: live?.text || convLive?.text || '正在处理中',
      active_main: true,
    });
  }
  for (const entry of runtime.liveActivities.values()) {
    if (entry.room_id !== roomId || entry.phase === 'fast_read') continue;
    if (entry.phase === 'planned' && nowMs - Date.parse(entry.updated_at || 0) > 30000) continue;
    if (byBot.has(entry.bot_id)) continue;
    const botRec = runtime.platform.store.get('platform-bots', entry.bot_id);
    byBot.set(entry.bot_id, {
      bot_id: entry.bot_id,
      bot_name: botRec?.name || entry.bot_id,
      phase: entry.phase,
      text: entry.text,
      active_main: entry.phase !== 'planned',
    });
  }
  return [...byBot.values()];
}

export function messageActivity(runtime, roomId, messageId) {
  const room = runtime.platform.store.get('rooms', roomId);
  if (!room) return { inFlight: false, suspended: false };
  let inFlight = false;
  let suspended = false;
  for (const member of room.members) {
    if (member === 'user') continue;
    if (runtime.fastRead?.isActive?.(member, roomId)) inFlight = true;
    const inbox = runtime.inboxes.get(member);
    if (!inbox) continue;
    const routes = inbox.list(R.route, 'event_id', messageId);
    for (const route of routes) {
      if (route.state === 'pending') {
        if (route.run_id) {
          const run = inbox.run(route.run_id);
          if (run?.state === 'suspended') suspended = true;
          else if (run && activeRunStates.has(run.state)) inFlight = true;
        } else {
          inFlight = true;
        }
      }
    }
  }
  return { inFlight, suspended };
}

export function setLiveActivity(runtime, botId, roomId, { phase = 'thinking', text, execution_ref = null, conversation_id = null } = {}) {
  const cleaned = ensureDoingText(text, 44);
  if (!cleaned) return;
  const timestamp = now();
  let changed = false;
  if (conversation_id) {
    const prevConv = runtime.conversationActivities.get(conversation_id);
    if (!prevConv || prevConv.text !== cleaned || prevConv.phase !== phase) {
      runtime.conversationActivities.set(conversation_id, { text: cleaned, phase, updated_at: timestamp });
      changed = true;
    }
  }
  if (roomId && botId) {
    const key = recordKey(roomId, botId);
    const prev = runtime.liveActivities.get(key);
    if (!prev || prev.text !== cleaned || prev.phase !== phase || prev.execution_ref?.id !== execution_ref?.id) {
      runtime.liveActivities.set(key, {
        bot_id: botId,
        room_id: roomId,
        phase,
        text: cleaned,
        execution_ref: execution_ref || prev?.execution_ref || null,
        started_at: prev?.started_at || timestamp,
        updated_at: timestamp,
      });
      changed = true;
    }
  }
  if (changed) runtime.emit('execution', roomId ? { room_id: roomId } : null);
}

export function clearLiveActivity(runtime, botId, roomId, phases = null, conversation_id = null) {
  let changed = false;
  if (conversation_id && runtime.conversationActivities.has(conversation_id)) {
    const entry = runtime.conversationActivities.get(conversation_id);
    if (!phases || phases.includes(entry.phase)) {
      runtime.conversationActivities.delete(conversation_id);
      changed = true;
    }
  }
  if (roomId && botId) {
    const key = recordKey(roomId, botId);
    const entry = runtime.liveActivities.get(key);
    if (entry && (!phases || phases.includes(entry.phase))) {
      runtime.liveActivities.delete(key);
      changed = true;
    }
  }
  if (changed) runtime.emit('execution', roomId ? { room_id: roomId } : null);
}

export function conversationLiveProgress(runtime, conversationId) {
  return runtime.conversationActivities.get(conversationId)?.text || null;
}

export function roomActivities(runtime, roomId, sessions) {
  if (!roomId) return [];
  const byBot = new Map();
  const nowMs = Date.now();

  const activeJobsByBot = new Map();
  for (const job of runtime.active.values()) {
    const jobRoomId = runtime.roomIdForConversation(job.conversation);
    if (jobRoomId !== roomId) continue;
    const botId = job.inbox?.botId || job.conversation?.bot_id;
    if (!botId) continue;
    activeJobsByBot.set(botId, job);
  }

  // 1. Live active sessions in this room (Codex, CLI, MCP, Pi)
  for (const session of sessions || runtime.platform.executions.liveSessions()) {
    if (session.authority_revoked || session.control?.state !== 'active') continue;
    if (!liveSessionStatuses.has(session.status)) continue;
    const matchRoom = session.origin_room?.id === roomId
      || (session.source_space?.kind === 'room' && session.source_space.id === roomId)
      || (session.space?.kind === 'room' && session.space.id === roomId);
    if (!matchRoom) continue;
    const botId = session.execution_actor?.id || session.bot_id || session.owner?.id;
    if (!botId) continue;
    const needsInput = ['needs_input', 'awaiting_input'].includes(session.status);
    const isCooling = session.status === 'cooling_down';
    const piLive = session.engine === 'pi' ? runtime.conversationLiveProgress(session.conversation_id || session.id) : null;
    const text = needsInput
      ? (session.pending_input?.[0]?.question ? `等待输入：${compactActivityText(session.pending_input[0].question, 30)}` : '等待你的输入')
      : isCooling
        ? (compactActivityText(session.live_progress || session.waiting_reason, 44) || '引擎配额冷却中，到点自动续跑')
        : (piLive || ensureDoingText(session.live_progress || session.work_summary, 44) || '正在执行任务');
    const existing = byBot.get(botId);
    const updatedAt = session.updated_at || session.created_at || now();
    if (!existing || (needsInput && existing.phase !== 'waiting_input') || updatedAt > existing.updated_at) {
      byBot.set(botId, {
        bot_id: botId,
        phase: needsInput ? 'waiting_input' : isCooling ? 'cooling_down' : 'session',
        text,
        work_summary: session.work_summary || null,
        execution_ref: sessionRef(session.id),
        started_at: session.created_at || updatedAt,
        updated_at: updatedAt,
      });
    }
  }

  // 2. Active conversation runs & fast-read / planned handoffs
  for (const [botId, job] of activeJobsByBot.entries()) {
    const live = runtime.liveActivities.get(recordKey(roomId, botId));
    const convLive = runtime.conversationActivities.get(job.conversation.id);
    const executionRef = job.conversation.session_id ? sessionRef(job.conversation.session_id) : conversationRef(job.conversation.id);
    const existing = byBot.get(botId);
    if (existing?.phase === 'waiting_input') continue;
    byBot.set(botId, {
      bot_id: botId,
      phase: live?.phase || convLive?.phase || 'thinking',
      text: live?.text || convLive?.text || '正在处理中',
      work_summary: existing?.work_summary || null,
      execution_ref: live?.execution_ref || executionRef,
      started_at: live?.started_at || existing?.started_at || job.startedAt,
      updated_at: live?.updated_at || convLive?.updated_at || job.startedAt,
    });
  }

  // 2b. Queued / backing-off runs in this room (avoid brief false-idle flicker between exec receipt and model response/retry)
  const room = runtime.platform.store.get('rooms', roomId);
  for (const member of room?.members || []) {
    if (!member || member === 'user' || byBot.has(member)) continue;
    const inbox = runtime.inboxes.get(member);
    if (!inbox) continue;
    const conversations = inbox.list(R.conversation, 'space.id', roomId).filter(c => c.kind === 'room' && !c.session_id);
    for (const conversation of conversations) {
      const queuedRun = inbox.runsInStates(['retry', 'pending', 'running'], conversation.id)[0];
      if (!queuedRun) continue;
      byBot.set(member, {
        bot_id: member,
        phase: 'thinking',
        text: queuedRun.state === 'retry' ? '模型繁忙，正在自动重试' : '正在处理回执',
        work_summary: null,
        execution_ref: conversationRef(conversation.id),
        started_at: queuedRun.created_at || queuedRun.updated_at || now(),
        updated_at: queuedRun.updated_at || now(),
      });
      break;
    }
  }

  for (const [key, entry] of runtime.liveActivities.entries()) {
    if (entry.room_id !== roomId) continue;
    if (entry.phase === 'planned') {
      const ageMs = nowMs - Date.parse(entry.updated_at || 0);
      if (ageMs > 30000 && !activeJobsByBot.has(entry.bot_id)) {
        runtime.liveActivities.delete(key);
        continue;
      }
    }
    if (byBot.has(entry.bot_id)) continue;
    byBot.set(entry.bot_id, {
      bot_id: entry.bot_id,
      phase: entry.phase,
      text: entry.text,
      work_summary: null,
      execution_ref: entry.execution_ref || null,
      started_at: entry.started_at || entry.updated_at,
      updated_at: entry.updated_at,
    });
  }

  return [...byBot.values()].sort((a, b) =>
    String(a.started_at || '').localeCompare(String(b.started_at || '')) || a.bot_id.localeCompare(b.bot_id)
  );
}

export function roomHasActiveWork(runtime, roomId) {
  if (!roomId) return false;
  if (runtime.fastRead?.isActiveRoom?.(roomId)) return true;
  for (const job of runtime.active.values()) {
    if (runtime.roomIdForConversation(job.conversation) === roomId) return true;
  }
  for (const inbox of runtime.inboxes.values()) {
    const ids = new Set([...runtime.starting.keys(), ...inbox.runConversationIDs([...activeRunStates])]);
    for (const id of ids) {
      if (runtime.roomIdForConversation(inbox.conversation(id)) === roomId) return true;
    }
  }
  return false;
}

const STALE_SUSPENDED_AGE_MS = 2 * 60 * 60 * 1000;
const STALE_SUSPENDED_NEWER_COMPLETED = 3;

export function isSupersededSuspendedRun(runtime, inbox, runs, run) {
  if (!run || run.state !== 'suspended') return false;
  const runCreatedMs = Date.parse(run.created_at || 0);
  if (!Number.isFinite(runCreatedMs) || runCreatedMs <= 0) return false;
  const newerCompleted = runs ? runs.filter(other =>
    other.id !== run.id && other.state === 'completed' && Date.parse(other.created_at || 0) > runCreatedMs,
  ).length : inbox.newerCompletionCount(run, STALE_SUSPENDED_NEWER_COMPLETED);
  if (!newerCompleted) return false;
  if (!inbox.hasOpenWaits(run.id)) return true;
  const hasLiveSession = inbox.waits(run.id).some(wait => {
    const target = wait.target;
    if (target?.kind !== 'session' || !target.id) return false;
    const sess = runtime.platform.executions.record(target);
    return Boolean(sess && runtime.platform.isActiveSession(sess));
  });
  if (hasLiveSession) return false;
  return newerCompleted >= STALE_SUSPENDED_NEWER_COMPLETED || (Date.now() - runCreatedMs) >= STALE_SUSPENDED_AGE_MS;
}

export function botActivityState(runtime, bot, sessions) {
  if (!bot || bot.enabled === false) return 'paused';
  const botId = bot.id;
  for (const job of runtime.active.values()) {
    if (job.inbox?.botId === botId) return 'working';
  }
  if (runtime.fastRead?.isActiveBot?.(botId)) return 'working';
  for (const session of sessions || runtime.platform.activeSessionRecords()) {
    if (session.authority_revoked || session.control?.state !== 'active') continue;
    if ((session.bot_id === botId || session.execution_actor?.id === botId || session.owner?.id === botId) &&
        runtime.platform.isActiveSession(session)) {
      return 'working';
    }
  }
  const inbox = runtime.inboxes.get(botId);
  if (inbox) {
    if (inbox.runConversationIDs(['running','waiting','retry']).some(id => inbox.conversation(id))) return 'working';
    if (inbox.runsInStates(['suspended']).some(run => inbox.conversation(run.conversation_id) &&
      !isSupersededSuspendedRun(runtime, inbox, null, run))) return 'error';
  }
  return 'idle';
}

export function suspendedRunsForRoom(runtime, roomId) {
  const room = runtime.platform.store.get('rooms', roomId);
  if (!room) return [];
  const results = [];
  for (const member of room.members) {
    if (member === 'user') continue;
    const inbox = runtime.inboxes.get(member);
    if (!inbox) continue;
    const conversations = inbox.list(R.conversation, 'space.id', roomId).filter(c => c.kind === 'room' && !c.session_id);
    for (const conversation of conversations) {
      for (const run of inbox.runsInStates(['suspended'], conversation.id)) {
        if (isSupersededSuspendedRun(runtime, inbox, null, run)) continue;
        const eventIds = [...new Set([...(run.injected_event_ids || []), ...(run.pending_event_ids || [])])];
        results.push({
          run_id: run.id,
          conversation_id: conversation.id,
          bot_id: member,
          event_ids: eventIds,
          error: run.error || { code: 'runtime_error', message: '运行已挂起' },
          updated_at: run.updated_at || null,
        });
      }
    }
  }
  return results;
}
