function describeRoomWriteActivity(name, args) {
  if (name === 'open_session') {
    const engineId = args.engine || 'pi';
    const label = engineId === 'exec'
      ? (args.input?.script || 'exec')
      : engineId;
    const summary = args.work_summary ? `（${String(args.work_summary).slice(0, 60)}）` : '';
    const workspaceHint = typeof args.workspace === 'string'
      ? args.workspace.trim()
      : (typeof args.workspace?.id === 'string' ? args.workspace.id.trim() : '');
    const access = args.access === 'read' || args.access === 'write' ? args.access : null;
    return {
      engine: engineId,
      ...(access ? { access } : {}),
      ...(workspaceHint ? { workspace: workspaceHint } : {}),
      summary: `发起 ${label} 任务${summary}`,
    };
  }
  if (name === 'create_bot') {
    const role = args.role_id ? ` [${args.role_id}]` : '';
    return { summary: `创建 Bot「${args.name || '未命名'}」${role}` };
  }
  if (name === 'create_room') {
    const title = args.title ? `「${String(args.title).slice(0, 40)}」` : '';
    return { summary: `创建群聊${title}` };
  }
  if (name === 'detach_to_focus') {
    const title = args.title ? `「${String(args.title).slice(0, 40)}」` : '';
    return { summary: `展开轻量主题${title}` };
  }
  if (name === 'promote_focus') {
    const title = args.title ? `「${String(args.title).slice(0, 40)}」` : '';
    return { summary: `原地升级为正式群聊${title}` };
  }
  if (name === 'configure_room') {
    const parts = [];
    if (args.title) parts.push(`改名「${args.title}」`);
    if (args.add_members?.length) parts.push(`拉入 ${args.add_members.length} 位成员`);
    if (args.remove_members?.length) parts.push(`移除 ${args.remove_members.length} 位成员`);
    if (args.attached_workspaces !== undefined) parts.push('变更附属工作区');
    return { summary: `更新群配置${parts.length ? `（${parts.join('、')}）` : ''}` };
  }
  return { summary: `执行 ${name}` };
}

export class RoomActivity {
  #sequences = new Map();
  #log = new Map();

  constructor({ store, actorLabel, listRoomMetadata, notify, finishConflict }) {
    Object.assign(this, { store, actorLabel, listRoomMetadata, notify, finishConflict });
  }

  currentSequence(roomId) {
    return this.#sequences.get(roomId) ?? 0;
  }

  recent(roomId, afterSeq = 0, excludeActorId = null, excludeCallIds = null) {
    const entries = this.#log.get(roomId) || [];
    const ownCalls = excludeCallIds instanceof Set ? excludeCallIds : null;
    return entries.filter(entry => {
      if (entry.status === 'failed') return false;
      if (entry.seq <= afterSeq) return false;
      if (excludeActorId && entry.actor_id === excludeActorId) {
        if (!ownCalls || !entry.call_id || ownCalls.has(entry.call_id)) return false;
      }
      return true;
    });
  }

  sharedResults(roomId, { excludeBotId = null, limit = 10 } = {}) {
    if (!roomId) return { files: [], sessions: [] };
    const fileStamp = file => String(file.updatedAt || file.updated_at || file.createdAt || file.created_at || '');
    const files = this.listRoomMetadata(roomId)
      .sort((a, b) => fileStamp(b).localeCompare(fileStamp(a)))
      .slice(0, limit)
      .map(file => ({
        id: file.id,
        path: file.path || file.name || file.id,
        size: file.size ?? null,
        revision: file.revision ?? 1,
        updated_by: this.actorLabel(file.updated_by?.id || file.created_by?.id || file.owner?.id),
        updated_at: fileStamp(file) || null,
        read_ref: { kind: 'file', id: file.id },
      }));
    const sessions = this.store.db.prepare(`WITH scoped AS (
        SELECT rowid AS pos FROM records INDEXED BY session_origin_room_id WHERE kind='platform-sessions' AND json_extract(data,'$.origin_room.id')=?
        UNION SELECT rowid FROM records INDEXED BY session_project_room WHERE kind='platform-sessions' AND json_extract(data,'$.project_room.id')=?)
      SELECT data FROM scoped JOIN records ON records.rowid=scoped.pos WHERE json_extract(data,'$.status')='completed'
        AND NOT COALESCE(json_extract(data,'$.private_work'),0)
        AND COALESCE(json_extract(data,'$.delivery_mode'),'public') != 'silent'
        AND NOT COALESCE(json_extract(data,'$.internal_deep_discuss'),0)
        AND (? IS NULL OR json_extract(data,'$.bot_id') IS NOT ?)
        AND (NULLIF(json_extract(data,'$.work_summary'),'') IS NOT NULL OR NULLIF(json_extract(data,'$.live_progress'),'') IS NOT NULL)
      ORDER BY COALESCE(NULLIF(json_extract(data,'$.updated_at'),''),json_extract(data,'$.created_at'),'') DESC,records.created_at,records.rowid LIMIT ?`)
      .all(roomId, roomId, excludeBotId, excludeBotId, Math.min(limit, 8)).map(row => JSON.parse(row.data))
      .map(s => ({
        id: String(s.id).slice(0, 8),
        bot: this.actorLabel(s.bot_id),
        engine: s.engine || 'exec',
        summary: String(s.work_summary || '').slice(0, 90),
        ...(s.live_progress ? { finding: String(s.live_progress).slice(0, 140) } : {}),
        updated_at: s.updated_at || s.created_at || null,
        read_ref: { kind: 'session', id: String(s.id).slice(0, 8) },
      }));
    return { files, sessions };
  }

  #record(roomId, entry) {
    if (!roomId) return null;
    const seq = (this.#sequences.get(roomId) ?? 0) + 1;
    this.#sequences.set(roomId, seq);
    const saved = {
      seq,
      room_id: roomId,
      actor_id: entry.actor_id,
      actor_name: entry.actor_name || this.actorLabel(entry.actor_id),
      tool: entry.tool,
      summary: entry.summary,
      call_id: entry.call_id ?? null,
      status: entry.status ?? 'started',
      ...(entry.target ? { target: entry.target } : {}),
      ...(entry.engine ? { engine: entry.engine } : {}),
      ...(entry.method ? { method: entry.method } : {}),
      ...(entry.access ? { access: entry.access } : {}),
      ...(entry.workspace ? { workspace: entry.workspace } : {}),
      time: entry.time || new Date().toISOString(),
    };
    const log = this.#log.get(roomId) || [];
    log.push(saved);
    if (log.length > 32) log.splice(0, log.length - 32);
    this.#log.set(roomId, log);
    if (saved.tool === 'send' || (saved.tool === 'open_session' && saved.engine && saved.engine !== 'exec')) {
      this.notify(roomId, saved);
    }
    return saved;
  }

  recordMessage(message) {
    if (!message?.roomId || !message?.id) return null;
    const text = String(message.content || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    return this.#record(message.roomId, {
      actor_id: message.senderId,
      actor_name: message.senderName || this.actorLabel(message.senderId),
      tool: 'send',
      call_id: message.callId ?? null,
      status: 'completed',
      target: { kind: 'event', id: message.id },
      summary: text ? `发送群消息：${text}` : '发送群消息',
      time: message.createdAt,
    });
  }

  guardWrite(name, args, context, record) {
    if (context.actor.kind !== 'bot') return null;
    if (context.conversation?.kind !== 'room' || context.conversation?.space?.kind !== 'room') return null;
    const structuralGuard = name === 'create_bot' || name === 'create_room' || name === 'configure_room' || name === 'detach_to_focus' || name === 'promote_focus';
    const trackActivity = structuralGuard || name === 'open_session';
    if (!trackActivity) return null;
    const roomId = context.conversation.space.id;
    const expectedSeq = context.origin?.seen_room_activity_seq;
    // Only guard irreversible structural room/bot mutations against concurrent duplicate writes.
    // open_session is NEVER blocked by room_activity_seq — fast_read handles live peer coordination
    // and workspace write-locks serialize physical file writes.
    if (structuralGuard && Number.isSafeInteger(expectedSeq)) {
      const latestSeq = this.currentSequence(roomId);
      if (latestSeq > expectedSeq) {
        const newer = this.recent(roomId, expectedSeq, context.actor.id, context.origin?.own_run_activity_call_ids)
          .filter(item => item.tool === 'create_bot' || item.tool === 'create_room' || item.tool === 'configure_room' || item.tool === 'detach_to_focus' || item.tool === 'promote_focus' || item.actor_id === 'user');
        if (newer.length) {
          const conflict = {
            executed: false,
            status: 'room_activity_changed',
            expected_activity_seq: expectedSeq,
            latest_activity_seq: latestSeq,
            new_activities: newer.slice(-8).map(item => ({
              seq: item.seq,
              actor_id: item.actor_id,
              actor_name: item.actor_name,
              tool: item.tool,
              summary: item.summary,
              status: item.status,
              ...(item.engine ? { engine: item.engine } : {}),
              ...(item.method ? { method: item.method } : {}),
              ...(item.target ? { target: item.target } : {}),
              time: item.time,
            })),
            guidance: 'Another member or the user just modified this Room or created a Bot while you were preparing this structural change. Inspect new_activities and resubmit only if still needed.',
          };
          return { conflict: this.finishConflict(record.id, conflict) };
        }
      }
    }
    const details = describeRoomWriteActivity(name, args);
    if (name === 'open_session' && !details.workspace) {
      const room = this.store.get('rooms', roomId);
      const roomWsId = room?.attached_workspaces?.[0]?.id || (roomId ? `ws-room-${roomId}` : null);
      if (roomWsId) details.workspace = roomWsId;
    }
    const activity = this.#record(roomId, {
      actor_id: context.actor.id,
      tool: name,
      call_id: record.id,
      status: name === 'open_session' ? 'started' : 'submitting',
      ...details,
    });
    return { activity };
  }
}
