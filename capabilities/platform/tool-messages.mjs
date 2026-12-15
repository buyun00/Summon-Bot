import { summonHubRoomId } from '../bot-management/roles.mjs';
import { idOf, identity, reject } from './contract.mjs';

const normalize = (value, kind) => typeof value === 'string' ? { kind, id: value } : value;

export class RoomMessageTool {
  constructor({ store, calls, tasks, resources, deliveries, nerves, visibility, resourceSource,
    getRoom, getRuntime, isSurfaceMuted, surfaceToSummon }) {
    Object.assign(this, { store, calls, tasks, resources, deliveries, nerves, visibility,
      resourceSource, getRoom, getRuntime, isSurfaceMuted, surfaceToSummon });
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
    this.#relay(id, args, context, sendResult);
    return this.#report(id, args, context, sendResult);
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
