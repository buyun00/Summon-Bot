import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { BotRuntime } from '../../bot/src/runtime/bot.mjs';
import { setVaultEnvResolver } from '../../bot/src/agent/connections.mjs';
import { createRedactionKernel, setActiveRedactionKernel } from '../shared/redaction.mjs';
import { readUsage, usageRange, finishUsageTotals, emptyUsageTotals, USAGE_PRICING } from '../../bot/src/agent/usage.mjs';
import { assertInstallationWritable, readInstallationState } from '../../scripts/installation/installation-state.mjs';
import { AttachmentStore, MAX_ATTACHMENT_REQUEST_BYTES } from '../chatroom/attachments.mjs';
import { ChatroomService } from '../chatroom/service.mjs';
import { ModelConnections } from '../models/service.mjs';
import { protocolVersion, reject, user } from '../platform/contract.mjs';
import { SummonPlatform } from '../platform/platform.mjs';
import { ExecRunner } from '../services/exec-runner.mjs';
import { runWebSearch } from '../services/web-search.mjs';
import { SecretBroker } from '../services/secret-broker.mjs';
import { SecretService } from '../services/secrets.mjs';
import { RecordStore } from '../shared/store.mjs';
import { archiveColdPlatformRecords, pruneOldTransientEvents } from '../shared/cold-archive.mjs';
import { IncrementalSync, syncPages } from '../shared/sync.mjs';
import { PushService } from './push.mjs';
import { createApi } from './api.mjs';

const same = (left, right) => typeof left === 'string' && typeof right === 'string' &&
  Buffer.byteLength(left) === Buffer.byteLength(right) && timingSafeEqual(Buffer.from(left), Buffer.from(right));

async function readOptional(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function requestBody(req, limit) {
  if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) return {};
  if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) reject('content_type', 'JSON is required', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) reject('request_too_large', 'Request exceeds the allowed size', 413);
    chunks.push(chunk);
  }
  let body;
  try { body = size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; }
  catch { reject('invalid_json', 'Invalid request JSON'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) reject('invalid_json', 'A JSON object is required');
  return body;
}

async function webhookRequestBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) reject('request_too_large', 'Request exceeds the allowed size', 413);
    chunks.push(chunk);
  }
  const raw = size ? Buffer.concat(chunks).toString('utf8') : '';
  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!raw.trim()) return {};
  if (contentType === 'application/json') {
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch { reject('invalid_json', 'Invalid request JSON'); }
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    return { value: parsed };
  }
  if (contentType === 'application/x-www-form-urlencoded') {
    const out = {};
    for (const [k, v] of new URLSearchParams(raw)) out[k] = v;
    return out;
  }
  if (contentType.startsWith('text/')) {
    return { text: raw };
  }
  // Fallback when Content-Type is omitted or generic: accept JSON object if valid, otherwise treat as plain text.
  try {
    const parsed = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}
  return { text: raw };
}

function json(res, status, result) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store, no-transform', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(result));
}

function canOmitVersion(method, path) {
  return method === 'GET' && ['/api/bootstrap', '/api/health'].includes(path) ||
    ['GET', 'HEAD'].includes(method) && (
      path === '/api/user-profile/avatar' ||
      /^\/api\/attachments\/[^/]+(?:\/(?:preview|view))?$/.test(path) ||
      /^\/api\/files\/[^/]+\/download$/.test(path) ||
      /^\/api\/workspaces\/[^/]+\/file$/.test(path)
    );
}

function acceptsDuringDrain(path) {
  return [
    '/api/attachments',
    '/api/executions/input',
    '/api/executions/stop',
    '/api/platform/send',
    '/api/platform/send_input',
  ].includes(path) ||
    /^\/api\/rooms\/[^/]+\/(?:messages|stop)$/.test(path) ||
    /^\/api\/rooms\/[^/]+\/speed\/clear$/.test(path) ||
    /^\/api\/rooms\/[^/]+\/speed\/advice\/[^/]+\/action$/.test(path) ||
    /^\/api\/rooms\/[^/]+\/tasks(?:\/[^/]+)?$/.test(path) ||
    /^\/api\/rooms\/[^/]+\/suspended\/dismiss$/.test(path);
}

function usageSnapshot(ledger, params, bots, rooms) {
  const range = usageRange(params.get('period') || 'today');
  const botId = params.get('botId') || null;
  const roomId = params.has('roomId') ? params.get('roomId') || null : undefined;
  const offset = Number(params.get('offset') || 0), limit = Number(params.get('limit') || 25);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) reject('invalid_page', 'Invalid usage page');
  if (roomId && !rooms.some(item => item.id === roomId)) reject('scope_unavailable', 'Usage scope is unavailable', 404);
  return ledger.snapshot(() => {
    const snapshot = readUsage(ledger.db, range, { roomId, botId, offset, limit });
    const botNames = new Map(bots.map(bot => [bot.id, bot.name]));
    const roomNames = new Map(rooms.map(room => [room.id, room.name]));
    const botUsage = snapshot.bots.map(row => ({ ...row, id: row.key, name: botNames.get(row.key) || row.name || row.key,
      kind: 'bot', removed: !botNames.has(row.key) }));
    if (!botId && roomId === undefined) for (const bot of bots) {
      if (!botUsage.some(row => row.id === bot.id)) botUsage.push({ ...finishUsageTotals(emptyUsageTotals()), id: bot.id, name: bot.name, kind: 'bot' });
    }
    const roomUsage = snapshot.rooms.map(row => ({ ...row, id: row.key, name: roomNames.get(row.key) || row.name || '未归属会话', kind: 'room' }));
    const providerReports = ledger.providerReports(range).map(report => {
      const from = new Date(`${report.day}T00:00:00+08:00`).toISOString();
      const local = readUsage(ledger.db, { from, to: new Date(Date.parse(from) + 86400000).toISOString() }, { detail: false }).totals;
      return { ...report, localCalls: local.calls, localTokens: local.totalTokens, localCostMin: local.costMin, localCostMax: local.costMax,
        localPricedCalls: local.pricedCalls, differenceCalls: report.calls - local.calls, differenceTokens: report.totalTokens - local.totalTokens,
        tokenCoverage: report.totalTokens ? local.totalTokens / report.totalTokens : null };
    });
    return { ...snapshot, bots: botUsage, rooms: roomUsage, range, botId, roomId, providerReports, coverage: ledger.coverage(range), pricing: USAGE_PRICING,
      requests: snapshot.requests.map(request => ({ ...request, botName: botNames.get(request.botId) || request.botName || request.botId })) };
  });
}

export async function startGateway(options = {}) {
  if (typeof options.dataRoot !== 'string' || typeof options.releaseRoot !== 'string') throw new Error('dataRoot and releaseRoot are required');
  const dataRoot = resolve(options.dataRoot), releaseRoot = resolve(options.releaseRoot), host = options.host || '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '::1') throw new Error('Summon platform uses a loopback gateway');
  await assertInstallationWritable(dataRoot, releaseRoot);

  const token = options.token || randomBytes(32).toString('base64url');
  const release = await readOptional(join(releaseRoot, 'release.json'));
  const manifest = await readOptional(join(releaseRoot, 'release-manifest.json'));
  const history = await readOptional(join(dataRoot, 'history.json'));
  if (history?.status && history.status !== 'complete') throw new Error('Offline history maintenance is incomplete');
  const historyEpoch = history?.historyEpoch ?? null;
  const life = createGatewayLifecycle(dataRoot);
  const { store, emit, applyWindow, close, installationDrain, clients } = life;
  let url;
  try {
    const records = store('chatroom');
    const sync = new IncrementalSync();
    const attachments = new AttachmentStore(join(dataRoot, 'capabilities', 'chatroom'));
    const secrets = new SecretService({ dataRoot, emit });
    await secrets.hydrate();
    setVaultEnvResolver(name => secrets.resolveEnvValue(name)?.value || null);
    const models = life.models = await new ModelConnections({ dataRoot, model: options.model, emit }).initialize();
    const model = { connectionStore: models.path };
    const clean = createRedactionKernel({ model, configDir: join(dataRoot, 'config'), extraSecrets: () => secrets.secrets() });
    setActiveRedactionKernel(clean);
    const secretBroker = life.secretBroker = new SecretBroker({ secrets, redact: clean });
    const platform = life.platform = new SummonPlatform({ store: records, dataRoot, releaseRoot, models, attachments, emit,
      workspaces: options.workspaces, redact: clean });
    secrets.attach({ platform, models });
    const room = new ChatroomService({ store: records, manager: platform.manager, attachments, platform, emit, redact: clean });
    const nativeSearchToken = randomBytes(24).toString('hex');
    const exec = life.exec = new ExecRunner({ store: records, dataRoot, releaseRoot, workspace: options.defaultCwd || join(dataRoot, 'workspace'),
      redact: clean,
      secrets,
      secretBroker,
      getGatewayBaseUrl: () => url,
      ensureKnowledgeIndex: () => platform.rebuildKnowledgeIndex(),
      getNativeSearchConfig: () => (url ? { url: `${url}/api/internal/native-search`, token: nativeSearchToken } : null),
      getCognitionQueryUrl: () => (url ? `${url}/api/internal/cognition-query` : null),
      ...executionObservers(platform, () => life.runtime, emit),
    });
    const runtime = life.runtime = new BotRuntime({ dataRoot, releaseRoot, model, platform, emit, clean });
    platform.attach({ room, runtime, exec, secrets });
    models.attach({ engines: platform.engines, platform, getUsageDb: () => runtime.usage });
    platform.initializeDefaults();
    platform.recoverCalls();
    await runtime.initialize();
    const push = life.push = await new PushService({ openStore: () => store('push'), messages: records, dataRoot, historyEpoch, redact: clean,
      isRoomViewed: roomId => platform?.nerves?.isUserActivelyViewingRoom?.(roomId) === true,
      onNotify: item => emit('push.notify', item) }).initialize();
    const api = createApi({ platform, room, attachments, models, exec, secrets, push, sync, historyEpoch, emit,
      getUsage: (params, context) => gatewayUsage(runtime, platform, room, params, context) });

    const handleRequest = createGatewayHandler({
      dataRoot, options, manifest, release, platform, attachments, clean, api, clients, secretBroker,
      token, nativeSearchToken, applyWindow, isClosing: () => life.closing, getInstallation: () => life.installation,
    });
    const server = life.server = trackGatewayRequests(handleRequest, life.requests);
    await new Promise((done, fail) => { server.once('error', fail); server.listen(options.port || 0, host, done); });
    const port = server.address().port;
    url = `http://${host === '::1' ? '[::1]' : host}:${port}`;
    await options.onListening?.({ url, port });
    await mkdir(join(dataRoot, 'capabilities', 'gateway'), { recursive: true });
    await writeFile(join(dataRoot, 'capabilities', 'gateway', 'run.json'), JSON.stringify({ pid: process.pid, url, startedAt: new Date().toISOString() }));
    startGatewayMaintenance(life);
    return { url, token, platform, close, installationDrain };
  } catch (error) {
    await close();
    throw error;
  }
}

function trackGatewayRequests(handleRequest, requests) {
  return createServer((req, res) => {
    const task = handleRequest(req, res);
    requests.add(task);
    void task.catch(() => res.destroy()).finally(() => requests.delete(task));
  });
}

function createGatewayLifecycle(dataRoot) {
  // Services are registered as soon as constructed so partial startup can use the same cleanup.
  const life = { dataRoot, clients: new Set(), requests: new Set(), stores: [], closing: false };
  let drainSnapshot;
  function store(name) {
    const result = new RecordStore(join(dataRoot, 'capabilities', name, 'state.sqlite'));
    life.stores.push(result);
    return result;
  }
  function emit(type, payload = null) {
    const { runtime, platform, push, clients } = life;
    if (type === 'models.changed' && payload?.id) {
      runtime?.resumeRecoveredRuns?.({ kind: 'model', id: payload.id });
    }
    if (type === 'models.usage') {
      try { platform?.nerves?.onQuotaUsageUpdated?.(); } catch {}
    }
    const event = type === 'push.notify' && payload ? { type, ...payload } : { type };
    if (type === 'message' && payload?.roomId) Object.assign(event, { roomId: payload.roomId, messageId: payload.id, sequence: payload.sequence });
    if (type === 'room' && payload?.id) event.roomId = payload.id;
    if (type === 'room_memory' && payload?.roomId) event.roomId = payload.roomId;
    if (type === 'inference_speed' && payload?.roomId) event.roomId = payload.roomId;
    if (type === 'execution' && payload?.room_id) event.roomId = payload.room_id;
    if (type === 'focus_detached' && payload) Object.assign(event, payload);
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of clients) {
      if (client.writableLength > 65536) client.destroy();
      else client.write(line);
    }
    if (type === 'message') void push?.tick();
  }
  function applyWindow(state) {
    const { platform, runtime } = life;
    if (!state || !['prepared', 'draining'].includes(state.phase)) return;
    life.installation = state;
    if (!platform.draining) {
      platform.draining = true;
      runtime.setDraining(true);
    }
  }
  async function installationDrain(state) {
    const { models, push, platform, requests } = life;
    life.installation = state;
    if (state?.intake_closed) await Promise.all([models.pauseUsage(), push?.close()]);
    const observation = await platform.installDrain(state);
    const active = [...observation.active];
    if (life.activeTick) active.push({ kind: 'gateway', id: 'collector', status: 'writing' });
    if (requests.size) active.push({ kind: 'gateway', id: 'http', status: 'writing' });
    if (state?.phase === 'draining' && drainSnapshot?.migration_id !== state.migration_id) {
      drainSnapshot = { migration_id: state.migration_id, active: observation.active.map(({ kind, id }) => ({ kind, id })) };
    }
    return { active, started_calls: drainSnapshot?.active ?? [], intake_closed: state?.intake_closed === true, ready: active.length === 0 };
  }
  const close = () => life.closeTask ??= closeGateway(life);
  return Object.assign(life, { store, emit, applyWindow, installationDrain, close });
}

async function closeGateway(life) {
  life.closing = true;
  clearInterval(life.timer);
  clearInterval(life.heartbeatTimer);
  clearInterval(life.usageTimer);
  clearInterval(life.maintenanceTimer);
  for (const client of life.clients) client.end();
  const closed = life.server?.listening ? new Promise(done => life.server.close(done)) : null;
  life.server?.closeIdleConnections();
  await Promise.allSettled([...life.requests, life.activeTick]);
  try { life.platform?.nerves?.close?.(); } catch {}
  try { life.secretBroker?.revokeAll?.(); } catch {}
  await Promise.allSettled([life.runtime?.close(), life.exec?.close(), life.models?.close(), life.push?.close()]);
  await Promise.allSettled([...(life.platform?.botStops || [])]);
  setActiveRedactionKernel(null);
  setVaultEnvResolver(null);
  await closed;
  for (const value of life.stores) {
    value.reclaimFreePages?.(512);
    value.close();
  }
}

function startGatewayMaintenance(life) {
  const { dataRoot, applyWindow, clients, models, platform, runtime, stores, exec } = life;
  async function tick() {
    const state = await readInstallationState(dataRoot);
    if (life.closing) return;
    applyWindow(state);
    if (state && ['converting', 'data_ready'].includes(state.phase)) return;
    await platform.tick({ observations: !platform.draining, deliveries: !life.installation?.intake_closed });
  }
  function queueTick() {
    if (life.closing || life.activeTick) return;
    life.activeTick = tick().catch(error => console.error(`Summon platform maintenance failed (${error.code || error.name})`)).finally(() => { life.activeTick = null; });
  }
  life.timer = setInterval(queueTick, 500);
  life.timer.unref();
  life.heartbeatTimer = setInterval(() => {
    for (const client of clients) {
      if (client.writableLength > 65536) client.destroy();
      else client.write(': ping\n\n');
    }
  }, 20_000);
  life.heartbeatTimer.unref();
  const warmUsage = () => { if (!life.closing && !platform.draining) void models.refreshUsage(false).catch(() => {}); };
  life.usageTimer = setInterval(warmUsage, 120_000);
  life.usageTimer.unref();
  warmUsage();
  const runMaintenance = () => {
    if (life.closing || platform.draining) return;
    try { archiveColdPlatformRecords(platform.store); }
    catch (error) { console.error(`Summon cold platform archive failed (${error?.code || error?.name || error})`); }
    try { pruneOldTransientEvents(platform.store); }
    catch (error) { console.error(`Summon transient event prune failed (${error?.code || error?.name || error})`); }
    for (const value of stores) value.reclaimFreePages?.(256, { checkpoint: true });
    try { runtime?.runMaintenance?.(); }
    catch (error) { console.error(`Summon runtime maintenance failed (${error?.code || error?.name || error})`); }
    runtime?.reclaimFreePages?.(128, { checkpoint: true });
    void exec?.pruneExecLogs?.().catch(() => {});
  };
  life.maintenanceTimer = setInterval(runMaintenance, 600_000);
  life.maintenanceTimer.unref();
  void models.probeActiveChatModelsOnStartup().catch(() => {});
  queueTick();
  setTimeout(() => {
    if (!life.closing) void platform.selfUpdate?.finalizeAfterStartup().catch(() => {});
  }, 6000).unref();
}

function executionObservers(platform, getRuntime, emit) {
  const emitSessionExecution = sessionId => {
    const s = sessionId ? platform.store.get('platform-sessions', sessionId) : null;
    const roomIds = new Set();
    if (s?.origin_room?.id) roomIds.add(s.origin_room.id);
    if (s?.space?.kind === 'room' && s.space.id) roomIds.add(s.space.id);
    if (s?.project_room?.id) roomIds.add(s.project_room.id);
    if (s?.source_space?.kind === 'room' && s.source_space.id) roomIds.add(s.source_space.id);
    if (!roomIds.size) emit('execution');
    else for (const room_id of roomIds) emit('execution', { room_id });
  };
  return {
    onWorkEvent: (sessionId, callId, position, facts) => platform.roomWork.publish(sessionId, callId, position, facts),
    onProgressChange: sessionId => {
      getRuntime()?.deepEngineRunner?.onProgress?.(sessionId);
      emitSessionExecution(sessionId);
    },
    onObserverSignal: (sessionId, signal) => {
      getRuntime()?.taskObserver?.onSignal(sessionId, signal);
    },
    onSessionStateChange: (sessionId, status, meta) => {
      platform.tasks?.onSessionStateChange(sessionId, status, meta);
      if (['completed', 'failed', 'stopped', 'cancelled'].includes(status)) {
        try {
          const sessionRec = platform.store.get('platform-sessions', sessionId);
          if (sessionRec) platform.inferenceSpeed?.onSessionEnded?.(sessionRec);
        } catch {}
      }
    },
    resolveEngineSpeed: input => platform.inferenceSpeed?.resolveEngineSpeed?.(input) || null,
    onSpeedInFlight: (settingId, tokenId, active) => platform.inferenceSpeed?.markInFlight?.(settingId, tokenId, active),
    onSpeedResult: input => platform.inferenceSpeed?.recordEngineResult?.(input),
    onOperationSettled: op => platform.tensionSupervisor?.onOperationSettled?.(op),
    onShellSuccess: shellCommand => platform.capabilityProfile?.observeShellCommand?.(shellCommand),
    onEngineHealth: (engineId, status) => {
      platform.engines.recordRuntimeHealth(engineId, status);
      emit('engine');
    },
    onEvent: (sessionId, callId, facts) => {
      const event = platform.recordReceipt(callId, facts, sessionId);
      getRuntime()?.deepEngineRunner?.onSessionEvent?.(sessionId, callId, facts);
      emitSessionExecution(sessionId);
      return event;
    },
  };
}

function gatewayUsage(runtime, platform, room, params, context) {
  if (!runtime.usage || runtime.usageRecoveryFailed) reject('usage_unavailable', 'The local usage report is unavailable', 503);
  const bots = platform.listBots().filter(bot => platform.visibleBot(bot, context));
  const rooms = room.rooms(user.id);
  try {
    const report = usageSnapshot(runtime.usage, params, bots, rooms);
    if (runtime.usageIncomplete) report.coverage.writeFailures = true;
    return report;
  }
  catch (error) {
    if (error.status) throw error;
    reject('usage_unavailable', 'The local usage report is unavailable', 503);
  }
}

function createGatewayHandler(services) {
  const { dataRoot, platform, clean, secretBroker, token, nativeSearchToken, applyWindow, isClosing, getInstallation } = services;
  return async function handleRequest(req, res) {
    try {
      const request = new URL(req.url, 'http://localhost');
      const path = request.pathname, params = request.searchParams;
      const webhookMatch = req.method === 'POST' && (
        path.match(/^\/api\/webhooks\/([^/]+)\/ingest$/) ||
        path.match(/^\/h\/([^/]+)$/)
      );
      if (webhookMatch) {
        return await ingestGatewayWebhook({
          req, res, webhookMatch, params, dataRoot, applyWindow, getInstallation, isClosing, token, platform,
        });
      }
      if (path === '/api/internal/native-search' && req.method === 'POST') {
        if (isClosing()) reject('updating', 'Summon Bot is stopping', 503);
        if (!same(req.headers.authorization, `Bearer ${nativeSearchToken}`)) reject('unauthorized', 'Authorization required', 401);
        const body = await requestBody(req, 64 * 1024);
        const result = await runWebSearch(platform, body || {}, { internalEngineCall: true });
        return json(res, 200, result);
      }
      // Dedicated session-scoped read-only cognition query channel (Section 3.4 / R02)
      // Strictly rejects nativeSearchToken and verifies per-session actor, goal_revision, stop_epoch & scope!
      if (path === '/api/internal/cognition-query' && req.method === 'POST') {
        if (isClosing()) reject('updating', 'Summon Bot is stopping', 503);
        const rawAuth = req.headers.authorization?.startsWith('Bearer ')
          ? req.headers.authorization.slice(7).trim()
          : '';
        if (!rawAuth || same(rawAuth, nativeSearchToken)) {
          reject('unauthorized', 'Valid session cognition query token is required', 401);
        }
        const body = await requestBody(req, 64 * 1024);
        const result = await platform.cognitionResolver.handleSessionQuery(rawAuth, body || {});
        return json(res, 200, result);
      }
      const brokerMatch = path.match(/^\/api\/internal\/broker\/([a-f0-9]{16,64})(\/.*)?$/i);
      if (brokerMatch) {
        if (isClosing()) reject('updating', 'Summon Bot is stopping', 503);
        secretBroker.handleRequest(req, res, brokerMatch[1], brokerMatch[2] || '', params);
        return;
      }
      const authorization = req.headers.authorization;
      if (!same(authorization, `Bearer ${token}`)) reject('unauthorized', 'Authorization required', 401);
      return await serveGatewayApi(req, res, path, params, services);
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      const status = error.status || 500;
      const diagnostic = clean.error({ message: error.message, status: error.status, code: error.code,
        details: error.details ?? (error.revision === undefined ? undefined : { revision: error.revision }) });
      const details = diagnostic.details ?? (error.code === 'protocol_mismatch' ? { protocolVersion, releasesUrl: '/api/releases' } : undefined);
      if (status >= 500 && !error.status) console.error('Summon platform request failed', diagnostic.message);
      json(res, status, { error: diagnostic.message || 'The Summon host could not complete this request',
        code: diagnostic.code || error.code || 'request_failed', details, ...(error.code === 'protocol_mismatch' ? details : {}), call_id: error.call_id });
    }
  };
}

async function serveGatewayApi(req, res, path, params, services) {
  const { dataRoot, options, manifest, release, platform, attachments, api, clients, applyWindow, isClosing, getInstallation } = services;
  const currentInstall = await readInstallationState(dataRoot);
  applyWindow(currentInstall);
  if (path === '/api/bootstrap' && req.method === 'GET') {
    const updating = platform.draining || isClosing() || ['converting', 'data_ready'].includes(currentInstall?.phase);
    return json(res, 200, { protocolVersion, updating, version: manifest?.version ?? release?.version ?? options.version ?? null, buildId: manifest?.buildId ?? release?.buildId ?? null, releasesUrl: '/api/releases' });
  }
  if (isClosing()) reject('updating', 'Summon Bot is stopping', 503);
  if (!path.startsWith('/api/')) reject('not_found', 'Route not found', 404);
  const version = req.headers['x-summon-protocol'] ?? (path === '/api/stream' ? params.get('protocol') : null);
  if (!canOmitVersion(req.method, path) && version !== String(protocolVersion)) {
    reject('protocol_mismatch', 'Client and server use different protocol versions', 426, { protocolVersion, releasesUrl: '/api/releases' });
  }
  if (req.method === 'GET' && path === '/api/stream') {
    if (getInstallation()?.intake_closed) reject('updating', 'Summon Bot is being updated', 503);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('data: {"type":"connected"}\n\n');
    clients.add(res);
    res.on('close', () => clients.delete(res));
    return;
  }
  if (getInstallation()?.intake_closed || currentInstall && ['converting', 'data_ready'].includes(currentInstall.phase)) {
    reject('updating', 'Summon Bot is being updated', 503);
  }
  if (platform.draining && !['GET', 'HEAD'].includes(req.method) && !acceptsDuringDrain(path)) {
    reject('updating', 'Summon Bot is being updated', 503);
  }
  if (path === '/api/attachments' && req.method === 'POST' && !req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    return await uploadAttachment(req, res, params, platform, attachments);
  }
  const limit = path === '/api/attachments' ? MAX_ATTACHMENT_REQUEST_BYTES : 4 * 1024 * 1024;
  const body = await requestBody(req, limit);
  if (!['GET', 'HEAD'].includes(req.method)) {
    const latestInstall = await readInstallationState(dataRoot);
    applyWindow(latestInstall);
    if (getInstallation()?.intake_closed || ['converting', 'data_ready'].includes(latestInstall?.phase)) {
      reject('updating', 'Summon Bot is being updated', 503);
    }
    if (platform.draining && !acceptsDuringDrain(path)) {
      reject('updating', 'Summon Bot is being updated', 503);
    }
  }
  const clientHeaders = [
    req.headers['x-summon-client-id'],
    req.headers['x-client-id'],
    req.headers['idempotency-key'],
    req.headers['x-idempotency-key'],
  ].filter(v => v !== undefined);
  if (clientHeaders.length > 1 && new Set(clientHeaders).size > 1) {
    reject('client_id_conflict', 'Client request ID headers do not match', 409);
  }
  const result = await api(req.method, path, params, body, clientHeaders[0]);
  if (result === undefined) reject('not_found', 'Route not found', 404);
  if (Buffer.isBuffer(result.bytes)) {
    res.writeHead(200, result.headers);
    res.end(req.method === 'HEAD' ? undefined : result.bytes);
  } else if (result.stream) {
    res.writeHead(200, result.headers);
    if (req.method === 'HEAD') {
      result.stream.destroy();
      res.end();
    } else {
      await pipeline(result.stream, res);
    }
  } else if (result.sync && params.get('pages') === '1') {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'private, no-store, no-transform' });
    await pipeline(Readable.from(syncPages(result)), res);
  } else json(res, 200, result);
}

async function ingestGatewayWebhook({
  req, res, webhookMatch, params, dataRoot, applyWindow, getInstallation, isClosing, token, platform,
}) {
  if (isClosing()) reject('updating', 'Summon Bot is stopping', 503);
  const currentInstall = await readInstallationState(dataRoot);
  applyWindow(currentInstall);
  if (getInstallation()?.intake_closed || currentInstall && ['converting', 'data_ready'].includes(currentInstall.phase)) {
    reject('updating', 'Summon Bot is being updated', 503);
  }
  const hubVerified = same(req.headers.authorization, `Bearer ${token}`) && req.headers['x-summon-hub-verified'] === '1';
  const bearerRaw = !hubVerified && req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7).trim()
    : '';
  const rawAuth = req.headers['x-webhook-token'] || bearerRaw || params.get('token') || '';
  const idempotencyKey = typeof req.headers['x-idempotency-key'] === 'string' ? req.headers['x-idempotency-key'] : null;
  const source = hubVerified
    ? (req.headers['x-summon-hook-source'] === 'hub_replay' ? 'hub_replay' : 'hub')
    : 'local';
  const queuedAt = hubVerified && typeof req.headers['x-summon-queued-at'] === 'string'
    ? req.headers['x-summon-queued-at']
    : null;
  const body = await webhookRequestBody(req, 1024 * 1024);
  const result = platform.webhooks.ingest(decodeURIComponent(webhookMatch[1]), rawAuth, body, {
    idempotencyKey,
    hubVerified,
    source,
    queuedAt,
  });
  return json(res, 200, result);
}

async function uploadAttachment(req, res, params, platform, attachments) {
  const rawName = req.headers['x-attachment-name'] || params.get('name') || '';
  const decodedName = rawName ? decodeURIComponent(String(rawName)) : '';
  const clientId = req.headers['x-summon-client-id'];
  const { record, existing } = platform.calls.begin('upload_attachment', { actor: user, clientId });
  if (existing && record.status !== 'prepared') return json(res, 200, platform.calls.replay(record, { actor: user }));
  try {
    const result = await attachments.uploadStream(req, {
      name: decodedName,
      mimeType: String(req.headers['content-type'] || 'application/octet-stream'),
      ownerId: user.id,
      id: record.id,
    });
    return json(res, 200, platform.calls.finish(record.id, 'completed', result));
  } catch (error) {
    platform.calls.fail(record.id, error);
    throw error;
  }
}
