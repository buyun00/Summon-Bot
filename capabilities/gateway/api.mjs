import { reject, user } from '../platform/contract.mjs';
import { userExecutionPage } from '../platform/execution-pages.mjs';
import { buildState, routeActivity, routeRuntime } from './activity-routes.mjs';
import { routeBots } from './bot-routes.mjs';
import { routeFiles } from './file-routes.mjs';
import { routeEngines, routeModels } from './model-routes.mjs';
import { routeProfile } from './profile-routes.mjs';
import { routeRooms } from './room-routes.mjs';

const routeRef = (kind, id) => ({ kind, id: decodeURIComponent(id) });

function idempotency(header, bodyId) {
  if (header !== undefined && bodyId !== undefined && header !== bodyId) reject('client_id_conflict', 'Client request IDs do not match', 409);
  const id = header ?? bodyId;
  if (id !== undefined && (typeof id !== 'string' || !id.trim() || id.length > 160 || /[\p{Cc}]/u.test(id))) {
    reject('invalid_client_id', 'Invalid client request ID');
  }
  return id;
}

function scopeOf(params) {
  if (params.has('room')) return { kind: 'room', id: params.get('room') };
  if (params.has('bot')) return { kind: 'bot', id: params.get('bot') };
  if (params.has('space_kind') && params.has('space_id')) return { kind: params.get('space_kind'), id: params.get('space_id') };
  return undefined;
}

function callResponse(result, callId) {
  return callId ? { ...result, call_id: callId } : result;
}

function readReference(platform, userContext, ref, params) {
  const limit = params.has('limit') ? Number(params.get('limit')) : undefined;
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)) reject('invalid_page', 'Invalid page size');
  const revision = params.has('revision') ? Number(params.get('revision')) : undefined;
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) reject('invalid_revision', 'Invalid revision number');
  return platform.read({ ref, cursor: params.get('cursor') || undefined, limit,
    ...(revision !== undefined && { revision }),
    ...(ref.kind === 'workspace' && params.has('path') && { path: params.get('path') }),
    ...(ref.kind === 'workspace' && params.has('directory') && { directory: params.get('directory') }) }, userContext);
}

function routeExecutions({ method, path, params, args, userContext, clientId }, { platform, read, list, mutation }) {
  let match;
  if (path === '/api/wakeups') {
    if (method === 'GET') return list('wakeup', params);
    if (method === 'POST') return mutation('set_wakeup', args, clientId);
  }
  if ((match = path.match(/^\/api\/wakeups\/([^/]+)$/)) && method === 'DELETE') {
    return platform.deliveries.remove(decodeURIComponent(match[1]), args.revision, userContext);
  }
  if (path === '/api/executions' && method === 'GET') {
    const scope = scopeOf(params);
    if (scope && !platform.canReadReference(scope, userContext)) reject('scope_unavailable', 'Search scope is unavailable', 404);
    return userExecutionPage(platform.executions, scope, params.get('cursor'), params.get('order') === 'recent');
  }
  if (path === '/api/events' && method === 'GET') return list('event', params);
  if (method === 'GET' && (match = path.match(/^\/api\/events\/([^/]+)\/deliveries$/))) {
    const ref = routeRef('event', match[1]);
    if (!platform.canReadReference(ref, userContext)) reject('object_not_found', 'Event is unavailable', 404);
    return { event: ref, deliveries: platform.eventDeliveries(ref.id) };
  }
  if (method === 'GET' && (match = path.match(/^\/api\/events\/([^/]+)$/))) return read(routeRef('event', match[1]), params);
  if (method === 'POST') {
    if (path === '/api/executions') return mutation('open_session', args, clientId);
    if (path === '/api/executions/input') return mutation('send_input', args, clientId);
    if (path === '/api/executions/stop') return mutation('stop_session', args, clientId);
    if (path === '/api/executions/retry') return platform.retryExecution(args, user);
  }
  if (method === 'GET' && (match = path.match(/^\/api\/executions\/(session|conversation)\/([^/]+)$/))) return read(routeRef(match[1], match[2]), params);
  if (method === 'GET' && (match = path.match(/^\/api\/calls\/([^/]+)$/))) return read(routeRef('call', match[1]), params);
}

function routeSecrets({ method, path, args, clientId }, secrets) {
  let match;
  if (path === '/api/vault' && method === 'GET') return secrets.listVaultForUser();
  if (path === '/api/vault' && method === 'POST') return secrets.saveVaultItem(args);
  if ((match = path.match(/^\/api\/vault\/([^/]+)\/reveal$/)) && method === 'POST') {
    return secrets.revealVaultSecret(decodeURIComponent(match[1]), args?.key ?? null);
  }
  if ((match = path.match(/^\/api\/vault\/([^/]+)$/)) && method === 'DELETE') {
    return secrets.deleteVaultItem(decodeURIComponent(match[1]));
  }
  if (path === '/api/secrets/env' && method === 'GET') return secrets.listEnvKeys();
  if ((match = path.match(/^\/api\/secrets\/env\/([^/]+)$/)) && method === 'DELETE') {
    return secrets.deleteEnvSecret(decodeURIComponent(match[1]));
  }
  if (path === '/api/secrets/deliver' && method === 'POST') return secrets.deliver(args, clientId);
}

function routePlatform({ method, path, args, clientId, userContext }, platform) {
  let match;
  if (method === 'GET' && path === '/api/health') return { ok: true, service: 'summon-platform' };
  if (method === 'GET' && path === '/api/internal/webhooks-sync') return platform.webhooks.exportSyncList();
  if (method === 'POST' && (match = path.match(/^\/api\/platform\/([a-z_]+)$/))) {
    if (Object.keys(args).some(key => key !== 'arguments')) reject('invalid_arguments', 'The platform request contains unsupported fields');
    return platform.executeTool(match[1], args.arguments ?? {}, { ...userContext, clientId });
  }
}

function routePush({ method, path, args }, push) {
  if (path === '/api/push/status' && method === 'GET') return push.status();
  if (path === '/api/push/devices') {
    if (method === 'POST') return push.register(args);
    if (method === 'DELETE') return push.remove(args);
  }
}

export function createApi({ platform, room, attachments, models, exec, secrets, push, sync, historyEpoch, emit, getUsage }) {
  return async function route(method, path, params, body, clientHeader) {
    const {
      clientId: rawClientId,
      clientMessageId: rawClientMessageId,
      client_message_id: rawSnakeClientMessageId,
      ...args
    } = body;
    const bodyCandidates = [rawClientId, rawClientMessageId, rawSnakeClientMessageId].filter(v => v !== undefined);
    if (bodyCandidates.length > 1 && new Set(bodyCandidates).size > 1) {
      reject('client_id_conflict', 'Client request IDs do not match', 409);
    }
    const bodyClientId = bodyCandidates[0];
    const clientId = idempotency(clientHeader, bodyClientId);
    const userContext = { actor: user };
    const request = { method, path, params, args, clientId, userContext };
    const list = (kind, params) => platform.find({ kind, scope: scopeOf(params), query: params.get('query') || undefined,
      cursor: params.get('cursor') || undefined }, userContext);
    const read = (ref, params) => readReference(platform, userContext, ref, params);
    const mutation = async (name, body, clientId) => {
      const { result, call_id } = await platform.executeTool(name, body, { ...userContext, clientId });
      return callResponse(result, call_id);
    };
    const snapshot = (key, value, params) => params.get('sync') === '1'
      ? { ...sync.respond(key, value, params.get('since'), { taskDeltas: params.get('taskDeltas') === '1' }), historyEpoch } : value;

    // Each /api/ namespace has a single owner. A handled request can itself return undefined.
    switch (path.match(/^\/api\/([^/]+)/)?.[1]) {
      case 'health':
      case 'internal':
      case 'platform':
        return routePlatform(request, platform);
      case 'state':
        if (method === 'GET' && path === '/api/state') {
          const state = buildState({ platform, room, models, historyEpoch, userContext });
          return snapshot('state', state, params);
        }
        return undefined;
      case 'runtime':
        return routeRuntime(request, { platform, room });
      case 'ui-preferences':
      case 'proactive-settings':
      case 'presence':
      case 'delivery':
      case 'mandates':
      case 'cognition':
      case 'field':
      case 'messages':
      case 'summon':
        return routeActivity(request, { platform, room, mutation, emit });
      case 'user-profile':
      case 'host-profile':
      case 'host-experience':
        return routeProfile(request, { platform, emit });
      case 'usage':
        if (method === 'GET' && path === '/api/usage') return getUsage(params, userContext);
        return undefined;
      case 'push':
        return routePush(request, push);
      case 'bots':
        return routeBots(request, { platform, emit, list, read, mutation });
      case 'rooms':
        return routeRooms(request, { platform, room, emit, sync, historyEpoch, list, read, mutation, snapshot });
      case 'engines':
      case 'capabilities':
      case 'knowledge':
        return routeEngines(request, { platform, models, emit });
      case 'model-settings':
      case 'onboarding':
        return routeModels(request, { platform, models });
      case 'wakeups':
      case 'executions':
      case 'events':
      case 'calls':
        return routeExecutions(request, { platform, read, list, mutation });
      case 'files':
      case 'attachments':
      case 'workspaces':
        return routeFiles(request, { platform, room, attachments, read, list, mutation });
      case 'vault':
      case 'secrets':
        return routeSecrets(request, secrets);
    }
    return undefined;
  };
}
