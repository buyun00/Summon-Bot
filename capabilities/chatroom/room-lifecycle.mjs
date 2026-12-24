import { randomUUID } from 'node:crypto';
import { fail } from '../shared/validation.mjs';
import { assertRevision, idOf, identity } from '../platform/contract.mjs';
import { groupLeadRole, isBuiltinSystemRoom, summonHubRoomId } from '../bot-management/roles.mjs';
import {
  list, references, titleOf, normalizeRoomNameKey, refKey, directMembers, migrateLegacyRoomPolicy,
  VALID_INITIATIVE_POLICIES, VALID_ROOM_PRESENTATIONS, VALID_ROOM_LIFECYCLES, VALID_SHELF_POLICIES,
  defaultInitiativePolicy, defaultRoomPresentation, defaultRoomLifecycle, defaultShelfPolicy,
} from './message-data.mjs';

export class RoomLifecycle {
  #migrated = false;

  constructor({
    store, getBot, ensureLead, eggBot, requireRoom, canReadSpace,
    bindAttachedWorkspaces, ensureRoomWorkspace, ensureBase, removeBase, retainResults, assertShareable, commitShares = null,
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
    this.commitShares = commitShares;
  }

  ensureRoomsMigrated() {
    if (this.#migrated) return;
    try {
      this.store.transaction(() => {
        for (const room of this.store.list('rooms')) {
          this.ensureRoomWorkspace?.(room);
          const policyOk = room.proactivity_tier === undefined
            && VALID_INITIATIVE_POLICIES.has(room.initiative_policy)
            && VALID_ROOM_PRESENTATIONS.has(room.room_presentation);
          const workspacesOk = !Object.hasOwn(room, 'workspace') && Array.isArray(room.attached_workspaces);
          const surfaceOk = VALID_ROOM_LIFECYCLES.has(room.room_lifecycle)
            && VALID_SHELF_POLICIES.has(room.shelf_policy)
            && Object.hasOwn(room, 'shelved_at');
          if (policyOk && workspacesOk && surfaceOk) continue;
          const { initiative_policy, room_presentation } = migrateLegacyRoomPolicy(room);
          const attached_workspaces = Array.isArray(room.attached_workspaces)
            ? room.attached_workspaces
            : (room.workspace?.id ? [{ kind: 'workspace', id: room.workspace.id }] : []);
          const room_lifecycle = VALID_ROOM_LIFECYCLES.has(room.room_lifecycle)
            ? room.room_lifecycle
            : defaultRoomLifecycle(room.id);
          const shelf_policy = isBuiltinSystemRoom(room.id)
            ? 'pinned'
            : (VALID_SHELF_POLICIES.has(room.shelf_policy) ? room.shelf_policy : defaultShelfPolicy(room.id));
          const shelved_at = isBuiltinSystemRoom(room.id) ? null : (room.shelved_at ?? null);
          const { proactivity_tier: _droppedTier, workspace: _droppedWorkspace, ...rest } = room;
          this.store.import('rooms', {
            ...rest,
            initiative_policy,
            room_presentation,
            attached_workspaces,
            room_lifecycle,
            shelf_policy,
            shelved_at,
          });
        }
      });
      this.#migrated = true;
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
    const hub = id === summonHubRoomId;
    if (!existing) {
      // P2: Summon SuperBot handles team management directly; no separate EggBot injection into builtin rooms.
      const members = [summon.id];
      const create = {
        title: hub ? 'Summon' : '系统维护',
        members,
        mode: 'group',
        ...(!hub && defaultWorkspaceId ? { attached_workspaces: [defaultWorkspaceId] } : {}),
        lead_bot: summon.id,
        room_lifecycle: hub ? 'hub' : 'project',
        shelf_policy: 'pinned',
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
    if (hub && next.archivedAt) { next.archivedAt = null; changed = true; }
    const expectedLifecycle = hub ? 'hub' : 'project';
    if (next.room_lifecycle !== expectedLifecycle) { next.room_lifecycle = expectedLifecycle; changed = true; }
    if (next.shelf_policy !== 'pinned') { next.shelf_policy = 'pinned'; changed = true; }
    if (next.shelved_at) { next.shelved_at = null; changed = true; }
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

  #initialName({ id, mode, title, requested, auto_title, skip_welcome, isStandardGroup, isFocus = false }) {
    const autoNameGroup = !isFocus && isStandardGroup && (
      auto_title === true
      || title === undefined
      || (skip_welcome === true && requested.length === 1)
    );
    let roomName;
    if (isFocus) {
      roomName = this.uniqueGroupTitle(title || '轻量主题', id);
    } else if (autoNameGroup) {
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
      // P2: Summon SuperBot owns team management; do NOT auto-inject standalone EggBot into new groups.
    }
    return { included, leadBotId };
  }

  create({
    title, members, mode, attached_workspaces, lead_bot, skip_welcome, auto_title,
    origin_room, opening_message, initiative_policy, room_presentation,
    room_lifecycle, shelf_policy,
  }, actor, { id = randomUUID(), sourceRoomId = null } = {}, writeOpening) {
    actor = identity(actor).id;
    const explicitMembers = [...new Set(list(members, '成员').map(member => identity(member).id))];
    const explicitLeadId = lead_bot != null ? identity(lead_bot).id : null;
    if (explicitLeadId === 'user') fail('群主责成员必须是 Bot');
    const isFocus = room_lifecycle === 'focus' && !isBuiltinSystemRoom(id);
    const hasAttachedInput = Array.isArray(attached_workspaces) ? attached_workspaces.length > 0 : attached_workspaces != null;
    const hasGroupSignals = Boolean(
      isFocus || explicitLeadId || auto_title === true || origin_room || opening_message || hasAttachedInput || isBuiltinSystemRoom(id),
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
        id, mode, title, requested, auto_title, skip_welcome, isStandardGroup, isFocus,
      });
      const { included, leadBotId } = this.#initialMembers({ requested, isStandardGroup, mode, id, explicitLeadId });
      const boundAttached = hasAttachedInput ? this.bindAttachedWorkspaces(attached_workspaces, actor, mode) : [];
      const cleanPolicy = VALID_INITIATIVE_POLICIES.has(initiative_policy) ? initiative_policy : defaultInitiativePolicy(id);
      const cleanPresentation = VALID_ROOM_PRESENTATIONS.has(room_presentation) ? room_presentation : defaultRoomPresentation(id);
      const cleanLifecycle = isBuiltinSystemRoom(id)
        ? defaultRoomLifecycle(id)
        : (VALID_ROOM_LIFECYCLES.has(room_lifecycle) && room_lifecycle !== 'hub' ? room_lifecycle : 'project');
      const cleanShelfPolicy = isBuiltinSystemRoom(id)
        ? 'pinned'
        : (VALID_SHELF_POLICIES.has(shelf_policy) ? shelf_policy : 'auto');
      const room = this.store.save('rooms', {
        id, name: roomName, members: included, mode, pins: [], revision: 1,
        initiative_policy: cleanPolicy,
        room_presentation: cleanPresentation,
        room_lifecycle: cleanLifecycle,
        shelf_policy: cleanShelfPolicy,
        shelved_at: null,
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
      const nextAttached = input.attached_workspaces !== undefined
        ? this.bindAttachedWorkspaces(input.attached_workspaces, actor, mode)
        : undefined;
      if (pinAdd.length) this.commitShares?.(pinAdd, room, actor, members);
      const updated = this.store.save('rooms', {
        id, name: nextName, members, mode, pins: [...pins.values()], revision: room.revision + 1,
        ...(input.title !== undefined && room.auto_title_pending ? { auto_title_pending: false } : {}),
        ...(input.initiative_policy !== undefined && VALID_INITIATIVE_POLICIES.has(input.initiative_policy) ? { initiative_policy: input.initiative_policy } : {}),
        ...(input.room_presentation !== undefined && VALID_ROOM_PRESENTATIONS.has(input.room_presentation) ? { room_presentation: input.room_presentation } : {}),
        ...(nextAttached !== undefined && { attached_workspaces: nextAttached }),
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
      return this.store.save('rooms', { id, archivedAt: null, shelved_at: null, revision: room.revision + 1 });
    });
  }

  promote(id, revision, actor, options = {}) {
    id = idOf(id, 'room');
    const actorIdentity = identity(actor);
    const actorId = actorIdentity.id;
    const add = new Set(list(options.add_members, '添加成员').map(member => identity(member).id));
    const shelfPolicy = options.shelf_policy;
    if (shelfPolicy !== undefined && !['auto', 'pinned'].includes(shelfPolicy)) {
      fail('升格群聊的收纳策略必须为 auto 或 pinned');
    }
    return this.store.transaction(() => {
      const room = this.requireRoom(id, actorId);
      if (actorIdentity.kind !== 'user') {
        const callerBot = this.getBot?.(actorId);
        const isLead = Boolean(room.lead_bot_id === actorId || callerBot?.built_in_role?.id === groupLeadRole);
        if (!isLead || !room.members.includes(actorId)) {
          fail('只有用户本人或本轻量主题主控 Summon 能将其升格为正式群聊', 403);
        }
      }
      if (room.archivedAt) fail('该会话已停用归档，请先移出停用后再升格', 409);
      if (revision !== undefined) assertRevision(room.revision, revision);
      const currentLifecycle = room.room_lifecycle || defaultRoomLifecycle(room.id);
      if (currentLifecycle !== 'focus') fail('只有轻量关注主题可以升格为正式群聊', 409);
      const added = [...add].filter(member => !room.members.includes(member));
      if (added.length) this.#validateMembers(added, actorId);
      const members = added.length ? [...room.members, ...added] : room.members;
      const nextName = titleOf(options.title, room.name);
      if (options.title !== undefined && normalizeRoomNameKey(nextName) !== normalizeRoomNameKey(room.name)) {
        this.#assertUniqueGroupName(nextName, id);
      }
      const updated = this.store.save('rooms', {
        id,
        name: nextName,
        members,
        room_lifecycle: 'project',
        shelved_at: null,
        promoted_at: new Date().toISOString(),
        promote_dismissed_at: null,
        revision: room.revision + 1,
        ...(options.title !== undefined && room.auto_title_pending ? { auto_title_pending: false } : {}),
        ...(shelfPolicy !== undefined ? { shelf_policy: shelfPolicy } : {}),
        ...(options.attached_workspaces !== undefined
          ? { attached_workspaces: this.bindAttachedWorkspaces(options.attached_workspaces, actorId, 'group') }
          : {}),
      });
      this.ensureRoomWorkspace?.(updated);
      for (const member of added) if (member !== 'user') this.ensureBase(member, id);
      return updated;
    });
  }

  shelve(id, revision, actor) {
    id = idOf(id, 'room');
    if (identity(actor).kind !== 'user') fail('只有用户本人能手动收纳会话', 403);
    return this.store.transaction(() => {
      const room = this.requireRoom(id, actor);
      if (room.mode !== 'group' || isBuiltinSystemRoom(id)) fail('此会话不能收纳进群助手', 403);
      if ((room.shelf_policy || defaultShelfPolicy(id)) === 'pinned') fail('已置顶的核心群聊不能收纳，请先取消置顶', 409);
      if (room.archivedAt) return room;
      if (revision !== undefined) assertRevision(room.revision, revision);
      if (room.shelved_at) return room;
      return this.store.save('rooms', {
        id,
        shelved_at: new Date().toISOString(),
        revision: room.revision + 1,
      });
    });
  }

  unshelve(id, revision, actor) {
    id = idOf(id, 'room');
    if (identity(actor).kind !== 'user') fail('只有用户本人能将群聊拉回主列表', 403);
    return this.store.transaction(() => {
      const room = this.requireRoom(id, actor);
      if (room.archivedAt) fail('该群聊已停用归档，请先移出停用', 409);
      if (revision !== undefined) assertRevision(room.revision, revision);
      if (!room.shelved_at) return room;
      return this.store.save('rooms', {
        id,
        shelved_at: null,
        revision: room.revision + 1,
      });
    });
  }

  setShelfPolicy(id, policy, revision, actor) {
    id = idOf(id, 'room');
    if (identity(actor).kind !== 'user') fail('只有用户本人能调整收纳策略', 403);
    if (!VALID_SHELF_POLICIES.has(policy)) fail('收纳策略必须为 auto、pinned 或 quiet_background');
    return this.store.transaction(() => {
      const room = this.requireRoom(id, actor);
      if (room.mode !== 'group' || isBuiltinSystemRoom(id)) fail('内置系统群不可更改收纳策略', 403);
      if (room.archivedAt) fail('已停用归档群聊不能更改收纳策略', 409);
      if (revision !== undefined) assertRevision(room.revision, revision);
      const currentPolicy = room.shelf_policy || defaultShelfPolicy(id);
      const needsUnshelve = policy === 'pinned' && Boolean(room.shelved_at);
      const needsShelve = policy === 'quiet_background' && !room.shelved_at;
      if (currentPolicy === policy && !needsUnshelve && !needsShelve) return room;
      return this.store.save('rooms', {
        id,
        shelf_policy: policy,
        ...(needsUnshelve ? { shelved_at: null } : {}),
        ...(needsShelve ? { shelved_at: new Date().toISOString() } : {}),
        revision: room.revision + 1,
      });
    });
  }

  dismissPromoteSuggestion(id, actor) {
    id = idOf(id, 'room');
    if (identity(actor).kind !== 'user') fail('只有用户本人能忽略升格建议', 403);
    return this.store.transaction(() => {
      const room = this.requireRoom(id, actor);
      return this.store.save('rooms', {
        id,
        promote_dismissed_at: new Date().toISOString(),
        revision: room.revision + 1,
      });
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
