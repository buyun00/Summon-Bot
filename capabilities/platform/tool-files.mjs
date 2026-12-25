import { resolve } from 'node:path';
import { validateBotRelPath, writeBotFolderFile } from '../bot-management/folders.mjs';
import { writeHostProfile } from '../memory/store.mjs';
import { detectPlaintextSecret } from '../shared/redaction.mjs';
import { botRecords } from '../bot-management/service.mjs';
import { runWithRoomDocLock } from './project-workspaces.mjs';
import { canConfigureCapability, canConfigureEngine, canWriteGlobalMemory } from './room-administration.mjs';
import { reject } from './contract.mjs';

export class ToolFileWrites {
  constructor({ store, dataRoot, calls, manager, engines, knowledge, capabilities, nerves, redact,
    emit, rebuildKnowledgeIndex, projects, visibility, getRoom, getFiles,
    cognitionStore = null, tasks = null, deliveries = null }) {
    Object.assign(this, { store, dataRoot, calls, manager, engines, knowledge, capabilities, nerves, redact,
      emit, rebuildKnowledgeIndex, projects, visibility, getRoom, getFiles, cognitionStore, tasks, deliveries });
  }

  checkWorkspaceProposalBoundary(args, context) {
    if (!this.cognitionStore || context.actor?.kind !== 'bot' || args.space?.kind !== 'workspace') return;
    const roomId = context.session?.origin_room?.id
      || (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null)
      || null;
    if (!roomId) return;
    const roomWs = this.projects?.roomWorkspaces?.(roomId);
    const isAttachedCodeWs = Boolean(roomWs?.attachedWorkspaces?.some(w => w.id === args.space.id));
    if (!isAttachedCodeWs) return; // Room default workspace (docs/refs/artifacts) remains writable for discussion notes
    const liveTask = (() => {
      if (context.session?.task_id) return this.tasks?.get?.(context.session.task_id) || null;
      const live = (this.tasks?.rawForRoom?.(roomId) || []).filter(t => ['active', 'waiting'].includes(t.status));
      return live.length === 1 ? live[0] : null;
    })();
    const boundary = this.cognitionStore.checkExecutionProposalBoundary({
      roomId,
      goalId: liveTask?.id || null,
      actor: context.actor,
      access: 'write',
      isSample: Boolean(args.sample_scope === true || context.session?.sample_scope === true || context.session?.experiment_id),
      experimentId: context.session?.experiment_id || null,
      turnId: context.origin?.run_id || null,
      liveGoalRevision: liveTask?.goal_revision ?? null,
      stopEpoch: Number.isSafeInteger(context.session?.stop_epoch) ? context.session.stop_epoch : null,
      liveStopEpoch: this.deliveries?.roomStopEpoch?.(roomId) ?? 0,
    });
    if (boundary && !boundary.allowed && boundary.code === 'stop_epoch_stale') {
      reject(boundary.code, boundary.reason, 409, boundary);
    }
    if (boundary?.notices?.length) {
      this.tasks?.enqueueGovernanceNotice?.(roomId, {
        kind: 'proposal_soft_notice',
        task_id: liveTask?.id || null,
        actor_id: context.actor?.id || null,
        summary: boundary.notices.map(n => n.message).join('；'),
      });
    }
  }

  // These targets own their persistence and call receipts. Room files use the shared transaction.
  saveDirect(args, context, record) {
    switch (args.space.kind) {
      case 'user':
        if (args.space.id === 'user' && ['host-profile.md', 'host-experience.md'].includes(String(args.path || '').trim())) {
          return this.#host(args, context, record);
        }
        break;
      case 'engine': return this.#engine(args, context, record);
      case 'knowledge': return this.#knowledge(args, context, record);
      case 'capability': return this.#capability(args, context, record);
      case 'bot': return this.#bot(args, context, record);
    }
    return null;
  }

  #host(args, context, record) {
    const targetName = String(args.path || '').trim();
    if (context.session) {
      reject('configuration_forbidden', `Work Sessions cannot directly modify ${targetName}; return insights to the Room conversation`, 403);
    }
    if (targetName === 'host-experience.md') {
      reject(
        'memory_write_bypass_forbidden',
        '禁止通过 save_file 整文件覆写 host-experience.md；请改用 summon_record_memory({ scope: "host_experience", topic, section, text }) 按主题槽位精准更新（单项目基线与避坑请用默认 scope:"room"）。',
        403,
      );
    }
    const currentRoomId = context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null;
    if (!canWriteGlobalMemory(this.store, context.actor, currentRoomId)) {
      reject(
        'memory_scope_forbidden',
        '普通领域专员无权修改全局个人画像 host-profile.md；单项目规矩请用 summon_record_memory({ topic, section, text }) 写入本项目活规矩板。',
        403,
      );
    }
    const content = typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
    if (typeof content !== 'string') reject('invalid_content', `Provide text content when updating ${targetName}`);
    const written = writeHostProfile(this.dataRoot, content);
    this.rebuildKnowledgeIndex();
    this.emit('host_profile');
    const result = this.store.transaction(() => {
      this.calls.bind(record.id, { target: args.space });
      return this.calls.finish(record.id, 'completed', { kind: 'host_profile', path: targetName, ...written });
    });
    return { result, call_id: record.id };
  }

  #engine(args, context, record) {
    if (!canConfigureEngine(context.actor)) {
      reject('configuration_forbidden', 'Only the host or the Summon maintenance lead can modify work engine files', 403);
    }
    const content = typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
    if (typeof content !== 'string') reject('invalid_content', 'Provide text content when saving into an engine folder');
    this.nerves?.suppressSelfWrite?.(`engine:${args.space.id}`);
    this.nerves?.suppressSelfWrite?.(`${this.dataRoot}/engines/${args.space.id}`);
    const written = this.engines.writeFile(args.space.id, args.path, content);
    this.emit('engine');
    const result = this.store.transaction(() => {
      this.calls.bind(record.id, { target: args.space });
      return this.calls.finish(record.id, 'completed', { kind: 'engine_file', engine_id: args.space.id, ...written });
    });
    return { result, call_id: record.id };
  }

  #knowledge(args, context, record) {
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
    const hit = this.redact?.detectSecret
      ? this.redact.detectSecret(content, { strict: false })
      : detectPlaintextSecret(content, { strict: false });
    if (hit) {
      reject('plaintext_secret_forbidden', `共享知识库禁止写入明文密钥或凭据（检测到${hit.label}）；请改用 {{vault:<id>.<key>}} 句柄引用。`, 400);
    }
    const written = this.knowledge.write(targetPath, content);
    this.rebuildKnowledgeIndex();
    this.emit('knowledge');
    const result = this.store.transaction(() => {
      this.calls.bind(record.id, { target: { kind: 'knowledge', id: written.id } });
      return this.calls.finish(record.id, 'completed', written);
    });
    return { result, call_id: record.id };
  }

  #capability(args, context, record) {
    if (!canConfigureCapability({ store: this.store, capabilities: this.capabilities }, context.actor, args.space.id)) {
      reject('configuration_forbidden', 'Cannot modify this platform capability folder', 403);
    }
    const content = typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
    if (typeof content !== 'string') reject('invalid_content', 'Provide text content when saving into a capability folder');
    this.nerves?.suppressSelfWrite?.(`${this.dataRoot}/skills/${args.space.id}`);
    const written = this.capabilities.writeFile(args.space.id, args.path, content);
    this.rebuildKnowledgeIndex();
    this.emit('capability');
    const result = this.store.transaction(() => {
      this.calls.bind(record.id, { target: args.space });
      return this.calls.finish(record.id, 'completed', { kind: 'capability_file', capability_id: args.space.id, ...written });
    });
    return { result, call_id: record.id };
  }

  #bot(args, context, record) {
    const targetBot = this.manager.get(args.space.id);
    const cleanPath = validateBotRelPath(args.path);
    if (!this.manager.canConfigure(context.actor, targetBot)) {
      reject('configuration_forbidden', 'Cannot write files into another Bot’s folder', 403);
    }
    const content = typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
    if (typeof content !== 'string') reject('invalid_content', 'Provide text content when saving into a Bot folder');
    const botSecretHit = this.redact?.detectSecret
      ? this.redact.detectSecret(content, { strict: false })
      : detectPlaintextSecret(content, { strict: false });
    if (botSecretHit) {
      reject('plaintext_secret_forbidden', `Bot 文件（技能/脚本/记忆）禁止写入明文密钥或凭据（检测到${botSecretHit.label}）；请改用 env / api_grants 或 {{vault:<id>.<key>}} 句柄。`, 400);
    }
    const written = writeBotFolderFile(this.dataRoot, targetBot.id, cleanPath, content);
    if (written.path.startsWith('skills/')) this.rebuildKnowledgeIndex();
    if (written.path === 'instructions.md') {
      this.store.save(botRecords, { id: targetBot.id, instructions: content, revision: targetBot.revision + 1 });
      this.emit('bot');
    }
    const result = this.store.transaction(() => {
      this.calls.bind(record.id, { target: args.space });
      return this.calls.finish(record.id, 'completed', { kind: 'bot_file', bot_id: targetBot.id, ...written });
    });
    return { result, call_id: record.id };
  }

  async saveWorkspace(args, context, record) {
    const source = args.content_or_source?.source;
    const sourcePath = args.content_or_source?.path;
    const authorize = () => {
      const selected = this.projects.fileAccess(args.space, context, true);
      let srcWorkspace = null;
      if (source) {
        if (source.kind === 'file') {
          if (!this.visibility.canReadReference(source, context)) {
            reject('file_source_forbidden', 'Choose an accessible File to copy into the project directory', 403);
          }
          const room = this.projects.projectRoom(context);
          if (room) this.visibility.assertShareable(source, { actor: context.actor, room: this.getRoom().room(room.id, context.actor), context });
        } else if (source.kind === 'workspace') {
          if (typeof sourcePath !== 'string' || !sourcePath.trim()) {
            reject('invalid_arguments', 'Specify path when copying from a Workspace source');
          }
          srcWorkspace = this.projects.fileAccess(source, context, false);
        } else {
          reject('file_source_forbidden', 'Choose an accessible File or Workspace file to copy into the project directory', 403);
        }
      }
      return { workspace: selected, srcWorkspace };
    };
    const { workspace, srcWorkspace } = authorize();
    let content;
    if (source?.kind === 'file') {
      content = (await this.getFiles().download(source.id, context)).bytes;
    } else if (source?.kind === 'workspace') {
      content = (await this.getFiles().collectWorkspaceFile(source, sourcePath, srcWorkspace, this.projects.protectedDirectories())).bytes;
    } else {
      content = typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
    }
    const normalizedRelPath = String(args.path || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
    const isRoomWorkspaceDoc = Boolean(workspace.room_workspace && /^docs\//i.test(normalizedRelPath));
    if (isRoomWorkspaceDoc || /^canvas\/data\//i.test(normalizedRelPath)) {
      if (typeof content === 'string') {
        this.#assertSafeText(content);
      } else if (Buffer.isBuffer(content) && content.length <= 512 * 1024) {
        const probeLen = Math.min(content.length, 4096);
        let looksBinary = false;
        for (let i = 0; i < probeLen; i++) {
          if (content[i] === 0) { looksBinary = true; break; }
        }
        if (!looksBinary) this.#assertSafeText(content.toString('utf8'));
      }
    }
    const performCommit = async () => {
      const commit = await this.getFiles().prepareWorkspaceWrite(args, content, workspace, this.projects.protectedDirectories(), () => {
        const rechecked = authorize();
        if (rechecked.workspace.root !== workspace.root) reject('workspace_changed', 'The project directory has moved', 409);
        if (srcWorkspace && rechecked.srcWorkspace?.root !== srcWorkspace.root) {
          reject('workspace_changed', 'The source workspace directory has changed', 409);
        }
      });
      const result = this.store.transaction(() => {
        const value = commit();
        this.calls.bind(record.id, { target: args.space });
        return this.calls.finish(record.id, 'completed', value);
      });
      return { result, call_id: record.id };
    };
    if (isRoomWorkspaceDoc) {
      return runWithRoomDocLock(resolve(workspace.root, normalizedRelPath), performCommit);
    }
    return performCommit();
  }

  #assertSafeText(roomText) {
    if (typeof roomText !== 'string' || !roomText) return;
    const roomSecretHit = this.redact?.detectSecret
      ? this.redact.detectSecret(roomText, { strict: false })
      : detectPlaintextSecret(roomText, { strict: false });
    if (roomSecretHit) {
      reject('plaintext_secret_forbidden', `群共享文件禁止写入明文密钥或凭据（检测到${roomSecretHit.label}）；请改用 {{vault:<id>.<key>}} 句柄引用。`, 400);
    }
  }

  checkRoomSource(args) {
    const source = args.content_or_source?.source;
    if (args.space?.kind !== 'room') return;
    if (!source) {
      const roomText = typeof args.content_or_source === 'string' ? args.content_or_source : args.content_or_source?.text;
      this.#assertSafeText(roomText);
    } else if (source.kind === 'file') {
      const existingFile = this.getFiles().get(source.id);
      if (typeof existingFile?.content === 'string') this.#assertSafeText(existingFile.content);
    }
  }

  collectWorkspaceSource(args, context) {
    const source = args.content_or_source.source;
    const workspace = this.projects.fileAccess(source, context);
    const pending = this.getFiles().collectWorkspaceFile(source, args.content_or_source.path, workspace, this.projects.protectedDirectories());
    return { source, workspace, pending };
  }

  // Recheck after the asynchronous read, in the same turn as the write transaction.
  verifyWorkspaceSource({ source, workspace }, workspaceFile, args, context) {
    if (this.projects.fileAccess(source, context).root !== workspace.root) {
      reject('workspace_changed', 'The execution directory grant changed while collecting the file', 409);
    }
    if (args.space?.kind === 'room' && workspaceFile?.bytes && workspaceFile.bytes.length <= 512 * 1024) {
      const probeLen = Math.min(workspaceFile.bytes.length, 4096);
      let looksBinary = false;
      for (let i = 0; i < probeLen; i++) {
        if (workspaceFile.bytes[i] === 0) { looksBinary = true; break; }
      }
      if (!looksBinary) this.#assertSafeText(workspaceFile.bytes.toString('utf8'));
    }
  }
}
