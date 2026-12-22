import { redactText } from './cognition-store.mjs';
import { resolveGoalOrigins } from './cognition-origin.mjs';

export function assembleWorkerPacket(resolver, {
  actor,
  session = null,
  task = null,
  roomId = null,
  goalRevision = null,
  asOf = null,
  budgetChars = 6000,
  attachmentOffset = 0,
  attachmentLimit = 12,
} = {}) {
  const targetRoomId = roomId || task?.room_id || session?.origin_room?.id || null;
  const asOfMs = asOf ? Date.parse(asOf) : null;
  const canReadRoom = targetRoomId ? resolver.canActorReadRoom(actor, targetRoomId) : false;

  const { allAttachmentRefs, user_originals, goal_origin_message_id, trigger_message, original_request_gap, original_request_gap_reason, upstream_suggestions, unavailable_refs } = resolvePacketOrigin({ resolver, canReadRoom, targetRoomId, task, session, asOfMs, actor });

  // Check explicitly requested session resource_refs (both file AND workspace_file) for pagination & denied/missing items
  const { totalAttachments, safeOffset, safeLimit, attachmentBatch } = collectPacketAttachments({ resolver, session, allAttachmentRefs, attachmentOffset, attachmentLimit, actor, unavailable_refs });

  const { resolved, openQuestions } = resolvePacketContext({ task, session, user_originals, resolver, actor, targetRoomId, asOf, budgetChars });

  // P4.3: Structured Section 6 handoff layers (validated direction, unsettled choices, rejected approaches, first feedback point)
  // Preserve full chronological/latest-first decision state without lossy caps, while skipping proposals superseded by a newer room stop_epoch.
  const { validated_direction, unsettled_choices, rejected_approaches, first_feedback_point } = packetDecisions({ resolver, targetRoomId, resolved, session, task });

  return {
    schema: 'summon.primary_source_packet.v1',
    goal_id: task?.id || null,
    goal_revision: goalRevision ?? task?.goal_revision ?? 1,
    room_id: canReadRoom ? targetRoomId : null,
    generated_at: new Date().toISOString(),
    goal_origin_message_id,
    ...(trigger_message ? { trigger_message } : {}),
    original_request_gap,
    ...(original_request_gap_reason ? { original_request_gap_reason } : {}),
    user_originals,
    user_originals_total: user_originals.length,
    user_originals_truncated: false,
    _all_user_originals: user_originals,
    active_constraints: [
      ...(Array.isArray(task?.active_constraints) ? task.active_constraints : []),
      ...resolved.instructions.map(i => ({
        claim_id: i.id,
        scope: i.scope,
        subject: i.subject,
        text: i.proposition,
        observed_at: i.observed_at,
      })),
    ],
    ...(validated_direction.length ? { validated_direction } : {}),
    ...(unsettled_choices.length ? { unsettled_choices } : {}),
    ...(rejected_approaches.length ? { rejected_approaches } : {}),
    ...(first_feedback_point ? { first_feedback_point } : {}),
    upstream_suggestions,
    open_items: openQuestions,
    counterexamples: resolved.counterexamples,
    related_cases: resolved.related_cases,
    attachments: {
      total: totalAttachments,
      offset: safeOffset,
      limit: safeLimit,
      has_more: safeOffset + safeLimit < totalAttachments,
      next_offset: safeOffset + safeLimit < totalAttachments ? (safeOffset + safeLimit) : null,
      items: attachmentBatch,
    },
    unavailable_refs,
    delivery_guidance: '回传结果时不仅回报命令成功或退出码 0，还须说明实际观察到的效果、已知缺口及仍待群里或用户判断的地方；如发现任务书本身与用户原话或已否决做法冲突，直接标出并优先改掉受影响部分。',
    grounding_note: 'user_originals 和 active_constraints 为用户一手原始需求与生效约束；validated_direction 为已认可方向，unsettled_choices 为尚未最终确定的选择，rejected_approaches 为历史被否决做法；upstream_suggestions 仅为上游 Bot 建议，如与一手原件或否定记录冲突须以用户原话与实际核查为准。若 attachments.has_more 为 true，可通过认知回查通道按 offset 分批获取其余附件，禁止跳过未读材料宣称已核对。',
  };
}

function collectSourceMessages({ originResolution, allAttachmentRefs, user_originals, goal_origin_message_id, upstream_suggestions }) {
  const windowMsgs = originResolution.window_messages;

  for (const m of windowMsgs) {
    if (Array.isArray(m.attachments)) {
      for (const att of m.attachments) {
        if (att?.id) {
          allAttachmentRefs.push({
            kind: 'file',
            id: att.id,
            name: att.name || att.id,
            mimeType: att.mimeType || 'application/octet-stream',
            message_id: m.id,
            sender_id: m.senderId,
            unavailable: Boolean(att.unavailable),
          });
        }
      }
    }
    if (m.senderId === 'user') {
      const userBody = m.content && m.details
        ? `${m.content}\n\n${m.details}`
        : (m.content || m.details || '');
      user_originals.push({
        message_id: m.id,
        seq: m.sequence ?? null,
        created_at: m.createdAt || null,
        is_goal_origin: m.id === goal_origin_message_id,
        text: redactText(userBody),
        ...(m.promptResponse ? { prompt_response: m.promptResponse } : {}),
        ...(Array.isArray(m.attachments) && m.attachments.length ? { attachment_ids: m.attachments.map(a => a.id) } : {}),
      });
    } else if (m.senderId && m.senderId !== 'system') {
      const text = redactText(m.content || m.details || '');
      if (text) {
        upstream_suggestions.push({
          message_id: m.id,
          sender_id: m.senderId,
          sender_name: m.senderName || m.senderId,
          created_at: m.createdAt || null,
          non_binding_suggestion: true,
          text,
        });
      }
    }
  }
}

function resolvePacketOrigin({ resolver, canReadRoom, targetRoomId, task, session, asOfMs, actor }) {
  const user_originals = [];
  const upstream_suggestions = [];
  const allAttachmentRefs = [];
  const unavailable_refs = [];
  let trigger_message = null;
  let goal_origin_message_id = null;
  let original_request_gap = false;
  let original_request_gap_reason = null;

  if (canReadRoom && resolver.platform.room) {
    let messages = [];
    try {
      messages = resolver.platform.room.messages(targetRoomId, actor?.kind === 'bot' ? actor.id : 'user') || [];
    } catch {
      messages = [];
    }
    const originResolution = resolveGoalOrigins(resolver.platform.store, {
      roomId: targetRoomId,
      originMessageId: task?.origin_message_id || session?.origin_message_id || null,
      triggerMessageId: session?.trigger_message_id || task?.trigger_message_id || session?.origin_message_id || null,
      task,
      session,
      asOfMs,
      messages,
    });
    goal_origin_message_id = originResolution.goal_origin_message_id;
    original_request_gap = originResolution.original_request_gap;
    original_request_gap_reason = originResolution.gap_reason;
    if (originResolution.trigger_message) {
      const tm = originResolution.trigger_message;
      trigger_message = {
        message_id: tm.id,
        sender_id: tm.senderId || 'user',
        seq: tm.sequence ?? null,
        created_at: tm.createdAt || null,
        text: redactText(tm.content || ''),
      };
    }
    collectSourceMessages({ originResolution, allAttachmentRefs, user_originals, goal_origin_message_id, upstream_suggestions });
  } else if (targetRoomId && !canReadRoom) {
    unavailable_refs.push({ kind: 'room', id: targetRoomId, reason: 'access_denied' });
    original_request_gap = true;
    original_request_gap_reason = 'room_access_denied';
  }
  return { allAttachmentRefs, user_originals, goal_origin_message_id, trigger_message, original_request_gap, original_request_gap_reason, upstream_suggestions, unavailable_refs };
}

function collectPacketAttachments({ resolver, session, allAttachmentRefs, attachmentOffset, attachmentLimit, actor, unavailable_refs }) {
  const sessionRefs = Array.isArray(session?.resource_refs) ? session.resource_refs : [];
  const seenAtt = new Set(allAttachmentRefs.map(a => a.kind === 'workspace_file' ? `wf:${a.workspace_id}:${a.path}` : `f:${a.id}`));
  for (const ref of sessionRefs) {
    if (ref?.kind === 'file' && ref.id && !seenAtt.has(`f:${ref.id}`)) {
      const readable = resolver.platform.canReadReference(ref, { actor, session });
      if (!readable) {
        unavailable_refs.push({ kind: 'file', id: ref.id, reason: 'access_denied' });
      } else {
        const stored = resolver.platform.files?.get?.(ref.id) || resolver.platform.attachments?.find?.(ref.id);
        if (!stored) {
          unavailable_refs.push({ kind: 'file', id: ref.id, reason: 'not_found' });
        } else {
          allAttachmentRefs.push({
            kind: 'file',
            id: ref.id,
            name: stored.name || ref.id,
            mimeType: stored.mimeType || 'application/octet-stream',
            unavailable: false,
          });
          seenAtt.add(`f:${ref.id}`);
        }
      }
    } else if (ref?.kind === 'workspace_file' && ref.workspace_id && ref.path && !seenAtt.has(`wf:${ref.workspace_id}:${ref.path}`)) {
      const readable = resolver.platform.canReadReference(ref, { actor, session });
      if (!readable) {
        unavailable_refs.push({ kind: 'workspace_file', workspace_id: ref.workspace_id, path: ref.path, reason: 'access_denied' });
      } else {
        allAttachmentRefs.push({
          kind: 'workspace_file',
          id: `${ref.workspace_id}:${ref.path}`,
          workspace_id: ref.workspace_id,
          path: ref.path,
          name: ref.path.split(/[\\/]/).pop() || ref.path,
          mimeType: 'application/octet-stream',
          unavailable: false,
        });
        seenAtt.add(`wf:${ref.workspace_id}:${ref.path}`);
      }
    }
  }

  const totalAttachments = allAttachmentRefs.length;
  const safeOffset = Math.max(0, Number(attachmentOffset) || 0);
  const safeLimit = Math.max(1, Math.min(24, Number(attachmentLimit) || 12));
  const attachmentBatch = allAttachmentRefs.slice(safeOffset, safeOffset + safeLimit).map(att => {
    if (att.unavailable) {
      unavailable_refs.push({ kind: att.kind, id: att.id, name: att.name, reason: 'file_unavailable' });
      return { ...att, readable: false, reason: 'file_unavailable' };
    }
    const refCheck = att.kind === 'workspace_file'
      ? { kind: 'workspace_file', workspace_id: att.workspace_id, path: att.path }
      : { kind: 'file', id: att.id };
    const ok = resolver.platform.canReadReference(refCheck, { actor, session });
    if (!ok) {
      unavailable_refs.push({ kind: att.kind, id: att.id, name: att.name, reason: 'access_denied' });
      return { ...att, readable: false, reason: 'access_denied' };
    }
    return { ...att, readable: true };
  });
  return { totalAttachments, safeOffset, safeLimit, attachmentBatch };
}

function packetDecisions({ resolver, targetRoomId, resolved, session, task }) {
  const liveStopEpoch = targetRoomId ? resolver.platform?.deliveries?.roomStopEpoch?.(targetRoomId) : null;
  const roomDecisions = targetRoomId
    ? (resolver.cognitionStore.listDecisions({ room_id: targetRoomId, limit: null }) || [])
        .filter(d => {
          if (!d || d.decision_type !== 'proposal') return false;
          if (d.goal_id && task?.id && d.goal_id !== task.id) return false;
          if (Number.isSafeInteger(liveStopEpoch) && Number.isSafeInteger(d.stop_epoch) && d.stop_epoch < liveStopEpoch) return false;
          return true;
        })
    : [];
  const validated_direction = roomDecisions
    .filter(d => ['approved', 'revised'].includes(d.proposal_status) && !(d.objections || []).some(o => !o.resolved && o.actor_kind === 'user'))
    .map(d => ({
      decision_id: d.id,
      status: d.proposal_status,
      choice: d.ai_introduced_choice || d.chosen_option,
      impact_scope: d.impact_scope || 'broad_engineering',
      ...(d.public_message_id ? { public_message_id: d.public_message_id } : {}),
    }));
  const unsettled_choices = roomDecisions
    .filter(d => ['pending_review', 'contested'].includes(d.proposal_status) || (d.objections || []).some(o => !o.resolved && o.actor_kind === 'user'))
    .map(d => ({
      decision_id: d.id,
      status: d.proposal_status,
      choice: d.ai_introduced_choice || d.chosen_option,
      impact_scope: d.impact_scope || 'broad_engineering',
      ...(Array.isArray(d.affected_operations) && d.affected_operations.length ? { affected_operations: d.affected_operations } : {}),
      ...(Array.isArray(d.objections) && d.objections.length
        ? {
            objections: d.objections.map(o => ({
              by: o.bot_id || o.actor_kind,
              actor_kind: o.actor_kind || 'bot',
              impact: o.impact,
              alternative: o.alternative || null,
              resolved: Boolean(o.resolved),
            })),
          }
        : {}),
    }));
  const rejected_approaches = [
    ...roomDecisions
      .filter(d => d.proposal_status === 'rejected')
      .map(d => ({
        source: 'rejected_proposal',
        decision_id: d.id,
        choice: d.ai_introduced_choice || d.chosen_option,
        reason: d.independent_feedback?.at(-1)?.summary || d.objections?.at(-1)?.impact || '用户或评审否决',
      })),
    ...resolved.related_cases.flatMap(rc => (Array.isArray(rc.rejected_versions) ? rc.rejected_versions : []).map(rv => ({
      source: 'rejected_artifact_version',
      case_id: rc.id,
      version: rv.version,
      choice: rv.chosen_direction || rc.title,
      reason: rv.rejection_reason,
      ...(rv.follow_up_change ? { follow_up_change: rv.follow_up_change } : {}),
    }))),
  ];
  const first_feedback_point = session?.first_feedback_point || task?.first_feedback_point || null;
  return { validated_direction, unsettled_choices, rejected_approaches, first_feedback_point };
}

function resolvePacketContext({ task, session, user_originals, resolver, actor, targetRoomId, asOf, budgetChars }) {
  const queryText = [task?.title, task?.done_criteria, session?.work_summary, user_originals.at(-1)?.text].filter(Boolean).join(' ');
  const resolved = resolver.resolveForQuery({
    actor,
    roomId: targetRoomId,
    goalId: task?.id || null,
    query: queryText,
    capabilityTags: task?.capability_tags || [],
    asOf,
    budgetChars: Math.max(1200, Math.floor(budgetChars * 0.5)),
  });

  // Strict per-question room & visibility check: never leak private questions from other rooms when targetRoomId is null!
  const openQuestions = resolver.cognitionStore.listOpenQuestions({
    status: ['open', 'waiting'],
    ...(targetRoomId ? { room_id: targetRoomId } : {}),
  })
    .filter(q => {
      if (!targetRoomId) return q.visibility === 'shared_signal';
      if (q.room_id && q.room_id !== targetRoomId) return false;
      return !q.room_id || resolver.canActorReadRoom(actor, q.room_id);
    })
    .slice(0, 6)
    .map(q => ({ id: q.id, decision_impact: q.decision_impact, unresolved_reason: q.unresolved_reason }));
  return { resolved, openQuestions };
}
