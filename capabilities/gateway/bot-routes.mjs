import { defaultPaperAvatar } from '../shared/avatar-style.mjs';
import { avatarOf } from '../shared/validation.mjs';
import { botRecords } from '../bot-management/service.mjs';
import { listBotFolderFiles, listBotMemoryItems, readBotFolderFile, writeBotFolderFile } from '../bot-management/folders.mjs';
import { assertRevision, reject, user } from '../platform/contract.mjs';

function requireBotAccess(visible) {
  if (!visible) reject('bot_not_found', 'Bot not found', 404);
}

function saveAvatar(id, avatar, revision, userContext, { platform, emit }) {
  return platform.store.transaction(() => {
    const current = platform.getBot(id);
    requireBotAccess(platform.visibleBot(current, userContext));
    if (revision !== undefined) assertRevision(current.revision, revision);
    const bot = platform.store.save(botRecords, { id, avatar: avatarOf(avatar, current.avatar || defaultPaperAvatar(id)), revision: current.revision + 1 });
    emit('bot');
    return platform.manager.view(bot, user);
  });
}

async function createBot({ args, clientId, userContext }, services) {
  const { platform, mutation } = services;
  const { avatar, ...bot } = args;
  const style = avatar ? avatarOf(avatar) : undefined;
  const result = await mutation('create_bot', bot, clientId);
  if (!style || result.reused) return result;
  const stored = platform.getBot(result.id);
  return stored.revision === result.revision ? { ...saveAvatar(result.id, style, result.revision, userContext, services), call_id: result.call_id } :
    { ...platform.manager.view(stored, user), call_id: result.call_id };
}

async function readBot(bot, params, { platform, read }) {
  const detail = await read(bot, params);
  const folderFiles = Array.isArray(detail?.folder_files) ? detail.folder_files : listBotFolderFiles(platform.dataRoot, bot.id);
  const memory_items = listBotMemoryItems(platform.dataRoot, bot.id, folderFiles);
  return { ...detail, folder_files: folderFiles, memory_items };
}

function botFile(id, { method, params, args, userContext }, { platform, emit }) {
  const bot = platform.getBot(id);
  requireBotAccess(platform.visibleBot(bot, userContext));
  if (method === 'GET') {
    return { bot_id: id, ...readBotFolderFile(platform.dataRoot, id, params.get('path') || '') };
  }
  if (method === 'PUT' || method === 'POST') {
    const written = writeBotFolderFile(platform.dataRoot, id, args.path, args.content);
    if (written.path === 'instructions.md') {
      platform.store.save(botRecords, { id, instructions: args.content, revision: bot.revision + 1 });
    } else if (written.path === 'bot.json') {
      try {
        const parsed = JSON.parse(args.content);
        const patch = { id, revision: bot.revision + 1 };
        if (typeof parsed.name === 'string' && parsed.name.trim()) {
          patch.name = parsed.name.trim().slice(0, 100);
        }
        if (typeof parsed.public_duty === 'string') patch.public_duty = parsed.public_duty.trim().slice(0, 600);
        if (Array.isArray(parsed.env_slots)) patch.env_slots = parsed.env_slots;
        platform.store.save(botRecords, patch);
      } catch {}
    }
    if (written.path.startsWith('skills/') || written.path === 'instructions.md') {
      platform.rebuildKnowledgeIndex();
    }
    emit('bot');
    return { bot_id: id, ...written };
  }
}

async function changeAccess(id, args, userContext, { platform, emit }) {
  const prior = platform.accessFor({ kind: 'bot', id });
  const access = platform.configureAccess(id, args, userContext);
  const model_ids = (prior.model_ids || []).filter(model => !access.model_ids?.includes(model));
  const workspace_ids = (prior.workspace_ids || []).filter(workspace => !access.workspace_ids?.includes(workspace));
  const addedModels = (access.model_ids || []).filter(model => !(prior.model_ids || []).includes(model));
  const addedWorkspaces = (access.workspace_ids || []).filter(workspace => !(prior.workspace_ids || []).includes(workspace));
  if (model_ids.length || workspace_ids.length) await platform.revokeSessions({ kind: 'bot', id, model_ids, workspace_ids });
  if (addedModels.length || addedWorkspaces.length) {
    platform.runtime.resumeRecoveredRuns({ kind: 'bot_access', bot_id: id, model_ids: addedModels, workspace_ids: addedWorkspaces });
  }
  emit('bot');
  return access;
}

export function routeBots(request, services) {
  const { method, path, params, args, userContext, clientId } = request;
  const { platform, list, mutation } = services;
  let match;
  if (path === '/api/bots') {
    if (method === 'GET') return list('bot', params);
    if (method === 'POST') return createBot(request, services);
  }
  if ((match = path.match(/^\/api\/bots\/([^/]+)\/files$/)) && method === 'GET') {
    const id = decodeURIComponent(match[1]);
    requireBotAccess(platform.visibleBot(platform.getBot(id), userContext));
    return { bot_id: id, items: listBotFolderFiles(platform.dataRoot, id) };
  }
  if ((match = path.match(/^\/api\/bots\/([^/]+)\/file$/))) {
    return botFile(decodeURIComponent(match[1]), request, services);
  }
  if ((match = path.match(/^\/api\/bots\/([^/]+)\/(archive|restore)$/))) {
    const id = decodeURIComponent(match[1]);
    if (method === 'POST') {
      return match[2] === 'archive'
        ? platform.archiveBot(id, args.revision, user)
        : platform.restoreBot(id, args.revision, user);
    }
  }
  if ((match = path.match(/^\/api\/bots\/([^/]+)$/))) {
    const bot = { kind: 'bot', id: decodeURIComponent(match[1]) };
    if (method === 'GET') return readBot(bot, params, services);
    if (method === 'PATCH') {
      const { avatar, ...changes } = args;
      if (!avatar) return mutation('configure_bot', { ...changes, bot }, clientId);
      if (Object.keys(changes).some(key => key !== 'revision')) reject('invalid_arguments', 'Avatar and Bot execution settings use separate edits');
      return saveAvatar(bot.id, avatar, changes.revision, userContext, services);
    }
    if (method === 'DELETE') {
      return platform.deleteBot(bot.id, args.revision, user);
    }
  }
  if ((match = path.match(/^\/api\/bots\/([^/]+)\/access$/))) {
    const id = decodeURIComponent(match[1]);
    requireBotAccess(platform.visibleBot(platform.getBot(id), userContext));
    if (method === 'GET') {
      const current = platform.accessFor({ kind: 'bot', id });
      return { id, revision: current.revision ?? 0, model_ids: current.model_ids || [], workspace_ids: current.workspace_ids || [] };
    }
    if (method === 'PATCH') return changeAccess(id, args, userContext, services);
  }
}
