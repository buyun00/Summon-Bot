import { isAcceleratedSpeed, normalizeSpeed } from '../models/inference-speed.mjs';

export const speedSettingRecords = 'inference-speed-settings';
export const speedAdviceRecords = 'inference-speed-advice';
export const speedTankStateRecords = 'inference-speed-tank-state';

export const LIVE_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input']);

export function windowKeyOf(w) {
  const limitId = w?.limit_id ?? w?.limitId ?? 'default';
  const durationMinutes = w?.duration_minutes ?? w?.durationMinutes ?? 0;
  return `${limitId || 'default'}:${durationMinutes || 0}`;
}

export function cleanText(value, maxLen = 400) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function speedSettingId({ roomId, scopeKind = 'room_chat', taskId = null, sessionId = null, engineId = null }) {
  if (scopeKind === 'task_engine') {
    const anchor = taskId || sessionId || 'task';
    return `speed:task_engine:${roomId}:${anchor}:${engineId || 'codex'}`;
  }
  if (scopeKind === 'room_engine') {
    return `speed:room_engine:${roomId}:${engineId || 'codex'}`;
  }
  return `speed:room_chat:${roomId}`;
}

export function summarizeResetCredits(resetCredits) {
  if (!resetCredits || resetCredits.status !== 'known') {
    return { status: 'unknown', availableCount: null, credits: [], detailsComplete: false, checkedAt: null };
  }
  const credits = Array.isArray(resetCredits.credits) ? resetCredits.credits : [];
  return {
    status: 'known',
    availableCount: Number.isFinite(Number(resetCredits.availableCount)) ? Number(resetCredits.availableCount) : null,
    credits,
    detailsComplete: Boolean(resetCredits.detailsComplete),
    checkedAt: resetCredits.checkedAt || null,
  };
}

export function effectiveReportedWire(protocol, sentWireValue, reportedWireValue, inheritedWireValue = null) {
  const raw = typeof reportedWireValue === 'string' ? reportedWireValue.trim().toLowerCase() : '';
  const sent = typeof sentWireValue === 'string' ? sentWireValue.trim().toLowerCase() : '';
  const inherited = typeof inheritedWireValue === 'string' ? inheritedWireValue.trim().toLowerCase() : '';
  if (protocol === 'openai-codex-responses' && raw === 'default' && (sent === 'priority' || sent === 'flex')) {
    return sent;
  }
  if (raw) return raw;
  // codex app-server confirms serviceTier on thread/start & thread/resume, but omits it on per-turn receipts.
  if (protocol === 'codex-app-server' && inherited && (!sent || normalizeSpeed(inherited) === normalizeSpeed(sent))) {
    return inherited;
  }
  return null;
}

export function normalizeLastResultStatus(requestedSpeed, reportedSpeed, reportedWireValue) {
  if (!reportedWireValue && !reportedSpeed) return 'unreported';
  if (isAcceleratedSpeed(requestedSpeed) && reportedSpeed === 'standard') return 'downgraded_standard';
  if (reportedSpeed === requestedSpeed) return 'matched';
  return 'reported_other';
}
