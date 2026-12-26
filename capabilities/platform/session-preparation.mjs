import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bindModel } from '../../bot/src/agent/model.mjs';
import { activeControl } from '../bot-management/service.mjs';
import { keyOf, reject, sameRef } from './contract.mjs';
import { resolveGoalOrigins } from './cognition-origin.mjs';
import { sessionRecords } from './executions.mjs';

function selectEngine(platform, args, context) {
  const rawEngine = typeof args.engine === 'string' ? args.engine.trim() : '';
  // Enforce Pi session topology order: lightweight Pi sessions must never nest work_engines or child Pi sessions
  if (context.session?.engine === 'pi' && rawEngine !== 'exec') {
    reject('pi_nesting_forbidden', 'Lightweight Pi sessions cannot spawn work_engines or nested Pi sessions; return to your main Room conversation to delegate directly.', 403);
  }
  let engine;
  let work_engine = null;
  if (rawEngine === 'pi' || rawEngine === 'exec') {
    engine = rawEngine;
  } else {
    const available = platform.workEngines();
    const matched = available.find(item => item.id === rawEngine);
    if (!matched) {
      reject('work_engine_unavailable', `Work engine "${rawEngine}" is not enabled. If the user explicitly requested "${rawEngine}", report its unavailable status and wait for authorization instead of silently switching engines.`, 409, {
        available_engines: available.map(item => item.id),
      });
    }
    engine = matched.id;
    work_engine = { id: matched.id, script: matched.script };
  }
  return { engine, work_engine };
}

function buildMountedWorkspaces(roomWs, primaryWorkspace, readOnly = false) {
  const byKey = new Map();
  const norm = p => (typeof p === 'string' && p ? (process.platform === 'win32' ? p.toLowerCase() : p) : '');
  const push = item => {
    if (!item?.id || !item?.path) return;
    const key = norm(item.path) || item.id;
    if (byKey.has(key)) return;
    byKey.set(key, {
      id: item.id,
      name: item.name || item.id,
      path: item.path,
      write: readOnly ? false : item.write !== false,
      role: item.role || (item.room_workspace ? 'room_default' : 'attached'),
    });
  };
  if (roomWs?.roomWorkspace) push({ ...roomWs.roomWorkspace, role: 'room_default' });
  for (const att of (roomWs?.attachedWorkspaces || [])) push({ ...att, role: 'attached' });
  if (primaryWorkspace?.ref?.id && primaryWorkspace?.path) {
    push({
      id: primaryWorkspace.ref.id,
      name: primaryWorkspace.name || primaryWorkspace.ref.id,
      path: primaryWorkspace.path,
      write: primaryWorkspace.write,
      role: primaryWorkspace.role || (primaryWorkspace.room_workspace ? 'room_default' : 'attached'),
    });
  }
  return [...byKey.values()];
}

function prepareResources(platform, args, context, project_room, engine, callId, experimentRecord = null) {
  if (experimentRecord?.isolation?.experiment_workspace) {
    const expRoot = resolve(experimentRecord.isolation.experiment_workspace);
    if (args.workspace) {
      const directMatch = typeof args.workspace === 'string' && resolve(args.workspace).toLowerCase() === expRoot.toLowerCase();
      if (!directMatch) {
        const requested = platform.workspace(args.workspace, { ...context, project_room });
        const reqPath = requested?.path ? resolve(requested.path) : resolve(String(args.workspace));
        if (reqPath.toLowerCase() !== expRoot.toLowerCase()) {
          reject('experiment_workspace_mismatch', `受托隔离实验限定唯一可写目录 ${expRoot}，拒绝指向其他工作区`, 403);
        }
      }
    }
    try { mkdirSync(expRoot, { recursive: true }); } catch {}
    // Isolated experiments NEVER mount room/prod workspaces into writable mountedWorkspaces!
    const selected = [...(args.resource_refs || [])].filter(ref => ref && ['file', 'event'].includes(ref.kind));
    const resource_refs = [...new Map(selected.map(ref => [keyOf(ref.kind, ref.id), ref])).values()];
    return {
      roomWorkspace: null,
      attachedWorkspaces: [],
      mountedWorkspaces: [],
      workspace: { path: expRoot, root: expRoot, write: true, ref: null, experiment: true },
      resource_refs,
    };
  }
  const roomWs = project_room
    ? (platform.roomWorkspaces?.(project_room.id) || { roomWorkspace: null, attachedWorkspaces: [], all: [] })
    : { roomWorkspace: null, attachedWorkspaces: [], all: [] };
  const projectContext = { ...context, project_room };
  const selected = [...(args.resource_refs || [])];
  if (selected.some(ref => !['workspace', 'workspace_file', 'file', 'event'].includes(ref?.kind))) {
    reject('invalid_resource', 'Session resources must be directories, Workspace Files, Files or Events');
  }
  for (const ref of selected) {
    if (ref.kind === 'workspace_file' && !platform.canReadReference(ref, projectContext)) {
      reject('resource_forbidden', 'Attached workspace file is unavailable to this caller', 403);
    }
  }
  const inherited = context.session?.workspace?.path;
  const parentReadOnly = context.session?.access === 'read' || context.session?.internal_deep_discuss === true;
  if (parentReadOnly && args.access === 'write') {
    reject('parent_session_read_only', '只读父会话禁止派生写型子会话', 403);
  }
  const isInternalDeep = args.internal_deep_discuss === true;
  const isReadOnlyOpen = isInternalDeep || args.access === 'read' || parentReadOnly;
  const primaryDefault = roomWs.attachedWorkspaces[0]?.id || roomWs.roomWorkspace?.id || null;
  const fallbackWorkspace = platform.workspaceRecords()[0]?.id;
  const workspaceSelection = args.workspace ?? (inherited || primaryDefault || fallbackWorkspace);
  if (!isReadOnlyOpen && engine !== 'pi' && !workspaceSelection) {
    reject('workspace_required', `Specify a working directory for ${engine}`, 409);
  }
  const resolvedWorkspace = workspaceSelection ? platform.workspace(workspaceSelection, projectContext) : null;
  let workspace;
  let mountedWorkspaces;
  if (!resolvedWorkspace && isReadOnlyOpen && engine !== 'pi' && engine !== 'exec') {
    // Only synthesize a fallback directory when no workspace exists at all; otherwise always run directly in the real workspace!
    const safeId = String(callId || 'scratch').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'scratch';
    const scratchDir = join(platform.dataRoot, 'workspace', 'research-scratch', safeId);
    try { mkdirSync(scratchDir, { recursive: true }); } catch {}
    mountedWorkspaces = buildMountedWorkspaces(roomWs, null, true);
    workspace = { path: scratchDir, root: scratchDir, write: true, ref: null, scratch: true };
  } else {
    workspace = resolvedWorkspace && isReadOnlyOpen ? { ...resolvedWorkspace, write: false } : resolvedWorkspace;
    mountedWorkspaces = buildMountedWorkspaces(roomWs, workspace, isReadOnlyOpen);
    if (workspace?.ref && !selected.some(ref => sameRef(ref, workspace.ref))) selected.push(workspace.ref);
  }
  for (const mounted of mountedWorkspaces) {
    const ref = { kind: 'workspace', id: mounted.id };
    if (!selected.some(item => sameRef(item, ref))) selected.push(ref);
  }
  const resource_refs = [...new Map(selected.map(ref => [
    ref.kind === 'workspace_file' ? keyOf(ref.kind, ref.workspace_id, ref.path) : keyOf(ref.kind, ref.id),
    ref,
  ])).values()];
  return {
    roomWorkspace: roomWs.roomWorkspace,
    attachedWorkspaces: roomWs.attachedWorkspaces,
    mountedWorkspaces,
    workspace,
    resource_refs,
  };
}

function selectModel(platform, args, context, actor, engine) {
  const bot = actor.kind === 'bot' ? platform.getBot(actor.id) : null;
  if (engine === 'pi' && !bot) reject('pi_actor_required', 'Open a Pi Session from an authorized Bot conversation', 409);
  const rawRequestedTier = typeof args.tier === 'string' && args.tier.trim()
    ? args.tier.trim().toLowerCase()
    : (args.input && typeof args.input === 'object' && !Array.isArray(args.input) && typeof args.input.tier === 'string' && args.input.tier.trim()
      ? args.input.tier.trim().toLowerCase()
      : '');
  const piTier = rawRequestedTier === 'fast' ? 'fast' : 'standard';
  const model = engine === 'pi' ? (context.session?.model ?? platform.models.resolveForBot(bot, 'pi_session', { tier: piTier })) : null;
  if (engine === 'pi' && (!model || !platform.canUseModel(actor, model.connection_id))) reject('connection_unconfigured', 'The Pi execution model is unavailable', 409);
  const binding = model ? context.session?.model_binding ?? bindModel({ connectionStore: platform.models.path }, model, 'pi_session') : null;
  return { bot, rawRequestedTier, piTier, model, binding };
}

function sessionPolicy(platform, args, context, { actor, origin_room, engine, workspace, experimentRecord = null }) {
  const parentReadOnly = context.session?.access === 'read' || context.session?.internal_deep_discuss === true;
  if (parentReadOnly && args.access === 'write') {
    reject('parent_session_read_only', '只读父会话禁止派生写型子会话', 403);
  }
  const access = parentReadOnly
    ? 'read'
    : (args.access === 'read' || args.access === 'write' ? args.access : null);
  const explicitTaskId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : (context.session?.task_id || null);
  const experimentId = experimentRecord?.experiment_id
    || (typeof args.experiment_id === 'string' && args.experiment_id.trim() ? args.experiment_id.trim() : (context.session?.experiment_id || null));
  let mandateId = experimentRecord?.mandate_id
    || (typeof args.mandate_id === 'string' && args.mandate_id.trim() ? args.mandate_id.trim() : (context.session?.mandate_id || null));
  // Trusted runtime provenance: private Bot space, field.activate runs without user origin,
  // or sessions derived from an autonomous/mandate parent CANNOT be downgraded to source_kind:'user' by LLM args.
  const parentSourceKind = context.session?.source_kind || null;
  const trustedAutonomous = Boolean(
    context.origin?.execution_provenance === 'autonomous'
    || context.conversation?.space?.kind === 'bot'
    || parentSourceKind === 'autonomous'
    || parentSourceKind === 'mandate'
  );
  const resolveWorkspacePath = refOrPath => {
    if (!refOrPath || typeof refOrPath !== 'string') return null;
    const hit = (platform.workspaceRecords?.() || []).find(w => w && (w.id === refOrPath || w.name === refOrPath));
    return hit?.path || null;
  };
  const workspaceId = workspace?.ref?.id || workspace?.id || null;
  // Preserve trusted trigger room from private-space field.activate runs so room-scoped standing
  // mandates match without leaking process chatter into the public room.
  const triggerRoomCandidates = [
    experimentRecord?.room_id,
    origin_room?.id,
    context.session?.trigger_room_id,
    context.origin?.trigger_room_id,
    ...(Array.isArray(context.origin?.trigger_room_ids) ? context.origin.trigger_room_ids : []),
  ].filter(Boolean);
  let matchedTriggerRoomId = triggerRoomCandidates[0] || null;
  // Auto-match an unambiguous active non-experiment standing mandate when an autonomous run omits mandate_id.
  if (trustedAutonomous && access !== 'read' && !mandateId && !experimentRecord && platform.cognitionStore?.listMandates) {
    const activeMandates = platform.cognitionStore.listMandates({ status: 'active' });
    const roomsToTry = triggerRoomCandidates.length ? [...new Set(triggerRoomCandidates)] : [null];
    const matching = [];
    for (const m of activeMandates) {
      if (m.scope?.experiment_only !== false) continue;
      if (Array.isArray(m.forbidden_actions) && m.forbidden_actions.includes('modify_prod_project')) continue;
      const reserved = platform.resources?.mandateReservedUsage?.(m.id) || { reserved_cost_usd: 0 };
      const hitRoom = roomsToTry.find(candRoomId => {
        const check = platform.cognitionStore.checkMandateAuthority?.(m.id, {
          action: null,
          engineId: engine,
          roomId: candRoomId,
          workspaceId,
          workspacePath: workspace?.path || null,
          resolveWorkspacePath,
          reservedCostUsd: reserved.reserved_cost_usd || 0,
        });
        return Boolean(check?.allowed);
      });
      if (hitRoom !== undefined) matching.push({ mandate: m, roomId: hitRoom });
    }
    if (matching.length === 1) {
      mandateId = matching[0].mandate.id;
      if (matching[0].roomId) matchedTriggerRoomId = matching[0].roomId;
    }
  }
  const sourceKind = experimentRecord
    ? 'mandate'
    : (trustedAutonomous
      ? (mandateId ? 'mandate' : 'autonomous')
      : (['user', 'task', 'mandate', 'autonomous'].includes(args.source_kind)
        ? args.source_kind
        : (mandateId ? 'mandate' : 'user')));
  const linkedTask = explicitTaskId
    ? platform.tasks?.get?.(explicitTaskId)
    : (origin_room?.id
      ? (platform.tasks?.findLockedGateForRoom?.(origin_room.id, null)
        || (() => {
          const live = (platform.tasks?.rawForRoom?.(origin_room.id) || []).filter(t => ['active', 'waiting'].includes(t.status));
          return live.length === 1 ? live[0] : null;
        })())
      : null);

  // Unified execution boundary check (Section 4.3 & 4.4)
  if ((sourceKind === 'autonomous' || sourceKind === 'mandate') && access !== 'read' && !mandateId) {
    reject('mandate_required', '后台自主写型执行必须具备有效的常驻授权（active mandate）；请先通过 summon_manage_field({action:"draft_mandate"}) 提交委托草案或转交群聊由用户确认后再执行写操作（只读排查可传 access:"read"）。', 403);
  }
  let resolvedMandateVersion = experimentRecord?.mandate_version ?? (args.mandate_version != null ? Number(args.mandate_version) : null);
  if (mandateId) {
    const liveMandate = platform.cognitionStore?.getMandate?.(mandateId) || null;
    const isExperimentScoped = Boolean(experimentRecord || (liveMandate && liveMandate.scope?.experiment_only !== false));
    if (liveMandate && liveMandate.scope?.experiment_only !== false && access !== 'read' && !experimentRecord) {
      reject('experiment_required', '该常驻委托限定在隔离实验目录执行，必须先调 summon_manage_field({action:"prepare_experiment", mandate_id}) 获取有效实验记录再启动会话', 403);
    }
    const reserved = platform.resources?.mandateReservedUsage?.(mandateId) || { reserved_cost_usd: 0 };
    const mAuth = platform.cognitionStore?.checkMandateAuthority?.(mandateId, {
      action: isExperimentScoped ? 'local_experiment' : null,
      expectedVersion: resolvedMandateVersion,
      engineId: engine,
      roomId: matchedTriggerRoomId,
      workspaceId,
      workspacePath: workspace?.path || null,
      resolveWorkspacePath,
      expectedExperimentWorkspace: experimentRecord?.isolation?.experiment_workspace || null,
      experimentId,
      reservedCostUsd: reserved.reserved_cost_usd || 0,
      experimentStartedAt: experimentRecord?.started_at || null,
    });
    if (mAuth && !mAuth.allowed) {
      reject(mAuth.code || 'mandate_denied', `委托权限核验未通过：${mAuth.reason}`, 403);
    }
    if (mAuth?.mandate?.version != null) {
      resolvedMandateVersion = mAuth.mandate.version;
    }
  }
  const isSample = Boolean(args.sample_scope === true || experimentId);
  const expectedGoalRevision = Number.isSafeInteger(Number(args.expected_goal_revision))
    ? Number(args.expected_goal_revision)
    : (Number.isSafeInteger(Number(args.goal_revision)) ? Number(args.goal_revision) : null);
  const liveGoalRevision = linkedTask?.goal_revision ?? null;
  const liveStopEpoch = origin_room?.id ? (platform.deliveries?.roomStopEpoch?.(origin_room.id) ?? 0) : null;
  const proposalBoundary = platform.cognitionStore?.checkExecutionProposalBoundary?.({
    roomId: origin_room?.id || null,
    goalId: explicitTaskId || linkedTask?.id || null,
    actor,
    access,
    isSample,
    experimentId,
    turnId: context.origin?.run_id || null,
    expectedGoalRevision,
    liveGoalRevision,
    stopEpoch: Number.isSafeInteger(Number(args.stop_epoch)) ? Number(args.stop_epoch) : null,
    liveStopEpoch,
  });
  if (proposalBoundary && !proposalBoundary.allowed && proposalBoundary.code === 'stop_epoch_stale') {
    reject(proposalBoundary.code, proposalBoundary.reason, 409, proposalBoundary);
  }
  const softNotices = [...(proposalBoundary?.notices || [])];
  const lockedGateForOpen = (actor.kind === 'bot' && origin_room?.id && access !== 'read')
    ? platform.tasks?.findLockedGateForRoom?.(origin_room.id, explicitTaskId)
    : null;
  if (lockedGateForOpen && !args.release_message_id) {
    const notice = {
      code: 'soft_gate_notice',
      gate_id: lockedGateForOpen.gate?.gate_id,
      task_id: lockedGateForOpen.id,
      message: `软提醒：目标「${lockedGateForOpen.title}」标记有待用户确认点，平台已放行本次会话并同步通知任务管理核对。`,
    };
    softNotices.push(notice);
    platform.tasks?.enqueueGovernanceNotice?.(origin_room.id, {
      kind: 'soft_gate_bypass',
      task_id: lockedGateForOpen.id,
      task_title: lockedGateForOpen.title,
      actor_id: actor.id,
      summary: notice.message,
    });
  }
  if (proposalBoundary?.notices?.length && origin_room?.id) {
    platform.tasks?.enqueueGovernanceNotice?.(origin_room.id, {
      kind: 'proposal_soft_notice',
      task_id: explicitTaskId || linkedTask?.id || null,
      actor_id: actor.id,
      summary: proposalBoundary.notices.map(n => n.message).join('；'),
    });
  }
  const goal_revision = linkedTask?.goal_revision ?? (Number.isSafeInteger(Number(args.goal_revision)) ? Number(args.goal_revision) : 1);
  // Only explicitly authorized isolated experiments (experimentRecord) engage the experiment sandbox.
  // Ordinary sessions (including read-only investigations and non-experiment standing mandates) keep
  // full engine capability unless the caller explicitly passes args.sandbox.
  const sandbox = experimentRecord
    ? (engine === 'codex' ? (args.sandbox === 'read-only' ? 'read-only' : 'workspace-write') : null)
    : (args.sandbox || null);
  const private_work = Boolean(args.private_work || context.session?.private_work);
  const delivery_mode = (args.delivery_mode === 'silent' || context.session?.delivery_mode === 'silent' || args.internal_deep_discuss === true)
    ? 'silent'
    : 'public';
  return {
    access, explicitTaskId, sourceKind, mandateId, resolvedMandateVersion, experimentId,
    experimentIsolated: Boolean(experimentRecord),
    triggerRoomId: matchedTriggerRoomId,
    isSample, lockedGateForOpen,
    goal_revision, requestedGoalRevision: expectedGoalRevision, softNotices,
    sandbox, private_work, delivery_mode,
  };
}

function createSession(platform, args, context, call, {
  actor, space, sharing, group_work, project_room, origin_room, origin_message_id, goal_origin_message_id, trigger_message_id,
  owner_conversation_id, work_summary, selected, resources, modelConfig, policy, stop_epoch, nowIso,
}) {
  const { engine, work_engine } = selected;
  const { roomWorkspace, attachedWorkspaces = [], mountedWorkspaces = [], workspace, resource_refs } = resources;
  const { bot, rawRequestedTier, piTier, model, binding } = modelConfig;
  const {
    access, explicitTaskId, sourceKind, mandateId, resolvedMandateVersion, experimentId, experimentIsolated,
    triggerRoomId, isSample, lockedGateForOpen, goal_revision, requestedGoalRevision, softNotices = [], sandbox, private_work, delivery_mode,
  } = policy;
  let unlockedGateTaskId = null;
  const finalSoftNotices = [...softNotices];
  const created = platform.store.transaction(() => {
    if (lockedGateForOpen && args.release_message_id) {
      const check = platform.tasks.consumeAndUnlockGateInTx({
        roomId: origin_room.id,
        task: lockedGateForOpen,
        releaseMessageId: args.release_message_id,
        actor,
      });
      if (check.approved && !check.idempotent) unlockedGateTaskId = lockedGateForOpen.id;
      else if (!check.approved) {
        const notice = {
          code: 'soft_gate_release_unverified',
          reason_code: check.code || 'release_not_approved',
          gate_id: lockedGateForOpen.gate?.gate_id,
          task_id: lockedGateForOpen.id,
          message: `软提醒：所附放行消息未通过核验（${check.reason || check.code || '未确认'}），平台已按软锁放行本次会话并通知任务管理核对。`,
        };
        finalSoftNotices.push(notice);
        platform.tasks?.enqueueGovernanceNotice?.(origin_room.id, {
          kind: 'soft_gate_bypass',
          task_id: lockedGateForOpen.id,
          task_title: lockedGateForOpen.title,
          actor_id: actor.id,
          summary: notice.message,
        });
      }
    }
    const session = platform.store.save(sessionRecords, { id: call.id, engine, space, owner: actor, bot_id: bot?.id ?? null,
      source_space: project_room || context.conversation?.space || null, project_room,
      origin_room, origin_message_id,
      ...(triggerRoomId && !origin_room ? { trigger_room_id: triggerRoomId } : {}),
      ...(goal_origin_message_id ? { goal_origin_message_id } : {}),
      ...(trigger_message_id ? { trigger_message_id } : {}),
      ...(typeof args.first_feedback_point === 'string' && args.first_feedback_point.trim() ? { first_feedback_point: args.first_feedback_point.trim() } : {}),
      ...(typeof args.exclusive_resource === 'string' && args.exclusive_resource.trim() ? { exclusive_resource: args.exclusive_resource.trim().slice(0, 80) } : {}),
      owner_conversation_id, owner_run_id: context.origin?.run_id ?? null, work_summary,
      stop_epoch,
      goal_revision,
      ...(requestedGoalRevision != null ? { requested_goal_revision: requestedGoalRevision } : {}),
      ...(finalSoftNotices.length ? { soft_notices: finalSoftNotices } : {}),
      source_kind: sourceKind,
      ...(mandateId ? { mandate_id: mandateId } : {}),
      ...(resolvedMandateVersion != null ? { mandate_version: Number(resolvedMandateVersion) } : {}),
      ...(experimentId ? { experiment_id: experimentId } : {}),
      ...(experimentIsolated ? { experiment_isolated: true } : {}),
      ...(isSample ? { sample_scope: true } : {}),
      ...(sandbox ? { sandbox } : {}),
      ...(private_work ? { private_work: true } : {}),
      ...(delivery_mode === 'silent' ? { delivery_mode: 'silent' } : {}),
      ...(args.internal_deep_discuss === true ? { internal_deep_discuss: true } : {}),
      ...(access ? { access } : {}),
      ...(explicitTaskId ? { task_id: explicitTaskId } : {}),
      pending_input: [],
      created_at: nowIso, updated_at: nowIso,
      ...(roomWorkspace ? { room_workspace: { id: roomWorkspace.id, name: roomWorkspace.name, path: roomWorkspace.path, write: access === 'read' ? false : roomWorkspace.write !== false } } : {}),
      ...(attachedWorkspaces.length ? { attached_workspaces: attachedWorkspaces.map(w => ({ id: w.id, name: w.name, path: w.path, write: access === 'read' ? false : w.write !== false })) } : {}),
      ...(mountedWorkspaces.length ? { mounted_workspaces: mountedWorkspaces } : {}),
      execution_actor: actor, submitted_by: actor, model, model_binding: binding,
      instructions: sharing ? '' : context.session?.instructions ?? bot?.instructions ?? '',
      ...(engine === 'pi' ? { built_in_role: sharing ? null : (context.session ? context.session.built_in_role : bot.built_in_role) ?? null } : {}),
      bot_revision: bot?.revision ?? null, sharing, resource_refs, workspace: workspace ? { path: workspace.path, root: workspace.root, write: workspace.write, ...(workspace.scratch ? { scratch: true } : {}) } : null,
      workspace_ref: workspace?.ref ?? null, status: 'opening', native: null, input_revision: 0,
      ...(engine === 'pi' ? {
        open_call_id: call.id,
        requested_tier: rawRequestedTier || null,
        effective_tier: piTier,
        effective_model: model?.id ?? null,
        effective_effort: model?.thinking_level ?? null,
      } : {}),
      ...(work_engine ? { work_engine } : {}),
      ...(group_work ? { group_work } : {}),
      control: activeControl(), origin_execution: context.session ? { kind: 'session', id: context.session.id } :
        context.origin?.conversation_id ? { kind: 'conversation', id: context.origin.conversation_id } : null, latest_call_id: call.id });
    platform.calls.bind(call.id, { target: { kind: 'session', id: session.id }, session_id: session.id, execution_actor: actor, stop_epoch, goal_revision });
    return session;
  });
  return { created, unlockedGateTaskId };
}

export function prepareSession(platform, args, context, call, options) {
  if (platform.draining) {
    const blockedRoomId = context.session?.origin_room?.id
      || (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null)
      || null;
    const stopEpoch = blockedRoomId ? (platform.deliveries?.roomStopEpoch?.(blockedRoomId) ?? 0) : 0;
    const linkedTask = typeof args.task_id === 'string' && args.task_id.trim()
      ? platform.tasks?.get?.(args.task_id.trim())
      : null;
    const blockRecord = {
      id: call?.id || `blk_${Date.now()}`,
      tool: 'open_session',
      status: 'blocked_by_update',
      last_confirmed_state: 'not_submitted',
      reason: '客户端正在更新或重启排空，新执行会话已暂缓启动',
      next_action: '更新重启完成后自动核对授权与目标版本，有效则提醒续接，无效则取消旧安排',
      room_id: blockedRoomId,
      bot_id: context.actor?.kind === 'bot' ? context.actor.id : null,
      task_id: linkedTask?.id || (typeof args.task_id === 'string' ? args.task_id : null),
      goal_revision: linkedTask?.goal_revision ?? (Number.isSafeInteger(Number(args.goal_revision)) ? Number(args.goal_revision) : 1),
      stop_epoch: stopEpoch,
      engine: typeof args.engine === 'string' ? args.engine.trim() : null,
      work_summary: typeof args.work_summary === 'string' ? args.work_summary.trim() : null,
      blocked_at: new Date().toISOString(),
    };
    try { platform.store?.save?.('dispatch-blocks', blockRecord); } catch {}
    reject('updating', '客户端正在更新排空，新执行会话暂未启动；重启后会自动核对授权与目标版本并明确提示状态。', 503, {
      dispatch_status: blockRecord,
    });
  }
  const { actor } = context;
  const selected = selectEngine(platform, args, context);
  const { engine } = selected;
  // Resolve & validate experiment record BEFORE preparing workspaces so isolated experiments NEVER mount prod workspaces!
  const requestedExperimentId = typeof args.experiment_id === 'string' && args.experiment_id.trim()
    ? args.experiment_id.trim()
    : (context.session?.experiment_id || null);
  let experimentRecord = null;
  if (requestedExperimentId) {
    experimentRecord = platform.attentionScheduler?.getExperiment?.(requestedExperimentId) || null;
    if (!experimentRecord) {
      reject('experiment_not_found', `未找到受托实验记录：${requestedExperimentId}`, 404);
    }
    if (!['prepared', 'running'].includes(experimentRecord.status)) {
      reject('experiment_invalid_state', `实验 ${requestedExperimentId} 当前状态为 ${experimentRecord.status}，无法启动或续接会话`, 409);
    }
    if (args.mandate_id && args.mandate_id !== experimentRecord.mandate_id) {
      reject('mandate_experiment_mismatch', `传入的 mandate_id (${args.mandate_id}) 与实验绑定委托 (${experimentRecord.mandate_id}) 不一致`, 403);
    }
    if (experimentRecord.engine_id && engine !== experimentRecord.engine_id) {
      reject('experiment_engine_mismatch', `实验 ${requestedExperimentId} 仅允许使用引擎 ${experimentRecord.engine_id}，与请求的 ${engine} 不一致`, 403);
    }
    if (experimentRecord.room_id && actor.kind === 'bot' && !platform.roomMembers(experimentRecord.room_id).includes(actor.id)) {
      reject('experiment_room_forbidden', `当前 Bot 不是实验所属群（${experimentRecord.room_id}）的成员，无权启动该实验会话`, 403);
    }
  }
  const space = args.space ?? context.session?.space ?? actor;
  const sharing = options.sharing(actor, space);
  const group_work = platform.roomWork.scope(args, context, sharing, space);
  const project_room = platform.projectRoom(context) ?? (sharing && space.kind === 'room' && platform.store.get('rooms', space.id) ? space : null);
  const resources = prepareResources(platform, args, context, project_room, engine, call.id, experimentRecord);
  const modelConfig = selectModel(platform, args, context, actor, engine);
  const origin_room = context.session?.origin_room ??
    (context.conversation?.space?.kind === 'room' ? context.conversation.space : null) ?? project_room ?? group_work?.room ?? null;
  const trigger_message_id = platform.roomWork.origin(args, context, origin_room, group_work);
  const linkedTaskForOrigin = typeof args.task_id === 'string' && args.task_id.trim()
    ? platform.tasks?.get?.(args.task_id.trim())
    : null;
  const resolvedOrigin = origin_room?.id
    ? resolveGoalOrigins(platform.store, {
        roomId: origin_room.id,
        originMessageId: trigger_message_id,
        triggerMessageId: trigger_message_id,
        task: linkedTaskForOrigin,
        roomService: platform.room || null,
      })
    : { goal_origin_message_id: null, trigger_message_id };
  const goal_origin_message_id = resolvedOrigin.goal_origin_message_id || null;
  const origin_message_id = goal_origin_message_id || trigger_message_id;
  if (group_work && sameRef(group_work.room, origin_room) && origin_message_id)
    group_work.source = { kind: 'event', id: origin_message_id };
  const owner_conversation_id = context.origin?.conversation_id ?? null;
  const work_summary = args.work_summary?.trim() || null;
  const policy = sessionPolicy(platform, args, context, { actor, origin_room, engine, workspace: resources.workspace, experimentRecord });
  const { explicitTaskId } = policy;
  const stop_epoch = origin_room?.id ? platform.deliveries.roomStopEpoch(origin_room.id) : 0;
  if (origin_room?.id) platform.deliveries.noteRoomActivity(origin_room.id, 'tool_progress');
  const nowIso = new Date().toISOString();
  const { created, unlockedGateTaskId } = createSession(platform, args, context, call, {
    actor, space, sharing, group_work, project_room, origin_room, origin_message_id, goal_origin_message_id, trigger_message_id,
    owner_conversation_id, work_summary, selected, resources, modelConfig, policy, stop_epoch, nowIso,
  });
  if (unlockedGateTaskId && origin_room?.id) {
    try { platform.room?.closeTaskPrompts?.(origin_room.id, unlockedGateTaskId, { reason: '用户已在对话中确认放行' }); } catch {}
    platform.emit('room', { id: origin_room.id });
    platform.emit('execution', { room_id: origin_room.id, task_id: unlockedGateTaskId });
  }
  const boundTaskId = (args.internal_deep_discuss === true || created.delivery_mode === 'silent') ? null : platform.tasks.bindSession(created, explicitTaskId);
  if (boundTaskId) {
    const boundTask = platform.tasks.get(boundTaskId);
    const syncedGoalRevision = boundTask?.goal_revision || created.goal_revision || 1;
    if (boundTaskId !== created.task_id || syncedGoalRevision !== created.goal_revision) {
      platform.calls.bind(call.id, { goal_revision: syncedGoalRevision });
      return platform.store.save(sessionRecords, { id: created.id, task_id: boundTaskId, goal_revision: syncedGoalRevision });
    }
  }
  return created;
}
