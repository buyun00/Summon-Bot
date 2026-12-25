import { redactText } from '../shared/redaction.mjs';
import { cleanDisplayText } from './task-display.mjs';
import { sessionRecords } from './executions.mjs';
import { LIVE_SESSION_STATUSES, taskRecords } from './task-records.mjs';

export function notifyTaskState(platform, roomId, taskId) {
  platform.emit('room', { id: roomId });
  platform.emit('execution', { room_id: roomId, ...(taskId ? { task_id: taskId } : {}) });
}

function redactSensitiveCli(value) {
  return value
    .replace(/(\s-i\s+)(?:"[^"]+"|'[^']+'|\S+)/g, '$1<redacted-key>')
    .replace(/(?:[A-Za-z]:)?(?:[\\/][^\s"'`<>|\\/]+)+\.(?:pem|rsa|ppk|key|p12|pfx)\b/gi, '<redacted-key>')
    .replace(/\b[A-Za-z0-9._-]+@\d{1,3}(?:\.\d{1,3}){3}\b/g, '<redacted-host>')
    .replace(/\b(Authorization\s*:\s*Bearer\s+)\S+/gi, '$1<redacted>')
    .replace(/(--?(?:token|password|passwd|secret|api[-_]?key)(?:=|\s+))(?:"[^"]+"|'[^']+'|\S+)/gi, '$1<redacted>');
}

function cleanErrorSummary(value, maxLen = 80) {
  if (typeof value !== 'string') return '';
  let text = value;
  if (text.includes('#< CLIXML') || text.includes('<Objs ')) {
    const errParts = [...text.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)]
      .map(m => m[1].replace(/_x000D__x000A_/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim())
      .filter(Boolean);
    text = errParts.length
      ? errParts.join(' ')
      : text.replace(/#< CLIXML[\s\S]*/g, '').replace(/<[^>]+>/g, ' ');
  }
  const firstLine = text.split(/\r?\n/).map(line => line.trim()).find(Boolean) || text;
  const safeLine = redactSensitiveCli(redactText(firstLine));
  return cleanDisplayText(safeLine, maxLen) || '命令执行异常';
}

export function sessionTask(manager, session, explicitTaskId) {
  const { platform } = manager;
  if (!session?.id) return null;
  const roomId = session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null);
  if (!roomId) return null;
  const room = platform.store.get('rooms', roomId);
  if (!room || room.mode !== 'group') return null;

  let task = explicitTaskId ? manager.get(explicitTaskId) : null;
  if (task && task.room_id !== roomId) task = null;

  if (!task) {
    const activeTasks = manager.rawForRoom(roomId).filter(t => t.status === 'active');
    if (session.origin_message_id) {
      task = activeTasks.find(t => t.origin_message_id === session.origin_message_id) || null;
    }
    if (!task && session.owner?.kind === 'bot') {
      const owned = activeTasks.filter(t => t.owner_bot_id === session.owner.id);
      if (owned.length === 1) task = owned[0];
    }
    if (!task && session.owner?.kind === 'bot') {
      const byStep = activeTasks.filter(t => (t.steps || []).some(s => s.owner === session.owner.id && !['done', 'skipped'].includes(s.status)));
      if (byStep.length === 1) task = byStep[0];
    }
    if (!task && activeTasks.length === 1) {
      task = activeTasks[0];
    }
  }

  if (!task) return null;
  return { roomId, task };
}

export function matchMessageTask(manager, roomId, botId, explicitTaskId, originMessageId, mentions) {
  if (!roomId) return null;
  if (explicitTaskId) {
    const direct = manager.get(explicitTaskId);
    if (direct && direct.room_id === roomId) return direct.id;
  }
  const byLatest = (a, b) => (Date.parse(b.updated_at || b.created_at || 0) || 0) - (Date.parse(a.updated_at || a.created_at || 0) || 0);
  const pool = manager.rawForRoom(roomId).filter(t => ['active', 'waiting'].includes(t.status)).sort(byLatest);
  const mentionSet = new Set((Array.isArray(mentions) ? mentions : []).filter(Boolean));

  if (originMessageId) {
    const byOrigin = pool.find(t => t.origin_message_id === originMessageId);
    if (byOrigin) return byOrigin.id;
  }
  if (botId) {
    const owned = pool.filter(t => t.owner_bot_id === botId);
    if (owned.length === 1) return owned[0].id;
  }
  if (pool.length === 1) return pool[0].id;
  if (pool.length > 1) {
    if (mentionSet.size) {
      const byMentionOwner = pool.find(t => mentionSet.has(t.owner_bot_id));
      if (byMentionOwner) return byMentionOwner.id;
      const byMentionStep = pool.find(t => (t.steps || []).some(s => mentionSet.has(s.owner?.id || s.owner) && !['done', 'skipped'].includes(s.status)));
      if (byMentionStep) return byMentionStep.id;
    }
    if (botId) {
      const byStepOwner = pool.find(t => (t.steps || []).some(s => (s.owner?.id || s.owner) === botId && !['done', 'skipped'].includes(s.status)));
      if (byStepOwner) return byStepOwner.id;
      const byOwnerLatest = pool.find(t => t.owner_bot_id === botId);
      if (byOwnerLatest) return byOwnerLatest.id;
    }
  }
  return null;
}

export function sessionChange(manager, task, sessionId, status, meta) {
  const { platform } = manager;
  const nowIso = new Date().toISOString();
  const patch = {
    id: task.id,
    last_progress_at: nowIso,
    updated_at: nowIso,
  };

  if (status === 'running') {
    if (task.status === 'active') {
      patch.audit_count = 0;
      patch.last_audit_at = null;
      patch.stalled = false;
      patch.stall_reason = null;
    }
    const unresolvedAlerts = Array.isArray(task.active_alerts) && task.active_alerts.length
      ? task.active_alerts.filter(a => a && !a.resolved)
      : (task.alert && !task.alert.resolved ? [task.alert] : []);
    if (unresolvedAlerts.length) {
      const remaining = [];
      let lastResolved = null;
      for (const a of unresolvedAlerts) {
        if (a.kind === 'stall' && a.source === 'watchdog_silence' && a.target_session_id === sessionId) {
          lastResolved = { ...a, resolved: true, resolved_at: nowIso };
          if (a.open_question_id) {
            try { platform.cognitionStore?.resolveOpenQuestion?.(a.open_question_id, { reason: 'session_resumed' }); } catch {}
          }
        } else {
          remaining.push(a);
        }
      }
      if (lastResolved) {
        patch.active_alerts = remaining;
        patch.alert = remaining.at(-1) || lastResolved;
      }
    }
  } else if (status === 'completed' || status === 'failed' || status === 'stopped') {
    const finishedSession = platform.store.get(sessionRecords, sessionId);
    const isEphemeralReadOnlyExec = Boolean(finishedSession && finishedSession.engine === 'exec' && finishedSession.access === 'read');
    const siblingSessions = (task.session_ids || [])
      .filter(id => id !== sessionId)
      .map(id => platform.store.get(sessionRecords, id))
      .filter(Boolean);
    if (status === 'failed' && meta.error && !isEphemeralReadOnlyExec) {
      patch.milestones = manager.appendMilestone(task, `会话异常结束：${cleanErrorSummary(meta.error, 80)}`, 'alert');
    }
    const unresolvedAlerts = Array.isArray(task.active_alerts) && task.active_alerts.length
      ? task.active_alerts.filter(a => a && !a.resolved)
      : (task.alert && !task.alert.resolved ? [task.alert] : []);
    if (unresolvedAlerts.length) {
      const anySiblingLive = siblingSessions.some(s => LIVE_SESSION_STATUSES.has(s.status));
      const remaining = [];
      let lastResolved = null;
      for (const a of unresolvedAlerts) {
        const alertMatchesSession = a.target_session_id
          ? a.target_session_id === sessionId
          : !anySiblingLive;
        if (alertMatchesSession) {
          lastResolved = { ...a, resolved: true, resolved_at: nowIso };
          if (a.open_question_id) {
            try { platform.cognitionStore?.resolveOpenQuestion?.(a.open_question_id, { reason: `session_${status}` }); } catch {}
          }
        } else {
          remaining.push(a);
        }
      }
      if (lastResolved) {
        patch.active_alerts = remaining;
        patch.alert = remaining.at(-1) || lastResolved;
      }
    }
  }

  return patch;
}

export function recordUserReply(manager, roomId, roomTasks, { taskId, isPromptResponse, messageId, nowIso }) {
  const { platform } = manager;
  const explicitTarget = taskId ? manager.get(taskId) : null;
  const lockedTasks = roomTasks.filter(t => t.gate?.locked);
  let changed = false;
  for (const task of roomTasks) {
    if (task.status === 'completed' || task.status === 'cancelled') {
      if (!task.panel_hidden_at) {
        manager.hideFromPanel(roomId, task.id, nowIso);
        changed = true;
      }
      continue;
    }
    if (task.gate?.locked) {
      const matchesGate = explicitTarget
        ? task.id === explicitTarget.id
        : (!isPromptResponse && lockedTasks.length === 1);
      if (matchesGate) {
        platform.store.save(taskRecords, {
          id: task.id,
          audit_count: 0,
          last_audit_at: null,
          stalled: false,
          stall_reason: null,
          last_user_reply_at: nowIso,
          ...(messageId ? { last_user_reply_message_id: messageId } : {}),
          last_progress_at: nowIso,
          updated_at: nowIso,
        });
        changed = true;
      }
    } else if (task.stalled || (explicitTarget && task.id === explicitTarget.id && task.alert && !task.alert.resolved)) {
      if (task.alert && !task.alert.resolved && task.alert.open_question_id) {
        try { platform.cognitionStore?.resolveOpenQuestion?.(task.alert.open_question_id, { reason: 'user_reply_cleared_alert' }); } catch {}
      }
      platform.store.save(taskRecords, {
        id: task.id,
        audit_count: 0,
        last_audit_at: null,
        stalled: false,
        stall_reason: null,
        ...(task.alert && !task.alert.resolved ? { alert: { ...task.alert, resolved: true, resolved_at: nowIso } } : {}),
        last_progress_at: nowIso,
        updated_at: nowIso,
      });
      changed = true;
    }
  }
  return changed;
}

export function recordRoomActivity(manager, roomId, kind, taskId) {
  const { platform } = manager;
  const nowIso = new Date().toISOString();
  const targets = taskId
    ? [manager.get(taskId)].filter(t => t && t.room_id === roomId && t.status === 'active')
    : manager.rawForRoom(roomId).filter(t => t.status === 'active');
  for (const task of targets) {
    const patch = { id: task.id, last_progress_at: nowIso };
    if (kind === 'session') {
      patch.audit_count = 0;
      patch.last_audit_at = null;
      patch.stalled = false;
      patch.stall_reason = null;
    }
    platform.store.save(taskRecords, patch);
  }
}
