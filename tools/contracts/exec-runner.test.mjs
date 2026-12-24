import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

// Model the child and its streams locally. The module under test never spawns a process.
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.includes('/capabilities/services/exec-')) {
      const localModule = source => ({ shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) });
      if (name === 'node:child_process') return localModule(`
        export const spawn = () => globalThis.mockExecChild;
        export const spawnSync = () => ({ status: 0, stdout: 'PowerShell 7.5.0' });
      `);
      if (name === 'node:fs') return localModule(`
        export const existsSync = path => path.endsWith('bridge.mjs') || path.endsWith('main.mjs');
        export const readFileSync = () => '{}';
        export const lstatSync = () => { throw Object.assign(Error('No local shell'), { code: 'ENOENT' }); };
        export const statSync = () => { throw Error('Unexpected log read'); };
        export const mkdirSync = () => { throw Error('Unexpected log directory'); };
        export const appendFileSync = () => {};
        export const writeFileSync = () => { throw Error('Unexpected result file'); };
      `);
      if (name.endsWith('/process-tools.mjs')) return localModule(`
        export const cleanEnvironment = () => ({});
        export const isProcessAlive = () => false;
        export const terminateTree = async () => true;
      `);
      if (name.endsWith('/engines/service.mjs')) return localModule(`
        export * from '${next(name, ctx).url}';
        export const extraToolDirs = () => [];
      `);
    }
    return next(name, ctx);
  },
});
const { ExecRunner, detectQuotaExhausted, operationRecords } = await import('../../capabilities/services/exec-runner.mjs');
hooks.deregister();

function fixture() {
  const records = new Map(), events = [], sessions = [];
  const session = { id: 'session', status: 'running', engine: 'exec' };
  const call = { id: 'op' };
  const store = {
    db: { exec() {}, prepare: () => ({ all: () => sessions.map(s => ({ data: JSON.stringify(s) })) }) },
    get: (kind, id) => records.get(kind + id),
    save(kind, patch) {
      const value = { ...this.get(kind, patch.id), ...structuredClone(patch) };
      records.set(kind + patch.id, value);
      return value;
    },
  };
  const runner = new ExecRunner({ store, dataRoot: '.', onEvent: (_, __, facts) => events.push(facts) });
  runner.logDir = () => null;
  runner.resolveCwd = async () => 'workspace';
  runner.operations = () => [...records.values()].filter(r => r.session_id === session.id);
  runner.activeOps = { all: () => [] };
  const launch = { protocol: 'summon-jsonl', cwd: 'workspace', keepInput: true, secrets: [],
    originExecInput: { engine: 'local' }, resumable: true, steerMode: 'queued_or_interrupt' };
  const child = globalThis.mockExecChild = Object.assign(new EventEmitter(), {
    pid: 10, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  function start() {
    const facts = runner.spawnRun(session, call, {}, launch,
      { opId: call.id, inputRevision: 1, startedAt: new Date(0).toISOString(), engineId: 'local' });
    child.emit('spawn');
    return facts;
  }
  function send(data) {
    const line = JSON.stringify({ summonEvent: data });
    child.stdout.write(line.slice(0, 7));
    child.stdout.write(line.slice(7) + '\n');
  }
  const input = (kind, opts) => runner.input({
    session, call: { id: 'second' }, input: 'ok', kind, beforeSubmit() {}, ...opts,
  });
  return { runner, session, call, store, launch, child, events, start, send, input, sessions };
}

test('quota diagnostics accept compound intervals only for quota-related output', () => {
  assert.equal(detectQuotaExhausted('wait 5m'), null);
  assert.equal(detectQuotaExhausted('429 resets in 1h 17m').retryAfterMs, 4_620_000);
  assert.equal(detectQuotaExhausted('resource exhausted').retryAfterMs, null);
});

test('reject ambiguous launch input and unavailable grants before starting a child', async () => {
  const { runner, session, call } = fixture();
  await assert.rejects(runner.prepareLaunch(session, call, { engine: 'local', node: 'x' }), { code: 'invalid_exec_input' });
  assert.throws(() => runner.attachBrokerGrants('id', [], {}, []), { code: 'broker_unavailable' });
  assert.equal(runner.drainStatus().ready, true);
});

test('same operation is idempotent, busy sessions and interrupted startup release their reservation', async () => {
  const { runner, store, session, call, launch } = fixture();
  store.save(operationRecords, { id: call.id, session_id: session.id, status: 'completed' });
  assert.equal((await runner.open({ session, call })).status, 'completed');
  runner.prepareLaunch = async () => launch;
  await assert.rejects(runner.startRun(session, call, {}, async () => {
    assert.equal(runner.drainStatus().active[0].status, 'starting');
    await assert.rejects(runner.startRun(session, call), { code: 'execution_busy' });
    await runner.stop({ session });
  }), { code: 'execution_interrupted' });
  assert.equal(runner.drainStatus().ready, true);
});

test('chunked progress, prompt deduplication, answer and final receipt follow protocol order', async () => {
  const { start, send, child, runner, store, events, input } = fixture();
  assert.equal(start().safe_to_disconnect, false);
  send({ type: 'session', sessionId: 'native', reported_model: 'model' });
  send({ type: 'progress', text: 'working' });
  assert.equal(runner.liveSilenceInfo('session').lastActivity, '进展: working');
  for (let i = 0; i < 2; i++) send({ type: 'request', id: 'q', text: 'confirm' });
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'needs_input');
  assert.equal(runner.liveSilenceInfo('session'), null);
  await assert.rejects(input('reply', { request_id: 'missing' }), { code: 'request_not_found' });
  const reply = await input('reply');
  assert.equal(reply.input_status, 'delivered');
  assert.deepEqual(JSON.parse(child.stdin.read()).summonInput,
    { type: 'answer', id: 'second', requestId: 'q', text: 'ok' });
  send({ type: 'result', text: 'done', confirmed: true });
  send({ type: 'outcome', status: 'completed' });
  child.emit('close', 0, null);
  child.emit('error', Error('late'));
  assert.deepEqual(events.map(e => e.status), ['needs_input', 'completed']);
  assert.equal(events[1].output.text, 'done');
  assert.equal(events[1].can_continue, true);
  assert.equal(store.get(operationRecords, 'op').native_session_id, 'native');
  assert.equal(runner.drainStatus().ready, true);
});

test('queued and interrupt steer requests preserve input status and wire flags', async () => {
  const { start, input, child } = fixture();
  start();
  assert.equal((await input('steer')).input_status, 'queued_for_next_turn');
  assert.equal(JSON.parse(child.stdin.read()).summonInput.interrupt, undefined);
  assert.equal((await input('steer', { interrupt: true })).input_status, 'hard_redirected');
  assert.equal(JSON.parse(child.stdin.read()).summonInput.interrupt, true);
  child.emit('close', 0, null);
});

test('a failing engine emits a quota receipt once and clears the live entry', () => {
  const { start, send, child, events, runner } = fixture();
  start();
  send({ type: 'outcome', status: 'failed', error: '429 rate limit resets in 45s' });
  child.emit('close', 1, null);
  assert.equal(events.length, 1);
  assert.equal(events[0].code, 'quota_exhausted');
  assert.equal(events[0].retry_after_ms, 45000);
  assert.equal(runner.running.size, 0);
});

test('next turn inherits model, sandbox and effort while dropping stale resources', async () => {
  const { store, runner, input } = fixture();
  const prior = { id: 'op', session_id: 'session', native_session_id: 'n', resumable: true, status: 'completed',
    origin_exec_input: { engine: 'local', model: 'm', effort: 'high', payload: { sandbox: 'original' } } };
  store.save(operationRecords, prior);
  runner.startRun = (_, __, next, ___, previous) => ({ next, previous });
  const { next, previous } = await input('next', { input: { text: 'next', materialized_resources: ['old'], tier: 3 } });
  assert.deepEqual(previous, prior);
  const { session_resources_dir, ...payload } = next.payload;
  assert.match(session_resources_dir, /session-resources/);
  assert.deepEqual(payload, { text: 'next', model: 'm', effort: 'high', sandbox: 'original' });
});

test('recovery skips Pi and live sessions and reports resumable interrupted work once', () => {
  const { runner, store, sessions, session, events } = fixture();
  sessions.push(session, { ...session, id: 'pi', engine: 'pi' }, { ...session, id: 'busy' });
  runner.running.set('busy', {});
  store.save(operationRecords, { id: 'op', session_id: 'session', status: 'running', native_session_id: 'n',
    origin_exec_input: { engine: 'local' }, resumable: true });
  store.save('platform-sessions', session);
  runner.recoverInterrupted();
  assert.equal(events.length, 1);
  assert.equal(events[0].code, 'interrupted_by_restart');
  assert.equal(events[0].can_continue, true);
  assert.equal(store.get(operationRecords, 'op').status, 'failed');
  assert.equal(store.get('platform-sessions', 'session').safe_to_disconnect, true);
});

function launchFixture(t) {
  t.mock.property(process, 'env', {});
  const { runner, session, call } = fixture();
  runner.secrets = {
    resolveRef: ref => ({ value: 'example-value', placeholder: ref, secret: true }),
  };
  runner.getNativeSearchConfig = () => ({ url: 'local-search', token: 'search-token' });
  runner.getCognitionQueryUrl = () => 'local-query';
  return (data, params = {}, prior) => runner.prepareLaunch({ ...session, ...params }, call, data, prior);
}

test('engine launch isolates autonomous jobs and routes the query token outside of JSONL', async t => {
  const launch = launchFixture(t);
  const data = {
    engine: 'codex', payload: { text: 'go', cognition_query_token: 'test-token' },
    env: { OPTIONAL: '{{vault:sample.key}}' }, api_grants: ['ignored'],
  };
  const auto = await launch(data, { source_kind: 'autonomous' }, { native_session_id: 'prior' });
  assert.equal(auto.steerMode, 'live');
  assert.equal(auto.waitForSteerAck, true);
  assert.equal(auto.env.SUMMON_COGNITION_QUERY_TOKEN, 'test-token');
  assert.equal(auto.env.SUMMON_NATIVE_SEARCH_TOKEN, undefined);
  assert.equal(auto.env.OPTIONAL, undefined);
  assert.equal(auto.env.SUMMON_HOST_PROFILE_FILE, undefined);
  assert.equal(JSON.parse(auto.initialInput).summonStart.sessionId, 'prior');
  assert.ok(!auto.initialInput.includes('test-token'));
  const regular = await launch({ ...data, api_grants: undefined });
  assert.equal(regular.env.OPTIONAL, 'example-value');
  assert.equal(regular.env.SUMMON_NATIVE_SEARCH_TOKEN, 'search-token');
  assert.deepEqual(regular.secrets, ['search-token', 'test-token', 'example-value']);
  assert.equal(regular.placeholderMap.get('example-value'), '{{vault:sample.key}}');
  await assert.rejects(launch({
    engine: 'codex', env: data.env, payload: { text: 'example-value' },
  }), { code: 'inline_credential_forbidden' });
});

test('inline and Bot launches keep timeout bounds, protocol and module type without running code', async t => {
  const launch = launchFixture(t);
  const inline = await launch({ node: 'export const answer = 42', timeout_sec: 1 });
  assert.equal(inline.timeoutMs, 5000);
  assert.deepEqual(inline.args.slice(0, 2), ['--input-type=module', '-e']);
  assert.equal((await launch({ shell: 'example', timeout_sec: 9000 })).timeoutMs, 1_800_000);
  assert.equal((await launch({ node: '42', keep_input: true })).timeoutMs, 0);
  await assert.rejects(launch({ script: 'other/main.mjs', bot: 'worker' }), { code: 'invalid_script' });
  const script = await launch({ script: 'scripts/main.mjs', bot: 'worker', payload: 'hello' });
  assert.equal(script.protocol, 'summon-jsonl');
  assert.equal(script.keepInput, true);
  assert.equal(script.originExecInput.bot, 'worker');
  assert.equal(JSON.parse(script.initialInput).summonStart.text, 'hello');
});

test('steer waits for a first turn, observes rejection and releases an outstanding ack on exit', async () => {
  const { runner, launch, child, start, send, input } = fixture();
  launch.waitForCodexTurn = true;
  launch.waitForSteerAck = true;
  start();
  const first = input('steer');
  assert.equal(child.stdin.readableLength, 0);
  const written = new Promise(resolve => child.stdin.once('data', resolve));
  send({ type: 'turn', turnId: 'turn' });
  assert.equal(JSON.parse(await written).summonInput.id, 'second');
  send({ type: 'input_ack', id: 'second', ok: false, error: 'declined' });
  await assert.rejects(first, { code: 'steer_failed', definiteFailure: true, message: 'declined' });
  assert.equal(runner.running.get('session').inputAcks.size, 0);
  const nextWrite = new Promise(resolve => child.stdin.once('data', resolve));
  const second = input('steer');
  await nextWrite;
  child.emit('close', 0, null);
  await assert.rejects(second, { code: 'steer_failed', definiteFailure: true });
});

test('resolved and withdrawn requests prevent stale replies and uncommitted input stays unwritten', async () => {
  const { runner, store, start, child, input, send } = fixture();
  start();
  send({ type: 'request', id: 'a', text: 'first' });
  send({ type: 'request', id: 'b', text: 'next', choices: [{ id: 'y', label: 'Yes' }] });
  await assert.rejects(input('reply'), { code: 'request_not_found' });
  send({ type: 'withdrawn', id: 'a' });
  const pending = store.get(operationRecords, 'op').pending;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].plain_text, false);
  send({ type: 'resolved', id: 'b' });
  assert.equal(store.get(operationRecords, 'op').status, 'running');
  await assert.rejects(input('reply', { request_id: 'b' }), { code: 'request_not_found' });
  await assert.rejects(input('next'), { code: 'execution_busy' });
  await assert.rejects(input('steer', { beforeSubmit() { child.emit('close', 0, null); } }),
    { beforeSubmit: true, code: 'input_closed' });
  assert.equal(child.stdin.readableLength, 0);
  assert.equal(runner.running.size, 0);
});

test('a partial final line is consumed once, keeps a larger live result, and orders terminal callbacks', () => {
  const { runner, session, child, store, start, send, events } = fixture();
  const trace = [];
  session.group_work = { id: 'group' };
  runner.onSessionStateChange = (_, status) => trace.push('state-' + status);
  runner.onObserverSignal = (_, event) => trace.push('observe-' + event.type);
  runner.onWorkEvent = (_, __, key) => trace.push('work-' + key[0]);
  runner.onEngineHealth = (_, health) => trace.push('health-' + health.ok);
  runner.secretBroker = { revokeSession: () => trace.push('revoke') };
  start();
  send({ type: 'tool', tool: 'read', command: 'inspect', phase: 'call', itemId: 'a' });
  const text = 'start' + 'x'.repeat(5500) + 'end';
  child.stdout.write(JSON.stringify({ summonEvent: { type: 'result', text } }));
  child.emit('close', 0, null);
  const stored = store.get(operationRecords, 'op').result;
  assert.equal(stored.text, text);
  assert.equal(stored.output_file, undefined);
  assert.equal(events[0].output.text, text);
  assert.deepEqual(trace, [
    'state-running', 'observe-started', 'observe-tool', 'work-item', 'revoke',
    'health-true', 'state-completed', 'observe-finished', 'work-status',
  ]);
});

test('timeout and restart take precedence over normal exits and suppress engine health on restart', () => {
  for (const restarted of [false, true]) {
    const { runner, child, start, send, events } = fixture();
    const health = [];
    runner.onEngineHealth = (_, value) => health.push(value.ok);
    start();
    send({ type: 'session', sessionId: 'native' });
    const live = runner.running.get('session');
    if (restarted) live.interruptedByRestart = true;
    else live.timedOut = true;
    child.emit('close', 0, null);
    assert.equal(events.length, 1);
    assert.equal(events[0].status, 'failed');
    assert.equal(events[0].code, restarted ? 'interrupted_by_restart' : 'exec_timeout');
    assert.deepEqual(health, restarted ? [] : [false]);
  }
});
