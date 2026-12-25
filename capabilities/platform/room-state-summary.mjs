import { defaultPublicDuty } from '../bot-management/roles.mjs';
import { listMemberTemporaryFocus } from '../bot-management/service.mjs';

const LIVE_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input', 'unknown']);

/**
 * Builds a compact, deterministic, recoverable Room State Summary directly from
 * authoritative records (rooms, bots, tasks, sessions, decisions, open questions,
 * delivery results, member focus, and blocked dispatches).
 * Always filtered by the caller's visibility permissions (Section 5 & P2).
 */
export function buildRoomStateSummary(platform, roomId, { actor = null, maxMatters = 8 } = {}) {
  if (!platform?.store || !roomId) return null;
  const room = platform.store.get('rooms', roomId);
  if (!room || room.archivedAt) return null;
  if (actor?.kind === 'bot' && !(room.members || []).includes(actor.id)) return null;

  const roomWs = platform.roomWorkspaces?.(roomId) || { roomWorkspace: null, attachedWorkspaces: [] };
  const allFocus = listMemberTemporaryFocus(platform.store, { roomId });
  const focusByBot = new Map();
  for (const f of allFocus) {
    const list = focusByBot.get(f.bot_id) || [];
    list.push({ matter_key: f.matter_key, version: f.version, goal: f.goal || null, watch_changes: f.watch_changes || null });
    focusByBot.set(f.bot_id, list);
  }

  const members = (room.members || []).map(memberId => {
    if (memberId === 'user') return { id: 'user', role: 'user' };
    const bot = platform.store.get('platform-bots', memberId);
    const focuses = focusByBot.get(memberId) || [];
    return {
      id: memberId,
      name: bot?.name || memberId,
      role: bot?.built_in_role?.id || 'specialist',
      duty: bot?.public_duty || defaultPublicDuty(bot) || '',
      ...(focuses.length ? { temporary_focus_count: focuses.length, focus_versions: focuses.map(f => `${f.matter_key}:v${f.version}`) } : {}),
    };
  });

  const liveSessions = (platform.executions?.activeAllRoomSessions?.(roomId) || [])
    .filter(s => {
      if (!s || s.authority_revoked || !LIVE_SESSION_STATUSES.has(s.status)) return false;
      // Silent background research sessions stay out of foreground room state summaries while remaining readable on demand.
      if (s.delivery_mode === 'silent' || s.internal_deep_discuss === true) return false;
      // #03: Enforce private_work / session readability per caller so private sessions never leak into room summaries!
      if (s.private_work && actor?.kind === 'bot') {
        const ownerId = s.owner?.id || s.bot_id || s.execution_actor?.id || null;
        if (ownerId !== actor.id) return false;
      }
      if (actor && platform.executions?.canRead) {
        return platform.executions.canRead({ kind: 'session', id: s.id }, s, { actor });
      }
      return true;
    });
  const sessionsByTask = new Map();
  const orphanSessions = [];
  for (const s of liveSessions) {
    const compact = {
      session_id: s.id,
      engine: s.work_engine?.id || s.engine,
      status: s.status,
      access: s.access || 'write',
      owner_bot_id: s.owner?.id || s.bot_id || null,
      goal_revision: s.goal_revision ?? 1,
      delivered_goal_revision: s.delivered_goal_revision ?? null,
      can_continue: Boolean(s.can_continue),
      has_native: Boolean(s.native?.session_id),
      ...(s.work_summary ? { work_summary: String(s.work_summary) } : {}),
      ...(s.first_feedback_point ? { first_feedback_point: s.first_feedback_point } : {}),
    };
    if (s.task_id) {
      const list = sessionsByTask.get(s.task_id) || [];
      list.push(compact);
      sessionsByTask.set(s.task_id, list);
    } else {
      orphanSessions.push(compact);
    }
  }

  const rawTasks = (platform.tasks?.rawForRoom?.(roomId) || [])
    .filter(t => ['active', 'waiting'].includes(t.status))
    .slice(0, maxMatters);

  const deliveryResults = platform.cognitionStore?.listUndisplayedResults
    ? (platform.store.list('delivery-results') || []).filter(r => r && r.room_id === roomId)
    : [];
  const deliverablesByTask = new Map();
  for (const dr of deliveryResults) {
    if (!dr.task_id) continue;
    const list = deliverablesByTask.get(dr.task_id) || [];
    list.push({
      result_id: dr.result_id,
      revision: dr.result_revision || 1,
      title: dr.title || '',
      adopted_state: dr.adopted_state || (dr.confirmed_at ? 'confirmed' : dr.displayed_at ? 'displayed' : 'delivered'),
      ...(dr.rejection_reason ? { rejection_reason: dr.rejection_reason } : {}),
    });
    deliverablesByTask.set(dr.task_id, list);
  }

  const matters = rawTasks.map(t => ({
    goal_id: t.id,
    goal_revision: t.goal_revision || 1,
    revision: t.revision || 1,
    title: t.title,
    intent: t.intent || 'inquiry',
    status: t.status,
    owner_bot_id: t.owner_bot_id || null,
    goal_origin_message_id: t.goal_origin_message_id || t.origin_message_id || null,
    ...(t.trigger_message_id && t.trigger_message_id !== t.goal_origin_message_id ? { trigger_message_id: t.trigger_message_id } : {}),
    ...(t.gate?.locked ? { gate_locked: true, gate_reason: t.gate.reason || '' } : {}),
    ...(t.waiting_reason ? { waiting_reason: t.waiting_reason } : {}),
    ...(t.waiting_on ? { waiting_on: t.waiting_on } : {}),
    ...(t.live_summary ? { live_summary: t.live_summary } : {}),
    active_sessions: (sessionsByTask.get(t.id) || []).slice(-4),
    recent_deliverables: (deliverablesByTask.get(t.id) || []).slice(-3),
  }));

  const allPendingGovernance = platform.tasks?.listPendingGovernanceNotices?.(roomId) || [];
  const governanceSnapshotAt = new Date().toISOString();
  const pendingGovernanceNotices = allPendingGovernance
    .map(n => ({
      id: n.id,
      kind: n.kind || 'proposal',
      task_id: n.task_id || null,
      task_title: n.task_title || n.title || null,
      by: n.bot_name || n.actor_id || n.bot_id || null,
      requested_status: n.requested_status || null,
      ...(n.waiting_on ? { waiting_on: n.waiting_on } : {}),
      summary: n.summary || n.live_summary || null,
      at: n.at || n.createdAt || null,
    }));

  const rawDecisions = platform.cognitionStore?.listDecisions?.({ room_id: roomId, limit: null }) || [];
  const decisions = rawDecisions
    .filter(d => d && d.decision_type !== 'l4_shadow')
    .map(d => ({
      id: d.id,
      decision_type: d.decision_type,
      status: d.proposal_status || 'recorded',
      chosen_option: d.chosen_option,
      ...(d.goal_id ? { goal_id: d.goal_id } : {}),
      ...(d.goal_revision != null ? { goal_revision: d.goal_revision } : {}),
      ...(d.impact_scope ? { impact_scope: d.impact_scope } : {}),
      ...(d.original_user_request?.authorization_scope ? { authorization_scope: d.original_user_request.authorization_scope } : {}),
      ...(d.decision_type === 'proposal' ? { user_approved_execution: Boolean(d.user_approved_execution) } : {}),
      ...(d.proposed_by_bot_id ? { proposed_by: d.proposed_by_bot_id } : {}),
      ...(d.proposed_turn_id ? { proposed_turn_id: d.proposed_turn_id } : {}),
      ...(Array.isArray(d.objections) && d.objections.length ? {
        objection_count: d.objections.length,
        objections: d.objections.map(o => ({
          by: o.bot_id || o.actor_kind || 'bot',
          impact: o.impact,
          ...(o.alternative ? { alternative: o.alternative } : {}),
        })),
      } : {}),
      ...(Array.isArray(d.independent_feedback) && d.independent_feedback.length ? { feedback_count: d.independent_feedback.length } : {}),
    }));

  const openQuestions = (platform.cognitionStore?.listOpenQuestions?.({ status: ['open', 'waiting'], room_id: roomId }) || [])
    .slice(0, 6)
    .map(q => ({
      id: q.id,
      decision_impact: q.decision_impact,
      unresolved_reason: q.unresolved_reason,
      status: q.status,
      ...(Array.isArray(q.watchers) && q.watchers.length ? { watchers: q.watchers.slice(0, 6) } : {}),
    }));

  const openPrompts = (platform.room?.listOpenPrompts?.(roomId) || [])
    .slice(0, 6)
    .map(p => ({ message_id: p.message_id, kind: p.kind, title: p.title, sender_id: p.sender_id }));

  const blockedDispatches = (platform.store.list('dispatch-blocks') || [])
    .filter(b => b?.room_id === roomId && ['blocked_by_update', 'ready_to_resume'].includes(b.status))
    .slice(-4)
    .map(b => ({ id: b.id, status: b.status, engine: b.engine, work_summary: b.work_summary, reason: b.reason }));

  const stopEpoch = platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
  const horizon = platform.attentionSurface?.getRoomHorizon?.(roomId) || null;
  const rawSpeed = platform.inferenceSpeed?.roomSpeedSummary?.(roomId) || null;
  const inferenceSpeed = rawSpeed && (rawSpeed.active || rawSpeed.has_advice)
    ? {
        active: rawSpeed.active,
        badge_label: rawSpeed.badge_label,
        downgraded: rawSpeed.downgraded,
        paused: rawSpeed.paused,
        items: rawSpeed.items.map(it => ({
          id: it.id,
          scope_kind: it.scope_kind,
          task_id: it.task_id,
          engine_id: it.engine_id,
          model_id: it.model_id,
          speed: it.speed,
          label: it.label,
          source: it.source,
          revision: it.revision,
          eligibility: it.eligibility,
          ...(it.last_result?.status ? { last_status: it.last_result.status } : {}),
        })),
        // Cross-room privacy: NEVER inject global Tank-level advice headlines (which may mention other rooms)
        // into a business room's Bot context! Surface only room-scoped advice or a privacy-safe boolean hint.
        ...(() => {
          const allAdv = Array.isArray(rawSpeed.advice) ? rawSpeed.advice : [];
          const roomAdv = allAdv.filter(a => a.scope !== 'tank');
          const hasTankAdv = allAdv.some(a => a.scope === 'tank');
          return {
            ...(roomAdv.length ? { open_advice: roomAdv.map(a => ({ id: a.id, headline: a.headline, recommended_action: a.recommended_action })) } : {}),
            ...(hasTankAdv ? { has_platform_quota_advice: true } : {}),
          };
        })(),
      }
    : null;
  const stateVersion = JSON.stringify([
    room.revision ?? 0,
    room.room_lifecycle || 'project',
    room.promoted_at || '',
    stopEpoch,
    horizon?.resurface_at || '',
    inferenceSpeed ? inferenceSpeed.items.map(it => `${it.id}:r${it.revision}:${it.speed}:${it.eligibility}:${it.last_status || ''}`) : '',
    members.map(m => `${m.id}:${(m.focus_versions || []).join(',')}`),
    matters.map(m => `${m.goal_id}:g${m.goal_revision}:r${m.revision}:${m.status}:${m.active_sessions.map(s => `${s.session_id}:${s.status}:${s.delivered_goal_revision ?? ''}`).join(',')}:${m.recent_deliverables.map(d => `${d.result_id}:v${d.revision}:${d.adopted_state}`).join(',')}`),
    orphanSessions.slice(-4).map(s => `${s.session_id}:${s.status}:${s.delivered_goal_revision ?? ''}`),
    decisions.map(d => `${d.id}:${d.status}:${d.authorization_scope || ''}:${d.user_approved_execution ? '1' : '0'}:${d.objection_count || 0}:${d.feedback_count || 0}:${(d.objections || []).map(o => o.impact).join('|')}`),
    openQuestions.map(q => `${q.id}:${q.status}`),
    openPrompts.map(p => p.message_id),
    blockedDispatches.map(b => `${b.id}:${b.status}`),
    pendingGovernanceNotices.map(n => n.id),
  ]);

  return {
    type: 'room_state_summary',
    room_id: roomId,
    room_name: room.name || roomId,
    room_lifecycle: room.room_lifecycle || 'project',
    ...(room.promoted_at ? { promoted_at: room.promoted_at } : {}),
    ...(horizon ? { horizon } : {}),
    lead_bot_id: room.lead_bot_id || null,
    stop_epoch: stopEpoch,
    state_version: stateVersion,
    workspaces: {
      ...(roomWs.roomWorkspace ? { room: { id: roomWs.roomWorkspace.id, name: roomWs.roomWorkspace.name } } : {}),
      attached: (roomWs.attachedWorkspaces || []).map(w => ({ id: w.id, name: w.name, write: w.write !== false })),
    },
    members,
    matters,
    ...(pendingGovernanceNotices.length ? {
      pending_governance_notices: pendingGovernanceNotices,
      pending_governance_notices_total: allPendingGovernance.length,
      governance_snapshot_at: governanceSnapshotAt,
    } : {}),
    ...(orphanSessions.length ? { standalone_sessions: orphanSessions.slice(-4) } : {}),
    ...(decisions.length ? { decisions } : {}),
    ...(openQuestions.length ? { open_questions: openQuestions } : {}),
    ...(openPrompts.length ? { open_prompts: openPrompts } : {}),
    ...(blockedDispatches.length ? { blocked_dispatches: blockedDispatches } : {}),
    ...(inferenceSpeed ? { inference_speed: inferenceSpeed } : {}),
  };
}
