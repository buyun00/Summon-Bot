import { keyOf } from '../platform/contract.mjs';
import { operationRecords, executionRecords, settled } from './exec-records.mjs';

function recoverSession(runner, session, op, activeStatuses, nowIso) {
  const sessionIdNative = op?.native_session_id || session.native?.session_id || null;
  const canContinue = Boolean(op?.resumable && op?.origin_exec_input && sessionIdNative);
  const reason = op?.interrupted_by_restart
    ? '后台服务更新或重启中断了本次执行'
    : '后台执行进程在服务重启或异常退出时已终止';
  const errorText = canContinue
    ? `${reason}；已保留会话上下文，可直接用 summon_send_input(kind:"next") 接着完成。`
    : `${reason}；如需结果可重新发起。`;
  if (op && !settled(op.status)) {
    runner.store.save(operationRecords, {
      id: op.id,
      status: 'failed',
      pending: [],
      cooldown_until: null,
      waiting_reason: null,
      error: errorText,
      finished_at: nowIso,
    });
  }
  const callId = op?.id || session.latest_call_id;
  const facts = {
    status: 'failed',
    code: 'interrupted_by_restart',
    safe_to_disconnect: true,
    can_steer: false,
    can_continue: canContinue,
    input_revision: op?.input_revision ?? session.input_revision ?? 1,
    native: {
      protocol: op?.protocol || session.native?.protocol || 'stdin',
      pid: null,
      session_id: sessionIdNative,
    },
    error: errorText,
    position: keyOf('exec', callId || session.id, 'recovered:interrupted_by_restart'),
  };
  let delivered = false;
  if (callId && runner.onEvent) {
    try {
      runner.onEvent(session.id, callId, facts);
      delivered = true;
    } catch {}
  }
  const latestSession = runner.store.get(executionRecords, session.id);
  if (!delivered || (latestSession && activeStatuses.has(latestSession.status))) {
    runner.store.save(executionRecords, {
      id: session.id,
      status: 'failed',
      pending_input: [],
      live_progress: null,
      cooldown_until: null,
      waiting_reason: null,
      can_steer: false,
      can_continue: canContinue,
      safe_to_disconnect: true,
      native: facts.native,
      last_error: { code: 'interrupted_by_restart', message: errorText },
      updated_at: nowIso,
    });
  }
  if (session.group_work && callId) {
    try {
      runner.onWorkEvent?.(session.id, callId, ['status', 'failed'], {
        program: op?.program_label || session.engine || 'exec',
        cwd: op?.cwd || session.workspace?.path || runner.workspace,
        phase: 'execution',
        status: 'failed',
        text: errorText,
      });
    } catch {}
  }
}

export function recoverInterrupted(runner) {
  const activeStatuses = new Set(['opening', 'running', 'submitted', 'needs_input', 'awaiting_input', 'cooling_down']);
  const nowIso = new Date().toISOString();
  const recoveredSessions = new Set();
  const activeList = [...activeStatuses];
  const activeSessionRows = runner.store.db.prepare(`SELECT data FROM records INDEXED BY session_status WHERE kind='platform-sessions'
    AND json_extract(data,'$.status') IN (${activeList.map(() => '?').join(',')}) ORDER BY created_at,rowid`).all(...activeList);
  for (const row of activeSessionRows) {
    const session = JSON.parse(row.data);
    if (session.engine === 'pi' || !activeStatuses.has(session.status) || runner.running.has(session.id)) continue;
    recoveredSessions.add(session.id);
    const op = runner.operations(session.id).at(-1) || (session.latest_call_id ? runner.store.get(operationRecords, session.latest_call_id) : null);
    if (op?.status === 'stopped' || session.control?.stop_status === 'stopped') {
      runner.store.save(executionRecords, {
        id: session.id,
        status: 'stopped',
        live_progress: null,
        pending_input: [],
        cooldown_until: null,
        waiting_reason: null,
        can_steer: false,
        safe_to_disconnect: true,
        updated_at: nowIso,
      });
      continue;
    }
    recoverSession(runner, session, op, activeStatuses, nowIso);
  }
  for (const row of runner.activeOps.all()) {
    const op = JSON.parse(row.data);
    if (settled(op.status) || runner.running.has(op.session_id) || recoveredSessions.has(op.session_id)) continue;
    const savedOp = runner.store.save(operationRecords, {
      id: op.id,
      status: 'failed',
      pending: [],
      error: op.interrupted_by_restart ? '后台服务更新或重启中断了本次执行' : '后台执行进程在服务重启时已终止',
      finished_at: nowIso,
    });
    try { runner.onOperationSettled?.(savedOp); } catch {}
  }
}
