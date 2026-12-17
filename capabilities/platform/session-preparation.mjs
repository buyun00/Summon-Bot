import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { bindModel } from '../../bot/src/agent/model.mjs';
import { activeControl } from '../bot-management/service.mjs';
import { keyOf, reject, sameRef } from './contract.mjs';
import { sessionRecords } from './executions.mjs';

function selectEngine(platform, args, context) {
  const rawEngine = typeof args.engine === 'string' ? args.engine.trim() : '';
  // Enforce Pi boundary: lightweight Pi sessions must never nest work_engines/pi or run sleep loops
  if (context.session?.engine === 'pi') {
    if (rawEngine !== 'exec') {
      reject('pi_nesting_forbidden', 'Lightweight Pi sessions cannot spawn work_engines or nested Pi sessions; return to your main Room conversation to delegate directly.', 403);
    }
    const shellCmd = typeof args.input === 'string' ? args.input : (typeof args.input?.shell === 'string' ? args.input.shell : '');
    if (/\b(?:start-sleep|sleep\s+\d+|timeout\s+\/t|wait-event|ping\s+-[nc]\s+\d+)\b/i.test(shellCmd)) {
      reject('exec_sleep_forbidden', 'Do not run sleep/polling loops inside exec; return immediately or rely on platform timers.', 400);
    }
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

function prepareResources(platform, args, context, project_room, engine) {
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
  const isInternalDeep = args.internal_deep_discuss === true;
  if (isInternalDeep && !roomWs.attachedWorkspaces.length && !roomWs.roomWorkspace && !args.workspace) {
    const safeKey = String(project_room?.id || context.conversation?.space?.id || 'general')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 16) || 'general';
    const scratchDir = join(platform.dataRoot, 'workspace', 'deep-discuss', safeKey);
    try { mkdirSync(scratchDir, { recursive: true }); } catch {}
    const resource_refs = [...new Map(selected.map(ref => [
      ref.kind === 'workspace_file' ? keyOf(ref.kind, ref.workspace_id, ref.path) : keyOf(ref.kind, ref.id),
      ref,
    ])).values()];
    return {
      roomWorkspace: null,
      attachedWorkspaces: [],
      mountedWorkspaces: [],
      workspace: { path: scratchDir, root: scratchDir, write: false, ref: null },
      resource_refs,
    };
  }
  const primaryDefault = roomWs.attachedWorkspaces[0]?.id || roomWs.roomWorkspace?.id || null;
  const fallbackWorkspace = platform.workspaceRecords()[0]?.id;
  const workspaceSelection = args.workspace ?? (isInternalDeep ? primaryDefault : (inherited || primaryDefault || fallbackWorkspace));
  if (engine !== 'pi' && !workspaceSelection) reject('workspace_required', `Specify a working directory for ${engine}`, 409);
  const resolvedWorkspace = workspaceSelection ? platform.workspace(workspaceSelection, projectContext) : null;
  const workspace = resolvedWorkspace && isInternalDeep ? { ...resolvedWorkspace, write: false } : resolvedWorkspace;
  const mountedWorkspaces = buildMountedWorkspaces(roomWs, workspace, isInternalDeep);
  if (workspace?.ref && !selected.some(ref => sameRef(ref, workspace.ref))) selected.push(workspace.ref);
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

function sessionPolicy(platform, args, context, { actor, origin_room, engine, workspace }) {
  const access = args.access === 'read' || args.access === 'write' ? args.access : null;
  const explicitTaskId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : (context.session?.task_id || null);
  const sourceKind = ['user', 'task', 'mandate', 'autonomous'].includes(args.source_kind)
    ? args.source_kind
    : (args.mandate_id ? 'mandate' : 'user');
  const mandateId = typeof args.mandate_id === 'string' && args.mandate_id.trim() ? args.mandate_id.trim() : (context.session?.mandate_id || null);
  const experimentId = typeof args.experiment_id === 'string' && args.experiment_id.trim() ? args.experiment_id.trim() : (context.session?.experiment_id || null);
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
    reject('mandate_required', '自主或受托写型执行会话必须绑定有效的常驻授权（mandate_id）', 403);
  }
  if (mandateId) {
    const mAuth = platform.cognitionStore?.checkMandateAuthority?.(mandateId, {
      action: 'local_experiment',
      expectedVersion: args.mandate_version ?? null,
      engineId: engine,
      roomId: origin_room?.id || null,
      workspacePath: workspace?.path || null,
      experimentId,
    });
    if (mAuth && !mAuth.allowed) {
      reject(mAuth.code || 'mandate_denied', `委托权限核验未通过：${mAuth.reason}`, 403);
    }
  }
  const lockedGateForOpen = (actor.kind === 'bot' && origin_room?.id && access !== 'read')
    ? platform.tasks?.findLockedGateForRoom?.(origin_room.id, explicitTaskId)
    : null;
  if (lockedGateForOpen && !args.release_message_id) {
    reject('gate_locked', `目标「${lockedGateForOpen.title}」已命中用户确认门禁，正在等待用户验收放行，暂不可发起下一阶段写型会话（只读排查请传 access:"read"，如用户已在群内明确放行请附带 release_message_id）。`, 409, { gate_id: lockedGateForOpen.gate?.gate_id });
  }
  const goal_revision = linkedTask?.goal_revision ?? (Number.isSafeInteger(Number(args.goal_revision)) ? Number(args.goal_revision) : 1);
  const sandbox = args.sandbox
    || ((sourceKind === 'autonomous' || sourceKind === 'mandate' || experimentId) && engine === 'codex' ? 'workspace-write' : null);
  const private_work = Boolean(args.private_work || context.session?.private_work);
  return {
    access, explicitTaskId, sourceKind, mandateId, experimentId, lockedGateForOpen,
    goal_revision, sandbox, private_work,
  };
}

function createSession(platform, args, context, call, {
  actor, space, sharing, group_work, project_room, origin_room, origin_message_id,
  owner_conversation_id, work_summary, selected, resources, modelConfig, policy, stop_epoch, nowIso,
}) {
  const { engine, work_engine } = selected;
  const { roomWorkspace, attachedWorkspaces = [], mountedWorkspaces = [], workspace, resource_refs } = resources;
  const { bot, rawRequestedTier, piTier, model, binding } = modelConfig;
  const {
    access, explicitTaskId, sourceKind, mandateId, experimentId, lockedGateForOpen,
    goal_revision, sandbox, private_work,
  } = policy;
  let unlockedGateTaskId = null;
  const created = platform.store.transaction(() => {
    if (lockedGateForOpen && args.release_message_id) {
      const check = platform.tasks.consumeAndUnlockGateInTx({
        roomId: origin_room.id,
        task: lockedGateForOpen,
        releaseMessageId: args.release_message_id,
        actor,
      });
      if (!check.approved) {
        reject('gate_locked', `目标「${lockedGateForOpen.title}」的阶段门禁核验未通过（${check.reason}），暂不可发起下一阶段写型会话。`, 409, { gate_id: lockedGateForOpen.gate?.gate_id, reason_code: check.code });
      }
      if (!check.idempotent) unlockedGateTaskId = lockedGateForOpen.id;
    }
    const session = platform.store.save(sessionRecords, { id: call.id, engine, space, owner: actor, bot_id: bot?.id ?? null,
      source_space: project_room || context.conversation?.space || null, project_room,
      origin_room, origin_message_id, owner_conversation_id, owner_run_id: context.origin?.run_id ?? null, work_summary,
      stop_epoch,
      goal_revision,
      source_kind: sourceKind,
      ...(mandateId ? { mandate_id: mandateId } : {}),
      ...(args.mandate_version != null ? { mandate_version: Number(args.mandate_version) } : {}),
      ...(experimentId ? { experiment_id: experimentId } : {}),
      ...(sandbox ? { sandbox } : {}),
      ...(private_work ? { private_work: true } : {}),
      ...(args.internal_deep_discuss === true ? { internal_deep_discuss: true } : {}),
      ...(access ? { access } : {}),
      ...(explicitTaskId ? { task_id: explicitTaskId } : {}),
      pending_input: [],
      created_at: nowIso, updated_at: nowIso,
      ...(roomWorkspace ? { room_workspace: { id: roomWorkspace.id, name: roomWorkspace.name, path: roomWorkspace.path, write: roomWorkspace.write !== false } } : {}),
      ...(attachedWorkspaces.length ? { attached_workspaces: attachedWorkspaces.map(w => ({ id: w.id, name: w.name, path: w.path, write: w.write !== false })) } : {}),
      ...(mountedWorkspaces.length ? { mounted_workspaces: mountedWorkspaces } : {}),
      execution_actor: actor, submitted_by: actor, model, model_binding: binding,
      instructions: sharing ? '' : context.session?.instructions ?? bot?.instructions ?? '',
      ...(engine === 'pi' ? { built_in_role: sharing ? null : (context.session ? context.session.built_in_role : bot.built_in_role) ?? null } : {}),
      bot_revision: bot?.revision ?? null, sharing, resource_refs, workspace: workspace ? { path: workspace.path, root: workspace.root, write: workspace.write } : null,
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
  if (platform.draining) reject('updating', 'New execution Sessions are temporarily paused', 503);
  const { actor } = context;
  const selected = selectEngine(platform, args, context);
  const { engine } = selected;
  const space = args.space ?? context.session?.space ?? actor;
  const sharing = options.sharing(actor, space);
  const group_work = platform.roomWork.scope(args, context, sharing, space);
  const project_room = platform.projectRoom(context) ?? (sharing && space.kind === 'room' && platform.store.get('rooms', space.id) ? space : null);
  const resources = prepareResources(platform, args, context, project_room, engine);
  const modelConfig = selectModel(platform, args, context, actor, engine);
  const origin_room = context.session?.origin_room ??
    (context.conversation?.space?.kind === 'room' ? context.conversation.space : null) ?? project_room ?? group_work?.room ?? null;
  const origin_message_id = platform.roomWork.origin(args, context, origin_room, group_work);
  if (group_work && sameRef(group_work.room, origin_room) && origin_message_id)
    group_work.source = { kind: 'event', id: origin_message_id };
  const owner_conversation_id = context.origin?.conversation_id ?? null;
  const work_summary = args.work_summary?.trim() || null;
  const policy = sessionPolicy(platform, args, context, { actor, origin_room, engine, workspace: resources.workspace });
  const { explicitTaskId } = policy;
  const stop_epoch = origin_room?.id ? platform.deliveries.roomStopEpoch(origin_room.id) : 0;
  if (origin_room?.id) platform.deliveries.noteRoomActivity(origin_room.id, 'tool_progress');
  const nowIso = new Date().toISOString();
  const { created, unlockedGateTaskId } = createSession(platform, args, context, call, {
    actor, space, sharing, group_work, project_room, origin_room, origin_message_id,
    owner_conversation_id, work_summary, selected, resources, modelConfig, policy, stop_epoch, nowIso,
  });
  if (unlockedGateTaskId && origin_room?.id) {
    try { platform.room?.closeTaskPrompts?.(origin_room.id, unlockedGateTaskId, { reason: '用户已在对话中确认放行' }); } catch {}
    platform.emit('room', { id: origin_room.id });
    platform.emit('execution', { room_id: origin_room.id, task_id: unlockedGateTaskId });
  }
  const boundTaskId = args.internal_deep_discuss === true ? null : platform.tasks.bindSession(created, explicitTaskId);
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
