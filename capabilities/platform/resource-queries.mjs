import { basename, resolve } from 'node:path';
import { listBotMemoryItems, readBotFolderFile, validateBotRelPath } from '../bot-management/folders.mjs';
import { readHostExperience, readHostProfile, readRoomMemory } from '../memory/store.mjs';
import { botRecords, directoryEntry } from '../bot-management/service.mjs';
import { waitRecords } from './calls.mjs';
import { page, reject, sameRef } from './contract.mjs';
import { canFindTeam } from './resource-visibility.mjs';
import { findEvents, findSessions, findCalls, findWaits } from './resource-records.mjs';
import { goalDrivenCapabilitySearch } from './resource-capabilities.mjs';
import { pageResources } from './resource-projections.mjs';

function findWorkspaces(platform, actor, scope, context) {
  let items;
  const origin = platform.projects.projectRoom(context);
  if (scope?.kind === 'room') {
    const room = (actor.kind === 'user' || sameRef(origin, scope) || platform.canReadSpace(actor, scope, context))
      ? platform.store.get('rooms', scope.id)
      : null;
    if (room) {
      const { roomWorkspace, attachedWorkspaces } = platform.projects.roomWorkspaces(room);
      items = [
        ...(roomWorkspace ? [{ id: roomWorkspace.id, name: roomWorkspace.name, path: roomWorkspace.path, write: true, role: 'room_default', room_workspace: true, room_id: room.id, kind: 'workspace' }] : []),
        ...attachedWorkspaces.map(({ id, name, path, write }) => ({ id, name, path, write, role: 'attached', kind: 'workspace' })),
      ];
    } else {
      items = [];
    }
  } else {
    items = platform.projects.records().filter(item =>
      platform.projects.available(item.id, actor, context))
      .map(({ id, name, path, write, revision }) => ({ id, name, path, write, revision, kind: 'workspace' }));
  }
  return items;
}

function capabilityResults(platform, query, context, cursor, pageLimit) {
  const unified = goalDrivenCapabilitySearch(platform, query, context);
  const pagedCaps = page(unified, cursor, pageLimit);
  return {
    ...pagedCaps,
    total: unified.length,
    ...(unified.length ? {} : { hint: '当前本机能力、活经验与本项目活规矩中未命中该目标；可按需用 exec 只读探测本机 PATH/环境，或告知用户具体缺失环节。' }),
  };
}

export async function find(platform, { kind, scope, query, cursor }, context) {
  const { actor } = context;
  if (scope && !platform.visibility.canReadReference(scope, context)) reject('scope_unavailable', 'Search scope is unavailable', 404);
  const pageLimit = kind === 'session' ? 15 : ['call', 'event', 'wait', 'wakeup'].includes(kind) ? 20 : 50;
  const hasQuery = Boolean(query?.trim());
  const fastFirstPage = !hasQuery && !cursor;
  const request = { actor, scope, context, hasQuery, query, cursor, pageLimit };
  let cursorConsumed = false;
  let items;
  switch (kind) {
    case 'engine': {
      items = platform.engines.list({ fresh: actor.kind === 'user' });
      break;
    }
    case 'capability': {
      if (hasQuery) return capabilityResults(platform, query, context, cursor, pageLimit);
      items = platform.capabilities.list({ lookupBot: id => platform.store.get(botRecords, id) });
      break;
    }
    case 'knowledge': {
      items = platform.knowledge.list({ includeSnippet: Boolean(query?.trim()) });
      break;
    }
    case 'vault': {
      items = platform.secrets?.listVaultCatalog?.().items || [];
      break;
    }
    case 'bot': {
      const team = canFindTeam(context);
      const members = scope?.kind === 'room' ? new Set(platform.audience.roomMembers(scope.id)) : null;
      items = platform.manager.list().filter(bot => (!scope || members?.has(bot.id)) &&
        (team ? !bot.archivedAt : platform.visibleBot(bot, context)))
        .map(bot => team ? directoryEntry(bot) : platform.manager.view(bot, actor, { details: !context.session }));
      break;
    }
    case 'room': items = platform.room.readableRooms(actor.id, { includeCrossRoomGroups: actor.kind === 'bot' })
      .map(room => ({ ...room, kind: 'room' })); break;
    case 'event': items = findEvents(platform, actor, scope, context, fastFirstPage); break;
    case 'file':
      if (scope?.kind === 'workspace') return platform.projects.entries({ ref: scope, query, cursor }, context);
      items = platform.files.list(context, scope);
      break;
    case 'session':
      items = findSessions(platform, request);
      cursorConsumed = !hasQuery;
      break;
    case 'conversation':
      items = platform.executions.list(context, scope).filter(item => item.kind === kind);
      break;
    case 'workspace': items = findWorkspaces(platform, actor, scope, context); break;
    case 'wakeup': items = platform.deliveries.list(context, scope); break;
    case 'call':
      items = findCalls(platform, request);
      cursorConsumed = !hasQuery;
      break;
    case 'wait':
      items = findWaits(platform, request);
      cursorConsumed = !hasQuery;
      break;
    case 'tension':
      items = platform.field ? platform.field.listTensions({
        actor,
        platform: platform.audience,
        room_id: scope?.kind === 'room' ? scope.id : null,
      }) : [];
      break;
    case 'idea':
      items = platform.field ? platform.field.listIdeas({
        actor,
        platform: platform.audience,
        room_id: scope?.kind === 'room' ? scope.id : null,
      }) : [];
      break;
    default: items = [];
  }
  return pageResources(platform, { kind, query, cursor: cursorConsumed ? null : cursor, pageLimit, context }, items);
}

function readBot(platform, args, context, ref) {
  const bot = platform.manager.get(ref.id);
  const targetPath = args.path ?? args.directory;
  if (targetPath !== undefined) {
    const cleanTarget = validateBotRelPath(targetPath);
    if (!platform.manager.canConfigure(context.actor, bot) && (cleanTarget === '.local' || cleanTarget.startsWith('.local/'))) {
      reject('file_forbidden', 'Cannot read another Bot’s private local files', 403);
    }
    return { ref, ...readBotFolderFile(platform.dataRoot, bot.id, cleanTarget, { allowDirectory: true }) };
  }
  if (!platform.visibleBot(bot, context)) return directoryEntry(bot);
  const view = platform.manager.view(bot, context.actor, { details: !context.session });
  const memory_items = !context.session ? listBotMemoryItems(platform.dataRoot, bot.id) : undefined;
  return memory_items !== undefined ? { ...view, memory_items } : view;
}

function readKnowledge(platform, args, context, ref) {
  const targetPath = String(args.path || (ref.id !== 'shared' ? ref.id : '')).trim();
  if (!targetPath) {
    return { ref, kind: 'knowledge', id: 'shared', dir: platform.knowledge.dir(), items: platform.knowledge.list() };
  }
  const doc = platform.knowledge.read(targetPath);
  platform.knowledge.recordAdoption(doc.path);
  if (context.actor.kind === 'bot' || args.cursor != null || args.limit != null) {
    const { content, ...meta } = doc;
    return platform.files.pageText({ ref, ...meta }, content, args.cursor, args.limit);
  }
  return { ref, ...doc };
}

function readRoom(platform, args, context, ref) {
  const cleanRoomPath = String(args.path || '').trim().toLowerCase();
  if (cleanRoomPath === 'playbook.md' || cleanRoomPath === 'memory.md') {
    const room = platform.store.get('rooms', ref.id);
    const snap = readRoomMemory(platform.dataRoot, ref.id);
    return {
      kind: 'project_memory',
      room_name: room?.name || '',
      path: 'playbook.md',
      content: snap.content,
      entry_count: snap.entry_count,
      updated_at: snap.updated_at,
      size: snap.size,
    };
  }
  const roomReadArgs = context.actor.kind === 'bot' && args.limit === undefined ? { ...args, limit: 15 } : args;
  return platform.room.read(roomReadArgs, context.actor.id, { allowCrossRoomGroup: context.actor.kind === 'bot' });
}

async function readWorkspace(platform, args, context, ref) {
  if (args.directory !== undefined) return platform.projects.entries(args, context);
  if (args.path === undefined) {
    const record = platform.projects.records().find(item => item.id === ref.id);
    if (record) return record;
    const ws = platform.projects.workspace(ref, context);
    return { id: ws.path, kind: 'workspace', name: basename(ws.path) || ws.path, path: ws.path, write: ws.write };
  }
  const workspace = platform.projects.fileAccess(ref, context);
  try {
    return await platform.files.readWorkspace(args, workspace, platform.projects.protectedDirectories(), () => {}, context);
  } catch (error) {
    if (error.status !== 404) throw error;
    let listing;
    try { listing = await platform.projects.entries({ ref, limit: 12 }, context); }
    catch (failure) {
      if (![403, 404].includes(failure.status) && !['ENOENT', 'EACCES', 'EPERM'].includes(failure.code)) throw failure;
    }
    error.details = { ...error.details, missing_path: args.path, workspace_entries: listing, room_originals: platform.roomWork.readSources(context) };
    throw error;
  }
}

function readSkillPath(platform, skillRel) {
  const lookupBot = id => platform.store.get(botRecords, id);
  if (!skillRel) {
    return {
      ref: { kind: 'capability', id: 'skills' },
      kind: 'capability_list',
      items: platform.capabilities.list({ lookupBot }),
      hint: '平台技能请使用 summon_find({kind:"capability"}) 或 summon_read({ref:{kind:"capability",id:"<id>"},path:"SKILL.md"}) 读取。',
    };
  }
  const [capId, ...rest] = skillRel.split('/').filter(Boolean);
  const relPath = rest.join('/');
  try {
    if (relPath) {
      return { ref: { kind: 'capability', id: capId }, ...platform.capabilities.readFile(capId, relPath) };
    }
    return platform.capabilities.get(capId, { lookupBot });
  } catch (err) {
    if (err?.status === 404) {
      const available = platform.capabilities.list().map(item => item.id);
      reject('capability_not_found', `未找到技能「${capId}」（可用技能：${available.join(', ') || '无'}；读取技能请用 summon_read({ref:{kind:"capability",id:"<id>"}})）`, 404, { available_skills: available });
    }
    throw err;
  }
}

export async function read(platform, args, context) {
  const { ref } = args;
  if (ref.kind === 'wait') {
    const wait = platform.store.get(waitRecords, ref.id);
    if (!wait || context.actor.kind !== 'user' && wait.bot_id !== context.actor.id ||
        context.session && wait.session_id !== context.session.id) {
      reject('wait_not_found', 'Wait is unavailable', 404);
    }
    return { ...wait, kind: 'wait' };
  }
  if (ref.kind === 'user' && ref.id === 'user') {
    const cleanUserPath = String(args.path || '').trim();
    if (cleanUserPath === 'host-profile.md') {
      return { ref, kind: 'host_profile', path: 'host-profile.md', ...readHostProfile(platform.dataRoot) };
    }
    if (cleanUserPath === 'host-experience.md') {
      return { ref, kind: 'host_experience', path: 'host-experience.md', ...readHostExperience(platform.dataRoot) };
    }
  }
  if (ref.kind === 'file' && !platform.visibility.canReadReference(ref, context) && platform.capabilities) {
    const candidateRaw = String(args.path || args.directory || ref.id || '').trim().replace(/\\/g, '/');
    const dataSkillsPrefix = `${resolve(platform.dataRoot).replace(/\\/g, '/').replace(/\/+$/, '')}/skills`;
    let skillRel = null;
    if (candidateRaw === 'skills' || candidateRaw.startsWith('skills/')) {
      skillRel = candidateRaw.slice('skills'.length).replace(/^\/+/, '');
    } else if (candidateRaw.toLowerCase() === dataSkillsPrefix.toLowerCase() || candidateRaw.toLowerCase().startsWith(`${dataSkillsPrefix.toLowerCase()}/`)) {
      skillRel = candidateRaw.slice(dataSkillsPrefix.length).replace(/^\/+/, '');
    }
    if (skillRel !== null) return readSkillPath(platform, skillRel);
  }
  if (!platform.visibility.canReadReference(ref, context)) reject('object_not_found', 'Object is unavailable', 404);
  switch (ref.kind) {
    case 'bot': return readBot(platform, args, context, ref);
    case 'engine': {
      if (args.path !== undefined) {
        return { ref, ...platform.engines.readFile(ref.id, args.path) };
      }
      return platform.engines.get(ref.id, { fresh: context.actor.kind === 'user' });
    }
    case 'capability': {
      if (args.path !== undefined) {
        return { ref, ...platform.capabilities.readFile(ref.id, args.path) };
      }
      return platform.capabilities.get(ref.id, { lookupBot: id => platform.store.get(botRecords, id) });
    }
    case 'knowledge': return readKnowledge(platform, args, context, ref);
    case 'room': return readRoom(platform, args, context, ref);
    case 'event': {
      const event = platform.store.get('platform-events', ref.id) ?? platform.calls.resolveReceiptEvent(ref.id);
      return event ?? platform.room.read(args, context.actor.id, { allowCrossRoomGroup: context.actor.kind === 'bot' });
    }
    case 'file': return platform.files.readObject(ref.id, context, args.cursor, args.limit, args.revision);
    case 'workspace_file': return read(platform, { ...args, ref: { kind: 'workspace', id: ref.workspace_id }, path: ref.path }, context);
    case 'session': case 'conversation': return platform.executions.read(ref, context, args);
    case 'call': return platform.calls.view(platform.calls.get(ref.id), context);
    case 'wakeup': return platform.deliveries.list(context).find(item => item.id === ref.id);
    case 'tension': {
      const t = platform.field?.getTension(ref.id);
      if (!t || !platform.field.canReadTension(t, context.actor, platform.audience)) reject('object_not_found', 'Tension is unavailable', 404);
      return platform.field.projectTension(t);
    }
    case 'idea': {
      const idea = platform.field?.getIdea(ref.id);
      if (!idea || !platform.field.canReadIdea(idea, context.actor, platform.audience)) reject('object_not_found', 'Idea is unavailable', 404);
      return { ...idea, kind: 'idea' };
    }
    case 'workspace': return readWorkspace(platform, args, context, ref);
    default: reject('object_not_found', 'Object is unavailable', 404);
  }
}
