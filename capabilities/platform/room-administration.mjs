import { botMaintenanceLeadId, eggbotRole, groupLeadRole, isBuiltinSystemRoom } from '../bot-management/roles.mjs';
import { mutateMemory, mutateRoomMemory } from '../memory/store.mjs';
import { botRecords } from '../bot-management/service.mjs';
import { claimRecords } from './cognition-evidence.mjs';
import { idOf, reject } from './contract.mjs';
import { workingRoomId } from './resource-visibility.mjs';

export function canConfigureEngine(actor) {
  return actor?.kind === 'user' || (actor?.kind === 'bot' && actor.id === botMaintenanceLeadId);
}

export function canConfigureCapability({ store, capabilities }, actor, capabilityId) {
  if (canConfigureEngine(actor)) return true;
  if (capabilities.isBundled(capabilityId)) return false;
  if (actor?.kind !== 'bot') return false;
  const caller = store.get(botRecords, actor.id);
  if (caller?.built_in_role?.id === eggbotRole) return true;
  const existing = capabilities.readEntry(capabilityId, { lookupBot: id => store.get(botRecords, id) });
  if (!existing) return true;
  return !existing.owner_bot || existing.owner_bot === actor.id || existing.owner_alive === false;
}

export function canWriteGlobalMemory(store, actor, roomId = null) {
  if (!actor) return false;
  if (actor.kind === 'user' || actor.kind === 'platform' || actor.kind === 'system') return true;
  if (actor.kind !== 'bot') return false;
  if (actor.id === botMaintenanceLeadId) return true;
  const caller = store.get(botRecords, actor.id);
  if (caller?.built_in_role?.id === eggbotRole || caller?.built_in_role?.id === groupLeadRole) return true;
  if (roomId) {
    const room = store.get('rooms', roomId);
    if (room?.lead_bot_id === actor.id) return true;
  }
  return false;
}

export function recordMemory(platform, args, context) {
  if (context.session) {
    reject('memory_session_forbidden', '执行会话无权直接修改记忆；请将结论、避坑或变更建议返回给群主对话沉淀。', 403);
  }
  const scope = args.scope || 'room';
  const currentRoomId = context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null;
  const op = {
    topic: args.topic,
    ...(args.section !== undefined ? { section: args.section } : {}),
    ...(args.claim_type !== undefined ? { claim_type: args.claim_type } : {}),
    ...(args.entry_kind !== undefined ? { entry_kind: args.entry_kind } : {}),
    ...(args.text !== undefined ? { text: args.text } : {}),
    ...(args.replaces !== undefined ? { replaces: args.replaces } : {}),
    ...(args.remove === true ? { remove: true } : {}),
  };

  if (scope === 'room') {
    const roomId = args.room !== undefined ? idOf(args.room, 'room') : currentRoomId;
    if (!roomId) {
      reject('invalid_arguments', '请指定目标群（群名或 8 位短 ID），或在群对话中省略 room 自动写入当前群。');
    }
    const room = platform.store.get('rooms', roomId);
    if (!room) reject('room_not_found', '找不到目标群聊', 404);
    if (room.archivedAt) reject('room_archived', '已归档群聊只读，不能写入项目活规矩板。', 409);
    const canWrite = platform.canWriteSpace
      ? platform.canWriteSpace(context.actor, { kind: 'room', id: room.id }, context)
      : platform.canReadSpace(context.actor, { kind: 'room', id: room.id }, context);
    if (context.actor.kind === 'bot' && !canWrite) {
      reject('room_forbidden', '仅当前工作所在群的成员可写入该群的项目活规矩板。', 403);
    }
    const saved = mutateRoomMemory(platform.dataRoot, room.id, op, { strict: true });
    if (saved.changed) {
      platform.emit('room_memory', { roomId: room.id });
      if (saved.needs_gc) {
        try {
          platform.nerves?.noteRoomMemorySoftWatermark?.(room.id, {
            chars: saved.content.length,
            entryCount: saved.entry_count,
            mtimeMs: saved.mtime_ms,
            fromScan: false,
          });
        } catch {}
      }
    }
    const applied = saved.applied?.[0] || null;
    return {
      scope: 'room',
      room_name: room.name || '',
      topic: applied?.topic || args.topic,
      section: applied?.section || null,
      ...(args.remove === true ? { removed: !applied?.unchanged } : {}),
      changed: Boolean(saved.changed),
      entry_count: saved.entry_count,
      updated_at: saved.updated_at,
    };
  }

  if (!canWriteGlobalMemory(platform.store, context.actor, currentRoomId)) {
    reject(
      'memory_scope_forbidden',
      '普通领域专员无权直接写入全局记忆（host_experience / host_profile）；单项目基线、生效口径与实操避坑请改用 summon_record_memory({ topic, section, text })（默认 scope:"room"）写入本项目活规矩板，跨项目全局原则由 Summon 主控或后台做梦统一归并。',
      403,
    );
  }

  const saved = mutateMemory(platform.dataRoot, scope, op, { strict: true });
  if (saved.changed) {
    platform.rebuildKnowledgeIndex();
    if (scope === 'host_profile') {
      syncHostProfileClaim(platform, saved, op, context);
    }
    platform.emit(scope);
  }
  const applied = saved.applied?.[0] || null;
  return {
    scope,
    topic: applied?.topic || args.topic,
    section: applied?.section || null,
    ...(args.remove === true ? { removed: !applied?.unchanged } : {}),
    changed: Boolean(saved.changed),
    entry_count: saved.entry_count,
    updated_at: saved.updated_at,
  };
}

function syncHostProfileClaim(platform, saved, op, context) {
  const cognition = platform.cognitionStore;
  if (!cognition) return;
  const applied = saved.applied?.[0] || null;
  const topic = applied?.topic || op?.topic;
  if (!topic) return;
  const subject = `host_profile:${String(topic).toLowerCase()}`;
  const nowIso = new Date().toISOString();
  try {
    const matchingActive = cognition.listClaims({ scope_key: 'global:*', status: 'active' })
      .filter(c => c.subject.toLowerCase() === subject);
    if (op?.remove === true || applied?.op === 'remove') {
      if (!matchingActive.length) return;
      cognition.store.transaction(() => {
        for (const claim of matchingActive) {
          const updated = cognition.store.save(claimRecords, {
            id: claim.id,
            status: 'revoked',
            revoked_reason: 'host_profile_removed',
            revoked_at: nowIso,
            revision: (claim.revision || 1) + 1,
            updated_at: nowIso,
          });
          cognition._indexClaim(updated);
        }
      });
      return;
    }
    const entry = (saved.entries || []).find(e => e.topic === topic);
    const proposition = entry?.text || op?.text;
    if (!proposition) return;
    // Language-independent structured claim type (zero Chinese heading matching):
    const claimType = ['instruction', 'preference'].includes(op?.claim_type)
      ? op.claim_type
      : (op?.entry_kind === 'user_rule' ? 'instruction' : (matchingActive[0]?.claim_type || 'preference'));
    const supersedesIds = matchingActive.filter(c => c.claim_type !== claimType).map(c => c.id);
    let userMsg = null;
    if (Array.isArray(context?.origin?.event_ids)) {
      for (const evId of [...context.origin.event_ids].reverse()) {
        const msg = platform.store?.get?.('messages', evId);
        if (msg && msg.senderId === 'user') {
          userMsg = msg;
          break;
        }
      }
    }
    const evidence = userMsg
      ? { source_kind: 'user_message', source_id: userMsg.id, room_id: userMsg.roomId || null, observed_at: userMsg.createdAt || nowIso }
      : { source_kind: 'user_action', source_id: subject, observed_at: nowIso };
    cognition.upsertClaim({
      claim_type: claimType,
      subject,
      scope: { kind: 'global', id: null },
      scope_label: 'host_profile',
      proposition,
      visibility: 'shared_signal',
      allowed_reuse: true,
      positive_evidence: [evidence],
      capability_tags: ['host_profile', String(topic)],
      ...(supersedesIds.length ? { supersedes_ids: supersedesIds } : {}),
    });
  } catch {}
}

export function applyAutoGroupNaming(platform, roomId, botId, { roomTitle } = {}) {
  let updatedRoom = null;
  platform.store.transaction(() => {
    const room = platform.store.get('rooms', roomId);
    if (!room || room.archivedAt || room.mode !== 'group' || isBuiltinSystemRoom(room.id)) return;
    const effectiveLeadId = room.lead_bot_id || (room.members || []).find(member =>
      member !== 'user' && platform.store.get(botRecords, member)?.built_in_role?.id === groupLeadRole);
    if (botId && effectiveLeadId && botId !== effectiveLeadId) return;

    const cleanRoomTitle = typeof roomTitle === 'string' ? roomTitle.trim().slice(0, 80) : '';
    if (room.auto_title_pending && cleanRoomTitle) {
      const finalRoomName = platform.room.uniqueGroupTitle(cleanRoomTitle, room.id);
      updatedRoom = platform.store.save('rooms', {
        id: room.id,
        name: finalRoomName,
        auto_title_pending: false,
        revision: (room.revision ?? 0) + 1,
      });
    }
  });
  if (updatedRoom) {
    platform.room.emit('room', platform.room.projectRoom(updatedRoom));
  }
  return {
    room: updatedRoom ? platform.room.projectRoom(updatedRoom) : null,
    bot: null,
  };
}

export function manageWebhooks({ store, webhooks, canReadRoomHistory = null, canParticipateInSpace = null }, args, context) {
  const action = args.action;
  const isReadAction = action === 'list' || action === 'logs';
  if (context.session && !isReadAction) reject('webhook_forbidden', '执行会话无权直接修改入站 Webhook', 403);
  const defaultRoomId = context.session?.origin_room?.kind === 'room'
    ? context.session.origin_room.id
    : (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null);
  const roomId = args.room !== undefined ? idOf(args.room, 'room') : defaultRoomId;
  if (!roomId) reject('invalid_arguments', '请指定目标群聊 room（在群内对话时可省略）');
  const room = store.get('rooms', roomId);
  if (!room) reject('room_not_found', '会话不存在', 404);
  if (isReadAction) {
    const canInspect = context.actor.kind === 'user'
      || (canReadRoomHistory
        ? canReadRoomHistory(context.actor, { kind: 'room', id: room.id })
        : (room.members.includes(context.actor.id) || room.mode === 'group'));
    if (!canInspect) {
      reject('webhook_forbidden', '无权查看该群的入站 Webhook 诊断信息', 403);
    }
    if (action === 'list') {
      return {
        action: 'list',
        room_id: room.id,
        room_name: room.name || '',
        archived: Boolean(room.archivedAt),
        use: 'reference',
        items: webhooks.listForRoom(room.id),
      };
    }
    if (!args.webhook_id) reject('invalid_arguments', 'action "logs" 需要提供 webhook_id（支持 ID、短 ID 或唯一前缀）');
    return {
      action: 'logs',
      room_id: room.id,
      room_name: room.name || '',
      archived: Boolean(room.archivedAt),
      use: 'reference',
      ...webhooks.listLogs(room.id, args.webhook_id, { limit: args.limit }),
    };
  }
  if (room.archivedAt) reject('room_archived', '已归档群聊只读，无法修改入站 Webhook', 409);
  const canMutate = context.actor.kind === 'user'
    || (canParticipateInSpace
      ? canParticipateInSpace(context.actor, { kind: 'room', id: room.id }, { requireUnarchived: true })
      : room.members.includes(context.actor.id));
  if (!canMutate) {
    reject('webhook_forbidden', '仅当前群聊成员可管理该群的入站 Webhook', 403);
  }
  if (context.actor.kind === 'bot') {
    const activeRoom = workingRoomId(context);
    if (activeRoom && activeRoom !== room.id) {
      reject('webhook_forbidden', '当前对话绑定在另一个群，不能跨群修改该群的入站 Webhook', 403);
    }
  }
  const exposeSecret = context.actor.kind === 'user';
  if (action === 'create') {
    return {
      action: 'create',
      ...webhooks.create(room.id, {
        name: args.name,
        mode: args.mode,
        bot_id: args.bot_id === null || args.bot_id === undefined ? args.bot_id : idOf(args.bot_id, 'bot'),
        push_apns: args.push_apns,
        enabled: args.enabled,
        instructions: args.instructions,
      }, { exposeSecret }),
    };
  }
  if (!args.webhook_id) reject('invalid_arguments', `action "${action}" 需要提供 webhook_id（支持 ID、短 ID 或唯一前缀）`);
  if (action === 'update' || action === 'rotate') {
    const patch = {};
    if (args.name !== undefined) patch.name = args.name;
    if (args.mode !== undefined) patch.mode = args.mode;
    if (args.bot_id !== undefined) patch.bot_id = args.bot_id === null ? null : idOf(args.bot_id, 'bot');
    if (args.push_apns !== undefined) patch.push_apns = args.push_apns;
    if (args.enabled !== undefined) patch.enabled = args.enabled;
    if (args.instructions !== undefined) patch.instructions = args.instructions;
    if (action === 'rotate') patch.rotate = true;
    return { action, ...webhooks.update(room.id, args.webhook_id, patch, { exposeSecret }) };
  }
  if (action === 'delete') {
    return { action: 'delete', ...webhooks.remove(room.id, args.webhook_id) };
  }
  if (action === 'test') {
    return { action: 'test', ...webhooks.test(room.id, args.webhook_id, args.payload) };
  }
  if (action === 'logs') {
    return { action: 'logs', ...webhooks.listLogs(room.id, args.webhook_id, { limit: args.limit }) };
  }
  reject('invalid_arguments', `不支持的 manage_webhooks action: ${action}`);
}
