import { engineTiers } from './thinking-levels.mjs';

export function normalizeEngineRouting(catalog) {
  const engineRouting = {};
  const rawEngines = catalog?.engineRouting && typeof catalog.engineRouting === 'object' && !Array.isArray(catalog.engineRouting)
    ? catalog.engineRouting : {};
  for (const [engineId, cfg] of Object.entries(rawEngines)) {
    if (!engineId || !cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
    const cleaned = {};
    const defaults = defaultEngineTiers(engineId);
    for (const tier of engineTiers) {
      const item = cleanTierEntry(cfg[tier], defaults[tier]?.when || '', engineId);
      if (item) cleaned[tier] = item;
    }
    if (Object.keys(cleaned).length) engineRouting[engineId] = cleaned;
  }
  return engineRouting;
}

const DEFAULT_ENGINE_TIERS = Object.freeze({
  agy: {
    standard: { model: 'gemini-4-hydrogen', effort: 'high', when: '常规现场摸底、排障、脚本与中等修改（默认）' },
    deep: { model: 'gemini-4-neon', effort: 'xhigh', when: '复杂多文件开发、深度架构设计与疑难根因攻关' },
    fast: { model: 'gemini-3.8-flash', effort: 'low', when: '极速轻量采样、小脚本或简单文件整理' },
  },
  codex: {
    standard: { model: 'gpt-6.2-sol', effort: 'high', when: '常规现场摸底、排障、脚本与中等修改（默认）' },
    deep: { model: 'gpt-6.2-astra', effort: 'xhigh', when: '复杂多文件开发、深度架构设计与疑难根因攻关' },
    fast: { model: 'gpt-6.1-terra', effort: 'low', when: '极速轻量采样或单文件小改' },
  },
  'claude-code': {
    standard: { model: 'claude-sonnet-4-5', effort: 'high', when: '常规现场摸底、排障与日常开发（默认）' },
    deep: { model: 'claude-opus-4-1', effort: 'high', when: '复杂多文件开发与深度架构攻关' },
  },
  'grok-build': {
    standard: { model: 'grok-4', effort: 'high', when: '常规现场摸底、排障与脚本任务（默认）' },
  },
  opencode: {
    standard: { model: 'opencode-go/deepseek-v4.1-flash', effort: 'high', when: '常规现场摸底、排障、脚本与中等修改（默认）' },
    deep: { model: 'opencode-go/deepseek-v4-pro', effort: 'high', when: '复杂多文件开发、深度架构设计与疑难根因攻关' },
    fast: { model: 'opencode-go/deepseek-v4.1-flash', effort: 'low', when: '极速轻量采样、小脚本或简单文件整理' },
  },
});

export function defaultEngineTiers(engineId) {
  const preset = DEFAULT_ENGINE_TIERS[engineId];
  return preset ? structuredClone(preset) : {};
}

function cleanTierEntry(raw, fallbackWhen = '', engineId = '') {
  if (!raw || typeof raw !== 'object') return null;
  let model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!model) return null;
  let effort = typeof raw.effort === 'string' && raw.effort.trim() ? raw.effort.trim().toLowerCase() : null;
  if (engineId === 'agy' && !/orchestrator/i.test(model)) {
    const match = model.match(/-(low|medium|high|xhigh|max)$/i);
    if (match) {
      model = model.slice(0, -match[0].length);
      if (!effort) effort = match[1].toLowerCase();
    }
  }
  const when = typeof raw.when === 'string' && raw.when.trim() ? raw.when.trim().slice(0, 120) : fallbackWhen;
  return { model, effort, when };
}
