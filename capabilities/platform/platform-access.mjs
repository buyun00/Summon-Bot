import { botRecords } from '../bot-management/service.mjs';
import { assertRevision, identity, keyOf, reject, sameIdentity, sameRef } from './contract.mjs';
import { conversationRecords, sessionRecords } from './execution-records.mjs';

function validatedIds(ids, exists) {
  if (!Array.isArray(ids) || ids.length > 1000 || ids.some(value => typeof value !== 'string' || !exists(value))) {
    reject('invalid_access', 'One or more requested resource identities are unavailable');
  }
  return [...new Set(ids)];
}

export class PlatformAccess {
  constructor({
    store, models, calls, executions, getBot, visibleBot, workspaceRecords, isDraining, wake,
    canReadReference, canReadSpace, canParticipateInSpace = null, canReadEvent, canReadReturnWait,
  }) {
    this.store = store;
    this.models = models;
    this.calls = calls;
    this.executions = executions;
    this.getBot = getBot;
    this.visibleBot = visibleBot;
    this.workspaceRecords = workspaceRecords;
    this.isDraining = isDraining;
    this.wake = wake;
    this.canReadReference = canReadReference;
    this.canReadSpace = canReadSpace;
    this.canParticipateInSpace = canParticipateInSpace || ((actor, space) => canReadSpace(actor, space));
    this.canReadEvent = canReadEvent;
    this.canReadReturnWait = canReadReturnWait;
  }

  accessFor(actor) {
    return actor.kind === 'user' ? null : this.store.get('platform-access', actor.id) || {};
  }

  botModelConnectionId(bot, purpose = 'conversation') {
    return this.models.resolveForBot(bot, purpose)?.connection_id ?? null;
  }

  modelAccessBlocker(actor, id) {
    if (!id) return { code: 'model_binding_required', message: 'The Bot needs an assigned model connection' };
    let catalog;
    try { catalog = this.models.catalog(); }
    catch { return { code: 'model_catalog_unavailable', message: 'The model catalog is unavailable' }; }
    if (!catalog.connections.some(item => item.id === id)) return { code: 'model_connection_unavailable',
      message: 'The configured model connection is unavailable. Ask the host to restore the Bot’s model binding' };
    return null;
  }

  canUseModel(actor, id) {
    return this.modelAccessBlocker(actor, id) === null;
  }

  configureAccess(id, input, context) {
    if (context.actor.kind !== 'user') reject('configuration_forbidden', 'Only the host can grant Bot resources', 403);
    if (Object.keys(input).some(key => !['revision', 'model_ids', 'workspace_ids'].includes(key)))
      reject('invalid_access', 'Unsupported Bot resource setting');
    return this.store.transaction(() => {
      if (!this.visibleBot(this.getBot(id), context)) reject('bot_not_found', 'Bot not found', 404);
      const previous = this.store.get('platform-access', id) || { id, revision: 0, model_ids: [], workspace_ids: [] };
      assertRevision(previous.revision ?? 0, input.revision);
      let models;
      const model_ids = input.model_ids === undefined ? previous.model_ids : validatedIds(input.model_ids, value =>
        previous.model_ids?.includes(value) || (models ??= this.models.catalog().connections)
          .some(model => model.id === value));
      const workspace_ids = input.workspace_ids === undefined ? previous.workspace_ids : validatedIds(input.workspace_ids, value =>
        previous.workspace_ids?.includes(value) || this.workspaceRecords().some(item => item.id === value));
      const saved = this.store.save('platform-access', { id, model_ids, workspace_ids, revision: (previous.revision ?? 0) + 1 });
      this.wake();
      return saved;
    });
  }

  canUseResources(actor, refs, context = {}) {
    return (refs || []).every(ref => this.canReadReference(ref, { ...context, actor }));
  }

  assertSessionAuthority(session) {
    if (session.authority_revoked ||
        (session.sharing && !this.store.get('rooms', session.space?.id)) ||
        (!session.sharing && session.execution_actor?.kind === 'bot' && !this.store.get(botRecords, session.execution_actor.id)?.enabled)) {
      reject('session_authority_revoked', 'The Session no longer has its assigned execution authority', 403);
    }
    if (session.engine === 'pi' && session.model && !this.canUseModel(session.execution_actor, session.model.connection_id)) {
      reject('session_authority_revoked', 'The Session no longer has its assigned model resource', 403);
    }
    if (session.engine !== 'pi' && !session.workspace?.path) {
      reject('workspace_forbidden', 'This Session has no execution directory', 403);
    }
  }

  assertCanSubmit(context, session) {
    if (!session || session.control.state !== 'active') reject('execution_paused', 'Execution is paused', 409);
    this.assertSessionAuthority(session, { checkWorkspacePath: true });
    this.assertRunAllowed(context, { allowUser: true, allowDraining: context.allowDraining });
  }

  context(input) {
    const actor = identity(input.actor);
    const origin = input.origin;
    const control = (target, version) => ({
      target,
      control_version: input.controls?.find(value => sameRef(value.target, target))?.control_version ?? version,
    });
    if (origin?.conversation_kind === 'aux_investigation') {
      if (!origin.run_id || !Array.isArray(origin.event_ids) || !['room', 'bot', 'platform'].includes(origin.space?.kind) ||
          typeof origin.space.id !== 'string' || !origin.space.id) {
        reject('runtime_origin_required', 'An auxiliary investigation invocation must have a host-provided space and run source', 403);
      }
      const conversation = {
        id: origin.conversation_id || keyOf('aux_investigation', actor.id, origin.space.id),
        kind: 'aux_investigation',
        bot_id: actor.kind === 'bot' ? actor.id : null,
        space: origin.space,
      };
      const controls = actor.kind === 'bot' ? [control(actor, this.getBot(actor.id).control.control_version)] : [];
      return { ...input, actor, origin, conversation, session: null, controls, resource_refs: [] };
    }
    if (actor.kind === 'bot' && (origin?.conversation_kind === 'fast_read' || origin?.conversation_kind === 'deep_engine')) {
      const isDeepEngine = origin.conversation_kind === 'deep_engine';
      if ((!isDeepEngine && !origin.run_id) || !Array.isArray(origin.event_ids) || !['room', 'bot'].includes(origin.space?.kind) ||
          typeof origin.space.id !== 'string' || !origin.space.id) {
        reject('runtime_origin_required', isDeepEngine
          ? 'A Bot deep-discussion invocation must have a host-provided room space and source'
          : 'A Bot fast-read invocation must have a host-provided room or bot space and source', 403);
      }
      const conversation = {
        id: origin.conversation_id || keyOf(origin.conversation_kind, actor.id, origin.space.id),
        kind: origin.conversation_kind, bot_id: actor.id, space: origin.space,
      };
      const controls = [control(actor, this.getBot(actor.id).control.control_version)];
      return { ...input, actor, origin, conversation, session: null, controls, resource_refs: [] };
    }
    if (actor.kind === 'bot' && (!origin?.conversation_id || !origin.run_id || !Array.isArray(origin.event_ids))) {
      reject('runtime_origin_required', 'A Bot invocation must have a host-provided run and source', 403);
    }
    const conversation = origin?.conversation_id ? this.store.get(conversationRecords, origin.conversation_id) : null;
    const sessionId = conversation?.session_id ?? origin?.session_id;
    const session = sessionId ? this.store.get(sessionRecords, sessionId) : null;
    if (actor.kind === 'bot' && (!conversation || conversation.bot_id !== actor.id ||
      origin.session_id && origin.session_id !== conversation.session_id || sessionId && !sameIdentity(session?.execution_actor, actor))) {
      reject('runtime_origin_conflict', 'The invocation does not belong to this Bot run', 403);
    }
    const controls = actor.kind === 'bot' ? [control(actor, this.getBot(actor.id).control.control_version)] : [];
    if (conversation) controls.push(control({ kind: 'conversation', id: conversation.id }, origin.control_version));
    if (session) controls.push(control({ kind: 'session', id: session.id }, session.control.control_version));
    return {
      ...input, actor, origin, conversation, session, controls,
      resource_refs: [...(session?.resource_refs || []), ...(session ? input.input_refs || [] : [])],
    };
  }

  assertRunAllowed(input, options = {}) {
    const context = input.conversation !== undefined ? input : this.context(input);
    if (context.signal?.aborted) reject('cancelled', 'This run was interrupted', 409);
    if (this.isDraining() && !options.allowDraining && !context.allowDraining) reject('updating', 'New autonomous work is paused for the update window', 503);
    if (context.actor.kind === 'user') return context;
    const bot = this.getBot(context.actor.id);
    if (!bot.enabled) reject('bot_paused', 'Bot is paused', 409);
    assertRevision(bot.control.control_version, context.controls.find(item => item.target.kind === 'bot')?.control_version, 'control_version');
    if (context.conversation?.kind === 'fast_read' || context.conversation?.kind === 'deep_engine' || context.conversation?.kind === 'aux_investigation') {
      const requireUnarchived = context.conversation.kind !== 'aux_investigation';
      if (['room', 'bot'].includes(context.conversation.space?.kind) &&
          !this.canParticipateInSpace(context.actor, context.conversation.space, { requireUnarchived })) {
        reject('room_forbidden', context.conversation.kind === 'deep_engine'
          ? 'Room is not available for read-only deep discussion'
          : context.conversation.kind === 'aux_investigation'
            ? 'Room is not available for auxiliary investigation'
            : 'Room is not available for fast-read intake', 403);
      }
      return context;
    }
    const target = { kind: 'conversation', id: context.conversation.id };
    const current = this.executions.require(target, context, 'input');
    this.executions.active(current, context.origin.control_version);
    if (context.session) this.#checkSession(context);
    return context;
  }

  #checkSession(context) {
    const live = this.executions.record({ kind: 'session', id: context.session.id });
    const version = context.controls.find(item => item.target.kind === 'session')?.control_version;
    this.executions.active(live, version);
    this.assertSessionAuthority(live);
    if (!context.submitted_by || sameIdentity(context.actor, context.submitted_by)) return;
    const submitter = { actor: identity(context.submitted_by), project_room: live.project_room };
    if (!this.executions.permission({ kind: 'session', id: live.id }, live, submitter, 'input') ||
        !this.canUseResources(submitter.actor, live.resource_refs, submitter)) {
      reject('execution_resources_forbidden', 'Original submitter no longer has execution resources', 403);
    }
  }

  executionView(input) {
    const context = this.assertRunAllowed(input);
    const rooms = this.store.list('rooms').filter(room => room.members.includes(context.actor.id))
      .map(room => room.id).sort();
    const access = this.accessFor(context.actor);
    const permitted = context.session?.resource_refs?.map(ref => [ref.kind, ref.id, this.canReadReference(ref, context)]) ?? [];
    const waits = this.calls.returnWaits(context.origin, context.actor);
    const revoked_return_waits = waits.filter(wait => !this.canReadReturnWait(wait, wait.target)).map(wait => wait.id).sort();
    return {
      actor: context.actor,
      resources: context.session?.resource_refs ?? [],
      session: context.session,
      conversation: context.conversation,
      view_revision: keyOf(rooms, context.session?.id, context.session?.control.control_version, access?.revision, permitted),
      unfinished_calls: this.calls.unfinishedFor(context.conversation.id, context.actor),
      pending_return_waits: waits.filter(wait => ['waiting', 'pending_delivery', 'received'].includes(wait.status)),
      revoked_return_waits,
      canReadEvent: event => this.canReadEvent(event, context),
    };
  }
}
