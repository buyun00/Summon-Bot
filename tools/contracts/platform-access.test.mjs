import assert from 'node:assert/strict';
import test from 'node:test';
import { botRecords } from '../../capabilities/bot-management/service.mjs';
import { callRecords, waitRecords } from '../../capabilities/platform/calls.mjs';
import { conversationRecords, sessionRecords } from '../../capabilities/platform/execution-records.mjs';
import { PlatformAccess } from '../../capabilities/platform/platform-access.mjs';
import { ResourceVisibility, canFindTeam } from '../../capabilities/platform/resource-visibility.mjs';
import { at, lead, memory, room, user, worker } from './platform-fixture.mjs';

function policies(host) {
  const { store, calls, executions, visibleBot, models, getBot, workspaceRecords } = host;
  const visibility = new ResourceVisibility({
    store, calls, executions, visibleBot,
    roomWork: host.roomWork, deliveries: host.deliveries, field: host.field,
    engines: host.engines, capabilities: host.capabilities, knowledge: host.knowledge,
    getFiles: () => host.files, getAttachments: () => host.attachments,
    roomMembers: host.roomMembers, projectRoom: host.projectRoom, workspaceAvailable: host.workspaceAvailable,
  });
  const access = new PlatformAccess({
    store, calls, executions, visibleBot, models, getBot, workspaceRecords,
    isDraining: () => host.draining, wake: () => host.runtime?.wake(),
    canReadEvent: (event, context) => visibility.canReadEvent(event, context),
    canReadSpace: (actor, space, context) => visibility.canReadSpace(actor, space, context),
    canReadReference: (ref, context) => visibility.canReadReference(ref, context),
    canReadReturnWait: (wait, target) => visibility.canReadReturnWait(wait, target),
  });
  return { access, visibility };
}

const file = { kind: 'file', id: 'f' };
const origin = { conversation_id: 'thread', run_id: 'run', event_ids: ['instruction'], control_version: 2 };
const wait = { id: 'wait', bot_id: worker.id, ...origin, session_id: 'session', input_call_id: 'input', target: file };

function fixture(t) {
  const base = memory(t);
  const { store, events } = base;
  store.save('rooms', { ...room, mode: 'group', members: [worker.id] });
  for (const actor of [worker, lead]) {
    store.save(botRecords, { ...actor, enabled: true, control: { control_version: 1 } });
  }
  const session = store.save(sessionRecords, {
    id: 'session', project_room: room, execution_actor: worker,
    workspace: { path: 'project' }, control: { state: 'active', control_version: 3 }, resource_refs: [file],
  });
  const conversation = store.save(conversationRecords, {
    id: origin.conversation_id, bot_id: worker.id, space: room, session_id: session.id,
  });
  const record = ref => store.get(ref.kind === 'session' ? sessionRecords : conversationRecords, ref.id);
  const host = {
    store,
    models: {
      catalog: () => ({ connections: [{ id: 'model' }] }),
      resolveForBot: (_bot, purpose) => purpose === 'conversation' ? { connection_id: 'model' } : null,
    },
    getBot: id => store.get(botRecords, id),
    visibleBot: bot => Boolean(bot && !bot.archivedAt),
    workspaceRecords: () => [{ id: 'work' }],
    workspaceAvailable: id => id === 'work',
    roomMembers: id => store.get('rooms', id)?.members,
    projectRoom: context => context.session.project_room,
    roomWork: { readable: () => false },
    calls: {
      canRead: (actor, call) => actor.id === call.origin_bot,
      resolveReceiptEvent: () => null,
      returnWaits: () => [], unfinishedFor: () => [],
    },
    executions: {
      record,
      require(ref, context, mode) {
        events.push(['require', ref, context.actor, mode]);
        return record(ref);
      },
      active: (item, version) => events.push(['active', item.id, version]),
      permission: () => true,
      canRead: (_ref, item, context) => item?.execution_actor?.id === context.actor.id,
    },
    deliveries: { matches: (rule, event) => rule.event_id === event.id, list: () => [{ id: 'wake' }] },
    engines: { list: () => [{ id: 'engine' }] },
    capabilities: { readEntry: id => id === 'skill' ? { id } : null },
    knowledge: { exists: id => id === 'kb' },
    field: {
      getIdea: id => id === 'idea' ? { id } : null,
      getTension: id => id === 'tension' ? { room_id: room.id } : null,
      canReadTension: (item, actor, scope) => scope.roomMembers(item.room_id).includes(actor.id) && scope.store === store,
    },
  };
  return { ...base, host, session, conversation, ...policies(host) };
}

test('host grants validate revision and deduplicate resources, preserving old grants without new catalog reads', t => {
  const { access, store, host, events } = fixture(t);
  const grant = (input, actor = user) => access.configureAccess(worker.id, input, { actor });
  assert.equal(access.accessFor(user), null);
  assert.deepEqual(access.accessFor(worker), {});
  assert.throws(() => grant({ bad: 1 }, lead), { code: 'configuration_forbidden', status: 403 });
  assert.throws(() => grant({ bad: 1 }), { code: 'invalid_access' });
  assert.throws(() => access.configureAccess('none', {}, { actor: user }), { code: 'bot_not_found', status: 404 });
  assert.throws(() => grant({ revision: 1 }), { code: 'revision_conflict', details: { revision: 0 } });
  assert.throws(() => grant({ revision: 0, model_ids: ['other'] }), { code: 'invalid_access' });
  assert.throws(() => grant({ revision: 0, workspace_ids: ['other'] }), { code: 'invalid_access' });
  let reads = 0;
  host.models.catalog = () => { reads++; return { connections: [{ id: 'model' }, { id: 'new' }] }; };
  const first = grant({ revision: 0, model_ids: ['model', 'model', 'new'], workspace_ids: ['work', 'work'] });
  assert.deepEqual([first.revision, first.model_ids, first.workspace_ids, reads], [1, ['model', 'new'], ['work'], 1]);
  assert.deepEqual(events, []);
  host.runtime = { wake() {
    assert.equal(store.inTransaction, true);
    events.push(access.accessFor(worker).revision);
  } };
  host.models.catalog = () => { throw new Error('offline'); };
  const saved = grant({ revision: 1, model_ids: ['model'] });
  assert.deepEqual([saved.model_ids, saved.workspace_ids, saved.revision], [['model'], ['work'], 2]);
  assert.deepEqual(events, [2]);
  host.runtime = { wake() { throw new Error('failed wake'); } };
  assert.throws(() => grant({ revision: 2, model_ids: [] }), /failed wake/);
  assert.deepEqual(access.accessFor(worker), saved);
});

test('model errors distinguish no binding, unknown connection, and unavailable catalog', t => {
  const { access, host } = fixture(t);
  assert.equal(access.botModelConnectionId(worker), 'model');
  assert.equal(access.botModelConnectionId(worker, 'observer'), null);
  assert.equal(access.modelAccessBlocker(worker, null).code, 'model_binding_required');
  assert.equal(access.modelAccessBlocker(worker, 'absent').code, 'model_connection_unavailable');
  assert.equal(access.canUseModel(worker, 'model'), true);
  host.models.catalog = () => { throw new Error('offline'); };
  assert.equal(access.modelAccessBlocker(worker, 'model').code, 'model_catalog_unavailable');
  assert.equal(access.canUseModel(worker, 'model'), false);
});

test('runtime context checks session ownership, preserves supplied controls and limits input refs to sessions', t => {
  const { access, session, conversation, store } = fixture(t);
  assert.throws(() => access.context({ actor: worker }), { code: 'runtime_origin_required' });
  assert.throws(() => access.context({ actor: lead, origin }), { code: 'runtime_origin_conflict' });
  assert.throws(() => access.context({ actor: worker, origin: { ...origin, session_id: 'other' } }), { code: 'runtime_origin_conflict' });
  const controls = [{ target: worker, control_version: 5 }, { target: { kind: 'session', id: session.id }, control_version: 8 }];
  const ctx = access.context({ actor: worker.id, origin, controls, input_refs: [room] });
  assert.deepEqual(ctx.conversation, conversation);
  assert.deepEqual(ctx.session, session);
  assert.deepEqual(ctx.actor, worker);
  assert.deepEqual(ctx.resource_refs, [file, room]);
  assert.deepEqual(ctx.controls, [controls[0], { target: { kind: 'conversation', id: conversation.id }, control_version: 2 }, controls[1]]);
  assert.deepEqual(access.context({ actor: user, input_refs: [file] }).resource_refs, []);
  store.save(sessionRecords, { id: session.id, execution_actor: lead });
  assert.throws(() => access.context({ actor: worker, origin }), { code: 'runtime_origin_conflict' });
});

test('draining, cancellation and stale controls precede fast-read space checks', t => {
  const { access, host, events } = fixture(t);
  const intake = { conversation_kind: 'fast_read', run_id: 'fast', event_ids: [], space: room };
  assert.throws(() => access.context({ actor: worker, origin: { ...intake, space: file } }), { code: 'runtime_origin_required' });
  const ctx = access.context({ actor: worker, origin: intake, input_refs: [file] });
  assert.deepEqual(ctx.conversation, { id: '["fast_read","worker","r"]', kind: 'fast_read', bot_id: worker.id, space: room });
  assert.deepEqual(ctx.controls, [{ target: worker, control_version: 1 }]);
  assert.equal(ctx.session, null);
  assert.deepEqual(ctx.resource_refs, []);
  host.draining = true;
  assert.throws(() => access.assertRunAllowed({ ...ctx, signal: { aborted: true } }), { code: 'cancelled' });
  assert.throws(() => access.assertRunAllowed({ actor: user }), { code: 'updating', status: 503 });
  assert.equal(access.assertRunAllowed(ctx, { allowDraining: true }), ctx);
  host.draining = false;
  assert.throws(() => access.assertRunAllowed({ actor: lead, origin: intake }), { code: 'room_forbidden' });
  assert.throws(() => access.assertRunAllowed({ actor: lead, origin: intake, controls: [{ target: lead, control_version: 2 }] }),
    { code: 'revision_conflict', details: { control_version: 1 } });
  assert.deepEqual(events, []);
});

test('deep discussion uses room membership and live bot controls without a persisted conversation', t => {
  const { access, events, store } = fixture(t);
  const source = { conversation_kind: 'deep_engine', event_ids: ['question'], space: room };
  const ctx = access.assertRunAllowed({ actor: worker, origin: source, input_refs: [file] });
  assert.deepEqual(ctx.conversation, { id: '["deep_engine","worker","r"]', kind: 'deep_engine', bot_id: worker.id, space: room });
  assert.equal(ctx.session, null);
  assert.deepEqual(ctx.resource_refs, []);
  assert.deepEqual(events, []);
  assert.throws(() => access.context({ actor: worker, origin: { ...source, event_ids: undefined } }),
    { code: 'runtime_origin_required', status: 403 });
  assert.throws(() => access.assertRunAllowed({ ...ctx, controls: [{ target: worker, control_version: 0 }] }),
    { code: 'revision_conflict' });
  store.save('rooms', { ...room, mode: 'group', members: [lead.id] });
  assert.throws(() => access.assertRunAllowed(ctx), { code: 'room_forbidden', status: 403 });
});

test('session authority handles shared rooms, revoked principals, Pi model bindings and workspace paths', t => {
  const { access, store, session } = fixture(t);
  const revoked = { code: 'session_authority_revoked', status: 403 };
  assert.throws(() => access.assertSessionAuthority({ ...session, authority_revoked: true }), revoked);
  assert.throws(() => access.assertSessionAuthority({ ...session, sharing: true, space: { id: 'missing' } }), revoked);
  assert.throws(() => access.assertSessionAuthority({ ...session, workspace: null }), { code: 'workspace_forbidden' });
  assert.throws(() => access.assertSessionAuthority({ ...session, engine: 'pi', model: { connection_id: 'unknown' } }), revoked);
  access.assertSessionAuthority({ ...session, engine: 'pi', workspace: null, model: { connection_id: 'model' } });
  store.save(botRecords, { id: worker.id, enabled: false });
  assert.throws(() => access.assertSessionAuthority(session), revoked);
  access.assertSessionAuthority({ ...session, sharing: true, space: room });
  assert.throws(() => access.assertCanSubmit({ actor: user }, null), { code: 'execution_paused' });
  assert.throws(() => access.assertCanSubmit({ actor: user }, session), revoked);
  assert.throws(() => access.assertRunAllowed({ actor: worker, origin }), { code: 'bot_paused' });
});

test('normal runs recheck live session controls and original submitter access before execution', t => {
  const { access, host, session, events, store } = fixture(t);
  const input = { actor: worker, origin, submitted_by: lead };
  const expected = { code: 'execution_resources_forbidden' };
  host.executions.permission = (ref, item, context, operation) => {
    assert.deepEqual([ref, item.id, context, operation], [
      { kind: 'session', id: session.id }, session.id, { actor: lead, project_room: room }, 'input',
    ]);
    return false;
  };
  assert.throws(() => access.assertRunAllowed(input), expected);
  assert.deepEqual(events, [
    ['require', { kind: 'conversation', id: origin.conversation_id }, worker, 'input'],
    ['active', origin.conversation_id, 2], ['active', session.id, 3],
  ]);
  host.executions.permission = () => true;
  host.files = { canRead: (id, context) => id === file.id && context.actor.id === worker.id };
  assert.throws(() => access.assertRunAllowed(input), expected);
  host.files.canRead = (id, context) => context.actor.id === lead.id && context.project_room.id === room.id;
  assert.deepEqual(access.assertRunAllowed(input).session, session);
  assert.equal(access.canUseResources(worker, undefined), true);
  const old = access.context(input);
  store.save(sessionRecords, { id: session.id, authority_revoked: true });
  assert.throws(() => access.assertRunAllowed(old), { code: 'session_authority_revoked' });
  host.draining = true;
  access.assertCanSubmit({ actor: user, allowDraining: true }, session);
});

test('execution views track sorted rooms, permission decisions and revoked waits independently of their status', t => {
  const { access, host, store, session } = fixture(t);
  store.save('rooms', { id: 'a', members: [worker.id] });
  store.save('rooms', { id: 'other', members: [lead.id] });
  store.save('platform-access', { id: worker.id, revision: 4 });
  const waits = ['waiting', 'received', 'pending_delivery', 'completed'].map((status, index) => ({
    ...wait, status, id: 'w' + index, target: index % 2 === 0 ? file : { kind: 'knowledge', id: 'gone' },
  })).reverse();
  host.files = { canRead: () => true };
  host.calls.returnWaits = (source, actor) => {
    assert.deepEqual([source, actor], [origin, worker]);
    return waits;
  };
  host.calls.unfinishedFor = (id, actor) => [id, actor.id];
  const view = access.executionView({ actor: worker, origin });
  assert.deepEqual(JSON.parse(view.view_revision), [['a', 'r'], session.id, 3, 4, [['file', 'f', true]]]);
  assert.deepEqual(view.resources, [file]);
  assert.deepEqual(view.unfinished_calls, ['thread', worker.id]);
  assert.deepEqual(view.pending_return_waits.map(item => item.id), ['w2', 'w1', 'w0']);
  assert.deepEqual(view.revoked_return_waits, ['w1', 'w3']);
  assert.equal(view.canReadEvent({ type: 'work.tool' }), false);
  host.roomWork.readable = (_event, context) => context.actor.id === worker.id;
  assert.equal(view.canReadEvent({ type: 'work.tool' }), true);
});

test('active group history is broader than room membership, bot spaces and archived rooms', t => {
  const { visibility, store } = fixture(t);
  assert.equal(canFindTeam({ actor: worker }), true);
  assert.equal(canFindTeam({ actor: user }), true);
  assert.equal(canFindTeam({ actor: { kind: 'other' } }), false);
  assert.equal(visibility.canReadRoomHistory(lead, room), true);
  assert.equal(visibility.canReadSpace(lead, room), false);
  assert.equal(visibility.canReadSpace(worker, room), true);
  assert.equal(visibility.canReadSpace(user, room), true);
  assert.equal(visibility.canReadSpace(worker, lead), false);
  assert.equal(visibility.canReadSpace(worker, worker), true);
  assert.equal(visibility.canReadSpace(user, user), true);
  assert.equal(visibility.canReadSpace(worker, user), false);
  assert.equal(visibility.canReadSpace(worker, null), false);
  assert.equal(visibility.canReadSpace(user, file), false);
  assert.equal(visibility.canReadSpace(user, { kind: 'bot', id: 'gone' }), false);
  assert.equal(visibility.canReadReference(room, { actor: lead }), true);
  const message = { kind: 'message', roomId: room.id };
  assert.equal(visibility.canReadEvent(message, { actor: lead }), true);
  assert.equal(visibility.canReadEvent({ roomId: room.id }, { actor: lead }), false);
  const eventRef = { kind: 'event', id: 'e' };
  assert.equal(visibility.canReadEvent({ id: 'e', space: room }, { actor: lead, resource_refs: [eventRef] }), false);
  store.save('rooms', { id: room.id, archivedAt: at });
  assert.equal(visibility.canReadEvent(message, { actor: lead }), true);
  assert.equal(visibility.canReadRoomHistory(worker, room), true);
  store.save('rooms', { id: room.id, archivedAt: null, mode: 'direct' });
  assert.equal(visibility.canReadRoomHistory(lead, room), false);
  assert.equal(visibility.canReadRoomHistory(user, room), true);
  assert.equal(visibility.canReadRoomHistory(user, { kind: 'room', id: 'gone' }), false);
});

test('reference kinds keep their own lookup rules and workspace files reject unsafe paths before resolution', t => {
  const { visibility, host, store } = fixture(t);
  const read = (ref, actor = worker) => visibility.canReadReference(ref, { actor });
  const path = relative => read({ kind: 'workspace_file', workspace_id: 'work', path: relative });
  for (const relative of ['..', '/x', '  ', 'C:\\file', 'x\\..\\secret', 'x//file', 'x/./file']) {
    assert.equal(path(relative), false, relative);
  }
  assert.equal(path('docs/summary.md'), true);
  assert.equal(read(null), false);
  assert.equal(read({ kind: 'unknown', id: 'x' }), false);
  assert.equal(read({ kind: 'workspace', id: 'work' }), true);
  assert.equal(read(lead), true);
  store.save(botRecords, { id: lead.id, archivedAt: at });
  assert.equal(read(lead), false);
  assert.equal(read({ kind: 'session', id: 'session' }), true);
  assert.equal(read({ kind: 'session', id: 'session' }, lead), true);
  assert.equal(read({ kind: 'conversation', id: 'thread' }), true);
  store.save(callRecords, { id: 'call', origin_bot: worker.id });
  assert.equal(read({ kind: 'call', id: 'call' }), true);
  assert.equal(read({ kind: 'call', id: 'call' }, lead), false);
  for (const [kind, id] of [['engine', 'engine'], ['knowledge', 'kb'], ['knowledge', 'shared'], ['wakeup', 'wake'],
    ['capability', 'skill'], ['idea', 'idea'], ['tension', 'tension']]) {
    assert.equal(read({ kind, id }), true, kind);
    assert.equal(read({ kind, id: 'gone' }), false, kind);
  }
  assert.equal(read({ kind: 'tension', id: 'tension' }, lead), false);
  host.files = { canRead: id => id === file.id };
  assert.equal(read(file), true);
  host.files = { canRead: () => false };
  assert.equal(read(file), false);
});

test('stored events take precedence over receipts and messages, with revocation and work checks ahead of sharing', t => {
  const { visibility, host, store } = fixture(t);
  const ref = { kind: 'event', id: 'event' };
  const context = { actor: worker };
  store.save('messages', { id: ref.id, kind: 'message', roomId: room.id });
  assert.equal(visibility.canReadReference(ref, context), true);
  host.calls.resolveReceiptEvent = id => ({ id, bot_id: lead.id });
  assert.equal(visibility.canReadReference(ref, context), false);
  store.save('platform-events', { id: ref.id, shared_rooms: [room.id], bot_id: lead.id });
  assert.equal(visibility.canReadReference(ref, context), true);
  store.save('platform-events', { id: ref.id, result_access: 'revoked' });
  assert.equal(visibility.canReadReference(ref, context), false);
  store.save('platform-events', { id: ref.id, result_access: null, type: 'work.tool' });
  assert.equal(visibility.canReadReference(ref, context), false);
  host.roomWork.readable = (event, caller) => event.id === ref.id && caller === context;
  assert.equal(visibility.canReadReference(ref, context), true);
});

test('a return wait requires its original conversation, session permission and initiating principal', t => {
  const { visibility, host, session, conversation, store } = fixture(t);
  const delegated = { ...wait, initiating_principal: lead };
  const seen = [];
  host.files = { canRead: (id, context) => {
    seen.push([id, context]);
    return context.actor.id === worker.id;
  } };
  host.executions.permission = (ref, source, context) => {
    assert.deepEqual(ref, { kind: 'conversation', id: conversation.id });
    assert.deepEqual(source, conversation);
    assert.deepEqual(context, { actor: worker, origin: { conversation_id: conversation.id } });
    return true;
  };
  assert.equal(visibility.canReadReturnWait(delegated, file), false);
  assert.deepEqual(seen, [
    ['f', { actor: worker, conversation, session, resource_refs: [file] }],
    ['f', { actor: lead, project_room: room }],
  ]);
  assert.equal(visibility.canReadReturnWait({ ...wait, initiating_principal: worker }, file), true);
  assert.equal(seen.length, 3);
  assert.equal(visibility.canReadReturnWait({ ...wait, session_id: 'other' }, file), false);
  host.executions.permission = () => false;
  assert.equal(visibility.canReadReturnWait(wait, file), false);
  store.remove(sessionRecords, session.id);
  host.executions.permission = () => true;
  assert.equal(visibility.canReadReturnWait(wait, file), false);
  assert.equal(seen.length, 3);
});

test('call results enforce linked wait permissions for the matching run and a separate watcher check', t => {
  const { visibility, host, store } = fixture(t);
  const context = { actor: worker, origin };
  const call = store.save(callRecords, { id: 'call', return_refs: [wait.id] });
  store.save(waitRecords, { ...wait, initiating_principal: lead });
  const event = { id: 'event', call_id: call.id, target: file };
  const different = { ...context, origin: { ...origin, run_id: 'new' } };
  host.files = { canRead: (_id, context) => context.actor.id !== lead.id };
  assert.equal(visibility.canReadCallResult(call, file, context), false);
  assert.equal(visibility.canReadCallResult(call, file, different), true);
  assert.equal(visibility.canReadCallResult(call, file, { actor: worker }), true);
  assert.equal(visibility.canReadEvent(event, context), false);
  assert.equal(visibility.canReadEvent(event, { actor: worker }), false);
  host.files.canRead = () => true;
  assert.equal(visibility.canReadEvent(event, context), true);
  assert.equal(visibility.canReadEvent(event, { actor: worker }), true);
  assert.equal(visibility.canReadEvent(event, different), false);
  store.save('platform-wakeups', { id: 'wake', bot_id: worker.id, event_id: event.id });
  assert.equal(visibility.canReadEvent(event, different), true);
  host.files.canRead = () => false;
  assert.equal(visibility.canReadEvent(event, different), false);
  assert.equal(visibility.canReadEvent(event, { actor: user }), false);
});

test('file and call sharing preserve ownership restrictions, pre-save views and unique room grants', t => {
  const { visibility, host, store } = fixture(t);
  const share = (ref, actor) => visibility.assertShareable(ref, { actor, room });
  const commit = (ref, actor) => visibility.commitExplicitShare(ref, { actor, room });
  const privateFile = store.save('platform-files', { id: file.id, space: worker, shared_rooms: ['old'] });
  host.files = { get: id => store.get('platform-files', id), view: item => ({ ...item, projected: true }) };
  assert.throws(() => share(file, lead), { code: 'share_forbidden', status: 403 });
  assert.deepEqual(store.get('platform-files', file.id), privateFile);
  assert.deepEqual(share(file, worker.id), { ...privateFile, projected: true });
  // assertShareable is pure (no mutation until commitExplicitShare runs inside the commit transaction)
  assert.deepEqual(store.get('platform-files', file.id).shared_rooms, ['old']);
  commit(file, user);
  assert.deepEqual(store.get('platform-files', file.id).shared_rooms, ['old', 'r']);
  const call = { kind: 'call', id: 'call' };
  assert.deepEqual(share(call, worker), call);
  const saved = store.save(callRecords, { id: call.id, origin_bot: worker.id });
  assert.deepEqual(share(call, worker), saved);
  commit(call, worker);
  commit(call, worker);
  assert.deepEqual(store.get(callRecords, call.id).shared_rooms, ['r']);
});

test('message shares prefer the message record, enforce access and avoid granting its native room twice', t => {
  const { visibility, host, store } = fixture(t);
  const ref = { kind: 'event', id: 'item' };
  const share = (actor, room) => visibility.assertShareable(ref, { actor, room });
  const commit = (actor, room) => visibility.commitExplicitShare(ref, { actor, room });
  const other = { kind: 'room', id: 'other' };
  const event = store.save('platform-events', { id: ref.id, bot_id: lead.id });
  const message = store.save('messages', { id: ref.id, kind: 'message', roomId: room.id });
  assert.deepEqual(share(worker, room), message);
  commit(worker, room);
  assert.equal(store.get('messages', ref.id).shared_rooms, undefined);
  assert.deepEqual(share(worker, other), message);
  // Ordinary group messages are cross-room readable without redundant shared_rooms grants
  commit(worker, other);
  assert.equal(store.get('messages', ref.id).shared_rooms, undefined);
  assert.deepEqual(store.get('platform-events', ref.id), event);
  store.remove('messages', ref.id);
  assert.throws(() => share(worker, other), { code: 'share_forbidden' });
  share(user, other);
  commit(user, other);
  assert.deepEqual(store.get('platform-events', ref.id).shared_rooms, [other.id]);
  const unknown = { kind: 'unknown', id: 'loose' };
  assert.equal(visibility.assertShareable(unknown, { actor: worker }), unknown);
  host.attachments = { find: id => ({ id, local: true }) };
  assert.deepEqual(visibility.assertShareable(unknown, { actor: worker }), { id: 'loose', local: true });
});

test('local attachments are consulted after the reference check, preserving lookup failures and late attachment', t => {
  const { visibility, host, events } = fixture(t);
  const share = () => visibility.assertShareable(file, { actor: worker.id, context: { actor: lead, request: 'id' } });
  host.files = {
    get: id => { events.push(['file', id]); return null; },
    canRead: (id, context) => {
      events.push(['read', id, context]);
      throw new Error('reference failed');
    },
  };
  host.attachments = { find: id => { events.push(['attachment', id]); return { id }; } };
  assert.throws(share, /reference failed/);
  assert.deepEqual(events, [['file', file.id], ['read', file.id, { actor: worker, request: 'id' }]]);
  events.length = 0;
  host.files.canRead = () => true;
  assert.deepEqual(share(), { id: file.id });
  assert.deepEqual(events, [['file', file.id], ['attachment', file.id]]);
  host.attachments = null;
  assert.equal(share(), file);
});

test('an unlinked wait observes the bot across runs without needing a live issuing session', t => {
  const { visibility, store } = fixture(t);
  const event = { id: 'event', call_id: 'call', target: room };
  const context = { actor: worker, origin: { ...origin, run_id: 'other' } };
  store.save(callRecords, { id: 'call', return_refs: ['missing', 'plain'] });
  store.save(waitRecords, { id: 'plain', bot_id: lead.id });
  assert.equal(visibility.canReadEvent(event, context), false);
  store.save(waitRecords, { id: 'plain', bot_id: worker.id });
  assert.equal(visibility.canReadEvent(event, context), true);
  assert.equal(visibility.canReadEvent({ ...event, result_access: 'revoked' }, context), false);
});
