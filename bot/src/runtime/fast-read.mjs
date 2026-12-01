import { randomUUID } from 'node:crypto';
import { listBotMemoryItems, readBotInstructions } from '../../../capabilities/bot-management/folders.mjs';
import { botMaintenanceRoomId, defaultPublicDuty, eggbotRole, groupLeadRole, roleNames } from '../../../capabilities/bot-management/roles.mjs';
import { keyOf } from '../../../capabilities/platform/contract.mjs';
import { wakeupRecords } from '../../../capabilities/platform/delivery.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { bindModel, boundModel } from '../agent/model.mjs';
import { contextTokens, roomChatMessage, textMessage } from '../context/projection.mjs';
import { now, recordKey, runtimeFailure, runtimeRecords as R } from '../storage/runtime-records.mjs';

const MAX_BATCH_SIZE = 16;
const FAST_READ_TIMEOUT_MS = 45000;
const botRef = id => ({ kind: 'bot', id });

const roomEvent = message => ({
  id: message.id,
  kind: 'event',
  type: 'message',
  space: { kind: 'room', id: message.roomId },
  sequence: message.sequence,
  time: message.createdAt,
  author: message.author || (message.senderId === 'user'
    ? { kind: 'user', id: 'user' }
    : message.senderId === 'system'
      ? { kind: 'platform', id: 'platform' }
      : botRef(message.senderId)),
  ...(message.senderName ? { sender_name: message.senderName } : {}),
  text: message.content,
  ...(message.details ? { details: message.details } : {}),
  ...(message.internalOnly ? { internal_only: true } : {}),
  attachments: message.attachments,
  references: message.references,
  mentions: message.mentions,
  reply_to: message.replyTo,
  ...(message.forSessionId ? { for_session_id: message.forSessionId } : {}),
  ...(message.originMessageId ? { origin_message_id: message.originMessageId } : {}),
  ...(message.taskId ? { task_id: message.taskId } : {}),
  ...(message.prompt ? { prompt: message.prompt } : {}),
  ...(message.promptResponse ? { prompt_response: message.promptResponse } : {}),
  ...(message.promptAnswer ? { prompt_answer: message.promptAnswer } : {}),
});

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

function buildFastReadSystemPrompt({ bot, role, duty, instructions, memoryTopics }) {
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

function extractJsonObject(raw) {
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

function fallbackDecisions(pendingIds) {
  return new Map(pendingIds.map(id => [id, { route: 'main', activity: null, fallback: true }]));
}

function parseFastReadResponse(answer, pendingIds, namingContext = null) {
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

function permissionFallback(stage, connectionId) {
  const preflight = stage === 'preflight';
  return { stage, code: preflight ? 'model_grant_required' : 'connection_forbidden',
    connection_id: connectionId, route: 'main', ...(preflight ? {} : { status: 403 }),
    message: preflight ? `快读预检发现此 Bot 缺少模型连接 ${connectionId} 的授权。消息已转交群主对话。` :
      `发送快读请求前，模型连接 ${connectionId} 的权限检查未通过（平台 403）。消息已转交群主对话。` };
}

function classifyBatchTargets(batch, botId, msgById, roomTasks) {
  const directMainIds = new Set();
  let directFromUser = false;
  let allDirectedToOthers = true;
  const taskOwnerById = new Map(roomTasks.map(t => [t.id, t.owner_bot_id]));
  const taskStepOwnersById = new Map(roomTasks.map(t => [
    t.id,
    new Set((t.steps || []).filter(s => ['in_progress', 'pending', 'waiting', 'awaiting_user'].includes(s.status) && s.owner).map(s => s.owner)),
  ]));
  for (const route of batch) {
    const ev = route.event;
    const stored = msgById.get(route.event_id);
    const authorKind = ev?.author?.kind || (stored?.senderId === 'user' ? 'user' : stored?.senderId === 'system' ? 'platform' : 'bot');
    const mentions = ev?.mentions || stored?.mentions || [];
    const replyToId = typeof ev?.reply_to === 'string' ? ev.reply_to : (ev?.reply_to?.id || stored?.replyTo || null);
    const repliedAuthor = replyToId ? msgById.get(replyToId)?.senderId : null;
    const promptTargetId = ev?.prompt_response?.prompt_message_id || stored?.promptResponse?.prompt_message_id || null;
    const promptAuthor = promptTargetId ? msgById.get(promptTargetId)?.senderId : null;
    const taskId = ev?.task_id || stored?.taskId || null;
    const taskOwner = taskId ? taskOwnerById.get(taskId) : null;
    const stepOwners = taskId ? taskStepOwnersById.get(taskId) : null;
    const isStepOwner = Boolean(stepOwners?.has(botId));
    const isUnmentionedInternalHandoff = authorKind === 'bot' && mentions.length === 0 &&
      !(ev?.text || stored?.content || '').trim() && Boolean((ev?.details || stored?.details || '').trim());

    const mentionedSelf = mentions.includes(botId);
    const repliedSelf = repliedAuthor === botId || promptAuthor === botId;
    const anchoredToSelf = Boolean(((taskOwner && taskOwner === botId) || isStepOwner) && authorKind === 'user');
    const anchoredToOther = Boolean(taskOwner && taskOwner !== botId && !isStepOwner && !mentionedSelf && !repliedSelf && !isUnmentionedInternalHandoff);
    if (mentionedSelf || repliedSelf || anchoredToSelf) {
      directMainIds.add(route.event_id);
      if (authorKind === 'user') directFromUser = true;
    }
    const directedElsewhere = (mentions.length > 0 && !mentionedSelf && !repliedSelf) || anchoredToOther;
    if (!directedElsewhere) {
      allDirectedToOthers = false;
    }
  }
  return { directMainIds, directFromUser, allDirectedToOthers };
}

export class FastReadRuntime {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.active = new Map();
    this.watching = new Map();
    this.cacheChains = new Map();
  }

  watchPeerActivity(roomId, activity) {
    if (!roomId || !activity || this.runtime.closed || this.runtime.draining || this.platform.draining) return;
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.mode !== 'group') return;
    for (const memberId of (room.members || [])) {
      if (memberId === 'user' || memberId === activity.actor_id) continue;
      const mainJob = this.runtime.activeRoomMainJob?.(memberId, roomId);
      if (!mainJob) continue;
      const watchKey = recordKey('watch', memberId, roomId);
      if (this.watching.has(watchKey)) continue;
      const bot = this.platform.store.get('platform-bots', memberId);
      if (!bot || bot.enabled === false || bot.built_in_role?.id === eggbotRole) continue;
      const controller = new AbortController();
      const entry = { key: watchKey, botId: memberId, roomId, controller, done: null };
      entry.done = this.runPeerWatch(bot, room, activity, controller)
        .catch(() => {})
        .finally(() => { this.watching.delete(watchKey); });
      this.watching.set(watchKey, entry);
    }
  }

  async runPeerWatch(bot, room, activity, controller) {
    const actor = botRef(bot.id);
    const resolved = this.platform.models.resolveForBot(bot, 'fast_read');
    if (!resolved || this.platform.modelAccessBlocker(actor, resolved.connection_id)) return;
    const mainJob = this.runtime.activeRoomMainJob?.(bot.id, room.id);
    if (!mainJob) return;
    const modelSelection = bindModel(this.runtime.model, resolved, 'fast_read');
    const model = boundModel(this.runtime.model, modelSelection);
    const livePresence = this.runtime.roomLivePresence?.(room.id) || [];
    const selfPresence = livePresence.find(p => p.bot_id === bot.id) || { phase: 'thinking', text: '正在处理中' };
    const memberNameById = new Map((room.members || []).map(id => [id, id === 'user' ? userDisplayName(this.platform.dataRoot) : (this.platform.store.get('platform-bots', id)?.name || id)]));
    const payload = {
      type: 'fast_read_peer_watch',
      self: { id: bot.id, name: bot.name, role: bot.built_in_role?.id || 'default', current_work: selfPresence.text },
      peer_activity: {
        actor_id: activity.actor_id,
        actor_name: activity.actor_name,
        tool: activity.tool,
        engine: activity.engine || null,
        summary: activity.summary,
      },
      room_sessions: this.listAllRoomSessions(room.id, memberNameById),
      room_tasks: (this.platform.tasks?.listForRoom(room.id) || [])
        .filter(t => ['active', 'waiting', 'cooling_down', 'waiting_workspace', 'awaiting_user'].includes(t.status))
        .map(t => ({ id: String(t.id).slice(0, 8), title: t.title, status: t.status, owner_bot_id: t.owner_bot_id })),
    };
    const messages = [
      {
        role: 'system',
        timestamp: 0,
        content: `你是 ${bot.name}（Bot ID: ${bot.id}，角色：${roleNames[bot.built_in_role?.id || 'default'] || 'default'}）专属的快速协同守门员。你自己的主对话此刻正在群里干活，刚监测到同伴新发起了一个工作会话。请判断同伴是否已经接手了你主对话正在做的同一件事，只输出单个 JSON 对象：{"action":"continue"|"hint"|"interrupt","reason":"20字以内中文原因"}。若互不冲突输出 continue；若有新背景值得告知输出 hint；若同伴明显已接走同一项活应立刻停止重复工作则输出 interrupt。`,
      },
      textMessage(payload),
    ];
    const runId = randomUUID();
    const convId = keyOf('fast_read_watch', bot.id, room.id);
    const lease = this.platform.acquireModel({
      actor, execution_actor: actor, submitted_by: actor,
      origin: { bot_id: bot.id, conversation_id: convId, conversation_kind: 'fast_read', run_id: runId, space: { kind: 'room', id: room.id } },
    }, { reserve_tokens: 1500 });
    try {
      const stream = this.runtime.engine.provider.stream(model, { messages }, {
        signal: controller.signal,
        maxTokens: 160,
        timeoutMs: 12000,
        reasoning: 'off',
        usageContext: {
          purpose: 'fast_read',
          botId: bot.id,
          roomId: room.id,
          sessionId: convId,
          runId,
          chargeAccount: 'host',
          hostUsageId: lease.id,
          submittedBy: actor,
        },
      });
      const answer = await stream.result();
      lease.finish({ outcome: answer?.stopReason || 'unknown' });
      if (answer?.stopReason !== 'stop') return;
      const raw = (answer.content || []).filter(p => p?.type === 'text').map(p => p.text).join('\n');
      const parsed = extractJsonObject(raw);
      const action = typeof parsed?.action === 'string' ? parsed.action.trim().toLowerCase() : 'continue';
      if (action === 'hint' || action === 'interrupt') {
        this.runtime.applyFastReadDirective?.(bot.id, room.id, {
          action,
          reason: parsed?.reason || `${activity.actor_name} 已启动 ${activity.engine || '工作会话'}：${activity.summary}`,
          source: 'fast_read_peer_watch',
        });
      }
    } catch {
      lease.finish({ outcome: 'failed' });
    }
  }

  needsFastRead(inbox, bot, route) {
    if (!route || route.run_id || route.wait_id || route.fast_read_decision) return false;
    const event = route.event || inbox.event(route.event_id);
    if (!event || event.type !== 'message' || event.space?.kind !== 'room') return false;
    // Unanswered fallback deliveries explicitly ask the coordinator to step in directly.
    if (route.match_sources?.some(source => source.kind === 'unanswered_fallback')) {
      return false;
    }
    return true;
  }

  listActiveSessions(bot, roomId) {
    return this.platform.executions.activeRoomSessions(bot.id, roomId).map(session => ({
      session_id: String(session.id || '').slice(0, 8),
      engine: session.engine,
      status: session.status || 'idle',
      origin_message_id: session.origin_message_id || null,
      work_summary: session.work_summary || null,
      pending_requests: session.pending_input?.length ? session.pending_input : undefined,
    }));
  }

  listAllRoomSessions(roomId, memberNameById) {
    const list = this.platform.executions.activeAllRoomSessions?.(roomId) || [];
    return list.slice(0, 12).map(session => {
      const ownerId = session.owner?.id || session.bot_id || null;
      return {
        session_id: String(session.id || '').slice(0, 8),
        owner_bot_id: ownerId,
        owner_name: (ownerId && memberNameById?.get(ownerId)) || ownerId,
        engine: session.engine,
        status: session.status || 'idle',
        ...(session.task_id ? { task_id: String(session.task_id).slice(0, 8) } : {}),
        ...(session.work_summary ? { work_summary: session.work_summary } : {}),
      };
    });
  }

  leadBotIdForRoom(room) {
    if (!room || room.mode !== 'group') return null;
    if (room.lead_bot_id) return room.lead_bot_id;
    for (const memberId of (room.members || [])) {
      if (memberId === 'user') continue;
      const memberBot = this.platform.store.get('platform-bots', memberId);
      if (memberBot?.built_in_role?.id === groupLeadRole) return memberId;
    }
    return null;
  }

  enqueue(inbox, bot, roomId, routes) {
    if (!routes?.length || this.runtime.closed || this.runtime.draining || this.platform.draining) return;
    const key = recordKey(bot.id, roomId);
    if (this.active.has(key)) return;

    const batch = routes.slice(0, MAX_BATCH_SIZE);
    const controller = new AbortController();
    const entry = { key, botId: bot.id, roomId, controller, done: null };
    const roomRecord = this.platform.store.get('rooms', roomId);
    const liveBotRecord = this.platform.store.get('platform-bots', bot.id) || bot;
    const isAutoNaming = Boolean(
      roomRecord && roomRecord.mode === 'group' && roomRecord.id !== botMaintenanceRoomId &&
      (roomRecord.lead_bot_id === bot.id || liveBotRecord.built_in_role?.id === groupLeadRole) &&
      roomRecord.auto_title_pending,
    );
    this.runtime.setLiveActivity?.(bot.id, roomId, {
      phase: 'fast_read',
      text: isAutoNaming ? '正在理解需求并命名群聊' : '正在查看消息',
    });
    entry.done = this.runBatch(inbox, bot, roomId, batch, controller)
      .catch(error => {
        this.runtime.emit('fast_read.error', {
          bot_id: bot.id,
          room_id: roomId,
          ...this.runtime.clean.error({ code: error.code, message: error.message, status: error.status }),
        });
      })
      .finally(() => {
        this.active.delete(key);
        this.runtime.clearLiveActivity?.(bot.id, roomId, ['fast_read']);
        if (!this.runtime.closed && !this.runtime.draining) this.runtime.wake();
      });
    this.active.set(key, entry);
  }

  async runBatch(inbox, bot, roomId, batch, controller) {
    const actor = botRef(bot.id);
    const space = { kind: 'room', id: roomId };
    const botVersion = bot.control?.control_version;
    const fastReadRunId = randomUUID();
    const eventIds = batch.map(route => route.event_id);
    const conversationId = keyOf('fast_read', bot.id, roomId);
    const context = () => ({
      actor,
      execution_actor: actor,
      controls: [{ target: actor, control_version: botVersion }],
      submitted_by: actor,
      signal: controller.signal,
      origin: {
        bot_id: bot.id,
        conversation_id: conversationId,
        conversation_kind: 'fast_read',
        run_id: fastReadRunId,
        event_ids: eventIds,
        space,
      },
    });
    const check = () => {
      controller.signal.throwIfAborted();
      if (this.runtime.closed) throw runtimeFailure('runtime_closed', 'The Bot runtime is closing', 503);
      if (this.runtime.draining || this.platform.draining)
        throw runtimeFailure('updating', 'Fast-read intake is paused for the update window', 503);
      const currentBot = this.platform.getBot(bot.id);
      if (!currentBot.enabled || currentBot.control?.control_version !== botVersion)
        throw runtimeFailure('bot_paused', 'The Bot is paused', 409);
      if (!this.platform.canReadSpace(actor, space, { actor }))
        throw runtimeFailure('access_revoked', 'Room access was revoked', 403);
      this.platform.assertRunAllowed(context());
    };

    try {
      await this.runtime.checkInstallation();
      check();

      const room = this.platform.room.room(roomId, bot.id);
      const liveBot = this.platform.store.get('platform-bots', bot.id) || bot;
      const batchSequences = batch.map(route => route.event?.sequence).filter(Number.isSafeInteger);
      const latestEnd = Math.max(this.platform.room.observationEnd(roomId, bot.id), ...batchSequences);
      const snapshot = this.platform.room.publicHistory(roomId, bot.id, latestEnd);

      const isGroupLead = room.mode === 'group' && room.id !== botMaintenanceRoomId && (
        room.lead_bot_id === bot.id || liveBot.built_in_role?.id === groupLeadRole
      );
      const needsRoomTitle = isGroupLead && room.auto_title_pending === true;
      const userMessageIds = new Set();
      for (const msg of snapshot.messages) if (msg.senderId === 'user') userMessageIds.add(msg.id);
      for (const route of batch) if (route.event?.author?.kind === 'user') userMessageIds.add(route.event_id);
      const namingContext = needsRoomTitle
        ? { needsRoomTitle, allowDeferNaming: userMessageIds.size <= 1 }
        : null;

      // Deterministic structural fast-paths: rely strictly on unambiguous structured routing fields
      // (direct @mentions, reply_to, prompt_response, task/step owner); never silently swallow
      // unmentioned pure-details internal handoffs or active-main coordination updates.
      const selfMainJobEarly = this.runtime.activeRoomMainJob?.(bot.id, roomId) || null;
      if (!namingContext) {
        const msgById = new Map(snapshot.messages.map(msg => [msg.id, msg]));
        const activeSessions = this.listActiveSessions(bot, roomId);
        const roomTasks = this.platform.tasks?.listForRoom?.(roomId) || [];
        const { directMainIds, directFromUser, allDirectedToOthers } = classifyBatchTargets(batch, bot.id, msgById, roomTasks);
        if (directMainIds.size > 0 && !selfMainJobEarly) {
          const fastDecisions = new Map();
          const activity = directFromUser ? '正在查看你的消息' : '正在承接同伴交接';
          for (const id of eventIds) {
            fastDecisions.set(id, directMainIds.has(id)
              ? { route: 'main', activity, fallback: false }
              : { route: 'quiet', activity: null, fallback: false });
          }
          await this.commitDecisions(inbox, bot, room, batch, fastDecisions, null, check);
          return;
        }
        if (allDirectedToOthers && activeSessions.length === 0 && !selfMainJobEarly) {
          const quietDecisions = new Map(eventIds.map(id => [id, { route: 'quiet', activity: null, fallback: false }]));
          await this.commitDecisions(inbox, bot, room, batch, quietDecisions, null, check);
          return;
        }
      }

      // Lead-first T+0 stagger: when a specialist evaluates an unmentioned room message while the room's
      // group-lead fast_read is currently running, wait briefly (<=4s) for the lead to commit so this
      // specialist sees the updated live room presence instead of racing from an empty snapshot.
      const leadBotId = this.leadBotIdForRoom(room);
      if (!isGroupLead && leadBotId && leadBotId !== bot.id) {
        const directlyAddressed = batch.some(route => (route.event?.mentions || []).includes(bot.id));
        const leadEntry = !directlyAddressed ? this.active.get(recordKey(leadBotId, roomId)) : null;
        if (leadEntry?.done) {
          await Promise.race([
            leadEntry.done.catch(() => {}),
            new Promise(resolveWait => setTimeout(resolveWait, 4000)),
          ]);
          check();
        }
      }

      const resolved = this.platform.models.resolveForBot(bot, 'fast_read');
      const blocker = this.platform.modelAccessBlocker(actor, resolved?.connection_id);
      if (!resolved || blocker) {
        return await this.commitFallback(inbox, bot, roomId, batch, check,
          blocker?.message || 'Fast-read model is unavailable', blocker?.code || 'connection_unconfigured',
          blocker?.code === 'model_grant_required' ? permissionFallback('preflight', resolved.connection_id) : null);
      }

      const modelSelection = bindModel(this.runtime.model, resolved, 'fast_read');
      const model = boundModel(this.runtime.model, modelSelection);

      const existingGroupNames = needsRoomTitle
        ? this.platform.store.list('rooms')
            .filter(item => item.mode === 'group' && item.id !== roomId && item.name)
            .map(item => item.name)
            .slice(0, 40)
        : [];

      const currentUserName = userDisplayName(this.platform.dataRoot);
      const members = [...(room.members || [])].sort((a, b) => (a === 'user' ? -1 : b === 'user' ? 1 : a.localeCompare(b))).map(memberId => {
        if (memberId === 'user') return { id: 'user', kind: 'user', name: currentUserName };
        const memberBot = this.platform.store.get('platform-bots', memberId);
        return {
          id: memberId,
          kind: 'bot',
          name: memberBot?.name || memberId,
          role: memberBot?.built_in_role?.id || 'default',
        };
      });
      const selfRole = liveBot.built_in_role?.id || 'default';
      const selfDuty = defaultPublicDuty(liveBot) || '';
      const rawInstructions = readBotInstructions(this.platform.dataRoot, liveBot) || '';
      const memoryTopics = listBotMemoryItems(this.platform.dataRoot, liveBot.id).slice(0, 8).map(item => item.item_id);
      const systemMessage = {
        role: 'system',
        timestamp: Date.parse(room.createdAt) || 0,
        content: buildFastReadSystemPrompt({
          bot: liveBot,
          role: selfRole,
          duty: selfDuty,
          instructions: rawInstructions.slice(0, 320),
          memoryTopics,
        }),
      };
      const summaryThrough = snapshot.summary?.through ?? null;
      const prefix = snapshot.summary
        ? [textMessage({
            type: 'derived_history',
            room: roomId,
            covered_through: snapshot.summary.through,
            text: snapshot.summary.summary,
          }, snapshot.summary.time)]
        : [];
      const pendingSet = new Set(eventIds);
      const compactEventForFastRead = ev => {
        const limit = pendingSet.has(ev.id) ? 260 : 100;
        const next = { ...ev };
        if (typeof next.text === 'string' && next.text.length > limit) {
          next.text = `${next.text.slice(0, limit)}…`;
        }
        if (typeof next.details === 'string' && next.details.length > limit) {
          next.details = `${next.details.slice(0, limit)}…`;
        }
        return next;
      };
      const rawHistoryEvents = snapshot.messages.map(roomEvent);
      const seenPublicIds = new Set(rawHistoryEvents.map(ev => ev.id));
      for (const route of batch) {
        if (!seenPublicIds.has(route.event_id) && route.event) {
          rawHistoryEvents.push(route.event);
          seenPublicIds.add(route.event_id);
        }
      }
      // Keep at most the 1 immediately preceding non-pending message (concise) plus all pending messages.
      const firstPendingIdx = rawHistoryEvents.findIndex(ev => pendingSet.has(ev.id));
      const sliceStart = firstPendingIdx > 1 ? firstPendingIdx - 1 : 0;
      const publicMessages = rawHistoryEvents.slice(sliceStart).map(ev => ({
        ...roomChatMessage(compactEventForFastRead(ev), currentUserName, { includeDetails: pendingSet.has(ev.id) }),
        public_event_id: ev.id,
      }));
      const activeSessions = selfRole === eggbotRole ? [] : this.listActiveSessions(bot, roomId);
      const roomTasks = selfRole === eggbotRole
        ? []
        : (this.platform.tasks?.listForRoom(roomId) || [])
            .filter(t => ['active', 'waiting', 'cooling_down', 'waiting_workspace', 'awaiting_user'].includes(t.status));
      const memberNameById = new Map(members.map(member => [member.id, member.name]));
      const roomLiveBots = (this.runtime.roomLivePresence?.(roomId) || []);
      const selfMainPresence = roomLiveBots.find(item => item.bot_id === bot.id && item.active_main) || null;
      const peerLiveBots = roomLiveBots.filter(item => item.bot_id !== bot.id);
      const allRoomSessions = this.listAllRoomSessions(roomId, memberNameById);
      const recentRoomActs = (this.platform.recentRoomActivities?.(roomId, 0) || [])
        .slice(-6)
        .map(item => ({
          actor_id: item.actor_id,
          actor_name: item.actor_name,
          tool: item.tool,
          ...(item.engine ? { engine: item.engine } : {}),
          summary: item.summary,
          status: item.status,
        }));
      const roomLiveState = (peerLiveBots.length || allRoomSessions.length || recentRoomActs.length)
        ? {
            ...(peerLiveBots.length ? { active_bots: peerLiveBots } : {}),
            ...(allRoomSessions.length ? { room_sessions: allRoomSessions } : {}),
            ...(recentRoomActs.length ? { recent_activities: recentRoomActs } : {}),
          }
        : null;
      const pendingMentions = {};
      for (const route of batch) {
        const mentionIds = route.event?.mentions || [];
        if (mentionIds.length) {
          pendingMentions[route.event_id] = mentionIds.map(id => ({ id, name: memberNameById.get(id) || id }));
        }
      }
      const hasSpecialistMember = members.some(m => m.kind === 'bot' && m.role !== groupLeadRole && m.role !== eggbotRole);
      const isNewEmptyGroup = room.mode === 'group'
        && room.id !== botMaintenanceRoomId
        && !room.origin_room
        && !hasSpecialistMember
        && rawHistoryEvents.length <= 4;
      const roomMemberIdSet = new Set(members.map(m => m.id));
      const availableTeamBots = isNewEmptyGroup && (selfRole === eggbotRole || selfRole === groupLeadRole)
        ? (this.platform.store.list('platform-bots') || [])
            .filter(b => b && !b.archivedAt && b.enabled !== false && !roomMemberIdSet.has(b.id)
              && (b.built_in_role?.id || 'default') !== groupLeadRole && b.built_in_role?.id !== eggbotRole)
            .slice(0, 16)
            .map(b => ({
              id: b.id,
              name: b.name || b.id,
              duty: (b.public_duty || defaultPublicDuty(b) || '').slice(0, 64),
            }))
        : [];
      const tail = textMessage({
        type: 'fast_read_batch',
        self: {
          id: liveBot.id,
          name: liveBot.name,
          role: selfRole,
        },
        room: {
          id: room.id,
          name: room.name || room.id,
          ...(isNewEmptyGroup ? { is_new_group: true } : {}),
          ...(availableTeamBots.length ? { available_team_bots: availableTeamBots } : {}),
          ...(room.workspace?.name || room.workspace?.path ? { workspace: room.workspace.name || room.workspace.path } : {}),
        },
        members,
        pending_message_ids: eventIds,
        ...(Object.keys(pendingMentions).length ? { pending_mentions: pendingMentions } : {}),
        ...(activeSessions.length ? { active_sessions: activeSessions } : {}),
        ...(roomLiveState ? { room_live_state: roomLiveState } : {}),
        ...(selfMainPresence ? { self_main_active: { phase: selfMainPresence.phase, text: selfMainPresence.text } } : {}),
        ...(roomTasks.length ? {
          room_tasks: roomTasks.map(task => ({
            id: String(task.id).slice(0, 8),
            title: task.title,
            intent: task.intent || 'inquiry',
            status: task.status,
            ...(task.status_label ? { status_label: task.status_label } : {}),
            ...(task.runtime_status ? { runtime_status: task.runtime_status } : {}),
            owner_bot_id: task.owner_bot_id,
            progress: task.progress,
            steps: task.steps.map(s => ({ id: s.id, title: s.title, owner: s.owner, status: s.status })),
          })),
        } : {}),
        ...(namingContext ? {
          auto_naming: {
            needs_room_title: needsRoomTitle,
            allow_defer_naming: namingContext.allowDeferNaming,
            ...(room.workspace?.name || room.workspace?.path ? { workspace: room.workspace.name || room.workspace.path } : {}),
            ...(existingGroupNames.length ? { existing_group_names: existingGroupNames } : {}),
          },
        } : {}),
      });

      const maxTokens = Math.max(128, Math.min(model.maxTokens, Math.floor(model.contextWindow * 0.25), Math.max(512, eventIds.length * 160 + 256)));
      const physicalBudget = Math.floor(model.contextWindow * 0.85);
      const inputBudget = Math.max(1024, Math.min(physicalBudget, model.contextWindow - maxTokens - 512));
      let keptPrefix = prefix;
      let keptPublic = publicMessages;
      const isPending = message => pendingSet.has(message.public_event_id);
      while (contextTokens([systemMessage, ...keptPrefix, ...keptPublic, tail]) > inputBudget) {
        const nonPendingCount = keptPublic.findIndex(isPending);
        const removable = nonPendingCount === -1 ? keptPublic.length : nonPendingCount;
        if (removable > 0) {
          const dropCount = Math.max(1, Math.floor(removable / 2));
          keptPublic = keptPublic.slice(dropCount);
          continue;
        }
        if (keptPrefix.length) {
          keptPrefix = [];
          continue;
        }
        const originals = keptPublic.filter(isPending);
        if (originals.length < keptPublic.length) {
          keptPublic = originals;
          continue;
        }
        if (batch.length === 1) throw runtimeFailure('context_limit', 'The room message and execution context exceed the model window', 413);
        return this.runBatch(inbox, bot, roomId, batch.slice(0, Math.ceil(batch.length / 2)), controller);
      }
      const messages = [systemMessage, ...keptPrefix, ...keptPublic, tail];

      const priorState = inbox.store.getRecord(R.fastRead, roomId);
      let cacheSessionId;
      if (['openai-codex-responses', 'openai-responses'].includes(model.api)) {
        // Per-Bot prompt_cache_key: keeps each Bot's unique fast_read system prompt warm
        // across its own rooms without cross-Bot sharing or cross-Bot serialization.
        cacheSessionId = `summon-fast-read-${bot.id}`;
      }
      // Serialize concurrent fast_read calls only for the SAME Bot sharing its own sticky cacheSessionId.
      let releaseCacheSlot = null;
      if (cacheSessionId) {
        const prev = this.cacheChains.get(cacheSessionId) || Promise.resolve();
        let doneSlot;
        const next = new Promise(r => { doneSlot = r; });
        const tailChain = prev.then(() => next);
        this.cacheChains.set(cacheSessionId, tailChain);
        releaseCacheSlot = () => {
          if (this.cacheChains.get(cacheSessionId) === tailChain) this.cacheChains.delete(cacheSessionId);
          doneSlot();
        };
        try {
          await Promise.race([
            prev,
            new Promise((_, rejectAbort) => {
              if (controller.signal.aborted) rejectAbort(controller.signal.reason || runtimeFailure('cancelled', 'Cancelled', 409));
              else controller.signal.addEventListener('abort', () => rejectAbort(controller.signal.reason || runtimeFailure('cancelled', 'Cancelled', 409)), { once: true });
            }),
          ]);
          check();
        } catch (waitErr) {
          releaseCacheSlot();
          throw waitErr;
        }
      }
      const cachePoint = keptPublic.at(-1);
      const roomCache = cachePoint
        ? {
            current: cachePoint.content[0].text,
            throughMessageId: cachePoint.public_event_id,
            previous: keptPublic.find(message => message.public_event_id === priorState?.cache_through_message_id)?.content[0].text,
          }
        : undefined;

      check();
      const estimate = contextTokens(messages);
      const lease = this.platform.acquireModel(context(), { reserve_tokens: estimate + maxTokens });
      let beforeFetchError = null;
      let answer;
      try {
        const stream = this.runtime.engine.provider.stream(model, { messages }, {
          signal: controller.signal,
          maxTokens,
          timeoutMs: FAST_READ_TIMEOUT_MS,
          reasoning: modelSelection.thinking_level ?? 'off',
          roomCache,
          cacheSessionId,
          usageContext: {
            purpose: 'fast_read',
            botId: bot.id,
            roomId,
            sessionId: conversationId,
            runId: fastReadRunId,
            chargeAccount: 'host',
            hostUsageId: lease.id,
            submittedBy: actor,
          },
          beforeFetch: async () => {
            try {
              await this.runtime.checkInstallation();
              check();
              if (!this.platform.canUseModel(actor, modelSelection.connection_id)) {
                throw runtimeFailure('connection_forbidden', 'The fast-read model connection is no longer authorized', 403,
                  permissionFallback('before_fetch', modelSelection.connection_id));
              }
              boundModel(this.runtime.model, modelSelection);
            } catch (error) {
              beforeFetchError = error;
              throw error;
            }
          },
        });
        answer = await stream.result();
        const tokens = answer?.generationBudget?.input == null || answer?.generationBudget?.output == null
          ? undefined
          : answer.generationBudget.input + answer.generationBudget.output;
        lease.finish({ tokens, outcome: answer?.stopReason || 'unknown' });
      } catch (error) {
        lease.finish({ outcome: 'failed' });
        throw beforeFetchError || error;
      } finally {
        releaseCacheSlot?.();
      }

      if (beforeFetchError) throw beforeFetchError;
      check();
      if (answer?.stopReason !== 'stop') {
        throw runtimeFailure('fast_read_model_error', answer?.errorMessage || 'Fast-read model did not finish cleanly', 503);
      }

      const parsed = parseFastReadResponse(answer, eventIds, namingContext);
      if (parsed.mainDirective && selfMainPresence) {
        for (const route of batch) {
          if (route.event?.author?.id === 'user' || route.event?.senderId === 'user') {
            this.platform.room?.ackMessage?.(roomId, route.event_id, bot.id, '收到');
          }
        }
        this.runtime.applyFastReadDirective?.(bot.id, roomId, {
          action: parsed.mainDirective.action,
          reason: parsed.mainDirective.reason,
          source: 'fast_read_message',
        });
      }
      await this.commitDecisions(inbox, bot, room, batch, parsed.decisions, answer.roomCacheThroughMessageId, check, parsed.reason, null, parsed.naming);
    } catch (error) {
      const code = error.code || 'fast_read_error';
      if (code === 'access_revoked' || code === 'room_forbidden') {
        if (!this.platform.canReadSpace(actor, space, { actor })) {
          this.runtime.discard(inbox, batch, 'access_revoked');
        }
        return;
      }
      if (controller.signal.aborted || ['bot_paused', 'updating', 'runtime_closed', 'cancelled'].includes(code)) {
        return;
      }
      try {
        await this.commitFallback(inbox, bot, roomId, batch, check, error.message || 'Fast-read failed', code,
          code === 'connection_forbidden' && error.details?.stage === 'before_fetch' ? error.details : null);
      } catch (commitError) {
        if (!controller.signal.aborted && !['bot_paused', 'updating', 'runtime_closed', 'access_revoked', 'room_forbidden'].includes(commitError.code)) {
          throw commitError;
        }
      }
    }
  }

  async commitFallback(inbox, bot, roomId, batch, check, message, code, diagnostic = null) {
    const decisions = fallbackDecisions(batch.map(route => route.event_id));
    const room = { id: roomId, name: roomId };
    await this.commitDecisions(inbox, bot, room, batch, decisions, null, check, `${code}: ${message}`, diagnostic);
  }

  async commitDecisions(inbox, bot, room, batch, decisions, cacheThroughMessageId, check, fallbackReason = null, diagnostic = null, naming = null) {
    const roomId = room.id;
    check();

    const quietEventIds = [];
    const mainEventIds = [];
    const fallbackEventIds = [];
    let maxSeqRoute = null;
    let maxQuietPos = null;
    let plannedActivity = null;

    inbox.store.transaction(() => {
      for (const route of batch) {
        const live = inbox.store.getRecord(R.route, route.id);
        if (!live || live.state !== 'pending' || live.run_id || live.fast_read_decision) continue;
        const seq = route.event?.sequence ?? 0;
        if (!maxSeqRoute || seq > (maxSeqRoute.event?.sequence ?? 0)) maxSeqRoute = route;
        const decision = decisions.get(route.event_id) || { route: 'main', activity: null, fallback: true };
        if (decision.route === 'quiet') {
          inbox.store.putRecord(R.route, {
            ...live,
            state: 'processed',
            fast_read_decision: 'quiet',
            processed_at: now(),
          });
          quietEventIds.push(route.event_id);
          if (Number.isSafeInteger(seq) && (!maxQuietPos || seq > maxQuietPos.sequence)) {
            maxQuietPos = { id: route.event_id, sequence: seq };
          }
        } else {
          inbox.store.putRecord(R.route, {
            ...live,
            fast_read_decision: 'main',
            ...(decision.fallback ? { fast_read_fallback: true } : {}),
            ...(decision.fallback && diagnostic ? { fast_read_diagnostic: diagnostic } : {}),
            fast_read_at: now(),
          });
          mainEventIds.push(route.event_id);
          if (decision.activity) plannedActivity = decision.activity;
          if (decision.fallback) fallbackEventIds.push(route.event_id);
        }
      }
      const prior = inbox.store.getRecord(R.fastRead, roomId);
      const maxSeq = maxSeqRoute?.event?.sequence ?? 0;
      const nextSeq = Math.max(prior?.read_through_sequence ?? 0, maxSeq);
      const nextId = maxSeq > (prior?.read_through_sequence ?? 0)
        ? maxSeqRoute.event_id
        : (prior?.read_through_id ?? maxSeqRoute?.event_id ?? null);
      inbox.store.putRecord(R.fastRead, {
        ...prior,
        id: roomId,
        bot_id: bot.id,
        room_id: roomId,
        read_through_id: nextId,
        read_through_sequence: nextSeq,
        cache_through_message_id: cacheThroughMessageId ?? prior?.cache_through_message_id ?? null,
        updated_at: now(),
      });
    });

    if (naming && (naming.roomTitle || naming.leadName)) {
      try {
        this.platform.applyAutoGroupNaming?.(roomId, bot.id, naming);
      } catch {}
    }

    if (mainEventIds.length) {
      for (const eventId of mainEventIds) {
        this.platform.room?.ackMessage?.(roomId, eventId, bot.id, '收到');
      }
      this.runtime.setLiveActivity?.(bot.id, roomId, {
        phase: 'planned',
        text: plannedActivity || '正在分析需求',
      });
    } else {
      this.runtime.clearLiveActivity?.(bot.id, roomId, ['fast_read']);
    }

    if (quietEventIds.length) {
      this.runtime.consumeDeliveries(inbox, quietEventIds);
      if (maxQuietPos) {
        this.platform.deliveries.advanceObservationQuiet(bot.id, roomId, maxQuietPos, quietEventIds);
      } else {
        this.platform.deliveries.releaseSuspendedObservation(bot.id, roomId, quietEventIds);
      }
      const base = this.platform.store.get(wakeupRecords, keyOf('room_base', bot.id, roomId));
      if (base?.observation && base.enabled && base.member_active !== false && !base.observation.pending) {
        this.platform.deliveries.queueDueObservation(base);
      }
    }

    this.runtime.emit('fast_read.completed', {
      bot_id: bot.id,
      room_id: roomId,
      quiet: quietEventIds.length,
      main: mainEventIds.length,
      fallback: fallbackEventIds.length,
    });
    if (fallbackEventIds.length) {
      this.runtime.emit('fast_read.fallback', {
        bot_id: bot.id,
        room_id: roomId,
        event_ids: fallbackEventIds,
        reason: fallbackReason || 'incomplete_fields',
      });
    }
  }

  isActive(botId, roomId) {
    return this.active.has(recordKey(botId, roomId));
  }

  isActiveBot(botId) {
    for (const entry of this.active.values()) {
      if (entry.botId === botId) return true;
    }
    return false;
  }

  isActiveRoom(roomId) {
    for (const entry of this.active.values()) {
      if (entry.roomId === roomId) return true;
    }
    return false;
  }

  stopBot(botId) {
    const entries = [...this.active.values(), ...this.watching.values()].filter(entry => entry.botId === botId);
    for (const entry of entries) entry.controller.abort(runtimeFailure('bot_paused', 'Bot was explicitly stopped', 409));
    return Promise.allSettled(entries.map(entry => entry.done));
  }

  stopRoom(roomId) {
    const entries = [...this.active.values(), ...this.watching.values()].filter(entry => entry.roomId === roomId);
    for (const entry of entries) entry.controller.abort(runtimeFailure('execution_interrupted', 'Room was archived or stopped', 409));
    return Promise.allSettled(entries.map(entry => entry.done));
  }

  drainActive() {
    return [...this.active.values()].map(entry => ({
      id: entry.key,
      kind: 'fast_read',
      bot_id: entry.botId,
      room_id: entry.roomId,
      status: 'running',
    }));
  }

  async close() {
    const entries = [...this.active.values(), ...this.watching.values()];
    for (const entry of entries) entry.controller.abort(runtimeFailure('runtime_closed', 'Bot runtime is closing', 503));
    await Promise.allSettled(entries.map(entry => entry.done));
  }
}
