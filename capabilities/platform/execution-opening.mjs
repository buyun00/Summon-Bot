import { defaultEngineTiers } from '../../bot/src/agent/connections.mjs';
import { reject } from './contract.mjs';
import { sessionResourcesDir } from './session-work.mjs';
import { sessionRecords } from './execution-records.mjs';

export function assertCanStart(executions, target, context) {
  const liveSession = executions.record(target);
  if (context.conversation?.kind === 'deep_engine' && !(liveSession?.internal_deep_discuss === true && liveSession?.access === 'read')) {
    reject('deep_engine_read_only', 'Deep-discussion runner can only start read-only internal_deep_discuss sessions', 403);
  }
  executions.platform.assertCanSubmit(context, liveSession);
  if (liveSession?.mandate_id) {
    const exp = liveSession.experiment_id ? executions.platform.attentionScheduler?.getExperiment?.(liveSession.experiment_id) : null;
    if (liveSession.experiment_id && (!exp || !['prepared', 'running'].includes(exp.status))) {
      reject('experiment_invalid_state', `关联实验 ${liveSession.experiment_id} 当前状态不可启动`, 409);
    }
    const liveMandate = executions.platform.cognitionStore?.getMandate?.(liveSession.mandate_id) || null;
    const isExperimentScoped = Boolean(exp || (liveMandate && liveMandate.scope?.experiment_only !== false));
    const resolveWorkspacePath = refOrPath => {
      if (!refOrPath || typeof refOrPath !== 'string') return null;
      const hit = (executions.platform.workspaceRecords?.() || []).find(w => w && (w.id === refOrPath || w.name === refOrPath));
      return hit?.path || null;
    };
    const reserved = executions.resources?.mandateReservedUsage?.(liveSession.mandate_id) || { reserved_cost_usd: 0 };
    const mAuth = executions.platform.cognitionStore?.checkMandateAuthority?.(liveSession.mandate_id, {
      action: isExperimentScoped ? 'local_experiment' : null,
      expectedVersion: liveSession.mandate_version ?? exp?.mandate_version ?? null,
      engineId: liveSession.work_engine?.id || liveSession.engine,
      roomId: exp?.room_id || liveSession.origin_room?.id || liveSession.trigger_room_id || context.origin?.trigger_room_id || null,
      workspaceId: liveSession.workspace_ref?.id || null,
      workspacePath: liveSession.workspace?.path || null,
      resolveWorkspacePath,
      expectedExperimentWorkspace: exp?.isolation?.experiment_workspace || null,
      experimentId: liveSession.experiment_id || null,
      reservedCostUsd: reserved.reserved_cost_usd || 0,
      experimentStartedAt: exp?.started_at || null,
    });
    if (mAuth && !mAuth.allowed) reject(mAuth.code || 'mandate_denied', mAuth.reason, 403);
  }
  const liveRoomId = liveSession?.origin_room?.id || null;
  if (liveRoomId && Number.isSafeInteger(liveSession?.stop_epoch)) {
    const roomEpoch = executions.platform.deliveries?.roomStopEpoch?.(liveRoomId) ?? 0;
    if (liveSession.stop_epoch < roomEpoch) reject('stop_epoch_stale', 'Room was stopped before submission', 409);
  }
  const notices = [];
  const expectedGoalRev = Number.isSafeInteger(liveSession?.requested_goal_revision)
    ? liveSession.requested_goal_revision
    : (Number.isSafeInteger(liveSession?.goal_revision) ? liveSession.goal_revision : null);
  if (liveSession?.task_id && expectedGoalRev != null) {
    const liveTask = executions.platform.tasks?.get?.(liveSession.task_id);
    if (liveTask && (liveTask.goal_revision || 1) > expectedGoalRev) {
      notices.push({
        code: 'goal_revision_stale',
        expected_goal_revision: expectedGoalRev,
        live_goal_revision: liveTask.goal_revision,
        message: `软提醒：目标范围已更新至 g${liveTask.goal_revision}（请求原版本为 g${expectedGoalRev}），请核对最新目标原话。`,
      });
    }
  }
  if (liveSession) {
    const boundary = executions.platform.cognitionStore?.checkExecutionProposalBoundary?.({
      roomId: liveRoomId,
      goalId: liveSession.task_id || null,
      actor: context.actor,
      access: liveSession.access || null,
      isSample: Boolean(liveSession.sample_scope || liveSession.experiment_id),
      experimentId: liveSession.experiment_id || null,
      turnId: context.origin?.run_id || null,
      stopEpoch: Number.isSafeInteger(liveSession.stop_epoch) ? liveSession.stop_epoch : null,
      liveStopEpoch: liveRoomId ? (executions.platform.deliveries?.roomStopEpoch?.(liveRoomId) ?? 0) : null,
    });
    if (boundary && !boundary.allowed && boundary.code === 'stop_epoch_stale') {
      reject(boundary.code, boundary.reason, 409, boundary);
    }
    if (boundary?.notices?.length) notices.push(...boundary.notices);
  }
  return notices;
}

export function prepareEngineInput(executions, session, args) {
  const raw = args.input;
  const basePayload = typeof raw === 'string'
    ? { text: raw }
    : (raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : { text: String(raw ?? '') });
  const sessionEnv = args.env !== undefined ? args.env : basePayload.env;
  const sessionApiGrants = args.api_grants !== undefined ? args.api_grants : basePayload.api_grants;
  delete basePayload.env;
  delete basePayload.api_grants;
  // Never trust caller-supplied host paths; only platform-authorized resource_refs may populate these.
  delete basePayload.materialized_resources;
  delete basePayload.session_resources_dir;
  delete basePayload.mounted_workspaces;
  delete basePayload.extra_dirs;
  delete basePayload.cognition_snapshot_path;
  delete basePayload.cognition_query_token;
  const tiers = executions.platform.models?.engineTiers?.(session.work_engine.id) || {};
  const fallbackDefaults = defaultEngineTiers(session.work_engine.id);
  const rawTier = typeof args.tier === 'string' && args.tier.trim()
    ? args.tier.trim().toLowerCase()
    : (typeof basePayload.tier === 'string' && basePayload.tier.trim() ? basePayload.tier.trim().toLowerCase() : '');
  const explicitModel = typeof basePayload.model === 'string' && basePayload.model.trim() ? basePayload.model.trim() : '';
  const explicitEffort = typeof basePayload.effort === 'string' && basePayload.effort.trim() ? basePayload.effort.trim().toLowerCase() : '';
  const effectiveTierKey = explicitModel
    ? (rawTier || null)
    : (rawTier && tiers[rawTier]
      ? rawTier
      : (tiers.standard ? 'standard' : (fallbackDefaults.standard ? 'standard' : (tiers.fast ? 'fast' : null))));
  const chosenTier = effectiveTierKey ? (tiers[effectiveTierKey] || fallbackDefaults[effectiveTierKey] || null) : null;
  if (!explicitModel && chosenTier?.model) basePayload.model = chosenTier.model;
  if (!explicitEffort && chosenTier?.effort) basePayload.effort = chosenTier.effort;
  delete basePayload.tier;
  const effectiveModel = typeof basePayload.model === 'string' && basePayload.model.trim() ? basePayload.model.trim() : null;
  const effectiveEffort = typeof basePayload.effort === 'string' && basePayload.effort.trim() ? basePayload.effort.trim().toLowerCase() : null;
  if (effectiveEffort) basePayload.effort = effectiveEffort;
  if (session.sandbox) basePayload.sandbox = session.sandbox;
  session = executions.platform.store.save(sessionRecords, {
    id: session.id,
    requested_tier: rawTier || null,
    effective_tier: effectiveTierKey,
    effective_model: effectiveModel,
    effective_effort: effectiveEffort,
  });
  return { session, basePayload, sessionEnv, sessionApiGrants, effectiveTierKey, effectiveModel, effectiveEffort };
}

export function withSessionResources(executions, prepared, matBatch, context) {
  const { session, basePayload, sessionEnv, sessionApiGrants, effectiveTierKey, effectiveModel, effectiveEffort } = prepared;
  if (matBatch.materialized.length) basePayload.materialized_resources = matBatch.materialized;
  if (matBatch.unavailable.length) basePayload.unavailable_resources = matBatch.unavailable;
  if (matBatch.has_more) {
    basePayload.resource_batch_meta = {
      total: matBatch.total,
      offset: matBatch.offset,
      limit: matBatch.limit,
      has_more: true,
      next_offset: matBatch.next_offset,
    };
  }
  basePayload.session_resources_dir = sessionResourcesDir(executions.platform.dataRoot, session.id);

  let preparedGoalRevision = null;
  // Assemble versioned primary-source snapshot & issue short-lived session-scoped cognition query token (Section 3.4 & 6)
  if (executions.platform.cognitionResolver) {
    try {
      const linkedTask = session.task_id ? executions.platform.tasks?.get?.(session.task_id) : null;
      const deliveredRev = session.goal_revision || linkedTask?.goal_revision || 1;
      const packet = executions.platform.cognitionResolver.assembleWorkerPacket({
        actor: context.actor,
        session,
        task: linkedTask,
        roomId: session.origin_room?.id || null,
        goalRevision: deliveredRev,
      });
      const snap = executions.platform.cognitionResolver.writeSessionSnapshotFile(session, packet);
      if (snap?.path) basePayload.cognition_snapshot_path = snap.path;
      basePayload.goal_revision = deliveredRev;
      // Inject complete three-layer handoff highlights in latest-first order (never drop newest via .slice(-3)!)
      const handoffLines = [];
      if (packet.first_feedback_point) {
        handoffLines.push(`- 首个可见反馈点：${packet.first_feedback_point}`);
      }
      if (Array.isArray(packet.validated_direction) && packet.validated_direction.length) {
        handoffLines.push(`- 已认可的方向：${packet.validated_direction.map(v => v.choice).join('；')}`);
      }
      if (Array.isArray(packet.unsettled_choices) && packet.unsettled_choices.length) {
        handoffLines.push(`- 尚未确定的选择：${packet.unsettled_choices.map(u => `${u.choice}[${u.status}]`).join('；')}`);
      }
      if (Array.isArray(packet.rejected_approaches) && packet.rejected_approaches.length) {
        handoffLines.push(`- 本目标/本群已否决或撤销的做法（请勿沿用，如与上游建议冲突以用户原话与否定记录为准）：${packet.rejected_approaches.map(r => `${r.choice || r.summary}${r.reason ? `(${r.reason})` : ''}`).join('；')}`);
      }
      const refCases = (Array.isArray(packet.related_cases) ? packet.related_cases : [])
        .filter(rc => !(rc.room_id && rc.room_id === packet.room_id && packet.goal_id && rc.goal_id === packet.goal_id));
      const refCounters = Array.isArray(packet.counterexamples) ? packet.counterexamples : [];
      if (refCases.length || refCounters.length) {
        const refSummary = [
          ...refCounters.slice(0, 3).map(c => `[反例参考 ${c.origin?.room_name || c.origin?.room_id || '全局'}] ${c.subject}: ${c.proposition}`),
          ...refCases.slice(0, 3).map(rc => {
            const userRej = (rc.rejected_versions || []).filter(rv => rv?.source_kind !== 'bot_review').length;
            const botRework = (rc.bot_rework_notes || []).length + (rc.rejected_versions || []).filter(rv => rv?.source_kind === 'bot_review').length;
            const tags = [
              rc.terminal_status || rc.usability_status || 'ref',
              ...(userRej ? [`含 ${userRej} 条用户否决记录`] : []),
              ...(botRework ? [`含 ${botRework} 条自检返修记录`] : []),
            ].join('，');
            return `[历史案例参考 ${rc.origin?.room_name || rc.room_id || '跨群'}#${String(rc.id || '').slice(0, 8)}] ${rc.title}（${tags}）`;
          }),
        ];
        handoffLines.push(`- 可查阅的历史案例与反例参考（use:"reference"，非本目标自动禁令，须结合本群环境与版本独立判断，详情见快照或认知查询通道）：${refSummary.join('；')}`);
      }
      if (snap?.path) {
        handoffLines.push(`- 完整无截断一手原话与上下文快照：${snap.path}`);
      }
      if (handoffLines.length && typeof basePayload.text === 'string' && !basePayload.text.includes('[三层交接与反馈要点]')) {
        basePayload.text = `${basePayload.text}\n\n[三层交接与反馈要点]\n${handoffLines.join('\n')}\n- 交付回传时请标明实际验证过的效果、已知缺口和仍待判断的地方，不只回报退出码 0。`;
      }
      // #06: Do NOT persist delivered_goal_revision here before the engine process actually starts & accepts input!
      // Return it as prepared_goal_revision so open() commits delivered_goal_revision ONLY after confirmed acceptance.
      preparedGoalRevision = deliveredRev;
      const issued = executions.platform.cognitionResolver.issueSessionQueryToken({
        session,
        actor: context.actor,
        goalId: session.task_id || null,
        goalRevision: deliveredRev,
        roomId: session.origin_room?.id || null,
        stopEpoch: session.stop_epoch || 0,
      });
      if (issued?.token) basePayload.cognition_query_token = issued.token;
    } catch {
      preparedGoalRevision = null;
    }
  }

  return {
    engine: session.work_engine.id,
    ...(sessionEnv !== undefined ? { env: sessionEnv } : {}),
    ...(sessionApiGrants !== undefined ? { api_grants: sessionApiGrants } : {}),
    ...(effectiveTierKey ? { tier: effectiveTierKey } : {}),
    ...(effectiveModel ? { model: effectiveModel } : {}),
    ...(effectiveEffort ? { effort: effectiveEffort } : {}),
    ...(preparedGoalRevision != null ? { _prepared_goal_revision: preparedGoalRevision } : {}),
    payload: basePayload,
  };
}

export function piInput(executions, session, context, execInput) {
  try {
    const linkedTask = session.task_id ? executions.platform.tasks?.get?.(session.task_id) : null;
    const packet = executions.platform.cognitionResolver.assembleWorkerPacket({
      actor: context.actor,
      session,
      task: linkedTask,
      roomId: session.origin_room?.id || null,
      goalRevision: session.goal_revision || linkedTask?.goal_revision || 1,
    });
    const snap = executions.platform.cognitionResolver.writeSessionSnapshotFile(session, packet);
    if (packet.user_originals.length || packet.active_constraints.length || packet.rejected_approaches?.length || packet.unavailable_refs.length) {
      const origLines = packet.user_originals.map(u => `- [${u.message_id?.slice(0, 8)}] ${u.text}`);
      const conLines = packet.active_constraints.map(c => `- [${c.scope?.kind || 'task'}${c.origin?.room_name ? ` · 出处:${c.origin.room_name}` : ''}] ${c.text || c}`);
      const rejLines = (packet.rejected_approaches || []).map(r => `- ${r.choice || r.summary}${r.reason ? `（${r.reason}）` : ''}`);
      const refCount = (packet.related_cases?.length || 0) + (packet.counterexamples?.length || 0);
      const rawNote = [
        '[平台一手需求与生效约束]',
        ...(origLines.length ? ['用户原话：', ...origLines] : []),
        ...(conLines.length ? ['当前生效约束（use:"effective"）：', ...conLines] : []),
        ...(rejLines.length ? ['本目标已否决做法（请勿沿用）：', ...rejLines] : []),
        ...(refCount ? [`历史参考目录（use:"reference"，非当前禁令，按需 read 查原件）：相关案例 ${packet.related_cases?.length || 0} 条、反例 ${packet.counterexamples?.length || 0} 条。`] : []),
        ...(packet.attachments.has_more ? [`附件分页：共 ${packet.attachments.total} 项（当前批次 ${packet.attachments.items.length} 项），剩余项可按需查阅，勿跳过后宣称已核对。`] : []),
        ...(packet.unavailable_refs.length ? [`不可读材料：${packet.unavailable_refs.map(u => `${u.kind}:${u.id || u.path}(${u.reason})`).join('、')}`] : []),
        ...(snap?.path ? [`完整一手原话快照文件：${snap.path}`] : []),
      ].join('\n');
      const note = rawNote.length > 24000 && snap?.path
        ? `[平台一手需求与生效约束]\n用户原话共 ${packet.user_originals.length} 条、生效约束共 ${packet.active_constraints.length} 条，因体量较大已完整落盘（零截断），请直接读取：${snap.path}`
        : rawNote;
      if (typeof execInput === 'string') execInput = `${execInput}\n\n${note}`;
      else if (execInput && typeof execInput === 'object' && !Array.isArray(execInput)) {
        execInput = { ...execInput, text: `${execInput.text || ''}\n\n${note}` };
      }
    }
  } catch {}
  return execInput;
}

export function shellInput(args, execInput) {
  if (typeof execInput === 'string') {
    execInput = {
      shell: execInput,
      ...(args.env !== undefined ? { env: args.env } : {}),
      ...(args.api_grants !== undefined ? { api_grants: args.api_grants } : {}),
    };
  } else if (execInput && typeof execInput === 'object' && !Array.isArray(execInput)) {
    execInput = {
      ...execInput,
      ...(args.env !== undefined && execInput.env === undefined ? { env: args.env } : {}),
      ...(args.api_grants !== undefined && execInput.api_grants === undefined ? { api_grants: args.api_grants } : {}),
    };
  }
  return execInput;
}

export function openingReceipt(executions, target, context, call, facts, proposalNotices = []) {
  const updated = executions.record(target);
  const isAsyncActive = ['running', 'submitted', 'opening'].includes(facts.status);
  let workspace_occupancy_notice = null;
  if (context.actor.kind === 'bot' && updated?.access !== 'read' && (updated?.workspace?.path || updated?.workspace_ref?.id)) {
    const activeWriters = executions.activeWorkspaceWriteSessions({
      workspacePath: updated.workspace?.path || null,
      workspaceId: updated.workspace_ref?.id || null,
      botId: context.actor.id,
      excludeSessionId: updated.id,
    });
    if (activeWriters.length) {
      workspace_occupancy_notice = {
        workspace: updated.workspace?.path || updated.workspace_ref?.id,
        active_writers: activeWriters.map(w => (
          w.other_room_busy
            ? { engine: w.engine, status: w.status, other_room_busy: true }
            : {
                session_id: w.session_id,
                actor: w.actor_name,
                ...(w.is_self ? { is_self: true } : {}),
                engine: w.engine,
                ...(w.work_summary ? { work_summary: w.work_summary } : {}),
              }
        )),
        note: '同工作区当前已有写型会话在跑，请确认未操作同一批文件、未在编码活跃期提前打包，且避免同 Bot 对同目标双开。',
      };
    }
  }
  return {
    ...executions.baseView(target, updated, context),
    status: facts.status,
    target,
    call_id: call.id,
    ...(workspace_occupancy_notice ? { workspace_occupancy_notice } : {}),
    ...(Array.isArray(proposalNotices) && proposalNotices.length ? { proposal_notices: proposalNotices } : {}),
    ...(isAsyncActive && context.actor.kind === 'bot' ? {
      next_step: '后台会话已启动，完成会自动唤醒并推回执；若本轮无其他消息或派单动作，勿调 summon_read(session) 轮询，直接结束本轮等待（下次派单可直接带 end_turn:true 省一轮）。',
    } : {}),
  };
}
