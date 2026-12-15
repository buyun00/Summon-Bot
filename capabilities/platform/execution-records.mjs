import { modelError } from '../../bot/src/agent/connections.mjs';

export const sessionRecords = 'platform-sessions';
export const conversationRecords = 'platform-conversations';
export const terminal = new Set(['completed', 'failed', 'stopped', 'unknown', 'unsupported', 'idle', 'cancelled', 'not_submitted']);
export const settledStop = (status, safe) => status === 'idle' || ['completed', 'failed', 'stopped', 'not_submitted'].includes(status) && safe === true;

const inactiveSessions = new Set(['completed', 'failed', 'stopped', 'unsupported', 'cancelled', 'not_submitted', 'idle']);
const activeSessionWhere = `kind='platform-sessions' AND COALESCE(json_extract(data,'$.status'),'') NOT IN (${[...inactiveSessions].map(s => `'${s}'`).join(',')})
  AND NOT (json_extract(data,'$.status') IS 'unknown' AND json_extract(data,'$.safe_to_disconnect') IS 1)`;

export function indexActiveSessions(db) {
  db.exec(`CREATE INDEX IF NOT EXISTS platform_active_sessions ON records(created_at) WHERE ${activeSessionWhere}`);
}

export function activeSessionRecords(db) {
  return db.prepare(`SELECT data FROM records INDEXED BY platform_active_sessions WHERE ${activeSessionWhere} ORDER BY created_at,rowid`).all().map(row => JSON.parse(row.data));
}

export function isActiveSession(session) {
  return !inactiveSessions.has(session.status) && (session.status !== 'unknown' || session.safe_to_disconnect !== true);
}

export function deduplicateSessionOutput(output, outputPage) {
  if (output === undefined) return undefined;
  const pageText = typeof outputPage?.text === 'string' ? outputPage.text : null;
  if (pageText === null) return output;
  if (typeof output === 'string') return output;
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const outText = typeof output.text === 'string' ? output.text : null;
    const textCovered = outText !== null && (
      outText === pageText
      || (outText.length > 0 && pageText.includes(outText))
    );
    if (!textCovered) return output;
    const rest = { ...output };
    delete rest.text;
    if (typeof rest.stderr === 'string' && (rest.stderr === '' || rest.stderr === pageText || (pageText.length > 0 && pageText.includes(rest.stderr)))) {
      delete rest.stderr;
    }
    return Object.keys(rest).length ? rest : undefined;
  }
  return output;
}

export function compactPendingInput(pending) {
  if (!Array.isArray(pending) || !pending.length) return [];
  return pending.map(item => ({
    id: item.id,
    kind: item.kind || 'question',
    plain_text: item.plain_text,
    question: item.question ?? item.text ?? item.prompt ?? '',
    ...(Array.isArray(item.choices) && item.choices.length
      ? { choices: item.choices.map(c => ({ id: c.id, label: c.label ?? c.id })) }
      : {}),
  }));
}

export function extractSessionError(facts, status) {
  const failed = ['failed', 'unknown', 'unsupported'].includes(status);
  const exitCode = Number.isInteger(facts.exit_code) ? facts.exit_code
    : Number.isInteger(facts.native?.exit_code) ? facts.native.exit_code
    : Number.isInteger(facts.output?.exit_code) ? facts.output.exit_code : null;
  const rawMsg = facts.error
    || (typeof facts.output?.error === 'string' ? facts.output.error : null)
    || (failed && typeof facts.output?.stderr === 'string' ? facts.output.stderr : null)
    || (failed && typeof facts.output?.text === 'string' ? facts.output.text : null)
    || (failed && typeof facts.output === 'string' ? facts.output : null);
  const code = facts.code || (typeof facts.output?.code === 'string' ? facts.output.code : null);
  if (!failed && !rawMsg && !code) return null;
  const message = rawMsg ? modelError(rawMsg).slice(0, 2000) : (exitCode != null ? `退出码 ${exitCode}` : code || `执行状态：${status}`);
  return {
    code: code || (exitCode != null ? `exit_${exitCode}` : status === 'unknown' ? 'execution_unknown' : 'execution_failed'),
    message,
    ...(exitCode != null ? { exit_code: exitCode } : {}),
  };
}

export function slimStopControl(control) {
  if (!control || typeof control !== 'object') return control;
  return {
    state: control.state,
    control_version: control.control_version,
    ...(control.stop_id ? { stop_id: control.stop_id } : {}),
    ...(control.stop_status ? { stop_status: control.stop_status } : {}),
    ...(control.requested_by ? { requested_by: control.requested_by } : {}),
    ...(control.scope ? { scope: control.scope } : {}),
    ...(control.interrupted_at ? { interrupted_at: control.interrupted_at } : {}),
  };
}
