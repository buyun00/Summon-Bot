export function isDreamTension(tension) {
  return Boolean(tension?.meta?.dream_mode || String(tension?.subject || '').startsWith('dream:'));
}

export function normalizeTagSet(values = []) {
  const out = new Set();
  for (const raw of (Array.isArray(values) ? values : [values])) {
    const s = String(raw || '').trim().toLowerCase();
    if (s) out.add(s);
  }
  return out;
}
