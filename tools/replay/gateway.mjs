// This entry is copied beside capabilities/ in the disposable image.
import { randomUUID } from 'node:crypto';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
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
        process.send({ authorize: id });
        await gate.promise;
      } finally { pending.delete(id); }
    }
    return fetch(input, init);
  };
}

process.once('message', async ({ dataRoot, token, baseUrl, workspaces }) => {
  try {
    restrictPrograms(dataRoot, workspaces);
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
