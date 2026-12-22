import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// The transport is scripted at the connection boundary. Payload, usage and event handling stay real.
const connections = `
  export const modelConnection = config => config;
  export const connectionRuntime = config => ({ models: { streamSimple: config.script } });
  export const modelError = text => text;
  export const officialDeepSeekCompletions = () => false;
  export const supportsOpenAIRoomCache = () => true;
  export const isOpenCodeGoConnection = () => false;
`;
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    if (ctx.parentURL?.includes('/bot/src/agent/provider') && specifier === './connections.mjs') {
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(connections) };
    }
    return next(specifier, ctx);
  },
});
const { ModelProvider } = await import('../../bot/src/agent/provider.mjs');
hooks.deregister();

const model = { provider: 'test', id: 'configured', api: 'openai-codex-responses', contextWindow: 4096 };
const speed = { requestedSpeed: 'fast', settingId: 's', revision: 3, wireParam: 'service_tier', wireValue: 'priority' };

test('provider joins Codex usage with the active speed, wire payload and terminal event', async () => {
  const calls = [], records = [], results = [];
  const provider = new ModelProvider({
    id: 'local', kind: 'codex',
    onSpeedInFlight: (setting, _, active) => calls.push([setting, active]),
    onSpeedResult: info => results.push(info),
    recordUsage: rec => records.push(structuredClone(rec)),
    async *script(wire, _, opts) {
      const sent = await opts.onPayload({ model: wire.id, input: [], max_output_tokens: 128 }, wire);
      calls.push(sent.service_tier);
      await opts.onProviderStreamEvent({ type: 'response.completed', response: {
        service_tier: 'default', usage: { input_tokens: 18, output_tokens: 3, total_tokens: 21 },
      } }, wire);
      yield { type: 'done', reason: 'stop', message: { content: [], stopReason: 'stop' } };
    },
  });
  const stream = provider.stream(model, { messages: [] }, {
    beforeFetch: () => calls.push('authorize'), maxTokens: 128, inferenceSpeed: speed,
  });
  const result = await stream.result();
  // The SDK resolves its result before the generator returns and releases the speed lease.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(result.stopReason, 'stop', result.errorMessage);
  assert.deepEqual(calls, [['s', true], 'authorize', 'priority', ['s', false]]);
  assert.equal(records[0].status, 'pending');
  assert.equal(records.at(-1).status, 'succeeded');
  assert.equal(records.at(-1).totalTokens, 21);
  assert.deepEqual([result.generationBudget.input, result.generationBudget.output], [18, 3]);
  assert.equal(results.length, 1);
  assert.equal(results[0].reportedWireValue, 'priority');
  assert.equal(results[0].rawReportedWireValue, 'default');
  assert.equal(provider.controllers.size, 0);
});

test('provider cancels an active request once and does not report a speed failure', async () => {
  const records = [], results = [];
  const provider = new ModelProvider({
    id: 'local', kind: 'codex', recordUsage: rec => records.push(rec.status), onSpeedResult: r => results.push(r),
    async *script(_, __, options) {
      await Promise.resolve();
      options.signal.throwIfAborted();
      yield { type: 'done', reason: 'stop', message: { content: [], stopReason: 'stop' } };
    },
  });
  const stream = provider.stream(model, { messages: [] }, { inferenceSpeed: speed });
  provider.stop();
  assert.equal((await stream.result()).stopReason, 'aborted');
  assert.deepEqual(records, ['pending', 'cancelled']);
  assert.deepEqual(results, []);
  assert.equal(provider.controllers.size, 0);
});
