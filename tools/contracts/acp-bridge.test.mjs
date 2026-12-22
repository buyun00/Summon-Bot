import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../../capabilities/engines/acp-bridge.mjs', import.meta.url));
const agent = `
  const send = msg => console.log(JSON.stringify(msg));
  let pending;
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params, result } = JSON.parse(line);
    if (method === 'initialize') send({ id, result: {} });
    if (method === 'session/load') send({ id, error: { code: -1, message: 'expired' } });
    if (method === 'session/new') send({ id, result: { sessionId: 'fresh' } });
    if (method === 'session/prompt') {
      pending = id;
      send({ id: 47, method: 'session/request_permission', params: {
        toolCall: { kind: 'edit' }, options: [{ optionId: 'yes', kind: 'allow_once' }],
      } });
    }
    if (method === 'session/cancel') send({ id: pending, result: { stopReason: 'cancelled' } });
    if (result?.outcome) {
      send({ method: 'session/update', params: {
        sessionId: 'old', update: { type: 'agent_message_chunk', text: 'other session' },
      } });
      send({ method: 'session/update', params: {
        sessionId: 'fresh', update: { type: 'agent_message_chunk', text: result.outcome.outcome },
      } });
      send({ id: pending, result: { stopReason: 'end_turn' } });
    }
  });
`;

async function runBridge(t, start, onRequest) {
  const child = spawn(process.execPath, [script], { windowsHide: true });
  const events = [];
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => resolve({ code, events }));
  });
  const timer = setTimeout(() => child.kill(), 15000);
  t.after(() => clearTimeout(timer));
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n');
  createInterface({ input: child.stdout }).on('line', line => {
    const { summonEvent } = JSON.parse(line);
    events.push(summonEvent);
    if (summonEvent.type === 'request') send({ summonInput: onRequest(summonEvent.id) });
  });
  send({ summonStart: start });
  return done;
}

const payload = { executable: process.execPath, acpArgs: ['-e', agent], text: 'demo', sessionId: 'old', approvalPolicy: 'ask' };

test('ACP bridge falls back to new session, resolves approval, ignores stale updates and shuts down', async t => {
  const { events, code } = await runBridge(t, payload, requestId => ({ type: 'answer', requestId, text: 'yes' }));
  assert.equal(code, 0);
  assert.deepEqual(events.filter(e => e.type !== 'progress').map(e => e.type),
    ['session', 'request', 'resolved', 'result', 'outcome']);
  assert.equal(events.find(e => e.type === 'session').sessionId, 'fresh');
  assert.deepEqual(events.at(-2), { type: 'result', text: 'selected', confirmed: true });
  assert.deepEqual(events.at(-1), { type: 'outcome', status: 'completed' });
});

test('ACP bridge cancels edits during read-only work without a prompt', async t => {
  const { events, code } = await runBridge(t, { ...payload, readOnly: true });
  assert.equal(code, 0);
  assert.ok(!events.some(e => e.type === 'request'));
  assert.equal(events.at(-2).text, 'cancelled');
});

test('ACP bridge withdraws unresolved approvals when stopped', async t => {
  const { events, code } = await runBridge(t, payload, () => ({ type: 'stop' }));
  assert.equal(code, 0);
  assert.deepEqual(events.slice(-2), [{ type: 'withdrawn', id: '47' }, { type: 'outcome', status: 'stopped' }]);
});

test('ACP bridge reports a single failure if no executable is specified', async t => {
  const { events, code } = await runBridge(t, {});
  assert.equal(code, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'failed');
});
