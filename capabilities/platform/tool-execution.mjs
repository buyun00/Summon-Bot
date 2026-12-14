import { eggbotRole, summonHubRoomId } from '../bot-management/roles.mjs';
import { validateBotRelPath, writeBotFolderFile } from '../bot-management/folders.mjs';
import { writeHostProfile } from '../memory/store.mjs';
import { detectPlaintextSecret } from '../shared/redaction.mjs';
import { botRecords } from '../bot-management/service.mjs';
import { waitRecords } from './calls.mjs';
import { idOf, identity, readTools, reject, validateTool } from './contract.mjs';

const normalize = (value, kind) => typeof value === 'string' ? { kind, id: value } : value;

export async function invoke(platform, name, args, input) {
  const { result, call_id } = await platform.executeTool(name, args, input);
  if (!call_id || !result || typeof result !== 'object') return result;
  const record = platform.calls.get(call_id);
  const wait_refs = record.return_refs.map(id => platform.store.get(waitRecords, id)).filter(wait => wait && wait.bot_id === input.actor.id &&
    wait.conversation_id === input.origin?.conversation_id && wait.run_id === input.origin?.run_id);
  const waiting = record.status === 'submitted' && wait_refs.some(wait => ['waiting', 'pending_delivery', 'received'].includes(wait.status));
  return { ...result, call_id, wait_refs, ...(waiting ? { wait_guidance:
    'Your wait_ref delivers the terminal receipt or an input request to this run automatically. You can end this turn while waiting, continue independent work, or use read for a specific observation or control target.' } : {}) };
}

export async function executeTool(platform, name, rawArgs, input) {
  const context = platform.context(input);
  const args = platform.normalizeToolArgs(name, rawArgs, context);
  validateTool(name, args);
  if ((name === 'stop_session' || (name === 'send_input' && args.kind === 'reply')) && context.actor.kind === 'user') context.allowDraining = true;
  if (context.actor.kind === 'bot') {
    if ((context.origin?.conversation_kind === 'fast_read' || context.conversation?.kind === 'fast_read') && !readTools.has(name)) {
      reject('fast_read_readonly', 'Fast-read intake is read-only and cannot execute writable tools', 403);
    }
    if (!readTools.has(name) && !context.call_id) reject('call_id_required', 'A writable invocation requires a host call ID', 400);
    platform.assertRunAllowed(context);
  }
  if (readTools.has(name)) return { result: await platform[name](args, context), call_id: null };
  if (platform.draining && !(context.actor.kind === 'user' && (name === 'send' || context.allowDraining))) {
    reject('updating', 'This operation is temporarily unavailable during the update', 503);
  }
  const { record, existing } = platform.calls.begin(name, context);
  if (existing) return { result: platform.calls.replay(record, context), call_id: record.id };
  let trackedActivity = null;
  try {
    const guard = platform.guardRoomWriteActivity(name, args, context, record);
    if (guard?.conflict) return { result: guard.conflict, call_id: record.id };
    trackedActivity = guard?.activity ?? null;
    if (name === 'record_memory') {
      const result = platform.recordMemory(args, context);
      platform.calls.finish(record.id, 'completed', result);
      if (trackedActivity) trackedActivity.status = 'completed';
      return { result, call_id: record.id };
    }
    if (name === 'manage_settings') {
      const result = await platform.manageSettings(args, context);
      platform.calls.finish(record.id, 'completed', result);
      if (trackedActivity) trackedActivity.status = 'completed';
      return { result, call_id: record.id };
    }
    if (name === 'manage_hub') {
      const result = await platform.manageHub(args);
      platform.calls.finish(record.id, 'completed', result);
      if (trackedActivity) trackedActivity.status = 'completed';
      return { result, call_id: record.id };
    }
    if (name === 'manage_update') {
      const result = await platform.selfUpdate.execute(args, context);
      platform.calls.finish(record.id, 'completed', result);
      if (trackedActivity) trackedActivity.status = 'completed';
      return { result, call_id: record.id };
    }
    if (name === 'manage_webhooks') {
      const result = platform.manageWebhooks(args, context);
      if (platform.secrets?.writeQueue) await platform.secrets.writeQueue.catch(() => {});
      platform.calls.finish(record.id, 'completed', result);
      if (trackedActivity) trackedActivity.status = 'completed';
      return { result, call_id: record.id };
    }
    if (name === 'manage_field') {
      const result = platform.manageField(args, context);
      platform.calls.finish(record.id, 'completed', result);
      if (trackedActivity) trackedActivity.status = 'completed';
      return { result, call_id: record.id };
    }
    if (name === 'web_search') {
      const result = await platform.webSearch(args, context);
      platform.calls.finish(record.id, 'completed', result);
      if (trackedActivity) trackedActivity.status = 'completed';
      return { result, call_id: record.id };
    }
    if (name === 'open_session' || name === 'send_input' || name === 'stop_session') {
      if (name === 'open_session') {
        const checkRoomId = (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null)
          || (args.work_room ? (typeof args.work_room === 'string' ? args.work_room : args.work_room.id) : null);
        if (checkRoomId && platform.isRoomArchived(checkRoomId)) {
          reject('room_archived', '该群聊已归档，无法发起新的执行会话', 409);
        }
      }
      const result = name === 'open_session' ? await platform.executions.open(args, context, record)
        : name === 'send_input' ? await platform.executions.submit(args, context, record) : await platform.executions.stop(args, context, record);
      if (trackedActivity) {
        trackedActivity.status = result?.status === 'completed' ? 'completed' : 'running';
        if (result?.target) trackedActivity.target = result.target;
        if (name === 'open_session' && result?.target?.kind === 'session') {
          const openedSess = platform.executions.record(result.target);
          if (openedSess?.workspace?.path) trackedActivity.workspace = openedSess.workspace.path;
          if (openedSess?.access) trackedActivity.access = openedSess.access;
        }
      }
      if (name === 'open_session' && result?.target && context.actor.kind === 'bot' && Array.isArray(context.origin?.event_ids)) {
        for (const sourceEventId of context.origin.event_ids) {
          platform.deliveries.recordWakeupOutcome(sourceEventId, context.actor.id, {
            outcome: 'opened_session',
            outcome_ref: result.target,
          });
        }
      }
      const execRoomId = result?.origin_room?.id
        || (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null)
        || (args.work_room ? (typeof args.work_room === 'string' ? args.work_room : args.work_room.id) : null);
      if (execRoomId && (name === 'open_session' || name === 'send_input' || name === 'stop_session')) {
        const targetSessionId = result?.target?.kind === 'session'
          ? result.target.id
          : (args.target?.kind === 'session' ? args.target.id : null);
        const linkedTask = targetSessionId ? platform.tasks.findBySession(targetSessionId) : null;
        if (name === 'open_session' || name === 'send_input') {
          platform.tasks.onRoomActivity(execRoomId, 'session', linkedTask?.id || args.task_id || null);
        }
        if ((name === 'send_input' || name === 'stop_session') && linkedTask?.alert && !linkedTask.alert.resolved) {
          platform.tasks.resolveAlert(linkedTask.id);
        }
      }
      platform.emit('execution', { call_id: record.id });
      return { result, call_id: record.id };
    }
    if (name === 'create_bot') {
      if (context.session) reject('configuration_forbidden', 'This Session cannot create Bot identities', 403);
      if (args.model !== undefined) {
        const binding = platform.manager.selectModelBinding(args.model);
        await platform.models.ensureBotModelVision(binding);
      }
      const result = platform.store.transaction(() => {
        const id = `bot-${record.id}`;
        const bot = platform.manager.create(id, args, context, () => platform.assertRunAllowed(context));
        platform.calls.bind(record.id, { target: { kind: 'bot', id: bot.id } });
        return platform.calls.finish(record.id, 'completed', {
          ...platform.manager.view(bot, context.actor),
          ...(bot.id !== id && !args.bundled_id ? { reused: true } : {}),
        });
      });
      if (trackedActivity) {
        trackedActivity.status = 'completed';
        if (result?.id) trackedActivity.target = { kind: 'bot', id: result.id };
      }
      platform.emit('bot', result);
      return { result, call_id: record.id };
    }
    if (name === 'save_file' && args.space.kind === 'user' && args.space.id === 'user' && ['host-profile.md', 'host-experience.md'].includes(String(args.path || '').trim())) {
      const targetName = String(args.path || '').trim();
      if (context.session) {
        reject('configuration_forbidden', `Work Sessions cannot directly modify ${targetName}; return insights to the Room conversation`, 403);
      }
      if (targetName === 'host-experience.md') {
        reject(
          'memory_write_bypass_forbidden',
          '禁止通过 save_file 整文件覆写 host-experience.md；请改用 record_memory({ scope: "host_experience", topic, section, text }) 按主题槽位精准更新（单项目基线与避坑请用默认 scope:"room"）。',
          403,
        );
      }
      const currentRoomId = context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null;
      if (!platform.canWriteGlobalMemory(context.actor, currentRoomId)) {
        reject(
          'memory_scope_forbidden',
          '普通领域专员无权修改全局个人画像 host-profile.md；单项目规矩请用 record_memory({ topic, section, text }) 写入本项目活规矩板。',
          403,
        );
      }
      const content = typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
      if (typeof content !== 'string') reject('invalid_content', `Provide text content when updating ${targetName}`);
      const written = writeHostProfile(platform.dataRoot, content);
      platform.rebuildKnowledgeIndex();
      platform.emit('host_profile');
      const result = platform.store.transaction(() => {
        platform.calls.bind(record.id, { target: args.space });
        return platform.calls.finish(record.id, 'completed', { kind: 'host_profile', path: targetName, ...written });
      });
      return { result, call_id: record.id };
    }
    if (name === 'save_file' && args.space.kind === 'engine') {
      if (!platform.canConfigureEngine(context.actor)) {
        reject('configuration_forbidden', 'Only the host or the Summon maintenance lead can modify work engine files', 403);
      }
      const content = typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
      if (typeof content !== 'string') reject('invalid_content', 'Provide text content when saving into an engine folder');
      platform.nerves?.suppressSelfWrite?.(`engine:${args.space.id}`);
      platform.nerves?.suppressSelfWrite?.(`${platform.dataRoot}/engines/${args.space.id}`);
      const written = platform.engines.writeFile(args.space.id, args.path, content);
      platform.emit('engine');
      const result = platform.store.transaction(() => {
        platform.calls.bind(record.id, { target: args.space });
        return platform.calls.finish(record.id, 'completed', { kind: 'engine_file', engine_id: args.space.id, ...written });
      });
      return { result, call_id: record.id };
    }
    if (name === 'save_file' && args.space.kind === 'knowledge') {
      let content = typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
      if (typeof content !== 'string') reject('invalid_content', 'Provide text content when saving into shared knowledge');
      const targetPath = String(args.path || (args.space.id !== 'shared' ? args.space.id : '')).trim();
      // Defensively unwrap accidental {"text":"..."} JSON shell when saving non-JSON knowledge docs
      if (!/\.json$/i.test(targetPath)) {
        for (let depth = 0; depth < 2; depth++) {
          const trimmed = content.trim();
          if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) break;
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.text === 'string' && Object.keys(parsed).length === 1) {
              content = parsed.text;
              continue;
            }
          } catch {}
          break;
        }
      }
      const hit = platform.redact?.detectSecret
        ? platform.redact.detectSecret(content, { strict: false })
        : detectPlaintextSecret(content, { strict: false });
      if (hit) {
        reject('plaintext_secret_forbidden', `共享知识库禁止写入明文密钥或凭据（检测到${hit.label}）；请改用 {{vault:<id>.<key>}} 句柄引用。`, 400);
      }
      const written = platform.knowledge.write(targetPath, content);
      platform.rebuildKnowledgeIndex();
      platform.emit('knowledge');
      const result = platform.store.transaction(() => {
        platform.calls.bind(record.id, { target: { kind: 'knowledge', id: written.id } });
        return platform.calls.finish(record.id, 'completed', written);
      });
      return { result, call_id: record.id };
    }
    if (name === 'save_file' && args.space.kind === 'capability') {
      if (!platform.canConfigureCapability(context.actor, args.space.id)) {
        reject('configuration_forbidden', 'Cannot modify this platform capability folder', 403);
      }
      const content = typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
      if (typeof content !== 'string') reject('invalid_content', 'Provide text content when saving into a capability folder');
      platform.nerves?.suppressSelfWrite?.(`${platform.dataRoot}/skills/${args.space.id}`);
      const written = platform.capabilities.writeFile(args.space.id, args.path, content);
      platform.rebuildKnowledgeIndex();
      platform.emit('capability');
      const result = platform.store.transaction(() => {
        platform.calls.bind(record.id, { target: args.space });
        return platform.calls.finish(record.id, 'completed', { kind: 'capability_file', capability_id: args.space.id, ...written });
      });
      return { result, call_id: record.id };
    }
    if (name === 'save_file' && args.space.kind === 'bot') {
      const targetBot = platform.getBot(args.space.id);
      const cleanPath = validateBotRelPath(args.path);
      const callerBot = context.actor.kind === 'bot' ? platform.store.get(botRecords, context.actor.id) : null;
      const eggHandoffWrite = callerBot?.built_in_role?.id === eggbotRole
        && targetBot.built_in_role?.id !== eggbotRole
        && /^(skills|scripts|\.local\/memory)\//.test(cleanPath);
      if (!platform.manager.canConfigure(context.actor, targetBot) && !eggHandoffWrite) {
        reject('configuration_forbidden', 'Cannot write files into another Bot’s folder', 403);
      }
      const content = typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
      if (typeof content !== 'string') reject('invalid_content', 'Provide text content when saving into a Bot folder');
      const botSecretHit = platform.redact?.detectSecret
        ? platform.redact.detectSecret(content, { strict: false })
        : detectPlaintextSecret(content, { strict: false });
      if (botSecretHit) {
        reject('plaintext_secret_forbidden', `Bot 文件（技能/脚本/记忆）禁止写入明文密钥或凭据（检测到${botSecretHit.label}）；请改用 env / api_grants 或 {{vault:<id>.<key>}} 句柄。`, 400);
      }
      const written = writeBotFolderFile(platform.dataRoot, targetBot.id, cleanPath, content);
      if (written.path.startsWith('skills/')) platform.rebuildKnowledgeIndex();
      if (written.path === 'instructions.md') {
        platform.store.save(botRecords, { id: targetBot.id, instructions: content, revision: targetBot.revision + 1 });
        platform.emit('bot');
      }
      const result = platform.store.transaction(() => {
        platform.calls.bind(record.id, { target: args.space });
        return platform.calls.finish(record.id, 'completed', { kind: 'bot_file', bot_id: targetBot.id, ...written });
      });
      return { result, call_id: record.id };
    }
    if (name === 'save_file' && args.space.kind === 'workspace') {
      const source = args.content_or_source?.source;
      const authorize = () => {
        const selected = platform.projectFileAccess(args.space, context, true);
        if (source) {
          if (source.kind !== 'file' || !platform.canReadReference(source, context))
            reject('file_source_forbidden', 'Choose an accessible File to copy into the project directory', 403);
          const room = platform.projectRoom(context);
          if (room) platform.assertShareable(source, { actor: context.actor, room: platform.room.room(room.id, context.actor), context });
        }
        return selected;
      };
      const workspace = authorize();
      const content = source ? (await platform.files.download(source.id, context)).bytes :
        typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
      const commit = await platform.files.prepareWorkspaceWrite(args, content, workspace, platform.projectFileDirectories(), () => {
        if (authorize().root !== workspace.root) reject('workspace_changed', 'The project directory has moved', 409);
      });
      const result = platform.store.transaction(() => {
        const value = commit();
        platform.calls.bind(record.id, { target: args.space });
        return platform.calls.finish(record.id, 'completed', value);
      });
      return { result, call_id: record.id };
    }
    const source = name === 'save_file' ? args.content_or_source?.source : null;
    const assertNoRoomSecretText = roomText => {
      if (typeof roomText !== 'string' || !roomText) return;
      const roomSecretHit = platform.redact?.detectSecret
        ? platform.redact.detectSecret(roomText, { strict: false })
        : detectPlaintextSecret(roomText, { strict: false });
      if (roomSecretHit) {
        reject('plaintext_secret_forbidden', `群共享文件禁止写入明文密钥或凭据（检测到${roomSecretHit.label}）；请改用 {{vault:<id>.<key>}} 句柄引用。`, 400);
      }
    };
    if (name === 'save_file' && args.space?.kind === 'room' && !source) {
      const roomText = typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
      assertNoRoomSecretText(roomText);
    }
    let workspaceFile;
    if (source?.kind === 'workspace') {
      const workspace = platform.projectFileAccess(source, context);
      workspaceFile = await platform.files.collectWorkspaceFile(source, args.content_or_source.path, workspace, platform.projectFileDirectories());
      if (platform.projectFileAccess(source, context).root !== workspace.root) {
        reject('workspace_changed', 'The execution directory grant changed while collecting the file', 409);
      }
      if (name === 'save_file' && args.space?.kind === 'room' && workspaceFile?.bytes && workspaceFile.bytes.length <= 512 * 1024) {
        const probeLen = Math.min(workspaceFile.bytes.length, 4096);
        let looksBinary = false;
        for (let i = 0; i < probeLen; i++) {
          if (workspaceFile.bytes[i] === 0) { looksBinary = true; break; }
        }
        if (!looksBinary) assertNoRoomSecretText(workspaceFile.bytes.toString('utf8'));
      }
    } else if (name === 'save_file' && args.space?.kind === 'room' && source?.kind === 'file') {
      const existingFile = platform.files.get(source.id);
      if (typeof existingFile?.content === 'string') assertNoRoomSecretText(existingFile.content);
    }
    if (name === 'configure_bot' && args.model !== undefined) {
      if (context.session) reject('configuration_forbidden', 'This Session has no Bot configuration authority', 403);
      const binding = platform.manager.selectModelBinding(args.model);
      await platform.models.ensureBotModelVision(binding);
    }
    // Lazy natural-language gate release pre-evaluation runs strictly OUTSIDE the SQLite transaction (Section 4.3 / R04).
    // IMPORTANT: This ONLY evaluates & caches the semantic verdict; actual evidence consumption + gate unlock happens
    // atomically INSIDE platform.store.transaction(() => platform.write(...)) AFTER role/permission & argument checks!
    if (name === 'update_task' && args.release_message_id && context.actor.kind === 'bot') {
      const roomId = idOf(args.room, 'room');
      const explicitTask = args.task_id ? platform.tasks.get(args.task_id) : null;
      const targetLocked = (explicitTask && explicitTask.room_id === roomId && explicitTask.gate?.locked)
        ? explicitTask
        : platform.tasks.findLockedGateForRoom(roomId, explicitTask?.id || null);
      if (targetLocked) {
        const roomRec = platform.store.get('rooms', roomId);
        const isSteward = roomRec ? platform.tasks.isStewardActor(roomRec, context.actor, explicitTask || targetLocked) : false;
        if (isSteward) {
          const verified = await platform.tasks.prepareNaturalLanguageReleaseAsync({
            roomId,
            task: targetLocked,
            releaseMessageId: args.release_message_id,
            actor: context.actor,
          });
          if (!verified.approved) {
            reject('gate_locked', `目标「${targetLocked.title}」的阶段门禁放行核验未通过：${verified.reason}`, 409, {
              gate_id: targetLocked.gate?.gate_id,
              reason_code: verified.code,
            });
          }
        }
      }
    }
    const result = platform.store.transaction(() => {
      const value = platform.write(name, args, context, record, workspaceFile);
      platform.calls.finish(record.id, 'completed', value);
      return value;
    });
    if (name === 'configure_bot' && result.control && Object.keys(args).some(key => !['bot', 'revision', 'role_id', 'avatar'].includes(key))) {
      if (result.control.state === 'paused' && result.control.stop_status === 'pending') {
        await platform.settleBot(result.id, result.control);
        const settled = platform.manager.view(platform.getBot(result.id), context.actor);
        platform.calls.bind(record.id, { result: settled });
        return { result: settled, call_id: record.id };
      } else {
        if (args.enabled === true) {
          platform.deliveries.purgePausedDeliveries(result.id);
          await platform.runtime.alignBotOnEnable(result.id);
        }
        platform.runtime.wake();
      }
    }
    if (name === 'configure_session') {
      const roomIds = new Set();
      if (result?.origin_room?.id) roomIds.add(result.origin_room.id);
      if (result?.space?.kind === 'room' && result.space.id) roomIds.add(result.space.id);
      if (result?.source_space?.kind === 'room' && result.source_space.id) roomIds.add(result.source_space.id);
      if (!roomIds.size) platform.emit('execution', { call_id: record.id });
      else for (const room_id of roomIds) platform.emit('execution', { call_id: record.id, room_id });
    }
    if (name === 'configure_room' && args.remove_members?.length) {
      platform.stripRemovedFromSharedSessions(result.id, args.remove_members.map(m => identity(m).id));
      await platform.revokeSessions({ kind: 'room', id: result.id });
    }
    if (trackedActivity) {
      trackedActivity.status = 'completed';
      if (result?.id && (name === 'configure_room' || name === 'create_room')) trackedActivity.target = { kind: 'room', id: result.id };
    }
    return { result, call_id: record.id };
  } catch (error) {
    if (trackedActivity) trackedActivity.status = 'failed';
    platform.calls.fail(record.id, error);
    error.call_id = record.id;
    throw error;
  }
}

export function write(platform, name, args, context, call, workspaceFile) {
  const { actor } = context;
  const members = values => values?.map(value => identity(value).id);
  if (name === 'create_room') {
    if (context.session) reject('room_forbidden', 'A Session cannot create Room membership', 403);
    const room = platform.room.createRoom({ ...args, members: members(args.members) }, actor.id,
      { id: call.id });
    platform.calls.bind(call.id, { target: { kind: 'room', id: room.id } });
    return room;
  }
  if (name === 'configure_room') {
    const id = idOf(args.room, 'room');
    if (context.session) reject('room_forbidden', 'A Session cannot modify Room membership or configuration', 403);
    platform.calls.bind(call.id, { target: { kind: 'room', id } });
    return platform.room.configureRoom(id, { ...args, add_members: members(args.add_members), remove_members: members(args.remove_members) }, actor.id);
  }
  if (name === 'send') {
    const id = idOf(args.to, 'room');
    const space = { kind: 'room', id };
    if (actor.kind === 'bot' && (context.session || !context.conversation || context.conversation.kind !== 'room' || context.conversation.session_id)) {
      reject('room_send_forbidden', 'Only the Bot’s main Room conversation can publish messages to a Room', 403);
    }
    if (!platform.canWriteSpace(actor, space, context)) {
      reject('room_forbidden', `You are not a member of room "${id}" and cannot send there.`, 403);
    }
    if (actor.kind === 'bot' && context.conversation?.space?.kind === 'bot') {
      const check = platform.nerves?.canSendProactiveRoomMessage?.(id, null);
      if (check && !check.allowed) {
        reject('proactive_send_blocked', `Outbound proactive room message blocked (${check.reason}); update attention-field or record_idea silently instead.`, 409);
      }
    }
    const attachments = args.attachments?.map(ref => normalize(ref, 'file'));
    if (context.session) for (const ref of [...(attachments || []), ...(args.references || [])]) {
      if (!platform.canReadReference(ref, context)) reject('share_forbidden', 'A reference is outside this Session’s resource scope', 403);
    }
    if (actor.kind === 'bot') platform.resources.acquire('message', platform.resourceSource(context), { id: call.id }).finish();
    platform.calls.bind(call.id, { target: space });
    const sameRoomRun = actor.kind === 'bot' && context.conversation?.kind === 'room' && context.conversation.space?.id === id;
    let sendTaskId = args.task_id;
    if (!sendTaskId && actor.kind === 'bot') {
      const liveTasks = platform.tasks.listForRoom(id).filter(t => ['active', 'waiting'].includes(t.status));
      const ownedLive = liveTasks.filter(t => t.owner_bot_id === actor.id);
      if (ownedLive.length === 1) sendTaskId = ownedLive[0].id;
      else if (liveTasks.length === 1) sendTaskId = liveTasks[0].id;
    }
    let reminderCard = null;
    if (actor.kind === 'bot' && id === summonHubRoomId && typeof args.text === 'string' && args.text.trim() && !args.prompt && Array.isArray(context.origin?.event_ids)) {
      const timeEvent = context.origin.event_ids
        .map(evId => platform.store.get('platform-events', evId))
        .find(ev => ev?.type === 'wakeup.time');
      if (timeEvent) {
        const matchedWakeup = platform.store.list('platform-wakeups').find(w => w.last_event_id === timeEvent.id);
        reminderCard = {
          kind: 'reminder',
          title: '提醒',
          summary: args.text.trim().slice(0, 1200),
          badge: '提醒',
          status: 'open',
          ...(matchedWakeup?.id ? { wakeup_id: matchedWakeup.id } : {}),
          ...(matchedWakeup?.created_at || timeEvent.scheduled_at ? { created_from_at: matchedWakeup?.created_at || timeEvent.scheduled_at } : {}),
        };
      }
    }
    const sendResult = platform.room.send(id, {
      ...args,
      ...(reminderCard ? { card: reminderCard } : {}),
      ...(sendTaskId ? { task_id: sendTaskId } : {}),
      attachments,
      reply_to: normalize(args.reply_to, 'event'),
      origin_message_id: args.origin_message_id ? normalize(args.origin_message_id, 'event') : undefined,
      mentions: members(args.mentions),
      clientId: context.clientId,
    }, actor.id, {
      callId: call.id,
      ...(sameRoomRun && Number.isSafeInteger(context.origin?.seen_room_sequence) ? {
        expectedSequence: context.origin.seen_room_sequence,
        ownRunCallIds: context.origin.own_run_send_call_ids,
      } : {}),
    });
    if (sendResult?.message && Array.isArray(args.close_prompts) && args.close_prompts.length) {
      const normalizedClosures = args.close_prompts.map(item => {
        if (typeof item === 'string') {
          const ref = normalize(item, 'event');
          return ref?.id ? { message_id: ref.id } : null;
        }
        if (item && typeof item === 'object') {
          const ref = normalize(item.message_id ?? item.id ?? item, 'event');
          return ref?.id ? { message_id: ref.id, ...(item.reason ? { reason: item.reason } : {}) } : null;
        }
        return null;
      }).filter(Boolean);
      if (normalizedClosures.length) {
        try {
          platform.room.closePrompts(id, normalizedClosures, {
            by: actor.id,
            defaultReason: '已随对话推进',
          });
        } catch {}
      }
    }
    const isLivePromptMsg = Boolean(args.prompt || args.awaiting_reply === true);
    if (sendResult?.message && actor.kind === 'bot' && id !== summonHubRoomId && !sendResult.message.internalOnly && args.surface_to_summon !== false && !isLivePromptMsg) {
      const sourceExternalEvent = Array.isArray(context.origin?.event_ids)
        ? context.origin.event_ids
            .map(evId => platform.store.get('platform-events', evId))
            .find(ev => ev?.type === 'external.event' && (!ev.roomId || ev.roomId === id))
        : null;
      const explicitSummary = typeof args.surface_to_summon === 'string' ? args.surface_to_summon.trim() : '';
      const explicitSurface = args.surface_to_summon === true || Boolean(explicitSummary);
      const autoSurface = args.surface_to_summon === undefined
        && !platform.nerves?.isQuietHours?.()
        && Boolean(sourceExternalEvent);
      if (explicitSurface || autoSurface) {
        const surfaceSummary = explicitSummary || String(sendResult.message.content || '').trim().slice(0, 320);
        if (surfaceSummary) {
          const urgent = Boolean(/(告警|故障|掉线|报错|失败|异常|紧急)/u.test(surfaceSummary));
          const sourceRoom = platform.store.get('rooms', id);
          const muteLabels = [sourceRoom?.name, sourceExternalEvent?.webhook_name, sendResult.message.senderName];
          const muted = platform.isSurfaceMuted?.(muteLabels, { urgent });
          if (!muted) {
            const badge = urgent ? '告警' : '';
            try {
              platform.surfaceToSummon({
                kind: 'relay',
                ...(sourceExternalEvent?.webhook_name ? { title: sourceExternalEvent.webhook_name } : {}),
                summary: surfaceSummary,
                badge,
                urgent,
                sourceRoomId: id,
                sourceRoomName: sourceRoom?.name || null,
                sourceMessageId: sendResult.message.id,
                sourceBotId: actor.id,
                sourceBotName: sendResult.message.senderName || null,
                ...(sourceExternalEvent?.webhook_id ? { sourceKey: `webhook:${sourceExternalEvent.webhook_id}` } : {}),
                webhookNotify: false,
                respectPresence: true,
              });
            } catch {}
          }
        }
      }
    }
    if (sendResult?.message && actor.kind === 'bot' && Array.isArray(context.origin?.event_ids)) {
      for (const sourceEventId of context.origin.event_ids) {
        platform.deliveries.recordWakeupOutcome(sourceEventId, actor.id, {
          outcome: 'sent_message',
          outcome_ref: { kind: 'event', id: sendResult.message.id },
        });
      }
    }
    if (sendResult?.message) {
      const msgTaskId = sendResult.message.taskId || args.task_id || null;
      if (actor.kind === 'user') {
        platform.tasks.onUserMessage(id, msgTaskId, { isPromptResponse: Boolean(sendResult.message.promptResponse), messageId: sendResult.message.id });
        platform.runtime?.taskObserver?.onRoomMessage?.(id, sendResult.message, { isUser: true });
      } else if (sendResult.message.internalOnly) {
        if (msgTaskId) platform.tasks.recordHandoffActivity(msgTaskId, sendResult.message);
        else platform.runtime?.taskObserver?.onRoomMessage?.(id, sendResult.message, { isUser: false, isHandoff: true });
        platform.tasks.onRoomActivity(id, 'bot_message', msgTaskId);
      } else if (args.prompt || args.awaiting_reply === true) {
        const reason = args.prompt?.title || args.prompt?.questions?.[0]?.label || '';
        platform.tasks.onAwaitingUser(id, reason, { taskId: msgTaskId });
        platform.runtime?.taskObserver?.onRoomMessage?.(id, sendResult.message, { isUser: false, hasPrompt: true });
      } else {
        if (sendResult.message.details && msgTaskId) platform.tasks.recordHandoffActivity(msgTaskId, sendResult.message);
        else platform.runtime?.taskObserver?.onRoomMessage?.(id, sendResult.message, { isUser: false });
        platform.tasks.onRoomActivity(id, 'bot_message', msgTaskId);
      }
      if (actor.kind === 'bot' && sendResult.message.internalOnly && !sendResult.message.mentions?.length && !sendResult.message.replyTo) {
        const roomObj = platform.store.get('rooms', id);
        const botMemberCount = (roomObj?.members || []).filter(m => m !== 'user').length;
        if (botMemberCount > 1) {
          return {
            ...sendResult,
            handoff_warning: '你发送了纯 details 内部消息但未填写 mentions；如希望指定同伴接手推进，请带上 mentions（可直接填同伴名字），仅内部留档则无需处理。',
          };
        }
      }
    }
    return sendResult;
  }
  if (name === 'save_file') {
    const file = platform.files.save(args, context, call.id, workspaceFile);
    platform.calls.bind(call.id, { target: file.ref });
    platform.emit('file', file.ref);
    return file;
  }
  if (name === 'configure_bot') {
    if (context.session) reject('configuration_forbidden', 'This Session has no Bot configuration authority', 403);
    const previousRole = args.role_id !== undefined && platform.getBot(idOf(args.bot, 'bot')).built_in_role?.id;
    const bot = platform.manager.configure(args, context, call.id);
    if (args.role_id !== undefined && previousRole !== args.role_id && (previousRole === 'eggbot' || args.role_id === 'eggbot'))
      platform.deliveries.syncObserverMemberships(bot.id);
    const result = platform.manager.view(bot, actor);
    platform.calls.bind(call.id, { target: { kind: 'bot', id: bot.id } });
    platform.emit('bot', result);
    return result;
  }
  if (name === 'set_wakeup') {
    if (args.remove === true) {
      if (!args.id) reject('invalid_wakeup', '请提供要删除的订阅/提醒 ID（subscription）');
      return platform.deliveries.remove(args.id, args.revision, context);
    }
    const value = platform.deliveries.set(args, context, call.id);
    platform.emit('wakeup', { id: value.id });
    return value;
  }
  if (name === 'configure_session') {
    return platform.executions.configure(args, context, call);
  }
  if (name === 'update_task') {
    const roomId = idOf(args.room, 'room');
    const rawStatus = typeof args.status === 'string' ? args.status.trim().toLowerCase() : '';
    const roomRec = platform.store.get('rooms', roomId);
    const explicitTask = args.task_id ? platform.tasks.get(args.task_id) : null;
    if ((rawStatus === 'cancelled' || rawStatus === 'stopped') && explicitTask && explicitTask.room_id === roomId && platform.tasks.isStewardActor(roomRec, context.actor, explicitTask)) {
      platform.calls.bind(call.id, { target: { kind: 'room', id: roomId } });
      return platform.tasks.cancel(roomId, explicitTask.id, context.actor);
    }
    const value = platform.tasks.update(args, context);
    platform.calls.bind(call.id, { target: { kind: 'room', id: roomId } });
    if (context.actor.kind === 'bot' && value?.status === 'waiting' && !value?.staged) {
      const waitText = `${value.waiting_reason || ''}`;
      const waitingForUser = Boolean(value.gate?.locked) || /(用户|拍板|确认|回复|回答|选择|授权|审批|点头|等你|待你|意见|决定)/i.test(waitText);
      if (waitingForUser && !platform.room.hasUnansweredMessagePrompt(roomId)) {
        return {
          ...value,
          prompt_warning: '你已将任务设为等待用户，但群里目前没有任何未回答的 send.prompt 交互卡片或 awaiting_reply:true 消息（注意：message.details 默认折叠隐藏，用户不展开完全看不到里面写的待拍板清单）。如果确实需要用户拍板、选择或回答，请本轮立刻补发一条带 1–2 句简明 text + 结构化 prompt（或开放追问带 awaiting_reply:true）的 send 消息。',
        };
      }
    }
    return value;
  }
  if (name === 'configure_workspace') {
    const value = platform.configureWorkspace(args);
    if (value?.id) platform.calls.bind(call.id, { target: { kind: 'workspace', id: value.id } });
    return value;
  }
  reject('tool_not_found', 'Unknown writable tool', 404);
}
