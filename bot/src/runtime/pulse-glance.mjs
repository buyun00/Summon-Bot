import { recordKey, botRef, runtimeFailure } from '../storage/runtime-records.mjs';
import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { createGlanceRoute, acceptStructuredRoute } from './pulse-handoffs.mjs';
import { bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import { buildGlancePrompt, reserveGlanceBudget } from './pulse-prompt.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { applyGlanceDecision } from './pulse-decisions.mjs';
import { backoffMinutesFor } from '../../../capabilities/platform/attention-field.mjs';

const MAX_FRESHNESS_MESSAGES = 12;

export class PulseGlanceRuntime {
  constructor(runtime) {
    this.runtime = runtime;
    this.platform = runtime.platform;
    this.active = new Map();
    this.activeBySubject = new Map();
  }

  needsPulseGlance(route) {
    if (!route || route.run_id || route.wait_id || route.pulse_glance_decision) return false;
    return route.event?.type === 'field.activate';
  }

  enqueue(inbox, bot, route) {
    if (!route || this.runtime.closed || this.runtime.draining || this.platform.draining) return;
    const key = recordKey('pulse', bot.id, route.event_id);
    if (this.active.has(key)) return;
    const event = route.event || inbox.event(route.event_id);
    const tension = event?.tension_id ? this.platform.field?.getTension(event.tension_id) : null;
    const subjectKey = tension?.id
      ? recordKey('pulse_tension', bot.id, tension.id)
      : (tension?.subject ? recordKey('pulse_subject', bot.id, tension.room_id || 'global', tension.subject) : null);
    const evidenceVersion = Number(event?.evidence_version ?? tension?.evidence_version ?? 1) || 1;
    if (subjectKey) {
      const prev = this.activeBySubject.get(subjectKey);
      if (prev && prev.key !== key) {
        if (evidenceVersion < prev.evidenceVersion) {
          // Late/stale event for an older evidence version: drop quietly without aborting the newer glance.
          try {
            const { finishRoute } = createGlanceRoute(this, inbox, route);
            finishRoute('processed', { pulse_glance_decision: 'sleep', pulse_glance_reason: 'stale_evidence_version' });
          } catch {}
          return;
        }
        try {
          prev.supersede?.();
          prev.controller.abort(runtimeFailure('pulse_superseded', 'Superseded by newer event on same tension', 409));
        } catch {}
      }
    }
    const controller = new AbortController();
    const supersede = () => {
      try {
        const { finishRoute } = createGlanceRoute(this, inbox, route);
        finishRoute('processed', { pulse_glance_decision: 'sleep', pulse_glance_reason: 'superseded_by_newer_event' });
      } catch {}
    };
    const entry = { key, subjectKey, evidenceVersion, botId: bot.id, eventId: route.event_id, controller, supersede, done: null };
    entry.done = this.runGlance(inbox, bot, route, controller)
      .catch(error => {
        if (controller.signal.aborted) return;
        this.runtime.emit('pulse_glance.error', {
          bot_id: bot.id,
          event_id: route.event_id,
          ...this.runtime.clean.error({ code: error.code, message: error.message, status: error.status }),
        });
      })
      .finally(() => {
        this.active.delete(key);
        if (subjectKey && this.activeBySubject.get(subjectKey) === entry) {
          this.activeBySubject.delete(subjectKey);
        }
        if (!this.runtime.closed && !this.runtime.draining) this.runtime.wake();
      });
    this.active.set(key, entry);
    if (subjectKey) this.activeBySubject.set(subjectKey, entry);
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
    const { event, tension, finishRoute } = createGlanceRoute(this, inbox, route);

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

    if (acceptStructuredRoute({ platform: this.platform, inbox, route, event, tension, finishRoute })) return;

    const picked = this.resolveCheapModel(bot);
    if (!picked) {
      finishRoute('processed', { pulse_glance_decision: 'sleep' });
      return;
    }

    const actor = botRef(bot.id);
    const modelSelection = bindModel(this.runtime.model, { ...picked.selection, thinking_level: 'off' }, picked.purpose);
    const model = boundModel(this.runtime.model, modelSelection);
    const { readRevision, messages } = buildGlancePrompt(this, bot, event, tension);

    const { l4Shadow, runId, convId, lease } = reserveGlanceBudget({ glance: this, bot, route, tension, actor });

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

    return applyGlanceDecision({ glance: this, inbox, bot, route, event, tension, finishRoute, isHandoff, isOnboarding, actor, readRevision, raw });
  }

  bumpNoProgress(tension, botId, sourceKey, fingerprint) {
    const prevCheck = tension.check_state || {};
    const baseCount = (prevCheck.no_progress_evidence_version || 0) === (tension.evidence_version || 1)
      ? (prevCheck.no_progress_count || 0)
      : 0;
    const nextCount = baseCount + 1;
    const delayMin = backoffMinutesFor(nextCount);
    const nextCheckAt = new Date(Date.now() + delayMin * 60_000).toISOString();
    this.platform.field.updateCheckState(tension.id, {
      last_checked_at: new Date().toISOString(),
      next_check_at: nextCheckAt,
      no_progress_count: nextCount,
      check_outcome: 'no_change',
      decay_energy: true,
    });
    // Advance processed_evidence_version on silent sleep so focus_return / room_entered respects next_check_at.
    this.platform.field.markConsidered?.(tension.id, {
      processedEvidenceVersion: tension.evidence_version || 1,
      nextCheckAt,
      clearPendingSignals: true,
      releaseCognitiveOwner: false,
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
