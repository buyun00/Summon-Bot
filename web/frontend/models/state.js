const view = {
  data: null,
  engines: [],
  discoveredTools: [],
  knownTools: {},
  hostExperience: { content: '', updated_at: null, loaded: false },
  savingExperience: false,
  summary: null,
  chatTab: null, // 'codex' | 'grok' | 'api'
  editor: null,
  acpEditor: null,
  choices: [],
  connModelsCache: {},
  routingDraft: null,
  testResult: null,
  error: '',
  busy: false,
  autoRecommending: false,
  refreshingUsage: false,
  refreshingLocal: false,
  refreshingEngines: false,
  refreshingEngineId: null,
  testingId: null,
  togglingEngineId: null,
  login: null,
  loadedAt: 0,
  quotaId: null,
};

const kinds = { codex: 'Codex 订阅', grok: 'Grok 订阅', api: '通用 API' };
const roleMeta = [
  { key: 'fast_read', title: '快读' },
  { key: 'task_observer', title: '任务监督', optionalFollowFast: true, managedThinking: true },
  { key: 'room_dream', title: '后台记忆整理', optionalFollowFast: true },
  { key: 'conversation', title: '主对话' },
  { key: 'pi_session', title: '独立 Pi' },
];
const workStyleMeta = [
  { key: 'balanced', title: '标准均衡', badge: '推荐', desc: '主对话平衡档（如 medium/high），独立 Pi 标准工作档（high）' },
  { key: 'economy', title: '省流', badge: '', desc: '主对话轻度思考（low），独立 Pi 降至平衡档，减少日常消耗' },
  { key: 'deep', title: '深度攻坚', badge: '', desc: '主对话深度推理（high），独立 Pi 维持标准上限（high）' },
];
const tierMeta = [
  { key: 'standard', title: '常规', required: true },
  { key: 'deep', title: '深度', required: false },
  { key: 'fast', title: '轻量', required: false },
];
const ENGINE_ORDER = ['agy', 'codex', 'opencode', 'claude-code', 'grok-build'];
const ACP_PRESETS = [
  { id: 'gemini', name: 'Gemini CLI (ACP)', command: 'gemini', args: '--acp', env_slots: 'GEMINI_API_KEY', summary: 'Google Gemini CLI（ACP 标准协议）：多文件开发、排障与调研' },
  { id: 'goose', name: 'Goose (ACP)', command: 'goose', args: 'acp', env_slots: '', summary: 'Block Goose CLI（ACP 标准协议）：通用工程开发与工具执行' },
  { id: 'kiro', name: 'Kiro (ACP)', command: 'kiro-cli', args: 'acp', env_slots: '', summary: 'Kiro CLI（ACP 标准协议）：工程实现与代码重构' },
  { id: 'custom', name: '', command: '', args: 'acp', env_slots: '', summary: '' },
];
const commonThinkingLevels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const effortOptions = ['', 'low', 'medium', 'high', 'xhigh', 'max'];
const thinkingChoices = (levels, current) => [...new Set(['off', ...(levels ?? commonThinkingLevels), current].filter(Boolean))];
const thinkingLabel = level => level === 'off' ? '关闭' : level === '' ? '默认' : level;
const formatMoney = balance => {
  if (!balance || !Number.isFinite(balance.amount)) return '';
  try { return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: balance.currency || 'USD', maximumFractionDigits: 2 }).format(balance.amount); }
  catch { return `${balance.amount.toFixed(2)} ${balance.currency || ''}`; }
};
const resetTime = value => {
  const ms = Date.parse(value); if (!Number.isFinite(ms)) return '';
  const minutes = Math.ceil((ms - Date.now()) / 60000);
  if (minutes <= 0) return '等待更新';
  if (minutes < 60) return `${minutes} 分钟后重置`;
  if (minutes < 1440) return `${Math.ceil(minutes / 60)} 小时后重置`;
  return `${Math.ceil(minutes / 1440)} 天后重置`;
};
const balances = usage => [...(usage?.balances || []), ...(usage?.balance ? [usage.balance] : [])];
const percents = usage => (usage?.windows || []).filter(item => typeof item.remainingPercent === 'number' && Number.isFinite(item.remainingPercent));

export {
  ACP_PRESETS, ENGINE_ORDER, balances, commonThinkingLevels, effortOptions, formatMoney, kinds,
  percents, resetTime, roleMeta, thinkingChoices, thinkingLabel, tierMeta, view, workStyleMeta,
};
