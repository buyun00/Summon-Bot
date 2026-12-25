import { baseFactTypeOf, DELTA_FACT_TYPES, reconstructStateMap } from './prompt-state-delta.mjs';

export function parseFactPayload(message) {
  const raw = message?.content?.[0]?.text;
  if (typeof raw !== 'string' || !raw.startsWith('{')) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export function hadNonEmptyFactInRun(sameRun, factType, arrayField) {
  if (DELTA_FACT_TYPES.has(factType)) {
    const states = reconstructStateMap(sameRun);
    for (const state of states.values()) {
      if (baseFactTypeOf(state?.type) !== factType) continue;
      if (Array.isArray(state?.[arrayField]) && state[arrayField].length > 0) return true;
    }
    return false;
  }
  let lastState = null;
  for (let i = 0; i < sameRun.length; i++) {
    const msg = sameRun[i];
    if (!msg?.runtime_fact) continue;
    const parsed = parseFactPayload(msg);
    if (!parsed || parsed.type !== factType) continue;
    lastState = parsed;
  }
  return Boolean(Array.isArray(lastState?.[arrayField]) && lastState[arrayField].length > 0);
}
