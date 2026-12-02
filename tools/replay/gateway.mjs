// This entry is copied beside capabilities/ in the disposable image.
import { startGateway } from './capabilities/gateway/index.mjs';
import { randomUUID } from 'node:crypto';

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

process.once('message', async ({ dataRoot, token, baseUrl }) => {
  try {
    if (baseUrl) budgetProvider(baseUrl);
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
