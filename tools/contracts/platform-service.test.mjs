import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { summonHubRoomId } from '../../capabilities/bot-management/roles.mjs';
import { ChatroomService } from '../../capabilities/chatroom/service.mjs';
import { Calls, callRecords } from '../../capabilities/platform/calls.mjs';
import { CognitionStore } from '../../capabilities/platform/cognition-store.mjs';
import { conversationRecords, sessionRecords } from '../../capabilities/platform/executions.mjs';
import { SummonPlatform } from '../../capabilities/platform/platform.mjs';
import { lead, memory, room, user, worker } from './platform-fixture.mjs';

// Avoid the host constructor: it also creates the filesystem, settings and engine managers.
function fixture(t) {
  const base = memory(t);
  const { store, record, emit } = base;
  const platform = Object.assign(Object.create(SummonPlatform.prototype), {
    store, emit, cognitionStore: new CognitionStore(base), nerves: {},
    messageDeliveries: () => [], recordRoomMessageActivity: record('activity'),
    roomMembers: () => [worker.id], canReadReference: () => false,
    roomWork: { scope: () => null, origin: () => 'first' },
    projectRoom: () => room, workspaceRecords: () => [{ id: 'w' }],
    roomWorkspaces: () => ({
      roomWorkspace: { id: 'ws-room-r', path: 'room-docs', write: true },
      attachedWorkspaces: [{ id: 'w', path: 'example', write: true }],
    }),
    workspace: () => ({ ref: { kind: 'workspace', id: 'w' }, path: 'example', root: 'example', write: true }),
    workEngines: () => [{ id: 'codex', script: 'worker.mjs' }],
    getBot: () => ({ ...worker, revision: 2, instructions: 'instructions' }),
    tasks: {
      get: id => ({ id, goal_revision: 2 }), findLockedGateForRoom: () => null,
      bindSession: (session, id) => { emit('task', session.id, id); return id; },
    },
    deliveries: { roomStopEpoch: () => 3, noteRoomActivity: record('activity') },
    calls: { bind: record('bind') },
  });
  platform.room = new ChatroomService({
    store, emit, platform, manager: { deletedName: () => null }, attachments: { resolve: () => [] },
  });
  platform.room.currentUserName = () => 'Ada';
  platform.room.closeTaskPrompts = record('close');
  for (const id of [room.id, summonHubRoomId]) {
    store.save('rooms', { id, name: 'Room ' + id, mode: 'group', members: [user.id, worker.id] });
  }
  const context = { actor: worker, conversation: { space: room }, origin: { conversation_id: 'thread' } };
  const prepare = (input = {}, ctx = {}) => platform.prepareSession(
    { engine: 'exec', access: 'write', task_id: 'g', ...input },
    { ...context, ...ctx }, { id: 's' }, { sharing: () => null }
  );
  const surface = (id, options = {}) => platform.surfaceToSummon({
    sourceRoomId: room.id, summary: 'message ' + id, sourceMessageId: id, ...options,
  });
  return { ...base, platform, prepare, surface };
}

test('Summon records a revision once and keeps the per-item metadata when folding a relay', t => {
  const { store, surface } = fixture(t);
  const first = surface('a');
  assert.equal(first.folded, false);
  assert.deepEqual(first.delivery_meta, { result_id: 'msg:a', result_revision: 1 });
  assert.equal(first.message.roomId, summonHubRoomId);
  assert.equal(surface('a').reason, 'already_delivered_revision');
  const next = surface('b', { resultRevision: 3 });
  assert.equal(next.folded, true);
  assert.equal(next.message.id, first.message.id);
  assert.deepEqual(next.message.card.items.map(item => item.delivery_meta), [
    first.delivery_meta, { result_id: 'msg:b', result_revision: 3 },
  ]);
  assert.equal(surface('b', { resultRevision: 3 }).reason, 'already_delivered_revision');
  const urgent = surface('b', { urgent: true, resultRevision: 4 });
  assert.equal(urgent.folded, false);
  assert.notEqual(urgent.message.id, first.message.id);
  assert.equal(store.list('messages').length, 2);
});

test('presence, self-relay, empty summaries and elapsed fold window govern hub delivery', t => {
  const { platform, store, surface } = fixture(t);
  platform.nerves.isUserActivelyViewingRoom = () => true;
  assert.equal(surface('a').reason, 'user_viewing_source_room');
  assert.equal(surface('a', { sourceRoomId: summonHubRoomId }).reason, 'already_in_summon');
  assert.equal(surface('a', { summary: ' ' }).reason, 'empty_summary');
  assert.equal(store.list('messages').length, 0);
  assert.equal(surface('a', { respectPresence: false }).surfaced, true);
  t.mock.timers.tick(20 * 60_000 + 1);
  assert.equal(surface('b', { respectPresence: false }).folded, false);
  assert.equal(store.list('messages').length, 2);
});

test('room-scoped tensions enforce membership and infer the checking bot as owner', t => {
  const { platform } = fixture(t);
  platform.field = { postTension: input => input, recordIdea: input => input };
  const post = { action: 'post', room_id: room, needs_external_check: true, origin_message_id: { id: 'm' } };
  assert.throws(() => platform.manageField(post, { actor: lead }), { code: 'field_forbidden' });
  const result = platform.manageField(post, { actor: worker });
  assert.equal(result.room_id, room.id);
  assert.equal(result.owner_hint, worker.id);
  assert.equal(result.origin_message_id, 'm');
  const idea = platform.manageField({ action: 'record_idea', room_id: room, summary: 'proposal' }, { actor: worker });
  assert.equal(idea.domain, 'team.reflect');
  assert.equal(idea.title, 'proposal');
});

test('only readable tensions can transfer delivery and notify another owner after save', t => {
  const { platform, record, events, topics } = fixture(t);
  const saved = { id: 't', revision: 2 };
  platform.field = {
    getTension: () => saved,
    canReadTension: (target, actor, access) => access.store === platform.store &&
      access.roomMembers(room.id).includes(actor.id) && actor === worker,
    transferDelivery: (...args) => { record('save')(...args); return saved; },
    contributeStep: () => ({ ...saved, delivery_owner: lead.id }),
  };
  platform.nerves.triggerFieldActivate = record('activate');
  const args = { action: 'transfer_delivery', id: 't', revision: 1, to_bot_id: lead };
  assert.throws(() => platform.manageField(args, { actor: user }), { code: 'tension_not_found' });
  assert.equal(platform.manageField(args, { actor: worker }), saved);
  assert.deepEqual(events, [
    ['save', 't', 1, worker, 'lead'],
    ['activate', 'lead', saved, {
      sourceKey: 'transfer:t', fingerprint: '2', triggerType: 'delivery_transferred', bypassGuard: true,
    }],
  ]);
  const step = { action: 'contribute_step', id: 't', step_key: 'code' };
  platform.manageField({ ...step, step_status: 'blocked' }, { actor: worker });
  platform.manageField(step, { actor: worker });
  assert.deepEqual(topics(), ['save', 'activate', 'activate']);
  assert.equal(events.at(-1)[3].sourceKey, 'step:t:code');
});

function lockGate({ platform, store, emit }) {
  platform.tasks.findLockedGateForRoom = () => ({ id: 'g', title: 'stage', gate: { gate_id: 'gate' } });
  platform.tasks.consumeAndUnlockGateInTx = ({ releaseMessageId }) => {
    assert.equal(store.inTransaction, true);
    store.save('gate-releases', { id: releaseMessageId });
    emit('unlock', releaseMessageId);
    return { approved: true };
  };
}

test('opening binds actor, stop epoch, task and deduplicated resources before publishing gate release', t => {
  const f = fixture(t);
  lockGate(f);
  const event = { kind: 'event', id: 'm' };
  const session = f.prepare({ release_message_id: 'm', resource_refs: [event, event] });
  assert.deepEqual(f.topics(), ['activity', 'unlock', 'bind', 'close', 'room', 'execution', 'task']);
  assert.deepEqual(f.events[2], ['bind', 's', {
    target: { kind: 'session', id: 's' }, session_id: 's', execution_actor: worker, stop_epoch: 3, goal_revision: 2,
  }]);
  assert.equal(session.status, 'opening');
  assert.equal(session.task_id, 'g');
  assert.deepEqual(session.origin_execution, { kind: 'conversation', id: 'thread' });
  assert.deepEqual(session.resource_refs, [event, { kind: 'workspace', id: 'w' }, { kind: 'workspace', id: 'ws-room-r' }]);
  assert.deepEqual(session.mounted_workspaces.map(w => [w.id, w.role, w.write]),
    [['ws-room-r', 'room_default', true], ['w', 'attached', true]]);
  assert.equal(f.store.get(sessionRecords, 's').instructions, 'instructions');
});

test('failed call binding rolls back both the release and the session without after-commit events', t => {
  const f = fixture(t);
  lockGate(f);
  assert.throws(() => f.prepare(), { code: 'gate_locked' });
  f.platform.calls.bind = () => { throw new Error('bind failed'); };
  assert.throws(() => f.prepare({ release_message_id: 'm' }), /bind failed/);
  assert.ok(!f.store.get(sessionRecords, 's'));
  assert.ok(!f.store.get('gate-releases', 'm'));
  assert.deepEqual(f.topics(), ['activity', 'unlock']);
});

test('drain, Pi nesting, workspace access and autonomous write checks precede all session writes', t => {
  const { prepare, platform, store, events } = fixture(t);
  const pi = { session: { engine: 'pi' } };
  assert.throws(() => prepare({ engine: 'codex' }, pi), { code: 'pi_nesting_forbidden' });
  assert.throws(() => prepare({ engine: 'missing' }), { code: 'work_engine_unavailable' });
  assert.throws(() => prepare({ resource_refs: [worker] }), { code: 'invalid_resource' });
  assert.throws(() => prepare({ resource_refs: [{ kind: 'workspace_file' }] }), { code: 'resource_forbidden' });
  assert.throws(() => prepare({ source_kind: 'autonomous' }), { code: 'mandate_required' });
  platform.draining = true;
  assert.throws(() => prepare(), { code: 'updating' });
  assert.deepEqual(store.list(sessionRecords), []);
  assert.deepEqual(events, []);
  platform.draining = false;
  assert.equal(prepare({ input: { shell: 'sleep 5' } }, pi).engine, 'exec');
});

test('mandate validation uses the prepared experiment workspace and a later task binding syncs the goal revision', t => {
  const { prepare, platform, events } = fixture(t);
  const workspace = mkdtempSync(join(tmpdir(), 'summon-experiment-'));
  t.after(() => rmdirSync(workspace));
  const experiment = {
    experiment_id: 'trial', status: 'prepared', room_id: room.id, engine_id: 'codex',
    mandate_id: 'permit', mandate_version: 4, isolation: { experiment_workspace: workspace },
  };
  platform.attentionScheduler = { getExperiment: id => id === experiment.experiment_id ? experiment : null };
  const input = { engine: 'codex', mandate_id: 'permit', mandate_version: 4, experiment_id: 'trial', task_id: null };
  platform.cognitionStore.checkMandateAuthority = (id, args) => {
    assert.equal(id, 'permit');
    assert.deepEqual(args, {
      action: 'local_experiment', expectedVersion: 4, engineId: 'codex', roomId: room.id,
      workspacePath: workspace, expectedExperimentWorkspace: workspace, experimentId: 'trial',
      reservedCostUsd: 0, experimentStartedAt: null,
    });
    return { allowed: false, code: 'version_mismatch' };
  };
  assert.throws(() => prepare(input), { code: 'version_mismatch' });
  platform.cognitionStore.checkMandateAuthority = () => ({ allowed: true });
  platform.tasks.bindSession = () => 'new';
  const session = prepare(input);
  assert.deepEqual(session.work_engine, { id: 'codex', script: 'worker.mjs' });
  assert.equal(session.workspace.path, workspace);
  assert.equal(session.experiment_isolated, true);
  assert.deepEqual(session.mounted_workspaces ?? [], []);
  assert.equal(session.sandbox, 'workspace-write');
  assert.equal(session.task_id, 'new');
  assert.equal(session.goal_revision, 2);
  assert.deepEqual(events.at(-1), ['bind', 's', { goal_revision: 2 }]);
});

test('recovering calls settles interrupted sessions and conversations before purging paused deliveries', t => {
  const { store, platform, record, topics } = fixture(t);
  platform.calls = new Calls({ store, deliver: () => {} });
  platform.calls.finish = (id, status) => store.save(callRecords, { id, status });
  platform.manager = { list: () => [] };
  platform.exec = { recoverInterrupted: record('recover') };
  platform.deliveries.purgePausedDeliveries = record('purge');
  store.save(callRecords, { id: 'open', status: 'prepared', tool: 'open_session' });
  store.save(callRecords, { id: 'upload', status: 'prepared', tool: 'upload_attachment' });
  const control = { state: 'paused', stop_status: 'pending', affected_targets: ['x'] };
  store.save(sessionRecords, { id: 's', status: 'opening', latest_call_id: 'open', control });
  store.save(conversationRecords, { id: 'c', control });
  platform.recoverCalls();
  assert.equal(store.get(callRecords, 'upload').status, 'prepared');
  const session = store.get(sessionRecords, 's');
  assert.equal(session.status, 'not_submitted');
  assert.deepEqual(session.control, { state: 'active', stop_status: 'stopped' });
  assert.deepEqual(store.get(conversationRecords, 'c').control, session.control);
  assert.deepEqual(topics(), ['recover', 'purge']);
});

test('draining skips observations but preserves updater and flush order', async t => {
  const { platform, record, topics, events } = fixture(t);
  platform.selfUpdate = { onTick: record('update') };
  platform.deliveries = { tickTime: record('time'), flush: record('flush') };
  platform.checkUnansweredFallbacks = record('fallbacks');
  platform.tasks.tick = record('tasks');
  platform.nerves.tick = record('nerves');
  platform.attentionScheduler = { tick: record('schedule') };
  await platform.tick();
  assert.deepEqual(topics(), ['update', 'time', 'fallbacks', 'tasks', 'nerves', 'schedule', 'flush']);
  events.length = 0;
  platform.draining = true;
  await platform.tick();
  assert.deepEqual(topics(), ['update', 'flush']);
});
