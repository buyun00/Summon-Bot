import { defaultEngineTiers } from '../../bot/src/agent/connections.mjs';
import { reject } from './contract.mjs';
import { sessionResourcesDir } from './session-work.mjs';
import { sessionRecords } from './execution-records.mjs';

export function assertCanStart(executions, target, context) {
  const liveSession = executions.record(target);
  executions.platform.assertCanSubmit(context, liveSession);
  if (liveSession?.mandate_id) {
    const mAuth = executions.platform.cognitionStore?.checkMandateAuthority?.(liveSession.mandate_id, {
      action: 'local_experiment',
      expectedVersion: liveSession.mandate_version ?? null,
      engineId: liveSession.work_engine?.id || liveSession.engine,
      roomId: liveSession.origin_room?.id || null,
      workspacePath: liveSession.workspace?.path || null,
      experimentId: liveSession.experiment_id || null,
    });
    if (mAuth && !mAuth.allowed) reject(mAuth.code || 'mandate_denied', mAuth.reason, 403);
  }
  const liveRoomId = liveSession?.origin_room?.id || null;
  if (liveRoomId && Number.isSafeInteger(liveSession?.stop_epoch)) {
    const roomEpoch = executions.platform.deliveries?.roomStopEpoch?.(liveRoomId) ?? 0;
    if (liveSession.stop_epoch < roomEpoch) reject('stop_epoch_stale', 'Room was stopped before submission', 409);
  }
  if (liveSession?.task_id && Number.isSafeInteger(liveSession?.goal_revision)) {
    const liveTask = executions.platform.tasks?.get?.(liveSession.task_id);
    if (liveTask && (liveTask.goal_revision || 1) > liveSession.goal_revision) {
      reject('goal_revision_stale', `目标「${liveTask.title}」在会话启动备料期间已更新至 g${liveTask.goal_revision}（当前会话绑定 g${liveSession.goal_revision}），启动已拦截。`, 409, {
        current_goal_revision: liveTask.goal_revision,
        session_goal_revision: liveSession.goal_revision,
      });
    }
  }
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

  // Assemble versioned primary-source snapshot & issue short-lived session-scoped cognition query token (Section 3.4)
  if (executions.platform.cognitionResolver) {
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
      if (snap?.path) basePayload.cognition_snapshot_path = snap.path;
      const issued = executions.platform.cognitionResolver.issueSessionQueryToken({
        session,
        actor: context.actor,
        goalId: session.task_id || null,
        goalRevision: session.goal_revision || linkedTask?.goal_revision || 1,
        roomId: session.origin_room?.id || null,
        stopEpoch: session.stop_epoch || 0,
      });
      if (issued?.token) basePayload.cognition_query_token = issued.token;
    } catch {}
  }

  return {
    engine: session.work_engine.id,
    ...(sessionEnv !== undefined ? { env: sessionEnv } : {}),
    ...(sessionApiGrants !== undefined ? { api_grants: sessionApiGrants } : {}),
    ...(effectiveTierKey ? { tier: effectiveTierKey } : {}),
    ...(effectiveModel ? { model: effectiveModel } : {}),
    ...(effectiveEffort ? { effort: effectiveEffort } : {}),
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
      budgetChars: 3200,
    });
    if (packet.user_originals.length || packet.active_constraints.length || packet.unavailable_refs.length) {
      const origLines = packet.user_originals.slice(-4).map(u => `- [${u.message_id?.slice(0, 8)}] ${u.text.slice(0, 260)}`);
      const conLines = packet.active_constraints.slice(-6).map(c => `- ${c.text}`);
      const note = [
        '[平台一手需求与生效约束]',
        ...(origLines.length ? ['用户原话：', ...origLines] : []),
        ...(conLines.length ? ['当前生效约束：', ...conLines] : []),
        ...(packet.attachments.has_more ? [`附件分页：共 ${packet.attachments.total} 项（当前批次 ${packet.attachments.items.length} 项），剩余项可按需查阅，勿跳过后宣称已核对。`] : []),
        ...(packet.unavailable_refs.length ? [`不可读材料：${packet.unavailable_refs.map(u => `${u.kind}:${u.id || u.path}(${u.reason})`).join('、')}`] : []),
      ].join('\n');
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

export function openingReceipt(executions, target, context, call, facts) {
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
    ...(isAsyncActive && context.actor.kind === 'bot' ? {
      next_step: '后台会话已启动，完成会自动唤醒并推回执；若本轮无其他消息或派单动作，勿调 read(session) 轮询，直接结束本轮等待（下次派单可直接带 end_turn:true 省一轮）。',
    } : {}),
  };
}
