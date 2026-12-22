import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

const CHUNK_REQ = 1;
const CHUNK_RES = 2;
const CHUNK_SIZE = 64 * 1024;

const hopHeaders = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'cookie', 'authorization',
]);

function encodeBinaryChunk(kind, streamId, payload) {
  const buf = Buffer.allocUnsafe(5 + payload.length);
  buf[0] = kind;
  buf.writeUInt32BE(streamId, 1);
  payload.copy(buf, 5);
  return buf;
}

export async function forwardHubHook(msg, deliveryId, targetId, gatewayUrl, gatewayToken, sendJson) {
  const target = new URL(`/api/webhooks/${encodeURIComponent(targetId)}/ingest`, gatewayUrl);
  const headers = {
    Authorization: `Bearer ${gatewayToken}`,
    'X-Summon-Hub-Verified': '1',
    'X-Summon-Hook-Source': msg.source === 'hub_replay' ? 'hub_replay' : 'hub',
    'Content-Type': msg.contentType || 'application/json',
    Accept: 'application/json',
  };
  if (typeof msg.idempotencyKey === 'string' && msg.idempotencyKey) {
    headers['X-Idempotency-Key'] = msg.idempotencyKey;
  }
  if (typeof msg.queuedAt === 'string' && msg.queuedAt) {
    headers['X-Summon-Queued-At'] = msg.queuedAt;
  }
  try {
    const payloadBuf = typeof msg.bodyBase64 === 'string' && msg.bodyBase64.length
      ? Buffer.from(msg.bodyBase64, 'base64')
      : Buffer.alloc(0);
    const res = await fetch(target, {
      method: 'POST',
      headers,
      body: payloadBuf,
      signal: AbortSignal.timeout(25_000),
    });
    const body = await res.json().catch(() => ({}));
    sendJson({
      type: 'hook.deliver.ack',
      deliveryId,
      status: res.status,
      ok: res.ok,
      body,
    });
  } catch {
    sendJson({
      type: 'hook.deliver.ack',
      deliveryId,
      status: 502,
      ok: false,
      body: { error: '本机网关暂不可达', code: 'gateway_unreachable' },
    });
  }
}

export function startHttpTunnel(msg, path, streamId, { gatewayUrl, gatewayToken, streams, sendJson, sendBinary }) {
  const target = new URL(path, gatewayUrl);
  const headers = { Authorization: `Bearer ${gatewayToken}` };
  for (const [k, v] of Object.entries(msg.headers || {})) {
    const lower = k.toLowerCase();
    if (hopHeaders.has(lower)) continue;
    headers[k] = v;
  }

  const reqFn = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const req = reqFn(target, { method: msg.method || 'GET', headers }, incoming => {
    const resHeaders = {};
    for (const [k, v] of Object.entries(incoming.headers)) {
      const lower = k.toLowerCase();
      if (hopHeaders.has(lower) || lower === 'set-cookie' || v === undefined) continue;
      resHeaders[k] = Array.isArray(v) ? v.join(', ') : v;
    }
    const hasBody = (msg.method || 'GET') !== 'HEAD' && incoming.statusCode !== 204 && incoming.statusCode !== 304;
    sendJson({
      type: 'http.res.start',
      streamId,
      status: incoming.statusCode || 502,
      headers: resHeaders,
      hasBody,
    });
    if (!hasBody) {
      incoming.resume();
      streams.delete(streamId);
      return;
    }
    incoming.on('data', chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      for (let offset = 0; offset < buf.length; offset += CHUNK_SIZE) {
        const slice = buf.subarray(offset, Math.min(buf.length, offset + CHUNK_SIZE));
        sendBinary(encodeBinaryChunk(CHUNK_RES, streamId, slice));
      }
    });
    incoming.on('end', () => {
      streams.delete(streamId);
      sendJson({ type: 'http.res.end', streamId });
    });
    incoming.on('error', () => {
      streams.delete(streamId);
      sendJson({ type: 'http.res.error', streamId, status: 502, error: '本机网关响应中断', code: 'gateway_stream_error' });
    });
  });

  req.on('error', () => {
    streams.delete(streamId);
    sendJson({ type: 'http.res.error', streamId, status: 502, error: '本机网关不可达', code: 'gateway_unreachable' });
  });

  streams.set(streamId, { req, ended: false });
  if (!msg.hasBody) {
    streams.get(streamId).ended = true;
    req.end();
  }
}

export function receiveTunnelChunk(streams, buf) {
  if (buf.length < 5) return;
  const kind = buf[0];
  const streamId = buf.readUInt32BE(1);
  if (kind !== CHUNK_REQ) return;
  const entry = streams.get(streamId);
  if (!entry || entry.ended) return;
  const payload = buf.subarray(5);
  entry.req.write(payload);
}

export function streamAvatar(req, res, target, userToken) {
  const reqFn = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const outgoing = reqFn(target, {
    method: req.method,
    headers: { Authorization: `Bearer ${userToken}` },
  }, incoming => {
    const responseHeaders = Object.fromEntries(
      Object.entries(incoming.headers).filter(([k]) => !hopHeaders.has(k.toLowerCase()) && k.toLowerCase() !== 'set-cookie'),
    );
    responseHeaders['X-Content-Type-Options'] = 'nosniff';
    res.writeHead(incoming.statusCode || 502, responseHeaders);
    if (req.method === 'HEAD') { incoming.resume(); res.end(); return; }
    incoming.on('error', () => res.destroy());
    incoming.pipe(res);
  });
  outgoing.once('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: '中枢头像暂不可达' }));
    } else res.destroy();
  });
  outgoing.setTimeout(15_000, () => outgoing.destroy(new Error('Hub avatar timeout')));
  res.once('close', () => outgoing.destroy());
  outgoing.end();
}

export function streamNodeHttp(req, res, target, userToken, timeoutMs) {
  const writes = !['GET', 'HEAD'].includes(req.method);
  const headers = {
    Authorization: `Bearer ${userToken}`,
    Accept: req.headers.accept || '*/*',
  };
  if (typeof req.headers['x-summon-protocol'] === 'string') headers['X-Summon-Protocol'] = req.headers['x-summon-protocol'];
  if (typeof req.headers['x-summon-client-id'] === 'string') headers['X-Summon-Client-Id'] = req.headers['x-summon-client-id'];
  if (writes && req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
  if (writes && req.headers['content-length']) headers['Content-Length'] = req.headers['content-length'];
  if (writes && typeof req.headers['x-attachment-name'] === 'string') headers['X-Attachment-Name'] = req.headers['x-attachment-name'];

  const reqFn = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const outgoing = reqFn(target, { method: req.method, headers }, incoming => {
    const responseHeaders = Object.fromEntries(
      Object.entries(incoming.headers).filter(([k]) => !hopHeaders.has(k.toLowerCase()) && k.toLowerCase() !== 'set-cookie'),
    );
    responseHeaders['Cache-Control'] = 'private, no-store, no-transform';
    responseHeaders['X-Content-Type-Options'] = 'nosniff';
    res.writeHead(incoming.statusCode || 502, responseHeaders);
    incoming.on('error', () => res.destroy());
    incoming.pipe(res);
  });
  outgoing.once('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: '远程节点暂不可达', code: 'remote_node_unreachable' }));
    } else {
      res.destroy();
    }
  });
  outgoing.setTimeout(timeoutMs, () => outgoing.destroy(new Error('Remote node request timed out')));
  req.once('error', error => outgoing.destroy(error));
  res.once('close', () => outgoing.destroy());
  if (writes) req.pipe(outgoing);
  else outgoing.end();
}
