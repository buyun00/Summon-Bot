import assert from 'node:assert/strict';
import test from 'node:test';
import { BotRuntime } from '../../bot/src/runtime/bot.mjs';

const noop = () => {};
function fixture() {
  const log = [];
  const bot = { id: 'b', enabled: true, control: { control_version: 2 } };
  const run = { id: 'r', binding: { model: { connection_id: 'model' } }, injected_event_ids: ['first'] };
  const conversation = { id: 'c', kind: 'direct', control: { state: 'active', control_version: 3 } };
  const platform = {
    store: { db: { prepare: noop } }, executions: { record: () => conversation },
    getBot: () => bot, canUseModel: () => true, deliveries: { recordWakeupOutcome: id => log.push('fail:' + id) },
  };
  const runtime = new BotRuntime({
    dataRoot: '.', platform, model: {}, clean: Object.assign(x => x, { error: x => x }),
    emit: name => log.push(name),
  });
  const inbox = {
    botId: 'b', run: () => run, event: id => ({ id, author: { kind: 'user', id } }),
    pending: () => [], transcript: () => [], complete: () => log.push('complete'),
    store: { transaction: fn => fn() }, hasOpenWaits: () => false, attachReturnWaits: noop,
    putRun(patch) { Object.assign(run, patch); log.push(patch.state); },
    cleanupTerminalRun: () => log.push('cleanup'),
  };
  const { launcher } = runtime.scheduler.dispatcher;
  launcher.factory.authorizationView = () => ({ view_revision: 'v' });
  runtime.workers.engine = { execute: async () => ({ text: 'ok', eventIds: ['first'] }) };
  runtime.recovery.recoverCalls = async () => log.push('recover');
  runtime.ledger.consumeDeliveries = (_, ids) => log.push('consume:' + ids);
  runtime.receipts.stageInputs = (_, __, id, state) => log.push('stage:' + state);
  runtime.receipts.flushInputs = () => log.push('flush');
  runtime.presence.clearLiveActivity = () => log.push('clear');
  const launch = () => {
    launcher.launch(inbox, conversation, run, bot);
    return runtime.jobs.starting.get(conversation.id);
  };
  const newJob = () => launcher.factory.job(inbox, conversation, run, bot, run.binding, new AbortController());
  return { runtime, conversation, bot, platform, run, inbox, log, launch, newJob };
}

test('job switches to current-cycle inputs and revalidates Bot and conversation controls', () => {
  const { newJob, bot, platform, conversation } = fixture();
  const job = newJob();
  job.check();
  assert.equal(job.context().submitted_by.id, 'first');
  job.currentCycleEventIds = ['second'];
  assert.deepEqual(job.context().origin.event_ids, ['second']);
  assert.equal(job.context().submitted_by.id, 'second');
  bot.enabled = false;
  assert.throws(job.check, { code: 'bot_paused' });
  bot.enabled = true;
  platform.canUseModel = () => false;
  assert.throws(job.check, { code: 'connection_forbidden' });
  conversation.control = { state: 'paused', control_version: 4 };
  assert.throws(job.check, { code: 'execution_paused' });
});

test('room jobs acknowledge injected events and carry the activity cursor', () => {
  const { newJob, conversation, platform, log } = fixture();
  Object.assign(conversation, { kind: 'room', space: { kind: 'room', id: 'room' } });
  platform.room = { ackMessage: (...args) => log.push(args) };
  platform.currentRoomActivitySeq = () => 5;
  const job = newJob();
  assert.deepEqual(log, [['room', 'first', 'b', '收到']]);
  assert.equal(job.context().origin.seen_room_activity_seq, 5);
  assert.equal(job.lastPreemptedSeq, 5);
});

for (const waiting of [false, true]) test('launch settles and flushes before cleanup, waiting=' + waiting, async () => {
  const { runtime, launch, inbox, log } = fixture();
  inbox.hasOpenWaits = () => waiting;
  const state = waiting ? 'waiting' : 'completed';
  await launch();
  assert.deepEqual(log, ['running', 'engine.started', 'recover', 'complete', state, 'stage:' + state,
    'flush', 'consume:first', ...(waiting ? [] : ['cleanup']), 'engine.finished', 'clear']);
  assert.equal(runtime.active.size + runtime.jobs.starting.size, 0);
});

for (const [code, key] of [['model_transport_interrupted', 'transport_retry'], ['access_changed', 'transient_retry']]) {
  test('retryable ' + code + ' records its position without a failure receipt', async () => {
    const { launch, runtime, run, log } = fixture();
    runtime.engine.execute = () => { throw Object.assign(Error(code), { code }); };
    await launch();
    assert.equal(run.state, 'retry');
    assert.equal(run[key].attempts, 1);
    assert.ok(Date.parse(run.retry_at) > 0);
    assert.deepEqual(log.slice(3), ['retry', 'engine.interrupted', 'clear']);
  });
}

test('a permanent failure reports only distinct unprocessed events', async () => {
  const { launch, runtime, run, log, inbox } = fixture();
  run.processed_event_ids = ['first'];
  runtime.engine.execute = job => {
    job.currentCycleEventIds = ['first', 'next'];
    inbox.pending = () => [{ run_id: 'r', event_id: 'next' }, { run_id: 'other', event_id: 'outside' }];
    throw Error('failed');
  };
  await launch();
  assert.equal(run.state, 'suspended');
  assert.deepEqual(log.slice(3), ['suspended', 'fail:next', 'stage:unknown', 'flush', 'engine.interrupted', 'clear']);
});

test('an explicit interruption settles the job and suppresses pending receipts when requested', async () => {
  const { launch, runtime, run, inbox, log } = fixture();
  inbox.list = () => [{ id: 'i', status: 'pending' }];
  inbox.store.putRecord = (_, item) => log.push([item.id, item.status, item.receipt_pending]);
  runtime.engine.execute = async job => {
    job.controller.abort({ code: 'execution_interrupted', suppressReceipt: true });
    job.check();
  };
  await launch();
  assert.equal(run.state, 'stopped');
  assert.deepEqual(log.slice(3), ['stopped', 'cleanup', ['i', 'stopped', 'saved'], 'engine.interrupted', 'clear']);
});

test('draining between launch and microtask skips work while reporting existing writers', async () => {
  const { launch, runtime, log } = fixture();
  const starting = launch();
  runtime.directory.opening.set('b', {});
  runtime.scheduler.pumping = true;
  runtime.beginDrain();
  await starting;
  assert.deepEqual(log, []);
  assert.equal(runtime.jobs.starting.size, 0);
  assert.deepEqual(runtime.drainStatus().active.map(a => a.status), ['writing', 'opening']);
});

test('routine scheduling keeps retry backoff, explicit model recovery requires the correct scope', () => {
  const { runtime, inbox, bot, run, conversation } = fixture();
  Object.assign(run, { state: 'retry', retry_at: 'later', error: { code: 'connection_unavailable' } });
  inbox.runsInStates = () => [run];
  inbox.hasOpenWaits = () => true;
  conversation.binding = run.binding;
  runtime.recovery.resumeAuthorizedRuns(inbox, conversation, bot);
  runtime.recovery.resumeAuthorizedRuns(inbox, conversation, bot, { kind: 'model', id: 'another' });
  assert.equal(run.retry_at, 'later');
  assert.equal(run.binding, conversation.binding);
  runtime.recovery.resumeAuthorizedRuns(inbox, conversation, bot, { kind: 'model', id: 'model' });
  assert.equal(run.state, 'pending');
  assert.equal(run.retry_at, null);
  assert.equal(run.binding, null);
  assert.equal(run.transport_retry, null);
  assert.equal(conversation.binding.model.connection_id, 'model');
});

test('call recovery separates unsubmitted work from persisted calls and keeps only waits for this run', async () => {
  const { runtime, inbox, log } = fixture();
  delete runtime.recovery.recoverCalls;
  inbox.calls = () => [{ id: 'a', state: 'prepared' }, { id: 'b', state: 'submitting' }];
  inbox.wait = () => null;
  runtime.recovery.readFor = (_, ref) => ref.id === 'a' ? null : {
    status: 'prepared', wait_refs: [{ run_id: 'other', id: 'wrong' }, { run_id: 'r', id: 'right', status: 'inline' }],
  };
  inbox.store.putRecord = (_, item) => log.push([item.id, item.state ?? item.status]);
  await runtime.recovery.recoverCalls({ inbox, runId: 'r' });
  assert.deepEqual(log, [['a', 'not_submitted'], ['b', 'unknown'], ['right', 'inline']]);
});

test('explicit retry targets the latest suspended run and clears both retry counters', () => {
  const { runtime, inbox, run, conversation, log } = fixture();
  runtime.inspection.locate = () => ({ inbox, conversation });
  runtime.wake = () => log.push('wake');
  run.state = 'suspended';
  inbox.runs = () => [run, { id: 'new', state: 'running' }];
  assert.equal(runtime.retrySuspended('c', 'new'), null);
  assert.deepEqual(runtime.retrySuspended('c'), { conversation_id: 'c', run_id: 'r', bot_id: 'b', state: 'pending' });
  assert.deepEqual([run.transport_retry, run.transient_retry], [null, null]);
  assert.deepEqual(log, ['pending', 'wake']);
});

test('stopping a waiting conversation stages a terminal receipt and flushes once', async () => {
  const { runtime, inbox, run, conversation, log } = fixture();
  runtime.inspection.locate = () => ({ inbox, conversation });
  runtime.controls.syncConversationControl = () => log.push('sync');
  run.state = 'waiting';
  inbox.runs = () => [run];
  assert.deepEqual(await runtime.stopConversation('c'), { status: 'stopped' });
  assert.deepEqual(log, ['sync', 'stopped', 'stage:stopped', 'flush']);
});
