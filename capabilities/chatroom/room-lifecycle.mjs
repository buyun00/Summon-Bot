import { randomUUID } from 'node:crypto';
import { fail } from '../shared/validation.mjs';
import { assertRevision, idOf, identity } from '../platform/contract.mjs';
import { botMaintenanceRoomId, isBuiltinSystemRoom, summonHubRoomId } from '../bot-management/roles.mjs';
import { list, references, titleOf, normalizeRoomNameKey, refKey, VALID_INITIATIVE_POLICIES, VALID_ROOM_PRESENTATIONS, defaultInitiativePolicy, defaultRoomPresentation, directMembers, enrichAttachmentMedia, rowMessage } from './message-data.mjs';

export function validateMembers(service, members, actor) {
  for (const member of members) {
    if (member === actor || member === 'user') continue;
    const bot = service.manager.get(member);
    if (bot.archivedAt) fail('此 Bot 无法加入会话', 403);
  }
}

export function ensureMaintenanceRoom(service, { defaultWorkspaceId = null } = {}) {
  const existing = service.store.get('rooms', botMaintenanceRoomId);
  const summon = service.manager.ensureSummonLead();
  const egg = service.manager.eggBot();
  if (!existing) {
    const members = [summon.id, ...(egg?.enabled ? [egg.id] : [])];
    return service.createRoom({
      title: '系统维护',
      members,
      mode: 'group',
      workspace: defaultWorkspaceId || undefined,
      lead_bot: summon.id,
      skip_welcome: true,
    }, 'user', { id: botMaintenanceRoomId });
  }
  let changed = false;
  const next = { ...existing };
  if (normalizeRoomNameKey(next.name) === normalizeRoomNameKey('Summon')) {
    next.name = '系统维护';
    changed = true;
  }
  const members = [...(next.members || [])];
  if (!members.includes('user')) { members.unshift('user'); changed = true; }
  const insertAt = members.includes('user') ? members.indexOf('user') + 1 : 0;
  if (!members.includes(summon.id)) {
    members.splice(insertAt, 0, summon.id);
    changed = true;
  }
  if (next.lead_bot_id !== summon.id) {
    next.lead_bot_id = summon.id;
    changed = true;
  }
  if (egg?.enabled && !members.includes(egg.id)) { members.push(egg.id); changed = true; }
  if (!next.workspace && defaultWorkspaceId) {
    try {
      next.workspace = service.platform.bindRoomWorkspace(defaultWorkspaceId, 'user', 'group');
      changed = true;
    } catch {}
  }
  if (changed) {
    next.members = members;
    next.revision = (next.revision ?? 0) + 1;
    service.store.save('rooms', next);
    for (const member of members) if (member !== 'user') service.platform.ensureRoomBase(member, botMaintenanceRoomId);
    service.emit('room', service.projectRoom(next));
  }
  return service.projectRoom(next);
}

export function ensureSummonHubRoom(service) {
  const existing = service.store.get('rooms', summonHubRoomId);
  const summon = service.manager.ensureSummonLead();
  const egg = service.manager.eggBot();
  if (!existing) {
    const members = [summon.id, ...(egg?.enabled ? [egg.id] : [])];
    return service.createRoom({
      title: 'Summon',
      members,
      mode: 'group',
      lead_bot: summon.id,
      initiative_policy: 'ambient',
      room_presentation: 'companion',
      skip_welcome: true,
    }, 'user', { id: summonHubRoomId });
  }
  let changed = false;
  const next = { ...existing };
  const members = [...(next.members || [])];
  if (!members.includes('user')) { members.unshift('user'); changed = true; }
  const insertAt = members.includes('user') ? members.indexOf('user') + 1 : 0;
  if (!members.includes(summon.id)) {
    members.splice(insertAt, 0, summon.id);
    changed = true;
  }
  if (next.lead_bot_id !== summon.id) {
    next.lead_bot_id = summon.id;
    changed = true;
  }
  if (egg?.enabled && !members.includes(egg.id)) { members.push(egg.id); changed = true; }
  if (next.archivedAt) { next.archivedAt = null; changed = true; }
  if (changed) {
    next.members = members;
    next.revision = (next.revision ?? 0) + 1;
    service.store.save('rooms', next);
    for (const member of members) if (member !== 'user') service.platform.ensureRoomBase(member, summonHubRoomId);
    service.emit('room', service.projectRoom(next));
  }
  return service.projectRoom(next);
}

export function findDuplicateGroup(service, name, excludeId = null) {
  const targetKey = normalizeRoomNameKey(name);
  if (!targetKey) return null;
  return service.store.list('rooms').find(item =>
    item.mode === 'group' && item.id !== excludeId && normalizeRoomNameKey(item.name) === targetKey) || null;
}

export function uniqueGroupTitle(service, baseTitle, excludeId = null) {
  const existingKeys = new Set(
    service.store.list('rooms')
      .filter(item => item.mode === 'group' && item.id !== excludeId)
      .map(item => normalizeRoomNameKey(item.name)),
  );
  const base = String(baseTitle || '新群聊').trim().slice(0, 160) || '新群聊';
  if (!existingKeys.has(normalizeRoomNameKey(base))) return base;
  let index = 2;
  while (true) {
    const suffix = ` ${index++}`;
    const candidate = `${base.slice(0, Math.max(1, 160 - suffix.length))}${suffix}`;
    if (!existingKeys.has(normalizeRoomNameKey(candidate))) return candidate;
  }
}

function roomOrigin(service, origin_room, actor) {
  let originRoomRef = null;
  if (origin_room !== undefined && origin_room !== null) {
    const originId = idOf(origin_room, 'room');
    const originRecord = service.store.get('rooms', originId);
    if (!originRecord || !service.platform.canReadSpace(identity(actor), { kind: 'room', id: originId })) {
      fail('来源群聊不存在或无权访问', 404);
    }
    originRoomRef = { kind: 'room', id: originId };
  }
  return originRoomRef;
}

function initialRoomName(service, { id, mode, title, requested, auto_title, skip_welcome, isStandardGroup }) {
  const autoNameGroup = isStandardGroup && (
    auto_title === true
    || title === undefined
    || (skip_welcome === true && requested.length === 1)
  );
  let roomName;
  if (autoNameGroup) {
    roomName = service.uniqueGroupTitle('新群聊');
  } else if (title !== undefined) {
    const requestedName = titleOf(title, '新会话');
    if (mode === 'group') {
      const dup = service.findDuplicateGroup(requestedName, id);
      if (dup) {
        fail(dup.archivedAt
          ? `已有同名已归档群聊「${dup.name}」，请换一个名称`
          : `群聊名称「${dup.name}」已存在，请换一个名称`, 409);
      }
      roomName = requestedName;
    } else {
      roomName = requestedName;
    }
  } else {
    const fallback = requested.filter(member => member !== 'user').map(member => service.manager.get(member).name).join('、');
    roomName = fallback.slice(0, 160) || '新会话';
  }
  return { roomName, autoNameGroup };
}

function initialMembers(service, { requested, isStandardGroup, mode, id, explicitLeadId }) {
  const included = [...requested];
  let leadBotId = null;
  if (isStandardGroup || (mode === 'group' && isBuiltinSystemRoom(id))) {
    const summon = service.manager.ensureSummonLead();
    const insertAt = included.includes('user') ? included.indexOf('user') + 1 : 0;
    if ((summon.enabled !== false || isBuiltinSystemRoom(id)) && !included.includes(summon.id)) {
      included.splice(insertAt, 0, summon.id);
    }
    leadBotId = explicitLeadId || (included.includes(summon.id) ? summon.id : included.find(m => m !== 'user') || null);
    const egg = service.manager.eggBot();
    if (egg?.enabled && !included.includes(egg.id)) included.push(egg.id);
  }
  return { included, leadBotId };
}

function sendOpeningMessage(service, opening_message, room, actor, included, id) {
  let rawOpening = opening_message;
  if (typeof opening_message === 'string') {
    const trimmedOpening = opening_message.trim();
    let unwrapped = null;
    if (trimmedOpening.startsWith('{') && trimmedOpening.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmedOpening);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.text === 'string') {
          unwrapped = parsed;
        }
      } catch {}
    }
    rawOpening = unwrapped || { text: opening_message };
  }
  const openingText = typeof rawOpening?.text === 'string' ? rawOpening.text : '';
  if (!openingText.trim() || openingText.length > 16000) fail('开场交接消息须为 1 至 16000 个字符的文本');
  const openingMentions = [...new Set(list(rawOpening.mentions, '@成员').map(member => identity(member).id))];
  if (openingMentions.some(member => !included.includes(member))) fail('开场交接消息的 @对象必须是新群成员');
  const openingRefs = references(rawOpening.references, '消息引用');
  for (const ref of openingRefs) service.assertShareable(ref, room, actor, included);
  const openingAttachmentRefs = references(rawOpening.attachments, '附件', 'file');
  const openingAttachments = service.attachments.resolve(openingAttachmentRefs, (ref, file) => {
    const owned = file?.ownerId === actor;
    if (file && owned) return { ...service.attachments.project(file), grants_room_access: true };
    const sharedFile = service.assertShareable(ref, room, actor, included);
    if (file) return { ...service.attachments.project(file), grants_room_access: false };
    if (!sharedFile?.name && !sharedFile?.path) fail('附件不存在', 404);
    return enrichAttachmentMedia({
      id: ref.id,
      ref,
      name: sharedFile.name ?? sharedFile.path,
      size: sharedFile.size,
      ...(sharedFile.revision !== undefined ? { revision: sharedFile.revision } : {}),
      url: sharedFile.url || `/api/files/${encodeURIComponent(ref.id)}/download`,
    });
  });
  const senderName = actor === 'user' ? null : service.store.get('platform-bots', actor)?.name || null;
  const openId = randomUUID();
  service.store.save('messages', {
    id: openId,
    kind: 'message',
    roomId: id,
    senderId: actor,
    ...(senderName ? { senderName } : {}),
    author: identity(actor),
    content: openingText,
    attachments: openingAttachments,
    references: openingRefs,
    mentions: openingMentions,
    replyTo: null,
  });
  const userName = service.currentUserName();
  const savedOpening = rowMessage(service.messageRow.get(openId), userName);
  service.platform.recordRoomMessageActivity?.(savedOpening);
  service.platform.queueMessage(savedOpening);
  return service.projectMessage(service.messageRow.get(openId), userName);
}

function sendWelcome(service, leadBotId, boundWorkspace, id) {
  const leadRecord = service.store.get('platform-bots', leadBotId);
  const wsLabel = boundWorkspace?.name || boundWorkspace?.path || '';
  const welcomeText = wsLabel
    ? `已绑定目录「${wsLabel}」，直接说你想做什么就行。`
    : '直接说你想做什么就行。';
  const openId = randomUUID();
  service.store.save('messages', {
    id: openId,
    kind: 'message',
    roomId: id,
    senderId: leadBotId,
    ...(leadRecord?.name ? { senderName: leadRecord.name } : {}),
    author: identity(leadBotId),
    content: welcomeText,
    attachments: [],
    references: [],
    mentions: [],
    replyTo: null,
  });
  return service.projectMessage(service.messageRow.get(openId));
}

export function createRoom(service, { title, members, mode, workspace, lead_bot, skip_welcome, auto_title, origin_room, opening_message, initiative_policy, room_presentation }, actor, { id = randomUUID() } = {}) {
  actor = identity(actor).id;
  const explicitMembers = [...new Set(list(members, '成员').map(member => identity(member).id))];
  const explicitLeadId = lead_bot != null ? identity(lead_bot).id : null;
  if (explicitLeadId === 'user') fail('群主责成员必须是 Bot');
  const hasGroupSignals = Boolean(
    explicitLeadId || auto_title === true || origin_room || opening_message || workspace != null || isBuiltinSystemRoom(id),
  );
  let openingMessage = null;
  const saved = service.store.transaction(() => {
    if (service.store.get('rooms', id)) fail('会话 ID 已存在', 409);
    if (mode === undefined) {
      const directCandidate = [...new Set([actor, ...explicitMembers])];
      mode = actor === 'user' && !hasGroupSignals && directMembers(directCandidate) ? 'direct' : 'group';
    }
    let requested;
    if (mode === 'direct') {
      requested = [...new Set([actor, ...explicitMembers])];
      if (!directMembers(requested)) fail('私聊必须包含用户和一位 Bot');
    } else {
      // Creating a group Room on behalf of the host does NOT force a Bot caller
      // to become a member unless explicitly listed.
      requested = [...new Set(['user', ...(explicitLeadId ? [explicitLeadId] : []), ...explicitMembers])];
    }
    service.validateMembers(requested, actor);
    const originRoomRef = roomOrigin(service, origin_room, actor);
    const isStandardGroup = mode === 'group' && !isBuiltinSystemRoom(id);
    const { roomName, autoNameGroup } = initialRoomName(service, {
      id, mode, title, requested, auto_title, skip_welcome, isStandardGroup,
    });
    const { included, leadBotId } = initialMembers(service, { requested, isStandardGroup, mode, id, explicitLeadId });
    const boundWorkspace = workspace == null ? null : service.platform.bindRoomWorkspace(workspace, actor, mode);
    const cleanPolicy = VALID_INITIATIVE_POLICIES.has(initiative_policy) ? initiative_policy : defaultInitiativePolicy(id);
    const cleanPresentation = VALID_ROOM_PRESENTATIONS.has(room_presentation) ? room_presentation : defaultRoomPresentation(id);
    const room = service.store.save('rooms', {
      id, name: roomName, members: included, mode, pins: [], revision: 1,
      initiative_policy: cleanPolicy,
      room_presentation: cleanPresentation,
      ...(leadBotId ? { lead_bot_id: leadBotId } : {}),
      ...(originRoomRef ? { origin_room: originRoomRef } : {}),
      ...(autoNameGroup ? { auto_title_pending: true } : {}),
      workspace: boundWorkspace,
    });
    for (const member of included) if (member !== 'user') service.platform.ensureRoomBase(member, id);
    if (opening_message !== undefined && opening_message !== null) {
      openingMessage = sendOpeningMessage(service, opening_message, room, actor, included, id);
    } else if (isStandardGroup && leadBotId && !skip_welcome) {
      openingMessage = sendWelcome(service, leadBotId, boundWorkspace, id);
    }
    return room;
  });
  const projection = service.projectRoom(saved);
  service.emit('room', projection);
  if (openingMessage) service.emit('message', openingMessage);
  return projection;
}

export function configureRoom(service, id, input, actor) {
  id = idOf(id, 'room');
  actor = identity(actor).id;
  const add = new Set(list(input.add_members, '添加成员').map(member => identity(member).id));
  const remove = new Set(list(input.remove_members, '移除成员').map(member => identity(member).id));
  if (remove.has('user')) fail('不能移除当前用户', 403);
  if ([...add].some(member => remove.has(member))) fail('同一成员不能同时添加和移除');
  const pinAdd = references(input.pin_add, '添加置顶');
  const pinRemove = new Set(references(input.pin_remove, '移除置顶').map(refKey));
  if (pinAdd.some(ref => pinRemove.has(refKey(ref)))) fail('同一引用不能同时添加和移除');
  const saved = service.store.transaction(() => {
    const room = service.room(id, actor);
    if (room.archivedAt) fail('该群聊已归档，请先移出归档后再修改', 409);
    assertRevision(room.revision, input.revision);
    const added = [...add].filter(member => !room.members.includes(member));
    const removed = room.members.filter(member => remove.has(member));
    service.validateMembers(added, actor);
    const members = [...room.members.filter(member => !remove.has(member)), ...added];
    const mode = room.mode === 'direct' && members.length > 2 ? 'group' : room.mode;
    const nextName = titleOf(input.title, room.name);
    if (mode === 'group' && input.title !== undefined && normalizeRoomNameKey(nextName) !== normalizeRoomNameKey(room.name)) {
      const dup = service.findDuplicateGroup(nextName, id);
      if (dup) {
        fail(dup.archivedAt
          ? `已有同名已归档群聊「${dup.name}」，请换一个名称`
          : `群聊名称「${dup.name}」已存在，请换一个名称`, 409);
      }
    }
    const pins = new Map(room.pins.map(ref => [refKey(ref), ref]));
    for (const key of pinRemove) pins.delete(key);
    for (const ref of pinAdd) {
      if (!['event', 'file'].includes(ref.kind)) fail('置顶需要消息或文件引用');
      service.assertShareable(ref, room, actor, members);
      pins.set(refKey(ref), ref);
    }
    const updated = service.store.save('rooms', {
      id, name: nextName, members, mode, pins: [...pins.values()], revision: room.revision + 1,
      ...(input.title !== undefined && room.auto_title_pending ? { auto_title_pending: false } : {}),
      ...(input.initiative_policy !== undefined && VALID_INITIATIVE_POLICIES.has(input.initiative_policy) ? { initiative_policy: input.initiative_policy } : {}),
      ...(input.room_presentation !== undefined && VALID_ROOM_PRESENTATIONS.has(input.room_presentation) ? { room_presentation: input.room_presentation } : {}),
      ...(input.workspace !== undefined && { workspace: service.platform.bindRoomWorkspace(input.workspace, actor, mode) }),
    });
    for (const member of removed) if (member !== 'user') service.platform.removeRoomBase(member, id);
    const changedMembers = mode !== room.mode ? members : added;
    for (const member of changedMembers) if (member !== 'user') service.platform.ensureRoomBase(member, id);
    return updated;
  });
  const projection = service.projectRoom(saved);
  service.emit('room', projection);
  return projection;
}

export function archiveRoom(service, id, revision, actor) {
  id = idOf(id, 'room');
  if (identity(actor).kind !== 'user') fail('只有用户本人能归档群聊', 403);
  const saved = service.store.transaction(() => {
    const room = service.room(id, actor);
    if (room.mode !== 'group' || isBuiltinSystemRoom(id)) fail('此会话不能归档', 403);
    if (revision !== undefined) assertRevision(room.revision, revision);
    if (room.archivedAt) return room;
    return service.store.save('rooms', { id, archivedAt: new Date().toISOString(), revision: room.revision + 1 });
  });
  const projection = service.projectRoom(saved);
  service.emit('room', projection);
  return projection;
}

export function restoreRoom(service, id, revision, actor) {
  id = idOf(id, 'room');
  if (identity(actor).kind !== 'user') fail('只有用户本人能恢复群聊', 403);
  const saved = service.store.transaction(() => {
    const room = service.room(id, actor);
    if (revision !== undefined) assertRevision(room.revision, revision);
    if (!room.archivedAt) return room;
    return service.store.save('rooms', { id, archivedAt: null, revision: room.revision + 1 });
  });
  const projection = service.projectRoom(saved);
  service.emit('room', projection);
  return projection;
}

export function deleteGroup(service, id, revision, actor) {
  if (identity(actor).kind !== 'user') fail('只有用户本人能删除群聊', 403);
  if (!Number.isSafeInteger(revision)) fail('删除群聊需要当前群版本', 400);
  return service.store.transaction(() => {
    const removed = service.store.get('deleted-rooms', id);
    if (removed) {
      assertRevision(removed.revision, revision);
      return { id, deleted: true };
    }
    const room = service.room(id, actor);
    assertRevision(room.revision, revision);
    if (room.mode !== 'group' || isBuiltinSystemRoom(id)) fail('此会话不能删除', 403);
    for (const member of room.members) if (member !== 'user') service.platform.removeRoomBase(member, id);
    service.store.remove('rooms', id);
    service.store.save('deleted-rooms', { id, revision });
    service.platform.executions.retainRoomResults(id);
    return { id, deleted: true };
  });
}
