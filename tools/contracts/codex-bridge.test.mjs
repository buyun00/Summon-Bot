import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../bundled-engines/codex/bridge.mjs', import.meta.url), 'utf8');

// Each bridge has its own stdin, protocol peer, exit code and synthetic clock.
async function bridge(payload = {}) {
  const stdin = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  const sent = [], events = [], exits = [];
  child.stdin.on('data', line => sent.push(JSON.parse(line)));
  child.stdin.on('finish', () => child.emit('exit'));
  let now = 0, tick;
  const noopTimer = () => ({ unref() {} });
  runInNewContext(source.replace(/^import .*;$/gm, ''), {
    process: {
      stdin, stderr: new PassThrough(), env: {}, cwd: () => '/work',
      stdout: { write: line => events.push(JSON.parse(line).summonEvent) },
      exit: code => exits.push(code),
    },
    spawn: () => child, createInterface, Date: { now: () => now },
    setTimeout: noopTimer, clearTimeout() {},
    setInterval(fn) { tick = fn; return noopTimer(); }, clearInterval() { tick = null; },
  });
  const input = async msg => { stdin.write(JSON.stringify(msg) + '\n'); await setImmediate(); };
  const server = async (...msgs) => {
    for (const msg of msgs) child.stdout.write(JSON.stringify(msg) + '\n');
    await setImmediate();
  };
  const reply = result => server({ id: sent.at(-1).id, result });
  await input({ summonStart: { text: 'begin', ...payload } });
  assert.equal(sent[0].method, 'initialize');
  await reply({});
  assert.equal(sent[1].method, 'initialized');
  return {
    sent, events, exits, server, reply, child,
    control: msg => input({ summonInput: msg }),
    async advance(ms) { now += ms; tick(); await setImmediate(); },
  };
}

const event = (method, params, id) => ({ method, params: { threadId: 'T', ...params }, id });
const completed = (id, status) => event('turn/completed', { turn: { id, status } });
const output = (text, phase = 'final_answer') => event('item/completed', { item: { type: 'agentMessage', text, phase } });

test('Codex handles early turn notifications, serialized steering and a hard redirect on the same thread', async () => {
  const run = await bridge({ sessionId: 'T', sandbox: 'workspace-write', extra_dirs: ['/a', '', '/a'], serviceTierForTurn: ' fast ' });
  const { sent, events, exits, reply, server, control } = run;
  assert.equal(sent.at(-1).method, 'thread/resume');
  assert.equal(sent.at(-1).params.excludeTurns, true);
  assert.deepEqual(sent.at(-1).params.config['sandbox_workspace_write.writable_roots'], ['/a']);
  await reply({ thread: { id: 'T', model: 'demo', reasoningEffort: 'high', serviceTier: 'base' } });
  assert.equal(sent.at(-1).params.serviceTierForTurn, 'fast');
  await server(event('turn/started', { turn: { id: 'A' } }), { id: sent.at(-1).id, result: { turn: { id: 'A' } } }, output('stale'));
  await control({ id: '1', text: 'update' });
  await control({ id: '2', text: 'replace', interrupt: true, materialized_resources: [{ host_path: '/a/pic', mimeType: 'image/png' }] });
  assert.equal(sent.at(-1).method, 'turn/steer');
  assert.equal(sent.at(-1).params.expectedTurnId, 'A');
  await reply({});
  assert.equal(sent.at(-1).method, 'turn/interrupt');
  await reply({});
  await server(completed('A', 'interrupted'));
  assert.equal(sent.at(-1).method, 'turn/start');
  assert.deepEqual(sent.at(-1).params, {
    threadId: 'T', input: [{ type: 'text', text: 'replace' }, { type: 'localImage', path: '/a/pic' }],
    clientUserMessageId: '2', model: 'demo', effort: 'high', serviceTierForTurn: 'fast',
    sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/work', '/a'] },
  });
  await reply({ turn: { id: 'B', service_tier: ' FAST ' } });
  await server(completed('A', 'completed'), output('done', 'commentary'), completed('B', 'completed'));
  assert.deepEqual(events.filter(e => e.type === 'turn').map(e => e.turnId), ['A', 'B']);
  assert.deepEqual(events.filter(e => e.type === 'input_ack').map(e => e.mode), ['delivered', 'hard_redirected']);
  assert.deepEqual(events.slice(-2), [
    { type: 'result', text: 'done', confirmed: true },
    { type: 'outcome', status: 'completed', reported_model: 'demo', reported_effort: 'high',
      sent_service_tier: 'fast', reported_service_tier: 'fast', inherited_service_tier: 'base' },
  ]);
  assert.deepEqual(exits, [0]);
});

test('Codex filters secret questions, resolves approvals and withdraws pending prompts on stop', async () => {
  const { sent, events, reply, server, control, advance, exits } = await bridge();
  assert.equal(sent.at(-1).method, 'thread/start');
  await reply({ thread: { id: 'T' } });
  await reply({ turn: { id: 'A' } });
  await server(event('item/started', { item: { id: 'edit', type: 'fileChange', changes: [{ path: 'abc' }] } }),
    event('item/fileChange/requestApproval', { itemId: 'edit' }, 40),
    event('item/tool/requestUserInput', { questions: [{ isSecret: true, question: 'hidden' }, { id: 'q', question: 'visible' }] }, 41));
  assert.match(events.at(-2).text, /abc/);
  assert.equal(events.at(-1).text, 'visible');
  await advance(800000);
  assert.equal(sent.at(-1).method, 'turn/start');
  await control({ type: 'answer', requestId: '41', text: 'yes' });
  assert.deepEqual(sent.at(-1), { id: 41, result: { answers: { q: { answers: ['yes'] } } } });
  await control({ type: 'stop' });
  await reply({});
  await server(completed('A', 'interrupted'));
  assert.deepEqual(events.slice(-3), [{ type: 'resolved', id: '41' }, { type: 'withdrawn', id: '40' }, { type: 'outcome', status: 'stopped' }]);
  assert.deepEqual(exits, [0]);
});

test('Codex declines read-only edits, warns once and interrupts a stalled turn before failing', async () => {
  const { sent, events, exits, reply, server, advance } = await bridge({ sandbox: 'read-only' });
  await reply({ thread: { id: 'T' } });
  await reply({ turn: { id: 'A' } });
  await server(event('item/fileChange/requestApproval', {}, 44));
  assert.deepEqual(sent.at(-1), { id: 44, result: { decision: 'decline' } });
  await advance(240000);
  await advance(30000);
  assert.equal(events.filter(e => e.silent_heartbeat).length, 1);
  await advance(450000);
  assert.equal(sent.at(-1).method, 'turn/interrupt');
  assert.deepEqual(exits, []);
  await reply({});
  assert.match(events.at(-1).error, /engine_stream_silent_timeout/);
  assert.deepEqual(exits, [1]);
});

test('Codex clears failed redirect state and keeps the original final answer', async () => {
  const { sent, events, exits, reply, server, control } = await bridge();
  await reply({ thread: { id: 'T' } });
  await reply({ turn: { id: 'A' } });
  await control({ id: 'go', interrupt: true, text: 'new' });
  await server({ id: sent.at(-1).id, error: { message: 'denied' } });
  assert.deepEqual(events.at(-1), { type: 'input_ack', id: 'go', ok: false, error: 'denied' });
  await server(output('original'), output('later', 'commentary'), completed('A', 'interrupted'));
  assert.equal(sent.filter(m => m.method === 'turn/start').length, 1);
  assert.deepEqual(events.at(-2), { type: 'result', text: 'original', confirmed: false });
  assert.deepEqual(exits, [0]);
});

test('Codex distinguishes a missing thread from a lost active turn and emits only one outcome', async () => {
  const bad = await bridge();
  await bad.reply({});
  assert.deepEqual(bad.events, [{ type: 'outcome', status: 'failed', error: 'Codex did not return a thread ID' }]);
  assert.deepEqual(bad.exits, [1]);
  const active = await bridge();
  await active.reply({ thread: { id: 'T' } });
  await active.reply({ turn: { id: 'A' } });
  active.child.emit('close');
  active.child.emit('error', new Error('second failure'));
  await setImmediate();
  assert.deepEqual(active.events.filter(e => e.type === 'outcome'), [
    { type: 'outcome', status: 'unknown', error: 'Codex app-server closed unexpectedly' },
  ]);
  assert.deepEqual(active.exits, [1]);
});
