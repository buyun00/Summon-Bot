export const modelPurposes = Object.freeze(['fast_read', 'task_observer', 'room_dream', 'conversation', 'pi_session', 'reflection']);
export const workStyles = Object.freeze(['balanced', 'economy', 'deep']);
// #7: Keep task_observer & compression forced lowest, while fast_read & room_dream preserve explicit user thinking_level choices!
export const INTERNAL_MANAGED_PURPOSES = Object.freeze(new Set(['task_observer', 'compression']));
export const engineTiers = Object.freeze(['standard', 'deep', 'fast']);

const LOWEST_ORDER = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const HIGHEST_NON_MAX_ORDER = Object.freeze(['xhigh', 'high', 'medium', 'low', 'minimal']);
const SEMANTIC_TIER_PRIORITIES = Object.freeze({
  lowest: ['off', 'low', 'minimal', 'medium', 'high'],
  light: ['low', 'minimal', 'medium', 'high'],
  balanced: ['medium', 'high', 'low'],
  work_standard: ['high', 'medium', 'low'],
  deep_chat: ['high', 'xhigh', 'medium'],
  deep_discuss_high: ['xhigh', 'high', 'medium'],
  deep_discuss_max: ['max', 'xhigh', 'high', 'medium'],
});

export function normalizeWorkStyle(style) {
  const s = typeof style === 'string' ? style.trim().toLowerCase() : '';
  return workStyles.includes(s) ? s : 'balanced';
}

export function semanticTierForPurpose(purpose = 'conversation', { workStyle = 'balanced', sessionTier = null } = {}) {
  if (INTERNAL_MANAGED_PURPOSES.has(purpose)) return 'lowest';
  const style = normalizeWorkStyle(workStyle);
  if (purpose === 'fast_read') return 'lowest';
  if (purpose === 'room_dream') return style === 'deep' ? 'balanced' : 'light';
  if (purpose === 'deep_discuss') {
    return style === 'economy' ? 'work_standard' : 'deep_discuss_max';
  }
  if (purpose === 'pi_session') {
    if (String(sessionTier || '').trim().toLowerCase() === 'fast') return 'light';
    return style === 'economy' ? 'balanced' : 'work_standard';
  }
  if (purpose === 'reflection') {
    if (style === 'economy') return 'light';
    if (style === 'deep') return 'deep_chat';
    return 'balanced';
  }
  if (style === 'economy') return 'light';
  if (style === 'deep') return 'deep_chat';
  return 'balanced';
}

export function resolveSemanticThinkingLevel(thinkingLevels, semanticTier = 'balanced', { fallbackLevel = null, reasoning = true } = {}) {
  if (reasoning === false) return 'off';
  const levels = Array.isArray(thinkingLevels)
    ? [...new Set(thinkingLevels.filter(level => typeof level === 'string' && level.trim()).map(level => level.trim().toLowerCase()))]
    : [];
  if (!levels.length) return fallbackLevel ?? null;
  const priority = SEMANTIC_TIER_PRIORITIES[semanticTier] || SEMANTIC_TIER_PRIORITIES.balanced;
  for (const candidate of priority) {
    if (levels.includes(candidate)) return candidate;
  }
  const lowestSupported = LOWEST_ORDER.find(level => levels.includes(level)) || levels[0];
  const nonOff = levels.filter(level => level !== 'off');
  if (semanticTier === 'lowest' || semanticTier === 'light') {
    return lowestSupported;
  }
  if (semanticTier === 'balanced') {
    return LOWEST_ORDER.find(level => level !== 'off' && levels.includes(level)) || lowestSupported;
  }
  if (semanticTier === 'work_standard') {
    const nonMax = nonOff.filter(level => level !== 'max');
    if (nonMax.length) return HIGHEST_NON_MAX_ORDER.find(level => nonMax.includes(level)) || nonMax[0];
    if (nonOff.length === 1 && nonOff[0] === 'max') return 'max';
    return lowestSupported;
  }
  if (semanticTier === 'deep_chat') {
    return HIGHEST_NON_MAX_ORDER.find(level => levels.includes(level)) || nonOff[0] || lowestSupported;
  }
  if (semanticTier === 'deep_discuss_max') {
    return ['max', ...HIGHEST_NON_MAX_ORDER].find(level => levels.includes(level)) || nonOff[0] || lowestSupported;
  }
  if (semanticTier === 'deep_discuss_high') {
    return HIGHEST_NON_MAX_ORDER.find(level => levels.includes(level)) || nonOff[0] || lowestSupported;
  }
  return lowestSupported;
}
