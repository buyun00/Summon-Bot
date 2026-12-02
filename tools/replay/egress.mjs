import net from 'node:net';

export function tunnel(server, connect) {
  return net.createServer(inbound => {
    const outbound = net.connect(connect);
    inbound.on('error', () => outbound.destroy());
    outbound.on('error', () => inbound.destroy());
    inbound.on('close', () => outbound.destroy());
    outbound.on('close', () => inbound.destroy());
    inbound.pipe(outbound).pipe(inbound);
  }).listen(server);
}
// Only this sidecar has an external network. TLS and provider credentials stay with the SDK.
if (import.meta.main) {
  process.umask(0o077);
  tunnel('/egress/provider.sock', { host: process.argv[2], port: Number(process.argv[3]) });
}
