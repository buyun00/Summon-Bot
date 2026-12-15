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
function recordFeedback(platform, saved, ideaId, cleanAction, dispatchedMessageId) {
  try {
    const targetDecisionId = decisionForIdea(platform, saved);
    if (!targetDecisionId) return;
    if (cleanAction === 'adopt') {
      platform.cognitionStore.recordDecisionOutcome(targetDecisionId, {
        verdict: 'hit',
        aspect: 'topic',
        source_kind: dispatchedMessageId ? 'user_message' : 'user_action',
        source_id: dispatchedMessageId || `idea_adopt:${ideaId}`,
        summary: `用户采纳了建议「${saved?.title || ideaId}」`,
      });
      return;
    }
    const isSnooze = cleanAction === 'snooze';
    platform.cognitionStore.recordDecisionOutcome(targetDecisionId, {
      verdict: isSnooze ? 'partial' : 'miss',
      aspect: isSnooze ? 'timing' : 'topic',
      source_kind: 'user_action',
      source_id: `idea_${cleanAction}:${ideaId}`,
      summary: isSnooze
        ? `用户延后了建议「${saved?.title || ideaId}」（时机欠佳）`
        : `用户忽略/拒绝了建议「${saved?.title || ideaId}」`,
    });
  } catch {}
}

export async function runIdeaAction({ platform, room, mutation, clientId }, ideaId,
  { action: rawAction, dispatch, snooze_hours: snoozeHours }) {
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
    recordFeedback(platform, saved, ideaId, 'adopt', dispatchedMessageId);
    return { ...saved, dispatched_room_id: dispatchedRoomId, dispatched_room_name: dispatchedRoomName };
  }
  const saved = platform.field.actOnIdea(ideaId, rawAction, { snoozeHours });
  if (cleanAction === 'dismiss' || cleanAction === 'dismissed' || cleanAction === 'snooze') {
    recordFeedback(platform, saved, ideaId, cleanAction);
  }
  return { ...saved, dispatched_room_id: null, dispatched_room_name: null };
}
