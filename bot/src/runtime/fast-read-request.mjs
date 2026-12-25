import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listBotPrivateMemoryCatalog, readBotInstructions } from '../../../capabilities/bot-management/folders.mjs';
import { defaultPublicDuty, eggbotRole, groupLeadRole, isBuiltinSystemRoom, summonHubRoomId } from '../../../capabilities/bot-management/roles.mjs';
import { listMemberTemporaryFocus, listMemberWatches, resolveScopedBotInstructions } from '../../../capabilities/bot-management/service.mjs';
import { isSurfaceLifecycleTension } from '../../../capabilities/platform/attention-surface.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { buildFastReadRoleSystemPrompt } from './fast-read-decision.mjs';
import { contextTokens, formatRoomMessage, textMessage } from '../context/projection.mjs';
import { runtimeFailure, botRef } from '../storage/runtime-records.mjs';

export const FAST_READ_MAX_TRACK_TURNS = 24;
export const FAST_READ_MAX_TRACK_TOKENS = 48_000;
export const FAST_READ_TRACK_IDLE_TTL_MS = 25 * 60_000;
const FAST_READ_INLINE_MESSAGE_LIMIT = 24_000;

export function resolveFastReadAuthAndWorkspace(platform, botId, room, connectionId = null) {
  const actor = { kind: 'bot', id: botId };
  const access = platform.accessFor?.(actor) || {};
  const modelIds = [...new Set(access.model_ids || [])].sort();
  const workspaceIds = [...new Set(access.workspace_ids || [])].sort();
  const obsGen = platform.deliveries?.roomObservation?.(botId, room.id)?.generation ?? null;
  const rw = platform.roomWorkspaces?.(room.id) || { roomWorkspace: null, attachedWorkspaces: [] };
  const roomWorkspaceId = rw.roomWorkspace?.id || null;
  const roomWorkspaceDisplay = rw.roomWorkspace?.name || rw.roomWorkspace?.path || roomWorkspaceId;
  const roomWorkspacePath = rw.roomWorkspace?.path || null;
  const attachedWorkspaces = [];
  const attachedWorkspacePaths = [];
  for (const item of (rw.attachedWorkspaces || [])) {
    try {
      const ws = platform.workspace?.({ kind: 'workspace', id: item.id }, { actor, project_room: { kind: 'room', id: room.id } });
      if (ws) {
        attachedWorkspaces.push({ id: item.id, name: ws.name || ws.path || item.id });
        if (ws.path) attachedWorkspacePaths.push(ws.path);
      }
    } catch {}
  }
  const primaryAttached = attachedWorkspaces[0] || null;
  const workspaceId = primaryAttached?.id || roomWorkspaceId;
  const workspaceDisplay = primaryAttached?.name || roomWorkspaceDisplay;
  const workspaceAuthorized = Boolean(primaryAttached || roomWorkspaceId);
  const authStamp = JSON.stringify({
    connectionId: connectionId || null,
    modelIds,
    workspaceIds,
    obsGen,
    roomRevision: room.revision ?? null,
    roomWorkspaceId,
    attachedWorkspaces,
  });
  return {
    roomWorkspaceId,
    roomWorkspaceDisplay,
    roomWorkspacePath,
    attachedWorkspaces,
    attachedWorkspacePaths,
    workspaceId,
    workspaceDisplay,
    workspaceAuthorized,
    authStamp,
  };
}

const roomEvent = message => ({
  id: message.id,
  kind: 'event',
  type: 'message',
  space: { kind: 'room', id: message.roomId },
  sequence: message.sequence,
  time: message.createdAt,
  author: message.author || (message.senderId === 'user'
    ? { kind: 'user', id: 'user' }
    : message.senderId === 'system'
      ? { kind: 'platform', id: 'platform' }
      : botRef(message.senderId)),
  ...(message.senderName ? { sender_name: message.senderName } : {}),
  text: message.content,
  ...(message.details ? { details: message.details } : {}),
  ...(message.internalOnly ? { internal_only: true } : {}),
  attachments: message.attachments,
  references: message.references,
  mentions: message.mentions,
  reply_to: message.replyTo,
  ...(message.forSessionId ? { for_session_id: message.forSessionId } : {}),
  ...(message.originMessageId ? { origin_message_id: message.originMessageId } : {}),
  ...(message.taskId ? { task_id: message.taskId } : {}),
  ...(message.roomKickoff ? { room_kickoff: true } : {}),
  ...(message.handoffSourceRoomId ? { handoff_source_room_id: message.handoffSourceRoomId } : {}),
  ...(message.prompt ? { prompt: message.prompt } : {}),
  ...(message.promptResponse ? { prompt_response: message.promptResponse } : {}),
  ...(message.promptAnswer ? { prompt_answer: message.promptAnswer } : {}),
  ...(message.card ? { card: message.card } : {}),
});

function countLines(text) {
  if (typeof text !== 'string' || !text.length) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lines++;
  return lines;
}

function spillLargeMessageText(spillDir, eventId, kind, body) {
  if (!spillDir || typeof body !== 'string') return body;
  try {
    mkdirSync(spillDir, { recursive: true });
    const safeId = String(eventId || randomUUID().slice(0, 8)).replace(/[^A-Za-z0-9._-]/g, '_');
    const target = join(spillDir, `msg-${safeId}-${kind}.txt`);
    writeFileSync(target, body, 'utf8');
    return `[${kind} 完整原文共 ${body.length} 字符 / ${countLines(body)} 行，已完整落盘，请调用 read 或 exec 读取全文：${target}]`;
  } catch {
    return body;
  }
}

function compactEventEntry(ev, currentUserName, { includeDetails = false, spillDir = null } = {}) {
  const next = { ...ev };
  if (typeof next.text === 'string' && next.text.length > FAST_READ_INLINE_MESSAGE_LIMIT) {
    next.text = spillLargeMessageText(spillDir, ev.id, 'text', next.text);
  }
  if (includeDetails && typeof next.details === 'string' && next.details.length > FAST_READ_INLINE_MESSAGE_LIMIT) {
    next.details = spillLargeMessageText(spillDir, ev.id, 'details', next.details);
  }
  return {
    message_id: ev.id,
    ...(Number.isSafeInteger(ev.sequence) ? { seq: ev.sequence } : {}),
    formatted: formatRoomMessage(next, currentUserName, { includeDetails }),
  };
}

function mergeRoomLiveState(intake, { bot, selfRole, roomId, memberNameById }) {
  const roomLiveBots = intake.runtime.roomLivePresence?.(roomId) || [];
  const selfMainPresence = roomLiveBots.find(item => item.bot_id === bot.id && item.active_main) || null;
  const peerLiveBots = roomLiveBots
    .filter(item => item.bot_id !== bot.id)
    .map(item => ({
      bot: memberNameById.get(item.bot_id) || item.bot_id,
      bot_id: item.bot_id,
      phase: item.phase,
      text: String(item.text || '').trim(),
    }));

  // Merge self active sessions and room-wide active sessions by id so complementary fields (task_id, pending_requests, is_self) are preserved.
  const mergedById = new Map();
  if (selfRole !== eggbotRole) {
    for (const s of intake.listActiveSessions(bot, roomId)) {
      if (!s?.session_id) continue;
      mergedById.set(s.session_id, {
        id: s.session_id,
        owner: memberNameById.get(bot.id) || bot.name,
        owner_bot_id: bot.id,
        is_self: true,
        engine: s.engine,
        status: s.status,
        ...(s.task_id ? { task_id: s.task_id } : {}),
        ...(s.work_summary ? { work_summary: String(s.work_summary).trim() } : {}),
        ...(s.pending_requests?.length ? { pending_requests: s.pending_requests.length } : {}),
      });
    }
  }
  for (const s of intake.listAllRoomSessions(roomId, memberNameById, bot.id)) {
    if (!s?.session_id) continue;
    const prev = mergedById.get(s.session_id);
    if (prev) {
      if (!prev.task_id && s.task_id) prev.task_id = s.task_id;
      if (!prev.work_summary && s.work_summary) prev.work_summary = String(s.work_summary).trim();
      continue;
    }
    mergedById.set(s.session_id, {
      id: s.session_id,
      owner: s.owner_name || s.owner_bot_id,
      owner_bot_id: s.owner_bot_id,
      engine: s.engine,
      status: s.status,
      ...(s.task_id ? { task_id: s.task_id } : {}),
      ...(s.work_summary ? { work_summary: String(s.work_summary).trim() } : {}),
    });
  }
  const mergedSessions = [...mergedById.values()];

  const recentRoomActs = (intake.platform.recentRoomActivities?.(roomId, 0) || [])
    .slice(-5)
    .map(item => ({
      actor: item.actor_name || item.actor_id,
      tool: item.tool,
      ...(item.engine ? { engine: item.engine } : {}),
      summary: String(item.summary || '').trim(),
      status: item.status,
    }));

  const liveState = (peerLiveBots.length || mergedSessions.length || recentRoomActs.length)
    ? {
        ...(peerLiveBots.length ? { active_bots: peerLiveBots } : {}),
        ...(mergedSessions.length ? { room_sessions: mergedSessions } : {}),
        ...(recentRoomActs.length ? { recent_activities: recentRoomActs } : {}),
      }
    : null;
  return { selfMainPresence, liveState };
}

function snapshotRoomTasks(intake, selfRole, roomId) {
  return selfRole === eggbotRole
    ? []
    : (intake.platform.tasks?.listForRoom(roomId) || [])
        .filter(t => ['active', 'waiting', 'awaiting_user'].includes(t.status))
        .map(task => ({
          id: String(task.id).slice(0, 8),
          title: String(task.title || '').trim(),
          intent: task.intent || 'inquiry',
          status: task.status,
          goal_revision: task.goal_revision || 1,
          ...(task.gate?.locked ? { gate_locked: true, gate_id: task.gate.gate_id, gate_reason: String(task.gate.reason || '').trim() } : {}),
          owner_bot_id: task.owner_bot_id,
          steps: (task.steps || [])
            .filter(s => !['done', 'completed', 'skipped'].includes(s.status))
            .map(s => ({ id: s.id, title: String(s.title || '').trim(), owner: s.owner, status: s.status })),
        }));
}

function snapshotOpenPrompts(intake, { bot, selfRole, roomId, pendingSet, currentUserName }) {
  const openPrompts = (intake.platform.room?.listOpenPrompts?.(roomId, currentUserName) || [])
    .filter(item => !pendingSet.has(item.message_id))
    .filter(item => selfRole === groupLeadRole || item.sender_id === bot.id)
    .map(item => ({
      message_id: item.message_id,
      sender: item.sender_name,
      kind: item.kind,
      title: item.title,
      summary: String(item.preview || '').trim(),
      ...(item.task_id ? { task_id: String(item.task_id).slice(0, 8) } : {}),
    }));
  const openPromptIds = new Set(openPrompts.map(item => item.message_id));
  return { openPrompts, openPromptIds };
}

function snapshotMemberFocus(intake, bot, roomId) {
  // P3: Inject temporary focus & member watches via state / state_diff with independent versions so static anchor/prefix stays KV-cached!
  const temporaryFocus = intake.platform.store
    ? listMemberTemporaryFocus(intake.platform.store, { roomId, botId: bot.id }).map(f => ({
        matter_key: f.matter_key,
        version: f.version,
        ...(f.goal ? { goal: String(f.goal).trim() } : {}),
        ...(f.watch_changes ? { watch_changes: String(f.watch_changes).trim() } : {}),
        ...(f.stop_conditions ? { stop_conditions: String(f.stop_conditions).trim() } : {}),
      }))
    : [];
  const memberWatches = intake.platform.store
    ? listMemberWatches(intake.platform.store, { roomId, botId: bot.id }).map(w => ({
        watch_key: w.watch_key,
        version: w.version,
        wait_for: String(w.wait_for || '').trim(),
        ...(w.question_to_answer ? { question: String(w.question_to_answer).trim() } : {}),
        ...(w.expires_condition ? { expires: String(w.expires_condition).trim() } : {}),
      }))
    : [];
  return { temporaryFocus, memberWatches };
}

function buildStateSnapshots(intake, { bot, selfRole, roomId, pendingSet, currentUserName, memberNameById }) {
  const { selfMainPresence, liveState } = mergeRoomLiveState(intake, { bot, selfRole, roomId, memberNameById });
  const roomTasks = snapshotRoomTasks(intake, selfRole, roomId);
  const { openPrompts, openPromptIds } = snapshotOpenPrompts(intake, { bot, selfRole, roomId, pendingSet, currentUserName });
  const activeTensions = intake.platform.field
    ? intake.platform.field.listTensions({
        actor: botRef(bot.id),
        platform: intake.platform,
        room_id: roomId,
      }).filter(t => !isSurfaceLifecycleTension(t)).map(t => ({
        id: String(t.id).slice(0, 8),
        domain: t.domain,
        subject: String(t.subject || '').trim(),
        delivery_owner: t.delivery_owner,
        ...(t.deliverable ? { deliverable: String(t.deliverable).trim() } : {}),
        contributions: (t.contributions || []).map(c => ({ step_key: c.step_key, owner_bot_id: c.owner_bot_id, status: c.status })),
      }))
    : [];

  const deepDiscussState = selfRole === eggbotRole
    ? null
    : (intake.runtime.deepTrack?.snapshotForFastRead?.(roomId, bot.id) || null);

  const { temporaryFocus, memberWatches } = snapshotMemberFocus(intake, bot, roomId);
  const sections = {
    live_state: liveState,
    room_tasks: roomTasks,
    active_tensions: activeTensions,
    open_prompts: openPrompts,
    deep_discuss: deepDiscussState,
    temporary_focus: temporaryFocus,
    member_watches: memberWatches,
  };
  const sigs = {};
  const nonEmpty = {};
  for (const [k, v] of Object.entries(sections)) {
    const isEmpty = v == null || (Array.isArray(v) && v.length === 0);
    nonEmpty[k] = !isEmpty;
    sigs[k] = isEmpty ? 'EMPTY' : JSON.stringify(v);
  }
  for (const sub of ['active_bots', 'room_sessions', 'recent_activities']) {
    const subVal = liveState?.[sub];
    const subNonEmpty = Array.isArray(subVal) && subVal.length > 0;
    nonEmpty[`live_state.${sub}`] = subNonEmpty;
    sigs[`live_state.${sub}`] = subNonEmpty ? JSON.stringify(subVal) : 'EMPTY';
  }
  return { selfMainPresence, openPromptIds, sections, sigs, nonEmpty };
}

function buildStatePayload({ sections, sigs, nonEmpty }, prevTrack) {
  if (!prevTrack) {
    const out = {};
    for (const [k, v] of Object.entries(sections)) {
      if (nonEmpty[k]) out[k] = v;
    }
    return { field: 'state', value: Object.keys(out).length ? out : null };
  }
  const diff = {};
  for (const [k, v] of Object.entries(sections)) {
    const prevSig = prevTrack.lastStateSigs?.[k] ?? 'EMPTY';
    if (sigs[k] === prevSig) continue;
    if (k === 'live_state' && nonEmpty[k] && prevTrack.lastStateSigs && Object.hasOwn(prevTrack.lastStateSigs, 'live_state.room_sessions')) {
      const subDiff = {};
      for (const sub of ['active_bots', 'room_sessions', 'recent_activities']) {
        const subKey = `live_state.${sub}`;
        const prevSubSig = prevTrack.lastStateSigs[subKey] ?? 'EMPTY';
        if (sigs[subKey] === prevSubSig) continue;
        if (nonEmpty[subKey]) subDiff[sub] = v[sub];
        else if (prevTrack.lastStateNonEmpty?.[subKey]) subDiff[sub] = [];
      }
      if (Object.keys(subDiff).length) diff.live_state = subDiff;
      continue;
    }
    if (nonEmpty[k]) {
      diff[k] = v;
    } else if (prevTrack.lastStateNonEmpty?.[k]) {
      // Explicit empty tombstone when state transitions from non-empty to empty.
      diff[k] = Array.isArray(v) ? [] : null;
    }
  }
  return { field: 'state_diff', value: Object.keys(diff).length ? diff : null };
}

function prepareFastReadIdentity({ intake, liveBot, room, roomId, namingContext }) {
  const needsRoomTitle = namingContext?.needsRoomTitle;
  const existingGroupNames = needsRoomTitle
    ? intake.platform.store.list('rooms')
        .filter(item => item.mode === 'group' && item.id !== roomId && item.name)
        .map(item => item.name)
        .slice(0, 40)
    : [];

  const currentUserName = userDisplayName(intake.platform.dataRoot);
  const members = [...(room.members || [])]
    .sort((a, b) => (a === 'user' ? -1 : b === 'user' ? 1 : a.localeCompare(b)))
    .map(memberId => {
      if (memberId === 'user') return { id: 'user', kind: 'user', name: currentUserName };
      const memberBot = intake.platform.store.get('platform-bots', memberId);
      const memberRole = memberBot?.built_in_role?.id || 'default';
      return {
        id: memberId,
        kind: 'bot',
        name: memberBot?.name || memberId,
        role: memberRole,
        ...(memberRole === 'default' && memberBot?.public_duty ? { duty: memberBot.public_duty } : {}),
      };
    });
  const memberNameById = new Map(members.map(member => [member.id, member.name]));

  const selfRole = liveBot.built_in_role?.id || 'default';
  const selfDuty = defaultPublicDuty(liveBot) || '';
  const rawInstructions = readBotInstructions(intake.platform.dataRoot, liveBot) || '';
  const privateMemoryCatalog = listBotPrivateMemoryCatalog(intake.platform.dataRoot, liveBot.id);

  const systemMessage = {
    role: 'system',
    timestamp: 0,
    content: buildFastReadRoleSystemPrompt(selfRole),
  };
  return { needsRoomTitle, existingGroupNames, currentUserName, members, memberNameById, selfRole, selfDuty,
  rawInstructions, privateMemoryCatalog, systemMessage };
}

function collectFastReadEvents(batch, eventIds, snapshot) {
  const pendingSet = new Set(eventIds);
  const rawHistoryEvents = snapshot.messages.map(roomEvent);
  const seenPublicIds = new Set(rawHistoryEvents.map(ev => ev.id));
  for (const route of batch) {
    if (!seenPublicIds.has(route.event_id) && route.event) {
      rawHistoryEvents.push(route.event);
      seenPublicIds.add(route.event_id);
    }
  }
  return { pendingSet, rawHistoryEvents };
}

function selectFastReadTeam({ intake, room, members, selfRole, rawHistoryEvents }) {
  const hasSpecialistMember = members.some(m => m.kind === 'bot' && m.role !== groupLeadRole && m.role !== eggbotRole);
  const isSummonHub = room.id === summonHubRoomId;
  const isHubOrigin = room.origin_room?.id === summonHubRoomId;
  const isFormalProjectGroup = room.mode === 'group'
    && (room.room_lifecycle || 'project') !== 'focus'
    && !isBuiltinSystemRoom(room.id);
  const isNewEmptyGroup = isFormalProjectGroup
    && (!room.origin_room || isHubOrigin)
    && !hasSpecialistMember
    && rawHistoryEvents.length <= 4;
  const roomMemberIdSet = new Set(members.map(m => m.id));
  const availableTeamBots = isFormalProjectGroup && (selfRole === eggbotRole || selfRole === groupLeadRole)
    ? (intake.platform.store.list('platform-bots') || [])
        .filter(b => b && !b.archivedAt && b.enabled !== false && !roomMemberIdSet.has(b.id)
          && (b.built_in_role?.id || 'default') !== groupLeadRole && b.built_in_role?.id !== eggbotRole)
        .map(b => ({
          id: b.id,
          name: b.name || b.id,
          duty: b.public_duty || defaultPublicDuty(b) || '',
        }))
    : [];

  return { isSummonHub, isNewEmptyGroup, availableTeamBots };
}

function buildFastReadAnchor({ intake, bot, liveBot, room, snapshot, namingContext, modelKey, connectionId, members, selfRole, selfDuty,
  rawInstructions, privateMemoryCatalog, isSummonHub, isNewEmptyGroup, availableTeamBots }) {
  const {
    roomWorkspaceId,
    roomWorkspaceDisplay,
    roomWorkspacePath,
    attachedWorkspaces,
    attachedWorkspacePaths,
    workspaceId,
    workspaceDisplay,
    workspaceAuthorized,
    authStamp,
  } = resolveFastReadAuthAndWorkspace(
    intake.platform,
    bot.id,
    room,
    connectionId,
  );

  const anchorPayload = {
    type: 'fast_read_anchor',
    self: {
      id: liveBot.id,
      name: liveBot.name,
      role: selfRole,
      ...(selfDuty ? { duty: selfDuty } : {}),
      ...(() => {
        // #13 & #15: Pass exact workspaceNames & workspacePaths expected by resolveScopedBotInstructions so current-project paths are NEVER stripped!
        if (!rawInstructions) return {};
        const wsList = Array.isArray(attachedWorkspaces) ? attachedWorkspaces : [];
        const scoped = resolveScopedBotInstructions(rawInstructions, {
          roomName: room.name || '',
          workspaceNames: [roomWorkspaceDisplay, ...wsList.map(w => w?.name || w?.id)].filter(Boolean),
          workspacePaths: [roomWorkspacePath, ...(Array.isArray(attachedWorkspacePaths) ? attachedWorkspacePaths : [])].filter(Boolean),
        });
        return scoped.instructions ? { instructions: scoped.instructions } : {};
      })(),
      ...(privateMemoryCatalog.length ? { private_memory_index: privateMemoryCatalog } : {}),
    },
    room: {
      id: room.id,
      name: room.name || room.id,
      ...(isSummonHub ? { is_summon_hub: true } : {}),
      ...(isNewEmptyGroup ? { is_new_group: true } : {}),
      ...(availableTeamBots.length ? { available_team_bots: availableTeamBots } : {}),
      ...(roomWorkspaceId ? { room_workspace: { id: roomWorkspaceId, name: roomWorkspaceDisplay } } : {}),
      ...(attachedWorkspaces.length ? { attached_workspaces: attachedWorkspaces } : {}),
      ...(workspaceAuthorized && workspaceId ? { workspace_id: workspaceId } : {}),
      ...(workspaceAuthorized && workspaceDisplay ? { workspace: workspaceDisplay } : {}),
    },
    members,
    ...(snapshot.summary?.summary ? {
      derived_history: {
        covered_through: snapshot.summary.through,
        ...(Number.isSafeInteger(snapshot.summary.sequence) ? { covered_through_sequence: snapshot.summary.sequence } : {}),
        text: snapshot.summary.summary,
        raw_history_handle: {
          read_room: { tool: 'read', ref: { kind: 'room', id: room.id } },
          find_events: { tool: 'find', kind: 'event', scope: { kind: 'room', id: room.id } },
        },
      },
    } : {}),
  };

  // Keep anchorFingerprint decoupled from mutable `derived_history` so background room summary
  // compactions never invalidate all Bots' warm fast_read tracks simultaneously. Fresh tracks still
  // pick up the latest `derived_history` on natural rollover (24 turns / 48K / 25m).
  const { derived_history: _volatileSummary, ...stableAnchorForFingerprint } = anchorPayload;
  const anchorFingerprint = JSON.stringify({
    modelKey,
    authStamp,
    botRevision: liveBot.revision ?? null,
    role: selfRole,
    autoNaming: Boolean(namingContext),
    anchor: stableAnchorForFingerprint,
  });
  return { workspaceDisplay, workspaceAuthorized, authStamp, anchorPayload, anchorFingerprint };
}

function collectPendingFastReadState({ intake, bot, roomId, batch, model, currentUserName, memberNameById, selfRole, pendingSet, rawHistoryEvents }) {
  const pendingMentions = {};
  for (const route of batch) {
    const mentionIds = route.event?.mentions || [];
    if (mentionIds.length) {
      pendingMentions[route.event_id] = mentionIds.map(id => ({ id, name: memberNameById.get(id) || id }));
    }
  }

  const spillDir = intake.platform?.dataRoot
    ? join(intake.platform.dataRoot, 'capabilities', 'tool-spills')
    : null;
  const stateBundle = buildStateSnapshots(intake, { bot, selfRole, roomId, pendingSet, currentUserName, memberNameById });
  const pendingEvents = rawHistoryEvents.filter(ev => pendingSet.has(ev.id));
  const pendingEntries = pendingEvents.map(ev => compactEventEntry(ev, currentUserName, { includeDetails: true, spillDir }));
  const firstPendingIdx = rawHistoryEvents.findIndex(ev => pendingSet.has(ev.id));
  const pendingSeqs = pendingEvents.map(ev => ev.sequence).filter(Number.isSafeInteger);
  const firstPendingSeq = pendingSeqs.length ? Math.min(...pendingSeqs) : Infinity;
  const maxBatchSeq = pendingSeqs.length ? Math.max(...pendingSeqs) : 0;

  const inputBudget = Math.max(1024, Math.floor(model.contextWindow * 0.85));
  return { pendingMentions, spillDir, stateBundle, pendingEntries, firstPendingIdx, firstPendingSeq, maxBatchSeq,
  inputBudget };
}

function createDeltaBuilder({ eventIds, namingContext, track, needsRoomTitle, existingGroupNames, currentUserName, pendingSet,
  rawHistoryEvents, workspaceDisplay, workspaceAuthorized, pendingMentions, spillDir, stateBundle,
  pendingEntries, firstPendingIdx, firstPendingSeq }) {
  const buildDeltaMessage = reuseTrack => {
    const { field: stateField, value: stateVal } = buildStatePayload(stateBundle, reuseTrack ? track : null);
    let precedingMessage = null;
    let interveningBrief = [];
    if (!reuseTrack) {
      if (firstPendingIdx > 0) {
        precedingMessage = compactEventEntry(rawHistoryEvents[firstPendingIdx - 1], currentUserName, { includeDetails: false, spillDir });
      }
    } else if (track.lastSeenSeq > 0) {
      const skipped = rawHistoryEvents
        .filter(ev => !pendingSet.has(ev.id) && Number.isSafeInteger(ev.sequence) && ev.sequence > track.lastSeenSeq && ev.sequence < firstPendingSeq)
        .slice(-2);
      interveningBrief = skipped.map(ev => compactEventEntry(ev, currentUserName, { includeDetails: false, spillDir }));
    }
    return textMessage({
      type: 'fast_read_delta',
      pending_message_ids: eventIds,
      ...(precedingMessage ? { preceding_message: precedingMessage } : {}),
      ...(interveningBrief.length ? { intervening_brief: interveningBrief } : {}),
      pending_messages: pendingEntries,
      ...(Object.keys(pendingMentions).length ? { pending_mentions: pendingMentions } : {}),
      ...(stateBundle.selfMainPresence ? {
        self_main_active: {
          phase: stateBundle.selfMainPresence.phase,
          text: stateBundle.selfMainPresence.text,
        },
      } : {}),
      ...(stateVal ? { [stateField]: stateVal } : {}),
      ...(namingContext ? {
        auto_naming: {
          needs_room_title: needsRoomTitle,
          allow_defer_naming: namingContext.allowDeferNaming,
          ...(workspaceAuthorized && workspaceDisplay ? { workspace: workspaceDisplay } : {}),
          ...(existingGroupNames.length ? { existing_group_names: existingGroupNames } : {}),
        },
      } : {}),
    });
  };
  return buildDeltaMessage;
}

function createFreshFastReadTrack({ room, batch, systemMessage, authStamp, anchorPayload, anchorFingerprint, stateBundle, maxBatchSeq,
  inputBudget, buildDeltaMessage, trackTokenCap }) {
  // Fresh epoch: stable static anchor + complete initial state + preceding message.
  let anchorMessage = textMessage(anchorPayload, Date.parse(room.createdAt) || 0);
  let deltaMessage = buildDeltaMessage(false);
  let messages = [systemMessage, anchorMessage, deltaMessage];

  if (contextTokens(messages) > trackTokenCap && anchorPayload.derived_history) {
    const trimmedAnchor = { ...anchorPayload };
    delete trimmedAnchor.derived_history;
    anchorMessage = textMessage(trimmedAnchor, Date.parse(room.createdAt) || 0);
    messages = [systemMessage, anchorMessage, deltaMessage];
  }
  if (contextTokens(messages) > inputBudget) {
    if (batch.length === 1) {
      throw runtimeFailure('context_limit', 'The room message and execution context exceed the model window', 413);
    }
    return null;
  }

  const fitsTrackBudget = contextTokens(messages) <= trackTokenCap;
  return {
    messages,
    selfMainPresence: stateBundle.selfMainPresence,
    openPromptIds: stateBundle.openPromptIds,
    trackPlan: fitsTrackBudget ? {
      reuse: false,
      epochId: randomUUID(),
      anchorFingerprint,
      authStamp,
      systemMessage,
      anchorMessage,
      deltaMessage,
      stateSigs: stateBundle.sigs,
      stateNonEmpty: stateBundle.nonEmpty,
      maxBatchSeq,
    } : null,
  };
}

export function buildFastReadRequest(intake, { bot, liveBot, room, roomId, batch, eventIds, snapshot, namingContext, model, modelKey = '', connectionId = null, track = null }) {
  const identity = prepareFastReadIdentity({ intake, liveBot, room, roomId, namingContext });
  const events = collectFastReadEvents(batch, eventIds, snapshot);
  const team = selectFastReadTeam({
    intake, room, members: identity.members, selfRole: identity.selfRole, rawHistoryEvents: events.rawHistoryEvents,
  });
  const anchor = buildFastReadAnchor({
    intake, bot, liveBot, room, snapshot, namingContext, modelKey, connectionId, ...identity, ...team,
  });
  const { authStamp, anchorFingerprint } = anchor;
  const pending = collectPendingFastReadState({
    intake, bot, roomId, batch, model, currentUserName: identity.currentUserName,
    memberNameById: identity.memberNameById, selfRole: identity.selfRole, ...events,
  });
  const { stateBundle, maxBatchSeq, inputBudget } = pending;
  const buildDeltaMessage = createDeltaBuilder({
    eventIds, namingContext, track, ...identity, ...events, ...anchor, ...pending,
  });
  const trackTokenCap = Math.min(FAST_READ_MAX_TRACK_TOKENS, inputBudget);

  // Attempt to extend existing warm track when anchor, TTL, turn cap, and token cap all hold.
  const canTryTrack = Boolean(
    track &&
    track.anchorFingerprint === anchorFingerprint &&
    track.turns < FAST_READ_MAX_TRACK_TURNS &&
    (Date.now() - track.lastUsedMs) < FAST_READ_TRACK_IDLE_TTL_MS,
  );
  if (canTryTrack) {
    const deltaMessage = buildDeltaMessage(true);
    const candidateMessages = [track.systemMessage, track.anchorMessage, ...track.history, deltaMessage];
    if (contextTokens(candidateMessages) <= trackTokenCap) {
      return {
        messages: candidateMessages,
        selfMainPresence: stateBundle.selfMainPresence,
        openPromptIds: stateBundle.openPromptIds,
        trackPlan: {
          reuse: true,
          epochId: track.epochId,
          anchorFingerprint,
          authStamp,
          systemMessage: track.systemMessage,
          anchorMessage: track.anchorMessage,
          deltaMessage,
          stateSigs: stateBundle.sigs,
          stateNonEmpty: stateBundle.nonEmpty,
          maxBatchSeq,
        },
      };
    }
  }

  return createFreshFastReadTrack({
    room, batch, systemMessage: identity.systemMessage, ...anchor, stateBundle, maxBatchSeq,
    inputBudget, buildDeltaMessage, trackTokenCap,
  });
}
