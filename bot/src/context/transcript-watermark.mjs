import { segmentTranscriptUnits, transcriptUnitKey } from './transcript-units.mjs';
import { foldToolResultMessage, foldOversizedCallResultFact } from './transcript-folding.mjs';

export function readWatermarkEntries(wm) {
  const map = new Map();
  if (!wm || typeof wm !== 'object') return map;
  const fallbackThreshold = Number.isFinite(wm.threshold) ? wm.threshold : 1200;
  const fallbackMaxPreview = Number.isFinite(wm.maxPreview) ? wm.maxPreview : 520;
  if (wm.folded_entries && typeof wm.folded_entries === 'object') {
    for (const [key, cfg] of Object.entries(wm.folded_entries)) {
      if (!key) continue;
      map.set(key, {
        threshold: Number.isFinite(cfg?.threshold) ? cfg.threshold : fallbackThreshold,
        maxPreview: Number.isFinite(cfg?.maxPreview) ? cfg.maxPreview : fallbackMaxPreview,
      });
    }
  }
  if (Array.isArray(wm.folded_keys)) {
    for (const key of wm.folded_keys) {
      if (key && !map.has(key)) map.set(key, { threshold: fallbackThreshold, maxPreview: fallbackMaxPreview });
    }
  }
  return map;
}

export function applyPersistedFoldWatermark(job, messages, callByModelId = null) {
  const run = job?.inbox?.run?.(job.runId);
  const wm = run?.fold_watermark;
  const entries = readWatermarkEntries(wm);
  if (!entries.size || !Array.isArray(messages) || !messages.length) {
    return { messages, foldedAny: false, watermark: null };
  }
  const units = segmentTranscriptUnits(messages);
  let foldedAny = false;
  const next = [];
  for (const unit of units) {
    const key = transcriptUnitKey(unit);
    const cfg = key ? entries.get(key) : null;
    if (!cfg) {
      next.push(...unit.messages);
      continue;
    }
    const { threshold, maxPreview } = cfg;
    if (unit.kind === 'tool_group') {
      for (const msg of unit.messages) {
        if (msg?.role === 'toolResult') {
          const folded = foldToolResultMessage(msg, callByModelId, { threshold, maxPreview, force: false });
          if (folded) {
            foldedAny = true;
            next.push(folded);
            continue;
          }
        }
        next.push(msg);
      }
      continue;
    }
    if (unit.kind === 'orphan_tool_result') {
      const folded = foldToolResultMessage(unit.messages[0], callByModelId, { threshold, maxPreview, force: false });
      if (folded) {
        foldedAny = true;
        next.push(folded);
        continue;
      }
    }
    if (unit.messages[0]?.runtime_fact) {
      const compacted = foldOversizedCallResultFact(unit.messages[0]);
      if (compacted) {
        foldedAny = true;
        next.push(compacted);
        continue;
      }
    }
    next.push(...unit.messages);
  }
  return { messages: next, foldedAny, watermark: wm };
}

export function persistFoldWatermark(job, stage, foldedKeys, { threshold, maxPreview }, activeKeys = null) {
  if (!job?.inbox?.putRun || !job?.runId || !foldedKeys.length) return;
  try {
    const prev = job.inbox.run?.(job.runId)?.fold_watermark;
    const prevMap = readWatermarkEntries(prev);
    const nextEntries = {};
    for (const [key, cfg] of prevMap.entries()) {
      if (!activeKeys || activeKeys.has(key)) nextEntries[key] = cfg;
    }
    for (const key of foldedKeys) {
      if (key && !(key in nextEntries)) {
        nextEntries[key] = { threshold, maxPreview };
      }
    }
    const mergedKeys = Object.keys(nextEntries);
    job.inbox.putRun({
      id: job.runId,
      fold_watermark: {
        stage: Math.max(Number(prev?.stage || 0), stage),
        threshold: prev?.threshold ? Math.min(prev.threshold, threshold) : threshold,
        maxPreview: prev?.maxPreview ? Math.min(prev.maxPreview, maxPreview) : maxPreview,
        folded_entries: nextEntries,
        folded_keys: mergedKeys,
      },
    });
  } catch {}
}

export function foldOversizedToolAndCallResults(messages, keepRecentGroups = 4, callByModelId = null, { threshold = 1200, maxPreview = 520, forceAll = false, preservedEntries = null } = {}) {
  const units = segmentTranscriptUnits(messages);
  const activeKeys = new Set();
  const toolGroupIndices = [];
  const callFactIndices = [];
  for (let u = 0; u < units.length; u++) {
    const key = transcriptUnitKey(units[u]);
    if (key) activeKeys.add(key);
    if (units[u].kind === 'tool_group') toolGroupIndices.push(u);
    else if (units[u].messages[0]?.runtime_fact && units[u].messages[0]?.content?.[0]?.text?.startsWith('{"type":"call_result"')) {
      callFactIndices.push(u);
    }
  }
  const protectedGroups = keepRecentGroups > 0 ? new Set(toolGroupIndices.slice(-keepRecentGroups)) : new Set();
  const protectedCallFacts = keepRecentGroups > 0 ? new Set(callFactIndices.slice(-keepRecentGroups)) : new Set();
  let foldedAny = false;
  const foldedKeys = [];
  const next = [];
  for (let u = 0; u < units.length; u++) {
    const unit = units[u];
    const key = transcriptUnitKey(unit);
    const unitCfg = key && preservedEntries?.get?.(key) ? preservedEntries.get(key) : null;
    const effThreshold = unitCfg ? unitCfg.threshold : threshold;
    const effMaxPreview = unitCfg ? unitCfg.maxPreview : maxPreview;
    if (unit.kind === 'tool_group' && !protectedGroups.has(u)) {
      let unitFolded = false;
      for (const msg of unit.messages) {
        if (msg?.role === 'toolResult') {
          const folded = foldToolResultMessage(msg, callByModelId, { threshold: effThreshold, maxPreview: effMaxPreview, force: forceAll });
          if (folded) {
            foldedAny = true;
            unitFolded = true;
            next.push(folded);
            continue;
          }
        }
        next.push(msg);
      }
      if (unitFolded && key) foldedKeys.push(key);
      continue;
    }
    if (unit.kind === 'orphan_tool_result') {
      const folded = foldToolResultMessage(unit.messages[0], callByModelId, { threshold: effThreshold, maxPreview: effMaxPreview, force: forceAll });
      if (folded) {
        foldedAny = true;
        if (key) foldedKeys.push(key);
        next.push(folded);
        continue;
      }
    }
    if (!protectedCallFacts.has(u) && unit.messages[0]?.runtime_fact) {
      const compacted = foldOversizedCallResultFact(unit.messages[0]);
      if (compacted) {
        foldedAny = true;
        if (key) foldedKeys.push(key);
        next.push(compacted);
        continue;
      }
    }
    next.push(...unit.messages);
  }
  return { messages: next, foldedAny, foldedKeys, activeKeys };
}
