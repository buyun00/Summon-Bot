import { randomUUID } from 'node:crypto';
import { keyOf } from '../../../capabilities/platform/contract.mjs';
import { bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import { textMessage } from '../context/projection.mjs';
import { runtimeFailure } from '../storage/runtime-records.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { extractJsonObject } from './fast-read-decision.mjs';

const PLATFORM_ACTOR = { kind: 'platform', id: 'platform' };

const QUOTA_ADVISOR_SYSTEM_PROMPT = [
  '你是 Summon 平台层的「全局额度池评估器（QuotaAdvisor）」。',
  '你的职责：以极低成本站在全 Summon 平台 Tank（共享额度池）视角，结合当前额度池全部窗口余量、重置时间、数据是否陈旧（`stale`）、重置卡（`reset_credits`，单独判断绝不并入窗口百分比）、窗口内消耗速率、当前开启加速的所有群与任务、本机 Codex 全局继承配置、平台降级事实与用户此前点选「保持开启」的记录，做出一次干净裁决，并按窗口自定下一次唤醒断点（`watchpoint`）。',
  '',
  '可输出的三种裁决（`decision`）：',
  '- `"silent"`：无需打扰用户（例如短窗口很快自然重置且长窗口充裕、或刚开启加速先设初始断点、或处于静默时段且无紧迫风险、或用户已针对同等状态选过保持开启且风险未明显升级）；',
  '- `"panel"`：轻量提示，仅写入闪电面板建议，不发主群消息卡；',
  '- `"hub_card"`：确需用户知情并拍板（例如窗口明显告急、发生平台降级、重置卡临期需提醒、或长期窗口高消耗且距离重置还很远），向 Summon 主群投递一张仅用户可见（`private_to_user`）的全局建议卡。',
  '',
  '关键规则：',
  '1. **严禁擅自关闭加速或擅自使用/兑换重置卡**；决定权完全归用户（用户可直接点卡片按钮关闭或保持开启）。',
  '2. **按窗口自由设定 `watchpoint`（边缘触发）**：',
  '   - `watchpoint.windows` 是以各窗口 `window_key`（如 `"default:300"` / `"default:10080"`）为键的对象，每个窗口可自由指定 `{ "below_percent": <0-100数字> }`；',
  '   - 程序层对你的断点严格做边缘触发（仅当该窗口新采样首次从 `>= below_percent` 跨越到 `< below_percent` 时唤醒一次），绝不篡改你的数值；',
  '   - 若希望在某窗口自然重置后或某时间节点再复查，可在 `watchpoint.next_check_at` 填写未来的带时区 ISO 时间戳（否则填 `null`）；',
  '   - 4 类客观硬事件（窗口自然重置、重置卡变动、额度归零或平台降级、用户新开/调高加速）始终会立刻唤醒你，不必为防遗漏把断点设得很密集。',
  '3. 若 `open_advice` 已有内容相同的未关闭建议且局势未明显升级，选 `"silent"` 并设定下一档断点，避免重复提醒。',
  '4. 若选 `"panel"` 或 `"hub_card"`，必须填写清晰的 `advice.headline`、`advice.message`（如实写明受影响窗口、余量、重置时间及受影响的群/加速范围，不虚构未核实的事实）与 `advice.recommended_action`（`"turn_off"` | `"view_resets"` | `"keep_on"`）。',
  '',
  '严格只输出单个合法 JSON 对象（不要 Markdown 代码块或任何解释）：',
  '{"decision":"silent"|"panel"|"hub_card","watchpoint":{"windows":{"<window_key>":{"below_percent":35}},"next_check_at":null,"reason":""},"advice":{"headline":"","message":"","recommended_action":"turn_off"}}',
].join('\n');

function sanitizeQuotaForPrompt(quota) {
  if (!quota || typeof quota !== 'object') return null;
  return {
    ...quota,
    reset_credits: quota.reset_credits ? {
      ...quota.reset_credits,
      credits: (quota.reset_credits.credits || []).map(({ id: _dropId, ...rest }) => rest),
    } : quota.reset_credits,
  };
}

export class QuotaAdvisor {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.activeByTank = new Map();   // tankId -> { id, tankId, controller, done }
    this.pendingByTank = new Map();  // tankId -> { reasons: Set<string> }
    this.closed = false;
  }

  resolveModel() {
    try {
      const obs = this.platform.models?.resolveTaskObserver?.();
      if (obs?.connection_id && obs?.id) return { selection: obs, purpose: 'quota_advisor' };
    } catch {}
    try {
      const catalog = this.platform.models?.catalog?.();
      const fastSlot = catalog?.roleRouting?.fast_read;
      if (fastSlot?.connection_id && fastSlot?.model) {
        return { selection: { connection_id: fastSlot.connection_id, id: fastSlot.model }, purpose: 'quota_advisor' };
      }
      const convSlot = catalog?.roleRouting?.conversation;
      if (convSlot?.connection_id && convSlot?.model) {
        return { selection: { connection_id: convSlot.connection_id, id: convSlot.model }, purpose: 'quota_advisor' };
      }
      const activeConn = catalog?.activeId
        ? catalog.connections?.find(c => c.id === catalog.activeId)
        : catalog?.connections?.find(c => c.enabled !== false && c.model);
      if (activeConn?.id && activeConn?.model) {
        return { selection: { connection_id: activeConn.id, id: activeConn.model }, purpose: 'quota_advisor' };
      }
    } catch {}
    return null;
  }

  isTankActive(tankId) {
    return Boolean(tankId && this.activeByTank.has(tankId));
  }

  enqueueTank(ctx, reasons = []) {
    if (this.closed || this.runtime.closed || this.runtime.draining || this.platform.draining) return false;
    const tankId = ctx?.tank_id;
    if (!tankId) return false;
    const cleanReasons = Array.isArray(reasons) ? reasons.filter(Boolean).map(String) : [];

    const existing = this.activeByTank.get(tankId);
    if (existing) {
      let pending = this.pendingByTank.get(tankId);
      if (!pending) { pending = { reasons: new Set() }; this.pendingByTank.set(tankId, pending); }
      for (const r of cleanReasons) pending.reasons.add(r);
      return true;
    }

    const controller = new AbortController();
    const id = `quota_advisor:${tankId}:${Date.now()}`;
    const entry = { id, tankId, controller, done: null };
    entry.done = this.runEvaluation(ctx, cleanReasons, controller)
      .catch(error => {
        if (controller.signal.aborted) return;
        this.runtime.emit?.('quota_advisor.error', {
          tank_id: tankId,
          ...this.runtime.clean.error({ code: error.code, message: error.message, status: error.status }),
        });
      })
      .finally(() => {
        if (this.activeByTank.get(tankId) === entry) {
          this.activeByTank.delete(tankId);
        }
        const pending = this.pendingByTank.get(tankId);
        if (pending && !this.closed && !this.runtime.closed && !this.runtime.draining && !this.platform.draining) {
          this.pendingByTank.delete(tankId);
          const freshContexts = this.platform.inferenceSpeed?.collectActiveTankContexts?.() || [];
          const freshCtx = freshContexts.find(c => c.tank_id === tankId);
          if (freshCtx) {
            this.enqueueTank(freshCtx, [...pending.reasons]);
          }
        }
      });
    this.activeByTank.set(tankId, entry);
    return true;
  }

  async runEvaluation(initialCtx, reasons, controller) {
    const tankId = initialCtx.tank_id;
    // Re-read live Tank context right before invoking the model so we never evaluate stale speed/quota state.
    const liveContexts = this.platform.inferenceSpeed?.collectActiveTankContexts?.() || [];
    const ctx = liveContexts.find(c => c.tank_id === tankId) || initialCtx;
    if (!ctx.active_scopes?.length && !ctx.inherited_codex_speed) return;

    const picked = this.resolveModel();
    if (!picked) return;

    const nowMs = Date.now();
    const quietHours = Boolean(this.platform.nerves?.isQuietHours?.(nowMs));
    const modelSelection = bindModel(this.runtime.model, { ...picked.selection, thinking_level: 'off' }, picked.purpose);
    const model = boundModel(this.runtime.model, modelSelection);

    const payload = {
      type: 'platform_quota_advisor',
      now: new Date(nowMs).toISOString(),
      quiet_hours: quietHours,
      tank_id: ctx.tank_id,
      trigger_reasons: reasons.length ? reasons : ['quota_update'],
      quota: sanitizeQuotaForPrompt(ctx.quota),
      downgraded: Boolean(ctx.downgraded),
      reset_detected: Boolean(ctx.reset_detected),
      reset_window_names: ctx.reset_window_names || [],
      reset_credits_changed: Boolean(ctx.reset_credits_changed),
      active_rooms: ctx.active_rooms || [],
      active_scopes: (ctx.active_scopes || []).map(sc => ({
        id: sc.id,
        room_name: sc.room_name,
        scope_kind: sc.scope_kind,
        speed: sc.speed,
        label: sc.label,
        model_id: sc.model_id,
        task_title: sc.task_title,
        eligibility: sc.eligibility,
        last_result_status: sc.last_result_status,
        keep_on_ack: sc.keep_on_ack,
      })),
      ...(ctx.inherited_codex_speed ? { inherited_codex_speed: ctx.inherited_codex_speed } : {}),
      ...(ctx.tank_keep_on_ack ? { tank_keep_on_ack: ctx.tank_keep_on_ack } : {}),
      ...(ctx.open_advice?.length ? { open_advice: ctx.open_advice } : {}),
      ...(ctx.previous_watchpoint ? { previous_watchpoint: ctx.previous_watchpoint } : {}),
      activity_since_last_eval: ctx.activity || { acceleratedCalls: 0, userMessages: 0 },
    };

    const messages = [
      { role: 'system', timestamp: 0, content: QUOTA_ADVISOR_SYSTEM_PROMPT },
      textMessage(payload),
    ];

    const runId = randomUUID();
    const convId = keyOf('quota_advisor', tankId);
    if (this.platform.resources?.checkAutonomousBudget) {
      const settings = this.platform.nerves?.readProactiveSettings?.() || {};
      const budget = this.platform.resources.checkAutonomousBudget({ settings, reserveTokens: 3500 });
      if (!budget?.allowed) {
        // Autonomous budget cap reached: keep watchpoint intact in SQLite for later retry.
        return;
      }
    }
    let lease = null;
    if (this.platform.resources?.acquire) {
      try {
        lease = this.platform.resources.acquire('models', {
          submitted_by: PLATFORM_ACTOR,
          execution_actor: PLATFORM_ACTOR,
          origin_bot: null,
          space: { kind: 'platform', id: 'quota_advisor' },
        }, {
          id: runId,
          reserve_tokens: 3500,
          problem_id: `quota:${tankId}`,
          purpose: 'quota_advisor',
          priority: 'autonomous',
        });
      } catch {
        // Autonomous budget or admission deferred: keep watchpoint intact in SQLite for retry.
        return;
      }
    }

    let answer;
    let raw = '';
    try {
      const auxRes = await runAuxModelWithTools({
        runtime: this.runtime,
        model,
        messages,
        roomId: null,
        actor: PLATFORM_ACTOR,
        shadowMode: false,
        allowReadOnlyEngine: false,
        streamOptions: {
          signal: controller.signal,
          reasoning: lowestThinkingLevel(model),
          usageContext: {
            purpose: 'quota_advisor',
            botId: 'platform',
            roomId: null,
            sessionId: convId,
            runId,
            chargeAccount: 'host',
            ...(lease?.id ? { hostUsageId: lease.id } : {}),
            submittedBy: PLATFORM_ACTOR,
          },
        },
      });
      answer = auxRes.message;
      raw = auxRes.text || '';
      lease?.finish?.({ tokens: auxRes.totalTokens, outcome: answer?.stopReason || 'unknown' });
    } catch {
      lease?.finish?.({ outcome: 'failed' });
      return;
    }

    if (controller.signal.aborted || answer?.stopReason !== 'stop') return;

    const parsed = extractJsonObject(raw);
    const decision = typeof parsed?.decision === 'string' ? parsed.decision.trim().toLowerCase() : '';
    if (!parsed || !['silent', 'panel', 'hub_card'].includes(decision)) {
      // Invalid / empty / malformed model output: do NOT wipe existing watchpoints or advance baseline!
      return;
    }
    const advice = parsed.advice && typeof parsed.advice === 'object' ? parsed.advice : null;

    if (decision === 'panel' || decision === 'hub_card') {
      if (typeof advice?.message !== 'string' || !advice.message.trim()) {
        // Model decided to advise but supplied no message -> treat as malformed and preserve watchpoint!
        return;
      }
      try {
        const pubRes = this.platform.inferenceSpeed.publishAdvice({
          scope: 'tank',
          tank_id: ctx.tank_id,
          surface: decision === 'hub_card' ? 'hub_card' : 'panel',
          headline: advice.headline || '额度与加速建议',
          message: advice.message,
          recommended_action: advice.recommended_action || 'turn_off',
          context_signature: ctx.snapshot_signature,
        }, { actor: PLATFORM_ACTOR });
        if (!pubRes?.ok && !['already_kept_on', 'no_active_speed'].includes(pubRes?.code)) {
          return;
        }
      } catch {
        // Publishing failed: preserve watchpoint so next poll/tick retries!
        return;
      }
    }

    // Persist AI's chosen per-window watchpoints verbatim (zero magic step/duration clamping)
    // and advance the Tank evaluation baseline in SQLite ONLY after evaluation & advice succeeded!
    this.platform.inferenceSpeed.saveTankWatchpoint(ctx.tank_id, parsed.watchpoint || null, ctx.quota, {
      snapshotSig: ctx.snapshot_signature,
      resetCreditsSig: ctx.reset_credits_sig,
      downgraded: ctx.downgraded,
    });
  }

  drainActive() {
    return [...this.activeByTank.values()].map(entry => ({
      id: entry.id,
      kind: 'quota_advisor',
      tank_id: entry.tankId,
      status: 'running',
    }));
  }

  async close() {
    this.closed = true;
    this.pendingByTank.clear();
    const entries = [...this.activeByTank.values()];
    for (const entry of entries) {
      entry.controller.abort(runtimeFailure('runtime_closed', 'Bot runtime is closing', 503));
    }
    await Promise.allSettled(entries.map(e => e.done));
  }
}
