// This entry is copied beside capabilities/ in the disposable image.
import { randomUUID } from 'node:crypto';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { AsyncLocalStorage } from 'node:async_hooks';
import { basename, join } from 'node:path';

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

// Both platform jobs resolve the same product role binding. At the fixture boundary,
// route only the other background job to its own scripted SDK connection. The selected
// job retains the model that the product resolved. Async context identifies its fetch
// even when a foreground or another background request is pending at the same time.
const scope = new AsyncLocalStorage();
async function scopeModelRequests(background) {
  const { ModelProvider } = await import('./bot/src/agent/provider.mjs');
  const { bindModel, boundModel } = await import('./bot/src/agent/model.mjs');
  const stream = ModelProvider.prototype.stream;
  ModelProvider.prototype.stream = function(model, context, options) {
    const { botId, purpose, runId, roomId, sessionId } = options?.usageContext || {};
    if (botId === 'platform-observer' || botId === 'platform-dreamer') {
      const expected = botId === 'platform-observer' ? 'task_observer' : 'room_dream';
      if (purpose !== expected || model.provider !== background.shared) throw new Error('Unexpected background model binding for ' + botId + '/' + purpose);
      const id = background.purposes[purpose];
      if (id !== background.shared) model = boundModel(this.config, bindModel(this.config, { connection_id: id }, 'task_observer'));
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

process.once('message', async ({ dataRoot, token, baseUrl, workspaces, background }) => {
  try {
    restrictPrograms(dataRoot, workspaces);
    await scopeModelRequests(background);
    if (baseUrl) budgetProvider(baseUrl);
    const { startGateway } = await import('./capabilities/gateway/index.mjs');
    const gateway = await startGateway({ dataRoot, token, releaseRoot: import.meta.dirname });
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
