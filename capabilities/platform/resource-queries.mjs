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
import { unifiedBusinessSearch } from './resource-unified-search.mjs';

function findWorkspaces(platform, actor, scope, context) {
  let items;
  if (scope?.kind === 'room') {
    const canReadRoom = actor.kind === 'user' || platform.visibility.canReadRoomHistory(actor, scope);
    const room = canReadRoom ? platform.store.get('rooms', scope.id) : null;
    if (room) {
      const { roomWorkspace, attachedWorkspaces } = platform.projects.roomWorkspaces(room);
      const canWriteRoom = platform.visibility.canWriteSpace(actor, scope, context);
      items = [
        ...(roomWorkspace ? [{
          id: roomWorkspace.id,
          name: roomWorkspace.name,
          path: roomWorkspace.path,
          write: canWriteRoom,
          role: 'room_default',
          room_workspace: true,
          room_id: room.id,
          origin: { room_id: room.id, room_name: room.name || '', archived: Boolean(room.archivedAt) },
          kind: 'workspace',
        }] : []),
        ...attachedWorkspaces.map(({ id, name, path, write }) => ({
          id,
          name,
          path,
          write: Boolean(write !== false && (actor.kind === 'user' || canWriteRoom)),
          role: 'attached',
          origin: { room_id: room.id, room_name: room.name || '', archived: Boolean(room.archivedAt) },
          kind: 'workspace',
        })),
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
  const hasQuery = Boolean(query?.trim());
  if (!kind) {
    if (!hasQuery) reject('invalid_arguments', 'Specify kind or non-empty query for find');
    return unifiedBusinessSearch(platform, { query, scope, cursor, context, pageLimit: 20 });
  }
  const pageLimit = kind === 'session' ? 15 : ['call', 'event', 'wait', 'wakeup'].includes(kind) ? 20 : 50;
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
  // Count adoption only on initial read, never double-counting paginated follow-ups.
  if (args.cursor == null) platform.knowledge.recordAdoption(doc.path);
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
      room_id: ref.id,
      room_name: room?.name || '',
      origin: { room_id: ref.id, room_name: room?.name || '', archived: Boolean(room?.archivedAt) },
      use: 'reference',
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
  const resolution = typeof platform.visibility.resolveRead === 'function'
    ? platform.visibility.resolveRead(ref, context)
    : { access: platform.visibility.canReadReference(ref, context) ? 'original' : 'unavailable' };
  if (resolution.access === 'unavailable') reject('object_not_found', 'Object is unavailable', 404);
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
      if (event) {
        if (resolution.access === 'view') {
          const res = event.result && typeof event.result === 'object' ? event.result : null;
          const includeReceiptOrigin = event.type === 'call.receipt' && context.actor.kind === 'user';
          const status = event.status || res?.status || undefined;
          const summary = event.summary || res?.summary || undefined;
          const output = event.output !== undefined ? event.output : (res?.output !== undefined ? res.output : undefined);
          const artifacts = Array.isArray(event.artifacts) ? event.artifacts : (Array.isArray(res?.artifacts) ? res.artifacts : undefined);
          const error = event.error !== undefined ? event.error : (res?.error !== undefined ? res.error : undefined);
          const code = event.code || res?.code || undefined;
          const exitCode = Number.isInteger(event.exit_code)
            ? event.exit_code
            : (Number.isInteger(res?.exit_code) ? res.exit_code : undefined);
          const exitSignal = event.exit_signal || res?.exit_signal || undefined;
          return {
            kind: event.kind || 'event',
            id: event.id,
            type: event.type,
            ...(event.time || event.createdAt ? { time: event.time || event.createdAt } : {}),
            ...(status ? { status } : {}),
            ...(event.call_id ? { call_id: event.call_id } : {}),
            ...(event.target ? { target: event.target } : {}),
            ...(includeReceiptOrigin && event.origin_room ? { origin_room: event.origin_room } : {}),
            ...(includeReceiptOrigin && event.origin_message_id ? { origin_message_id: event.origin_message_id } : {}),
            ...(event.type === 'work.tool' && event.execution ? { execution: event.execution } : {}),
            ...(event.type === 'work.tool' && event.fact ? { fact: event.fact } : {}),
            ...(summary ? { summary } : {}),
            ...(event.text ? { text: event.text } : {}),
            ...(output !== undefined ? { output } : {}),
            ...(artifacts ? { artifacts } : {}),
            ...(error !== undefined ? { error } : {}),
            ...(code ? { code } : {}),
            ...(exitCode !== undefined ? { exit_code: exitCode } : {}),
            ...(exitSignal ? { exit_signal: exitSignal } : {}),
            ...(res?.session_status ? { session_status: res.session_status } : {}),
            ...(res?.input_status ? { input_status: res.input_status } : {}),
            ...(resolution.origin ? { origin: resolution.origin } : {}),
            access_tier: 'view',
            use: 'reference',
          };
        }
        return {
          ...event,
          ...(resolution.origin ? { origin: resolution.origin } : {}),
        };
      }
      return platform.room.read(args, context.actor.id, { allowCrossRoomGroup: context.actor.kind === 'bot' });
    }
    case 'file': return platform.files.readObject(ref.id, context, args.cursor, args.limit, args.revision);
    case 'workspace_file': return read(platform, { ...args, ref: { kind: 'workspace', id: ref.workspace_id }, path: ref.path }, context);
    case 'session': case 'conversation': return platform.executions.read(ref, context, args);
    case 'call': return platform.calls.view(platform.calls.get(ref.id), context);
    case 'wakeup': return platform.deliveries.list(context).find(item => item.id === ref.id);
    case 'tension': {
      const t = platform.field?.getTension(ref.id);
      if (!t || !platform.field.canReadTension(t, context.actor, platform.audience)) reject('object_not_found', 'Tension is unavailable', 404);
      const projected = platform.field.projectTension(t);
      return resolution.access === 'view'
        ? {
            kind: 'tension',
            id: projected.id,
            revision: projected.revision,
            domain: projected.domain,
            subject: projected.subject,
            summary: projected.summary,
            status: projected.status,
            delivery_owner: projected.delivery_owner || null,
            ...(projected.deliverable ? { deliverable: projected.deliverable } : {}),
            ...(projected.resolution ? { resolution: projected.resolution } : {}),
            ...(resolution.origin ? { origin: resolution.origin } : {}),
            access_tier: 'view',
            use: 'reference',
          }
        : projected;
    }
    case 'idea': {
      const idea = platform.field?.getIdea(ref.id);
      if (!idea || !platform.field.canReadIdea(idea, context.actor, platform.audience)) reject('object_not_found', 'Idea is unavailable', 404);
      return {
        ...idea,
        kind: 'idea',
        ...(resolution.origin ? { origin: resolution.origin } : {}),
        ...(resolution.access === 'view' ? { access_tier: 'view', use: 'reference' } : {}),
      };
    }
    case 'work_case': {
      const wc = platform.store.get('work-cases', ref.id);
      if (!wc) reject('object_not_found', 'Work case is unavailable', 404);
      const isPrivileged = context.actor?.kind === 'user' || context.actor?.kind === 'platform';
      const visibleTurns = isPrivileged || !Array.isArray(wc.turns)
        ? wc.turns
        : wc.turns.filter(turn => {
            if (!turn) return false;
            const sess = turn.session_id ? platform.store.get('platform-sessions', turn.session_id) : null;
            const isPrivTurn = turn.private_work === true || sess?.private_work === true;
            if (!isPrivTurn) return true;
            const ownerId = turn.owner_bot_id || sess?.owner?.id || sess?.execution_actor?.id || sess?.bot_id || null;
            return Boolean(ownerId && context.actor?.id === ownerId);
          });
      return {
        ...wc,
        ...(Array.isArray(visibleTurns) ? { turns: visibleTurns } : {}),
        kind: 'work_case',
        ref,
        read_args: { ref },
        ...(resolution.origin ? { origin: resolution.origin } : {}),
        revision: wc.goal_revision || 1,
        use: 'reference',
      };
    }
    case 'claim': {
      const claim = platform.store.get('cognition-claims', ref.id);
      if (!claim) reject('object_not_found', 'Claim is unavailable', 404);
      return {
        ...claim,
        kind: 'claim',
        ref,
        read_args: { ref },
        ...(resolution.origin ? { origin: resolution.origin } : {}),
        revision: claim.revision || 1,
        use: 'reference',
      };
    }
    case 'open_question': {
      const q = platform.store.get('open-questions', ref.id);
      if (!q) reject('object_not_found', 'Open question is unavailable', 404);
      return {
        ...q,
        kind: 'open_question',
        ref,
        read_args: { ref },
        ...(resolution.origin ? { origin: resolution.origin } : {}),
        revision: q.evidence_version || 1,
        use: 'reference',
      };
    }
    case 'task': {
      const task = platform.store.get('room-tasks', ref.id);
      if (!task) reject('object_not_found', 'Task is unavailable', 404);
      return {
        kind: 'task_snapshot',
        id: task.id,
        ref,
        read_args: { ref },
        title: task.title,
        status: task.status,
        intent: task.intent || 'inquiry',
        done_criteria: task.done_criteria || null,
        goal_revision: task.goal_revision || 1,
        revision: task.revision || 1,
        owner_bot_id: task.owner_bot_id || null,
        ...(task.waiting_reason ? { waiting_reason: task.waiting_reason } : {}),
        ...(task.live_summary ? { live_summary: task.live_summary } : {}),
        ...(Array.isArray(task.steps) ? { steps: task.steps } : {}),
        ...(Array.isArray(task.active_constraints) ? { active_constraints: task.active_constraints } : {}),
        ...(resolution.origin ? { origin: resolution.origin } : {}),
        as_of: new Date().toISOString(),
        access_tier: 'view',
        use: 'reference',
        note: '此为按需读取的时间点只读任务快照，不会导入当前群待办，也不授予修改、订阅或接管权限。',
      };
    }
    case 'workspace': return readWorkspace(platform, args, context, ref);
    default: reject('object_not_found', 'Object is unavailable', 404);
  }
}
