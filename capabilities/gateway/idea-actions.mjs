import { botMaintenanceRoomId, summonHubRoomId } from '../bot-management/roles.mjs';
import { reject, user } from '../platform/contract.mjs';

function dispatchTarget(allRooms, current) {
  const preferred = current.room_id ? allRooms.find(r => r.id === current.room_id && !r.archived_at) : null;
  const fallback = allRooms.find(r => r.id === summonHubRoomId && !r.archived_at)
    || allRooms.find(r => r.id === botMaintenanceRoomId && !r.archived_at)
    || allRooms.find(r => !r.archived_at);
  const target = preferred || fallback;
  if (!target) reject('room_unavailable', '未找到可用的活跃群聊来下发此建议', 409);
  return target;
}

function decisionForIdea(platform, saved) {
  if (saved?.decision_id) return saved.decision_id;
  if (!saved?.tension_id) return null;
  const list = platform.cognitionStore?.listDecisions?.({ room_id: saved?.room_id || null, limit: 40 }) || [];
  return list.find(d => d.tension_id === saved.tension_id && d.prediction)?.id || null;
}

// Feedback is best effort. A failure here must not undo or retry the user's action.
// Section 6.2: Strictly separate user behavioral facts from calibrated prediction outcomes!
// - adopt: direction approved behavioral fact only (NEVER penalizes confidence with 'partial', does NOT prove execution outcome)
// - snooze: timing deferred behavioral fact only (NEVER penalizes topic prediction confidence)
// - dismiss: user dismissal behavioral fact (with optional user reason); prediction calibration stays unchanged until verified by independent evidence
function recordFeedback(platform, saved, ideaId, cleanAction, dispatchedMessageId, reason = null) {
  try {
    const targetDecisionId = decisionForIdea(platform, saved);
    if (!targetDecisionId) return;
    const cleanReason = typeof reason === 'string' ? reason.trim() : '';
    if (cleanAction === 'adopt') {
      platform.cognitionStore.recordDecisionBehavioralFact?.(targetDecisionId, {
        event_type: 'user_adopted_idea',
        idea_id: ideaId,
        source_kind: dispatchedMessageId ? 'user_message' : 'user_action',
        source_id: dispatchedMessageId || `idea_adopt:${ideaId}`,
        summary: `用户采纳了建议「${saved?.title || ideaId}」（仅记录方向采纳事实，实际效果待后续独立证据核验）`,
      });
      return;
    }
    if (cleanAction === 'snooze') {
      platform.cognitionStore.recordDecisionBehavioralFact?.(targetDecisionId, {
        event_type: 'user_snoozed_idea',
        idea_id: ideaId,
        source_kind: 'user_action',
        source_id: `idea_snooze:${ideaId}`,
        summary: `用户将建议「${saved?.title || ideaId}」延后处理（仅记录时机暂缓，不推断长期偏好）`,
      });
      return;
    }
    platform.cognitionStore.recordDecisionBehavioralFact?.(targetDecisionId, {
      event_type: 'user_dismissed_idea',
      idea_id: ideaId,
      ...(cleanReason ? { reason: cleanReason } : {}),
      source_kind: 'user_action',
      source_id: `idea_dismiss:${ideaId}`,
      summary: cleanReason
        ? `用户忽略了建议「${saved?.title || ideaId}」，说明原因：${cleanReason}（仅记录行为事实与原话，不按自由文本自动惩罚预测校准）`
        : `用户忽略了建议「${saved?.title || ideaId}」（未说明具体原因，预测校正保持未知）`,
    });
  } catch {}
}

export async function runIdeaAction({ platform, room, mutation, clientId }, ideaId,
  { action: rawAction, dispatch, snooze_hours: snoozeHours, reason = null }) {
  const cleanAction = String(rawAction || '').trim().toLowerCase();
  if (cleanAction === 'adopt' || cleanAction === 'adopted') {
    const current = platform.field.getIdea(ideaId);
    if (!current) reject('idea_not_found', `Idea not found: ${ideaId}`, 404);
    if (current.status === 'adopted') {
      platform.syncIdeaCard?.(current);
      return { ...current, kind: 'idea', dispatched_room_id: current.dispatched_room_id || null, already_adopted: true };
    }
    let dispatchedRoomId = null;
    let dispatchedRoomName = null;
    let dispatchedMessageId = null;
    if (dispatch !== false) {
      const target = dispatchTarget(room.rooms(user.id), current);
      const members = Array.isArray(target.members) ? target.members : [];
      const mentions = current.source_bot_id && members.includes(current.source_bot_id)
        ? [{ kind: 'bot', id: current.source_bot_id }]
        : [];
      const actionText = current.suggested_action
        ? `采纳后台建议「${current.title}」：${current.suggested_action}`
        : `采纳后台建议「${current.title}」：${current.summary}`;
      const sent = await mutation('send', {
        to: { kind: 'room', id: target.id },
        text: actionText,
        ...(mentions.length ? { mentions } : {}),
      }, clientId);
      dispatchedRoomId = target.id;
      dispatchedRoomName = target.name || null;
      dispatchedMessageId = sent?.message?.id || sent?.id || null;
    }
    const saved = platform.field.actOnIdea(ideaId, 'adopt', { dispatchedRoomId, dispatchedMessageId });
    recordFeedback(platform, saved, ideaId, 'adopt', dispatchedMessageId, reason);
    return { ...saved, dispatched_room_id: dispatchedRoomId, dispatched_room_name: dispatchedRoomName };
  }
  const saved = platform.field.actOnIdea(ideaId, rawAction, { snoozeHours, reason });
  if (cleanAction === 'dismiss' || cleanAction === 'dismissed' || cleanAction === 'snooze') {
    recordFeedback(platform, saved, ideaId, cleanAction === 'dismissed' ? 'dismiss' : cleanAction, null, reason);
  }
  return { ...saved, dispatched_room_id: null, dispatched_room_name: null };
}
