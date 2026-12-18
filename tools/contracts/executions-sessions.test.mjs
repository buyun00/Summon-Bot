import assert from 'node:assert/strict';
import test from 'node:test';
import { Executions, sessionRecords } from '../../capabilities/platform/executions.mjs';
import { Calls, callRecords } from '../../capabilities/platform/calls.mjs';
import { CognitionStore } from '../../capabilities/platform/cognition-store.mjs';
import { at, lead, memory, room, user, worker } from './platform-fixture.mjs';

const target = { kind: 'session', id: 's' };
const context = { actor: worker, conversation: { kind: 'room', space: room } };
const call = { id: 'call', target, status: 'prepared' };

function fixture(t, session = {}) {
  const base = memory(t);
  const { store, emit, record } = base;
  const members = ['user', 'lead', 'worker'];
  store.save('rooms', { id: 'r', members, lead_bot_id: 'lead' });
  store.save('platform-bots', { id: 'worker', enabled: true });
  const save = (patch = {}) => store.save(sessionRecords, { id: 's', ...patch });
  save({ owner: worker, execution_actor: worker, engine: 'exec', space: worker, origin_room: room,
    status: 'idle', control: { state: 'active', control_version: 1 }, access: 'write',
    goal_revision: 1, latest_call_id: 'call', input_revision: 1, updated_at: at, ...session });
  store.save(callRecords, call);
  const calls = Object.assign(new Calls({ store }), {
    get: id => store.get(callRecords, id),
    reserveExternal: id => { emit('reserve', id); store.save(callRecords, { id, status: 'submitted' }); },
    bind: (id, patch) => { emit('bind', patch); return store.save(callRecords, { id, ...patch }); },
    finish: (id, status, result) => { emit('finish', status); store.save(callRecords, { id, status, result }); return result; },
    fail: record('fail'), recordReceipt: record('receipt'),
    saveReceiptEvent: (_, facts) => { emit('stale', facts); return facts; },
  });
  const platform = {
    store, emit, dataRoot: 'example-in-memory', roomMembers: () => members,
    actorLabel: id => id, canReadRoomHistory: () => true, canReadSpace: () => true, canReadReference: () => true,
    tasks: {}, room: { closeTaskPrompts: record('closed') }, exec: {}, runtime: { pi: {}, wake: record('wake') },
    assertSessionAuthority() {}, assertCanSubmit: record('authorize'), assertRunAllowed: record('run'),
    resourceSource: () => 'local', isActiveSession: s => s.status === 'running',
    deliveries: { roomStopEpoch: () => 0, noteRoomActivity: record('activity') },
    cognitionResolver: { revokeSessionQueryTokens: record('revoke') },
    cognitionStore: Object.assign(new CognitionStore(base), { recordEngineTurnReceipt: record('archive') }),
    deliverResultToHost: record('host'),
  };
  const resources = {
    acquire: (_, source, options) => { emit('acquire', source, options); return { id: 'lease' }; },
    finish: record('release'),
  };
  const x = new Executions({ store, calls, platform, resources });
  x.cleanupSessionResources = record('cleanup');
  return { ...base, x, save, platform, calls };
}

test('room lead can stop subordinate private-space work but cannot submit to it or see private work', t => {
  const { x, save } = fixture(t);
  const leadView = { ...context, actor: lead };
  const record = x.record(target);
  assert.equal(x.permission(target, record, leadView), false);
  assert.equal(x.canRead(target, record, leadView), true);
  assert.equal(x.canStop(target, record, leadView), true);
  assert.equal(x.canStop(target, record, { actor: lead }), false);
  assert.throws(() => x.require(target, leadView), { code: 'execution_not_found' });
  const locked = save({ private_work: true });
  assert.equal(x.canRead(target, locked, leadView), false);
  assert.equal(x.canStop(target, locked, leadView), false);
  assert.equal(x.canStop(target, locked, { actor: user }), true);
});

test('session views drop duplicated output and stale facts cannot wipe pending input', async t => {
  const { x, platform } = fixture(t, { can_continue: true });
  x.saveFacts('s', 'call', { status: 'needs_input', input_revision: 3, pending_input: [{ id: 'p', text: 'choose', choices: [{ id: 'a' }] }] });
  assert.equal(x.saveFacts('s', 'call', { status: 'failed', input_revision: 2 }).status, 'needs_input');
  platform.exec.inspect = async () => ({ output: { text: 'ok', stderr: 'ok', count: 4 }, output_page: { text: 'all ok' } });
  const view = await x.read(target, context);
  assert.deepEqual(view.output, { count: 4 });
  assert.deepEqual(view.pending_requests[0].choices, [{ id: 'a', label: 'a' }]);
  assert.equal(view.pending_requests[0].question, 'choose');
  platform.assertSessionAuthority = () => { throw new Error('unavailable'); };
  assert.equal((await x.read(target, context)).can_submit, false);
  const failed = x.saveFacts('s', 'call', { status: 'failed', safe_to_disconnect: true, exit_code: 7, output: { stderr: 'failed' } });
  assert.equal(failed.last_error.code, 'exit_7');
  assert.deepEqual(failed.pending_input, []);
  assert.equal(x.saveFacts('s', 'call', { status: 'running' }).last_error, null);
});

test('opening a work engine sanitizes caller paths, binds one lease, and preserves tier selection', async t => {
  const { x, platform, topics } = fixture(t, { work_engine: { id: 'mock' }, sandbox: 'restricted', stop_epoch: 0 });
  platform.prepareSession = () => x.record(target);
  platform.models = { engineTiers: () => ({ fast: { model: 'M', effort: 'LOW' } }) };
  let sent;
  platform.exec.open = async options => {
    sent = options.input;
    options.beforeSubmit(); options.beforeSubmit();
    return { status: 'running' };
  };
  const input = { text: 'job', tier: 'FAST', env: {}, materialized_resources: ['unexpected'],
    session_resources_dir: 'unexpected', cognition_query_token: 'unexpected', cognition_snapshot_path: 'unexpected' };
  const result = await x.open({ input }, context, call);
  assert.equal(result.status, 'running');
  assert.equal(result.target.id, 's');
  assert.deepEqual([sent.engine, sent.tier, sent.model, sent.effort], ['mock', 'fast', 'M', 'low']);
  assert.deepEqual(sent.env, {});
  assert.equal(sent.payload.sandbox, 'restricted');
  assert.ok(sent.payload.session_resources_dir.endsWith('s'));
  for (const name of ['env', 'tier', 'materialized_resources', 'cognition_query_token', 'cognition_snapshot_path']) assert.equal(sent.payload[name], undefined);
  assert.equal(input.cognition_snapshot_path, 'unexpected');
  assert.deepEqual(topics(), ['authorize', 'reserve', 'acquire', 'bind', 'authorize', 'bind']);
});

for (const action of ['open', 'continue']) {
  for (const [access, internal, allowed] of [['read', true, true], ['read', false, false], ['write', true, false]]) {
    const label = (internal ? 'internal' : 'ordinary') + ' session with ' + access + ' access';
    test('deep discussion ' + (allowed ? 'can ' : 'cannot ') + action + ' an ' + label, async t => {
      const deep = { actor: worker, conversation: { kind: 'deep_engine', space: room, bot_id: worker.id } };
      const { x, platform, topics } = fixture(t, { access, internal_deep_discuss: internal });
      platform.prepareSession = () => x.record(target);
      platform.exec.open = platform.exec.input = ({ beforeSubmit }) => {
        beforeSubmit();
        return { status: 'running' };
      };
      const result = action === 'open'
        ? x.open({ input: 'review', access, internal_deep_discuss: internal }, deep, call)
        : x.submit({ target, input: 'review', kind: 'next' }, deep, call);
      if (allowed) {
        assert.equal((await result).status, 'running');
        assert.ok(topics().includes('reserve'));
      } else {
        await assert.rejects(result, { code: 'deep_engine_read_only', status: 403 });
        assert.ok(!topics().includes('reserve'));
      }
    });
  }
}

test('Pi opening augments user context and only permits control of descendant sessions', async t => {
  const { x, save, platform, calls } = fixture(t, { engine: 'pi' });
  platform.prepareSession = () => x.record(target);
  platform.cognitionResolver.assembleWorkerPacket = () => ({
    user_originals: [{ message_id: 'msg', text: 'original' }], active_constraints: [{ text: 'condition' }],
    unavailable_refs: [{ kind: 'file', id: 'x', reason: 'missing' }], attachments: { has_more: true, total: 2, items: [] },
  });
  platform.cognitionResolver.writeSessionSnapshotFile = () => ({ path: 'fixture/packet.json' });
  let text;
  platform.runtime.pi.start = async options => { options.beforeSubmit(); text = options.input.text; return { status: 'running' }; };
  await x.open({ input: { text: 'job' } }, context, call);
  assert.match(text, /job[\s\S]*original[\s\S]*condition[\s\S]*file:x\(missing\)/);
  assert.ok(text.includes('fixture/packet.json'));
  assert.equal(calls.get(call.id).pi_writer_pid, process.pid);
  const pi = { ...context, session: { id: 's', engine: 'pi' } };
  assert.throws(() => x.assertPiControlScope(target, pi), { code: 'pi_control_scope_forbidden' });
  save({ id: 'child', origin_execution: target });
  x.assertPiControlScope({ kind: 'session', id: 'child' }, pi);
});

test('stale opening fails before reserving resources and revokes any issued query tokens', async t => {
  const { platform, x, topics } = fixture(t, { stop_epoch: 0 });
  platform.prepareSession = () => x.record(target);
  platform.deliveries.roomStopEpoch = () => 1;
  platform.exec.open = options => options.beforeSubmit();
  await assert.rejects(x.open({ input: 'example' }, context, call), { code: 'stop_epoch_stale' });
  assert.deepEqual(topics(), ['authorize', 'revoke', 'cleanup', 'bind', 'fail']);
  assert.equal(x.record(target).status, 'failed');
});

test('input rechecks goal revision and gate inside the commit, then closes prompts after commit', async t => {
  const { store, x, platform, events, topics } = fixture(t, { task_id: 'g' });
  const gate = { id: 'g', gate: { gate_id: 'a' }, goal_revision: 2 };
  platform.tasks.get = () => gate;
  const args = { target, input: 'work', kind: 'next', release_message_id: 'msg', expected_goal_revision: 1 };
  await assert.rejects(x.submit(args, context, call), { code: 'goal_revision_stale' });
  gate.goal_revision = 1;
  platform.tasks.findLockedGateForRoom = () => gate;
  platform.tasks.prepareNaturalLanguageReleaseAsync = async () => { events.push(['prepare', store.inTransaction]); return { approved: true }; };
  platform.tasks.consumeAndUnlockGateInTx = () => { events.push(['consume', store.inTransaction]); return { approved: true }; };
  platform.exec.input = options => { options.beforeSubmit(); return { status: 'running' }; };
  const result = await x.submit(args, context, call);
  assert.equal(result.status, 'running');
  assert.equal(x.record(target).latest_call_id, call.id);
  assert.ok(!events.find(([name]) => name === 'prepare')[1]);
  assert.ok(events.find(([name]) => name === 'consume')[1]);
  assert.deepEqual(topics().slice(-4), ['closed', 'room', 'execution', 'bind']);
});

test('a mid-flight revision change rejects before submission and rolls back the attempted write', async t => {
  const { platform, x, topics } = fixture(t, { task_id: 'g', latest_call_id: 'old' });
  let revision = 1;
  platform.tasks.get = () => ({ goal_revision: revision });
  platform.exec.input = options => { revision++; options.beforeSubmit(); };
  await assert.rejects(x.submit({ target, input: 'work', kind: 'next' }, context, call), { code: 'goal_revision_stale' });
  assert.equal(x.record(target).latest_call_id, 'old');
  assert.ok(!topics().includes('reserve'));
});

test('an active write for the same bot, task, engine and project is returned once and the duplicate call settles', async t => {
  const { x, platform, calls, topics } = fixture(t, {
    status: 'running', work_engine: { id: 'codex' }, task_id: 'g', work_summary: 'Build index',
    workspace_ref: { kind: 'workspace', id: 'project' }, workspace: { path: '/projects/a' },
  });
  const request = { engine: 'codex', workspace: 'project', access: 'write', task_id: 'g', work_summary: 'Build index', input: 'build' };
  const result = await x.open(request, context, call);
  assert.deepEqual(result.target, target);
  assert.equal(result.deduplicated, true);
  assert.equal(result.already_running, true);
  assert.equal(calls.get(call.id).status, 'completed');
  assert.deepEqual(calls.get(call.id).result.target, target);
  assert.deepEqual(topics(), ['bind', 'finish']);

  const fresh = new Error('requires session preparation');
  platform.prepareSession = () => { throw fresh; };
  for (const change of [{ task_id: 'g2' }, { workspace: 'second' }, { engine: 'pi' }, { access: 'read' }]) {
    await assert.rejects(x.open({ ...request, ...change }, context, { id: 'new' }), error => error === fresh);
  }
  assert.deepEqual(topics(), ['bind', 'finish']);
});

for (const inputStatus of ['queued_for_next_turn', 'unconfirmed', 'delivered']) {
  test('a revised goal reaches the worker but only confirmed input advances delivery: ' + inputStatus, async t => {
    const { x, platform } = fixture(t, { task_id: 'g', delivered_goal_revision: 1 });
    platform.tasks.get = () => ({ id: 'g', goal_revision: 2, title: 'Revised draft' });
    platform.cognitionResolver.assembleWorkerPacket = () => ({ active_constraints: [{ text: 'Outline only' }] });
    platform.cognitionResolver.writeSessionSnapshotFile = () => null;
    platform.exec.input = ({ input, beforeSubmit }) => {
      beforeSubmit();
      assert.equal(x.record(target).delivered_goal_revision, 1);
      assert.match(input, /g1 -> g2[\s\S]+Revised draft[\s\S]+Outline only/);
      return { status: 'running', input_status: inputStatus };
    };
    await x.submit({ target, input: 'continue', kind: 'next', expected_goal_revision: 2 }, context, call);
    assert.equal(x.record(target).goal_revision, 2);
    assert.equal(x.record(target).delivered_goal_revision, inputStatus === 'delivered' ? 2 : 1);
  });
}

test('terminal receipts archive, revoke and fence stale calls without reviving stopped work', t => {
  const { x, store, platform, topics } = fixture(t, { status: 'running', stop_epoch: 2 });
  store.save(callRecords, { id: 'call', status: 'submitted', lease_id: 'lease', stop_epoch: 2 });
  platform.deliveries.roomStopEpoch = () => 3;
  const facts = { status: 'completed', position: 1 };
  assert.throws(() => x.receipt('other', 'call', facts), { code: 'call_target_conflict' });
  const event = x.receipt('s', 'call', facts);
  assert.equal(event.stale_stop_epoch, true);
  assert.equal(x.record(target).status, 'stopped');
  assert.deepEqual(topics(), ['archive', 'revoke', 'cleanup', 'stale', 'release']);
  assert.equal(store.get(callRecords, call.id).status, 'stopped');
});

test('stop settles live sessions and releases the old lease even if the runner failed and receipts are suppressed', async t => {
  const { x, platform, store, calls, topics } = fixture(t, { status: 'running' });
  store.save(callRecords, { id: 'call', status: 'submitted', lease_id: 'lease' });
  platform.exec.stop = () => { throw new Error('gone'); };
  const result = await x.stop({ target }, context, { id: 'stop' }, { suppressReceipt: true, suppressWake: true });
  assert.equal(result.targets[0].control.stop_status, 'stopped');
  assert.equal(x.record(target).status, 'stopped');
  assert.equal(calls.get('call').status, 'stopped');
  assert.ok(topics().includes('release'));
  assert.deepEqual(topics().slice(-5), ['execution', 'room', 'revoke', 'cleanup', 'finish']);
});
