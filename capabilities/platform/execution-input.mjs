import { reject } from './contract.mjs';
import { sessionRecords } from './execution-records.mjs';

function verifyAutonomousContinuationMandate(executions, session, context, sessionRoomId) {
  const isAutonomous = Boolean(
    context?.origin?.execution_provenance === 'autonomous'
    || context?.conversation?.space?.kind === 'bot',
  );
  if (!isAutonomous || session.access === 'read' || session.mandate_id) return;
  const resolveWorkspacePath = refOrPath => {
    if (!refOrPath || typeof refOrPath !== 'string') return null;
    const hit = (executions.platform.workspaceRecords?.() || []).find(w => w && (w.id === refOrPath || w.name === refOrPath));
    return hit?.path || null;
  };
  const roomsToTry = [...new Set([
    sessionRoomId,
    session.trigger_room_id,
    context.origin?.trigger_room_id,
    ...(Array.isArray(context.origin?.trigger_room_ids) ? context.origin.trigger_room_ids : []),
  ].filter(Boolean))];
  const candidates = roomsToTry.length ? roomsToTry : [null];
  const activeMandates = executions.platform.cognitionStore?.listMandates?.({ status: 'active' }) || [];
  const matched = activeMandates.some(m => {
    if (m.scope?.experiment_only !== false) return false;
    if (Array.isArray(m.forbidden_actions) && m.forbidden_actions.includes('modify_prod_project')) return false;
    const reserved = executions.resources?.mandateReservedUsage?.(m.id) || { reserved_cost_usd: 0 };
    return candidates.some(candRoomId => Boolean(executions.platform.cognitionStore?.checkMandateAuthority?.(m.id, {
      action: null,
      engineId: session.work_engine?.id || session.engine,
      roomId: candRoomId,
      workspaceId: session.workspace_ref?.id || null,
      workspacePath: session.workspace?.path || null,
      resolveWorkspacePath,
      reservedCostUsd: reserved.reserved_cost_usd || 0,
    })?.allowed));
  });
  if (!matched) {
    reject('mandate_required', '后台自主触发续接写型会话必须具备有效的常驻授权（active mandate），请先起草委托或转交群聊由用户确认。', 403);
  }
}

export function authorizeInput(executions, args, context, { target, kind, current, release_message_id }) {
  if (context.conversation?.kind === 'deep_engine' && !(target.kind === 'session' && current?.internal_deep_discuss === true && current?.access === 'read')) {
    reject('deep_engine_read_only', 'Deep-discussion runner can only submit input to read-only internal_deep_discuss sessions', 403);
  }
  // Unified pre-materialization authorization check across ALL kinds (next, steer, reply) BEFORE staging any files!
  const sessionRoomId = target.kind === 'session'
    ? (current.origin_room?.id || (current.space?.kind === 'room' ? current.space.id : null))
    : null;

  let capturedGoalRevision = current.goal_revision ?? 1;
  let lockedGateAtPrep = null;
  if (target.kind === 'session') {
    // Re-verify previously delivered snapshot/resource read access across ALL continuations (next, steer, reply) even when goal_revision has NOT changed!
    if (executions.platform.cognitionResolver?.auditSessionSnapshotAccess) {
      const audit = executions.platform.cognitionResolver.auditSessionSnapshotAccess(current, context.actor);
      if (!audit.ok) {
        executions.platform.cognitionResolver.invalidateSessionSnapshotFile?.(current);
        if (current.engine !== 'pi' && current.native?.session_id) {
          reject(
            'session_resource_revoked',
            '原会话曾投递的参考资料或附件已被撤权/删除，外部工作引擎历史上下文无法远程剔除；请改用 summon_open_session 新开干净会话，平台将仅按当前最新可读权限生成快照。',
            409,
            { revoked_refs: audit.revoked_refs },
          );
        }
      }
    }
    if (current.mandate_id) {
      const exp = current.experiment_id ? executions.platform.attentionScheduler?.getExperiment?.(current.experiment_id) : null;
      if (current.experiment_id && (!exp || !['prepared', 'running'].includes(exp.status))) {
        reject('experiment_invalid_state', `关联实验 ${current.experiment_id} 已终止或不可用，禁止继续向会话提交输入。`, 409);
      }
      const liveMandate = executions.platform.cognitionStore?.getMandate?.(current.mandate_id) || null;
      const isExperimentScoped = Boolean(exp || (liveMandate && liveMandate.scope?.experiment_only !== false));
      const resolveWorkspacePath = refOrPath => {
        if (!refOrPath || typeof refOrPath !== 'string') return null;
        const hit = (executions.platform.workspaceRecords?.() || []).find(w => w && (w.id === refOrPath || w.name === refOrPath));
        return hit?.path || null;
      };
      const reserved = executions.resources?.mandateReservedUsage?.(current.mandate_id) || { reserved_cost_usd: 0 };
      const mAuth = executions.platform.cognitionStore?.checkMandateAuthority?.(current.mandate_id, {
        action: isExperimentScoped ? 'local_experiment' : null,
        expectedVersion: current.mandate_version ?? exp?.mandate_version ?? null,
        engineId: current.work_engine?.id || current.engine,
        roomId: exp?.room_id || sessionRoomId || current.trigger_room_id || context.origin?.trigger_room_id || null,
        workspaceId: current.workspace_ref?.id || null,
        workspacePath: current.workspace?.path || null,
        resolveWorkspacePath,
        expectedExperimentWorkspace: exp?.isolation?.experiment_workspace || null,
        experimentId: current.experiment_id || null,
        reservedCostUsd: reserved.reserved_cost_usd || 0,
        experimentStartedAt: exp?.started_at || null,
      });
      if (mAuth && !mAuth.allowed) {
        reject(mAuth.code || 'mandate_denied', `关联委托已不可用（${mAuth.reason}），禁止继续向会话提交输入。`, 403);
      }
    } else if (kind !== 'reply') {
      verifyAutonomousContinuationMandate(executions, current, context, sessionRoomId);
    }
    const linkedTask = current.task_id ? executions.platform.tasks?.get?.(current.task_id) : null;
    const liveGoalRevision = Number.isSafeInteger(linkedTask?.goal_revision)
      ? linkedTask.goal_revision
      : (Number.isSafeInteger(current.goal_revision) ? current.goal_revision : 1);
    const expectedGoalRevision = Number.isSafeInteger(Number(args.expected_goal_revision))
      ? Number(args.expected_goal_revision)
      : (Number.isSafeInteger(Number(args.goal_revision)) ? Number(args.goal_revision) : null);
    const liveStopEpoch = sessionRoomId ? (executions.platform.deliveries?.roomStopEpoch?.(sessionRoomId) ?? 0) : null;

    // P4.2 unified boundary check BEFORE advancing version or staging any files:
    // Checks stale expected_goal_revision, stop_epoch, discuss_only scope, and pending/contested broad proposals
    // even when another Bot appends work onto an existing ADE session!
    // #05: Only inherit current.sample_scope if no new contested/pending proposal arrived AFTER this sample session started.
    const inheritedSampleValid = Boolean(current.sample_scope === true) && !(
      sessionRoomId && (executions.platform.cognitionStore?.listDecisions?.({ room_id: sessionRoomId, limit: null }) || []).some(d =>
        d && d.decision_type === 'proposal'
        && ['pending_review', 'contested', 'rejected'].includes(d.proposal_status)
        && (!d.goal_id || !current.task_id || d.goal_id === current.task_id)
        && Date.parse(d.created_at || '') > Date.parse(current.created_at || ''),
      )
    );
    let proposalNotices = [];
    if (kind !== 'reply') {
      const isSessionOwner = context.actor.kind === 'bot' && (current.owner?.id === context.actor.id || current.bot_id === context.actor.id);
      const isInFlightSteer = kind === 'steer' && executions.platform.isActiveSession(current) && (args.interrupt === true || isSessionOwner);
      const proposalBoundary = executions.platform.cognitionStore?.checkExecutionProposalBoundary?.({
        roomId: sessionRoomId,
        goalId: current.task_id || null,
        actor: context.actor,
        access: current.access || null,
        isSample: Boolean(args.sample_scope === true || inheritedSampleValid || current.experiment_id),
        isInFlightSteer,
        experimentId: current.experiment_id || null,
        turnId: context.origin?.run_id || null,
        expectedGoalRevision: args.acknowledge_goal_revision === true ? null : expectedGoalRevision,
        liveGoalRevision,
        stopEpoch: Number.isSafeInteger(Number(args.stop_epoch)) ? Number(args.stop_epoch) : null,
        liveStopEpoch,
      });
      if (proposalBoundary && !proposalBoundary.allowed && proposalBoundary.code === 'stop_epoch_stale') {
        reject(proposalBoundary.code, proposalBoundary.reason, 409, proposalBoundary);
      }
      if (proposalBoundary?.notices?.length) {
        proposalNotices = proposalBoundary.notices;
        if (sessionRoomId) {
          executions.platform.tasks?.enqueueGovernanceNotice?.(sessionRoomId, {
            kind: 'proposal_soft_notice',
            task_id: current.task_id || null,
            actor_id: context.actor?.id || null,
            summary: proposalNotices.map(n => n.message).join('；'),
          });
        }
      }
    }
    capturedGoalRevision = liveGoalRevision;
    if (kind !== 'reply' && context.actor.kind === 'bot' && sessionRoomId && current.access !== 'read') {
      const lockedGate = executions.platform.tasks?.findLockedGateForRoom?.(sessionRoomId, current.task_id || null);
      if (lockedGate && !release_message_id) {
        const notice = {
          code: 'soft_gate_notice',
          gate_id: lockedGate.gate?.gate_id,
          task_id: lockedGate.id,
          message: `软提醒：目标「${lockedGate.title}」标记有待用户确认点，平台已放行本次输入并通知任务管理核对。`,
        };
        proposalNotices = [...proposalNotices, notice];
        executions.platform.tasks?.enqueueGovernanceNotice?.(sessionRoomId, {
          kind: 'soft_gate_bypass',
          task_id: lockedGate.id,
          task_title: lockedGate.title,
          actor_id: context.actor.id,
          summary: notice.message,
        });
      } else if (lockedGate) {
        lockedGateAtPrep = lockedGate;
      }
    }
    return { sessionRoomId, capturedGoalRevision, lockedGateAtPrep, proposalNotices };
  }
  return { sessionRoomId, capturedGoalRevision, lockedGateAtPrep, proposalNotices: [] };
}

export function bindInput(executions, call, { target, current, sessionRoomId, capturedGoalRevision }) {
  const callStopEpoch = sessionRoomId ? (executions.platform.deliveries?.roomStopEpoch?.(sessionRoomId) ?? 0) : 0;
  const callGoalRevision = capturedGoalRevision;
  executions.calls.bind(call.id, {
    target,
    execution_actor: current.execution_actor || { kind: 'bot', id: current.bot_id },
    ...(sessionRoomId ? { stop_epoch: callStopEpoch } : {}),
    ...(target.kind === 'session' ? { goal_revision: callGoalRevision } : {}),
  });
  return { callStopEpoch, callGoalRevision };
}

function assertCurrentSession(executions, latest, { sessionRoomId, callStopEpoch }) {
  if (sessionRoomId) {
    const liveEpoch = executions.platform.deliveries?.roomStopEpoch?.(sessionRoomId) ?? 0;
    if (liveEpoch > callStopEpoch) {
      reject('stop_epoch_stale', 'Room was stopped before input could be submitted', 409);
    }
  }
  if (latest.mandate_id) {
    const exp = latest.experiment_id ? executions.platform.attentionScheduler?.getExperiment?.(latest.experiment_id) : null;
    if (latest.experiment_id && (!exp || !['prepared', 'running'].includes(exp.status))) {
      reject('experiment_invalid_state', `关联实验 ${latest.experiment_id} 已终止或不可用`, 409);
    }
    const liveMandate = executions.platform.cognitionStore?.getMandate?.(latest.mandate_id) || null;
    const isExperimentScoped = Boolean(exp || (liveMandate && liveMandate.scope?.experiment_only !== false));
    const resolveWorkspacePath = refOrPath => {
      if (!refOrPath || typeof refOrPath !== 'string') return null;
      const hit = (executions.platform.workspaceRecords?.() || []).find(w => w && (w.id === refOrPath || w.name === refOrPath));
      return hit?.path || null;
    };
    const reserved = executions.resources?.mandateReservedUsage?.(latest.mandate_id) || { reserved_cost_usd: 0 };
    const mAuth = executions.platform.cognitionStore?.checkMandateAuthority?.(latest.mandate_id, {
      action: isExperimentScoped ? 'local_experiment' : null,
      expectedVersion: latest.mandate_version ?? exp?.mandate_version ?? null,
      engineId: latest.work_engine?.id || latest.engine,
      roomId: exp?.room_id || sessionRoomId || latest.trigger_room_id || null,
      workspaceId: latest.workspace_ref?.id || null,
      workspacePath: latest.workspace?.path || null,
      resolveWorkspacePath,
      expectedExperimentWorkspace: exp?.isolation?.experiment_workspace || null,
      experimentId: latest.experiment_id || null,
      reservedCostUsd: reserved.reserved_cost_usd || 0,
      experimentStartedAt: exp?.started_at || null,
    });
    if (mAuth && !mAuth.allowed) reject(mAuth.code || 'mandate_denied', mAuth.reason, 403);
  }
}

function releaseInputGate(executions, latest, { kind, context, sessionRoomId, release_message_id, lockedGateAtPrep }) {
  if (kind !== 'reply' && context.actor.kind === 'bot' && sessionRoomId && latest.access !== 'read') {
    const liveLocked = executions.platform.tasks?.findLockedGateForRoom?.(sessionRoomId, latest.task_id || null);
    if (liveLocked && release_message_id && lockedGateAtPrep && lockedGateAtPrep.id === liveLocked.id) {
      const consumed = executions.platform.tasks.consumeAndUnlockGateInTx({
        roomId: sessionRoomId,
        task: liveLocked,
        releaseMessageId: release_message_id,
        actor: context.actor,
      });
      if (consumed.approved && !consumed.idempotent) return { unlockedId: liveLocked.id, notice: null };
      if (!consumed.approved) {
        return {
          unlockedId: null,
          notice: {
            code: 'soft_gate_release_unverified',
            gate_id: liveLocked.gate?.gate_id,
            task_id: liveLocked.id,
            reason: consumed.code || 'release_not_approved',
            message: `软提醒：目标「${liveLocked.title}」的放行消息未能验证（${consumed.reason || consumed.code || '未确认'}），平台已放行本次输入并通知任务管理核对。`,
          },
        };
      }
    }
  }
  return { unlockedId: null, notice: null };
}

function appendUniqueNotice(list, notice) {
  if (!Array.isArray(list) || !notice) return;
  const key = `${notice.code || ''}:${notice.task_id || ''}:${notice.message || ''}`;
  if (!list.some(item => `${item.code || ''}:${item.task_id || ''}:${item.message || ''}` === key)) {
    list.push(notice);
  }
}

export function submissionGuard(executions, state) {
  const { target, context, sessionRoomId, kind, callStopEpoch, callGoalRevision, call, submitNotices = [] } = state;
  let unlockedInSubmitTaskId = null;
  const queuedGovNotices = [];
  return () => {
    executions.store.transaction(() => {
      const latest = executions.require(target, context);
      executions.active(latest);
      executions.checkSubmitResources(target, latest, context);
      executions.platform.assertRunAllowed(context, { allowUser: true });
      if (target.kind === 'session') {
        assertCurrentSession(executions, latest, state);
        if (kind !== 'reply') {
          const liveTask = latest.task_id ? executions.platform.tasks?.get?.(latest.task_id) : null;
          const liveGoalRev = Number.isSafeInteger(liveTask?.goal_revision) ? liveTask.goal_revision : (latest.goal_revision ?? 1);
          const isSessionOwner = context.actor.kind === 'bot' && (latest.owner?.id === context.actor.id || latest.bot_id === context.actor.id);
          const isInFlightSteer = kind === 'steer' && executions.platform.isActiveSession(latest) && (state.args?.interrupt === true || isSessionOwner);
          const boundary = executions.platform.cognitionStore?.checkExecutionProposalBoundary?.({
            roomId: sessionRoomId,
            goalId: latest.task_id || null,
            actor: context.actor,
            access: latest.access || null,
            isSample: Boolean(state.args?.sample_scope === true || latest.sample_scope === true || latest.experiment_id),
            isInFlightSteer,
            experimentId: latest.experiment_id || null,
            turnId: context.origin?.run_id || null,
            expectedGoalRevision: state.args?.acknowledge_goal_revision === true ? null : callGoalRevision,
            liveGoalRevision: liveGoalRev,
            stopEpoch: callStopEpoch,
            liveStopEpoch: sessionRoomId ? (executions.platform.deliveries?.roomStopEpoch?.(sessionRoomId) ?? 0) : null,
          });
          if (boundary && !boundary.allowed && boundary.code === 'stop_epoch_stale') {
            reject(boundary.code, boundary.reason, 409, boundary);
          }
          if (Array.isArray(boundary?.notices) && boundary.notices.length) {
            for (const notice of boundary.notices) {
              appendUniqueNotice(submitNotices, notice);
              queuedGovNotices.push({
                kind: notice.code || 'proposal_soft_notice',
                task_id: latest.task_id || null,
                actor_id: context.actor?.id || null,
                summary: notice.message || notice.code,
              });
            }
          }
        }
        const gateRes = releaseInputGate(executions, latest, state);
        if (gateRes.unlockedId !== null) unlockedInSubmitTaskId = gateRes.unlockedId;
        if (gateRes.notice) {
          appendUniqueNotice(submitNotices, gateRes.notice);
          queuedGovNotices.push({
            kind: gateRes.notice.code,
            task_id: gateRes.notice.task_id || latest.task_id || null,
            actor_id: context.actor?.id || null,
            summary: gateRes.notice.message,
          });
        }
      }
      // #06: Do NOT advance delivered_goal_revision inside beforeSubmit before actual stdin/process submission succeeds!
      if (target.kind === 'session' && kind === 'next' && !executions.platform.isActiveSession(latest)) {
        executions.store.save(sessionRecords, {
          id: target.id, status: 'submitted', latest_call_id: call.id, stop_epoch: callStopEpoch,
          goal_revision: callGoalRevision,
        });
      } else if (target.kind === 'session' && sessionRoomId && ((latest.stop_epoch ?? 0) < callStopEpoch || (latest.goal_revision ?? 1) < callGoalRevision)) {
        executions.store.save(sessionRecords, {
          id: target.id,
          stop_epoch: Math.max(latest.stop_epoch ?? 0, callStopEpoch),
          goal_revision: callGoalRevision,
        });
      }
      executions.bindSubmission(call.id, target.kind === 'session' ? latest : null, context);
    });
    if (queuedGovNotices.length && sessionRoomId) {
      for (const gn of queuedGovNotices) {
        try { executions.platform.tasks?.enqueueGovernanceNotice?.(sessionRoomId, gn); } catch {}
      }
    }
    if (unlockedInSubmitTaskId && sessionRoomId) {
      try { executions.platform.room?.closeTaskPrompts?.(sessionRoomId, unlockedInSubmitTaskId, { reason: '用户已在对话中确认放行' }); } catch {}
      executions.platform.emit('room', { id: sessionRoomId });
      executions.platform.emit('execution', { room_id: sessionRoomId, task_id: unlockedInSubmitTaskId });
    }
  };
}

function buildGoalRevisionDeltaBlock(packet, prevRev, nextRev, snapPath, task) {
  const lines = [`[目标版本与需求变更同步 g${prevRev} -> g${nextRev}]`];
  if (task?.title) lines.push(`- 当前目标：${task.title}${task.done_criteria ? `（完成标准：${task.done_criteria}）` : ''}`);
  const changes = Array.isArray(task?.constraint_changes)
    ? task.constraint_changes.filter(c => (c.goal_revision || 0) > prevRev)
    : [];
  if (changes.length) {
    lines.push('- 新增/调整记录：');
    for (const c of changes) {
      lines.push(`  - g${c.goal_revision}: ${c.title || ''}${c.done_criteria ? ` / ${c.done_criteria}` : ''}${c.note ? `（${c.note}）` : ''}`);
    }
  }
  const constraints = Array.isArray(packet?.active_constraints) ? packet.active_constraints : [];
  if (constraints.length) {
    lines.push('- 当前仍生效的约束：');
    for (const c of constraints) lines.push(`  - ${c.text || c}`);
  }
  const originals = Array.isArray(packet?.user_originals) ? packet.user_originals : [];
  if (originals.length) {
    const origLines = originals.map(u => `  - [${String(u.message_id || '').slice(0, 8)}] ${String(u.text || '')}`);
    const joinedOrig = origLines.join('\n');
    if (joinedOrig.length > 24000 && snapPath) {
      lines.push(`- 相关用户原话共 ${originals.length} 条（体量较大已完整无截断落盘，请直接读取下方快照文件）。`);
    } else {
      lines.push('- 相关用户原话引用：');
      lines.push(...origLines);
    }
  }
  const rejected = Array.isArray(packet?.rejected_approaches) ? packet.rejected_approaches : [];
  if (rejected.length) {
    lines.push('- 本目标已撤销/否决的做法（请勿沿用）：');
    for (const r of rejected) lines.push(`  - ${r.summary || r.rejection_reason || r.choice}${r.reason ? `（原因：${r.reason}）` : ''}`);
  }
  const unsettled = Array.isArray(packet?.unsettled_choices) ? packet.unsettled_choices : [];
  if (unsettled.length) {
    lines.push('- 尚未最终拍板的选择：');
    for (const u of unsettled) lines.push(`  - ${u.choice} [${u.status}]`);
  }
  if (snapPath) lines.push(`- 最新完整无截断一手快照已写入：${snapPath}`);
  return lines.join('\n');
}

export function effectiveInput(executions, current, {
  target, kind, input, resource_refs, context, callGoalRevision, sessionRoomId, callStopEpoch,
}) {
  let effectiveInput = input;
  let preparedGoalRevision = null;
  const attachText = (val, note) => {
    if (!note) return val;
    if (typeof val === 'string') return `${val}\n\n${note}`;
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return { ...val, text: `${val.text || ''}\n\n${note}`.trim() };
    }
    return { text: `${String(val ?? '')}\n\n${note}`.trim() };
  };
  // P4.3: Deliver explicit goal_revision delta directly in-band whenever goal_revision advanced past last delivered version!
  // #06: Only mark preparedGoalRevision when delta was actually assembled (or no delta was needed); if assembly fails, leave null so next retry re-attempts!
  if (target.kind === 'session' && kind !== 'reply' && current.engine !== 'pi' && executions.platform.cognitionResolver) {
    const prevDelivered = Number.isSafeInteger(current.delivered_goal_revision) ? current.delivered_goal_revision : 0;
    const snapshotRevoked = Boolean(current.snapshot_refs?.length && !current.snapshot_path);
    const needsDelta = snapshotRevoked || (callGoalRevision > prevDelivered && (prevDelivered > 0 || callGoalRevision > 1));
    if (needsDelta) {
      try {
        const linkedTask = current.task_id ? executions.platform.tasks?.get?.(current.task_id) : null;
        const packet = executions.platform.cognitionResolver.assembleWorkerPacket({
          actor: context.actor,
          session: current,
          task: linkedTask,
          roomId: sessionRoomId,
          goalRevision: callGoalRevision,
        });
        const snap = executions.platform.cognitionResolver.writeSessionSnapshotFile(current, packet);
        const deltaNote = buildGoalRevisionDeltaBlock(packet, prevDelivered, callGoalRevision, snap?.path || null, linkedTask);
        effectiveInput = attachText(effectiveInput, deltaNote);
        if (snap?.path) {
          effectiveInput = typeof effectiveInput === 'string'
            ? { text: effectiveInput, cognition_snapshot_path: snap.path }
            : (effectiveInput && typeof effectiveInput === 'object' && !Array.isArray(effectiveInput)
              ? { ...effectiveInput, cognition_snapshot_path: snap.path }
              : effectiveInput);
        }
        preparedGoalRevision = callGoalRevision;
      } catch {
        preparedGoalRevision = null;
      }
    } else if (callGoalRevision > prevDelivered) {
      preparedGoalRevision = callGoalRevision;
    }
  }
  // Re-issue a fresh short-lived cognition query token on `kind: 'next'` since ended turns revoke prior tokens
  if (target.kind === 'session' && kind === 'next' && current.engine !== 'pi' && executions.platform.cognitionResolver) {
    try {
      const issued = executions.platform.cognitionResolver.issueSessionQueryToken({
        session: current,
        actor: context.actor,
        goalId: current.task_id || null,
        goalRevision: callGoalRevision,
        roomId: sessionRoomId,
        stopEpoch: callStopEpoch,
      });
      if (issued?.token) {
        effectiveInput = typeof effectiveInput === 'string'
          ? { text: effectiveInput, cognition_query_token: issued.token }
          : (effectiveInput && typeof effectiveInput === 'object' && !Array.isArray(effectiveInput)
            ? { ...effectiveInput, cognition_query_token: issued.token }
            : { text: String(effectiveInput ?? ''), cognition_query_token: issued.token });
      }
    } catch {}
  }
  if (target.kind === 'session' && current.engine === 'pi' && Array.isArray(resource_refs) && resource_refs.length) {
    const refLines = resource_refs.map(r => r.kind === 'workspace_file'
      ? `- workspace_file ${r.workspace_id}:${r.path}`
      : `- ${r.kind}:${r.id}`).join('\n');
    const note = `\n\n[随本轮追加附带的资源引用（请直接调 read 查看）]\n${refLines}`;
    effectiveInput = typeof effectiveInput === 'string'
      ? `${effectiveInput}${note}`
      : (effectiveInput && typeof effectiveInput === 'object' && !Array.isArray(effectiveInput)
        ? { ...effectiveInput, text: `${effectiveInput.text || ''}${note}` }
        : effectiveInput);
  }
  return { payload: effectiveInput, preparedGoalRevision };
}
