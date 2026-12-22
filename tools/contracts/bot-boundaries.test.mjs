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
  const event = { id: 'e', sequence: 3, text: 'hello', mentions: ['b'], author: { kind: 'user' } };
  const options = { bot, liveBot: bot, room, roomId: room.id, batch: [{ event_id: 'e', event }],
    eventIds: ['e'], snapshot: { messages: [] }, model };
  const first = buildFastReadRequest(intake, options);
  assert.equal(parse(first.messages.at(-1)).pending_mentions.e[0].name, 'B');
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
