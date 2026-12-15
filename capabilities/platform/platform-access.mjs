import { botRecords } from '../bot-management/service.mjs';
import { assertRevision, identity, keyOf, reject, sameIdentity, sameRef } from './contract.mjs';
import { conversationRecords, sessionRecords } from './executions.mjs';

export function accessFor(platform, actor) {
  return actor.kind === 'user' ? null : platform.store.get('platform-access', actor.id) || {};
}

export function botModelConnectionId(platform, bot, purpose = 'conversation') {
  return platform.models.resolveForBot(bot, purpose)?.connection_id ?? null;
}

export function modelAccessBlocker(platform, actor, id) {
  if (!id) return { code: 'model_binding_required', message: 'The Bot needs an assigned model connection' };
  let catalog;
  try { catalog = platform.models.catalog(); }
  catch { return { code: 'model_catalog_unavailable', message: 'The model catalog is unavailable' }; }
  if (!catalog.connections.some(item => item.id === id)) return { code: 'model_connection_unavailable',
    message: 'The configured model connection is unavailable. Ask the host to restore the Bot’s model binding' };
  return null;
}

export function canUseModel(platform, actor, id) { return platform.modelAccessBlocker(actor, id) === null; }

export function configureAccess(platform, id, input, context) {
  if (context.actor.kind !== 'user') reject('configuration_forbidden', 'Only the host can grant Bot resources', 403);
  if (Object.keys(input).some(key => !['revision', 'model_ids', 'workspace_ids'].includes(key)))
    reject('invalid_access', 'Unsupported Bot resource setting');
  return platform.store.transaction(() => {
    if (!platform.visibleBot(platform.getBot(id), context)) reject('bot_not_found', 'Bot not found', 404);
    const previous = platform.store.get('platform-access', id) || { id, revision: 0, model_ids: [], workspace_ids: [] };
    assertRevision(previous.revision ?? 0, input.revision);
    const validate = (ids, exists) => {
      if (!Array.isArray(ids) || ids.length > 1000 || ids.some(value => typeof value !== 'string' || !exists(value))) {
        reject('invalid_access', 'One or more requested resource identities are unavailable');
      }
      return [...new Set(ids)];
    };
    let models;
    const model_ids = input.model_ids === undefined ? previous.model_ids : validate(input.model_ids, value =>
      previous.model_ids?.includes(value) || (models ??= platform.models.catalog().connections)
        .some(model => model.id === value));
    const workspace_ids = input.workspace_ids === undefined ? previous.workspace_ids : validate(input.workspace_ids, value =>
      previous.workspace_ids?.includes(value) || platform.workspaceRecords().some(item => item.id === value));
    const saved = platform.store.save('platform-access', { id, model_ids, workspace_ids, revision: (previous.revision ?? 0) + 1 });
    platform.runtime?.wake();
    return saved;
  });
}

export function canUseResources(platform, actor, refs, context = {}) {
  return (refs || []).every(ref => platform.canReadReference(ref, { ...context, actor }));
}

export function assertSessionAuthority(platform, session) {
  if (session.authority_revoked ||
      (session.sharing && !platform.store.get('rooms', session.space?.id)) ||
      (!session.sharing && session.execution_actor?.kind === 'bot' && !platform.store.get(botRecords, session.execution_actor.id)?.enabled)) {
    reject('session_authority_revoked', 'The Session no longer has its assigned execution authority', 403);
  }
  if (session.engine === 'pi' && session.model && !platform.canUseModel(session.execution_actor, session.model.connection_id)) {
    reject('session_authority_revoked', 'The Session no longer has its assigned model resource', 403);
  }
  if (session.engine !== 'pi' && !session.workspace?.path) {
    reject('workspace_forbidden', 'This Session has no execution directory', 403);
  }
}

export function assertCanSubmit(platform, context, session) {
  if (!session || session.control.state !== 'active') reject('execution_paused', 'Execution is paused', 409);
  platform.assertSessionAuthority(session, { checkWorkspacePath: true });
  platform.assertRunAllowed(context, { allowUser: true, allowDraining: context.allowDraining });
}

export function context(platform, context) {
  const actor = identity(context.actor);
  const origin = context.origin;
  if (actor.kind === 'bot' && origin?.conversation_kind === 'fast_read') {
    if (!origin.run_id || !Array.isArray(origin.event_ids) || !['room', 'bot'].includes(origin.space?.kind) || typeof origin.space.id !== 'string' || !origin.space.id) {
      reject('runtime_origin_required', 'A Bot fast-read invocation must have a host-provided room or bot space and source', 403);
    }
    const conversation = { id: origin.conversation_id || keyOf('fast_read', actor.id, origin.space.id), kind: 'fast_read', bot_id: actor.id, space: origin.space };
    const control = (target, version) => ({ target,
      control_version: context.controls?.find(value => sameRef(value.target, target))?.control_version ?? version });
    const controls = [control(actor, platform.getBot(actor.id).control.control_version)];
    return { ...context, actor, origin, conversation, session: null, controls, resource_refs: [] };
  }
  if (actor.kind === 'bot' && (!origin?.conversation_id || !origin.run_id || !Array.isArray(origin.event_ids))) {
    reject('runtime_origin_required', 'A Bot invocation must have a host-provided run and source', 403);
  }
  const conversation = origin?.conversation_id ? platform.store.get(conversationRecords, origin.conversation_id) : null;
  const sessionId = conversation?.session_id ?? origin?.session_id;
  const session = sessionId ? platform.store.get(sessionRecords, sessionId) : null;
  if (actor.kind === 'bot' && (!conversation || conversation.bot_id !== actor.id ||
    origin.session_id && origin.session_id !== conversation.session_id || sessionId && !sameIdentity(session?.execution_actor, actor))) {
    reject('runtime_origin_conflict', 'The invocation does not belong to this Bot run', 403);
  }
  const control = (target, version) => ({ target,
    control_version: context.controls?.find(value => sameRef(value.target, target))?.control_version ?? version });
  const controls = actor.kind === 'bot' ? [control(actor, platform.getBot(actor.id).control.control_version)] : [];
  if (conversation) controls.push(control({ kind: 'conversation', id: conversation.id }, origin.control_version));
  if (session) controls.push(control({ kind: 'session', id: session.id }, session.control.control_version));
  return { ...context, actor, origin, conversation, session, controls, resource_refs: [...(session?.resource_refs || []), ...(session ? context.input_refs || [] : [])] };
}

export function assertRunAllowed(platform, input, options = {}) {
  const context = input.conversation !== undefined ? input : platform.context(input);
  if (context.signal?.aborted) reject('cancelled', 'This run was interrupted', 409);
  if (platform.draining && !options.allowDraining && !context.allowDraining) reject('updating', 'New autonomous work is paused for the update window', 503);
  if (context.actor.kind === 'user') return context;
  const bot = platform.getBot(context.actor.id);
  if (!bot.enabled) reject('bot_paused', 'Bot is paused', 409);
  assertRevision(bot.control.control_version, context.controls.find(item => item.target.kind === 'bot')?.control_version, 'control_version');
  if (context.conversation?.kind === 'fast_read') {
    if (!platform.canReadSpace(context.actor, context.conversation.space, context)) reject('room_forbidden', 'Room is not available for fast-read intake', 403);
    return context;
  }
  const target = { kind: 'conversation', id: context.conversation.id };
  const current = platform.executions.require(target, context, 'input');
  platform.executions.active(current, context.origin.control_version);
  if (context.session) {
    const live = platform.executions.record({ kind: 'session', id: context.session.id });
    const version = context.controls.find(item => item.target.kind === 'session')?.control_version;
    platform.executions.active(live, version);
    platform.assertSessionAuthority(live);
    if (context.submitted_by && !sameIdentity(context.actor, context.submitted_by)) {
      const submitter = { actor: identity(context.submitted_by), project_room: live.project_room };
      if (!platform.executions.permission({ kind: 'session', id: live.id }, live, submitter, 'input') ||
          !platform.canUseResources(submitter.actor, live.resource_refs, submitter)) {
        reject('execution_resources_forbidden', 'Original submitter no longer has execution resources', 403);
      }
    }
  }
  return context;
}

export function executionView(platform, input) {
  const context = platform.assertRunAllowed(input);
  const rooms = platform.store.list('rooms').filter(room => room.members.includes(context.actor.id))
    .map(room => room.id).sort();
  const access = platform.accessFor(context.actor);
  const permitted = context.session?.resource_refs?.map(ref => [ref.kind, ref.id, platform.canReadReference(ref, context)]) ?? [];
  const waits = platform.calls.returnWaits(context.origin, context.actor);
  const revoked_return_waits = waits.filter(wait => !platform.canReadReturnWait(wait, wait.target)).map(wait => wait.id).sort();
  return {
    actor: context.actor,
    resources: context.session?.resource_refs ?? [],
    session: context.session,
    conversation: context.conversation,
    view_revision: keyOf(rooms, context.session?.id, context.session?.control.control_version, access?.revision, permitted),
    unfinished_calls: platform.calls.unfinishedFor(context.conversation.id, context.actor),
    pending_return_waits: waits.filter(wait => ['waiting', 'pending_delivery', 'received'].includes(wait.status)),
    revoked_return_waits,
    canReadEvent: event => platform.canReadEvent(event, context),
  };
}
