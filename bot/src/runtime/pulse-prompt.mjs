import { roleNames, defaultPublicDuty } from '../../../capabilities/bot-management/roles.mjs';
import { readBotInstructions, listBotPrivateMemoryCatalog } from '../../../capabilities/bot-management/folders.mjs';
import { summarizeMemoryCatalog } from '../../../capabilities/memory/store.mjs';
import { textMessage } from '../context/projection.mjs';
import { randomUUID } from 'node:crypto';
import { keyOf } from '../../../capabilities/platform/contract.mjs';

function buildGlanceSystemPrompt(bot) {
  const roleId = bot.built_in_role?.id || 'default';
  const roleLabel = roleNames[roleId] || roleId;
  const duty = bot.public_duty || defaultPublicDuty(bot) || '';
  const instructions = bot._instructions || '';
  return [
    `你是 ${bot.name}（Bot ID: ${bot.id}，角色：${roleLabel}）的「便宜睁眼决策器（PulseGlance）」。`,
    ...(duty ? [`你的核心职责：${duty}`] : []),
    ...(instructions ? [`你的风格边界：${instructions}`] : []),
    '',
    '你的任务：用极低成本扫一眼刚刚触发你的张力卡片（`tension`）、原群最新几条进展（`recent_room_tail`，用于核查是否已被用户或同伴解决/叫停）以及脱敏跨群近况（`recent_pulse`），只输出一个紧凑决策 JSON：',
    '- `"action": "sleep"` — 无需行动（若原群已经解决、用户已改口、张力已过期、或目录/能力变动无需人工干预，填写 `resolve_reason` 静默结案）；',
    '- `"action": "defer"` — 暂时不动，主动等待某个时间点或外部条件（填写 `next_check_minutes`，可选填 `wait_reason` 和 `reactivation_conditions`）；',
    '- `"action": "reflect"` — 遇到跨经历关联、新能力机会、反例或重要未解假设，请求一次只读独立反思（`ReflectionRuntime`），不直接发言或派重型工作；',
    '- `"action": "wake_main"` — 确有实质行动要做，指定 `mode` 与清晰的 `brief`：',
    '  - `mode: "private"`：在私有后台空间执行查证（如 `web_search`）、引擎体检、用 `record_memory` 把单项目规矩写入项目活规矩板或把跨项目避坑写进 `host-experience.md`、把长青手册合并进 `knowledge/`，或核实后对确需用户拍板的大事（新建/停用专员、拆新群、改付费/红线策略）调 `summon_manage_field(action:"record_idea")` 递交建议卡；',
    '  - `mode: "room"`：需要直接进群面向用户自然说话（例如首次冷启动破冰、随身陪伴提醒、或已完成确认需直接回复原群）。',
    '',
    '判断原则：',
    '1. 宁静优先：如果 `recent_pulse` 提示用户此刻不宜打扰（如 `prefer_quiet_non_urgent`），非紧急事项优先 `defer` 或 `sleep`；',
    '2. 新鲜度第一：如果 `recent_room_tail` 显示用户或同伴已经解决、改主意或叫停，直接 `sleep` 并填 `resolve_reason` 静默消解；若 `recent_room_tail_meta.has_older` 为 true 且需核对更早上下文，直接调 `read` 回查原群历史；',
    '3. 对于 `host.onboarding` 首次破冰张力，若维护群尚无破冰欢迎消息，直接选 `wake_main` + `mode: "room"`；',
    '4. 对于 `capability` 目录变动，若自动探测已完成且没有实际故障或值得立刻验证的新引擎/新技能，直接 `sleep` + `resolve_reason` 静默结案，绝不惊动用户；若出现了可能改善历史未解问题的新能力，可选 `reflect` 交由独立反思关联历史案例；',
    '5. 对于 `external.watch` 需查外部源的张力，优先选 `wake_main` + `mode: "private"` 去后台查证，切勿在未核实前直接进群打扰；',
    '6. 对于 `team.reflect` 反思种子，若存在可沉淀的交付自检/项目约定/本机避坑，或可能确需用户拍板新建专员/拆新群/重大调整，选 `wake_main` + `mode: "private"` 让主对话查证后直接落盘或调 `record_idea` 递卡；若无可处理项，直接 `sleep` + `resolve_reason` 静默结案；',
    '7. 对于 `speed:quota:*` 加速额度张力（`tension.meta.speed_quota_context`）：结合所有额度窗口的剩余百分比、重置时间、数据是否陈旧（`stale`）、重置卡数量与到期时间（`reset_credits` 单独判断，绝不并入窗口百分比）、窗口内消耗速率、共用同一额度池的加速群数、`recent_room_tail` 中用户透露的日程/截止日/留额度打算，以及 `keep_on_ack`（用户已选过保持开启时若风险未明显升级则不反复打扰）综合裁决：若短窗口很快自然重置且长窗口充裕、或当前无实质风险，直接选 `sleep`；若当下无需打扰但临近自然重置/重置卡临期/长任务节点值得再看一眼，选 `defer` 并按自然节点填 `next_check_minutes`（复查时间绝不会自动关加速）；若确有需要提醒用户，选 `wake_main` + `mode: "private"` 并在 `brief` 中说明核查实时额度后应调 `summon_manage_settings(action:"publish_inference_speed_advice")` 写闪电面板建议（`surface:"panel"`）或仅在确需用户决定时发仅用户可见建议卡（`surface:"private_card"`）。严禁自动关闭加速或自动兑换重置卡。',
    '',
    '严格只输出单个合法 JSON 对象（不要 Markdown 代码块或任何解释）：',
    '{"action":"sleep"|"defer"|"reflect"|"wake_main","mode":"private"|"room","next_check_minutes":45,"wait_reason":"","reactivation_conditions":[],"resolve_reason":"","brief":""}',
  ].join('\n');
}

export function buildGlancePrompt(glance, bot, event, tension) {
  const liveBot = glance.platform.store.get('platform-bots', bot.id) || bot;
  const instructions = readBotInstructions(glance.platform.dataRoot, liveBot) || '';
  const privateMemoryIndex = listBotPrivateMemoryCatalog(glance.platform.dataRoot, liveBot.id);
  const freshnessResult = glance.collectFreshnessTail(tension, bot.id);
  const freshnessTail = freshnessResult.items;
  const freshnessMeta = freshnessResult.meta;
  const recentPulse = glance.platform.field?.readRecentPulse?.() || [];
  const capabilityMap = glance.platform.capabilityProfile?.compactCapabilityMap?.(glance.platform) || null;
  const hostExperienceIndex = summarizeMemoryCatalog(glance.platform.dataRoot, 'host_experience');
  const projectMemoryIndex = tension.room_id ? summarizeMemoryCatalog(glance.platform.dataRoot, 'room', { roomId: tension.room_id }) : null;
  const tensionRoomName = tension.room_id ? (glance.platform.store.get('rooms', tension.room_id)?.name || '') : '';
  const allEvidenceRefs = Array.isArray(tension.evidence_refs) ? tension.evidence_refs : [];
  const budgetSnapshot = glance.platform.resources?.autonomousBudgetSnapshot?.({
    settings: glance.platform.nerves?.readProactiveSettings?.(),
  }) || null;

  const sanitizeUuidStr = value => String(value || '').replace(/\b([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '$1');
  const cleanMeta = tension.meta && typeof tension.meta === 'object'
    ? (() => {
        const { room_id: _droppedRoomId, ...rest } = tension.meta;
        return Object.keys(rest).length ? rest : undefined;
      })()
    : undefined;
  const readRevision = tension.revision;
  const payload = {
    type: 'pulse_glance',
    now: new Date().toISOString(),
    trigger: event.trigger_type || 'field',
    self: {
      id: liveBot.id,
      name: liveBot.name,
      role: liveBot.built_in_role?.id || 'default',
      ...(privateMemoryIndex.length ? { private_memory_index: privateMemoryIndex } : {}),
    },
    tension: {
      id: tension.id,
      revision: tension.revision,
      evidence_version: tension.evidence_version || 1,
      processed_evidence_version: tension.processed_evidence_version || 0,
      domain: tension.domain,
      tension_type: tension.tension_type || 'action',
      subject: sanitizeUuidStr(tension.subject),
      summary: tension.summary,
      status: tension.status,
      ...(tensionRoomName ? { room_name: tensionRoomName } : {}),
      ...(tension.room_id ? { room_id: tension.room_id, room_short_id: String(tension.room_id).slice(0, 8) } : {}),
      deliverable: tension.deliverable,
      delivery_owner: tension.delivery_owner,
      contributions: tension.contributions || [],
      evidence_refs_total: allEvidenceRefs.length,
      evidence_refs: allEvidenceRefs.slice(-24),
      ...(tension.wait_reason ? { wait_reason: tension.wait_reason } : {}),
      ...(Array.isArray(tension.reactivation_conditions) && tension.reactivation_conditions.length ? { reactivation_conditions: tension.reactivation_conditions } : {}),
      ...(Array.isArray(tension.pending_reactivation_signals) && tension.pending_reactivation_signals.length ? { pending_reactivation_signals: tension.pending_reactivation_signals } : {}),
      needs_external_check: Boolean(tension.needs_external_check),
      check_hint: tension.check_hint || null,
      no_progress_count: tension.check_state?.no_progress_count || 0,
      energy: tension.energy,
      ...(cleanMeta ? { meta: cleanMeta } : {}),
    },
    ...(freshnessTail.length ? { recent_room_tail: freshnessTail } : {}),
    ...(freshnessMeta ? { recent_room_tail_meta: freshnessMeta } : {}),
    ...(recentPulse.length ? { recent_pulse: recentPulse } : {}),
    ...(capabilityMap ? { capabilities_summary: capabilityMap } : {}),
    ...(projectMemoryIndex?.exists ? { project_memory_index: projectMemoryIndex } : {}),
    ...(hostExperienceIndex?.exists ? { host_experience_index: hostExperienceIndex } : {}),
    ...(budgetSnapshot ? { budget_hint: budgetSnapshot } : {}),
  };

  const messages = [
    { role: 'system', timestamp: 0, content: buildGlanceSystemPrompt({ ...liveBot, _instructions: instructions }) },
    textMessage(payload),
  ];
  return { readRevision, messages };
}

export function reserveGlanceBudget({ glance, bot, route, tension, actor }) {
  const l4Shadow = glance.platform.nerves?.readProactiveSettings?.()?.l4_shadow_enabled === true;
  const runId = randomUUID();
  const convId = keyOf('pulse_glance', bot.id, tension.id);
  const lease = glance.platform.acquireModel({
    actor,
    execution_actor: actor,
    submitted_by: actor,
    origin: {
      bot_id: bot.id,
      conversation_id: convId,
      conversation_kind: 'fast_read',
      run_id: runId,
      event_ids: [route.event_id],
      space: tension.room_id && glance.platform.canReadSpace(actor, { kind: 'room', id: tension.room_id })
        ? { kind: 'room', id: tension.room_id }
        : { kind: 'bot', id: bot.id },
    },
  }, {
    reserve_tokens: 3500,
    priority: 'autonomous',
    purpose: l4Shadow ? 'pulse_glance_shadow' : 'pulse_glance',
    problem_id: tension.id,
  });
  return { l4Shadow, runId, convId, lease };
}
