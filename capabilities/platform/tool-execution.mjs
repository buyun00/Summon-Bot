import { groupLeadRole, summonHubRoomId } from '../bot-management/roles.mjs';
import { waitRecords } from './calls.mjs';
import { idOf, identity, readTools, reject, validateTool } from './contract.mjs';
import { localWebBridge, manageHub } from './hub-settings.mjs';
import { manageWebhooks, recordMemory } from './room-administration.mjs';
import { runWebSearch } from '../services/web-search.mjs';

// This is the transaction boundary for writes which do not manage their own receipts.
function write(changes, name, args, context, call, workspaceFile, postCommit = null) {
  const { actor } = context;
  const members = values => values?.map(value => identity(value).id);
  if (name === 'create_room') {
    if (context.session) reject('room_forbidden', 'A Session cannot create Room membership', 403);
    const sourceRoomId = actor.kind === 'bot' && context.conversation?.kind === 'room' && context.conversation?.space?.kind === 'room'
      ? context.conversation.space.id
      : null;
    const createArgs = {
      ...args,
      ...(sourceRoomId && args.origin_room === undefined ? { origin_room: sourceRoomId } : {}),
      members: members(args.members),
    };
    const room = changes.getRoom().createRoom(createArgs, actor.id, { id: call.id, sourceRoomId });
    changes.calls.bind(call.id, { target: { kind: 'room', id: room.id } });
    if (sourceRoomId && sourceRoomId !== room.id) {
      return {
        ...room,
        handoff_guidance: args.opening_message != null
          ? '新群已创建，开场交接消息已投递给新群成员在新群内承接推进。请勿在当前群继续开启会话、续接当前群热会话或代办新群事务，直接在本群用简明人话告知用户已建好并引导前往新群，同时带 end_turn:true 结束本轮。'
          : '新群已创建；如要立刻在新群开工，请向新群交办或建群时传 opening_message，切勿在当前群代办新群事务。',
      };
    }
    return room;
  }
  if (name === 'detach_to_focus') {
    if (context.session) reject('room_forbidden', 'A Session cannot detach Hub topics to Focus', 403);
    if (actor.kind === 'bot') {
      const inHubMain = context.conversation?.kind === 'room'
        && context.conversation?.space?.id === summonHubRoomId
        && !context.conversation?.work_channel;
      const hubRoom = changes.store.get('rooms', summonHubRoomId);
      const callerBot = changes.store.get('platform-bots', actor.id);
      const isHubLead = Boolean(hubRoom?.lead_bot_id === actor.id || callerBot?.built_in_role?.id === groupLeadRole);
      if (!inHubMain || !isHubLead) {
        reject('detach_forbidden', 'detach_to_focus is only available to the Summon lead main conversation inside the Summon Hub room', 403);
      }
    }
    const detached = changes.getRoom().detachToFocus(args, actor.id, { id: call.id, deferEmit: Boolean(postCommit) });
    changes.calls.bind(call.id, { target: { kind: 'room', id: detached.room.id } });
    postCommit?.push(() => {
      try { detached.emitEvents?.(); } catch {}
      try { changes.getRuntime?.()?.wake?.(); } catch {}
      try { changes.attentionSurface?.reconcile?.(Date.now(), { force: true, protectRoomIds: [detached.room.id] }); } catch {}
    });
    return {
      ...detached.room,
      signpost_message_id: detached.signpost_message_id,
      carried_count: detached.carried_count,
      folded_message_ids: detached.folded_message_ids,
      trigger_message_id: detached.trigger_message_id,
      dispatched: detached.dispatched,
      handoff_guidance: detached.dispatched
        ? '已将该话题平滑抽离至 Summon 主群下拉的轻量主题，主群原位已留极轻路标且新主题的 Summon 分身已自动接棒。请勿在主群重复回复或再开工作会话，直接静默结束本轮即可。'
        : '已将该话题归整抽离至 Summon 主群下拉的轻量主题并留下主群路标（当前未附带新任务交接，新主题未额外唤醒）。请勿在主群重复回复，直接静默结束本轮即可。',
    };
  }
  if (name === 'promote_focus') {
    if (context.session) reject('room_forbidden', 'A Session cannot promote a Focus room', 403);
    const targetRoomId = idOf(args.room, 'room');
    if (actor.kind === 'bot') {
      const inTargetRoomMain = context.conversation?.kind === 'room'
        && context.conversation?.space?.id === targetRoomId
        && !context.conversation?.work_channel;
      const targetRoom = changes.store.get('rooms', targetRoomId);
      const callerBot = changes.store.get('platform-bots', actor.id);
      const isLead = Boolean(targetRoom?.lead_bot_id === actor.id || callerBot?.built_in_role?.id === groupLeadRole);
      if (!inTargetRoomMain || !isLead) {
        reject('promote_forbidden', 'promote_focus is only available to the Summon lead main conversation inside the target Focus room', 403);
      }
    }
    const promoted = changes.lifecycle.promoteRoom(targetRoomId, args.revision, actor.id, {
      title: args.title,
      add_members: members(args.add_members),
      attached_workspaces: args.attached_workspaces,
      shelf_policy: args.shelf_policy,
      deferEmit: Boolean(postCommit),
    });
    const promotedRoom = promoted.room || promoted;
    changes.calls.bind(call.id, { target: { kind: 'room', id: promotedRoom.id } });
    postCommit?.push(() => {
      try { promoted.emitEvents?.(); } catch {}
      try { changes.attentionSurface?.reconcile?.(Date.now(), { force: true, protectRoomIds: [promotedRoom.id] }); } catch {}
    });
    return {
      ...promotedRoom,
      handoff_guidance: '已将当前轻量关注主题原地升级为正式项目群（完整保留全部历史对话、文件、工作区与在途会话，并已从主群下拉移入正式群聊列表，未创建重复群）。若尚未配置对口专员，可结合项目需要复用已有专员或补建专员协同推进；请直接在本群继续推进或按需简明同步用户。',
    };
  }
  if (name === 'configure_room') {
    const id = idOf(args.room, 'room');
    if (context.session) reject('room_forbidden', 'A Session cannot modify Room membership or configuration', 403);
    changes.calls.bind(call.id, { target: { kind: 'room', id } });
    return changes.getRoom().configureRoom(id, { ...args, add_members: members(args.add_members), remove_members: members(args.remove_members) }, actor.id);
  }
  if (name === 'send') {
    let sendArgs = args;
    if (Array.isArray(workspaceFile?.sendAttachments) && workspaceFile.sendAttachments.length) {
      const targetRoomId = idOf(args.to, 'room');
      const roomSpace = { kind: 'room', id: targetRoomId };
      const filesSvc = changes.getFiles();
      const existingByPath = new Map(
        (filesSvc._cachedMetadata?.().bySpace?.get(`room:${targetRoomId}`) || []).map(f => [f.path, f]),
      );
      const usedPaths = new Set();
      const disambiguatePath = (basePath, sourcePath, explicitName) => {
        const splitExt = p => {
          const slash = p.lastIndexOf('/');
          const dot = p.lastIndexOf('.');
          return dot > slash + 1 ? [p.slice(0, dot), p.slice(dot)] : [p, ''];
        };
        const cleanRel = String(sourcePath || '').replace(/[\\:\p{Cc}]/gu, '_').split('/').filter(part => part && part !== '.' && part !== '..').join('/');
        // Explicit name updates an existing room file if not already used in this message batch.
        if (explicitName && !usedPaths.has(basePath)) return basePath;
        if (!usedPaths.has(basePath) && !existingByPath.has(basePath)) return basePath;
        if (cleanRel && !usedPaths.has(cleanRel) && !existingByPath.has(cleanRel)) return cleanRel;
        const seed = (!explicitName && cleanRel) ? cleanRel : basePath;
        const [stem, ext] = splitExt(seed);
        for (let n = 2; n < 1000; n++) {
          const candidate = `${stem}-${n}${ext}`;
          if (!usedPaths.has(candidate) && !existingByPath.has(candidate)) return candidate;
        }
        return `${stem}-${Date.now()}${ext}`;
      };
      const nextAttachments = [...(args.attachments || [])];
      for (const item of workspaceFile.sendAttachments) {
        const resolvedPath = disambiguatePath(item.saveArgs.path, item.sourcePath, item.explicitName);
        usedPaths.add(resolvedPath);
        const existing = item.explicitName ? existingByPath.get(resolvedPath) : null;
        const savePayload = existing
          ? { ...item.saveArgs, path: resolvedPath, space: roomSpace, revision: existing.revision }
          : { ...item.saveArgs, path: resolvedPath, space: roomSpace };
        const saved = filesSvc.save(savePayload, context, `${call.id}:att:${item.index}`, item.collected);
        existingByPath.set(saved.path, saved);
        changes.emit('file', saved.ref);
        nextAttachments[item.index] = saved.ref;
      }
      sendArgs = { ...args, attachments: nextAttachments };
    }
    return changes.messages.send(sendArgs, context, call);
  }
  if (name === 'save_file') {
    const file = changes.getFiles().save(args, context, call.id, workspaceFile);
    changes.calls.bind(call.id, { target: file.ref });
    changes.emit('file', file.ref);
    return file;
  }
  if (name === 'configure_bot') {
    if (context.session) reject('configuration_forbidden', 'This Session has no Bot configuration authority', 403);
    const previousRole = args.role_id !== undefined && changes.manager.get(idOf(args.bot, 'bot')).built_in_role?.id;
    const bot = changes.manager.configure(args, context, call.id);
    if (args.role_id !== undefined && previousRole !== args.role_id && (previousRole === 'eggbot' || args.role_id === 'eggbot'))
      changes.deliveries.syncObserverMemberships(bot.id);
    const result = changes.manager.view(bot, actor);
    changes.calls.bind(call.id, { target: { kind: 'bot', id: bot.id } });
    changes.emit('bot', result);
    return result;
  }
  if (name === 'set_wakeup') {
    if (args.remove === true) {
      if (!args.id) reject('invalid_wakeup', '请提供要删除的订阅/提醒 ID（subscription）');
      return changes.deliveries.remove(args.id, args.revision, context);
    }
    const value = changes.deliveries.set(args, context, call.id);
    changes.emit('wakeup', { id: value.id });
    return value;
  }
  if (name === 'configure_session') {
    return changes.executions.configure(args, context, call);
  }
  if (name === 'update_task') {
    const roomId = idOf(args.room, 'room');
    const rawStatus = typeof args.status === 'string' ? args.status.trim().toLowerCase() : '';
    const roomRec = changes.store.get('rooms', roomId);
    const explicitTask = args.task_id ? changes.tasks.get(args.task_id) : null;
    if ((rawStatus === 'cancelled' || rawStatus === 'stopped') && explicitTask && explicitTask.room_id === roomId && changes.tasks.isStewardActor(roomRec, context.actor, explicitTask)) {
      if (!roomRec) reject('room_not_found', 'Room not found', 404);
      if (roomRec.archivedAt) reject('room_archived', 'Cannot cancel tasks in an archived Room', 409);
      if (context.actor.kind === 'bot') {
        if (!roomRec.members.includes(context.actor.id)) {
          reject('room_forbidden', 'Room membership is required to cancel Room tasks', 403);
        }
        const activeWorkRoom = context.session?.origin_room?.kind === 'room'
          ? context.session.origin_room.id
          : (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null);
        if (activeWorkRoom && activeWorkRoom !== roomId) {
          reject('room_forbidden', 'Cannot cancel tasks in another Room from the current working conversation', 403);
        }
      }
      changes.calls.bind(call.id, { target: { kind: 'room', id: roomId } });
      const syncResult = changes.tasks.cancelSyncSubtree(roomId, explicitTask.id, context.actor);
      postCommit?.push(() => changes.tasks.finishCancel(roomId, explicitTask.id, context.actor, syncResult));
      return {
        room_id: roomId,
        cancelled_task_ids: syncResult.cancelledIds,
        stopped_sessions: syncResult.sessionIds.length,
        work_state: changes.tasks.buildWorkState(roomId, { actor: context.actor }),
      };
    }
    const value = changes.tasks.update(args, context);
    changes.calls.bind(call.id, { target: { kind: 'room', id: roomId } });
    if (context.actor.kind === 'bot' && value?.status === 'waiting' && !value?.staged && value?.gate?.locked) {
      if (!changes.getRoom().hasUnansweredMessagePrompt(roomId)) {
        return {
          ...value,
          prompt_warning: '你已对阶段门控上锁（gate.locked:true），但群里目前没有任何未回答的 summon_send.prompt 交互卡片或 awaiting_reply:true 消息（注意：message.details 默认折叠隐藏）。仅在确实需要用户拍板、选择或提供真实不可替代的外部授权时，补发 1–2 句简明 text + 结构化 prompt；若缺的是本机入口、历史凭据或主对话原生能力，先自行查透或原生办妥，勿动辄向用户弹卡。',
        };
      }
    }
    return value;
  }
  if (name === 'configure_workspace') {
    const value = changes.configureWorkspace(args);
    if (value?.id) changes.calls.bind(call.id, { target: { kind: 'workspace', id: value.id } });
    return value;
  }
  reject('tool_not_found', 'Unknown writable tool', 404);
}

// Only collect evidence here. The actual gate release remains inside write().
function pendingRelease({ tasks, store }, args, context) {
  if (!args.release_message_id || context.actor.kind !== 'bot') return null;
  const roomId = idOf(args.room, 'room');
  const explicitTask = args.task_id ? tasks.get(args.task_id) : null;
  const targetLocked = (explicitTask && explicitTask.room_id === roomId && explicitTask.gate?.locked)
    ? explicitTask
    : tasks.findLockedGateForRoom(roomId, explicitTask?.id || null);
  if (!targetLocked) return null;
  const room = store.get('rooms', roomId);
  if (!room || !tasks.isStewardActor(room, context.actor, explicitTask || targetLocked)) return null;
  return {
    task: targetLocked,
    decision: tasks.prepareNaturalLanguageReleaseAsync({
      roomId, task: targetLocked, releaseMessageId: args.release_message_id, actor: context.actor,
    }),
  };
}

function checkRelease(targetLocked, verified) {
  if (!verified.approved) {
    reject('gate_locked', `目标「${targetLocked.title}」的阶段门禁放行核验未通过：${verified.reason}`, 409, {
      gate_id: targetLocked.gate?.gate_id,
      reason_code: verified.code,
    });
  }
}

function dispatchSession({ executions, isRoomArchived }, name, args, context, record) {
  if (name === 'send_input') return executions.submit(args, context, record);
  if (name === 'stop_session') return executions.stop(args, context, record);
  const roomId = (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null)
    || (typeof args.work_room === 'string' ? args.work_room : args.work_room?.id);
  if (roomId && isRoomArchived(roomId)) reject('room_archived', '该群聊已归档，无法发起新的执行会话', 409);
  return executions.open(args, context, record);
}

function sessionResult(sessions, name, result, args, context, record, trackedActivity) {
  if (trackedActivity) {
    trackedActivity.status = result?.status === 'completed' ? 'completed' : 'running';
    if (result?.target) trackedActivity.target = result.target;
    if (name === 'open_session' && result?.target?.kind === 'session') {
      const openedSess = sessions.executions.record(result.target);
      if (openedSess?.workspace?.path) trackedActivity.workspace = openedSess.workspace.path;
      if (openedSess?.access) trackedActivity.access = openedSess.access;
    }
  }
  const wakeupOutcomeTarget = result?.target || (args.target?.kind === 'session' ? args.target : null);
  if ((name === 'open_session' || name === 'send_input' || name === 'stop_session')
      && wakeupOutcomeTarget && context.actor.kind === 'bot' && Array.isArray(context.origin?.event_ids)) {
    const outcome = name === 'open_session'
      ? 'opened_session'
      : (name === 'send_input' ? 'continued_session' : 'stopped_session');
    for (const sourceEventId of context.origin.event_ids) {
      sessions.deliveries.recordWakeupOutcome(sourceEventId, context.actor.id, {
        outcome,
        outcome_ref: wakeupOutcomeTarget,
      });
    }
  }
  const execRoomId = result?.origin_room?.id
    || (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null)
    || (args.work_room ? (typeof args.work_room === 'string' ? args.work_room : args.work_room.id) : null);
  if (execRoomId) {
    const targetSessionId = result?.target?.kind === 'session'
      ? result.target.id
      : (args.target?.kind === 'session' ? args.target.id : null);
    const linkedTask = targetSessionId ? sessions.tasks.findBySession(targetSessionId) : null;
    if (name === 'open_session' || name === 'send_input') {
      sessions.tasks.onRoomActivity(execRoomId, 'session', linkedTask?.id || args.task_id || null);
    }
    if ((name === 'send_input' || name === 'stop_session') && targetSessionId && linkedTask?.alert && !linkedTask.alert.resolved) {
      // Only match alerts belonging to THIS session: send_input acknowledges intervention while stop_session resolves.
      sessions.tasks.resolveAlert(linkedTask.id, {
        sessionId: targetSessionId,
        action: name === 'stop_session' ? 'resolve' : 'acknowledge',
      });
    }
  }
  sessions.emit('execution', { call_id: record.id });
  return { result, call_id: record.id };
}

function createBot({ store, calls, manager, emit, authority }, args, context, record, trackedActivity) {
  const result = store.transaction(() => {
    const id = `bot-${record.id}`;
    const bot = manager.create(id, args, context, () => authority.assertRunAllowed(context));
    calls.bind(record.id, { target: { kind: 'bot', id: bot.id } });
    return calls.finish(record.id, 'completed', {
      ...manager.view(bot, context.actor),
      ...(bot.id !== id && !args.bundled_id ? { reused: true } : {}),
    });
  });
  if (trackedActivity) {
    trackedActivity.status = 'completed';
    if (result?.id) trackedActivity.target = { kind: 'bot', id: result.id };
  }
  emit('bot', result);
  return { result, call_id: record.id };
}

function completedWrite(name, result, record, trackedActivity) {
  if (trackedActivity) {
    trackedActivity.status = 'completed';
    if (result?.id && (name === 'configure_room' || name === 'create_room' || name === 'detach_to_focus' || name === 'promote_focus')) trackedActivity.target = { kind: 'room', id: result.id };
  }
  return { result, call_id: record.id };
}

export class ToolExecutor {
  constructor({ store, calls, authority, activity, toolArguments, isDraining, queries, admin, sessions, fileWrites, changes }) {
    Object.assign(this, { store, calls, authority, activity, toolArguments, isDraining, queries, admin, sessions, fileWrites, changes });
  }

  async invoke(name, args, input) {
    const { result, call_id } = await this.executeTool(name, args, input);
    if (!call_id || !result || typeof result !== 'object') return result;
    const record = this.calls.get(call_id);
    const wait_refs = record.return_refs.map(id => this.store.get(waitRecords, id)).filter(wait => wait && wait.bot_id === input.actor.id &&
      wait.conversation_id === input.origin?.conversation_id && wait.run_id === input.origin?.run_id);
    const waiting = record.status === 'submitted' && wait_refs.some(wait => ['waiting', 'pending_delivery', 'received'].includes(wait.status));
    return { ...result, call_id, wait_refs, ...(waiting ? { wait_guidance:
      'Your wait_ref delivers the terminal receipt or an input request to this run automatically. You can end this turn while waiting, continue independent work, or use read for a specific observation or control target.' } : {}) };
  }

  #prepare(name, rawArgs, input) {
    const context = this.authority.context(input);
    const args = this.toolArguments.normalize(name, rawArgs, context);
    validateTool(name, args);
    if ((name === 'stop_session' || (name === 'send_input' && args.kind === 'reply')) && context.actor.kind === 'user') context.allowDraining = true;
    const isAuxInvestigation = context.origin?.conversation_kind === 'aux_investigation' || context.conversation?.kind === 'aux_investigation';
    if (isAuxInvestigation && !readTools.has(name) && name !== 'web_search') {
      reject('aux_investigation_readonly', 'Auxiliary investigation is limited to read-only investigation tools', 403);
    }
    if (context.actor.kind === 'bot') {
      if ((context.origin?.conversation_kind === 'fast_read' || context.conversation?.kind === 'fast_read') && !readTools.has(name)) {
        reject('fast_read_readonly', 'Fast-read intake is read-only and cannot execute writable tools', 403);
      }
      if (!readTools.has(name) && !context.call_id) reject('call_id_required', 'A writable invocation requires a host call ID', 400);
      this.authority.assertRunAllowed(context);
    } else if (isAuxInvestigation) {
      this.authority.assertRunAllowed(context);
    }
    if (!readTools.has(name) && this.isDraining() && !(context.actor.kind === 'user' && (name === 'send' || context.allowDraining))) {
      // #18: Persist dispatch-blocks record BEFORE rejecting on update-drain so post-restart recovery & status cards see blocked dispatches!
      if (context.actor.kind === 'bot' && (name === 'open_session' || (name === 'send_input' && args.kind !== 'reply'))) {
        const blockedRoomId = context.session?.origin_room?.id
          || (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null)
          || null;
        const linkedTask = typeof args.task_id === 'string' && args.task_id.trim()
          ? this.sessions?.tasks?.get?.(args.task_id.trim())
          : null;
        const stopEpoch = blockedRoomId ? (this.sessions?.deliveries?.roomStopEpoch?.(blockedRoomId) ?? 0) : 0;
        const blockRecord = {
          id: context.call_id || `blk_${Date.now()}`,
          tool: name,
          status: 'blocked_by_update',
          last_confirmed_state: 'not_submitted',
          reason: '客户端正在更新或重启排空，执行派单已暂缓启动',
          next_action: '更新重启完成后自动核对授权与目标版本，有效则提醒续接，无效则取消旧安排',
          room_id: blockedRoomId,
          bot_id: context.actor.id,
          task_id: linkedTask?.id || (typeof args.task_id === 'string' ? args.task_id : null),
          target_session_id: name === 'send_input' ? (typeof args.target === 'string' ? args.target : args.target?.id || null) : null,
          goal_revision: linkedTask?.goal_revision ?? (Number.isSafeInteger(Number(args.goal_revision)) ? Number(args.goal_revision) : 1),
          stop_epoch: stopEpoch,
          engine: typeof args.engine === 'string' ? args.engine.trim() : null,
          work_summary: typeof args.work_summary === 'string' ? args.work_summary.trim().slice(0, 240) : null,
          blocked_at: new Date().toISOString(),
        };
        try { this.store?.save?.('dispatch-blocks', blockRecord); } catch {}
        reject('updating', '客户端正在更新排空，执行操作暂未提交；重启后会自动核对授权与目标版本并提示状态。', 503, { dispatch_status: blockRecord });
      }
      reject('updating', 'This operation is temporarily unavailable during the update', 503);
    }
    return { context, args };
  }

  async executeTool(name, rawArgs, input) {
    const { context, args } = this.#prepare(name, rawArgs, input);
    if (readTools.has(name)) return { result: await this.queries[name](args, context), call_id: null };
    const { record, existing } = this.calls.begin(name, context);
    if (existing) return { result: this.calls.replay(record, context), call_id: record.id };
    let trackedActivity = null;
    try {
      const guard = this.activity.guardWrite(name, args, context, record);
      if (guard?.conflict) return { result: guard.conflict, call_id: record.id };
      trackedActivity = guard?.activity ?? null;
      const complete = result => {
        this.calls.finish(record.id, 'completed', result);
        if (trackedActivity) trackedActivity.status = 'completed';
        return { result, call_id: record.id };
      };
      const { admin, sessions, fileWrites, changes } = this;
      let workspaceFile;
      switch (name) {
        case 'record_memory': return complete(recordMemory(admin.memory, args, context));
        case 'manage_settings': return complete(await admin.hostSettings.manageSettings(args, context));
        case 'manage_hub': return complete(await manageHub(await localWebBridge(admin.dataRoot), args));
        case 'manage_update': return complete(await admin.selfUpdate.execute(args, context));
        case 'manage_webhooks': {
          const result = manageWebhooks(admin.webhooks, args, context);
          const pending = admin.getSecrets()?.writeQueue;
          if (pending) await pending.catch(() => {});
          return complete(result);
        }
        case 'manage_field': return complete(await admin.manageField(args, context));
        case 'web_search': return complete(await runWebSearch(admin.search, args, context));
        case 'open_session': case 'send_input': case 'stop_session': {
          const result = await dispatchSession(sessions, name, args, context, record);
          return sessionResult(sessions, name, result, args, context, record, trackedActivity);
        }
        case 'create_bot': case 'configure_bot': {
          if (context.session && name === 'create_bot') reject('configuration_forbidden', 'This Session cannot create Bot identities', 403);
          if (args.model !== undefined) {
            if (context.session) reject('configuration_forbidden', 'This Session has no Bot configuration authority', 403);
            const binding = changes.manager.selectModelBinding(args.model);
            await changes.models.ensureBotModelVision(binding);
          }
          if (name === 'create_bot') return createBot(changes, args, context, record, trackedActivity);
          break;
        }
        case 'send': {
          if (Array.isArray(args.attachments) && args.attachments.some(att => att && typeof att === 'object' && att.source?.kind === 'workspace')) {
            const targetRoomId = idOf(args.to, 'room');
            const roomSpace = { kind: 'room', id: targetRoomId };
            const wsItems = [];
            const basenameCounts = new Map();
            for (let index = 0; index < args.attachments.length; index++) {
              const att = args.attachments[index];
              if (!att || typeof att !== 'object' || att.source?.kind !== 'workspace') continue;
              const explicitName = typeof att.name === 'string' && Boolean(att.name.trim());
              const base = (explicitName ? att.name.trim() : att.path.split('/').filter(Boolean).pop() || 'attachment')
                .replace(/[\\:\p{Cc}]/gu, '_');
              const safeBase = base.split('/').filter(part => part && part !== '.' && part !== '..').join('/') || 'attachment';
              if (!explicitName) basenameCounts.set(safeBase, (basenameCounts.get(safeBase) || 0) + 1);
              wsItems.push({ index, att, explicitName, safeBase });
            }
            const sendAttachments = [];
            for (const { index, att, explicitName, safeBase } of wsItems) {
              const useRelPath = !explicitName && (basenameCounts.get(safeBase) || 0) > 1;
              const rawPath = useRelPath
                ? String(att.path || '').replace(/[\\:\p{Cc}]/gu, '_').split('/').filter(part => part && part !== '.' && part !== '..').join('/') || safeBase
                : safeBase;
              const saveArgs = {
                space: roomSpace,
                path: rawPath,
                content_or_source: { source: att.source, path: att.path },
              };
              const read = fileWrites.collectWorkspaceSource(saveArgs, context);
              const collected = await read.pending;
              fileWrites.verifyWorkspaceSource(read, collected, saveArgs, context);
              sendAttachments.push({ index, saveArgs, collected, sourcePath: att.path, explicitName });
            }
            workspaceFile = { sendAttachments };
          }
          break;
        }
        case 'save_file': {
          const direct = fileWrites.saveDirect(args, context, record);
          if (direct) return direct;
          if (args.space.kind === 'workspace') {
            fileWrites.checkWorkspaceProposalBoundary?.(args, context);
            return await fileWrites.saveWorkspace(args, context, record);
          }
          fileWrites.checkRoomSource(args);
          if (args.content_or_source?.source?.kind === 'workspace') {
            const read = fileWrites.collectWorkspaceSource(args, context);
            workspaceFile = await read.pending;
            fileWrites.verifyWorkspaceSource(read, workspaceFile, args, context);
          }
          break;
        }
        case 'update_task': {
          const gate = pendingRelease(changes, args, context);
          if (gate) checkRelease(gate.task, await gate.decision);
          break;
        }
      }
      const postCommit = [];
      const result = this.#commit(name, args, context, record, workspaceFile, postCommit);
      for (const hook of postCommit) {
        const updated = await hook();
        if (updated && name === 'update_task') {
          this.calls.bind(record.id, { result: updated });
          return completedWrite(name, updated, record, trackedActivity);
        }
      }
      if (name === 'configure_bot' && result.control && Object.keys(args).some(key => !['bot', 'revision', 'role_id', 'avatar'].includes(key))) {
        return await this.#finishBot(result, args, context, record);
      }
      if (name === 'configure_session') this.#notifySession(result, record);
      if (name === 'configure_room' && args.remove_members?.length) {
        changes.lifecycle.stripRemovedFromSharedSessions(result.id, args.remove_members.map(m => identity(m).id));
        await changes.revokeSessions({ kind: 'room', id: result.id });
      }
      return completedWrite(name, result, record, trackedActivity);
    } catch (error) {
      if (trackedActivity) trackedActivity.status = 'failed';
      this.calls.fail(record.id, error);
      error.call_id = record.id;
      throw error;
    }
  }

  #commit(name, args, context, record, workspaceFile, postCommit = null) {
    return this.store.transaction(() => {
      const value = write(this.changes, name, args, context, record, workspaceFile, postCommit);
      this.calls.finish(record.id, 'completed', value);
      return value;
    });
  }

  async #finishBot(result, args, context, record) {
    const { lifecycle, manager, deliveries, getRuntime } = this.changes;
    if (result.control.state === 'paused' && result.control.stop_status === 'pending') {
      await lifecycle.settleBot(result.id, result.control);
      const settled = manager.view(manager.get(result.id), context.actor);
      this.calls.bind(record.id, { result: settled });
      return { result: settled, call_id: record.id };
    }
    if (args.enabled === true) {
      deliveries.purgePausedDeliveries(result.id);
      await getRuntime().alignBotOnEnable(result.id);
    }
    getRuntime().wake();
    return { result, call_id: record.id };
  }

  #notifySession(result, record) {
    const roomIds = new Set();
    if (result?.origin_room?.id) roomIds.add(result.origin_room.id);
    if (result?.space?.kind === 'room' && result.space.id) roomIds.add(result.space.id);
    if (result?.source_space?.kind === 'room' && result.source_space.id) roomIds.add(result.source_space.id);
    if (!roomIds.size) this.changes.emit('execution', { call_id: record.id });
    else for (const room_id of roomIds) this.changes.emit('execution', { call_id: record.id, room_id });
  }
}
