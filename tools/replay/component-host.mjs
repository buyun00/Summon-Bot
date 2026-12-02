// Copied beside the product modules and executed under the synthetic instance UID.
import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:net';

let service, dropAck = false;
function observeTunnel() {
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function(data) {
    if (dropAck && typeof data === 'string') {
      let frame;
      try { frame = JSON.parse(data); } catch {}
      if (frame?.type === 'hook.deliver.ack' && frame.ok === true && frame.deliveryId) {
        dropAck = false;
        process.send({ dropped: { deliveryId: frame.deliveryId, status: frame.status } });
        this.close(1000, 'Replay acknowledgement loss');
        return;
      }
    }
    return send.call(this, data);
  };
}
process.on('message', async ({ id, action, options }) => {
  try {
    let result = {};
    if (action === 'startHub') {
      const { startRelayServer } = await import('./relay/src/server.mjs');
      service = await startRelayServer({ ...options, host: '127.0.0.1', trustProxy: false });
      result = { url: service.url, invite: service.bootstrapInvite };
    } else if (action === 'startWeb') {
      const { hubUrl, armed, ...web } = options;
      const config = join(web.dataRoot, 'config', 'relay.json');
      try { await access(config); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await writeFile(config, JSON.stringify({ hubUrl: hubUrl || 'http://127.0.0.1:1' }), { flag: 'wx', mode: 0o600 });
      }
      dropAck = Boolean(armed);
      observeTunnel();
      if (web.gameExports?.length) {
        if (!web.port) {
          const listener = createServer();
          await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
          web.port = listener.address().port;
          await new Promise(resolve => listener.close(resolve));
        }
        web.gameExports = web.gameExports.map(game => ({ ...game, origin: 'http://127.0.0.1:' + web.port }));
      }
      const { startWeb } = await import('./web/backend/server.mjs');
      service = await startWeb({ ...web, host: '127.0.0.1' });
      result = { url: service.url };
    } else if (action === 'dropNextHookAck') dropAck = true;
    else if (action === 'close') await service?.close();
    else throw new Error('Unknown component action ' + action);
    process.send({ id, result }, () => { if (action === 'close') process.exit(0); });
  } catch (error) { process.send({ id, error: error.message }); }
});
