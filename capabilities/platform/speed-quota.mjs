import { summarizeResetCredits } from './speed-records.mjs';

export function projectTankQuota(windowSamples, tank) {
  if (!tank) return null;
  const windows = Array.isArray(tank.usage?.windows) ? tank.usage.windows.map(w => ({
    name: w.name,
    label: w.name,
    limit_id: w.limitId || null,
    duration_minutes: w.durationMinutes ?? null,
    remaining_percent: Number.isFinite(Number(w.remainingPercent)) ? Math.round(Number(w.remainingPercent)) : null,
    resets_at: w.resetsAt || null,
  })) : [];
  const sampleInfo = tankBurnSummary(windowSamples, tank.id, windows);
  const tankKind = String(tank.id || '').startsWith('codex:') || tank.usage?.source === 'ChatGPT 订阅'
    ? 'codex'
    : (String(tank.id || '').startsWith('grok:') ? 'grok' : 'api');
  return {
    tank_id: tank.id,
    kind: tankKind,
    label: tank.shortLabel || tank.name,
    status: tank.status || 'unknown',
    stale: Boolean(tank.stale),
    checked_at: tank.checkedAt || tank.usage?.checkedAt || null,
    plan: tank.usage?.plan || null,
    balance_label: tank.balanceLabel || null,
    windows,
    reset_credits: summarizeResetCredits(tank.resetCredits || tank.usage?.resetCredits),
    ...(sampleInfo.length ? { recent_consumption: sampleInfo } : {}),
  };
}

function tankBurnSummary(windowSamples, tankId, windows) {
  const byWin = windowSamples.get(tankId);
  if (!byWin || !Array.isArray(windows)) return [];
  const out = [];
  for (const w of windows) {
    const key = `${w.limit_id || 'default'}:${w.duration_minutes || 0}`;
    const bucket = byWin.get(key);
    if (!bucket || bucket.resetsAt !== (w.resets_at || null) || bucket.samples.length < 2) continue;
    const first = bucket.samples[0];
    const last = bucket.samples.at(-1);
    const elapsedMin = Math.round((last.atMs - first.atMs) / 60_000);
    const dropPct = Math.round((first.remainingPercent - last.remainingPercent) * 10) / 10;
    if (elapsedMin >= 1 && dropPct > 0) {
      out.push({
        window_name: w.name,
        duration_minutes: w.duration_minutes,
        drop_percent: dropPct,
        elapsed_minutes: elapsedMin,
        sample_count: bucket.samples.length,
      });
    }
  }
  return out;
}

export function recordTankActivity(activitySinceEvalByTank, tankId, { acceleratedCalls = 0, userMessages = 0 } = {}) {
  if (!tankId) return;
  const cur = activitySinceEvalByTank.get(tankId) || { acceleratedCalls: 0, userMessages: 0, lastAtMs: 0 };
  cur.acceleratedCalls += acceleratedCalls;
  cur.userMessages += userMessages;
  cur.lastAtMs = Date.now();
  activitySinceEvalByTank.set(tankId, cur);
}
