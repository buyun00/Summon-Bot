import { reject } from './contract.mjs';
import { contextRoomId, assertRoomAccess, canLeadRoom } from './field-scope.mjs';

export function registerSubscription({ platform, args, context, actor }) {
  if (!platform.cognitionStore?.upsertSubscription) reject('unavailable', 'Subscription store unavailable', 503);
  const roomId = contextRoomId(args, context);
  if (roomId) assertRoomAccess(platform, roomId, actor);
  const sourceId = args.source_id || args.subject;
  if (!sourceId) reject('invalid_arguments', 'source_id (or subject) is required for register_subscription');
  const saved = platform.cognitionStore.upsertSubscription({
    source_id: sourceId,
    source_type: args.source_type || 'custom',
    room_id: args.visibility === 'shared_signal' ? null : roomId,
    mandate_id: args.mandate_id || null,
    description: args.summary || args.title || '',
    watch_tags: Array.isArray(args.watch_tags) ? args.watch_tags : [],
    interval_minutes: args.interval_minutes || 60,
    enabled: true,
  });
  if (['model_catalog', 'account_availability'].includes(saved.source_type)) {
    try { platform.attentionScheduler?.pollDueSubscriptions?.(Date.now(), { baselineOnly: true }); } catch {}
  }
  return {
    ...saved,
    ...(saved.source_type === 'custom'
      ? { note: 'custom 订阅为声明式观察源（不自动执行 HTTP 轮询），可由 Webhook、工具回执或模型调查触发条件唤醒。' }
      : {}),
  };
}

export function cancelSubscription({ platform, args, context, actor }) {
  if (!platform.cognitionStore?.removeSubscription) reject('unavailable', 'Subscription store unavailable', 503);
  const subId = args.source_id || args.id;
  if (!subId) reject('invalid_arguments', 'source_id or id is required for cancel_subscription');
  const roomId = contextRoomId(args, context);
  const allSubs = platform.cognitionStore.listSubscriptions?.() || [];
  const targetSub = allSubs.find(s => s.id === subId || (s.source_id === subId && (!roomId || !s.room_id || s.room_id === roomId)));
  if (!targetSub) reject('subscription_not_found', `Subscription not found: ${subId}`, 404);
  if (targetSub.room_id) assertRoomAccess(platform, targetSub.room_id, actor);
  else if (actor.kind === 'bot' && !canLeadRoom(platform, roomId, actor)) {
    reject('field_forbidden', 'Only the user or Room Lead may cancel a global subscription', 403);
  }
  return platform.cognitionStore.removeSubscription(targetSub.id);
}

export function setWaitCondition(args, platform, actor) {
  const targetId = args.id;
  if (!targetId) reject('invalid_arguments', 'id (tension id or open_question id) is required for set_wait_condition');
  const nowMs = Date.now();
  const targetTension = platform.field.getTension(targetId);
  if (targetTension) {
    if (!platform.field.canReadTension(targetTension, actor, platform)) {
      reject('tension_not_found', `Tension not found: ${targetId}`, 404);
    }
    const patch = {
      id: targetTension.id,
      ...(args.wait_reason !== undefined ? { wait_reason: args.wait_reason } : {}),
      ...(Array.isArray(args.reactivation_conditions) ? { reactivation_conditions: args.reactivation_conditions } : {}),
      ...(Array.isArray(args.reactivation_sources) ? { reactivation_sources: args.reactivation_sources } : {}),
      ...(args.next_check_at !== undefined ? { next_check_at: args.next_check_at } : {}),
      revision: (targetTension.revision || 1) + 1,
      updated_at: new Date(nowMs).toISOString(),
    };
    platform.store.save('attention-field', patch);
    return platform.field.updateCheckState(targetTension.id, {
      next_check_at: args.next_check_at !== undefined ? args.next_check_at : (targetTension.next_check_at || null),
      check_outcome: 'active_wait',
    }, nowMs);
  }
  const targetQuestion = platform.cognitionStore?.getOpenQuestion?.(targetId);
  if (targetQuestion) {
    if (targetQuestion.room_id) assertRoomAccess(platform, targetQuestion.room_id, actor);
    return platform.cognitionStore.upsertOpenQuestion({
      id: targetQuestion.id,
      decision_impact: targetQuestion.decision_impact,
      status: 'waiting',
      wait_reason: args.wait_reason || args.summary || targetQuestion.wait_reason || '',
      restart_conditions: Array.isArray(args.reactivation_conditions) ? args.reactivation_conditions : targetQuestion.restart_conditions,
      reactivation_sources: Array.isArray(args.reactivation_sources) ? args.reactivation_sources : targetQuestion.reactivation_sources,
      next_check_at: args.next_check_at !== undefined ? args.next_check_at : targetQuestion.next_check_at,
      bump_evidence: false,
    });
  }
  reject('not_found', `No tension or open question found for id: ${targetId}`, 404);
}
