// This entry is copied beside capabilities/ in the disposable image.
import { randomUUID } from 'node:crypto';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { AsyncLocalStorage } from 'node:async_hooks';
import { basename, join } from 'node:path';
import { visionReply } from './vision-fixture.mjs';

// The scenarios declare exactly one executable bridge. Keep the actual ExecRunner launch
// for that bridge, and record other program launches before any child is created.
function restrictPrograms(dataRoot, workspaces) {
  const bridge = join(dataRoot, 'engines', 'codex', 'replay-engine.mjs');
  const spawn = childProcess.spawn;
  const deny = program => {
    process.send({ deniedProgram: basename(String(program)).slice(0, 100) });
    throw new Error('Undeclared external program in replay');
  };
  childProcess.spawn = (file, args, options) => {
    if (file === process.execPath && args?.length === 1 && args[0] === bridge && !options?.shell && workspaces.includes(options.cwd))
      return spawn(file, args, options);
    return deny(file);
  };
  for (const name of ['exec','execFile','execSync','execFileSync','spawnSync','fork'])
    childProcess[name] = () => deny(name);
  syncBuiltinESMExports();
}

// The observer and dreamer have independent product bindings. Check the original
// model before the SDK fetch, including concurrent background requests.
const scope = new AsyncLocalStorage();
async function scopeModelRequests(background) {
  const { ModelProvider } = await import('./bot/src/agent/provider.mjs');
  const { bindModel, boundModel } = await import('./bot/src/agent/model.mjs');
  const stream = ModelProvider.prototype.stream;
  ModelProvider.prototype.stream = function(model, context, options) {
    const { botId, purpose, runId, roomId, sessionId } = options?.usageContext || {};
    if (['reflection', 'reflection_shadow'].includes(purpose) && botId === 'platform-reflection' && model.provider !== background.purposes.reflection)
      throw new Error('Scheduler reflection did not use the configured reflection model');
    // Gate clarification shares the observer connection, but is never a paid observer turn.
    if (purpose === 'fast_read' && !botId && model.provider === background.shared && context.messages?.some(m =>
      m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('你是 Summon Bot 阶段门禁放行核验器'))) {
      model = boundModel(this.config, bindModel(this.config, { connection_id: 'global-gate' }, 'fast_read'));
    }
    if (botId === 'platform-observer' || botId === 'platform-dreamer') {
      const expected = botId === 'platform-observer' ? 'task_observer' : 'room_dream';
      if (purpose !== expected || model.provider !== background.purposes[expected]) throw new Error('Unexpected background model binding for ' + botId + '/' + purpose);
    }
    return scope.run({ botId, purpose, runId, roomId, sessionId, connectionId: model.provider }, () => stream.call(this, model, context, options));
  };
}

// Authorize the SDK's actual paid HTTP attempts, including transport retries. Pass the original
// request and response through untouched. Neither the URL credentials nor the body go over IPC.
function budgetProvider(baseUrl) {
  const destination = new URL(baseUrl.replace(/\/+$/, '') + '/chat/completions');
  const fetch = globalThis.fetch;
  const pending = new Map();
  process.on('message', message => {
    const request = pending.get(message?.permit);
    if (request) message.ok ? request.resolve() : request.reject(new Error('Replay provider budget or binding refused'));
  });
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin === destination.origin) {
      if (url.href !== destination.href || (init?.method || input.method) !== 'POST') throw new Error('Undeclared live provider endpoint');
      // A setup vision check has no actor or usage row. Answer only the exact local
      // canary, without making a real preflight request or counting it as inference.
      if (!scope.getStore() && typeof init?.body === 'string') {
        const payload = JSON.parse(init.body);
        const answer = visionReply(payload);
        if (answer !== null) {
          const chunk = { id: 'fixture-vision-' + randomUUID(), object: 'chat.completion.chunk',
            model: payload.model, created: Math.floor(Date.now() / 1000),
            choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: 'stop' }] };
          process.send({ fixtureVision: true });
          return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } });
        }
      }
      const id = randomUUID(), gate = Promise.withResolvers();
      pending.set(id, gate);
      try {
        process.send({ authorize: id, scope: scope.getStore() });
        await gate.promise;
      } finally { pending.delete(id); }
    }
    return fetch(input, init);
  };
}

async function waitForDreams(dream) {
  while (dream.activeList().length) await new Promise(resolve => setTimeout(resolve, 10));
}

// Replay-only clock boundary. Use actual public messages and the regular Dreamer
// and scheduler; never inject a claim, a decision, a task or a delivery record.
async function idleStep(platform, message) {
  if (message.action === 'finalize') {
    const roomId = message.roomId;
    const latest = platform.room.lastSavedMessage.get(roomId);
    const summary = platform.store.get('room-public-history', roomId) || null;
    const snapshot = latest && platform.room.publicHistoryForPlatform(roomId, latest, summary);
    const dream = platform.runtime.roomDreamer;
    const anchors = dream.collectActiveAnchors(roomId);
    if (!snapshot?.messages?.length || anchors.active_tasks.length || anchors.active_sessions.length ||
        dream.isBusyFor('digest', roomId)) throw new Error('Expected an idle fixture room with unprocessed history');
    const result = platform.attentionScheduler.tickDreamTensions(Date.now() + 21 * 60_000);
    if (!result.dispatched) throw new Error('Idle history did not trigger a dream');
    await waitForDreams(dream);
    const saved = platform.store.get('room-public-history', roomId);
    if (saved?.through !== snapshot.messages.at(-1).id) throw new Error('Idle dream did not consume the fixture history');
    return { room: roomId, messages: snapshot.messages.length };
  }
  if (message.action !== 'scan' || !Number.isSafeInteger(message.at)) throw new Error('Invalid scheduler checkpoint');
  const result = platform.attentionScheduler.tick(message.at);
  await waitForDreams(platform.runtime.roomDreamer);
  await Promise.all([...platform.runtime.reflection.active.values()].map(entry => entry.done));
  return { at: message.at, ...result };
}

process.once('message', async ({ dataRoot, token, baseUrl, workspaces, background, idleDriver }) => {
  try {
    restrictPrograms(dataRoot, workspaces);
    await scopeModelRequests(background);
    if (baseUrl) budgetProvider(baseUrl);
    const { startGateway } = await import('./capabilities/gateway/index.mjs');
    const gateway = await startGateway({ dataRoot, token, releaseRoot: import.meta.dirname });
    if (idleDriver && !baseUrl) process.on('message', async message => {
      if (!message?.idleStep) return;
      try {
        const result = await idleStep(gateway.platform, message);
        process.send({ idleReply: message.idleStep, result });
      } catch (error) {
        process.send({ idleReply: message.idleStep, error: error.message });
      }
    });
    process.send({ url: gateway.url });
    process.on('message', async action => {
      if (action !== 'close') return;
      await gateway.close();
      process.exit(0);
    });
  } catch (error) {
    process.send({ error: error.message });
    process.exitCode = 1;
    process.disconnect();
  }
});
