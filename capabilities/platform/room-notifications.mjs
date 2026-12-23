import { randomUUID } from 'node:crypto';
import { botMaintenanceLeadId, groupLeadRole } from '../bot-management/roles.mjs';
import { botRecords } from '../bot-management/service.mjs';
import { keyOf, user } from './contract.mjs';
import { isActiveSession, sessionRecords } from './execution-records.mjs';

export class RoomNotifications {
  constructor({
    store, emit, tasks, executions, deliveries, getRoom, getRuntime, isDraining,
    listBots, canReadReference, canUseBotModel,
  }) {
    Object.assign(this, {
      store, emit, tasks, executions, deliveries, getRoom, getRuntime, isDraining,
      listBots, canReadReference, canUseBotModel,
    });
  }

  deliverSessionAlert(sessionId, alert) {
    if (!sessionId || !alert) return null;
    const session = this.executions.record({ kind: 'session', id: sessionId });
    if (!session || session.authority_revoked) return null;
    const linkedTask = this.tasks?.findBySession?.(sessionId);
    if (linkedTask && !['completed', 'stopped'].includes(linkedTask.status)) {
      return this.tasks.deliverTaskAlert(linkedTask.id, alert, { sessionId });
    }
    const ownerBotId = session.owner?.kind === 'bot'
      ? session.owner.id
      : (session.execution_actor?.kind === 'bot' ? session.execution_actor.id : null);
    const ownerBot = ownerBotId ? this.store.get(botRecords, ownerBotId) : null;
    if (!ownerBot || ownerBot.enabled === false || ownerBot.archivedAt) return null;
    const summary = String(alert.summary || '').replace(/\s+/g, ' ').trim().slice(0, 260);
    if (!summary) return null;
    const originRoomId = session.origin_room?.id || null;
    const originRoom = originRoomId ? this.store.get('rooms', originRoomId) : null;
    const canRouteToRoom = Boolean(originRoom && !originRoom.archivedAt && originRoom.members?.includes(ownerBot.id));
    const space = canRouteToRoom ? { kind: 'room', id: originRoom.id } : { kind: 'bot', id: ownerBot.id };
    const nowIso = new Date().toISOString();
    const alertId = randomUUID().slice(0, 8);
    const shortSid = String(sessionId).slice(0, 8);
    const severity = alert.severity === 'critical' ? 'critical' : 'warn';
    const kind = String(alert.kind || 'stall').trim().slice(0, 32) || 'stall';
    const suggestedAction = String(alert.suggested_action || 'upgrade_engine').trim().slice(0, 32) || 'upgrade_engine';
    const recentSteps = Array.isArray(alert.recent_steps)
      ? alert.recent_steps.slice(-4).map(item => String(item || '').slice(0, 140)).filter(Boolean)
      : [];
    const alertRecord = {
      id: alertId,
      severity,
      kind,
      summary,
      suggested_action: suggestedAction,
      ...(Number.isSafeInteger(alert.step_count) ? { step_count: alert.step_count } : {}),
      ...(recentSteps.length ? { recent_steps: recentSteps } : {}),
      target_session_id: sessionId,
      at: nowIso,
    };
    const titleHint = session.work_summary ? `（${session.work_summary}）` : '';
    const event = this.store.save('platform-events', {
      id: keyOf('session.alert', sessionId, alertId),
      kind: 'event',
      type: 'session.alert',
      author: { kind: 'platform', id: 'platform' },
      bot_id: ownerBot.id,
      space,
      ...(canRouteToRoom ? { roomId: originRoom.id } : {}),
      time: nowIso,
      session_id: sessionId,
      target_session_id: sessionId,
      engine: session.engine || 'pi',
      ...(session.work_summary ? { work_summary: session.work_summary } : {}),
      alert: alertRecord,
      guidance: `平台哨兵在监控轻量 Pi 会话 session:${shortSid}${titleHint} 时发现异常（${kind} / ${severity}）：${summary}。此预警仅私下投递给你（群聊不可见）。请立即复核进展并自行裁决：1) 属正常试错可静默忽略；2) 方向小偏用 summon_send_input(target:"${shortSid}", kind:"steer") 给 Pi 纠偏；3) 确凿陷入死胡同、调用风暴或超出轻量 Pi 能力圈，立即 summon_stop_session(target:"${shortSid}") 停掉 Pi，把已探明线索整包交给工作台中对口的可用工具继续推进，群内保持静默待办妥后一次交付。`,
    });
    this.deliveries.enqueue(
      ownerBot.id,
      event,
      [{ id: keyOf('session_sentinel', sessionId), revision: 1, kind: 'session_alert' }],
      [],
    );
    this.emit('execution', { session_id: sessionId, ...(canRouteToRoom ? { room_id: originRoom.id } : {}) });
    return alertRecord;
  }

  deliverResultToHost({ reason, session, callId, status, receipt }) {
    const terminalFallbackStates = new Set(['completed', 'failed', 'stopped', 'cancelled', 'not_submitted']);
    if (!session || !terminalFallbackStates.has(status)) return null;
    const latest = this.store.get(sessionRecords, session.id) || session;
    if (latest.host_fallback_delivered_at) return null;
    try {
      const originRoomId = latest.origin_room?.id || null;
      const originRoom = originRoomId ? this.store.get('rooms', originRoomId) : null;
      const ownerBot = latest.owner?.id ? this.store.get(botRecords, latest.owner.id) : null;
      const summonLead = this.listBots().find(bot => (bot.id === botMaintenanceLeadId || bot.built_in_role?.id === groupLeadRole) && !bot.archivedAt);
      const senderBot = (ownerBot && !ownerBot.archivedAt) ? ownerBot : (summonLead || this.listBots().find(bot => !bot.archivedAt));
      if (!senderBot) return null;

      let direct = this.store.list('rooms').find(r =>
        r.mode === 'direct' && r.members.length === 2 && r.members.includes('user') && r.members.includes(senderBot.id));
      if (!direct) {
        direct = this.getRoom().createRoom({ mode: 'direct', members: ['user', senderBot.id], title: senderBot.name }, 'user');
      }
      const reasonText = reason === 'origin_room_deleted' ? '原群已删除'
        : reason === 'owner_bot_paused' ? '原执行成员已暂停'
        : reason === 'owner_run_suspended' ? '原群主对话挂起未恢复'
        : '原群当前不可达';
      const summary = status === 'stopped'
        ? (latest.authority_revoked ? `因${reasonText}触发权限中止，任务已停止` : '任务已中止')
        : status === 'failed'
          ? (latest.last_error?.message || '任务执行失败，详见关联调用与事件记录')
          : '任务已结束，详见关联调用与事件记录';
      const lines = [
        `【原群成果转交】${reasonText}，已将后台任务终态结果同步至本私聊：`,
        `- 任务摘要：${latest.work_summary || latest.id}`,
        `- 执行状态：${status}`,
        `- 结果摘要：${summary}`,
        ...(originRoomId ? [`- 来源群：${originRoom?.name || originRoomId}（原消息：${latest.origin_message_id || '无'}）`] : []),
        `- 调用 / 会话：session ${latest.id} / call ${callId}`,
      ];
      const refs = [
        { kind: 'session', id: latest.id },
        ...(callId ? [{ kind: 'call', id: callId }] : []),
        ...(receipt?.kind && receipt?.id ? [receipt] : []),
      ].filter(ref => this.canReadReference(ref, { actor: user }));
      const sent = this.getRoom().send(direct.id, { text: lines.join('\n'), references: refs }, senderBot.id, { callId: keyOf('host_fallback', latest.id, callId) });
      this.store.save(sessionRecords, {
        id: latest.id,
        host_fallback_delivered_at: new Date().toISOString(),
        host_fallback_reason: reason,
        host_fallback_room_id: direct.id,
        host_fallback_message_id: sent?.message?.id || null,
      });
      this.emit('execution');
      return sent;
    } catch {
      return null;
    }
  }

  #naturalFallbackBot(room) {
    const members = (room?.members || []).filter(id => id !== 'user');
    const available = members
      .map(id => this.store.get(botRecords, id))
      .filter(bot => bot && bot.enabled && !bot.archivedAt && !bot.connection_initializer &&
        this.canUseBotModel(bot));
    if (!available.length) return null;
    return (room?.lead_bot_id && available.find(bot => bot.id === room.lead_bot_id))
      || available.find(bot => bot.built_in_role?.id === groupLeadRole)
      || available.find(bot => bot.id === botMaintenanceLeadId)
      || available[0];
  }

  #roomMessageStatus(roomId, message) {
    if (!message || (message.senderId !== 'user' && !message.roomKickoff)) return null;
    const room = this.store.get('rooms', roomId);
    if (!room) return null;
    const deliveries = this.deliveries.deliveriesFor(message.id);
    const replies = this.getRoom().repliesTo(roomId, message.id).filter(item => item.senderId !== 'user' && item.id !== message.id);
    const relatedSessions = this.store.db.prepare(`SELECT data FROM records WHERE kind='platform-sessions'
      AND json_extract(data,'$.origin_message_id')=? AND json_extract(data,'$.origin_room.id')=? ORDER BY created_at,rowid`)
      .all(message.id, roomId).map(row => JSON.parse(row.data));
    const hasActiveSession = relatedSessions.some(session => !session.authority_revoked && isActiveSession(session));
    const hostFallback = relatedSessions.find(session => session.host_fallback_delivered_at) || null;
    const runtimeActivity = this.getRuntime()?.messageActivity?.(roomId, message.id) || { inFlight: false, suspended: false };
    const deliveryInFlight = deliveries.some(item => ['pending', 'unknown', 'received'].includes(item.status));
    const inFlight = deliveryInFlight || runtimeActivity.inFlight || hasActiveSession;
    const fallbackRecord = this.store.get('unanswered-fallbacks', message.id);

    let state = 'in_flight';
    let unavailableReason = null;
    if (replies.length && !hasActiveSession) {
      state = 'answered';
    } else if (inFlight) {
      state = 'in_flight';
    } else if (replies.length) {
      state = 'answered';
    } else {
      state = 'unanswered';
      if (message.mentions?.length) {
        const mentionedBots = message.mentions.filter(id => id !== 'user').map(id => this.store.get(botRecords, id));
        const paused = mentionedBots.find(bot => !bot || !bot.enabled || bot.archivedAt);
        if (paused) unavailableReason = `被点名成员 ${paused.name || 'Bot'} 当前已暂停或不可用`;
        else if (runtimeActivity.suspended) unavailableReason = '被点名成员暂时无法回复';
      } else if (!this.#naturalFallbackBot(room)) {
        unavailableReason = '当前群内无可用成员（均已暂停或缺少可用模型绑定）';
      } else if (fallbackRecord) {
        unavailableReason = runtimeActivity.suspended ? '兜底成员暂时无法回复，可另行点名' : '已由统筹成员检视但未公开发言，可点击点名指定成员';
      }
    }

    return {
      message_id: message.id,
      state,
      in_flight: inFlight,
      reply_count: replies.length,
      active_sessions: relatedSessions.filter(s => !s.authority_revoked && isActiveSession(s)).length,
      fallback_attempted: Boolean(fallbackRecord),
      fallback_bot_id: fallbackRecord?.bot_id || null,
      ...(unavailableReason ? { unavailable_reason: unavailableReason } : {}),
      ...(hostFallback ? {
        host_fallback_delivered: true,
        host_fallback_room_id: hostFallback.host_fallback_room_id,
        host_fallback_message_id: hostFallback.host_fallback_message_id,
      } : {}),
    };
  }

  checkUnansweredFallbacks() {
    if (this.isDraining() || !this.getRuntime()) return;
    const cutoff = Date.now() - 15 * 60 * 1000;
    for (const room of this.store.list('rooms')) {
      if (room.mode !== 'group' || room.archivedAt) continue;
      const recent = this.getRoom().latestMessage.get(room.id);
      if (!recent) continue;
      const latest = JSON.parse(recent.data);
      const createdMs = Date.parse(latest.createdAt || 0);
      if ((latest.senderId !== 'user' && !latest.roomKickoff) || createdMs < cutoff || latest.mentions?.length) continue;
      if (this.store.get('unanswered-fallbacks', latest.id)) continue;
      const msg = this.getRoom().projectMessage(recent);
      const status = this.#roomMessageStatus(room.id, msg);
      if (!status || status.state !== 'unanswered') continue;
      const fallbackBot = this.#naturalFallbackBot(room);
      if (!fallbackBot) continue;
      if (latest.roomKickoff && latest.senderId === fallbackBot.id) continue;
      this.store.save('unanswered-fallbacks', {
        id: latest.id,
        room_id: room.id,
        bot_id: fallbackBot.id,
        created_at: new Date().toISOString(),
      });
      const event = {
        ...this.getRoom().messageEventFor(msg),
        fallback_reason: 'unanswered_by_team',
        fallback_guidance: 'All specialist members stayed quiet for this user message (possible duty gap). Respond directly to the user so the group is not left unanswered, and if the team lacks an appropriate duty/specialist, propose or create/invite one.',
      };
      this.deliveries.enqueue(fallbackBot.id, event, [{ id: keyOf('unanswered_fallback', latest.id), revision: 1, kind: 'unanswered_fallback' }], []);
      this.emit('room');
    }
  }
}
