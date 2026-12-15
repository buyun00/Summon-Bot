import { reject, user } from '../platform/contract.mjs';

function download(platform, ref, params, userContext) {
  const revParam = params.get('revision');
  const rev = revParam != null && revParam !== '' ? Number(revParam) : undefined;
  if (rev !== undefined && (!Number.isSafeInteger(rev) || rev < 1)) {
    reject('invalid_arguments', 'File revision must be a positive integer');
  }
  return platform.files.download(ref.id, userContext, rev, {
    preview: params.get('preview') === '1',
    thumb: params.get('thumb') === '1',
  });
}

async function upload({ args, userContext, clientId }, { platform, attachments }) {
  const { record, existing } = platform.calls.begin('upload_attachment', { ...userContext, clientId });
  if (existing && record.status !== 'prepared') return platform.calls.replay(record, userContext);
  try {
    const result = await attachments.upload(args, { ownerId: user.id, id: record.id });
    return platform.calls.finish(record.id, 'completed', result);
  } catch (error) { platform.calls.fail(record.id, error); throw error; }
}

async function readAttachment(match, params, { room, attachments }) {
  const id = decodeURIComponent(match[1]);
  room.attachment(id, user.id);
  const file = await attachments.read(id, match[2] === 'view' ? 'view' : match[2] === 'preview', { thumb: params.get('thumb') === '1' });
  room.attachment(id, user.id);
  return file;
}

async function updateWorkspace(ref, args, userContext, platform) {
  const prior = platform.workspaceRecords().find(workspace => workspace.id === ref.id);
  const result = platform.configureWorkspace({ ...args, id: ref.id }, userContext);
  if (prior && (prior.path !== result.path || prior.write !== false && !result.write)) await platform.revokeSessions(ref);
  if (!prior || prior.path !== result.path || (prior.write === false && result.write !== false)) {
    platform.runtime.resumeRecoveredRuns({ kind: 'workspace', id: ref.id });
  }
  return result;
}

export function routeFiles(request, services) {
  const { method, path, params, args, clientId, userContext } = request;
  const { platform, read, list, mutation } = services;
  let match;
  if (path === '/api/files') {
    if (method === 'GET') return list('file', params);
    if (method === 'POST') return mutation('save_file', args, clientId);
  }
  if ((match = path.match(/^\/api\/files\/([^/]+)(\/download)?$/))) {
    const ref = { kind: 'file', id: decodeURIComponent(match[1]) };
    if (['GET', 'HEAD'].includes(method) && match[2]) {
      return download(platform, ref, params, userContext);
    }
    if (method === 'GET' && !match[2]) return read(ref, params);
  }
  if (path === '/api/attachments' && method === 'POST') return upload(request, services);
  if (['GET', 'HEAD'].includes(method) && (match = path.match(/^\/api\/attachments\/([^/]+)(?:\/(preview|view))?$/))) {
    return readAttachment(match, params, services);
  }
  if (path === '/api/workspaces') {
    if (method === 'GET') return list('workspace', params);
    if (method === 'POST') return platform.configureWorkspace(args);
  }
  if ((match = path.match(/^\/api\/workspaces\/([^/]+)\/file$/))) {
    const ref = { kind: 'workspace', id: decodeURIComponent(match[1]) };
    if (['GET', 'HEAD'].includes(method)) {
      const filePath = params.get('path') || '';
      return platform.streamWorkspaceFile(ref.id, filePath, userContext, {
        preview: params.get('preview') === '1',
        thumb: params.get('thumb') === '1',
      });
    }
  }
  if ((match = path.match(/^\/api\/workspaces\/([^/]+)$/))) {
    const ref = { kind: 'workspace', id: decodeURIComponent(match[1]) };
    if (method === 'GET') return read(ref, params);
    if (method === 'PATCH') return updateWorkspace(ref, args, userContext, platform);
  }
}
