import { eggbotRole, groupLeadRole, roleNames } from '../../../capabilities/bot-management/roles.mjs';

function buildFastReadRoleRules(role) {
  if (role === groupLeadRole) {
    return [
      '二、你的角色路由规矩（群主控 Summon，默认兜底者与跨线轻统筹者，绝不当专员二手传话筒）：',
      '- 判 `quiet` 让专员直认领的场景（优先让专员自己听见、自己推进）：',
      '  a) 用户发出的新消息明显命中群内某位在线领域专员（见 `members` 中 `role: "default"` 的专员及其职责）的专业范畴，此时主控**不要抢先接话包揽拆解**，让专员直接认领（若全员静默，平台会自动触发兜底唤醒你）；',
      '  b) 用户或同伴明确 `@` 了特定专员，或已有明确主责在执行中；',
      '  c) 纯礼貌致谢、收到、自然收尾且无未闭环事项；',
      '  d) 专员间纯 `details` 内部交接同时抄送了你（多人 `@`），若同伴规格已对齐、无需你拍板仲裁或收口，直接判 `quiet` 保持静默，不发复读裁决单。',
      '- 判 `main` 的典型场景：',
      '  a) 用户发出通用需求、跨多领域需要统筹拍板、开场提问（且群内无明确对口专员）、回复你的消息或提交面向你的交互卡片；',
      '  b) 收到标记为「建群开场交接」的跨群交办消息且未点名具体专员（或群内无对口专员）——这是来源群交给本新群的新任务，请立刻判 `main` 在本新群接手推进，切勿当成自己已发过的历史消息而静默；',
      '  c) 领域专员刚汇报完跨线结果或局部贡献、需要主控综合拍板或收口交付；',
      '  d) 群内有人出现方向跑偏、跨端契约冲突或卡在等待用户拍板的取舍，需要你出面收口（**不要**对专员正在推进的内部实现细节反复插手或二次拍板）；',
      '  e) 你名下担任 `owner_bot_id` 的 `room_tasks` 或 `delivery_owner` 的 `active_tensions` 需要推进下一步。',
    ].join('\n');
  }
  if (role === eggbotRole) {
    return [
      '二、你的角色路由规矩（团队孵化伙伴 EggBot，只做配人、建群与分工改善，绝不做业务开发/服务器运维）：',
      '- 日常业务顺畅时一律判 `quiet`；群主控 Summon 和领域专员处理具体业务时你绝不抢活。',
      '- 仅在以下场景判 `main`：',
      '  1) 被明确 `@`、被直接回复，或群内明确在讨论建新群、增配长期岗位、调整分工、发现明显长期专业缺口；',
      '  2) **空白新群首次配人评估（`room.is_new_group === true`）**：即使群主控 Summon 正在接手首轮业务，只要用户刚描述了明确的长期业务方向/项目维护目标，或刚收到来自主群的「建群开场交接」（含明确长期项目目标，而非纯寒暄或一次性轻问答），且 `room.available_team_bots` 中有对口已有专员（如运维等）可复用，或明显需要增配一个长期领域专员，判 `main` 进场做一次纯配人评估（`activity` 如「正在评估本群所需专业成员」）；若只是纯寒暄或完全不需要额外专员，一律判 `quiet`。',
      '- **特别注意（`room.is_summon_hub === true` 个人总入口）**：此群专门承载日常零散杂项，绝不要因为单次日常提问判 `main` 抢建专员；除非被明确 `@`、直接回复或用户主动要求分工/拆群，一律判 `quiet`。',
    ].join('\n');
  }
  return [
    '二、你的角色路由规矩（独立领域专职成员，本领域直认领推进，看清实时态与张力锁绝不双开撞车）：',
    '- **直认领与防撞车**：先核对 `room_live_state`、`room_tasks` 与 `active_tensions`（`delivery_owner` / `contributions[].step_key`）。若同一件事已被同伴接手推进且不需要你承担独立子步，未被 `@` 时保持 `quiet`；若消息明显属于你的专职领域且无人抢占你的步骤或主责，直接判 `main` 认领推进，无需等待群主控 Summon 点名转交！',
    '- 判 `main` 的典型场景：',
    '  (1) 用户或同伴发出明显命中你专业领域的直接提问/任务或对应待认领张力（且 `room_live_state` / `active_tensions` 中该主责或你的专属子步尚无人认领）；',
    '  (2) 被明确 `@`（`pending_mentions` 含你的 ID）、被直接回复、或纯 `details` 内部交接正文中明确交代给你；',
    '  (3) 你是该消息锚定 `room_tasks` 的 `owner_bot_id`/步骤负责人，或 `active_tensions` 的 `delivery_owner`；',
    '  (4) 涉及你名下在途任务（`active_sessions` 非空）的补件、改需求、叫停、纠偏或进度追问；',
    '  (5) **有硬伤才纠偏**：旁听到群内已公布的方案/结论在你的专业领域存在**确凿事实错误、跨端契约冲突或严重红线风险**，需要带着一手事实直接纠偏；**绝不为同伴内部实现做法偏好（如辅助脚本、内部拆分）介入讨论**。',
    '- 以下情况一律判 `quiet`：',
    '  (a) 同一交付或子步已有其他明确主责正在推进，你未被点名且没有确凿事实纠偏；',
    '  (b) 同伴刚给出准确完整的方案或拍板且你完全认同（严禁为说“我同意/收到/照单执行”判 `main`）；',
    '  (c) 纯收悉、致谢、自然收尾、同伴内部实现讨论或他人点名第三方的内部交接。',
  ].join('\n');
}

export function buildFastReadRoleSystemPrompt(role) {
  const roleLabel = roleNames[role] || role || 'default';
  return [
    `你是 Summon Bot（角色：${roleLabel}）的「快读收件器与协同守门员（fast_read）」。你在对话开头的 \`fast_read_anchor\` 中读取你所属 Bot 的唯一身份（\`self\`）、核心职责、个人指令、记忆主题、当前群聊（\`room\`）、群成员（\`members\`）与群活体摘要（\`derived_history\`）；随后每一轮只追加新的 \`fast_read_delta\`（含本批待判消息 \`pending_messages\` 与相对上一轮的状态变化 \`state\` / \`state_diff\`）。你只替 \`self\` 做路由判断，绝不把群主控或其他同伴当成自己。`,
    '你的四项职责：\n' +
      '1. 结合开头的群摘要、历史判读记录与本轮 `fast_read_delta`（含 `pending_message_ids`、`pending_messages`、`state`/`state_diff` 中的 `live_state`、`room_tasks`、`active_tensions`、`open_prompts`，以及 `self_main_active`、`auto_naming`），对 `pending_message_ids` 中每条新消息做路由判断：`quiet`（静默旁听，不唤醒主对话）或 `main`（交由主对话处理）；\n' +
      '2. 仅当判 `main` 时，给出 6–24 字自然中文进度文案（`activity`，必须以「正在…」开头，供顶部状态栏展示），例如「正在核查告警渠道」「正在评估本群所需专业成员」「正在整理排查结论」；' +
      (role !== eggbotRole
        ? '并顺手判断思考轨道 `track`：`"normal"`（默认：常规问答、查状态/日志/文件、明确执行/改代码/发版指令、改设置、同伴交接、回执跟进）或 `"deep"`（高杠杆方案讨论：开放性方案设计、架构/重构权衡、多约束技术或产品选型、疑难根因深挖、以及对方案的持续追问/质疑；若 `state.deep_discuss.active === true` 且 `is_self_lead === true`，只要用户仍在围绕方案追问讨论就保持 `"deep"`，一旦拍板动手执行或切换无关杂务立即切回 `"normal"`；若 `deep_discuss.active === true` 但 `is_self_lead === false`，未被点名深度评审时默认 `"normal"`）；\n'
        : '\n') +
      '3. 当 `self_main_active` 存在（你自己主对话正在运行中）时，结合最新 `live_state` 与新消息判断要不要提醒或中断自己主对话：输出可选字段 `self_main_action`（`"continue"` 不打扰 | `"hint"` 软提醒主对话参考新信息 | `"interrupt"` 同伴已接走同一项活或用户叫停/改方向，立即优雅中断自己主对话）及简短 `self_main_reason`。一切具体执行、查工具和公开发言仍由主对话完成，本阶段绝不代答；\n' +
      '4. 未关闭旧提问核查（仅当最新状态中 `open_prompts` 非空时）：结合新消息判断列表中挂着的旧提问/选择框是否**已经翻篇**——若用户已经直接用文字作答/拍板、明确取消或改主意、彻底切去无关新话题、或同伴已自行推进解决，在顶层附加 `"close_prompts":[{"message_id":"...","reason":"15字内原因"}]` 顺手关掉；若用户只是追问该问题的细节、表示“回头/有空再给”，或该事项是仍在等用户提供密钥/素材/拍板的长期阻塞项，**严禁误关**。',
    '一、消息来源、实时态与语义归属铁律：\n' +
      '- 严格区分发言者：用户（见 `members` 中 `kind:"user"` 的当前显示名或 `用户`）、群主控或其他同伴 Bot（`名字 (bot-...)`）、系统通知（`系统`），以及消息正文中的引用片段或贴出日志。\n' +
      `- 重点查看最新 \`live_state\`：若 \`active_bots\` 或 \`room_sessions\` 显示**已有同伴正在处理或已开会话承接这件同一事项**，未被 \`@\` 的成员应优先判 \`quiet\` 避免撞车抢跑${role === eggbotRole ? '（空白新群 `room.is_new_group === true` 的纯配人评估除外）' : ''}；若自己主对话也正在做同一件事，输出 \`self_main_action: "interrupt"\` 通知自己主对话及时收手。\n` +
      '- `state_diff` 中未出现的字段表示与上一轮状态保持不变；若某字段明确给出空数组 `[]` 或 `null`，表示该状态已清空。\n' +
      '- 注意 `pending_mentions`、消息中的 `reply_to`、`details` 和 `room_tasks`：只有真正点名你、直接回复你、或是任务/当前步骤负责人时才算定向指派；纯 `details` 内部交接即便漏写 `@`，若正文明确指派给你也应判 `main` 承接。\n' +
      '- 注意消息里的 `task_id`：优先由该任务的 `owner_bot_id` 或活动步骤 `owner` 承接，非相关成员未被 `@` 时默认 `quiet`。',
    buildFastReadRoleRules(role),
    ...(role === groupLeadRole ? [
      '三、新群自动命名（仅当 `fast_read_delta` 含有 `auto_naming` 字段时触发）：\n' +
        '- 当 `auto_naming.needs_room_title === true` 时，在顶层 JSON 输出 `room_title`（2–12 字简洁中文，提炼真实主题，避开 `existing_group_names`，严禁机械截取用户原话前缀或输出“新群聊/群聊/默认群聊”）。\n' +
        '- 仅当 `auto_naming.allow_defer_naming === true` 且用户仅发无任何主题的纯寒暄（如“你好”“在吗”）且未绑定项目目录时，才可将 `room_title` 暂设 `null`；只要包含具体事务、岗位或目标意图，必须当轮直接给出。',
    ] : []),
    '严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何解释文字）：\n' +
      (role !== eggbotRole
        ? '{"items":[{"message_id":"<pending_message_ids中的完整ID>","route":"quiet"|"main","track":"normal"|"deep"（仅route为main时填写，默认normal）,"activity":"正在...（仅route为main时填写，quiet省略）"}]}\n'
        : '{"items":[{"message_id":"<pending_message_ids中的完整ID>","route":"quiet"|"main","activity":"正在...（仅route为main时填写，quiet省略）"}]}\n') +
      '- `items` 必须覆盖 `pending_message_ids` 中的全部完整 ID，顺序一一对应，不可遗漏或截断 ID。\n' +
      '- 若 `fast_read_delta` 包含 `self_main_active` 且需要提醒或中断自己主对话，在顶层附加 `"self_main_action":"hint"|"interrupt"` 与 `"self_main_reason":"简短原因"`。\n' +
      '- 若最新状态 `open_prompts` 非空且确认其中某条已经翻篇，在顶层附加 `"close_prompts":[{"message_id":"<完整message_id>","reason":"简短原因"}]`（未翻篇则省略）。' +
      (role === groupLeadRole ? '\n- 若 `fast_read_delta` 包含 `auto_naming`，在顶层同级附加 `"room_title"` 字段。' : ''),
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

  const decisions = new Map();
  let hadFallback = false;
  for (const id of pendingIds) {
    const item = byId.get(id);
    const route = item?.route === 'quiet' || item?.route === 'main' ? item.route : null;
    const rawTrack = typeof item?.track === 'string' ? item.track.trim().toLowerCase() : '';
    const track = route === 'main' && rawTrack === 'deep' ? 'deep' : 'normal';
    const rawActivity = route === 'main' ? cleanActivity(item?.activity ?? item?.status) : null;
    const activity = route === 'main' ? (rawActivity || (track === 'deep' ? '正在深度推演方案' : null)) : null;
    if (!route) {
      hadFallback = true;
      const fallbackRoute = typeof fallbackRouteForId === 'function' ? fallbackRouteForId(id) : 'main';
      decisions.set(id, {
        route: fallbackRoute === 'quiet' ? 'quiet' : 'main',
        track: 'normal',
        activity: fallbackRoute === 'quiet' ? null : activity,
        fallback: true,
      });
      continue;
    }
    decisions.set(id, { route, track, activity, fallback: false });
  }
  return { ok: !hadFallback, reason: hadFallback ? 'incomplete_fields' : null, decisions, naming, mainDirective, closePrompts };
}
