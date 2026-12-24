import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { runtimeRecords as R } from '../../bot/src/storage/runtime-records.mjs';

// Node's isolated test child can use native paths for coverage. A shared process
// needs a separate module graph so the test doubles cannot affect other suites.
const tag = process.env.NODE_TEST_CONTEXT === 'child-v8' ? '' : '?in-memory-runtime';
const root = new URL('../../bot/src/runtime/', import.meta.url).href;
const replacements = new Map([
  ['node:fs/promises', 'export const stat = async () => {}, mkdir = async () => {}, rm = async () => {};'],
  ['installation-state.mjs', 'export const assertInstallationWritable = async () => {}, readInstallationState = async () => null;'],
  ['service-lock.mjs', 'export const inspectServiceLock = async () => ({ pid: process.pid });'],
  ['folders.mjs', 'export const botStateDbPath = (_, id) => id, readBotInstructions = () => "instructions", protectedRuntimeDirs = () => [];'],
  ['../storage/store.mjs', `export class BotStore {
    constructor(file) { this.file = file; this.log = []; }
    transaction(fn) { this.log.push('start'); const result = fn(); this.log.push('end'); return result; }
    listRecords() { return []; }
    getRecord() { return null; }
    reclaimFreePages(n) { this.log.push(n); }
    close() { this.log.push('close'); }
  }`],
  ['inbox.mjs', `export class Inbox {
    constructor(store, botId, options) {
      Object.assign(this, { store, botId, options });
      this.changes = { get: () => ({ local: 0, external: 0 }) };
    }
    receipt(id) { return { id, botId: this.botId }; }
    list() { return []; }
    pending() { return []; }
    schedulableConversations() { return []; }
    event() { return null; }
    conversation() { return null; }
  }`],
  ['usage.mjs', `export class UsageLedger {
    log = [];
    recoverBot(botId) { this.log.push(botId); if (botId === 'missing-usage') throw new Error('unavailable'); }
    reclaimFreePages(n) { this.log.push(n); }
    close() { this.log.push('close'); }
  }`],
  ['engine.mjs', 'export class BotEngine { constructor(options) { this.options = options; } stop() {} }'],
  ['fast-read.mjs', 'FastReadRuntime'],
  ['pulse-glance.mjs', 'PulseGlanceRuntime'],
  ['reflection-runtime.mjs', 'ReflectionRuntime'],
  ['task-observer.mjs', 'TaskObserver'],
  ['room-dreamer.mjs', 'RoomDreamer'],
  ['tension-supervisor.mjs', 'TensionSupervisorRuntime'],
  ['quota-advisor.mjs', 'QuotaAdvisor'],
]);

function substitute(name) {
  const source = replacements.get(name);
  if (!/^[A-Za-z]+$/.test(source)) return source;
  return `export class ${source} {
    constructor(services) { this.services = services; }
    disambiguateGateRelease(options) { return options; }
    stopBot() {}
    stopRoom() {}
    drainActive() { return []; }
    activeList() { return []; }
    close() { this.services.platform.closed.push(this.constructor.name); }
  }`;
}

async function isolatedRuntime() {
  const installed = new Set();
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (!context.parentURL?.startsWith(root) || !context.parentURL.endsWith(tag)) return next(specifier, context);
      const name = replacements.has(specifier) ? specifier : specifier.split('/').at(-1);
      if (replacements.has(name)) {
        installed.add(name);
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(substitute(name)) };
      }
      const resolution = next(specifier, context);
      if (resolution.url.startsWith(root)) return { ...resolution, url: resolution.url + tag };
      return resolution;
    },
  });
  try {
    const module = await import(root + 'bot.mjs' + tag);
    for (const name of replacements.keys()) {
      assert.ok(installed.has(name), 'Missing in-memory substitute for ' + name);
    }
    return module.BotRuntime;
  } finally {
    hooks.deregister();
  }
}

const BotRuntime = await isolatedRuntime();
function fixture() {
  const log = [];
  const bots = [{ id: 'other', enabled: true }, { id: 'lead', enabled: true, built_in_role: { id: 'group-lead' } }];
  const platform = {
    closed: [],
    manager: { list: () => bots },
    store: {
      db: { prepare: () => ({ get: () => ({ local: 0, external: 0 }) }) },
      get: (kind, id) => kind === 'platform-bots' ? bots.find(bot => bot.id === id) : null,
    },
    deliveries: { receivedByBot: { all(id) { log.push('reconcile:' + id); return []; } } },
    executions: {
      pendingPiSubmissions: () => [{ call_id: 'pi', bot_id: 'lead' }],
      reconcilePiSubmission(item, result) { log.push(item.call_id + ':' + result); return true; },
      record: () => null,
      registerConversation: () => ({ control: { state: 'active' } }),
    },
    room: { replyBy: () => null },
    canReadSpace: () => true,
  };
  const runtime = new BotRuntime({
    dataRoot: '.', platform, model: {}, clean: Object.assign(x => x, { error: x => x }),
    emit: name => log.push(name),
  });
  return { log, bots, platform, runtime };
}

test('startup restores pending calls, self-hosted callbacks and worker shutdown order', async t => {
  const { runtime, log, platform, bots } = fixture();
  bots.push({ id: 'missing-usage' });
  t.after(async () => { if (!runtime.closed) await runtime.close(); });
  runtime.wake = () => log.push('wake');
  assert.strictEqual(await runtime.initialize(), runtime);
  assert.equal(runtime.roomDreamer.services.platform, platform);
  assert.deepEqual(log, ['engine.usage_unavailable', 'pi:not_submitted', 'wake']);
  assert.equal(runtime.usageRecoveryFailed, true);
  assert.deepEqual(runtime.usage.log, ['other', 'lead', 'missing-usage']);
  const decide = runtime.disambiguateGateRelease;
  assert.deepEqual(decide({ id: 1 }), { id: 1 });
  const { reportUsageError } = runtime.engine.options;
  reportUsageError();
  assert.equal(runtime.usageIncomplete, true);
  const led = runtime.inboxes.get('lead');
  assert.deepEqual(led.store.log, ['start', 'end']);
  await runtime.close();
  assert.deepEqual(led.store.log, ['start', 'end', 256, 'close']);
  assert.deepEqual(platform.closed, ['FastReadRuntime', 'PulseGlanceRuntime', 'ReflectionRuntime', 'TaskObserver', 'RoomDreamer', 'TensionSupervisorRuntime', 'QuotaAdvisor']);
  assert.deepEqual(runtime.usage.log.slice(-2), [256, 'close']);
});

test('concurrent lookups share an opening and the scheduler respects inbox order without prioritizing the lead', async t => {
  const { runtime, log } = fixture();
  t.after(() => runtime.close());
  await runtime.initialize();
  const lookups = [runtime.inboxReceipt('other2', 'a'), runtime.inboxReceipt('other2', 'b')];
  assert.equal(runtime.drainStatus().active.some(item => item.id === 'other2' && item.status === 'opening'), true);
  assert.deepEqual(await Promise.all(lookups), [{ id: 'a', botId: 'other2' }, { id: 'b', botId: 'other2' }]);
  assert.equal(runtime.usage.log.filter(id => id === 'other2').length, 1);
  await assert.rejects(runtime.inboxReceipt('../bad', 'c'), { code: 'invalid_identity' });
  log.length = 0;
  runtime.wake();
  runtime.wake();
  await tick();
  assert.deepEqual(log, ['reconcile:other', 'reconcile:lead', 'reconcile:other2']);
  runtime.wake();
  await tick();
  assert.equal(log.length, 3);
  runtime.inboxes.get('other').changes.get = () => ({ local: 1, external: 0 });
  runtime.wake();
  await tick();
  assert.deepEqual(log.slice(3), ['reconcile:other']);
});

function setupRoutes(inbox, log, routes) {
  const room = { kind: 'room', id: 'room' };
  const conversation = { id: 'c', kind: 'room', space: room, control: { state: 'active' } };
  const events = routes.map(([id, type, author]) => ({ id, type, author: { kind: author }, space: room }));
  const pending = events.map(event => ({ id: event.id, event_id: event.id, event, state: 'pending' }));
  inbox.pending = () => pending;
  inbox.event = id => events.find(item => item.id === id);
  inbox.list = kind => kind === R.conversation ? [conversation] : [];
  inbox.createRun = (conv, rows) => log.push([conv.id, ...rows.map(row => row.id)]);
  inbox.runsInStates = () => [];
  inbox.settleWait = () => {};
  inbox.store.putRecord = (_, item) => log.push([item.id, item.state]);
  return { conversation, pending };
}

test('dispatch classifies pulse and fast read before ranking room work and preserving tie order', async t => {
  const { runtime, platform, log } = fixture();
  t.after(() => runtime.close());
  await runtime.initialize();
  const inbox = runtime.inboxes.get('lead');
  setupRoutes(inbox, log, [
    ['background', 'event'], ['urgent', 'task.alert'], ['fast', 'message'], ['pulse', 'field.activate'],
    ['user', 'message', 'user'], ['second', 'task.alert'],
  ]);
  platform.deliveries.roomObservation = () => null;
  runtime.fastRead.needsFastRead = (_, bot, route) => route.id === 'fast';
  runtime.fastRead.enqueue = (_, bot, roomId, rows) => log.push(['fast', roomId, ...rows.map(row => row.id)]);
  runtime.pulseGlance.needsPulseGlance = route => route.id === 'pulse';
  runtime.pulseGlance.enqueue = (_, bot, route) => log.push(['pulse', route.id]);
  log.length = 0;
  await tick();
  assert.deepEqual(log, [
    'reconcile:other', 'reconcile:lead', ['pulse', 'pulse'], ['fast', 'room', 'fast'],
    ['c', 'user', 'urgent', 'second', 'background'],
  ]);
});

test('dispatch suppresses inaccessible and archived batches with distinct route states', async t => {
  const { runtime, platform, log } = fixture();
  t.after(() => runtime.close());
  await runtime.initialize();
  const inbox = runtime.inboxes.get('lead');
  setupRoutes(inbox, log, [['ordinary', 'event'], ['fast', 'message']]);
  platform.deliveries.roomObservation = () => null;
  runtime.fastRead.needsFastRead = (_, bot, route) => route.id === 'fast';
  runtime.pulseGlance.needsPulseGlance = () => false;
  platform.canReadSpace = () => false;
  log.length = 0;
  await tick();
  assert.deepEqual(log, ['reconcile:other', 'reconcile:lead', ['fast', 'access_revoked'], ['ordinary', 'access_revoked']]);
  platform.isRoomArchived = () => true;
  runtime.wake();
  await tick();
  assert.deepEqual(log.slice(-2), [['fast', 'cancelled'], ['ordinary', 'cancelled']]);
});

test('room and archive shutdown distinguish suspended, pending and origin-room-only routes', async t => {
  const { runtime, platform, log } = fixture();
  t.after(() => runtime.close());
  runtime.wake = () => {};
  await runtime.initialize();
  const inbox = runtime.inboxes.get('lead');
  const { pending } = setupRoutes(inbox, log, [['message', 'message'], ['origin', 'event']]);
  pending[1].event.origin_room = pending[1].event.space;
  delete pending[1].event.space;
  inbox.runs = () => [{ id: 'active', state: 'running' }, { id: 'suspended', state: 'suspended', route_ids: ['route'] }];
  inbox.putRun = item => log.push([item.id, item.state]);
  inbox.store.getRecord = (kind, id) => kind === R.route ? { id, event_id: 'message', state: 'pending' } : null;
  platform.emit = name => log.push(name);
  log.length = 0;
  await runtime.stopRoomBots('room', ['lead', 'user', 'lead']);
  assert.deepEqual(log.splice(0), [['active', 'stopped'], ['suspended', 'stopped']]);
  await runtime.stopRoom('room');
  assert.deepEqual(log.splice(0), [
    ['active', 'stopped'], ['suspended', 'stopped'], ['message', 'cancelled'], ['origin', 'cancelled'],
  ]);
  await runtime.purgeArchivedRoom('room');
  assert.deepEqual(log.splice(0), [['active', 'stopped'], ['message', 'cancelled']]);
  assert.equal(await runtime.dismissSuspendedRuns('room', { runId: 'suspended', botId: 'lead' }), 1);
  assert.deepEqual(log, [['suspended', 'cancelled'], ['route', 'cancelled'], 'room', 'execution']);
});

test('fast-read callbacks share job state, keep interruption limits and follow live drain status', async t => {
  const { runtime, log } = fixture();
  t.after(() => runtime.close());
  runtime.wake = () => {};
  await runtime.initialize();
  const inbox = runtime.inboxes.get('lead');
  const services = runtime.fastRead.services;
  const { conversation } = setupRoutes(inbox, log, []);
  const controller = new AbortController();
  const stream = new AbortController();
  const job = {
    botId: 'lead', runId: 'r', conversation, inbox, controller, signal: controller.signal, activeStream: { controller: stream },
  };
  runtime.active.set('c', job);
  assert.strictEqual(services.activeRoomMainJob('lead', 'room'), job);
  for (let i = 0; i < 10; i++) {
    assert.equal(services.applyFastReadDirective('lead', 'room', { runId: 'r', action: 'interrupt', reason: 'reason' + i }), true);
  }
  assert.equal(job.preemptCount, 3);
  assert.equal(job.pendingFastReadNotices.length, 8);
  assert.equal(job.pendingFastReadNotices[0].reason, 'reason2');
  assert.equal(stream.signal.reason.code, 'fast_read_interrupted');
  services.setLiveActivity('lead', 'room', { phase: 'tool', text: 'checking', conversation_id: 'c' });
  assert.match(runtime.conversationLiveProgress('c'), /checking/);
  assert.equal(services.roomLivePresence('room')[0].phase, 'tool');
  services.clearLiveActivity('lead', 'room', ['thinking'], 'c');
  assert.match(runtime.conversationLiveProgress('c'), /checking/);
  services.clearLiveActivity('lead', 'room', ['tool'], 'c');
  assert.equal(runtime.conversationLiveProgress('c'), null);
  const observed = [];
  runtime.fastRead.watchPeerActivity = (_, activity) => observed.push(activity.engine);
  const notify = engine => runtime.notifyRoomActivity('room', { tool: 'open_session', engine });
  notify('exec');
  notify('pi');
  runtime.beginDrain();
  notify('blocked');
  assert.equal(services.draining, true);
  assert.equal(runtime.taskObserver.services.draining, true);
  assert.deepEqual(observed, ['pi']);
});

test('wait receipts return to their owning run and settled progress is discarded before ordinary dispatch', async t => {
  const { runtime, log } = fixture();
  t.after(() => runtime.close());
  await runtime.initialize();
  const inbox = runtime.inboxes.get('lead');
  const { pending, conversation } = setupRoutes(inbox, log, [['done', 'call.receipt'], ['progress', 'call.receipt']]);
  for (const route of pending) {
    route.wait_id = 'w';
    route.conversation_id = conversation.id;
    route.event.call_id = 'call';
  }
  pending[0].event.status = 'completed';
  pending[1].event.status = 'running';
  inbox.conversation = () => conversation;
  inbox.wait = () => ({ id: 'w', call_id: 'call', conversation_id: 'c', status: 'completed', run_id: 'r' });
  inbox.canReturnToOwner = () => true;
  inbox.associate = (id, rows) => log.push([id, ...rows.map(row => row.id)]);
  log.length = 0;
  await tick();
  assert.deepEqual(log, ['reconcile:other', 'reconcile:lead', ['progress', 'cancelled'], ['r', 'done']]);
});

test('dispatch hands a resumed Pi run into real authorization and commits its receipt before notifying the observer', async t => {
  const { runtime, platform, log, bots } = fixture();
  t.after(() => runtime.close());
  await runtime.initialize();
  const inbox = runtime.inboxes.get('lead');
  const { conversation } = setupRoutes(inbox, log, []);
  Object.assign(conversation, { kind: 'pi', session_id: 'session', input_revision: 2 });
  const session = { id: 'session', space: conversation.space, control: conversation.control, work_summary: 'task' };
  const event = { id: 'e', type: 'pi.input', author: { kind: 'user', id: 'user' }, call_id: 'call' };
  const run = {
    id: 'run', state: 'pending', conversation_id: conversation.id,
    binding: { model: { connection_id: 'model' } }, pending_event_ids: [], injected_event_ids: ['e'], processed_event_ids: ['e'],
  };
  let input = { id: 'call', event_id: 'e', conversation_id: conversation.id, run_id: 'run', status: 'submitted' };
  platform.executions.record = target => target.kind === 'session' ? session : conversation;
  platform.executions.permission = () => true;
  platform.executionView = () => ({ session, resources: [], pending_return_waits: [], canReadEvent: () => true });
  platform.getBot = () => bots[1];
  platform.canUseModel = () => true;
  platform.canUseResources = () => true;
  platform.projectRoom = () => null;
  platform.accessFor = () => ({ model_ids: ['model'] });
  platform.recordReceipt = (id, receipt) => log.push(['receipt', id, receipt.status, receipt.output]);
  inbox.schedulableConversations = () => [conversation];
  inbox.conversation = () => conversation;
  inbox.runsInStates = states => states.includes(run.state) ? [run] : [];
  inbox.run = () => run;
  inbox.event = () => event;
  inbox.calls = () => [];
  inbox.hasOpenWaits = () => false;
  inbox.attachReturnWaits = () => log.push('view');
  inbox.list = (kind, key, value) => kind === R.input && input[key] === value ? [input] : [];
  inbox.putRun = patch => { log.push('state:' + patch.state); return Object.assign(run, patch); };
  inbox.complete = () => log.push('complete');
  inbox.cleanupTerminalRun = () => log.push('cleanup');
  inbox.store.putRecord = (kind, item) => {
    assert.equal(kind, R.input);
    log.push('stored:' + item.receipt_pending);
    input = item;
    return item;
  };
  runtime.taskObserver.onSignal = (id, signal) => log.push(['observer', id, signal.type]);
  runtime.engine.execute = async job => {
    assert.strictEqual(runtime.active.get('c'), job);
    assert.equal(job.context().origin.session_id, session.id);
    assert.equal(job.view().canReadPiInput(event), true);
    platform.executions.permission = () => false;
    assert.equal(job.view().canReadPiInput(event), false);
    platform.executions.permission = () => true;
    job.onModelStep({ toolCount: 0 });
    assert.ok(runtime.conversationLiveProgress('c'));
    return { eventIds: ['e'], text: 'ok' };
  };
  log.length = 0;
  await tick();
  assert.deepEqual(log.filter(item => !['reconcile:lead', 'reconcile:other', 'execution', 'view'].includes(item)), [
    'state:running', 'engine.started', ['observer', 'session', 'started'], 'complete', 'state:completed',
    'stored:pending', ['receipt', 'call', 'completed', 'ok'], 'stored:saved', 'cleanup',
    ['observer', 'session', 'finished'], 'engine.finished',
  ]);
  assert.equal(runtime.conversationLiveProgress('c'), null);
  assert.equal(runtime.active.size, 0);
});
