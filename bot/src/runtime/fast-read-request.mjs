import { listBotMemoryItems, readBotInstructions } from '../../../capabilities/bot-management/folders.mjs';
import { botMaintenanceRoomId, defaultPublicDuty, eggbotRole, groupLeadRole, isBuiltinSystemRoom, summonHubRoomId } from '../../../capabilities/bot-management/roles.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { buildFastReadSystemPrompt } from './fast-read-decision.mjs';
import { auxiliaryOutputBudget } from '../agent/model.mjs';
import { contextTokens, roomChatMessage, textMessage } from '../context/projection.mjs';
import { runtimeFailure, botRef } from '../storage/runtime-records.mjs';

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
  ...(message.prompt ? { prompt: message.prompt } : {}),
  ...(message.promptResponse ? { prompt_response: message.promptResponse } : {}),
  ...(message.promptAnswer ? { prompt_answer: message.promptAnswer } : {}),
  ...(message.card ? { card: message.card } : {}),
});

export function buildFastReadRequest(intake, { bot, liveBot, room, roomId, batch, eventIds, snapshot, namingContext, model }) {
  const needsRoomTitle = namingContext?.needsRoomTitle;
  const existingGroupNames = needsRoomTitle
    ? intake.platform.store.list('rooms')
        .filter(item => item.mode === 'group' && item.id !== roomId && item.name)
        .map(item => item.name)
        .slice(0, 40)
    : [];

  const currentUserName = userDisplayName(intake.platform.dataRoot);
  const members = [...(room.members || [])].sort((a, b) => (a === 'user' ? -1 : b === 'user' ? 1 : a.localeCompare(b))).map(memberId => {
    if (memberId === 'user') return { id: 'user', kind: 'user', name: currentUserName };
    const memberBot = intake.platform.store.get('platform-bots', memberId);
    const memberRole = memberBot?.built_in_role?.id || 'default';
    return {
      id: memberId,
      kind: 'bot',
      name: memberBot?.name || memberId,
      role: memberRole,
      ...(memberRole === 'default' && memberBot?.public_duty ? { duty: memberBot.public_duty.slice(0, 64) } : {}),
    };
  });
  const selfRole = liveBot.built_in_role?.id || 'default';
  const selfDuty = defaultPublicDuty(liveBot) || '';
  const rawInstructions = readBotInstructions(intake.platform.dataRoot, liveBot) || '';
  const memoryTopics = listBotMemoryItems(intake.platform.dataRoot, liveBot.id).slice(0, 8).map(item => item.item_id);
  const systemMessage = {
    role: 'system',
    timestamp: Date.parse(room.createdAt) || 0,
    content: buildFastReadSystemPrompt({
      bot: liveBot,
      role: selfRole,
      duty: selfDuty,
      instructions: rawInstructions.slice(0, 320),
      memoryTopics,
    }),
  };
  const prefix = snapshot.summary
    ? [textMessage({
        type: 'derived_history',
        room: roomId,
        covered_through: snapshot.summary.through,
        text: snapshot.summary.summary,
      }, snapshot.summary.time)]
    : [];
  const pendingSet = new Set(eventIds);
  const compactEventForFastRead = ev => {
    const limit = pendingSet.has(ev.id) ? 260 : 100;
    const next = { ...ev };
    if (typeof next.text === 'string' && next.text.length > limit) {
      next.text = `${next.text.slice(0, limit)}…`;
    }
    if (typeof next.details === 'string' && next.details.length > limit) {
      next.details = `${next.details.slice(0, limit)}…`;
    }
    return next;
  };
  const rawHistoryEvents = snapshot.messages.map(roomEvent);
  const seenPublicIds = new Set(rawHistoryEvents.map(ev => ev.id));
  for (const route of batch) {
    if (!seenPublicIds.has(route.event_id) && route.event) {
      rawHistoryEvents.push(route.event);
      seenPublicIds.add(route.event_id);
    }
  }
  // Keep at most the 1 immediately preceding non-pending message (concise) plus all pending messages.
  const firstPendingIdx = rawHistoryEvents.findIndex(ev => pendingSet.has(ev.id));
  const sliceStart = firstPendingIdx > 1 ? firstPendingIdx - 1 : 0;
  const publicMessages = rawHistoryEvents.slice(sliceStart).map(ev => ({
    ...roomChatMessage(compactEventForFastRead(ev), currentUserName, { includeDetails: pendingSet.has(ev.id) }),
    public_event_id: ev.id,
  }));
  const activeSessions = selfRole === eggbotRole ? [] : intake.listActiveSessions(bot, roomId);
  const roomTasks = selfRole === eggbotRole
    ? []
    : (intake.platform.tasks?.listForRoom(roomId) || [])
        .filter(t => ['active', 'waiting', 'cooling_down', 'awaiting_user'].includes(t.status));
  const openPrompts = (intake.platform.room?.listOpenPrompts?.(roomId, currentUserName) || [])
    .filter(item => !pendingSet.has(item.message_id))
    .filter(item => selfRole === groupLeadRole || item.sender_id === bot.id)
    .slice(0, 6);
  const openPromptIds = new Set(openPrompts.map(item => item.message_id));
  const roomTensions = intake.platform.field
    ? intake.platform.field.listTensions({
        actor: botRef(bot.id),
        platform: intake.platform,
        room_id: roomId,
      }).slice(0, 5).map(t => ({
        id: t.id,
        domain: t.domain,
        subject: t.subject,
        delivery_owner: t.delivery_owner,
        deliverable: t.deliverable || undefined,
        contributions: (t.contributions || []).map(c => ({ step_key: c.step_key, owner_bot_id: c.owner_bot_id, status: c.status })),
      }))
    : [];
  const memberNameById = new Map(members.map(member => [member.id, member.name]));
  const roomLiveBots = (intake.runtime.roomLivePresence?.(roomId) || []);
  const selfMainPresence = roomLiveBots.find(item => item.bot_id === bot.id && item.active_main) || null;
  const peerLiveBots = roomLiveBots.filter(item => item.bot_id !== bot.id);
  const allRoomSessions = intake.listAllRoomSessions(roomId, memberNameById);
  const recentRoomActs = (intake.platform.recentRoomActivities?.(roomId, 0) || [])
    .slice(-6)
    .map(item => ({
      actor_id: item.actor_id,
      actor_name: item.actor_name,
      tool: item.tool,
      ...(item.engine ? { engine: item.engine } : {}),
      summary: item.summary,
      status: item.status,
    }));
  const roomLiveState = (peerLiveBots.length || allRoomSessions.length || recentRoomActs.length)
    ? {
        ...(peerLiveBots.length ? { active_bots: peerLiveBots } : {}),
        ...(allRoomSessions.length ? { room_sessions: allRoomSessions } : {}),
        ...(recentRoomActs.length ? { recent_activities: recentRoomActs } : {}),
      }
    : null;
  const pendingMentions = {};
  for (const route of batch) {
    const mentionIds = route.event?.mentions || [];
    if (mentionIds.length) {
      pendingMentions[route.event_id] = mentionIds.map(id => ({ id, name: memberNameById.get(id) || id }));
    }
  }
  const hasSpecialistMember = members.some(m => m.kind === 'bot' && m.role !== groupLeadRole && m.role !== eggbotRole);
  const isSummonHub = room.id === summonHubRoomId;
  const isNewEmptyGroup = room.mode === 'group'
    && !isBuiltinSystemRoom(room.id)
    && !room.origin_room
    && !hasSpecialistMember
    && rawHistoryEvents.length <= 4;
  const roomMemberIdSet = new Set(members.map(m => m.id));
  const availableTeamBots = isNewEmptyGroup && (selfRole === eggbotRole || selfRole === groupLeadRole)
    ? (intake.platform.store.list('platform-bots') || [])
        .filter(b => b && !b.archivedAt && b.enabled !== false && !roomMemberIdSet.has(b.id)
          && (b.built_in_role?.id || 'default') !== groupLeadRole && b.built_in_role?.id !== eggbotRole)
        .slice(0, 16)
        .map(b => ({
          id: b.id,
          name: b.name || b.id,
          duty: (b.public_duty || defaultPublicDuty(b) || '').slice(0, 64),
        }))
    : [];
  const tail = textMessage({
    type: 'fast_read_batch',
    self: {
      id: liveBot.id,
      name: liveBot.name,
      role: selfRole,
    },
    room: {
      id: room.id,
      name: room.name || room.id,
      ...(isSummonHub ? { is_summon_hub: true } : {}),
      ...(isNewEmptyGroup ? { is_new_group: true } : {}),
      ...(availableTeamBots.length ? { available_team_bots: availableTeamBots } : {}),
      ...(room.workspace?.name || room.workspace?.path ? { workspace: room.workspace.name || room.workspace.path } : {}),
    },
    members,
    pending_message_ids: eventIds,
    ...(Object.keys(pendingMentions).length ? { pending_mentions: pendingMentions } : {}),
    ...(activeSessions.length ? { active_sessions: activeSessions } : {}),
    ...(roomLiveState ? { room_live_state: roomLiveState } : {}),
    ...(selfMainPresence ? { self_main_active: { phase: selfMainPresence.phase, text: selfMainPresence.text } } : {}),
    ...(roomTasks.length ? {
      room_tasks: roomTasks.map(task => ({
        id: String(task.id).slice(0, 8),
        title: task.title,
        intent: task.intent || 'inquiry',
        status: task.status,
        ...(task.status_label ? { status_label: task.status_label } : {}),
        ...(task.runtime_status ? { runtime_status: task.runtime_status } : {}),
        owner_bot_id: task.owner_bot_id,
        progress: task.progress,
        steps: (task.steps || [])
          .filter(s => !['done', 'completed', 'skipped'].includes(s.status))
          .map(s => ({ id: s.id, title: s.title, owner: s.owner, status: s.status })),
      })),
    } : {}),
    ...(roomTensions.length ? { active_tensions: roomTensions } : {}),
    ...(openPrompts.length ? {
      open_prompts: openPrompts.map(item => ({
        message_id: item.message_id,
        sender: item.sender_name,
        kind: item.kind,
        title: item.title,
        summary: item.preview,
        ...(item.task_id ? { task_id: String(item.task_id).slice(0, 8) } : {}),
      })),
    } : {}),
    ...(namingContext ? {
      auto_naming: {
        needs_room_title: needsRoomTitle,
        allow_defer_naming: namingContext.allowDeferNaming,
        ...(room.workspace?.name || room.workspace?.path ? { workspace: room.workspace.name || room.workspace.path } : {}),
        ...(existingGroupNames.length ? { existing_group_names: existingGroupNames } : {}),
      },
    } : {}),
  });

  const baseTarget = Math.max(512, eventIds.length * 160 + 256);
  const maxTokens = auxiliaryOutputBudget(model, {
    targetOutputTokens: baseTarget,
    reasoningHeadroom: 4096,
    cap: Math.max(8192, baseTarget),
  });
  const physicalBudget = Math.floor(model.contextWindow * 0.85);
  const inputBudget = Math.max(1024, Math.min(physicalBudget, model.contextWindow - maxTokens - 512));
  let keptPrefix = prefix;
  let keptPublic = publicMessages;
  const isPending = message => pendingSet.has(message.public_event_id);
  while (contextTokens([systemMessage, ...keptPrefix, ...keptPublic, tail]) > inputBudget) {
    const nonPendingCount = keptPublic.findIndex(isPending);
    const removable = nonPendingCount === -1 ? keptPublic.length : nonPendingCount;
    if (removable > 0) {
      const dropCount = Math.max(1, Math.floor(removable / 2));
      keptPublic = keptPublic.slice(dropCount);
      continue;
    }
    if (keptPrefix.length) {
      keptPrefix = [];
      continue;
    }
    const originals = keptPublic.filter(isPending);
    if (originals.length < keptPublic.length) {
      keptPublic = originals;
      continue;
    }
    if (batch.length === 1) throw runtimeFailure('context_limit', 'The room message and execution context exceed the model window', 413);
    return null;
  }
  const messages = [systemMessage, ...keptPrefix, ...keptPublic, tail];
  return { messages, maxTokens, keptPublic, selfMainPresence, openPromptIds };
}
