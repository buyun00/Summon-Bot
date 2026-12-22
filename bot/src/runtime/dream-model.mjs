import { resolveSemanticThinkingLevel } from '../agent/connections.mjs';
import { lowestThinkingLevel, bindModel, boundModel } from '../agent/model.mjs';
import { PLATFORM_ACTOR, RETRY_BACKOFF_MS } from './dream-settings.mjs';

export function parseJsonObject(raw) {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return null;
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : cleaned;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try {
      const parsed = JSON.parse(candidate.slice(first, last + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return null;
}

export function resolveBalancedThinking(model) {
  if (!model?.reasoning) return 'off';
  const levels = Array.isArray(model.thinkingLevels) && model.thinkingLevels.length
    ? model.thinkingLevels
    : (model.thinkingLevelMap && typeof model.thinkingLevelMap === 'object'
      ? Object.entries(model.thinkingLevelMap).filter(([, v]) => v !== null).map(([k]) => k)
      : []);
  if (levels.length) {
    return resolveSemanticThinkingLevel(levels, 'balanced', {
      fallbackLevel: lowestThinkingLevel(model),
      reasoning: true,
    }) || lowestThinkingLevel(model);
  }
  return model.thinkingLevel || lowestThinkingLevel(model);
}

export function resolveTension(dream, tensionId, resolution, expectedRevision = undefined) {
  if (!tensionId || !dream.platform.field?.resolveTension) return true;
  try {
    dream.platform.field.resolveTension(tensionId, expectedRevision, PLATFORM_ACTOR, resolution);
    return true;
  } catch (error) {
    // If new evidence/candidates bumped tension revision while the dream was running, keep it open for the next cycle!
    if (error?.status === 409 || error?.code === 'revision_mismatch' || error?.code === 'version_conflict') {
      deferTension(dream, tensionId, 60_000);
      return false;
    }
    return false;
  }
}

export function deferTension(dream, tensionId, delayMs = RETRY_BACKOFF_MS) {
  if (!tensionId || !dream.platform.field?.updateCheckState) return;
  try {
    dream.platform.field.updateCheckState(tensionId, {
      next_check_at: new Date(Date.now() + delayMs).toISOString(),
    });
  } catch {}
}

export function bindDreamModel(dream) {
  const resolved = dream.resolveModel();
  if (!resolved) return null;
  try {
    const modelSelection = bindModel(dream.runtime.model, resolved, 'room_dream');
    const model = boundModel(dream.runtime.model, modelSelection);
    return { resolved, modelSelection, model };
  } catch {
    return null;
  }
}
