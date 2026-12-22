import { randomUUID } from 'node:crypto';
import { listBotPrivateMemoryCatalog, readBotInstructions } from '../../../capabilities/bot-management/folders.mjs';
import { summarizeMemoryCatalog } from '../../../capabilities/memory/store.mjs';
import { defaultPublicDuty, roleNames } from '../../../capabilities/bot-management/roles.mjs';
import { backoffMinutesFor } from '../../../capabilities/platform/attention-field.mjs';
import { keyOf } from '../../../capabilities/platform/contract.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import { textMessage } from '../context/projection.mjs';
import { now, recordKey, runtimeFailure, runtimeRecords as R, botRef } from '../storage/runtime-records.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { extractJsonObject } from './fast-read-decision.mjs';

const MAX_FRESHNESS_MESSAGES = 12;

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
    '  - `mode: "private"`：在私有后台空间执行查证（如 `web_search`）、引擎体检、用 `record_memory` 把单项目规矩写入项目活规矩板或把跨项目避坑写进 `host-experience.md`、把长青手册合并进 `knowledge/`，或核实后对确需用户拍板的大事（新建/停用专员、拆新群、改付费/红线策略）调 `manage_field(action:"record_idea")` 递交建议卡；',
    '  - `mode: "room"`：需要直接进群面向用户自然说话（例如首次冷启动破冰、随身陪伴提醒、或已完成确认需直接回复原群）。',
    '',
    '判断原则：',
    '1. 宁静优先：如果 `recent_pulse` 提示用户此刻不宜打扰（如 `prefer_quiet_non_urgent`），非紧急事项优先 `defer` 或 `sleep`；',
    '2. 新鲜度第一：如果 `recent_room_tail` 显示用户或同伴已经解决、改主意或叫停，直接 `sleep` 并填 `resolve_reason` 静默消解；若 `recent_room_tail_meta.has_older` 为 true 且需核对更早上下文，直接调 `read` 回查原群历史；',
    '3. 对于 `host.onboarding` 首次破冰张力，若维护群尚无破冰欢迎消息，直接选 `wake_main` + `mode: "room"`；',
    '4. 对于 `capability` 目录变动，若自动探测已完成且没有实际故障或值得立刻验证的新引擎/新技能，直接 `sleep` + `resolve_reason` 静默结案，绝不惊动用户；若出现了可能改善历史未解问题的新能力，可选 `reflect` 交由独立反思关联历史案例；',
    '5. 对于 `external.watch` 需查外部源的张力，优先选 `wake_main` + `mode: "private"` 去后台查证，切勿在未核实前直接进群打扰；',
    '6. 对于 `team.reflect` 反思种子，若存在可沉淀的交付自检/项目约定/本机避坑，或可能确需用户拍板新建专员/拆新群/重大调整，选 `wake_main` + `mode: "private"` 让主对话查证后直接落盘或调 `record_idea` 递卡；若无可处理项，直接 `sleep` + `resolve_reason` 静默结案；',
    '7. 对于 `speed:quota:*` 加速额度张力（`tension.meta.speed_quota_context`）：结合所有额度窗口的剩余百分比、重置时间、数据是否陈旧（`stale`）、重置卡数量与到期时间（`reset_credits` 单独判断，绝不并入窗口百分比）、窗口内消耗速率、共用同一额度池的加速群数、`recent_room_tail` 中用户透露的日程/截止日/留额度打算，以及 `keep_on_ack`（用户已选过保持开启时若风险未明显升级则不反复打扰）综合裁决：若短窗口很快自然重置且长窗口充裕、或当前无实质风险，直接选 `sleep`；若当下无需打扰但临近自然重置/重置卡临期/长任务节点值得再看一眼，选 `defer` 并按自然节点填 `next_check_minutes`（复查时间绝不会自动关加速）；若确有需要提醒用户，选 `wake_main` + `mode: "private"` 并在 `brief` 中说明核查实时额度后应调 `manage_settings(action:"publish_inference_speed_advice")` 写闪电面板建议（`surface:"panel"`）或仅在确需用户决定时发仅用户可见建议卡（`surface:"private_card"`）。严禁自动关闭加速或自动兑换重置卡。',
    '',
    '严格只输出单个合法 JSON 对象（不要 Markdown 代码块或任何解释）：',
    '{"action":"sleep"|"defer"|"reflect"|"wake_main","mode":"private"|"room","next_check_minutes":45,"wait_reason":"","reactivation_conditions":[],"resolve_reason":"","brief":""}',
  ].join('\n');
}

export class PulseGlanceRuntime {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.active = new Map();
  }

  needsPulseGlance(route) {
    if (!route || route.run_id || route.wait_id || route.pulse_glance_decision) return false;
    return route.event?.type === 'field.activate';
  }

  enqueue(inbox, bot, route) {
    if (!route || this.runtime.closed || this.runtime.draining || this.platform.draining) return;
    const key = recordKey('pulse', bot.id, route.event_id);
    if (this.active.has(key)) return;
    const controller = new AbortController();
    const entry = { key, botId: bot.id, eventId: route.event_id, controller, done: null };
    entry.done = this.runGlance(inbox, bot, route, controller)
      .catch(error => {
        this.runtime.emit('pulse_glance.error', {
          bot_id: bot.id,
          event_id: route.event_id,
          ...this.runtime.clean.error({ code: error.code, message: error.message, status: error.status }),
        });
      })
      .finally(() => {
        this.active.delete(key);
        if (!this.runtime.closed && !this.runtime.draining) this.runtime.wake();
      });
    this.active.set(key, entry);
  }

  resolveCheapModel(bot) {
    const actor = botRef(bot.id);
    const fast = this.platform.models.resolveForBot(bot, 'fast_read');
    if (fast && !this.platform.modelAccessBlocker(actor, fast.connection_id)) {
      return { selection: fast, purpose: 'fast_read' };
    }
    const obs = this.platform.models.resolveTaskObserver?.();
    if (obs && !this.platform.modelAccessBlocker(actor, obs.connection_id)) {
      return { selection: obs, purpose: 'task_observer' };
    }
    return null;
  }

  collectFreshnessTail(tension, botId) {
    if (!tension?.room_id) return { items: [], meta: null };
    const room = this.platform.store.get('rooms', tension.room_id);
    if (!room || room.archivedAt) return { items: [], meta: null };
    const userName = userDisplayName(this.platform.dataRoot);
    try {
      const all = this.platform.room.messages(tension.room_id, botId, { allowCrossRoomGroup: true });
      let slice = all;
      if (tension.origin_message_id) {
        const idx = all.findIndex(m => m.id === tension.origin_message_id);
        if (idx >= 0) slice = all.slice(idx);
      }
      const tail = slice.slice(-MAX_FRESHNESS_MESSAGES).map(m => ({
        id: m.id,
        seq: m.sequence,
        sender: m.senderId === 'user' ? userName : (m.senderName || m.senderId),
        text: String(m.content || '').trim(),
        at: m.createdAt,
      }));
      return {
        items: tail,
        meta: {
          room_id: tension.room_id,
          total_messages: all.length,
          scope_messages: slice.length,
          included_count: tail.length,
          has_older: slice.length > tail.length || all.length > slice.length,
          read_handle: { ref: { kind: 'room', id: tension.room_id } },
        },
      };
    } catch {
      return { items: [], meta: null };
    }
  }

  async runGlance(inbox, bot, route, controller) {
    const event = route.event || inbox.event(route.event_id);
    const tension = event?.tension_id ? this.platform.field?.getTension(event.tension_id) : null;
    const finishRoute = (state = 'processed', patch = {}) => {
      const live = inbox.store.getRecord(R.route, route.id);
      if (!live || live.state !== 'pending') return;
      inbox.store.putRecord(R.route, { ...live, state, processed_at: now(), ...patch });
      this.runtime.consumeDeliveries(inbox, [route.event_id]);
    };

    if (!tension || !['open', 'active'].includes(tension.status)) {
      finishRoute('processed', { pulse_glance_decision: 'sleep' });
      return;
    }

    const isHandoff = ['step_contributed', 'delivery_transferred', 'handoff_main', 'autonomous_experiment', 'investigation_followup'].includes(event?.trigger_type);
    const isOnboarding = tension.domain === 'host.onboarding';
    if (!isHandoff && !isOnboarding) {
      const liveSettings = this.platform.nerves?.readProactiveSettings?.() || {};
      const liveRoom = tension.room_id ? this.platform.store.get('rooms', tension.room_id) : null;
      const roomPolicy = liveRoom?.initiative_policy || (liveRoom?.id === 'summon-hub' ? 'ambient' : 'important_only');
      if (liveSettings.implicit_proactive_enabled === false || roomPolicy === 'off') {
        finishRoute('processed', { pulse_glance_decision: 'sleep' });
        return;
      }
    }

    // Fast path for structured L4/L5 follow-up action handoffs directly into main conversation (private space by default)
    if (['handoff_main', 'autonomous_experiment', 'investigation_followup'].includes(event?.trigger_type)) {
      const action = event.action_id ? this.platform.cognitionStore?.getFollowUpAction?.(event.action_id) : null;
      if (action && ['cancelled', 'completed', 'superseded', 'abandoned'].includes(action.status)) {
        finishRoute('processed', { pulse_glance_decision: 'sleep' });
        return;
      }
      if (event.mandate_id) {
        const m = this.platform.cognitionStore?.getMandate?.(event.mandate_id);
        if (!m || m.status !== 'active' || (event.mandate_version != null && m.version !== event.mandate_version)) {
          if (action) {
            this.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
              status: 'cancelled',
              outcome_summary: '唤醒前复核：常驻授权已失效或变更，停止承接',
            });
          }
          finishRoute('processed', { pulse_glance_decision: 'sleep' });
          return;
        }
      }
      const live = inbox.store.getRecord(R.route, route.id);
      if (live && live.state === 'pending') {
        inbox.store.putRecord(R.route, {
          ...live,
          pulse_glance_decision: 'wake_main',
          pulse_glance_mode: event.handoff_mode === 'room' ? 'room' : 'private',
          pulse_glance_brief: event.handoff_brief || tension.summary,
          pulse_glance_at: now(),
        });
        if (action) {
          try {
            this.platform.cognitionStore?.updateFollowUpAction?.(action.id, {
              status: 'running',
              receipt_ref: {
                kind: 'tension',
                id: action.receipt_ref?.kind === 'tension' && action.receipt_ref?.id ? action.receipt_ref.id : tension.id,
                route_id: route.id,
              },
            });
          } catch {}
        }
      }
      return;
    }

    // Fast path for initial onboarding landing: go straight to room main run so user sees prompt immediately.
    if (tension.domain === 'host.onboarding' && event.trigger_type === 'host_initialized') {
      const live = inbox.store.getRecord(R.route, route.id);
      if (live && live.state === 'pending') {
        inbox.store.putRecord(R.route, {
          ...live,
          pulse_glance_decision: 'wake_main',
          pulse_glance_mode: 'room',
          pulse_glance_brief: `首次进入默认维护群，请自然简洁地向用户破冰问好，并结合本机快扫结果发起个性化识人引导（使用内联 prompt 选择卡让用户挑选要扫描的工具或近期项目）。张力 ID: ${tension.id}（revision: ${tension.revision}）。`,
          pulse_glance_at: now(),
        });
      }
      return;
    }

    // Fast path for temporal horizon resurgence: re-verify live horizon cancellation/reschedule BEFORE waking main!
    if (event.trigger_type === 'horizon_resurface' && tension.room_id) {
      const meta = tension.meta || {};
      const liveResurfaceAt = meta.resurface_at || null;
      const liveVersion = Number(meta.resurface_version) || 1;
      const cancelledOrRescheduled = !liveResurfaceAt
        || (event.horizon_version != null && liveVersion !== Number(event.horizon_version))
        || (event.horizon_at && liveResurfaceAt !== event.horizon_at)
        || (Date.parse(liveResurfaceAt) > Date.now() + 60_000);
      if (cancelledOrRescheduled) {
        finishRoute('processed', { pulse_glance_decision: 'sleep', pulse_glance_reason: 'horizon_cancelled_or_rescheduled' });
        return;
      }
      const live = inbox.store.getRecord(R.route, route.id);
      if (live && live.state === 'pending') {
        const targetAt = liveResurfaceAt;
        const reason = meta.resurface_reason || '预设关键时间窗口临近';
        inbox.store.putRecord(R.route, {
          ...live,
          pulse_glance_decision: 'wake_main',
          pulse_glance_mode: 'room',
          pulse_glance_brief: `【时间窗口临近 · 张力自然回浮】当前已进入本话题预设的关键时间节点（时间：${targetAt}，事由：${reason}）。请结合本房间历史上下文与当前真实日期时间：(1) 先判断是否仍具时效价值——若事项已取消、已过期或用户近期已自行办妥，请直接静默结束不调用 send（本房间将保持收纳状态不打扰用户）；(2) 若仍值得贴心接上，按需顺手联网核实当下最关键的实时变量（例如周末天气、花况/开放时间、交通/票务变化或待办准备要点），用自然、亲切、简短的 2–4 句话发一条有实质帮助的消息（不写长报告、不自称“系统定时提醒”）。消息发出后，本对话会自动自然浮回侧栏水面并带未读提示。`,
          pulse_glance_at: now(),
        });
      }
      return;
    }

    // Fast path for user-triggered Focus -> Project promotion: wake the room lead directly to assess team staffing without disrupting running sessions.
    if (event.trigger_type === 'room_promoted' && tension.room_id) {
      const promotedRoom = this.platform.store.get('rooms', tension.room_id);
      if (!promotedRoom || promotedRoom.archivedAt || (promotedRoom.room_lifecycle || 'project') !== 'project') {
        finishRoute('processed', { pulse_glance_decision: 'sleep', pulse_glance_reason: 'room_not_promoted_project' });
        return;
      }
      const live = inbox.store.getRecord(R.route, route.id);
      if (live && live.state === 'pending') {
        inbox.store.putRecord(R.route, {
          ...live,
          pulse_glance_decision: 'wake_main',
          pulse_glance_mode: 'room',
          pulse_glance_brief: '【用户已将本空间原地升级为正式项目群】当前会话已由轻量 Focus 升级为正式项目群（原有上下文、工作区与在途会话全部保留）。请结合当前群目标、工作区、在途工作与上下文中的可复用专员目录（available_team_bots）快速评估：(1) 是否需要按专业域复用已有专员（configure_room add_members）或补建长期专员（create_bot）进群并行协作与独立把关；若决定配人，立即办妥并用纯 details 交接各自职责与当前在途会话边界，避免重复开会话撞车；(2) 若当前已有在途任务在推进，配完人后无需向用户发多余套话或追问，直接继续推进；若评估暂无需新增专员，静默结束本轮即可。',
          pulse_glance_at: now(),
        });
      }
      return;
    }

    const picked = this.resolveCheapModel(bot);
    if (!picked) {
      finishRoute('processed', { pulse_glance_decision: 'sleep' });
      return;
    }

    const actor = botRef(bot.id);
    const modelSelection = bindModel(this.runtime.model, { ...picked.selection, thinking_level: 'off' }, picked.purpose);
    const model = boundModel(this.runtime.model, modelSelection);
    const liveBot = this.platform.store.get('platform-bots', bot.id) || bot;
    const instructions = readBotInstructions(this.platform.dataRoot, liveBot) || '';
    const privateMemoryIndex = listBotPrivateMemoryCatalog(this.platform.dataRoot, liveBot.id);
    const freshnessResult = this.collectFreshnessTail(tension, bot.id);
    const freshnessTail = freshnessResult.items;
    const freshnessMeta = freshnessResult.meta;
    const recentPulse = this.platform.field?.readRecentPulse?.() || [];
    const capabilityMap = this.platform.capabilityProfile?.compactCapabilityMap?.(this.platform) || null;
    const hostExperienceIndex = summarizeMemoryCatalog(this.platform.dataRoot, 'host_experience');
    const projectMemoryIndex = tension.room_id ? summarizeMemoryCatalog(this.platform.dataRoot, 'room', { roomId: tension.room_id }) : null;
    const tensionRoomName = tension.room_id ? (this.platform.store.get('rooms', tension.room_id)?.name || '') : '';
    const allEvidenceRefs = Array.isArray(tension.evidence_refs) ? tension.evidence_refs : [];
    const budgetSnapshot = this.platform.resources?.autonomousBudgetSnapshot?.({
      settings: this.platform.nerves?.readProactiveSettings?.(),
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

    const l4Shadow = this.platform.nerves?.readProactiveSettings?.()?.l4_shadow_enabled === true;
    const runId = randomUUID();
    const convId = keyOf('pulse_glance', bot.id, tension.id);
    const lease = this.platform.acquireModel({
      actor,
      execution_actor: actor,
      submitted_by: actor,
      origin: {
        bot_id: bot.id,
        conversation_id: convId,
        conversation_kind: 'fast_read',
        run_id: runId,
        event_ids: [route.event_id],
        space: tension.room_id && this.platform.canReadSpace(actor, { kind: 'room', id: tension.room_id })
          ? { kind: 'room', id: tension.room_id }
          : { kind: 'bot', id: bot.id },
      },
    }, {
      reserve_tokens: 3500,
      priority: 'autonomous',
      purpose: l4Shadow ? 'pulse_glance_shadow' : 'pulse_glance',
      problem_id: tension.id,
    });

    let answer;
    let raw = '';
    try {
      const auxRes = await runAuxModelWithTools({
        runtime: this.runtime,
        model,
        messages,
        roomId: tension.room_id || null,
        actor,
        shadowMode: l4Shadow,
        allowReadOnlyEngine: !l4Shadow,
        streamOptions: {
          signal: controller.signal,
          reasoning: lowestThinkingLevel(model),
          usageContext: {
            purpose: 'pulse_glance',
            botId: bot.id,
            roomId: tension.room_id || null,
            sessionId: convId,
            runId,
            chargeAccount: 'host',
            hostUsageId: lease.id,
            submittedBy: actor,
          },
        },
      });
      answer = auxRes.message;
      raw = auxRes.text || '';
      lease.finish({ tokens: auxRes.totalTokens, outcome: answer?.stopReason || 'unknown' });
    } catch (err) {
      lease.finish({ outcome: 'failed' });
      finishRoute('processed', { pulse_glance_decision: 'sleep' });
      return;
    }

    if (controller.signal.aborted || answer?.stopReason !== 'stop') {
      finishRoute('processed', { pulse_glance_decision: 'sleep' });
      return;
    }

    const parsed = extractJsonObject(raw) || {};
    const action = typeof parsed.action === 'string' ? parsed.action.trim().toLowerCase() : 'sleep';
    const mode = parsed.mode === 'room' ? 'room' : 'private';
    const brief = typeof parsed.brief === 'string' ? parsed.brief.trim() : '';
    const resolveReason = typeof parsed.resolve_reason === 'string' ? parsed.resolve_reason.trim() : '';

    // Freshness re-check before applying side effects
    const latestTension = this.platform.field.getTension(tension.id);
    if (!latestTension || !['open', 'active'].includes(latestTension.status)) {
      finishRoute('processed', { pulse_glance_decision: 'sleep' });
      return;
    }

    const sourceKey = event.source_key || `tension:${tension.id}`;
    const staleRevision = latestTension.revision !== readRevision;

    if (action === 'sleep') {
      if (staleRevision) {
        finishRoute('processed', { pulse_glance_decision: 'sleep' });
        return;
      }
      if (resolveReason) {
        try {
          // Use the revision actually read by the model so concurrent new evidence isn't silently closed.
          this.platform.field.resolveTension(latestTension.id, readRevision, actor, resolveReason);
          this.platform.deliveries.recordAutonomousWake(bot.id, sourceKey, event.fingerprint || '', {
            mode: 'glance',
            progressed: true,
          });
        } catch {
          // Bot not allowed or revision moved due to concurrent update: keep silent.
          if (this.platform.field.getTension(latestTension.id)?.revision === readRevision) {
            this.bumpNoProgress(latestTension, bot.id, sourceKey, event.fingerprint || '');
          }
        }
      } else {
        this.bumpNoProgress(latestTension, bot.id, sourceKey, event.fingerprint || '');
      }
      finishRoute('processed', { pulse_glance_decision: 'sleep' });
      return;
    }

    if (action === 'defer') {
      if (staleRevision) {
        finishRoute('processed', { pulse_glance_decision: 'defer' });
        return;
      }
      const waitReason = typeof parsed.wait_reason === 'string' && parsed.wait_reason.trim() ? parsed.wait_reason.trim() : undefined;
      const reactConds = Array.isArray(parsed.reactivation_conditions)
        ? parsed.reactivation_conditions.map(c => String(c || '').trim()).filter(Boolean)
        : undefined;
      const isActiveWait = Boolean(waitReason || (reactConds && reactConds.length) || Number.isFinite(Number(parsed.next_check_minutes)));
      const nextCount = isActiveWait
        ? (latestTension.check_state?.no_progress_count || 0)
        : ((latestTension.check_state?.no_progress_count || 0) + 1);
      const requestedMin = Number(parsed.next_check_minutes);
      const delayMin = Number.isFinite(requestedMin) && requestedMin >= 5
        ? Math.min(24 * 60 * 7, Math.round(requestedMin))
        : backoffMinutesFor(nextCount);
      this.platform.field.updateCheckState(latestTension.id, {
        last_checked_at: new Date().toISOString(),
        next_check_at: new Date(Date.now() + delayMin * 60_000).toISOString(),
        no_progress_count: nextCount,
        check_outcome: isActiveWait ? 'active_wait' : 'no_change',
        ...(waitReason !== undefined ? { wait_reason: waitReason } : {}),
        ...(reactConds && reactConds.length ? { reactivation_conditions: reactConds } : {}),
        decay_energy: !isActiveWait,
      });
      this.platform.deliveries.recordAutonomousWake(bot.id, sourceKey, event.fingerprint || '', {
        mode: 'glance',
        progressed: isActiveWait ? null : false,
      });
      finishRoute('processed', { pulse_glance_decision: 'defer' });
      return;
    }

    // PulseGlance (lightweight fast-read layer) must never fabricate user-facing approval cards.
    if (action === 'idea') {
      const idea = parsed.idea && typeof parsed.idea === 'object' ? parsed.idea : {};
      const reason = String(parsed.resolve_reason || idea.title || '快读层静默结案，不向主群发建议卡').trim();
      if (!staleRevision && ['team.reflect', 'capability', 'personal.discovery'].includes(latestTension.domain)) {
        try { this.platform.field.resolveTension(latestTension.id, readRevision, actor, reason); } catch {}
      } else {
        this.bumpNoProgress(latestTension, bot.id, sourceKey, event.fingerprint || '');
      }
      finishRoute('processed', { pulse_glance_decision: 'sleep' });
      return;
    }

    if (action === 'reflect') {
      const settings = this.platform.nerves?.readProactiveSettings?.() || {};
      const shadowMode = settings.l4_shadow_enabled === true;
      if (!staleRevision && this.runtime.reflection?.enqueue) {
        // P0.1 / Section 4.3 #3: NEVER call markConsidered BEFORE reflection enqueue succeeds!
        // Persist a durable follow-up action if enqueue is deferred/rejected so the evidence is NEVER lost.
        const enqResult = this.runtime.reflection.enqueue({
          problemId: latestTension.id,
          kind: 'cognitive_tension',
          roomId: latestTension.room_id || null,
          record: latestTension,
          botId: bot.id,
          shadow: shadowMode,
        });
        const queued = Boolean(enqResult && (enqResult === true || enqResult.queued === true));
        if (!queued && !shadowMode) {
          const reason = (enqResult && typeof enqResult === 'object' && enqResult.reason) || 'reflection_enqueue_deferred';
          try {
            this.platform.cognitionStore?.upsertFollowUpAction?.({
              idempotency_key: `reflect_esc:${latestTension.id}:v${latestTension.evidence_version || 1}`,
              action_kind: 'reflect_escalate',
              target_kind: 'cognitive_tension',
              target_id: latestTension.id,
              room_id: latestTension.room_id || null,
              evidence_version: latestTension.evidence_version || 1,
              target_version: latestTension.revision || 1,
              owner_bot_id: bot.id,
              shadow: shadowMode,
              stop_epoch: latestTension.room_id ? (this.platform.deliveries?.roomStopEpoch?.(latestTension.room_id) ?? 0) : 0,
              retry_reason: reason,
              next_run_at: new Date(Date.now() + 5 * 60_000).toISOString(),
              payload: {
                brief: brief || latestTension.summary,
                bot_id: bot.id,
                source_key: sourceKey,
              },
            });
          } catch {}
          this.platform.field.updateCheckState(latestTension.id, {
            last_checked_at: new Date().toISOString(),
            next_check_at: new Date(Date.now() + 10 * 60_000).toISOString(),
            check_outcome: 'technical_failure',
            last_error: reason,
          });
        }
        finishRoute('processed', {
          pulse_glance_decision: shadowMode ? 'reflect_shadow' : (queued ? 'reflect' : 'reflect_queued_retry'),
        });
        return;
      }
      finishRoute('processed', { pulse_glance_decision: shadowMode ? 'reflect_shadow' : 'reflect' });
      return;
    }

    if (action === 'wake_main') {
      const settings = this.platform.nerves?.readProactiveSettings?.() || {};
      if (!isHandoff && !isOnboarding) {
        const liveRoom = latestTension.room_id ? this.platform.store.get('rooms', latestTension.room_id) : null;
        const roomPolicy = liveRoom?.initiative_policy || (liveRoom?.id === 'summon-hub' ? 'ambient' : 'important_only');
        if (settings.implicit_proactive_enabled === false || roomPolicy === 'off') {
          finishRoute('processed', { pulse_glance_decision: 'sleep' });
          return;
        }
      }
      if (!isHandoff && !isOnboarding) {
        const userLimits = settings.user_configured_limits || {};
        const guard = this.platform.deliveries.checkAutonomousWakeGuard(bot.id, sourceKey, `${latestTension.revision}:${mode}`, {
          mode: 'private_main',
          limits: {
            hourlyGlanceLimit: userLimits.hourly_glance_limit ?? null,
            hourlyPrivateMainLimit: userLimits.hourly_private_main_limit ?? null,
          },
        });
        if (!guard.allowed) {
          finishRoute('processed', { pulse_glance_decision: 'defer' });
          return;
        }
      }

      let effectiveMode = mode;
      if (effectiveMode === 'room') {
        const roomCheck = this.platform.nerves?.canSendProactiveRoomMessage?.(latestTension.room_id, latestTension);
        if (roomCheck && !roomCheck.allowed) {
          this.platform.field.updateCheckState(latestTension.id, {
            last_checked_at: new Date().toISOString(),
            next_check_at: new Date(Date.now() + 60 * 60_000).toISOString(),
          });
          finishRoute('processed', { pulse_glance_decision: 'defer' });
          return;
        }
        if (latestTension.room_id && latestTension.subject) {
          this.platform.nerves?.noteProactiveRoomMessageSent?.(latestTension.room_id, latestTension.subject);
        }
      }

      this.platform.deliveries.recordAutonomousWake(bot.id, sourceKey, `${latestTension.revision}:${effectiveMode}`, {
        mode: 'private_main',
        progressed: true,
        countWake: true,
      });

      const live = inbox.store.getRecord(R.route, route.id);
      if (live && live.state === 'pending') {
        inbox.store.putRecord(R.route, {
          ...live,
          pulse_glance_decision: 'wake_main',
          pulse_glance_mode: effectiveMode,
          pulse_glance_brief: brief || `跟进张力 ${latestTension.id}（${latestTension.subject}）：${latestTension.summary}`,
          pulse_glance_at: now(),
        });
      }
      return;
    }

    finishRoute('processed', { pulse_glance_decision: 'sleep' });
  }

  bumpNoProgress(tension, botId, sourceKey, fingerprint) {
    const prevCheck = tension.check_state || {};
    const baseCount = (prevCheck.no_progress_evidence_version || 0) === (tension.evidence_version || 1)
      ? (prevCheck.no_progress_count || 0)
      : 0;
    const nextCount = baseCount + 1;
    const delayMin = backoffMinutesFor(nextCount);
    this.platform.field.updateCheckState(tension.id, {
      last_checked_at: new Date().toISOString(),
      next_check_at: new Date(Date.now() + delayMin * 60_000).toISOString(),
      no_progress_count: nextCount,
      check_outcome: 'no_change',
      decay_energy: true,
    });
    this.platform.deliveries.recordAutonomousWake(botId, sourceKey, fingerprint, {
      mode: 'glance',
      progressed: false,
    });
  }

  stopBot(botId) {
    const entries = [...this.active.values()].filter(e => e.botId === botId);
    for (const entry of entries) entry.controller.abort(runtimeFailure('bot_paused', 'Bot was explicitly stopped', 409));
    return Promise.allSettled(entries.map(e => e.done));
  }

  drainActive() {
    return [...this.active.values()].map(entry => ({
      id: entry.key,
      kind: 'pulse_glance',
      bot_id: entry.botId,
      status: 'running',
    }));
  }

  async close() {
    const entries = [...this.active.values()];
    for (const entry of entries) entry.controller.abort(runtimeFailure('runtime_closed', 'Bot runtime is closing', 503));
    await Promise.allSettled(entries.map(e => e.done));
  }
}
