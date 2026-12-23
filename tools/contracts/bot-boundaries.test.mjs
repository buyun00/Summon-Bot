import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { runAuxModelWithTools } from '../../bot/src/runtime/aux-tool-loop.mjs';
import { contextBoundary } from '../../bot/src/context/run-context.mjs';
import { roomWorkFacts } from '../../bot/src/context/room-work-facts.mjs';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/deep-engine-runner.mjs') || context.parentURL?.endsWith('/fast-read-request.mjs')) {
      const code = specifier.endsWith('/folders.mjs')
        ? 'export const readBotInstructions = () => "", listBotPrivateMemoryCatalog = () => [];'
        : specifier.endsWith('/user-profile.mjs') ? 'export const userDisplayName = () => "User";' : null;
      if (code) return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(code) };
    }
    return next(specifier, context);
  },
});
const { DeepEngineRunner } = await import('../../bot/src/runtime/deep-engine-runner.mjs');
const { buildFastReadRequest } = await import('../../bot/src/runtime/fast-read-request.mjs');
hooks.deregister();

const room = { id: 'r', members: ['user', 'b'], mode: 'direct', revision: 1 };
const bot = { id: 'b', name: 'B' };
const actor = { kind: 'bot', id: 'b' };
const model = { id: 'm', provider: 'c', contextWindow: 128000 };
const parse = msg => JSON.parse(msg.content[0].text);

test('auxiliary exec validates workspaces and settles output once when child events race', async () => {
  const modules = {
    'node:child_process': `
      import { EventEmitter } from 'node:events';
      import { PassThrough } from 'node:stream';
      export function spawn(file, args, { cwd, env, windowsHide }) {
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
        queueMicrotask(() => {
          const script = args.includes('-EncodedCommand')
            ? Buffer.from(args.at(-1), 'base64').toString('utf16le')
            : args.at(-1);
          if (script.split(/\\r?\\n/).includes('fail')) child.emit('error', Error('simulated'));
          child.stdout.write('X'.repeat(24000) + '\\nY');
          child.stderr.write([cwd, env.ROOM, windowsHide].join('/'));
          child.emit('close', 0, null);
        });
        return child;
      }`,
    'node:fs': 'export const existsSync = () => true, mkdirSync = () => {}, writeFileSync = () => {};',
    'node:fs/promises': 'export const realpath = async p => p;',
    'exec-environment.mjs': `
      export const hostCredentialPaths = async () => [];
      export const buildSafeEnv = (...args) => ({ env: { ROOM: args.at(-1).sessionWorkspaces.roomWorkspace.id } });`,
    'folders.mjs': 'export const protectedRuntimeDirs = () => [];',
    'file-policy.mjs': 'export const pathWithin = (root, path) => path === root, createPathAccess = () => async p => p;',
  };
  const isolated = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.endsWith('aux-tool-loop.mjs?fake-child')) {
        const code = modules[specifier.split('/').at(-1)];
        if (code) return { url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  let execute;
  try { ({ runAuxModelWithTools: execute } = await import('../../bot/src/runtime/aux-tool-loop.mjs?fake-child')); }
  finally { isolated.deregister(); }
  let results;
  const commands = [{ command: 'ok' }, { command: 'fail' }, { command: 'denied', workspace: 'outside' }];
  const runtime = {
    platform: {
      dataRoot: 'fixture', canReadSpace: () => true,
      roomWorkspaces: () => ({ roomWorkspace: { id: 'rw', path: 'room' }, attachedWorkspaces: [{ id: 'a' }] }),
      workspace: ref => ref?.id === 'a' ? { path: 'attached' } : null,
    },
    engine: { clean: value => value, provider: {
      stream(_, { messages }) {
        results = messages.filter(m => m.role === 'toolResult').map(parse);
        const content = results.length ? [] : commands.map((args, i) => ({
          type: 'toolCall', name: 'exec', id: 'c' + i, arguments: args,
        }));
        return { result: async () => ({ content, stopReason: 'stop' }) };
      },
    } },
  };
  await execute({ runtime, model, actor, roomId: room.id, maxSteps: 2 });
  const [success, failed, denied] = results;
  assert.equal(success.stderr, 'attached/rw/true');
  assert.equal(success.stdout_total_chars, 24002);
  assert.equal(success.stdout_total_lines, 2);
  assert.match(success.stdout_file, /-stdout\.txt$/);
  assert.equal(success.exit_code, 0);
  assert.deepEqual(failed, { cwd: 'attached', exit_code: null, error: 'simulated' });
  assert.equal(denied.code, 'workspace_forbidden');
});

for (const capped of [true, false]) {
  test('auxiliary loop preserves tool identity and token accounting with budget cap ' + capped, async () => {
    const observed = [];
    const runtime = {
      engine: {
        clean: value => value,
        toolSpecs: [{ name: 'find', inputSchema: { type: 'object', properties: {} } }],
        provider: { stream(_, { messages }) {
          observed.push(structuredClone(messages));
          return { result: async () => ({
            generationBudget: { input: 2, output: 3 }, stopReason: 'stop',
            content: observed.length > 1 ? [{ type: 'text', text: 'done' }] : [
              { type: 'toolCall', name: 'bad', id: 'denied' },
              { type: 'toolCall', name: 'find', id: 'ok' },
            ],
          }) };
        } },
      },
      platform: {
        nerves: { readProactiveSettings: () => ({ user_configured_limits: { daily_autonomous_token_limit: 10 } }) },
        resources: { checkAutonomousBudget: () => ({ allowed: !capped, code: 'user_daily_token_cap' }) },
        invoke: (name, args, ctx) => ({ model: ctx.boundModel.model_id, room: ctx.conversation.space.id }),
      },
    };
    const result = await runAuxModelWithTools({ runtime, model, roomId: 'r', actor, userText: 'question', shadowMode: true,
      streamOptions: { usageContext: { purpose: 'reflection_shadow' } } });
    assert.equal(result.toolCallsUsed, 2);
    assert.equal(result.executedToolCallIds[0], 'ok');
    assert.equal(result.executedToolCallIds.length, 2);
    assert.equal(result.totalTokens, capped ? 5 : 10);
    if (capped) assert.equal(result.budgetStopped, 'user_daily_token_cap');
    else {
      assert.equal(result.text, 'done');
      assert.deepEqual(observed[1].slice(-2).map(m => m.isError), [true, false]);
    }
  });
}

test('deep engine target changes preserve main sibling routing and never replace a settled route', async () => {
  const events = [];
  const pending = { id: 'p', state: 'pending', fast_read_work_kind: 'research', sibling_work_targets: ['main'] };
  const done = { id: 'd', state: 'processed' };
  const inbox = { store: {
    transaction: fn => fn(), getRecord: (_, id) => id === 'p' ? pending : done, putRecord: (_, r) => events.push(r),
  } };
  const runner = new DeepEngineRunner({
    platform: { store: { get: () => null }, room: { room: () => room } },
    deepTrack: { get: () => null, exit: (_, why) => events.push(why) }, emit: name => events.push(name),
  });
  await runner.runBatch({}, inbox, bot, room.id, [pending, done]);
  assert.equal(events[0], 'engine_fallback_target_changed');
  assert.equal(events[1].fast_read_work_kind, 'research');
  assert.equal(events[1].fast_read_track, 'normal');
  assert.equal(events[2], 'deep_engine.fallback');
  assert.equal(events.length, 3);
});

test('fast-read preserves mentions, reuses a warm track and rejects it on a revision change', () => {
  const intake = { platform: { store: { get: () => bot, list: () => [] } },
    runtime: {}, listActiveSessions: () => [], listAllRoomSessions: () => [] };
  intake.platform.tasks = { listForRoom: () => [
    { id: 'old', status: 'completed' },
    { id: 'current', status: 'waiting', gate: { locked: true, gate_id: 'gate' },
      steps: [{ id: 'kept', status: 'active' }, { id: 'done', status: 'done' }] },
  ] };
  intake.platform.room = { listOpenPrompts: () => [
    { message_id: 'e', sender_id: 'b' }, { message_id: 'unseen', sender_id: 'peer' },
    { message_id: 'question', sender_id: 'b', preview: 'next?' },
  ] };
  const event = { id: 'e', sequence: 3, text: 'hello', mentions: ['b'], author: { kind: 'user' } };
  const options = { bot, liveBot: bot, room, roomId: room.id, batch: [{ event_id: 'e', event }],
    eventIds: ['e'], snapshot: { messages: [] }, model };
  const first = buildFastReadRequest(intake, options);
  assert.equal(parse(first.messages.at(-1)).pending_mentions.e[0].name, 'B');
  const { room_tasks, open_prompts } = parse(first.messages.at(-1)).state;
  assert.deepEqual(open_prompts.map(p => p.message_id), ['question']);
  assert.deepEqual(room_tasks.map(t => [t.id, t.gate_id, t.steps.map(s => s.id)]), [['current', 'gate', ['kept']]]);
  const track = { ...first.trackPlan, lastUsedMs: Date.now(), turns: 1, history: [] };
  assert.equal(buildFastReadRequest(intake, { ...options, track }).trackPlan.reuse, true);
  assert.equal(buildFastReadRequest(intake, { ...options, track, room: { ...room, revision: 2 } }).trackPlan.reuse, false);
});

test('room work facts keep pending questions, static capabilities and live status in order', () => {
  const platform = {
    store: { get: () => bot }, room: { listOpenPrompts: () => [{ message_id: 'q', preview: 'why' }] },
    engines: { list: () => [{ id: 'agent', available: true }, { id: 'off', available: false }] },
  };
  const facts = roomWorkFacts(platform, { conversation: {}, actor, room, taskRoomId: 'r' }).map(parse);
  assert.deepEqual(facts.map(f => f.type), ['room_open_prompts', 'workbench_static', 'workbench_live']);
  assert.equal(facts[0].prompts[0].message_id, 'q');
  assert.deepEqual(facts[2].engines, [{ id: 'agent', status: 'ready' }]);
});

test('context drops revoked inputs, redacts wait results and includes pressure at exactly half capacity', async () => {
  const dropped = [];
  const runtime = {
    platform: { executions: { directWork: () => [] }, store: { get: () => bot } },
    routeReady: () => true, discard: (_, routes, why) => dropped.push([routes[0].id, why]), collectSelfClones: () => [],
  };
  const inbox = {
    run: () => ({ pending_event_ids: ['drop', 'wait'], processed_event_ids: [] }),
    event: id => ({ id, type: 'other', text: 'private', time: '2026-01-01' }),
    list: (_, __, id) => [{ id, run_id: 'run', state: 'pending', wait_id: id === 'wait' ? 'w' : null }],
    calls: () => [], conversation: () => ({ last_input_tokens: 50 }),
  };
  const result = await contextBoundary(runtime, { inbox, conversation: { kind: 'direct', space: { kind: 'bot', id: 'b' } },
    binding: { model: { context_window: 100 } }, runId: 'run', context: () => ({ actor }),
    view: () => ({ canReadEvent: () => false, unfinished_calls: [] }) });
  assert.deepEqual(dropped, [['drop', 'access_revoked']]);
  assert.equal(result.current[0].result_access, 'revoked');
  assert.ok(!JSON.stringify(result).includes('private'));
  assert.equal(parse(result.facts.at(-1)).usage_ratio, 0.5);
});
