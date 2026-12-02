import net from 'node:net';

export function tunnel(server, connect) {
  const clients = new Set();
  let held = false;
  const listener = net.createServer(inbound => {
    clients.add(inbound);
    const outbound = net.connect(connect);
    inbound.on('error', () => outbound.destroy());
    outbound.on('error', () => inbound.destroy());
    inbound.on('close', () => { clients.delete(inbound); outbound.destroy(); });
    outbound.on('close', () => inbound.destroy());
    inbound.pipe(outbound).pipe(inbound);
    if (held) inbound.pause();
  }).listen(server);
  listener.hold = value => {
    held = value;
    for (const socket of clients) {
      if (value) socket.pause();
      else socket.resume();
    }
  };
  return listener;
}
// Only this sidecar has an external network. TLS and provider credentials stay with the SDK.
if (import.meta.main) {
  process.umask(0o077);
  tunnel('/egress/provider.sock', { host: process.argv[2], port: Number(process.argv[3]) });
}
