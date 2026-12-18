import { summonHubRoomId } from '../bot-management/roles.mjs';
import { idOf, identity, reject } from './contract.mjs';

const normalize = (value, kind) => typeof value === 'string' ? { kind, id: value } : value;

function normalizeReplyForDedup(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function extractNumericTokens(text) {
  const matches = String(text || '').match(/\d+(?:\.\d+)?%?/g) || [];
  return matches.join('|');
}

function bigramSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 4 || b.length < 4) return a === b ? 1 : 0;
  const grams = s => {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const sa = grams(a);
  const sb = grams(b);
  let overlap = 0;
  for (const g of sa) if (sb.has(g)) overlap++;
  const union = sa.size + sb.size - overlap;
  return union > 0 ? overlap / union : 0;
}

export class RoomMessageTool {
  constructor({ store, calls, tasks, resources, deliveries, nerves, visibility, resourceSource,
    getRoom, getRuntime, isSurfaceMuted, surfaceToSummon }) {
    Object.assign(this, { store, calls, tasks, resources, deliveries, nerves, visibility,
      resourceSource, getRoom, getRuntime, isSurfaceMuted, surfaceToSummon });
  }

  #findRecentDuplicateReply(roomId, actor, args, context) {
    if (actor.kind !== 'bot') return null;
    if (args.prompt || args.awaiting_reply === true || args.attachments?.length || args.references?.length || args.card) return null;
    const rawText = typeof args.text === 'string' ? args.text.trim() : '';
    const rawDetails = typeof args.details === 'string' ? args.details.trim() : '';
    if (!rawText || rawDetails) return null;
    const roomSvc = this.getRoom?.();
    if (!roomSvc?.recentMessages) return null;
    let recent = [];
    try { recent = roomSvc.recentMessages(roomId, actor.id, 12) || []; } catch { return null; }
    if (!recent.length) return null;
    // Only consider messages AFTER the latest user message (so if the user asked again, always allow answering!)
    const sorted = [...recent].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
    let lastUserIdx = -1;
    for (let i = sorted.length - 1; i >= 0; i--) {
      if (sorted[i]?.senderId === 'user') { lastUserIdx = i; break; }
    }
    const sinceUser = sorted.slice(lastUserIdx + 1);
    const hasFreshReceiptTrigger = Array.isArray(context.origin?.event_ids) && context.origin.event_ids.some(evId => {
      const ev = this.store.get('platform-events', evId);
      return ev && ['call.receipt', 'wakeup.time', 'external.event', 'goal.gate_approved'].includes(ev.type);
    });
    if (hasFreshReceiptTrigger) return null;
    const extractPolarityTokens = text => (String(text || '').match(/(?:不建议|不要|不能|不可|不行|不对|别|勿|暂停|先停|停止|取消|拒绝|反对|否决|改为|换成|不同意|不赞成|\b(?:not|no|don't|do not|never|stop|cancel|reject|disagree|instead)\b)/gi) || [])
      .map(s => s.toLowerCase())
      .join('|');
    const nextNorm = normalizeReplyForDedup(rawText);
    const nextNums = extractNumericTokens(rawText);
    const nextPolarity = extractPolarityTokens(rawText);
    const nextReplyTo = args.reply_to ? (typeof args.reply_to === 'string' ? args.reply_to : args.reply_to.id || null) : null;
    const nextTaskId = args.task_id || null;
    const nextMentions = Array.isArray(args.mentions)
      ? [...new Set(args.mentions.map(m => (typeof m === 'string' ? m : m?.id)).filter(Boolean))].sort().join(',')
      : '';
    if (!nextNorm) return null;
    const nowMs = Date.now();
    for (let i = sinceUser.length - 1; i >= 0; i--) {
      const prev = sinceUser[i];
      if (!prev || prev.senderId !== actor.id || prev.internalOnly || prev.prompt || prev.details) continue;
      const prevMs = Date.parse(prev.createdAt || '');
      if (Number.isFinite(prevMs) && nowMs - prevMs > 5 * 60_000) continue;
      // #16: Different reply target, different task, different mentions, numeric change, OR polarity/negation change is NEVER a duplicate!
      if ((prev.replyTo || null) !== nextReplyTo) continue;
      if ((prev.taskId || null) !== nextTaskId) continue;
      const prevMentions = Array.isArray(prev.mentions) ? [...new Set(prev.mentions)].sort().join(',') : '';
      if (prevMentions !== nextMentions) continue;
      const prevNorm = normalizeReplyForDedup(prev.content || '');
      const prevNums = extractNumericTokens(prev.content || '');
      const prevPolarity = extractPolarityTokens(prev.content || '');
      if (nextNums !== prevNums || nextPolarity !== prevPolarity) continue;
      if (nextNorm === prevNorm || bigramSimilarity(nextNorm, prevNorm) >= 0.90) {
        return prev;
      }
    }
    return null;
  }

  send(args, context, call) {
    const { actor } = context;
    const id = idOf(args.to, 'room');
    const space = { kind: 'room', id };
    if (actor.kind === 'bot' && (context.session || !context.conversation || context.conversation.kind !== 'room' || context.conversation.session_id)) {
      reject('room_send_forbidden', 'Only the Bot’s main Room conversation can publish messages to a Room', 403);
    }
    if (!this.visibility.canReadSpace(actor, space, context)) {
      reject('room_forbidden', `You are not a member of room "${id}" and cannot send there.`, 403);
    }
    if (actor.kind === 'bot' && context.conversation?.space?.kind === 'bot') {
      const check = this.nerves?.canSendProactiveRoomMessage?.(id, null);
      if (check && !check.allowed) {
        reject('proactive_send_blocked', `Outbound proactive room message blocked (${check.reason}); update attention-field or record_idea silently instead.`, 409);
      }
    }
    const existingDuplicate = this.#findRecentDuplicateReply(id, actor, args, context);
    if (existingDuplicate) {
      this.calls.bind(call.id, { target: space });
      return {
        sent: true,
        deduplicated: true,
        duplicate_of_message_id: existingDuplicate.id,
        message: existingDuplicate,
        deliveries: [],
        note: '本群在当前用户消息后已发出过内容等价的答复且关键数值未变，已返回既有回执避免重复发言；如有新数字、新证据或不同意见，请明确写出变化点。',
      };
    }
    const attachments = args.attachments?.map(ref => normalize(ref, 'file'));
    if (context.session) for (const ref of [...(attachments || []), ...(args.references || [])]) {
      if (!this.visibility.canReadReference(ref, context)) reject('share_forbidden', 'A reference is outside this Session’s resource scope', 403);
    }
    if (actor.kind === 'bot') this.resources.acquire('message', this.resourceSource(context), { id: call.id }).finish();
    this.calls.bind(call.id, { target: space });
    const sameRoomRun = actor.kind === 'bot' && context.conversation?.kind === 'room' && context.conversation.space?.id === id;
    let sendTaskId = args.task_id;
    if (!sendTaskId && actor.kind === 'bot') {
      const liveTasks = this.tasks.listForRoom(id).filter(t => ['active', 'waiting'].includes(t.status));
      const ownedLive = liveTasks.filter(t => t.owner_bot_id === actor.id);
      if (ownedLive.length === 1) sendTaskId = ownedLive[0].id;
      else if (liveTasks.length === 1) sendTaskId = liveTasks[0].id;
    }
    const reminderCard = this.#reminder(id, args, context);
    const sendResult = this.getRoom().send(id, {
      ...args,
      ...(reminderCard ? { card: reminderCard } : {}),
      ...(sendTaskId ? { task_id: sendTaskId } : {}),
      attachments,
      reply_to: normalize(args.reply_to, 'event'),
      origin_message_id: args.origin_message_id ? normalize(args.origin_message_id, 'event') : undefined,
      mentions: args.mentions?.map(value => identity(value).id),
      clientId: context.clientId,
    }, actor.id, {
      callId: call.id,
      ...(sameRoomRun && Number.isSafeInteger(context.origin?.seen_room_sequence) ? {
        expectedSequence: context.origin.seen_room_sequence,
        ownRunCallIds: context.origin.own_run_send_call_ids,
      } : {}),
    });
    this.#closePrompts(id, args, actor, sendResult);
    this.#backfillProposalMessageId(id, actor, context, sendResult);
    this.#relay(id, args, context, sendResult);
    return this.#report(id, args, context, sendResult);
  }

  #backfillProposalMessageId(roomId, actor, context, sendResult) {
    const msg = sendResult?.message;
    const runId = context?.origin?.run_id || null;
    if (!msg?.id || msg.internalOnly || actor?.kind !== 'bot' || !runId || !this.store) return;
    try {
      const proposals = (this.store.list('cognition-decisions') || []).filter(d =>
        d && d.decision_type === 'proposal'
        && d.room_id === roomId
        && !d.public_message_id
        && d.proposed_by_bot_id === actor.id
        && d.proposed_turn_id === runId,
      );
      if (!proposals.length) return;
      const nowIso = new Date().toISOString();
      for (const prop of proposals) {
        this.store.save('cognition-decisions', {
          id: prop.id,
          public_message_id: msg.id,
          updated_at: nowIso,
        });
      }
    } catch {}
  }

  #reminder(id, args, context) {
    const { actor } = context;
    let reminderCard = null;
    if (actor.kind === 'bot' && id === summonHubRoomId && typeof args.text === 'string' && args.text.trim() && !args.prompt && Array.isArray(context.origin?.event_ids)) {
      const timeEvent = context.origin.event_ids
        .map(evId => this.store.get('platform-events', evId))
        .find(ev => ev?.type === 'wakeup.time');
      if (timeEvent) {
        const matchedWakeup = this.store.list('platform-wakeups').find(w => w.last_event_id === timeEvent.id);
        reminderCard = {
          kind: 'reminder',
          title: '提醒',
          summary: args.text.trim().slice(0, 1200),
          badge: '提醒',
          status: 'open',
          ...(matchedWakeup?.id ? { wakeup_id: matchedWakeup.id } : {}),
          ...(matchedWakeup?.created_at || timeEvent.scheduled_at ? { created_from_at: matchedWakeup?.created_at || timeEvent.scheduled_at } : {}),
        };
      }
    }
    return reminderCard;
  }

  #closePrompts(id, args, actor, sendResult) {
    if (sendResult?.message && Array.isArray(args.close_prompts) && args.close_prompts.length) {
      const normalizedClosures = args.close_prompts.map(item => {
        if (typeof item === 'string') {
          const ref = normalize(item, 'event');
          return ref?.id ? { message_id: ref.id } : null;
        }
        if (item && typeof item === 'object') {
          const ref = normalize(item.message_id ?? item.id ?? item, 'event');
          return ref?.id ? { message_id: ref.id, ...(item.reason ? { reason: item.reason } : {}) } : null;
        }
        return null;
      }).filter(Boolean);
      if (normalizedClosures.length) {
        try {
          this.getRoom().closePrompts(id, normalizedClosures, {
            by: actor.id,
            defaultReason: '已随对话推进',
          });
        } catch {}
      }
    }
  }

  #relay(id, args, context, sendResult) {
    const { actor } = context;
    const isLivePromptMsg = Boolean(args.prompt || args.awaiting_reply === true);
    if (sendResult?.message && actor.kind === 'bot' && id !== summonHubRoomId && !sendResult.message.internalOnly && args.surface_to_summon !== false && !isLivePromptMsg) {
      const sourceExternalEvent = Array.isArray(context.origin?.event_ids)
        ? context.origin.event_ids
            .map(evId => this.store.get('platform-events', evId))
            .find(ev => ev?.type === 'external.event' && (!ev.roomId || ev.roomId === id))
        : null;
      const explicitSummary = typeof args.surface_to_summon === 'string' ? args.surface_to_summon.trim() : '';
      const explicitSurface = args.surface_to_summon === true || Boolean(explicitSummary);
      const autoSurface = args.surface_to_summon === undefined
        && !this.nerves?.isQuietHours?.()
        && Boolean(sourceExternalEvent);
      if (explicitSurface || autoSurface) {
        const surfaceSummary = explicitSummary || String(sendResult.message.content || '').trim().slice(0, 320);
        if (surfaceSummary) {
          const urgent = Boolean(/(告警|故障|掉线|报错|失败|异常|紧急)/u.test(surfaceSummary));
          const sourceRoom = this.store.get('rooms', id);
          const muteLabels = [sourceRoom?.name, sourceExternalEvent?.webhook_name, sendResult.message.senderName];
          const muted = this.isSurfaceMuted?.(muteLabels, { urgent });
          if (!muted) {
            const badge = urgent ? '告警' : '';
            const explicitTaskId = (typeof args.task_id === 'string' && args.task_id.trim())
              ? args.task_id.trim()
              : (sendResult.message.taskId || null);
            let linkedTask = explicitTaskId ? this.tasks?.get?.(explicitTaskId) : null;
            // Only infer room task when no explicit task_id was provided (never misbind a cleared explicit task_id to another task).
            if (!explicitTaskId && !linkedTask && this.tasks?.rawForRoom) {
              const roomTasks = this.tasks.rawForRoom(id) || [];
              const live = roomTasks.filter(t => ['active', 'waiting'].includes(t.status));
              if (live.length === 1) {
                linkedTask = live[0];
              } else if (live.length === 0) {
                const nowMs = Date.now();
                const recentCompleted = roomTasks
                  .filter(t => t.status === 'completed' && (nowMs - (Date.parse(t.updated_at || 0) || 0)) <= 10 * 60_000);
                if (recentCompleted.length === 1) linkedTask = recentCompleted[0];
              }
            }
            const resolvedTaskId = linkedTask?.id || explicitTaskId || null;
            const resolvedGoalRevision = linkedTask?.goal_revision ?? null;
            try {
              this.surfaceToSummon({
                kind: 'relay',
                ...(sourceExternalEvent?.webhook_name ? { title: sourceExternalEvent.webhook_name } : {}),
                summary: surfaceSummary,
                badge,
                urgent,
                sourceRoomId: id,
                sourceRoomName: sourceRoom?.name || null,
                sourceMessageId: sendResult.message.id,
                sourceBotId: actor.id,
                sourceBotName: sendResult.message.senderName || null,
                ...(resolvedTaskId ? { taskId: resolvedTaskId } : {}),
                ...(resolvedGoalRevision != null ? { goalRevision: resolvedGoalRevision } : {}),
                ...(sourceExternalEvent?.webhook_id ? { sourceKey: `webhook:${sourceExternalEvent.webhook_id}` } : {}),
                webhookNotify: false,
                respectPresence: true,
              });
            } catch {}
          }
        }
      }
    }
  }

  #report(id, args, context, sendResult) {
    const { actor } = context;
    if (sendResult?.message && actor.kind === 'bot' && Array.isArray(context.origin?.event_ids)) {
      for (const sourceEventId of context.origin.event_ids) {
        this.deliveries.recordWakeupOutcome(sourceEventId, actor.id, {
          outcome: 'sent_message',
          outcome_ref: { kind: 'event', id: sendResult.message.id },
        });
      }
    }
    if (sendResult?.message) {
      const msgTaskId = sendResult.message.taskId || args.task_id || null;
      if (actor.kind === 'user') {
        this.tasks.onUserMessage(id, msgTaskId, { isPromptResponse: Boolean(sendResult.message.promptResponse), messageId: sendResult.message.id });
        this.getRuntime()?.taskObserver?.onRoomMessage?.(id, sendResult.message, { isUser: true });
      } else if (sendResult.message.internalOnly) {
        if (msgTaskId) this.tasks.recordHandoffActivity(msgTaskId, sendResult.message);
        else this.getRuntime()?.taskObserver?.onRoomMessage?.(id, sendResult.message, { isUser: false, isHandoff: true });
        this.tasks.onRoomActivity(id, 'bot_message', msgTaskId);
      } else if (args.prompt || args.awaiting_reply === true) {
        const reason = args.prompt?.title || args.prompt?.questions?.[0]?.label || '';
        this.tasks.onAwaitingUser(id, reason, { taskId: msgTaskId });
        this.getRuntime()?.taskObserver?.onRoomMessage?.(id, sendResult.message, { isUser: false, hasPrompt: true });
      } else {
        if (sendResult.message.details && msgTaskId) this.tasks.recordHandoffActivity(msgTaskId, sendResult.message);
        else this.getRuntime()?.taskObserver?.onRoomMessage?.(id, sendResult.message, { isUser: false });
        this.tasks.onRoomActivity(id, 'bot_message', msgTaskId);
      }
      if (actor.kind === 'bot' && sendResult.message.internalOnly && !sendResult.message.mentions?.length && !sendResult.message.replyTo) {
        const roomObj = this.store.get('rooms', id);
        const botMemberCount = (roomObj?.members || []).filter(m => m !== 'user').length;
        if (botMemberCount > 1) {
          return {
            ...sendResult,
            handoff_warning: '你发送了纯 details 内部消息但未填写 mentions；如希望指定同伴接手推进，请带上 mentions（可直接填同伴名字），仅内部留档则无需处理。',
          };
        }
      }
    }
    return sendResult;
  }
}
