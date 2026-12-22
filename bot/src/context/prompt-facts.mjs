export function parseFactPayload(message) {
  const raw = message?.content?.[0]?.text;
  if (typeof raw !== 'string' || !raw.startsWith('{')) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export function hadNonEmptyFactInRun(sameRun, factType, arrayField) {
  for (let i = sameRun.length - 1; i >= 0; i--) {
    const msg = sameRun[i];
    if (!msg?.runtime_fact) continue;
    const parsed = parseFactPayload(msg);
    if (parsed?.type !== factType) continue;
    return Array.isArray(parsed[arrayField]) && parsed[arrayField].length > 0;
  }
  return false;
}
