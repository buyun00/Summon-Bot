import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { BotRuntime } from '../../bot/src/runtime/bot.mjs';
import { recordKey, runtimeRecords as R } from '../../bot/src/storage/runtime-records.mjs';

function fixture() {
  const log = [];
  const room = { kind: 'room', id: 'room' };
  const bot = { id: 'b', name: 'B', enabled: true };
  const control = { state: 'active', control_version: 4 };
  const conversation = { id: 'c', kind: 'room', space: room, input_revision: 1, control };
  const run = { id: 'r', state: 'completed', conversation_id: 'c', injected_event_ids: [], route_ids: [] };
  const records = new Map();
  const platform = {
    store: {
      db: { prepare: () => ({ get: () => ({ local: 1, external: 0 }) }) },
      get: type => type === 'rooms' ? { members: ['user', bot.id] } : bot,
    },
    executions: { record: () => ({ control }), liveSessions: () => [] },
    room: { rooms: () => [], lastSavedMessage: new Map() },
    getBot: () => bot,
    canReadEvent: () => true,
    consumeDelivery: (...args) => log.push(['consume', ...args]),
  };
  const runtime = new BotRuntime({
    dataRoot: '.', model: {}, platform, emit: (...args) => log.push(args),
    clean: Object.assign(x => x, { error: x => x }),
  });
  runtime.wake = () => log.push('wake');
  const store = {
    transaction(op) { log.push('begin'); const value = op(); log.push('commit'); return value; },
    getRecord: (kind, id) => records.get(recordKey(kind, id)),
    putRecord(kind, item) {
      log.push(['put', kind, item.id]);
      records.set(recordKey(kind, item.id), item);
      return item;
    },
    countTranscriptForRuns: () => 0, getTranscriptSlice: () => [],
  };
  const inbox = {
    botId: 'b', store,
    conversation: id => id === 'c' ? conversation : null,
    runs: () => [run], latestRun: () => run, run: () => run,
    runsInStates: statuses => statuses.includes(run.state) ? [run] : [],
    list: () => [], pending: () => [], hasOpenWaits: () => false,
    putConversation(patch) { log.push(['conversation', patch.id]); return Object.assign(conversation, patch); },
    putRun(patch) { log.push(['run', patch.id]); return Object.assign(run, patch); },
    route(id) { log.push('route'); return { id }; },
    associate(id) { log.push(['associate', id]); return run; },
    createRun() { log.push('create'); return run; },
  };
  runtime.inboxes.set('b', inbox);
  return { runtime, platform, bot, inbox, run, conversation, control, log, room };
}

test('an incoming delivery checks protected access, then signals before consuming scheduled receipts', async () => {
  const { runtime, platform, inbox, log } = fixture();
  const delivery = { id: 'd', bot_id: 'b', event: { type: 'work.tool', id: 'event' } };
  const receipt = { accepted: true, delivery_id: 'd', event_id: 'event', processed: true, revision: 2, waits: [] };
  inbox.receive = () => { log.push('receive'); return receipt; };
  inbox.list = () => [delivery];
  inbox.receipt = () => receipt;
  inbox.pruneSettledDelivery = (...args) => log.push(['prune', ...args]);
  platform.canReadEvent = () => false;
  assert.deepEqual(await runtime.receive(delivery), { accepted: false, retryable: false, code: 'access_revoked' });
  assert.deepEqual(log, []);
  platform.canReadEvent = (event, ctx) => event === delivery.event && ctx.actor.id === 'b';
  assert.strictEqual(await runtime.receive(delivery), receipt);
  assert.strictEqual(await runtime.inboxReceipt('b', 'd'), receipt);
  assert.deepEqual(log, ['receive', 'wake']);
  await tick();
  assert.deepEqual(log.slice(2), [
    ['consume', 'b', 'd', { revision: 2, processed: true, waits: [], result_access: undefined }],
    ['prune', 'd', 'event'],
  ]);
});

test('receipt ownership survives missing inbox checks and unknown deliveries only at a sufficient revision', () => {
  const { runtime, inbox, run } = fixture();
  const wait = { id: 'w', run_id: run.id, bot_id: 'b', latest_event_id: 'e' };
  const delivery = { id: 'd', status: 'unknown', revision: 2 };
  const keep = checked => runtime.retainReturnWait(wait, delivery, checked);
  inbox.store.getRecord = () => ({ state: 'received', revision: 1 });
  assert.equal(keep(false), false);
  inbox.store.getRecord = () => ({ state: 'received', revision: 2 });
  assert.equal(keep(false), true);
  assert.equal(keep(true), false);
  run.state = 'suspended';
  inbox.wait = () => ({ status: 'unknown', latest_event_id: 'older' });
  assert.equal(keep(true), true);
  inbox.wait = () => ({ status: 'inline' });
  assert.equal(keep(true), false);
  inbox.wait = () => { throw new Error('temporarily unavailable'); };
  assert.equal(keep(true), true);
  runtime.inboxes.delete('b');
  assert.equal(keep(false), true);
  assert.equal(keep(true), false);
});

test('delivery details preserve route order, remove duplicate run ids and include diagnostics', () => {
  const { runtime, inbox } = fixture();
  inbox.list = () => [{ run_id: 'a' }, { run_id: 'b' }, { run_id: 'a' }];
  inbox.store.db = { prepare: () => ({ all: () => [{ run_id: 'b' }, { run_id: 'c' }, { run_id: 'gone' }] }) };
  inbox.run = id => id === 'gone' ? null : { state: 'pending', start_count: 0 };
  inbox.store.getRecord = () => ({ fast_read_diagnostic: 'pending' });
  assert.deepEqual(runtime.deliveryRuns('b', 'e'), ['a', 'b', 'c'].map(run_id =>
    ({ run_id, state: 'pending', starts: 0, first_started_at: null })));
  assert.deepEqual(runtime.roomDeliveryDetails('b', 'e'), { fast_read_diagnostic: 'pending' });
  assert.deepEqual(runtime.deliveryRuns('other', 'e'), []);
  assert.deepEqual(runtime.roomDeliveryDetails('other', 'e'), {});
});

test('control changes update active run versions together and leave paused or terminal runs untouched', () => {
  const { runtime, inbox, platform, run, log } = fixture();
  run.state = 'waiting';
  inbox.runs = () => [run, { id: 'terminal', state: 'failed' }, { id: 'current', state: 'running', control_version: 6 }];
  const update = () => runtime.controlChanged({ bot_id: 'b', id: 'c' });
  update();
  assert.deepEqual(log, []);
  platform.executions.record = () => ({ control: { state: 'paused', control_version: 5 } });
  update();
  assert.deepEqual(log.splice(0), ['begin', ['conversation', 'c'], 'commit']);
  platform.executions.record = () => ({ control: { state: 'active', control_version: 6 } });
  update();
  assert.deepEqual(log, ['begin', ['conversation', 'c'], ['run', 'r'], 'commit']);
  assert.equal(run.control_version, 6);
});

test('conversation input rechecks the active job after approval and aborts before opening a transaction', async () => {
  const { runtime, conversation, log } = fixture();
  const beforeSubmit = async () => { runtime.active.set('c', { accepting: true }); };
  await assert.rejects(runtime.submitConversation({
    conversation, call: { id: 'call' }, kind: 'next', input: 'next', beforeSubmit,
  }), { code: 'execution_busy', status: 409, beforeSubmit: true });
  await assert.rejects(runtime.submitConversation({ conversation, kind: 'reply' }), { code: 'unsupported', status: 409 });
  assert.deepEqual(log, []);
});

test('Pi and direct submissions resume the appropriate waiting run and persist events before wakeup', async () => {
  for (const forSession of [false, true]) {
    const { runtime, conversation, run, log } = fixture();
    const session = { id: 's', conversation_id: 'c', execution_actor: { id: 'b' } };
    if (forSession) Object.assign(conversation, { kind: 'pi', session_id: 's' });
    run.state = 'waiting';
    const options = { session, conversation, call: { id: 'call' }, kind: 'next', input: 'next', beforeSubmit: () => log.push('before') };
    const outcome = await (forSession ? runtime.pi.submit(options) : runtime.submitConversation(options));
    assert.deepEqual(outcome, {
      status: 'submitted', input_revision: 2, native: { conversation_id: 'c', run_id: 'r' }, can_steer: true, can_continue: false,
    });
    assert.deepEqual(log, [
      'before', 'begin', ['conversation', 'c'], ['put', R.event, recordKey('pi.input', 'call')],
      'route', ['associate', 'r'], ['put', R.input, 'call'], ['run', 'r'], 'commit', 'wake',
    ]);
  }
});

test('Pi starts deduplicate submitted calls and reject new work during drain', async () => {
  const { runtime, conversation, log } = fixture();
  const session = { id: 's', conversation_id: 'c', execution_actor: { id: 'b' } };
  Object.assign(conversation, { kind: 'pi', session_id: 's' });
  const options = { session, call: { id: 'open' }, input: 'test', beforeSubmit: () => log.push('before') };
  assert.equal((await runtime.pi.start(options)).status, 'submitted');
  assert.equal((await runtime.pi.start(options)).status, 'idle');
  assert.equal(log.filter(item => item === 'before').length, 1);
  runtime.setDraining(true);
  await assert.rejects(runtime.pi.start(options), { code: 'updating', status: 503 });
});

test('inspection prefers live jobs, preserves suspended forks and validates exact transcript cursors', () => {
  const { runtime, inbox, run } = fixture();
  const stuck = { id: 'old', state: 'suspended', route_ids: ['pending'], updated_at: '1', error: { message: 'retry' } };
  Object.assign(run, { result: { text: '  final  ' }, updated_at: '2' });
  inbox.runs = () => [stuck, run];
  inbox.runsInStates = states => states.includes('suspended') ? [stuck] : [];
  inbox.store.getRecord = () => ({ state: 'pending' });
  inbox.store.countTranscriptForRuns = () => 2;
  inbox.store.getTranscriptSlice = (id, seq, n) => seq === 0 ? [{ seq, message: id }].slice(0, n) : [];
  assert.deepEqual(runtime.conversationSummary('c'), { status: 'suspended', last_error: { code: 'runtime_error', message: 'retry' } });
  const first = runtime.inspectConversation('c', { limit: 1 });
  assert.deepEqual(first.messages.map(entry => entry.run_id), ['old']);
  assert.equal(first.next_cursor, recordKey('old', 0));
  assert.deepEqual(runtime.inspectConversation('c', { cursor: first.next_cursor }).messages.map(entry => entry.run_id), ['r']);
  assert.throws(() => runtime.inspectConversation('c', { cursor: recordKey('old', 1) }), { code: 'cursor_expired' });
  assert.throws(() => runtime.inspectConversation('c', { cursor: 'fragment:bad' }), { code: 'cursor_expired' });
  runtime.active.set('c', { runId: 'r', accepting: true });
  assert.equal(runtime.conversationSummary('c').status, 'running');
  assert.equal(runtime.inspectConversation('c', { sessionInput: true, modelPage: true }).output, 'final');
  assert.deepEqual(runtime.inspectConversation('absent'), { status: 'unknown', can_steer: false, can_continue: false });
});

test('room activities prioritize requests for input and omit revoked sessions', () => {
  const { runtime, inbox, room, conversation, bot, run } = fixture();
  runtime.active.set('c', { runId: run.id, inbox, conversation, startedAt: '0' });
  const sessions = [
    { id: 's', engine: 'pi', origin_room: room, execution_actor: bot, control: { state: 'active' }, status: 'needs_input',
      pending_input: [{ question: 'approve?' }], created_at: '1' },
    { id: 'other', authority_revoked: true, status: 'running', origin_room: room, bot_id: 'other', control: { state: 'active' } },
  ];
  const activity = runtime.roomActivities('room', sessions);
  assert.deepEqual(activity.map(item => [item.bot_id, item.phase, item.execution_ref.id]), [['b', 'waiting_input', 's']]);
  assert.match(activity[0].text, /approve/);
  assert.equal(runtime.botActivityState(bot, []), 'working');
  assert.deepEqual(runtime.activeRuns(), [{ run_id: 'r', bot_id: 'b', conversation_id: 'c' }]);
  runtime.active.clear();
  inbox.list = () => [{ run_id: run.id, state: 'pending' }];
  run.state = 'suspended';
  assert.deepEqual(runtime.messageActivity('room', 'm'), { inFlight: false, suspended: true });
});

test('enabling a bot cancels ordinary pending routes, advances room reads and consumes only after commit', async () => {
  const { runtime, inbox, platform, room, log } = fixture();
  inbox.pending = () => [
    { id: 'route', event_id: 'message', event: { type: 'message' } },
    { id: 'receipt', event_id: 'receipt', event: { type: 'call.receipt' } },
    { id: 'wait', wait_id: 'wait', event: { type: 'message' } },
  ];
  inbox.list = (kind, key, id) => { log.push(['list', kind, id]); return []; };
  platform.room.rooms = () => [room];
  platform.room.lastSavedMessage.set(room.id, { id: 'm', sequence: 8 });
  await runtime.alignBotOnEnable('b');
  assert.deepEqual(log, ['begin', ['put', R.route, 'route'], ['put', R.fastRead, 'room'], 'commit', ['list', R.delivery, 'message']]);
});

test('drain flushes pending receipts in order, reporting failed writes for the next tick', () => {
  const { runtime, inbox, platform, log } = fixture();
  const item = { id: 'i', run_id: 'r', conversation_id: 'c', receipt_pending: 'pending', receipt: { status: 'waiting' },
    queued_receipts: [{ status: 'completed' }] };
  inbox.store.putRecord(R.input, item);
  inbox.list = () => [inbox.store.getRecord(R.input, item.id)].filter(row => row.receipt_pending === 'pending');
  const states = [];
  platform.recordReceipt = (_, receipt) => {
    states.push(receipt.status);
    if (states.length === 1) throw new Error('transient');
  };
  assert.deepEqual(runtime.drainStatus(), { active: [{ id: 'i', kind: 'call_receipt', status: 'pending' }] });
  assert.equal(log.at(-1)[0], 'engine.receipt_pending');
  assert.deepEqual(runtime.drainStatus(), { active: [] });
  assert.deepEqual(states, ['waiting', 'waiting', 'completed']);
});

test('close waits for jobs, reclaims pages and rejects subsequent deliveries without touching storage', async () => {
  const { runtime, inbox, log } = fixture();
  const controller = new AbortController();
  controller.signal.addEventListener('abort', () => log.push(controller.signal.reason.code));
  runtime.active.set('c', { controller });
  inbox.store.reclaimFreePages = pages => log.push(['reclaim', pages]);
  inbox.store.close = () => log.push('closed');
  await runtime.close();
  assert.deepEqual(log, ['runtime_closed', ['reclaim', 256], 'closed']);
  assert.deepEqual(await runtime.receive({}), { accepted: false, retryable: true, code: 'runtime_closed' });
});
