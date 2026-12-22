import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { serveClientReleases } from './releases.mjs';
import { createWebAuth } from './auth.mjs';
import { matchesOrigin, originForHost, instanceOrigin } from './origins.mjs';
import { instanceProof } from './instance-probe.mjs';
import { createGameExports, gamePrefix } from './game-exports.mjs';
import { RelayConnector } from './relay-connector.mjs';
import { frontendAssets as assets } from './frontend-assets.mjs';

const defaultFrontend = fileURLToPath(new URL('../frontend/', import.meta.url));
const hopHeaders = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const json = (res, status, value) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store, no-transform', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(value));
};

/** The Web process owns only HTTP/static assets. Business state and Agents stay outside. */
export async function startWeb({ host = '127.0.0.1', port = 8787, dataRoot, getRemoteOrigins = async () => [], frontendRoot = defaultFrontend,
  gatewayUrl, gatewayToken, accessToken, clientReleaseRoot, webRelease, gameExports, requestTimeoutMs = 120000 } = {}) {
  const authorize = createWebAuth(accessToken);
  const games = createGameExports(gameExports, accessToken);
  const upstream = new URL(gatewayUrl);
  if (!['http:', 'https:'].includes(upstream.protocol) || upstream.username || upstream.password) throw new Error('Invalid gateway URL');
  if (!gatewayToken) throw new Error('gatewayToken is required');
  const relay = await new RelayConnector({
    dataRoot,
    gatewayUrl,
    gatewayToken,
    version: webRelease?.version || '0.5.5',
    defaultHubUrl: process.env.SUMMON_HUB_URL || webRelease?.appUrl || '',
  }).initialize();
  // Keep symbol definitions in the document so rerendered icons never reload an external SVG.
  let modelIconSprite;
  const loadModelIconSprite = () => modelIconSprite ??= readFile(join(frontendRoot, 'icons/ai-brands.svg'), 'utf8')
    .then(sprite => sprite.replace('<svg ', '<svg aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;fill:currentColor;stroke:none" '))
    .catch(error => {
      console.warn(`Model icons unavailable: ${error.code || error.message}`);
      return '';
    });
  const active = new Set();
  let closing = false;
  const { proxyToLocalGateway, proxyWebhookToLocalGateway } = createGatewayProxies({
    upstream, gatewayToken, requestTimeoutMs, active,
  });
  async function remoteMappings() {
    let entries;
    try { entries = await getRemoteOrigins(); }
    catch { return []; }
    if (!Array.isArray(entries)) return [];
    return entries.flatMap(entry => {
      try { return [{ origin: instanceOrigin(entry.origin, { httpsOnly: true }), provider: entry.provider, probeOnly: entry.probeOnly === true }]; }
      catch { return []; }
    });
  }
  const serveAuthorized = createAuthorizedRoutes({
    relay, webRelease, clientReleaseRoot, proxyToLocalGateway, requestTimeoutMs, frontendRoot, loadModelIconSprite,
  });
  const server = createServer(createWebHandler({
    host, port: () => server.address().port, isClosing: () => closing, remoteMappings,
    clientReleaseRoot, webRelease, games, accessToken, proxyWebhookToLocalGateway, authorize, serveAuthorized,
  }));
  await new Promise((accept, reject) => { server.once('error', reject); server.listen(port, host, accept); });
  const address = server.address();
  return { url: `http://${host}:${address.port}`, server,
    async close() {
      closing = true;
      await relay.close();
      for (const request of active) request.destroy();
      await new Promise(accept => { server.close(accept); server.closeIdleConnections?.(); server.closeAllConnections?.(); });
    },
  };
}

function createWebHandler({
  host, port, isClosing, remoteMappings, clientReleaseRoot, webRelease, games,
  accessToken, proxyWebhookToLocalGateway, authorize, serveAuthorized,
}) {
  return async (req, res) => {
    try {
      if (isClosing()) return json(res, 503, { error: '实例正在更新', code: 'updating' });
      const localOrigins = [host, ...(host === '127.0.0.1' ? ['localhost'] : [])].map(name => `http://${name}:${port()}`);
      const localOrigin = originForHost(req.headers.host, localOrigins);
      const mappings = localOrigin ? [] : await remoteMappings();
      const requestOrigin = localOrigin || originForHost(req.headers.host, mappings.map(entry => entry.origin));
      if (!requestOrigin || !req.url?.startsWith('/') || req.url.startsWith('//')) return json(res, 403, { error: '实例地址未登记' });
      const funnel = req.headers['tailscale-funnel-request'] === '?1';
      const matched = mappings.filter(entry => entry.origin === requestOrigin);
      if (funnel && matched.some(entry => entry.provider === 'tailscale')) {
        return json(res, 403, { error: '实例使用私网 Tailscale Serve' });
      }
      const url = new URL(req.url, requestOrigin);
      if (url.origin !== requestOrigin) return json(res, 403, { error: '实例地址未登记' });
      if (matched.length && matched.every(entry => entry.probeOnly)
        && (req.method !== 'GET' || url.pathname !== '/auth/instance')) {
        return json(res, 403, { error: '实例地址未登记' });
      }
      const local = Boolean(localOrigin) && !funnel && !req.headers['x-forwarded-host'] && !req.headers.forwarded;
      // The device's update feed contains public packages and has no instance credentials.
      const origin = req.headers.origin;
      const releaseRequest = url.pathname === '/api/releases' || url.pathname.startsWith('/api/releases/');
      const localRelease = releaseRequest && local && (!origin || matchesOrigin(origin, requestOrigin)
        || (await remoteMappings()).some(entry => !entry.probeOnly && matchesOrigin(origin, entry.origin)));
      if (localRelease && await serveClientReleases(req, res, url, clientReleaseRoot, webRelease, { local, origin })) return;
      const game = games.find(game => requestOrigin === game.origin && url.pathname.startsWith(game.prefix));
      // The sandbox uses a bundle ticket instead of a instance session.
      if (game && url.pathname.startsWith(game.bundlePrefix)) return await game.serveFile(req, res, url);
      if (origin !== undefined && !matchesOrigin(origin, requestOrigin)) return json(res, 403, { error: '只接受同源工作台请求' });
      if (req.method === 'GET' && url.pathname === '/auth/instance') {
        const challenge = url.searchParams.get('challenge') || '';
        return /^[A-Za-z0-9_-]{43}$/.test(challenge) ? json(res, 200, { proof: instanceProof(accessToken, challenge) })
          : json(res, 400, { error: '无效的实例探测请求' });
      }
      if (req.method === 'POST' && (/^\/api\/webhooks\/[^/]+\/ingest$/.test(url.pathname) || /^\/h\/[^/]+$/.test(url.pathname))) {
        proxyWebhookToLocalGateway(req, res, `${url.pathname}${url.search}`);
        return;
      }
      const page = Boolean(game);
      if (!authorize(req, res, url, requestOrigin, { page })) return;
      return await serveAuthorized(req, res, url, { game, releaseRequest, local });
    } catch {
      if (!res.headersSent) json(res, 500, { error: '网页请求处理失败' }); else res.destroy();
    }
  };
}

function createAuthorizedRoutes({
  relay, webRelease, clientReleaseRoot, proxyToLocalGateway, requestTimeoutMs, frontendRoot, loadModelIconSprite,
}) {
  return async (req, res, url, { game, releaseRequest, local }) => {
    if (game) return await game.serveLauncher(req, res, url);
    if (url.pathname.startsWith(gamePrefix)) return json(res, 404, { error: '找不到已发布资源' });
    if (releaseRequest && await serveClientReleases(req, res, url, clientReleaseRoot, webRelease, { local })) return;
    if (url.pathname === '/hub/health' && req.method === 'GET') {
      return json(res, 200, {
        ok: true,
        mode: 'local',
        localNodeId: relay.activeLocalNodeId(),
        hubUrl: relay.state.hubUrl,
        hubConnected: relay.hubConnected,
        version: webRelease?.version || '0.5.5',
        protocolVersion: 3,
        maxUploadMb: relay.maxUploadMb,
      });
    }
    if (url.pathname.startsWith('/hub/')) {
      return await serveLocalHub(req, res, url, relay);
    }
    {
      const nodeMatch = url.pathname.match(/^\/nodes\/([^/]+)(\/api\/.*)$/);
      if (nodeMatch) {
        const nodeId = decodeURIComponent(nodeMatch[1]);
        const apiPath = `${nodeMatch[2]}${url.search}`;
        if (relay.isLocalNode(nodeId)) {
          proxyToLocalGateway(req, res, apiPath);
        } else {
          relay.proxyRemoteNodeHttp(nodeId, req, res, apiPath, requestTimeoutMs);
        }
        return;
      }
    }
    if (url.pathname.startsWith('/api/')) {
      proxyToLocalGateway(req, res, `${url.pathname}${url.search}`);
      return;
    }
    const entry = assets.get(url.pathname);
    if (!entry || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404); res.end('Not found'); return; }
    const [filename, mime] = entry;
    const asset = await readFile(join(frontendRoot, filename));
    const sprite = filename === 'index.html' ? await loadModelIconSprite() : '';
    const content = filename === 'index.html'
      ? Buffer.from(asset.toString('utf8').replace('<!-- MODEL_ICON_SPRITE -->', () => sprite))
      : asset;
    res.writeHead(200, { 'Content-Type': mime.startsWith('image/') ? mime : `${mime}; charset=utf-8`, 'Content-Length': content.length,
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : content);
  };
}

async function readJsonBody(req, limit = 65536) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(chunk);
  }
  if (!total) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('object');
    return parsed;
  } catch {
    throw Object.assign(new Error('JSON 格式无效'), { status: 400 });
  }
}

function createGatewayProxies({ upstream, gatewayToken, requestTimeoutMs, active }) {
  function proxyWebhookToLocalGateway(req, res, apiPathAndSearch) {
    const target = new URL(apiPathAndSearch, upstream);
    const headers = { Accept: 'application/json' };
    if (typeof req.headers['x-webhook-token'] === 'string') headers['X-Webhook-Token'] = req.headers['x-webhook-token'];
    if (typeof req.headers.authorization === 'string') headers.Authorization = req.headers.authorization;
    if (typeof req.headers['x-idempotency-key'] === 'string') headers['X-Idempotency-Key'] = req.headers['x-idempotency-key'];
    if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
    if (req.headers['content-length']) headers['Content-Length'] = req.headers['content-length'];
    const outgoing = (target.protocol === 'https:' ? httpsRequest : httpRequest)(target, { method: 'POST', headers }, incoming => {
      const responseHeaders = Object.fromEntries(Object.entries(incoming.headers).filter(([key]) => !hopHeaders.has(key.toLowerCase()) && key.toLowerCase() !== 'set-cookie'));
      responseHeaders['Cache-Control'] = 'private, no-store, no-transform';
      responseHeaders['X-Content-Type-Options'] = 'nosniff';
      res.writeHead(incoming.statusCode || 502, responseHeaders);
      incoming.on('error', () => res.destroy());
      incoming.pipe(res);
    });
    active.add(outgoing);
    outgoing.once('close', () => active.delete(outgoing));
    outgoing.once('error', error => { if (!res.headersSent) json(res, 502, { error: '实例暂不可达', code: error?.code || 'upstream_unreachable' }); else res.destroy(); });
    outgoing.setTimeout(30000, () => outgoing.destroy(new Error('Webhook request timed out')));
    req.once('error', error => outgoing.destroy(error));
    res.once('close', () => outgoing.destroy());
    req.pipe(outgoing);
  }

  function proxyToLocalGateway(req, res, apiPathAndSearch) {
    if (!['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) return json(res, 405, { error: '不支持此方法' });
    if (apiPathAndSearch.startsWith('/api/internal/')) return json(res, 404, { error: 'Route not found', code: 'not_found' });
    const writes = !['GET', 'HEAD'].includes(req.method);
    const target = new URL(apiPathAndSearch, upstream);
    const headers = { Authorization: `Bearer ${gatewayToken}`, Accept: req.headers.accept || '*/*' };
    if (typeof req.headers['x-summon-protocol'] === 'string') headers['X-Summon-Protocol'] = req.headers['x-summon-protocol'];
    if (typeof req.headers['x-summon-client-id'] === 'string') headers['X-Summon-Client-Id'] = req.headers['x-summon-client-id'];
    if (typeof req.headers['last-event-id'] === 'string') headers['Last-Event-ID'] = req.headers['last-event-id'];
    if (writes && req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
    if (writes && req.headers['content-length']) headers['Content-Length'] = req.headers['content-length'];
    if (writes && typeof req.headers['x-attachment-name'] === 'string') headers['X-Attachment-Name'] = req.headers['x-attachment-name'];
    const outgoing = (target.protocol === 'https:' ? httpsRequest : httpRequest)(target, { method: req.method, headers }, incoming => {
      const responseHeaders = Object.fromEntries(Object.entries(incoming.headers).filter(([key]) => !hopHeaders.has(key.toLowerCase()) && key.toLowerCase() !== 'set-cookie'));
      responseHeaders['Cache-Control'] = 'private, no-store, no-transform';
      responseHeaders['X-Content-Type-Options'] = 'nosniff';
      res.writeHead(incoming.statusCode || 502, responseHeaders);
      incoming.on('error', () => res.destroy());
      incoming.pipe(res);
    });
    let timedOut = false;
    active.add(outgoing);
    outgoing.once('close', () => active.delete(outgoing));
    outgoing.once('error', error => {
      if (!res.headersSent) {
        if (timedOut) json(res, 504, { error: '网关响应超时，正在重试同步', code: 'gateway_timeout' });
        else json(res, 502, { error: '实例暂不可达', code: error?.code || 'upstream_unreachable' });
      } else res.destroy();
    });
    if (!apiPathAndSearch.startsWith('/api/stream')) outgoing.setTimeout(requestTimeoutMs, () => { timedOut = true; outgoing.destroy(new Error('Gateway request timed out')); });
    req.once('error', error => outgoing.destroy(error));
    res.once('close', () => outgoing.destroy());
    if (writes) req.pipe(outgoing);
    else outgoing.end();
  }
  return { proxyToLocalGateway, proxyWebhookToLocalGateway };
}

async function serveLocalHub(req, res, url, relay) {
  try {
    if (url.pathname === '/hub/auth/me' && req.method === 'GET') return json(res, 200, await relay.getAuthMe());
    if (url.pathname === '/hub/auth/register' && req.method === 'POST') return json(res, 201, await relay.authWithHub('register', await readJsonBody(req)));
    if (url.pathname === '/hub/auth/login' && req.method === 'POST') return json(res, 200, await relay.authWithHub('login', await readJsonBody(req)));
    if (url.pathname === '/hub/auth/logout' && req.method === 'POST') return json(res, 200, await relay.logoutHub());
    if (url.pathname === '/hub/auth/password' && req.method === 'POST') return json(res, 200, await relay.hubFetchJson('POST', '/hub/auth/password', await readJsonBody(req)));
    if (url.pathname === '/hub/auth/profile' && req.method === 'PUT') return json(res, 200, await relay.updateCloudProfile(await readJsonBody(req)));
    if (url.pathname === '/hub/auth/avatar') {
      if (['GET', 'HEAD'].includes(req.method)) { relay.proxyHubAvatar(req, res, url.search); return; }
      if (req.method === 'PUT') return json(res, 200, await relay.updateCloudAvatar(await readJsonBody(req, 2 * 1024 * 1024)));
      if (req.method === 'DELETE') return json(res, 200, await relay.deleteCloudAvatar());
    }
    if (url.pathname === '/hub/nodes' && req.method === 'GET') return json(res, 200, { nodes: await relay.listNodes() });
    if (url.pathname === '/hub/events' && req.method === 'GET') { relay.subscribeEvents(res); return; }
    if (url.pathname === '/hub/devices' && req.method === 'GET') {
      if (!relay.state.userToken) return json(res, 200, { devices: [], currentSessionId: null });
      return json(res, 200, await relay.hubFetchJson('GET', '/hub/devices'));
    }
    let m;
    if ((m = url.pathname.match(/^\/hub\/devices\/([^/]+)$/)) && req.method === 'DELETE') {
      return json(res, 200, await relay.hubFetchJson('DELETE', `/hub/devices/${encodeURIComponent(decodeURIComponent(m[1]))}`));
    }
    if ((m = url.pathname.match(/^\/hub\/nodes\/([^/]+)$/)) && req.method === 'PATCH') {
      return json(res, 200, await relay.renameNode(decodeURIComponent(m[1]), (await readJsonBody(req)).name));
    }
    if ((m = url.pathname.match(/^\/hub\/nodes\/([^/]+)$/)) && req.method === 'DELETE') {
      return json(res, 200, await relay.deleteNode(decodeURIComponent(m[1])));
    }
    if (url.pathname.startsWith('/hub/admin/')) {
      const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readJsonBody(req) : undefined;
      return json(res, 200, await relay.hubFetchJson(req.method, `${url.pathname}${url.search}`, body));
    }
    return json(res, 404, { error: '未知的中枢接口' });
  } catch (error) {
    return json(res, error.status || 500, { error: error.message || '中枢操作失败', code: error.code || 'hub_error' });
  }
}
