import { summonHubRoomId } from '../bot-management/roles.mjs';
import { idOf, identity, reject } from './contract.mjs';
import { workingRoomId } from './resource-visibility.mjs';
import { renderSearchCitations } from '../services/search-citations.mjs';

const normalize = (value, kind) => typeof value === 'string' ? { kind, id: value } : value;

export class RoomMessageTool {
  constructor({ store, calls, tasks, resources, deliveries, nerves, visibility, resourceSource,
    cognitionStore = null, tensionSupervisor = null, getRoom, getRuntime, isSurfaceMuted, surfaceToSummon }) {
    Object.assign(this, { store, calls, tasks, resources, deliveries, nerves, visibility,
      resourceSource, cognitionStore, tensionSupervisor, getRoom, getRuntime, isSurfaceMuted, surfaceToSummon });
  }

  #findRecentDuplicateReply(roomId, actor, args, context) {
    if (actor.kind !== 'bot') return null;
    if (args.prompt || args.awaiting_reply === true || args.attachments?.length || args.references?.length || args.card
      || args.presentation || args.supersedes || args.directed || args.compact) return null;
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
    const nextReplyTo = args.reply_to ? (typeof args.reply_to === 'string' ? args.reply_to : args.reply_to.id || null) : null;
    const nextTaskId = args.task_id || null;
    const nextMentions = Array.isArray(args.mentions)
      ? [...new Set(args.mentions.map(m => (typeof m === 'string' ? m : m?.id)).filter(Boolean))].sort().join(',')
      : '';
    const nowMs = Date.now();
    for (let i = sinceUser.length - 1; i >= 0; i--) {
      const prev = sinceUser[i];
      if (!prev || prev.senderId !== actor.id || prev.internalOnly || prev.prompt || prev.details) continue;
      const prevMs = Date.parse(prev.createdAt || '');
      if (Number.isFinite(prevMs) && nowMs - prevMs > 5 * 60_000) continue;
      if ((prev.replyTo || null) !== nextReplyTo) continue;
      if ((prev.taskId || null) !== nextTaskId) continue;
      const prevMentions = Array.isArray(prev.mentions) ? [...new Set(prev.mentions)].sort().join(',') : '';
      if (prevMentions !== nextMentions) continue;
      // Strict exact-text + same-target debounce only (never fuzzy similarity or polarity wordlists!)
      if (String(prev.content || '').trim() === rawText) {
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
    if (!this.visibility.canParticipateInSpace(actor, space, { requireUnarchived: true })) {
      const targetRoom = this.store.get('rooms', id);
      if (targetRoom?.archivedAt) {
        reject('room_archived', `Room "${id}" is archived and read-only.`, 409);
      }
      reject('room_forbidden', `You are not a member of room "${id}" and cannot send there.`, 403);
    }
    if (actor.kind === 'bot') {
      const activeRoom = workingRoomId(context);
      if (activeRoom && activeRoom !== id) {
        reject('cross_room_send_forbidden', `Cannot send messages to room "${id}" from a conversation bound to room "${activeRoom}".`, 403);
      }
    }
    if (actor.kind === 'bot' && context.conversation?.space?.kind === 'bot') {
      const check = this.nerves?.canSendProactiveRoomMessage?.(id, null);
      if (check && !check.allowed) {
        reject('proactive_send_blocked', `Outbound proactive room message blocked (${check.reason}); update attention-field or record_idea silently instead.`, 409);
      }
    }
    if (actor.kind === 'bot') {
      // Only the host can supply evidence, and only to the originating room.
      const origin = context.conversation?.space;
      const citations = origin?.kind === 'room' && origin.id === id ? context.replyCitations : [];
      args = {
        ...args,
        ...(args.text ? { text: renderSearchCitations(args.text, citations) } : {}),
        ...(args.details ? { details: renderSearchCitations(args.details, citations) } : {}),
      };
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
      supersedes: args.supersedes ? normalize(args.supersedes, 'event') : undefined,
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
    const boundMetas = this.#bindExactDeliveryVersion(id, args, actor, sendResult) || [];
    this.#relay(id, args, context, sendResult, boundMetas);
    return this.#report(id, args, context, sendResult);
  }

  // Exact delivery version binding (#10) + public chat attachment delivery notification (#08):
  // NEVER blindly guess a higher version on colliding filenames or across unrelated tasks!
  #bindExactDeliveryVersion(roomId, args, actor, sendResult) {
    const msg = sendResult?.message;
    if (!msg?.id || msg.internalOnly || actor?.kind !== 'bot' || !this.store) return;
    const msgTaskId = msg.taskId || (typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null);

    // #08: Notify TensionSupervisor when a Bot publicly sends attachments in a project room
    if (Array.isArray(msg.attachments) && msg.attachments.length && this.tensionSupervisor?.onRoomAttachmentDelivered) {
      try { this.tensionSupervisor.onRoomAttachmentDelivered(roomId, msg, msgTaskId); } catch {}
    }

    if (!this.cognitionStore?.registerDeliveryResult) return;
    try {
      const explicitId = typeof args.delivery_result_id === 'string' && args.delivery_result_id.trim()
        ? args.delivery_result_id.trim()
        : null;
      const explicitRev = Number.isSafeInteger(Number(args.delivery_result_revision)) && Number(args.delivery_result_revision) >= 1
        ? Number(args.delivery_result_revision)
        : null;
      const sentAttachments = Array.isArray(msg.attachments) ? msg.attachments : [];
      const roomDeliveries = (this.store.list('delivery-results') || [])
        .filter(r => r && r.room_id === roomId
          && (!msgTaskId || !r.task_id || r.task_id === msgTaskId));

      const registerMatched = matched => {
        this.cognitionStore.registerDeliveryResult({
          user_id: 'user',
          result_id: matched.result_id,
          result_revision: matched.result_revision,
          room_id: roomId,
          task_id: matched.task_id || msgTaskId || null,
          goal_revision: matched.goal_revision ?? null,
          channel: 'source_room',
          message_id: msg.id,
          status: 'delivered',
        });
      };

      const toRegister = new Map();
      const deliveriesWithArtifacts = roomDeliveries.filter(r => Array.isArray(r.artifacts) && r.artifacts.length);

      // Resolve EACH sent attachment independently first so multi-attachment messages bind all unambiguous versions!
      const attachmentMatched = new Map();
      for (const att of sentAttachments) {
        const attId = String(att?.id || '').trim();
        const attName = String(att?.name || '').trim().toLowerCase();
        if (!attId && !attName) continue;

        // Priority 1: exact immutable file ID match for this attachment
        if (attId) {
          const idMatches = deliveriesWithArtifacts.filter(rec =>
            rec.artifacts.some(art => art && typeof art === 'object' && art.id && String(art.id) === attId),
          );
          if (idMatches.length === 1) {
            const m = idMatches[0];
            attachmentMatched.set(`${m.result_id}:${m.result_revision}`, m);
            continue;
          }
          if (idMatches.length > 1) continue; // Ambiguous ID match — do not guess
        }

        // Priority 2: basename match ONLY on records WITHOUT an explicit conflicting file ID (and strictly 1 unique match!)
        if (attName) {
          const nameMatches = deliveriesWithArtifacts.filter(rec =>
            rec.artifacts.some(art => {
              if (!art) return false;
              if (typeof art === 'string') {
                const base = art.replace(/\\/g, '/').split('/').pop()?.toLowerCase() || '';
                return Boolean(base && base === attName);
              }
              if (typeof art === 'object') {
                if (attId && art.id && String(art.id) !== attId) return false;
                const artName = String(art.name || (art.path ? String(art.path).replace(/\\/g, '/').split('/').pop() : '')).trim().toLowerCase();
                return Boolean(artName && artName === attName);
              }
              return false;
            }),
          );
          if (nameMatches.length === 1) {
            const m = nameMatches[0];
            attachmentMatched.set(`${m.result_id}:${m.result_revision}`, m);
          }
        }
      }

      if (explicitId) {
        const candidates = roomDeliveries.filter(r => r.result_id === explicitId);
        const matched = explicitRev
          ? candidates.find(r => (Number(r.result_revision) || 1) === explicitRev)
          : (candidates.length === 1 ? candidates[0] : null);
        if (matched) {
          const sentIds = new Set(sentAttachments.map(a => String(a?.id || '').trim()).filter(Boolean));
          const matchedArtIds = new Set(
            (Array.isArray(matched.artifacts) ? matched.artifacts : [])
              .map(art => (art && typeof art === 'object' && art.id ? String(art.id).trim() : ''))
              .filter(Boolean),
          );
          // Conflict ONLY when:
          // (a) an attachment explicitly matches a DIFFERENT revision of the SAME result_id, OR
          // (b) matched declares explicit file IDs and sentAttachments declare explicit file IDs with ZERO overlap!
          const sameResultConflict = [...attachmentMatched.values()].some(other =>
            other.result_id === matched.result_id && Number(other.result_revision) !== Number(matched.result_revision),
          );
          const idDisjointConflict = sentIds.size > 0 && matchedArtIds.size > 0
            && ![...sentIds].some(id => matchedArtIds.has(id));
          if (!sameResultConflict && !idDisjointConflict) {
            toRegister.set(`${matched.result_id}:${matched.result_revision}`, matched);
          }
        }
      }

      // Also include every unambiguous per-attachment match (so explicit A + attached B registers BOTH without dropping B!)
      for (const [k, rec] of attachmentMatched.entries()) {
        if (explicitId && rec.result_id === explicitId && toRegister.size > 0 && !toRegister.has(k)) continue;
        toRegister.set(k, rec);
      }

      const boundMetas = [];
      for (const matched of toRegister.values()) {
        registerMatched(matched);
        boundMetas.push({
          result_id: matched.result_id,
          result_revision: Number(matched.result_revision) || 1,
        });
      }
      // Stamp exact delivery_meta onto the sent source-room message so Web/iOS/Android
      // report displayed_at as soon as the user views the message directly in the source room!
      if (boundMetas.length) {
        const primaryMeta = boundMetas[0];
        const savedMsg = this.store.save('messages', {
          id: msg.id,
          delivery_meta: primaryMeta,
          ...(boundMetas.length > 1 ? { delivery_metas: boundMetas } : {}),
        });
        if (savedMsg) {
          msg.delivery_meta = primaryMeta;
          if (boundMetas.length > 1) msg.delivery_metas = boundMetas;
        }
      }
      return boundMetas;
    } catch { return []; }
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
          summary: args.text.trim(),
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

  #relay(id, args, context, sendResult, boundMetas = []) {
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
        const surfaceSummary = explicitSummary || String(sendResult.message.content || '').trim();
        if (surfaceSummary) {
          const severity = String(
            args.severity
            || sourceExternalEvent?.severity
            || sourceExternalEvent?.payload?.severity
            || sourceExternalEvent?.payload?.level
            || sourceExternalEvent?.payload?.priority
            || '',
          ).trim().toLowerCase();
          const urgent = Boolean(
            args.urgent === true
            || sourceExternalEvent?.urgent === true
            || sourceExternalEvent?.payload?.urgent === true
            || ['critical', 'error', 'urgent', 'high', 'alert', 'fatal', 'p0', 'p1'].includes(severity),
          );
          const sourceRoom = this.store.get('rooms', id);
          const muteLabels = [sourceRoom?.name, sourceExternalEvent?.webhook_name, sendResult.message.senderName];
          const muted = this.isSurfaceMuted?.(muteLabels, {
            urgent,
            sourceRoomId: id,
            sourceKey: sourceExternalEvent?.webhook_id ? `webhook:${sourceExternalEvent.webhook_id}` : `room:${id}`,
          });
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
            const primaryMeta = Array.isArray(boundMetas) && boundMetas.length ? boundMetas[0] : null;
            try {
              const surfaced = this.surfaceToSummon({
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
                ...(primaryMeta ? { resultId: primaryMeta.result_id, resultRevision: primaryMeta.result_revision } : {}),
                ...(Array.isArray(boundMetas) && boundMetas.length ? { deliveryMetas: boundMetas } : {}),
                ...(resolvedTaskId ? { taskId: resolvedTaskId } : {}),
                ...(resolvedGoalRevision != null ? { goalRevision: resolvedGoalRevision } : {}),
                ...(sourceExternalEvent?.webhook_id ? { sourceKey: `webhook:${sourceExternalEvent.webhook_id}` } : {}),
                webhookNotify: false,
                respectPresence: true,
              });
              // If Hub generated a new msg:<id> delivery record for a plain-text relay, backfill it onto the
              // source-room message so viewing it in EITHER room settles the exact same result_id!
              if (surfaced?.surfaced && !primaryMeta && surfaced.delivery_meta?.result_id && sendResult.message?.id) {
                const savedMsg = this.store.save('messages', {
                  id: sendResult.message.id,
                  delivery_meta: surfaced.delivery_meta,
                });
                if (savedMsg) sendResult.message.delivery_meta = surfaced.delivery_meta;
              }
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
        if (!sendResult.message.canvasDesign && args.canvas_design !== true) {
          this.tasks.onUserMessage(id, msgTaskId, { isPromptResponse: Boolean(sendResult.message.promptResponse), messageId: sendResult.message.id });
          this.getRuntime()?.taskObserver?.onRoomMessage?.(id, sendResult.message, { isUser: true });
        }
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
