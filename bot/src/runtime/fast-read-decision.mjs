import { eggbotRole, groupLeadRole, roleNames } from '../../../capabilities/bot-management/roles.mjs';

function buildFastReadRoleRules(role) {
  if (role === groupLeadRole) {
    return [
      '二、你的角色路由规矩（群主控 Summon / SuperBot，统筹讨论、团队配人、进度维护与交付把关）：',
      '- 判断核心问题：「多想一次，可能改变哪项决定？」以及「这条信息应该送给哪个职责？」',
      '- 支持按职责多目标投递（`targets`）：',
      '  - `main`（核心主对话，拥有全部平台工具与唯一公开表态口）：理解新目标、创意讨论与方案权衡、拍板放行与执行派工、处理同伴异议或作品返工、决定是否扩大工程范围（复杂思考直接给 `main` 带 `track: "deep"` / `elevated_effort: "high"` 在主对话内动态升档）；',
      '  - `team_management`（团队管理工作对话，常规档位）：明确要求邀请/复用/新建专员、调整成员职责/技能/临时关注点或配置冲突；',
      '  - `progress`（任务进度工作对话，常规档位）：用户直接查询进度/构建状态（如“打包到哪了”），无需排队等创意研究结束；',
      '  - `research`（专项只读研究助手，与 `main` 并行不阻塞）：仅在确需翻查真实项目源码/文件/长文档原件或做独立深度调研以佐证方案时启动，结论会自动私下回传核心主对话（绝不用于简单拍板授权、空仓库纯脑暴或执行派工）。',
      '- 判 `quiet` 的场景：',
      '  a) 用户发出的明确专职小活直接命中在线对口专员（见 `members`），无需统筹拍板，让专员直接承接（全员静默时平台有兜底）；',
      '  b) 纯礼貌致谢、赞同、已知常规进度或无新依据的重复刷屏；',
      '  c) 专员间纯 `details` 内部交接且无方向分歧、无须你拍板或收口。',
      '- 判 `main` / 对应工作目标的典型场景：',
      '  a) 用户提出模糊/开放想法、通用需求、跨领域取舍、回复你或提交面向你的交互卡片；',
      '  b) 建群开场交接（`room_kickoff`）；',
      '  c) 同伴提出替代方案、异议、反例，或首次出现可判断体验/方向的具体方案或实机作品；',
      '  d) 明确请求配人/查进度/停止改向时，通过 `targets` 定向投递到 `team_management` / `progress` / `main`。',
    ].join('\n');
  }
  if (role === eggbotRole) {
    return [
      '二、你的角色路由规矩（历史 EggBot 成员，团队管理已由 Summon 统筹）：',
      '- 仅在被明确 `@` 或直接回复时判 `main`，其余一律判 `quiet`。',
    ].join('\n');
  }
  return [
    '二、你的角色路由规矩（独立领域专职成员，拥有独立思考、专业判断与直接质疑权）：',
    '- 核心判断问题：**「多想一次，可能改变哪项决定？」** 对照当前问题、`member_watches`（你留下的关注条件）、`temporary_focus` 与你能提供的不同专业信息。',
    '- **独立判断权（不受“已有方案”或“已有执行者”阻塞）**：',
    '  - 当群里首次出现具体设计方案、架构选择或玩法流程（即使它看起来完全合理，或由 Summon 提出），只要落入你的专业判断范围或命中你登记的 `member_watches`，就可以判 `main`（复杂权衡带 `track: "deep"`；确需先翻查真实项目源码/工程原件再下判断时可派 `research` 并行只读查证后回传主对话）独立构思、提供反例或替代方案；进入主对话后若确认没有新信息，可以不发言。',
    '  - 首次出现可判断质量或体验的实机作品/初剪/产物时，即使所有命令都成功，也值得判 `main` 从专业视角独立检验。',
    '- 判 `main` 的典型场景：',
    '  (1) 用户或同伴发出命中你专业领域的提问、任务、待决选择或反例征询；',
    '  (2) 被明确 `@`（`pending_mentions` 含你的 ID）、被直接回复、或纯 `details` 交接明确指向你；',
    '  (3) 涉及你名下在途任务、步骤或工作会话的新要求、纠偏、叫停或成果回传；',
    '  (4) 命中 `member_watches` / `temporary_focus` 中登记的触发条件，或你发现了会影响用户体验、系统职责或交付范围的不同视角与替代方案。',
    '- 以下情况判 `quiet`：',
    '  (a) 你只是完全认同同伴结论、没有任何新事实/替代方案/反例（严禁为说“同意/收到”判 `main`）；',
    '  (b) 与你专业无关的闲聊、感谢、常规进度播报或重复日志；',
    '  (c) 同一件事多人都在核对同一接口且已有现成调查可复用，无须重复执行。',
  ].join('\n');
}

export function buildFastReadRoleSystemPrompt(role) {
  const roleLabel = roleNames[role] || role || 'default';
  return [
    `你是 Summon Bot（角色：${roleLabel}）的「快读收件器与多目标路由器（fast_read）」。你在对话开头的 \`fast_read_anchor\` 中读取 \`self\` 身份、职责、当前群聊与成员；随后每轮只追加 \`fast_read_delta\`（含 \`pending_messages\` 与增量 \`state\` / \`state_diff\`，包括 \`temporary_focus\` 与 \`member_watches\`）。你只替 \`self\` 做判断，绝不把群主或其他同伴当成自己。`,
    '你的四项职责：\n' +
      '1. 对 `pending_message_ids` 中每条消息判断去向：可输出简明 `route`（`"quiet"` 旁听 | `"main"` 核心主对话），也可输出多目标 `targets` 数组 `[{"to":"main"|"team_management"|"progress"|"research","action":"record"|"wake"|"hint"|"interrupt","reason":"...","matter_key":"..."}]`（空 `targets` 等价 `quiet`）；\n' +
      '2. 需要唤醒时，给出 6–24 字自然中文进度文案（`activity`，以「正在…」开头），并判断是否值得升级深度思考 `track`（`"normal"` | `"deep"`）及可选推理档位 `elevated_effort`（`"medium"` | `"high"` | `"xhigh"`，常规分发省略）；\n' +
      '3. 当 `self_main_active` 存在（自己主对话正在运行）时，判断要不要提醒或中断：`self_main_action`（`"continue"` | `"hint"` | `"interrupt"`）及简短 `self_main_reason`；\n' +
      '4. 未关闭旧提问核查（`open_prompts` 非空时）：仅当确认旧提问已被用户作答、取消、改主意或翻篇时输出 `close_prompts`，绝不误关仍在等待用户答复的长期阻塞项。',
    '一、消息来源与实时态规则：\n' +
      '- 严格区分发言者：用户、同伴 Bot、系统通知与引用日志。\n' +
      '- `live_state` 中有人在执行工程，仅说明已有执行者，**不代表该方向不需要独立专业判断或作品检验**；避免重复开工，但保留对方向选择与成果的独立审视权。\n' +
      '- `state_diff` 中未出现的字段表示保持不变；明确给出空数组 `[]` 或 `null` 表示已清空。`temporary_focus` 与 `member_watches` 随 `state`/`state_diff` 动态更新。',
    buildFastReadRoleRules(role),
    ...(role === groupLeadRole ? [
      '三、新群自动命名（仅当 `fast_read_delta` 含有 `auto_naming` 字段时触发）：\n' +
        '- 当 `auto_naming.needs_room_title === true` 时，在顶层 JSON 输出 `room_title`（2–12 字简洁中文，提炼真实主题，避开 `existing_group_names`）。\n' +
        '- 仅当 `auto_naming.allow_defer_naming === true` 且用户仅发无主题寒暄且未绑定目录时才可暂设 `null`。',
    ] : []),
    '严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或额外解释）：\n' +
      '{"items":[{"message_id":"<完整ID>","route":"quiet"|"main","targets":[{"to":"main"|"team_management"|"progress"|"research","action":"wake"|"hint"|"interrupt"|"record","reason":"可选","matter_key":"可选"}]（可选）,"track":"normal"|"deep"（默认normal）,"elevated_effort":"medium"|"high"|"xhigh"（可选）,"activity":"正在...（仅唤醒时填写）"}]}\n' +
      '- `items` 必须覆盖 `pending_message_ids` 中的全部完整 ID。\n' +
      '- 若 `self_main_active` 存在且需提醒/中断，顶层附加 `"self_main_action":"hint"|"interrupt"` 与 `"self_main_reason"`。\n' +
      '- 若旧提问已翻篇，顶层附加 `"close_prompts":[{"message_id":"...","reason":"..."}]`。' +
      (role === groupLeadRole ? '\n- 若 `auto_naming` 存在，顶层附加 `"room_title"`。' : ''),
  ].join('\n\n');
}

export function buildFastReadSystemPrompt({ role }) {
  return buildFastReadRoleSystemPrompt(role);
}

const FORBIDDEN_ROOM_TITLES = new Set(['新群聊', '群聊', '未命名', '默认群聊', 'null', 'undefined', 'none']);

function cleanGeneratedLabel(value, { maxLen = 32, forbidden = null } = {}) {
  if (typeof value !== 'string') return null;
  let text = value.replace(/\s+/g, ' ').trim();
  text = text.replace(/^[「『"“'‘《【(\[]+|[」』"”'’》】)\]]+$/g, '').trim();
  text = text.replace(/[。！？!?,，；;…\.]+$/u, '').trim();
  if (!text) return null;
  if (forbidden && forbidden.has(text.toLowerCase())) return null;
  return text.slice(0, maxLen).trim() || null;
}

function cleanActivity(value) {
  if (typeof value !== 'string') return null;
  let text = value.replace(/\s+/g, ' ').trim().replace(/[。！？!?,，；;…\.]+$/u, '');
  if (!text) return null;
  if (/^(quiet|main|静默|交主对话|无需回复|跳过|忽略)/i.test(text)) return null;
  if (!/^(正在|等待|准备)/.test(text)) text = `正在${text}`;
  return text.slice(0, 48);
}

export function extractJsonObject(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return null;
}

export function classifyFallbackRoute(route, { botId, msgById = null, store = null, taskOwnerById = null, taskStepOwnersById = null } = {}) {
  const ev = route?.event;
  const stored = msgById?.get?.(route?.event_id) || (store && route?.event_id ? store.get('messages', route.event_id) : null);
  const authorKind = ev?.author?.kind
    || (stored?.senderId === 'user' ? 'user' : stored?.senderId === 'system' ? 'platform' : 'bot');
  if (authorKind === 'user') return 'main';
  const mentions = ev?.mentions || stored?.mentions || [];
  if ((ev?.room_kickoff || stored?.roomKickoff) && (!mentions.length || (botId && mentions.includes(botId)))) return 'main';
  if (botId && mentions.includes(botId)) return 'main';
  const replyToId = typeof ev?.reply_to === 'string' ? ev.reply_to : (ev?.reply_to?.id || stored?.replyTo || null);
  const repliedMsg = replyToId ? (msgById?.get?.(replyToId) || (store ? store.get('messages', replyToId) : null)) : null;
  const repliedAuthor = repliedMsg?.senderId || repliedMsg?.author?.id || null;
  const promptTargetId = ev?.prompt_response?.prompt_message_id || stored?.promptResponse?.prompt_message_id || null;
  const promptMsg = promptTargetId ? (msgById?.get?.(promptTargetId) || (store ? store.get('messages', promptTargetId) : null)) : null;
  const promptAuthor = promptMsg?.senderId || promptMsg?.author?.id || null;
  if (botId && (repliedAuthor === botId || promptAuthor === botId)) return 'main';
  if (authorKind === 'bot' && mentions.length > 0 && (!botId || !mentions.includes(botId))) return 'quiet';
  const taskId = ev?.task_id || stored?.taskId || null;
  const taskOwner = taskId ? taskOwnerById?.get?.(taskId) : null;
  const stepOwners = taskId ? taskStepOwnersById?.get?.(taskId) : null;
  if (botId && (taskOwner === botId || stepOwners?.has?.(botId))) return 'main';
  return 'quiet';
}

export function fallbackDecisions(pendingIds, fallbackRouteForId = null) {
  return new Map(pendingIds.map(id => {
    const route = typeof fallbackRouteForId === 'function' ? fallbackRouteForId(id) : 'main';
    return [id, { route: route === 'quiet' ? 'quiet' : 'main', activity: null, fallback: true }];
  }));
}

export function parseFastReadResponse(answer, pendingIds, namingContext = null, fallbackRouteForId = null, openPromptIds = null) {
  const raw = (answer?.content || [])
    .filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n');
  const parsed = extractJsonObject(raw);
  if (!parsed) return { ok: false, reason: 'invalid_json', decisions: fallbackDecisions(pendingIds, fallbackRouteForId), naming: null, closePrompts: [] };

  const roomTitle = namingContext?.needsRoomTitle
    ? cleanGeneratedLabel(parsed.room_title ?? parsed.roomTitle, { maxLen: 32, forbidden: FORBIDDEN_ROOM_TITLES })
    : null;
  const naming = roomTitle ? { roomTitle } : null;

  const closePrompts = [];
  if (Array.isArray(parsed.close_prompts) && openPromptIds?.size) {
    const seenClose = new Set();
    for (const item of parsed.close_prompts) {
      const msgId = typeof item === 'string'
        ? item.trim()
        : (typeof item?.message_id === 'string' ? item.message_id.trim() : typeof item?.id === 'string' ? item.id.trim() : '');
      if (!msgId || !openPromptIds.has(msgId) || seenClose.has(msgId)) continue;
      seenClose.add(msgId);
      const reason = typeof item === 'object' && typeof item?.reason === 'string'
        ? item.reason.replace(/\s+/g, ' ').trim().slice(0, 60)
        : '';
      closePrompts.push({ message_id: msgId, ...(reason ? { reason } : {}) });
    }
  }

  const rawMainAction = typeof (parsed.self_main_action ?? parsed.main_action) === 'string'
    ? String(parsed.self_main_action ?? parsed.main_action).trim().toLowerCase()
    : '';
  const mainAction = ['hint', 'interrupt'].includes(rawMainAction) ? rawMainAction : null;
  const mainReason = mainAction
    ? String(parsed.self_main_reason ?? parsed.main_reason ?? parsed.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
    : '';
  const mainDirective = mainAction ? { action: mainAction, reason: mainReason } : null;

  let rawItems = Array.isArray(parsed.items) ? parsed.items : null;
  if (!rawItems && pendingIds.length === 1 && (typeof parsed.route === 'string' || typeof parsed.activity === 'string')) {
    rawItems = [{ ...parsed, message_id: parsed.message_id || pendingIds[0] }];
  }
  if (!rawItems) return { ok: false, reason: 'missing_items', decisions: fallbackDecisions(pendingIds, fallbackRouteForId), naming, mainDirective, closePrompts };

  const byId = new Map();
  for (const item of rawItems) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = typeof item.message_id === 'string' && item.message_id.trim()
      ? item.message_id.trim()
      : (pendingIds.length === 1 && rawItems.length === 1 ? pendingIds[0] : null);
    if (id && !byId.has(id)) byId.set(id, item);
  }

  const VALID_TARGETS = new Set(['main', 'team_management', 'progress', 'research']);
  const VALID_ACTIONS = new Set(['record', 'wake', 'hint', 'interrupt']);
  const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

  const normalizeTargets = rawTargets => {
    if (!Array.isArray(rawTargets)) return [];
    const seen = new Set();
    const out = [];
    for (const t of rawTargets) {
      if (!t || typeof t !== 'object') continue;
      const to = typeof t.to === 'string' ? t.to.trim().toLowerCase() : '';
      const action = typeof t.action === 'string' ? t.action.trim().toLowerCase() : 'wake';
      if (!VALID_TARGETS.has(to) || !VALID_ACTIONS.has(action)) continue;
      const matterKey = typeof t.matter_key === 'string' && t.matter_key.trim() ? t.matter_key.trim().slice(0, 48) : '';
      // #5: Include matter_key in dedupKey so two distinct matters on the same target (e.g. two progress queries) are never collapsed!
      const dedupKey = `${to}:${action}:${matterKey}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      out.push({
        to,
        action,
        ...(typeof t.reason === 'string' && t.reason.trim() ? { reason: t.reason.trim().slice(0, 160) } : {}),
        ...(matterKey ? { matter_key: matterKey } : {}),
      });
    }
    return out;
  };

  const decisions = new Map();
  let hadFallback = false;
  let derivedMainDirective = mainDirective;
  for (const id of pendingIds) {
    const item = byId.get(id);
    const targets = normalizeTargets(item?.targets);
    // #07: Treat wake, hint, AND interrupt as actionable targets (never silently drop hint/interrupt-only targets to quiet!).
    const actionableTargets = targets.filter(t => ['wake', 'hint', 'interrupt'].includes(t.action));
    const mainHintOrInterrupt = targets.find(t => t.to === 'main' && ['hint', 'interrupt'].includes(t.action));
    if (mainHintOrInterrupt && !derivedMainDirective) {
      derivedMainDirective = { action: mainHintOrInterrupt.action, reason: mainHintOrInterrupt.reason || '' };
    }
    let route = item?.route === 'quiet' || item?.route === 'main' ? item.route : null;
    if (!route && Array.isArray(item?.targets)) {
      route = actionableTargets.length > 0 ? 'main' : 'quiet';
    }
    if (route === 'quiet' && actionableTargets.length > 0) {
      route = 'main';
    }
    const workTargets = actionableTargets.filter(t => t.to !== 'main');
    const wantsMain = actionableTargets.some(t => t.to === 'main') || (route === 'main' && workTargets.length === 0);
    const primaryWork = workTargets[0] || null;
    const rawTrack = typeof item?.track === 'string' ? item.track.trim().toLowerCase() : '';
    const track = route === 'main' && rawTrack === 'deep' ? 'deep' : 'normal';
    const rawEffort = typeof item?.elevated_effort === 'string' ? item.elevated_effort.trim().toLowerCase() : '';
    const elevated_effort = route === 'main' && VALID_EFFORTS.has(rawEffort) ? rawEffort : null;
    const rawActivity = route === 'main' ? cleanActivity(item?.activity ?? item?.status) : null;
    const activity = route === 'main' ? (rawActivity || (track === 'deep' ? '正在深度推演方案' : null)) : null;
    if (!route) {
      hadFallback = true;
      const fallbackRoute = typeof fallbackRouteForId === 'function' ? fallbackRouteForId(id) : 'main';
      decisions.set(id, {
        route: fallbackRoute === 'quiet' ? 'quiet' : 'main',
        track: 'normal',
        targets: [],
        work_kind: null,
        matter_key: null,
        elevated_effort: null,
        activity: fallbackRoute === 'quiet' ? null : activity,
        fallback: true,
      });
      continue;
    }
    decisions.set(id, {
      route,
      track,
      targets,
      // Keep work_kind for single-target legacy consumers, while full multi-target fan-out reads targets[] directly!
      work_kind: (!wantsMain && primaryWork) ? primaryWork.to : null,
      matter_key: primaryWork?.matter_key || null,
      elevated_effort,
      activity,
      fallback: false,
    });
  }
  return { ok: !hadFallback, reason: hadFallback ? 'incomplete_fields' : null, decisions, naming, mainDirective: derivedMainDirective, closePrompts };
}
