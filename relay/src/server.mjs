import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { RelayStore } from './store.mjs';
import { HubPushService } from './push.mjs';
import { TunnelManager } from './tunnel.mjs';
import { createHubAccounts } from './hub-accounts.mjs';
import { json, readJsonBody, readRawBody, clientIp, createRateLimiter } from './http.mjs';

const defaultFrontend = fileURLToPath(new URL('../../web/frontend/', import.meta.url));
const HUB_VERSION = '0.5.5';
const PROTOCOL_VERSION = 3;
const GITHUB_REPO = 'buyun00/Summon-Bot';

const staticAssets = new Map([
  ['/', ['index.html', 'text/html']],
  ...['app', 'hub', 'cache', 'avatars', 'motion', 'clients', 'usage', 'models', 'model-icons', 'summon-brand', 'canvas-overview', 'onboarding', 'secret-input']
    .map(name => [`/${name}.js`, [`${name}.js`, 'text/javascript']]),
  ...['style', 'group-chat', 'typography', 'summon-brand', 'motion', 'clients', 'usage', 'models', 'cybercab', 'hub', 'onboarding', 'secret-input']
    .map(name => [`/${name}.css`, [`${name}.css`, 'text/css']]),
  ['/icons/user-avatar.jpg', ['icons/user-avatar.jpg', 'image/jpeg']],
  ['/icons/owner-paper-frame.png', ['icons/owner-paper-frame.png', 'image/png']],
  ['/icons/ai-brands.svg', ['icons/ai-brands.svg', 'image/svg+xml']],
  ['/icons/ai-brands-LICENSE.txt', ['icons/ai-brands-LICENSE.txt', 'text/plain']],
  ['/icons/icon-192.png', ['icons/icon-192.png', 'image/png']],
]);

function createGithubReleaseCatalog(repo = GITHUB_REPO) {
  let cache = { at: 0, value: null };
  const tags = [
    ['windows', 'x64', 'client-windows-x64'],
    ['windows', 'x64-tauri', 'client-windows-x64-tauri'],
    ['macos', 'arm64', 'client-macos-arm64'],
    ['macos', 'arm64-tauri', 'client-macos-arm64-tauri'],
    ['android', 'universal', 'client-android-universal'],
  ];
  return async () => {
    if (cache.value && Date.now() - cache.at < 300_000) return cache.value;
    const releases = [];
    let githubError = '';
    await Promise.all(tags.map(async ([platform, arch, tag]) => {
      try {
        const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'summon-relay' },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return;
        const data = await res.json();
        const manifestAsset = (data.assets || []).find(a => a.name === 'latest.json');
        const mainAsset = (data.assets || []).find(a => /\.(exe|dmg|apk)$/i.test(a.name));
        let version = String(data.name || '').replace(/^.*?(\d+\.\d+\.\d+).*$/, '$1') || '';
        if (manifestAsset?.browser_download_url) {
          const mRes = await fetch(manifestAsset.browser_download_url, { signal: AbortSignal.timeout(6000) }).catch(() => null);
          if (mRes?.ok) {
            const mJson = await mRes.json().catch(() => null);
            if (mJson?.version) version = mJson.version;
          }
        }
        if (mainAsset) {
          releases.push({
            platform,
            arch,
            version: version || HUB_VERSION,
            downloadUrl: mainAsset.browser_download_url,
            files: (data.assets || []).map(a => ({ name: a.name, size: a.size, url: a.browser_download_url })),
          });
        }
      } catch {
        githubError = '暂无法从 GitHub 读取部分发行包';
      }
    }));
    const value = { githubRepository: repo, releases, ...(githubError ? { githubError } : {}) };
    cache = { at: Date.now(), value };
    return value;
  };
}

export async function startRelayServer({
  host = '127.0.0.1',
  port = 8790,
  dataDir = resolve(process.cwd(), 'relay-data'),
  frontendRoot = defaultFrontend,
  maxUploadMb = 20,
  maxConcurrentLarge = 2,
  trustProxy = true,
  bootstrapInvite = '',
} = {}) {
  const store = new RelayStore(join(dataDir, 'relay.sqlite'));
  const createdBootstrapInvite = store.ensureBootstrapInvite(bootstrapInvite);
  const push = await new HubPushService({ store, configDir: join(dataDir, 'config') }).initialize();

  const sseByUser = new Map(); // userId -> Set<res>
  function broadcastUser(userId, payload) {
    const clients = sseByUser.get(userId);
    if (!clients || !clients.size) return;
    const frame = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients) {
      if (client.writableLength > 131072) client.destroy();
      else client.write(frame);
    }
  }

  const tunnels = new TunnelManager({
    store,
    push,
    maxUploadMb,
    maxConcurrentLarge,
    onNodeStatus: (userId, node) => {
      if (!node) return;
      broadcastUser(userId, { type: 'node.status', nodeId: node.id, online: node.online, node });
    },
    onNodeEvent: (userId, nodeId, event) => {
      broadcastUser(userId, { type: 'node.event', nodeId, event });
    },
  });

  const accounts = createHubAccounts({ store, trustProxy, maxUploadMb, protocolVersion: PROTOCOL_VERSION, broadcastUser });
  const hookRateLimit = createRateLimiter({ maxPerKey: 120, maxGlobal: 1200, windowMs: 60_000 });
  const getReleases = createGithubReleaseCatalog();
  let modelIconSprite;
  const loadModelIconSprite = () => modelIconSprite ??= readFile(join(frontendRoot, 'icons/ai-brands.svg'), 'utf8')
    .then(sprite => sprite.replace('<svg ', '<svg aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;fill:currentColor;stroke:none" '))
    .catch(() => '');

  let closing = false;
  const server = createServer(async (req, res) => {
    try {
      if (closing) return json(res, 503, { error: '中枢服务正在重启', code: 'restarting' });
      const url = new URL(req.url || '/', 'http://relay.local');
      const pathname = url.pathname;

      if (pathname === '/hub/health' && req.method === 'GET') {
        return json(res, 200, {
          ok: true,
          mode: 'hub',
          version: HUB_VERSION,
          protocolVersion: PROTOCOL_VERSION,
          maxUploadMb,
          push: push.status(),
        });
      }

      if (pathname === '/api/releases' && req.method === 'GET') {
        const catalog = await getReleases();
        return json(res, 200, catalog);
      }

      if (pathname === '/hub/auth/register' && req.method === 'POST') {
        return await accounts.register(req, res);
      }

      if (pathname === '/hub/auth/login' && req.method === 'POST') {
        return await accounts.login(req, res);
      }

      // Public short-link inbound webhook route: POST /h/:shortId (token verified by Hub, live-forwarded or queued for offline replay)
      const hookMatch = pathname.match(/^\/h\/([^/]+)$/);
      if (hookMatch) {
        if (req.method !== 'POST') {
          return json(res, 405, { error: '请使用 POST 调用入站钩子', code: 'method_not_allowed' }, { Allow: 'POST' });
        }
        if (!hookRateLimit(clientIp(req, trustProxy))) {
          return json(res, 429, { error: '请求过于频繁，请稍后重试', code: 'rate_limited' }, { 'Retry-After': '60' });
        }
        const shortId = decodeURIComponent(hookMatch[1]);
        const authHeader = req.headers.authorization || '';
        const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        const rawToken = typeof req.headers['x-webhook-token'] === 'string' && req.headers['x-webhook-token'].trim()
          ? req.headers['x-webhook-token'].trim()
          : (bearerToken || url.searchParams.get('token') || '');
        const bodyBuffer = await readRawBody(req, 1024 * 1024);
        const contentType = String(req.headers['content-type'] || 'application/json').split(';')[0].trim().toLowerCase() || 'application/json';
        let idempotencyKey = typeof req.headers['x-idempotency-key'] === 'string' ? req.headers['x-idempotency-key'].trim() : '';
        if (!idempotencyKey && contentType === 'application/json' && bodyBuffer.length) {
          try {
            const parsed = JSON.parse(bodyBuffer.toString('utf8'));
            if (typeof parsed?.idempotency_key === 'string') idempotencyKey = parsed.idempotency_key.trim();
          } catch {}
        }
        const result = await tunnels.ingestHook({
          shortId,
          rawToken,
          contentType,
          bodyBuffer,
          idempotencyKey: idempotencyKey || null,
        });
        return json(res, result.status, result.body);
      }

      // Serve static frontend assets (no user business data)
      if (!pathname.startsWith('/hub/') && !pathname.startsWith('/nodes/') && !pathname.startsWith('/api/')) {
        const entry = staticAssets.get(pathname);
        if (!entry || !['GET', 'HEAD'].includes(req.method)) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const [filename, mime] = entry;
        const fullPath = join(frontendRoot, filename);
        if (!existsSync(fullPath)) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const asset = await readFile(fullPath);
        const sprite = filename === 'index.html' ? await loadModelIconSprite() : '';
        const content = filename === 'index.html'
          ? Buffer.from(asset.toString('utf8').replace('<!-- MODEL_ICON_SPRITE -->', () => sprite))
          : asset;
        res.writeHead(200, {
          'Content-Type': mime.startsWith('image/') ? mime : `${mime}; charset=utf-8`,
          'Content-Length': content.length,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(req.method === 'HEAD' ? undefined : content);
        return;
      }

      // Everything under /hub/* (except health/login/register) and /nodes/* requires authentication
      const auth = accounts.authenticateRequest(req);
      if (!auth) {
        return json(res, 401, { error: '请先登录 Summon Bot 账号', code: 'unauthorized' });
      }
      const { user, session } = auth;

      if (pathname === '/hub/auth/me' && req.method === 'GET') {
        return json(res, 200, {
          mode: 'hub',
          user,
          session,
          maxUploadMb,
          protocolVersion: PROTOCOL_VERSION,
          hubVersion: HUB_VERSION,
          push: push.status(),
        });
      }

      if (pathname === '/hub/auth/logout' && req.method === 'POST') {
        return accounts.logout(req, res, user, session);
      }

      if (pathname === '/hub/auth/password' && req.method === 'POST') {
        return await accounts.changePassword(req, res, user, session);
      }

      if (pathname === '/hub/auth/profile' && req.method === 'PUT') {
        return await accounts.updateProfile(req, res, user);
      }

      if (pathname === '/hub/auth/avatar') {
        if (['GET', 'HEAD'].includes(req.method)) {
          return accounts.getAvatar(req, res, user);
        }
        if (req.method === 'PUT') {
          return await accounts.updateAvatar(req, res, user);
        }
        if (req.method === 'DELETE') {
          return accounts.clearAvatar(res, user);
        }
      }

      if (pathname === '/hub/devices' && req.method === 'GET') {
        return json(res, 200, { devices: store.listSessions(user.id), currentSessionId: session.id });
      }

      let match;
      if ((match = pathname.match(/^\/hub\/devices\/([^/]+)$/)) && req.method === 'DELETE') {
        const id = decodeURIComponent(match[1]);
        const removed = store.deleteSession(user.id, id);
        return json(res, removed ? 200 : 404, removed ? { removed: true } : { error: '未找到该设备会话' });
      }

      if (pathname === '/hub/nodes' && req.method === 'GET') {
        return json(res, 200, { nodes: tunnels.listNodes(user.id) });
      }

      if (pathname === '/hub/nodes/pair' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const paired = store.pairNode(user.id, {
          name: body.name,
          platform: body.platform,
          hostname: body.hostname,
        });
        broadcastUser(user.id, { type: 'node.status', nodeId: paired.id, online: false, node: tunnels.describeNode(user.id, paired.id) });
        return json(res, 201, {
          nodeId: paired.id,
          nodeSecret: paired.nodeSecret,
          name: paired.name,
          platform: paired.platform,
          hostname: paired.hostname,
        });
      }

      if ((match = pathname.match(/^\/hub\/nodes\/([^/]+)$/)) && req.method === 'PATCH') {
        const nodeId = decodeURIComponent(match[1]);
        const body = await readJsonBody(req);
        const updated = store.renameNode(user.id, nodeId, body.name);
        if (!updated) return json(res, 404, { error: '未找到该节点' });
        tunnels.updateNodeName(nodeId, updated.name);
        const described = tunnels.describeNode(user.id, nodeId);
        broadcastUser(user.id, { type: 'node.status', nodeId, online: described.online, node: described });
        return json(res, 200, { node: described });
      }

      if ((match = pathname.match(/^\/hub\/nodes\/([^/]+)$/)) && req.method === 'DELETE') {
        const nodeId = decodeURIComponent(match[1]);
        tunnels.disconnectNode(nodeId, 'unpaired');
        const removed = store.deleteNode(user.id, nodeId);
        if (!removed) return json(res, 404, { error: '未找到该节点' });
        broadcastUser(user.id, { type: 'node.removed', nodeId });
        return json(res, 200, { removed: true });
      }

      if (pathname === '/hub/events' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-store, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        let set = sseByUser.get(user.id);
        if (!set) {
          set = new Set();
          sseByUser.set(user.id, set);
        }
        set.add(res);
        res.write(`data: ${JSON.stringify({ type: 'connected', nodes: tunnels.listNodes(user.id) })}\n\n`);
        res.on('close', () => {
          set.delete(res);
          if (!set.size) sseByUser.delete(user.id);
        });
        return;
      }

      if (pathname === '/hub/push/register' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return json(res, 200, push.register(user.id, body));
      }

      if ((match = pathname.match(/^\/hub\/push\/register\/([^/]+)$/)) && req.method === 'DELETE') {
        const deviceId = decodeURIComponent(match[1]);
        return json(res, 200, push.remove(user.id, deviceId));
      }

      // Admin endpoints (invite management & user management)
      if (pathname.startsWith('/hub/admin/')) {
        return await accounts.admin(req, res, pathname, user);
      }

      // Proxy /nodes/:nodeId/api/* -> Node WSS Tunnel
      if ((match = pathname.match(/^\/nodes\/([^/]+)(\/api\/.*)$/))) {
        const nodeId = decodeURIComponent(match[1]);
        const apiPath = `${match[2]}${url.search}`;
        tunnels.proxyNodeHttp(user.id, nodeId, req, res, apiPath);
        return;
      }

      json(res, 404, { error: 'Route not found', code: 'not_found' });
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      const status = error.status || 500;
      json(res, status, { error: error.message || '中枢处理请求失败', code: error.code || 'hub_error' });
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', 'http://relay.local');
      if (url.pathname !== '/hub/node-ws') {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      const authHeader = req.headers.authorization || '';
      let nodeId = '';
      let nodeSecret = '';
      if (authHeader.startsWith('Bearer ')) {
        const raw = authHeader.slice(7).trim();
        const sep = raw.indexOf(':');
        if (sep > 0) {
          nodeId = raw.slice(0, sep);
          nodeSecret = raw.slice(sep + 1);
        }
      }
      if (nodeId && nodeSecret) {
        const node = store.authenticateNode(nodeId, nodeSecret);
        if (!node) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, ws => {
          tunnels.attachNode(ws, node);
        });
        return;
      }
      // Allow first-frame JSON auth over TLS WSS for zero-dependency Node 24 WebSocket clients.
      wss.handleUpgrade(req, socket, head, ws => {
        const authTimer = setTimeout(() => {
          try { ws.close(4003, 'auth_timeout'); } catch {}
        }, 5000);
        ws.once('message', (data, isBinary) => {
          clearTimeout(authTimer);
          if (isBinary) { try { ws.close(4003, 'auth_required'); } catch {} return; }
          let msg;
          try { msg = JSON.parse(data.toString('utf8')); } catch { try { ws.close(4003, 'invalid_auth'); } catch {} return; }
          if (msg?.type !== 'auth') { try { ws.close(4003, 'auth_required'); } catch {} return; }
          const node = store.authenticateNode(msg.nodeId, msg.nodeSecret);
          if (!node) { try { ws.close(4001, 'unauthorized'); } catch {} return; }
          if (typeof msg.platform === 'string') node.platform = msg.platform;
          if (typeof msg.hostname === 'string') node.hostname = msg.hostname;
          const tunnel = tunnels.attachNode(ws, node);
          if (typeof msg.version === 'string') tunnel.nodeVersion = msg.version;
          if (typeof msg.protocolVersion === 'number') tunnel.protocolVersion = msg.protocolVersion;
          store.touchNode(node.id, { platform: node.platform, hostname: node.hostname });
          broadcastUser(node.userId, { type: 'node.status', nodeId: node.id, online: true, node: tunnels.describeNode(node.userId, node.id) });
        });
        ws.once('close', () => clearTimeout(authTimer));
      });
    } catch {
      socket.destroy();
    }
  });

  const sseHeartbeat = setInterval(() => {
    for (const set of sseByUser.values()) {
      for (const res of set) {
        if (res.writableLength > 65536) res.destroy();
        else res.write(': ping\n\n');
      }
    }
  }, 20_000);
  sseHeartbeat.unref();

  await new Promise((ok, fail) => { server.once('error', fail); server.listen(port, host, ok); });
  const addr = server.address();
  const listenUrl = `http://${host}:${addr.port}`;

  return {
    url: listenUrl,
    bootstrapInvite: createdBootstrapInvite,
    server,
    store,
    tunnels,
    async close() {
      closing = true;
      clearInterval(sseHeartbeat);
      tunnels.closeAll();
      for (const set of sseByUser.values()) for (const res of set) res.end();
      sseByUser.clear();
      await push.close();
      await new Promise(done => { server.close(done); server.closeAllConnections?.(); });
      store.close();
    },
  };
}
