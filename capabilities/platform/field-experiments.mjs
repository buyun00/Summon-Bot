import { reject } from './contract.mjs';
import { contextRoomId, assertRoomAccess, resolveEventId } from './field-scope.mjs';

function surfaceMandateCard({ args, draft, platform, roomId, actor }) {
  let cardMessageId = null;
  if (args.surface_card !== false) {
    const scopeLabel = draft.scope?.experiment_only !== false ? '仅限隔离实验目录' : '允许授权工作区';
    const roomScopeLabel = Array.isArray(draft.scope?.rooms) && draft.scope.rooms.length
      ? `限定群：${draft.scope.rooms.map(rid => platform.store?.get?.('rooms', rid)?.name || String(rid).slice(0, 8)).join('、')}`
      : '跨群通用';
    const costLabel = Number(draft.resources?.max_cost_usd || 0) > 0
      ? `费用上限 $${Number(draft.resources.max_cost_usd).toFixed(2)}`
      : '禁止额外付费 ($0)';
    const engineLabel = Array.isArray(draft.resources?.engines) && draft.resources.engines.length
      ? `可用引擎：${draft.resources.engines.join('、')}`
      : '可用引擎：现有已启用引擎';
    const freqParts = [
      draft.frequency_limit ? `每 ${draft.frequency_limit.period_hours} 小时最多 ${draft.frequency_limit.max_per_period} 次` : '不限频',
      draft.duration_limit_minutes ? `单次≤${draft.duration_limit_minutes} 分钟` : '不限时',
      `并发≤${draft.resources?.max_concurrency || 1}`,
    ];
    const freqLabel = `节奏：${freqParts.join(' · ')}`;
    const termsSummary = [
      draft.summary || draft.title,
      `范围：${roomScopeLabel}｜${scopeLabel}`,
      `允许：${(draft.allowed_actions || []).join('、') || (draft.scope?.experiment_only !== false ? 'discover、local_experiment、evaluate' : 'discover、execute、evaluate')}`,
      `禁止：${(draft.forbidden_actions || []).join('、') || '无'}`,
      `资源：${engineLabel}｜${costLabel}｜${draft.resources?.yield_to_foreground !== false ? '前台优先让路' : '后台独立'}`,
      freqLabel,
      `交付：${draft.delivery_target || 'summon_hub'}｜有效期：${draft.valid_until || '长期有效（直至暂停或撤销）'}`,
      ...(Array.isArray(draft.supersedes_mandate_ids) && draft.supersedes_mandate_ids.length
        ? [`替代：确认后自动替代旧委托 ${draft.supersedes_mandate_ids.join('、')}`]
        : []),
      `撤回：${draft.revocation_rule || '随时可暂停或撤销'}`,
    ].join('\n');
    const cardPayload = {
      kind: 'mandate',
      status: 'open',
      mandate_id: draft.mandate_id || draft.id,
      mandate_version: draft.version || 1,
      title: draft.title,
      summary: termsSummary,
      scope: draft.scope,
      allowed_actions: draft.allowed_actions,
      forbidden_actions: draft.forbidden_actions,
      resources: draft.resources,
      frequency_limit: draft.frequency_limit,
      duration_limit_minutes: draft.duration_limit_minutes,
      delivery_target: draft.delivery_target,
      valid_until: draft.valid_until,
      revocation_rule: draft.revocation_rule,
    };
    try {
      if (roomId && platform.room?.send) {
        const sent = platform.room.send(roomId, {
          text: `已整理常驻委托草案「${draft.title}」，请核对完整条款后点击确认授权：`,
          card: cardPayload,
        }, actor.kind === 'bot' ? actor.id : 'platform');
        cardMessageId = sent?.message?.id || sent?.id || null;
      } else if (platform.surfaceToSummon) {
        const surfaced = platform.surfaceToSummon({
          kind: 'mandate',
          title: draft.title,
          summary: termsSummary,
          badge: '委托草案',
          card: cardPayload,
          sourceKey: `mandate_draft:${draft.id}`,
          respectPresence: false,
        });
        cardMessageId = surfaced?.message?.id || null;
      }
      if (cardMessageId) {
        platform.cognitionStore.setMandateCardMessage?.(draft.id, cardMessageId);
      }
    } catch {}
  }
  return cardMessageId;
}

export function draftMandate({ platform, args, context, actor }) {
  if (!platform.cognitionStore?.createMandateDraft) reject('unavailable', 'Mandate store unavailable', 503);
  const roomId = contextRoomId(args, context);
  if (roomId) assertRoomAccess(platform, roomId, actor, context);
  const allowedActions = Array.isArray(args.allowed_actions_list) && args.allowed_actions_list.length
    ? args.allowed_actions_list
    : undefined;
  const rawScope = args.scope && typeof args.scope === 'object'
    ? { ...args.scope }
    : (roomId ? { rooms: [roomId], experiment_only: true } : { experiment_only: true });
  // Normalize workspace IDs/names in scope.workspaces to canonical disk paths when registered.
  if (Array.isArray(rawScope.workspaces) && rawScope.workspaces.length && platform.workspaceRecords) {
    const wsList = platform.workspaceRecords() || [];
    rawScope.workspaces = rawScope.workspaces.map(entry => {
      const raw = String(entry || '').trim();
      if (!raw) return raw;
      const hit = wsList.find(w => w && (w.id === raw || w.name === raw));
      return hit?.path || raw;
    }).filter(Boolean);
  }
  const scope = rawScope;
  const draft = platform.cognitionStore.createMandateDraft({
    title: args.title || args.summary,
    summary: args.summary || args.title || '',
    room_id: roomId,
    source_message_id: resolveEventId(args.origin_message_id || args.message_id),
    ...(args.supersedes_mandate_id ? { supersedes_mandate_id: args.supersedes_mandate_id } : {}),
    ...(Array.isArray(args.supersedes_mandate_ids) && args.supersedes_mandate_ids.length ? { supersedes_mandate_ids: args.supersedes_mandate_ids } : {}),
    scope,
    ...(allowedActions ? { allowed_actions: allowedActions } : {}),
    ...(Array.isArray(args.forbidden_actions) && args.forbidden_actions.length ? { forbidden_actions: args.forbidden_actions } : {}),
    ...(args.resources && typeof args.resources === 'object' ? { resources: args.resources } : {}),
    ...(args.frequency_limit && typeof args.frequency_limit === 'object' ? { frequency_limit: args.frequency_limit } : {}),
    ...(args.duration_limit_minutes != null ? { duration_limit_minutes: args.duration_limit_minutes } : {}),
    delivery_target: args.delivery_target || (roomId ? `room:${roomId}` : 'summon_hub'),
    ...(args.valid_until ? { valid_until: args.valid_until } : {}),
    ...(args.revocation_rule ? { revocation_rule: args.revocation_rule } : {}),
    activate: false, // Bots ALWAYS draft; explicit user confirmation activates!
  }, actor);

  const cardMessageId = surfaceMandateCard({ args, draft, platform, roomId, actor });
  return {
    mandate: { ...draft, ...(cardMessageId ? { source_card_message_id: cardMessageId } : {}) },
    card_message_id: cardMessageId,
    note: '常驻委托草案已创建（status:"draft"），须用户明确确认后才生效；未确认前不可执行受托写操作。',
  };
}

export function listMandates({ platform, args, context, actor }) {
  if (!platform.cognitionStore?.listMandates) reject('unavailable', 'Mandate store unavailable', 503);
  const explicitRoomId = args.room_id !== undefined ? contextRoomId(args, context) : null;
  const activeRoomId = context.session?.origin_room?.kind === 'room'
    ? context.session.origin_room.id
    : (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null);
  const items = platform.cognitionStore.listMandates({
    status: args.status || null,
    room_id: explicitRoomId || null,
  }).filter(m => {
    if (actor.kind !== 'bot') return true;
    const rooms = Array.isArray(m.scope?.rooms) && m.scope.rooms.length ? m.scope.rooms : (m.room_id ? [m.room_id] : []);
    if (!rooms.length) return true;
    return rooms.some(rid => {
      const room = platform.store?.get?.('rooms', rid);
      return Boolean(room && (room.members?.includes(actor.id) || room.mode === 'group'));
    });
  }).map(m => {
    const rooms = Array.isArray(m.scope?.rooms) && m.scope.rooms.length ? m.scope.rooms : (m.room_id ? [m.room_id] : []);
    const inCurrentScope = !rooms.length || (activeRoomId && rooms.includes(activeRoomId) && platform.roomMembers(activeRoomId).includes(actor.id));
    return {
      mandate_id: m.mandate_id || m.id,
      version: m.version || 1,
      status: m.status,
      title: m.title,
      summary: m.summary,
      scope: m.scope,
      room_id: m.room_id || null,
      allowed_actions: m.allowed_actions || [],
      forbidden_actions: m.forbidden_actions || [],
      resources: m.resources || {},
      frequency_limit: m.frequency_limit || null,
      duration_limit_minutes: m.duration_limit_minutes || null,
      delivery_target: m.delivery_target || 'summon_hub',
      valid_until: m.valid_until || null,
      ...(Array.isArray(m.supersedes_mandate_ids) && m.supersedes_mandate_ids.length ? { supersedes_mandate_ids: m.supersedes_mandate_ids } : {}),
      ...(m.superseded_by ? { superseded_by: m.superseded_by } : {}),
      revocation_rule: m.revocation_rule || null,
      usage_ledger: m.usage_ledger || null,
      use: inCurrentScope ? 'effective' : 'reference',
      authority_granted: Boolean(inCurrentScope && m.status === 'active'),
    };
  });
  return { items };
}

export function prepareExperiment({ platform, args, context, actor }) {
  if (!platform.attentionScheduler?.prepareAutonomousExperiment) reject('unavailable', 'Experiment scheduler unavailable', 503);
  if (!args.mandate_id) reject('invalid_arguments', 'mandate_id is required for prepare_experiment');
  let roomId = contextRoomId(args, context);
  if (!roomId && args.action_id && platform.cognitionStore?.getFollowUpAction) {
    roomId = platform.cognitionStore.getFollowUpAction(args.action_id)?.room_id || null;
  }
  if (!roomId && platform.cognitionStore?.getMandate) {
    const m = platform.cognitionStore.getMandate(args.mandate_id);
    if (m) {
      const mRooms = Array.isArray(m.scope?.rooms) && m.scope.rooms.length
        ? m.scope.rooms
        : (m.room_id ? [m.room_id] : []);
      if (mRooms.length === 1) roomId = mRooms[0];
    }
  }
  if (roomId) assertRoomAccess(platform, roomId, actor, context);
  const roomWs = roomId && platform.roomWorkspaces ? platform.roomWorkspaces(roomId) : null;
  const roomProdPaths = [
    roomWs?.roomWorkspace?.path,
    ...((roomWs?.attachedWorkspaces || []).map(w => w?.path)),
    ...(Array.isArray(args.prod_workspace_paths) ? args.prod_workspace_paths : []),
  ].filter(Boolean);
  const state = platform.attentionScheduler.prepareAutonomousExperiment({
    mandateId: args.mandate_id,
    expectedMandateVersion: args.mandate_version ?? null,
    engineId: args.engine_id || 'codex',
    roomId,
    title: args.title || args.summary || 'Autonomous Experiment',
    objective: args.objective || args.summary || '',
    expectedImprovement: args.expected_improvement || '',
    baselineSummary: args.baseline_summary || '',
    evaluationPlan: args.evaluation_plan || '',
    decisionId: args.decision_id || null,
    actionId: args.action_id || null,
    prodWorkspacePaths: [...new Set(roomProdPaths)],
    estimatedCostUsd: Number(args.estimated_cost_usd) || 0,
  });
  return {
    experiment: state,
    next_step: `实验隔离工作区已就绪（status:"prepared"）。请用 summon_open_session({ engine: "${state.engine_id}", workspace: "${state.isolation.experiment_workspace}", source_kind: "mandate", mandate_id: "${state.mandate_id}", mandate_version: ${state.mandate_version}, experiment_id: "${state.experiment_id}", ... }) 启动；完成后调 summon_manage_field({ action: "complete_experiment", experiment_id: "${state.experiment_id}", ... }) 提交独立评价并结算回收。`,
  };
}

export function completeExperiment(platform, args, context) {
  const actor = context?.actor || context;
  if (!platform.attentionScheduler?.completeExperiment) reject('unavailable', 'Experiment scheduler unavailable', 503);
  const expId = args.experiment_id || args.id;
  if (!expId) reject('invalid_arguments', 'experiment_id is required for complete_experiment');
  const exp = platform.attentionScheduler.getExperiment?.(expId);
  if (!exp) reject('experiment_not_found', `Experiment not found: ${expId}`, 404);
  if (exp.room_id) assertRoomAccess(platform, exp.room_id, actor, context?.actor ? context : null);
  return platform.attentionScheduler.completeExperiment(expId, {
    observedResult: args.observed_result || args.summary || '',
    evaluationVerdict: args.evaluation_verdict || 'inconclusive',
    independentEvaluatorRef: args.independent_evaluator_ref || null,
    unverifiedItems: Array.isArray(args.unverified_items) ? args.unverified_items : [],
    deliverySummary: args.delivery_summary || args.resolution || '',
    applicableConditions: args.applicable_conditions || '',
    knownLimitations: args.known_limitations || '',
    artifacts: Array.isArray(args.artifact_refs) ? args.artifact_refs : [],
    costUsd: Number(args.cost_usd) || 0,
  });
}
