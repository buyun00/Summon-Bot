import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

const script = { turns: [], requests: [], outcomes: [] };
class ScriptedAgent {
  constructor(options) { this.options = options; }
  subscribe(fn) { this.on = fn; return () => { script.unsubscribed = true; }; }
  async prompt() {
    const { context } = await this.prepareRequest({ context: { messages: [] } });
    script.requests.push(context);
    await this.beforeToolCall();
    await this.options.streamFn(this.options.initialState.model, context, {});
    const message = script.turns.shift();
    this.on({ type: 'message_end', message });
    script.outcomes.push(await this.finishTurn({ message, toolResults: [] }));
  }
}

// Keep the real turn orchestration, projection, token accounting, calls and stream lifecycle.
// Isolate the model SDK and inputs that normally come from a running installation.
globalThis.ScriptedAgent = ScriptedAgent;
const overrides = new Map([
  ['@earendil-works/pi-agent-core', 'export const Agent = globalThis.ScriptedAgent;'],
  ['/folders.mjs', 'export const collectBotContextBundle = () => ({});'],
  ['/user-profile.mjs', "export const userDisplayName = () => 'User';"],
  ['/system-prompt.mjs', "export const buildSystemSections = () => ({ shared: 'policy', identity: 'bot' });"],
  ['/prompt-context.mjs', "export const collectPromptContext = () => ({ newFacts: [], duty: '', currentFolderBundle: {} });"],
  ['/turn-tools.mjs', 'export const getPiWatch = () => null, createTurnTools = () => ({ tools: [], refreshToolProgress() {}, isPiToolsExhausted: () => false });'],
  ['/model.mjs', "export const boundModel = (_, model) => model, lowestThinkingLevel = () => 'off', auxiliaryOutputBudget = () => 512;"],
]);
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    if (ctx.parentURL?.includes('/bot/src/agent/')) {
      for (const [suffix, source] of overrides) {
        if (specifier.endsWith(suffix)) return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
      }
    }
    return next(specifier, ctx);
  },
});
const { BotEngine } = await import('../../bot/src/agent/engine.mjs');
hooks.deregister();
delete globalThis.ScriptedAgent;

function fixture() {
  const records = [], waits = [], leases = [], messages = [], run = { id: 'run' };
  const platform = {
    context: ctx => ctx,
    acquireModel: () => ({ id: 'charge', finish: info => leases.push(info) }),
    currentRoomActivitySeq: () => 12,
  };
  const engine = Object.assign(Object.create(BotEngine.prototype), {
    model: {}, platform, emit() {}, clean: Object.assign(value => value, { error: value => value }),
    provider: { stream: (_, ctx, options) => ({
      result: () => options.beforeFetch().then(() => ({ stopReason: 'stop', generationBudget: { input: 7, output: 4 } })),
    }) },
  });
  const model = { id: 'test', input: ['text'], contextWindow: 32_768, maxTokens: 1024 };
  const conversation = { id: 'conversation', bot_id: 'bot', kind: 'direct', created_at: '2026-01-02' };
  const inbox = {
    store: { putRecord: (_, item) => records.push(item), getRecord: () => null, transaction: fn => fn() },
    attachReturnWaits: (_, __, items) => waits.push(items),
    transcript: () => [], calls: () => [], conversation: () => conversation, run: () => run,
    putConversation: patch => Object.assign(conversation, patch), putRun: patch => Object.assign(run, patch),
    append: (_, message) => messages.push(message), recordInjection: (_, ids) => { run.injected = ids; },
  };
  const job = {
    inbox, runId: run.id, conversation, binding: { model }, signal: new AbortController().signal,
    ownRunSendCallIds: new Set(), ownRunActivityCallIds: new Set(), check() {}, checkInstallation() {},
    context: () => ({ actor: { id: 'bot' }, origin: { conversation_id: 'conversation', event_ids: ['e'] } }),
    view: () => ({ view_revision: 'v' }), hasNewInput: () => false,
    finishInput() { this.finished = true; },
    refresh: async () => ({ current: [{ type: 'message', id: 'e', text: 'hi', author: { kind: 'user' } }],
      view_revision: 'v', facts: [], history: [] }),
  };
  const invoke = (name, args) => engine.invoke(job, name, 'tool', args, job.signal, model);
  const stream = (options = {}) => engine.stream(job, model, { messages: [] }, options, 100, 'conversation');
  return { engine, model, platform, job, records, waits, leases, invoke, stream, messages, run };
}

test('a full synthetic turn injects once, saves the authorized response and releases its model lease', async () => {
  const { engine, job, run, leases, messages } = fixture();
  script.turns.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'done' }],
    generationBudget: { input: 7 }, responseId: 'response', model: 'test' });
  const result = await engine.execute(job);
  assert.deepEqual(result, { eventIds: ['e'], text: 'done', model: 'test', response_id: 'response' });
  assert.deepEqual(run.injected, ['e']);
  assert.deepEqual(run.model_outcome, result);
  assert.equal(run.model_outcome_uses_view, 'v');
  assert.equal(messages.at(-1).view_revision, 'v');
  assert.equal(script.requests[0].messages[0].content, 'policy\n\nbot');
  assert.equal(job.conversation.last_input_tokens, 7);
  assert.equal(job.finished, true);
  assert.equal(script.unsubscribed, true);
  assert.deepEqual(leases, [{ tokens: 11, outcome: 'stop' }]);
});

test('a send records submitting before completion, own activity, cursor and live waits', async () => {
  const { job, records, waits, platform, invoke } = fixture();
  Object.assign(job.conversation, { kind: 'room', space: { kind: 'room', id: 'room' } });
  platform.invoke = (_, __, ctx) => ({
    call_id: ctx.call_id, message: { id: 'sent', sequence: 9 }, wait_refs: [{ status: 'waiting' }, { status: 'cancelled' }],
  });
  const result = await invoke('send', { text: 'ok' });
  assert.deepEqual(records.map(r => r.state), ['prepared', 'submitting', 'submitted']);
  assert.deepEqual(waits, [[{ status: 'waiting' }]]);
  assert.equal(job.seenRoomActivitySeq, 12);
  assert.equal(job.seenRoomSequence, 9);
  assert.ok(job.ownRunSendCallIds.has(records[0].id));
  assert.ok(job.ownRunActivityCallIds.has(records[0].id));
  assert.equal(job.inToolCall, false);
  assert.match(JSON.stringify(result), /message_id/);
});

test('same-bot conversation read stays local', async () => {
  const { platform, invoke, records } = fixture();
  platform.runtime = { inspectCloneInternal: () => ({ local: true }) };
  await invoke('read', { ref: { kind: 'conversation', id: 'conversation' } });
  assert.equal(records.at(-1).state, 'completed');
  assert.deepEqual(records.at(-1).result, { local: true });
});

for (const [status, expected] of [[403, 'failed'], [503, 'unknown']]) {
  test('tool error ' + status + ' persists ' + expected + ' and clears the activity flag', async () => {
    const { platform, invoke, records, job } = fixture();
    platform.invoke = () => { throw Object.assign(Error('refused'), { status }); };
    await invoke('find', {});
    assert.equal(records.at(-1).state, expected);
    assert.equal(job.inToolCall, false);
  });
}

test('stream rechecks the authorized view and model capabilities before charging', async () => {
  const { model, stream, leases } = fixture();
  await assert.rejects(stream({ neededView: 'old' }), { code: 'access_changed' });
  model.visionStatus = 'unsupported';
  await assert.rejects(stream(), { code: 'vision_unsupported_for_chat' });
  assert.deepEqual(leases, []);
});

test('a synchronous provider failure releases the active stream and lease', async () => {
  const { engine, stream, job, leases } = fixture();
  engine.provider.stream = () => { throw Error('offline'); };
  await assert.rejects(stream(), /offline/);
  assert.equal(job.activeStream, null);
  assert.deepEqual(leases, [{ outcome: 'failed' }]);
});

test('fit preserves system and tail, rejects even after pruning when a fixed prompt is too large', async () => {
  const { engine, job } = fixture();
  const system = { role: 'system', content: 'system' }, tail = { role: 'user', content: 'tail' };
  const fit = budget => engine.fit(job, null, system, [], [], [tail], budget, {});
  assert.deepEqual(await fit(1024), [system, tail]);
  await assert.rejects(fit(0), { code: 'context_limit' });
});

function roomTurn() {
  const f = fixture();
  Object.assign(f.job.conversation, { kind: 'room', space: { kind: 'room', id: 'r' } });
  f.job.inbox.compactedPrefix = () => null;
  f.job.inbox.hasOpenWaits = () => false;
  return f;
}

test('an unsent long room response prompts a follow-up without finishing the user input', async () => {
  const { engine, job } = roomTurn();
  script.turns.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'details '.repeat(10) }] });
  await engine.execute(job);
  assert.deepEqual(script.outcomes.at(-1), { action: 'continue' });
  assert.equal(job.finished, undefined);
});

test('a delivered room send with end_turn finishes without requiring another model message', async () => {
  const { engine, job, run } = roomTurn();
  job.inbox.calls = () => [{ tool: 'send', model_call_id: 'sent', state: 'completed', result: { message: { id: 'm' } } }];
  script.turns.push({ role: 'assistant', stopReason: 'toolUse',
    content: [{ type: 'toolCall', name: 'send', id: 'sent', arguments: { end_turn: true } }] });
  const outcome = await engine.execute(job);
  assert.equal(job.finished, true);
  assert.deepEqual(script.outcomes.at(-1), { action: 'end' });
  assert.deepEqual(outcome, run.model_outcome);
});

test('provider errors and interrupted streams retain the original runtime failure classification', async () => {
  for (const [detail, code] of [
    [{ providerFault: { code: 'quota_exhausted' } }, 'quota_exhausted'],
    [{ transportFailure: { retryable: true } }, 'model_transport_interrupted'],
    [{}, 'model_response_incomplete'],
  ]) {
    const { engine, job } = fixture();
    script.turns.push({ role: 'assistant', stopReason: 'error', content: [], ...detail });
    await assert.rejects(engine.execute(job), { code });
  }
});

test('inbound image limits preserve text and recheck file revisions before fetch', async () => {
  const { engine, job, model, platform } = fixture();
  model.input.push('image');
  const checked = [], loaded = [];
  platform.files = {
    loadAttachmentImage: async id => {
      loaded.push(id);
      return { image: { type: 'image', data: id }, refRecord: { id } };
    },
    verifyModelImage: async ref => { checked.push(ref.id); return true; },
  };
  const currentInboundEvents = ['a', 'b'].map(id => ({
    id, type: 'message', attachments: Array.from({ length: 5 }, (_, i) => ({ id: id + i, name: 'photo.png' })),
  }));
  const messages = ['a', 'a', 'b'].map(id => ({ role: 'user', public_event_id: id, content: [{ type: 'text', text: id }] }));
  let captured;
  engine.provider.stream = (_, context, options) => {
    captured = context.messages;
    return { result: () => options.beforeFetch().then(() => ({ stopReason: 'stop' })) };
  };
  await engine.stream(job, model, { messages }, { currentInboundEvents }, 100, 'conversation');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(loaded, ['a0', 'a1', 'a2', 'a3', 'b0', 'b1']);
  assert.deepEqual(checked, loaded);
  assert.deepEqual(captured.map(m => m.content.at(-1).text), ['a', 'a', 'b']);
  assert.equal(captured[1], messages[1]);
  assert.equal(messages[0].content.length, 1);
});
