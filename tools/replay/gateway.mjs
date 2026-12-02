// This entry is copied beside capabilities/ in the disposable image.
import { startGateway } from './capabilities/gateway/index.mjs';

process.once('message', async ({ dataRoot, token }) => {
  try {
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
