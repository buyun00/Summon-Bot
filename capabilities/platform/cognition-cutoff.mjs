export function beforeCutoff(iso, asOfMs) {
  if (asOfMs == null) return true;
  if (!iso) return false;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms <= asOfMs;
}
