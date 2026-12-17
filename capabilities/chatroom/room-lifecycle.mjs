import { randomUUID } from 'node:crypto';
import { fail } from '../shared/validation.mjs';
import { assertRevision, idOf, identity } from '../platform/contract.mjs';
import { isBuiltinSystemRoom, summonHubRoomId } from '../bot-management/roles.mjs';
import {
  list, references, titleOf, normalizeRoomNameKey, refKey, directMembers, migrateLegacyRoomPolicy,
  VALID_INITIATIVE_POLICIES, VALID_ROOM_PRESENTATIONS, defaultInitiativePolicy, defaultRoomPresentation,
} from './message-data.mjs';

export class RoomLifecycle {
  #migrated = false;

  constructor({
    store, getBot, ensureLead, eggBot, requireRoom, canReadSpace,
    bindAttachedWorkspaces, ensureRoomWorkspace, ensureBase, removeBase, retainResults, assertShareable,
  }) {
    this.store = store;
    this.getBot = getBot;
    this.ensureLead = ensureLead;
    this.eggBot = eggBot;
    this.requireRoom = requireRoom;
    this.canReadSpace = canReadSpace;
    this.bindAttachedWorkspaces = bindAttachedWorkspaces;
    this.ensureRoomWorkspace = ensureRoomWorkspace;
    this.ensureBase = ensureBase;
    this.removeBase = removeBase;
    this.retainResults = retainResults;
    this.assertShareable = assertShareable;
  }

  ensureRoomsMigrated() {
    if (this.#migrated) return;
    this.#migrated = true;
    try {
      this.store.transaction(() => {
        for (const room of this.store.list('rooms')) {
          this.ensureRoomWorkspace?.(room);
          const policyOk = room.proactivity_tier === undefined
            && VALID_INITIATIVE_POLICIES.has(room.initiative_policy)
            && VALID_ROOM_PRESENTATIONS.has(room.room_presentation);
          const workspacesOk = !Object.hasOwn(room, 'workspace') && Array.isArray(room.attached_workspaces);
          if (policyOk && workspacesOk) continue;
          const { initiative_policy, room_presentation } = migrateLegacyRoomPolicy(room);
          const attached_workspaces = Array.isArray(room.attached_workspaces)
            ? room.attached_workspaces
            : (room.workspace?.id ? [{ kind: 'workspace', id: room.workspace.id }] : []);
          const { proactivity_tier: _droppedTier, workspace: _droppedWorkspace, ...rest } = room;
          this.store.replace('rooms', { ...rest, initiative_policy, room_presentation, attached_workspaces });
        }
      });
    } catch {}
  }

  #validateMembers(members, actor) {
    for (const member of members) {
      if (member === actor || member === 'user') continue;
      const bot = this.getBot(member);
      if (bot.archivedAt) fail('此 Bot 无法加入会话', 403);
    }
  }

  prepareBuiltin(id, defaultWorkspaceId = null) {
    const existing = this.store.get('rooms', id);
    const summon = this.ensureLead();
    const egg = this.eggBot();
    const hub = id === summonHubRoomId;
    if (!existing) {
      const members = [summon.id, ...(egg?.enabled ? [egg.id] : [])];
      const create = {
        title: hub ? 'Summon' : '系统维护',
        members,
        mode: 'group',
        ...(!hub && defaultWorkspaceId ? { attached_workspaces: [defaultWorkspaceId] } : {}),
        lead_bot: summon.id,
        ...(hub ? { initiative_policy: 'ambient', room_presentation: 'companion' } : {}),
        skip_welcome: true,
      };
      return { create };
    }
    this.ensureRoomWorkspace?.(existing);
    let changed = false;
    const next = { ...existing };
    if (!hub && normalizeRoomNameKey(next.name) === normalizeRoomNameKey('Summon')) {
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
    if (hub && next.archivedAt) { next.archivedAt = null; changed = true; }
    if (!hub && (!Array.isArray(next.attached_workspaces) || !next.attached_workspaces.length) && defaultWorkspaceId) {
      try {
        next.attached_workspaces = this.bindAttachedWorkspaces([defaultWorkspaceId], 'user', 'group');
        changed = true;
      } catch {}
    }
    if (changed) {
      next.members = members;
      next.revision = (next.revision ?? 0) + 1;
      this.store.save('rooms', next);
      for (const member of members) if (member !== 'user') this.ensureBase(member, id);
    }
    return { room: next, changed };
  }

  #assertUniqueGroupName(name, excludeId) {
    const targetKey = normalizeRoomNameKey(name);
    if (!targetKey) return;
    const dup = this.store.list('rooms').find(item =>
      item.mode === 'group' && item.id !== excludeId && normalizeRoomNameKey(item.name) === targetKey);
    if (dup) {
      fail(dup.archivedAt
        ? `已有同名已归档群聊「${dup.name}」，请换一个名称`
        : `群聊名称「${dup.name}」已存在，请换一个名称`, 409);
    }
  }

  uniqueGroupTitle(baseTitle, excludeId = null) {
    const existingKeys = new Set(
      this.store.list('rooms')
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

  #origin(origin_room, actor) {
    let originRoomRef = null;
    if (origin_room !== undefined && origin_room !== null) {
      const originId = idOf(origin_room, 'room');
      const originRecord = this.store.get('rooms', originId);
      if (!originRecord || !this.canReadSpace(identity(actor), { kind: 'room', id: originId })) {
        fail('来源群聊不存在或无权访问', 404);
      }
      originRoomRef = { kind: 'room', id: originId };
    }
    return originRoomRef;
  }

  #initialName({ id, mode, title, requested, auto_title, skip_welcome, isStandardGroup }) {
    const autoNameGroup = isStandardGroup && (
      auto_title === true
      || title === undefined
      || (skip_welcome === true && requested.length === 1)
    );
    let roomName;
    if (autoNameGroup) {
      roomName = this.uniqueGroupTitle('新群聊');
    } else if (title !== undefined) {
      roomName = titleOf(title, '新会话');
      if (mode === 'group') this.#assertUniqueGroupName(roomName, id);
    } else {
      const fallback = requested.filter(member => member !== 'user').map(member => this.getBot(member).name).join('、');
      roomName = fallback.slice(0, 160) || '新会话';
    }
    return { roomName, autoNameGroup };
  }

  #initialMembers({ requested, isStandardGroup, mode, id, explicitLeadId }) {
    const included = [...requested];
    let leadBotId = null;
    if (isStandardGroup || (mode === 'group' && isBuiltinSystemRoom(id))) {
      const summon = this.ensureLead();
      const insertAt = included.includes('user') ? included.indexOf('user') + 1 : 0;
      if ((summon.enabled !== false || isBuiltinSystemRoom(id)) && !included.includes(summon.id)) {
        included.splice(insertAt, 0, summon.id);
      }
      leadBotId = explicitLeadId || (included.includes(summon.id) ? summon.id : included.find(m => m !== 'user') || null);
      const egg = this.eggBot();
      if (egg?.enabled && !included.includes(egg.id)) included.push(egg.id);
    }
    return { included, leadBotId };
  }

  create({
    title, members, mode, attached_workspaces, lead_bot, skip_welcome, auto_title,
    origin_room, opening_message, initiative_policy, room_presentation,
  }, actor, { id = randomUUID(), sourceRoomId = null } = {}, writeOpening) {
    actor = identity(actor).id;
    const explicitMembers = [...new Set(list(members, '成员').map(member => identity(member).id))];
    const explicitLeadId = lead_bot != null ? identity(lead_bot).id : null;
    if (explicitLeadId === 'user') fail('群主责成员必须是 Bot');
    const hasAttachedInput = Array.isArray(attached_workspaces) ? attached_workspaces.length > 0 : attached_workspaces != null;
    const hasGroupSignals = Boolean(
      explicitLeadId || auto_title === true || origin_room || opening_message || hasAttachedInput || isBuiltinSystemRoom(id),
    );
    let openingMessage = null;
    const saved = this.store.transaction(() => {
      if (this.store.get('rooms', id)) fail('会话 ID 已存在', 409);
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
      this.#validateMembers(requested, actor);
      const originRoomRef = this.#origin(origin_room, actor);
      const isStandardGroup = mode === 'group' && !isBuiltinSystemRoom(id);
      const { roomName, autoNameGroup } = this.#initialName({
        id, mode, title, requested, auto_title, skip_welcome, isStandardGroup,
      });
      const { included, leadBotId } = this.#initialMembers({ requested, isStandardGroup, mode, id, explicitLeadId });
      const boundAttached = hasAttachedInput ? this.bindAttachedWorkspaces(attached_workspaces, actor, mode) : [];
      const cleanPolicy = VALID_INITIATIVE_POLICIES.has(initiative_policy) ? initiative_policy : defaultInitiativePolicy(id);
      const cleanPresentation = VALID_ROOM_PRESENTATIONS.has(room_presentation) ? room_presentation : defaultRoomPresentation(id);
      const room = this.store.save('rooms', {
        id, name: roomName, members: included, mode, pins: [], revision: 1,
        initiative_policy: cleanPolicy,
        room_presentation: cleanPresentation,
        ...(leadBotId ? { lead_bot_id: leadBotId } : {}),
        ...(originRoomRef ? { origin_room: originRoomRef } : {}),
        ...(autoNameGroup ? { auto_title_pending: true } : {}),
        attached_workspaces: boundAttached,
      });
      this.ensureRoomWorkspace?.(room);
      for (const member of included) if (member !== 'user') this.ensureBase(member, id);
      if (opening_message != null || (isStandardGroup && leadBotId && !skip_welcome)) {
        openingMessage = writeOpening({
          opening_message,
          room,
          actor,
          included,
          id,
          leadBotId,
          boundWorkspace: boundAttached[0] || null,
          sourceRoomId: sourceRoomId || originRoomRef?.id || null,
        });
      }
      return room;
    });
    return { saved, openingMessage };
  }

  configure(id, input, actor) {
    id = idOf(id, 'room');
    actor = identity(actor).id;
    const add = new Set(list(input.add_members, '添加成员').map(member => identity(member).id));
    const remove = new Set(list(input.remove_members, '移除成员').map(member => identity(member).id));
    if (remove.has('user')) fail('不能移除当前用户', 403);
    if ([...add].some(member => remove.has(member))) fail('同一成员不能同时添加和移除');
    const pinAdd = references(input.pin_add, '添加置顶');
    const pinRemove = new Set(references(input.pin_remove, '移除置顶').map(refKey));
    if (pinAdd.some(ref => pinRemove.has(refKey(ref)))) fail('同一引用不能同时添加和移除');
    return this.store.transaction(() => {
      const room = this.requireRoom(id, actor);
      if (room.archivedAt) fail('该群聊已归档，请先移出归档后再修改', 409);
      assertRevision(room.revision, input.revision);
      const added = [...add].filter(member => !room.members.includes(member));
      const removed = room.members.filter(member => remove.has(member));
      this.#validateMembers(added, actor);
      const members = [...room.members.filter(member => !remove.has(member)), ...added];
      const mode = room.mode === 'direct' && members.length > 2 ? 'group' : room.mode;
      const nextName = titleOf(input.title, room.name);
      if (mode === 'group' && input.title !== undefined && normalizeRoomNameKey(nextName) !== normalizeRoomNameKey(room.name)) {
        this.#assertUniqueGroupName(nextName, id);
      }
      const pins = new Map(room.pins.map(ref => [refKey(ref), ref]));
      for (const key of pinRemove) pins.delete(key);
      for (const ref of pinAdd) {
        if (!['event', 'file'].includes(ref.kind)) fail('置顶需要消息或文件引用');
        this.assertShareable(ref, room, actor, members);
        pins.set(refKey(ref), ref);
      }
      const updated = this.store.save('rooms', {
        id, name: nextName, members, mode, pins: [...pins.values()], revision: room.revision + 1,
        ...(input.title !== undefined && room.auto_title_pending ? { auto_title_pending: false } : {}),
        ...(input.initiative_policy !== undefined && VALID_INITIATIVE_POLICIES.has(input.initiative_policy) ? { initiative_policy: input.initiative_policy } : {}),
        ...(input.room_presentation !== undefined && VALID_ROOM_PRESENTATIONS.has(input.room_presentation) ? { room_presentation: input.room_presentation } : {}),
        ...(input.attached_workspaces !== undefined && { attached_workspaces: this.bindAttachedWorkspaces(input.attached_workspaces, actor, mode) }),
      });
      this.ensureRoomWorkspace?.(updated);
      for (const member of removed) if (member !== 'user') this.removeBase(member, id);
      const changedMembers = mode !== room.mode ? members : added;
      for (const member of changedMembers) if (member !== 'user') this.ensureBase(member, id);
      return updated;
    });
  }

  archive(id, revision, actor) {
    id = idOf(id, 'room');
    if (identity(actor).kind !== 'user') fail('只有用户本人能归档群聊', 403);
    return this.store.transaction(() => {
      const room = this.requireRoom(id, actor);
      if (room.mode !== 'group' || isBuiltinSystemRoom(id)) fail('此会话不能归档', 403);
      if (revision !== undefined) assertRevision(room.revision, revision);
      if (room.archivedAt) return room;
      return this.store.save('rooms', { id, archivedAt: new Date().toISOString(), revision: room.revision + 1 });
    });
  }

  restore(id, revision, actor) {
    id = idOf(id, 'room');
    if (identity(actor).kind !== 'user') fail('只有用户本人能恢复群聊', 403);
    return this.store.transaction(() => {
      const room = this.requireRoom(id, actor);
      if (revision !== undefined) assertRevision(room.revision, revision);
      if (!room.archivedAt) return room;
      return this.store.save('rooms', { id, archivedAt: null, revision: room.revision + 1 });
    });
  }

  deleteGroup(id, revision, actor) {
    if (identity(actor).kind !== 'user') fail('只有用户本人能删除群聊', 403);
    if (!Number.isSafeInteger(revision)) fail('删除群聊需要当前群版本', 400);
    return this.store.transaction(() => {
      const removed = this.store.get('deleted-rooms', id);
      if (removed) {
        assertRevision(removed.revision, revision);
        return { id, deleted: true };
      }
      const room = this.requireRoom(id, actor);
      assertRevision(room.revision, revision);
      if (room.mode !== 'group' || isBuiltinSystemRoom(id)) fail('此会话不能删除', 403);
      for (const member of room.members) if (member !== 'user') this.removeBase(member, id);
      this.store.remove('rooms', id);
      this.store.save('deleted-rooms', { id, revision });
      this.retainResults(id);
      return { id, deleted: true };
    });
  }
}
