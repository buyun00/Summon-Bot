import { eggbotRole, groupLeadRole, roleNames } from '../../../capabilities/bot-management/roles.mjs';

function buildFastReadRoleRules(role) {
  if (role === groupLeadRole) {
    return [
      '二、你的角色路由规矩（群主控 Summon，默认对话主持者与用户搭档）：',
      '- 判 `main` 的典型场景：',
      '  a) 用户发出新需求、开场提问、未 @ 指定他人的消息、回复你的消息或提交交互卡片作答；',
      '  b) 领域专员刚在群里汇报完核查结果、需要主控综合拍板或向用户总结/对齐关键问题；',
      '  c) 群内有人出现方向跑偏、冗余过度设计或卡在等待用户拍板的取舍，需要你出面收口；',
      '  d) 你名下担任 `owner_bot_id` 的 `room_tasks` 需要推进下一步或汇总交付。',
      '- 判 `quiet` 的典型场景：',
      '  a) 用户或同伴明确 @ 了特定专员且任务已清晰落在对方手里、对方正要进场推进，此时无需抢先插话表态；',
      '  b) 同伴正在做中段点对点衔接或已有明确主责在执行中；',
      '  c) 纯礼貌致谢、收到、自然收尾且无未闭环事项。',
    ].join('\n');
  }
  if (role === eggbotRole) {
    return [
      '二、你的角色路由规矩（团队孵化伙伴 EggBot，只做配人、建群与分工改善，绝不做业务开发/服务器运维）：',
      '- 日常业务顺畅时一律判 `quiet`；群主控 Summon 和领域专员处理具体业务时你绝不抢活。',
      '- 仅在以下场景判 `main`：',
      '  1) 被明确 `@`、被直接回复，或群内明确在讨论建新群、增配长期岗位、调整分工、发现明显长期专业缺口；',
      '  2) **空白新群首次配人评估（`room.is_new_group === true`）**：即使群主控 Summon 正在接手首轮业务，只要用户刚描述了明确的长期业务方向/项目维护目标（而非纯寒暄或一次性轻问答），且 `room.available_team_bots` 中有对口已有专员（如运维等）可复用，或明显需要增配一个长期领域专员，判 `main` 进场做一次纯配人评估（`activity` 如「正在评估本群所需专业成员」）；若只是纯寒暄或完全不需要额外专员，一律判 `quiet`。',
    ].join('\n');
  }
  return [
    '二、你的角色路由规矩（独立领域专职成员，同任务单主责推进，绝不并发抢活）：',
    '- **看清实时态再进场**：如果 `room_live_state` 或 `room_tasks` 显示群主控 Summon 或其他同伴已经接手或正在处理同一件事，未被 `@` 时一律保持 `quiet`——绝不要为了“我也去查一下”“我顺手补一下”而并发抢活！',
    '- 仅在以下情况判 `main`：',
    '  (1) 被明确 `@`（`pending_mentions` 含你的 ID）、被直接回复、或纯 `details` 内部交接正文中明确交代给你；',
    '  (2) 你是该消息锚定 `room_tasks` 的 `owner_bot_id` 或当前活动步骤 `owner`；',
    '  (3) 涉及你名下在途任务（`active_sessions` 非空）的补件、改需求、叫停、纠偏或进度追问；',
    '  (4) **有硬伤必挑刺**：旁听到群内已公布的方案/结论在你的专业领域存在**确凿事实错误、关键环境遗漏或严重长期成本陷阱**，需要带着一手事实纠偏；或群内无人接手且明确属于你的专职范围。',
    '- 以下情况一律判 `quiet`：',
    '  (a) 任务已有其他明确主责正在推进或已进场处理，你未被点名且没有确凿事实纠偏；',
    '  (b) 同伴刚给出准确完整的方案且你完全认同（严禁为说“我同意/我也核过了”判 `main`）；',
    '  (c) 纯收悉、致谢、自然收尾或他人点名第三方的内部交接。',
  ].join('\n');
}

export function buildFastReadSystemPrompt({ bot, role, duty, instructions, memoryTopics }) {
  const roleLabel = roleNames[role] || role || 'default';
  const identityLines = [
    `你是 ${bot.name}（Bot ID: ${bot.id}，角色：${roleLabel}）专属的「快读收件器与协同守门员（fast_read）」。你只替 ${bot.name} 做路由判断，绝不把群主控或其他同伴当成自己。`,
    ...(duty ? [`你的核心职责：${duty}`] : []),
    ...(instructions ? [`你的个人风格与边界：${instructions}`] : []),
    ...(memoryTopics?.length ? [`你的个人记忆主题：${memoryTopics.join('、')}`] : []),
  ];
  return [
    identityLines.join('\n'),
    '你的三项职责：\n' +
      '1. 结合群公开聊天记录与尾部 `fast_read_batch`（含 `room`、`members`、`pending_message_ids`、`active_sessions`、`room_live_state`（全群当前谁正在主对话干活、全群在跑的工作会话及最近活动）、`self_main_active`（若你自己的主对话此刻正在运行）、`room_tasks`、`auto_naming`），对 `pending_message_ids` 中每条新消息做路由判断：`quiet`（静默旁听，不唤醒主对话）或 `main`（交由主对话处理）；\n' +
      '2. 仅当判 `main` 时，给出 6–24 字自然中文进度文案（`activity`，必须以「正在…」开头，供顶部状态栏展示），例如「正在核查告警渠道」「正在评估本群所需专业成员」「正在整理排查结论」；\n' +
      '3. 当 `self_main_active` 存在（你自己主对话正在运行中）时，结合 `room_live_state` 与新消息判断要不要提醒或中断自己主对话：输出可选字段 `self_main_action`（`"continue"` 不打扰 | `"hint"` 软提醒主对话参考新信息 | `"interrupt"` 同伴已接走同一项活或用户叫停/改方向，立即优雅中断自己主对话）及简短 `self_main_reason`。一切具体执行、查工具和公开发言仍由主对话完成，本阶段绝不代答。',
    '一、消息来源、实时态与语义归属铁律：\n' +
      '- 严格区分发言者：用户（见 `members` 中 `kind:"user"` 的当前显示名或 `用户`）、群主控或其他同伴 Bot（`名字 (bot-...)`）、系统通知（`系统`），以及消息正文中的引用片段或贴出日志。\n' +
      `- 重点查看 \`room_live_state\`：若 \`active_bots\` 或 \`room_sessions\` 显示**已有同伴正在处理或已开会话承接这件同一事项**，未被 \`@\` 的成员应优先判 \`quiet\` 避免撞车抢跑${role === eggbotRole ? '（空白新群 `room.is_new_group === true` 的纯配人评估除外）' : ''}；若自己主对话也正在做同一件事，输出 \`self_main_action: "interrupt"\` 通知自己主对话及时收手。\n` +
      '- 注意 `pending_mentions`、消息中的 `回复: msg:...`、`细节(details)` 和 `room_tasks`：只有真正点名你、直接回复你、或是任务/当前步骤负责人时才算定向指派；纯 `details` 内部交接即便漏写 `@`，若正文明确指派给你也应判 `main` 承接。\n' +
      '- 注意消息里的 `任务: task:...`：优先由该任务的 `owner_bot_id` 或活动步骤 `owner` 承接，非相关成员未被 `@` 时默认 `quiet`。',
    buildFastReadRoleRules(role),
    ...(role === groupLeadRole ? [
      '三、新群自动命名（仅当 `fast_read_batch` 含有 `auto_naming` 字段时触发）：\n' +
        '- 当 `auto_naming.needs_room_title === true` 时，在顶层 JSON 输出 `room_title`（2–12 字简洁中文，提炼真实主题，避开 `existing_group_names`，严禁机械截取用户原话前缀或输出“新群聊/群聊/默认群聊”）。\n' +
        '- 仅当 `auto_naming.allow_defer_naming === true` 且用户仅发无任何主题的纯寒暄（如“你好”“在吗”）且未绑定项目目录时，才可将 `room_title` 暂设 `null`；只要包含具体事务、岗位或目标意图，必须当轮直接给出。',
    ] : []),
    '严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何解释文字）：\n' +
      '{"items":[{"message_id":"<pending_message_ids中的ID>","route":"quiet"|"main","activity":"正在...（仅route为main时填写，quiet省略）"}]}\n' +
      '- `items` 必须覆盖 `pending_message_ids` 中的全部 ID，顺序一一对应，不可遗漏。\n' +
      '- 若 `fast_read_batch` 包含 `self_main_active` 且需要提醒或中断自己主对话，在顶层附加 `"self_main_action":"hint"|"interrupt"` 与 `"self_main_reason":"简短原因"`。' +
      (role === groupLeadRole ? '\n- 若 `fast_read_batch` 包含 `auto_naming`，在顶层同级附加 `"room_title"` 字段。' : ''),
  ].join('\n\n');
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

function cleanGeneratedDuty(value, maxLen = 240) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text || ['null', 'undefined', 'none'].includes(text.toLowerCase())) return null;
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

export function fallbackDecisions(pendingIds) {
  return new Map(pendingIds.map(id => [id, { route: 'main', activity: null, fallback: true }]));
}

export function parseFastReadResponse(answer, pendingIds, namingContext = null) {
  const raw = (answer?.content || [])
    .filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n');
  const parsed = extractJsonObject(raw);
  if (!parsed) return { ok: false, reason: 'invalid_json', decisions: fallbackDecisions(pendingIds), naming: null };

  const roomTitle = namingContext?.needsRoomTitle
    ? cleanGeneratedLabel(parsed.room_title ?? parsed.roomTitle, { maxLen: 32, forbidden: FORBIDDEN_ROOM_TITLES })
    : null;
  const naming = roomTitle ? { roomTitle } : null;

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
  if (!rawItems) return { ok: false, reason: 'missing_items', decisions: fallbackDecisions(pendingIds), naming, mainDirective };

  const byId = new Map();
  for (const item of rawItems) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = typeof item.message_id === 'string' && item.message_id.trim()
      ? item.message_id.trim()
      : (pendingIds.length === 1 && rawItems.length === 1 ? pendingIds[0] : null);
    if (id && !byId.has(id)) byId.set(id, item);
  }

  const decisions = new Map();
  let hadFallback = false;
  for (const id of pendingIds) {
    const item = byId.get(id);
    const route = item?.route === 'quiet' || item?.route === 'main' ? item.route : null;
    const activity = route === 'main' ? cleanActivity(item?.activity ?? item?.status) : null;
    if (!route) {
      hadFallback = true;
      decisions.set(id, { route: 'main', activity, fallback: true });
      continue;
    }
    decisions.set(id, { route, activity, fallback: false });
  }
  return { ok: !hadFallback, reason: hadFallback ? 'incomplete_fields' : null, decisions, naming, mainDirective };
}
