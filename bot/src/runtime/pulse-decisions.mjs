import { backoffMinutesFor } from '../../../capabilities/platform/attention-field.mjs';
import { runtimeRecords as R, now } from '../storage/runtime-records.mjs';
import { extractJsonObject } from './fast-read-decision.mjs';

function sleep({ glance, bot, event, finishRoute, actor, readRevision, resolveReason, latestTension, sourceKey, staleRevision }) {
  if (staleRevision) {
    finishRoute('processed', { pulse_glance_decision: 'sleep' });
    return;
  }
  if (resolveReason) {
    try {
      // Use the revision actually read by the model so concurrent new evidence isn't silently closed.
      glance.platform.field.resolveTension(latestTension.id, readRevision, actor, resolveReason);
      glance.platform.deliveries.recordAutonomousWake(bot.id, sourceKey, event.fingerprint || '', {
        mode: 'glance',
        progressed: true,
      });
    } catch {
      // Bot not allowed or revision moved due to concurrent update: keep silent.
      if (glance.platform.field.getTension(latestTension.id)?.revision === readRevision) {
        glance.bumpNoProgress(latestTension, bot.id, sourceKey, event.fingerprint || '');
      }
    }
  } else {
    glance.bumpNoProgress(latestTension, bot.id, sourceKey, event.fingerprint || '');
  }
  finishRoute('processed', { pulse_glance_decision: 'sleep' });
  return;
}

function defer({ glance, bot, event, finishRoute, parsed, latestTension, sourceKey, staleRevision }) {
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
  const nextCheckAt = new Date(Date.now() + delayMin * 60_000).toISOString();
  glance.platform.field.updateCheckState(latestTension.id, {
    last_checked_at: new Date().toISOString(),
    next_check_at: nextCheckAt,
    no_progress_count: nextCount,
    check_outcome: isActiveWait ? 'active_wait' : 'no_change',
    ...(waitReason !== undefined ? { wait_reason: waitReason } : {}),
    ...(reactConds && reactConds.length ? { reactivation_conditions: reactConds } : {}),
    decay_energy: !isActiveWait,
  });
  // Advance processed_evidence_version atomically with defer so presence transitions (focus_return / room_entered)
  // respect next_check_at unless genuinely newer evidence arrives.
  glance.platform.field.markConsidered?.(latestTension.id, {
    processedEvidenceVersion: latestTension.evidence_version || 1,
    nextCheckAt,
    clearPendingSignals: true,
    releaseCognitiveOwner: false,
  });
  glance.platform.deliveries.recordAutonomousWake(bot.id, sourceKey, event.fingerprint || '', {
    mode: 'glance',
    progressed: isActiveWait ? null : false,
  });
  finishRoute('processed', { pulse_glance_decision: 'defer' });
  return;
}

function suggestIdea({ glance, bot, event, finishRoute, actor, readRevision, parsed, latestTension, sourceKey, staleRevision }) {
  const idea = parsed.idea && typeof parsed.idea === 'object' ? parsed.idea : {};
  const reason = String(parsed.resolve_reason || idea.title || '快读层静默结案，不向主群发建议卡').trim();
  if (!staleRevision && ['team.reflect', 'capability', 'personal.discovery'].includes(latestTension.domain)) {
    try { glance.platform.field.resolveTension(latestTension.id, readRevision, actor, reason); } catch {}
  } else {
    glance.bumpNoProgress(latestTension, bot.id, sourceKey, event.fingerprint || '');
  }
  finishRoute('processed', { pulse_glance_decision: 'sleep' });
  return;
}

function requestReflection({ glance, bot, finishRoute, brief, latestTension, sourceKey, staleRevision }) {
  const settings = glance.platform.nerves?.readProactiveSettings?.() || {};
  const shadowMode = settings.l4_shadow_enabled === true;
  if (!staleRevision && glance.runtime.reflection?.enqueue) {
    // P0.1 / Section 4.3 #3: NEVER call markConsidered BEFORE reflection enqueue succeeds!
    // Persist a durable follow-up action if enqueue is deferred/rejected so the evidence is NEVER lost.
    const enqResult = glance.runtime.reflection.enqueue({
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
        glance.platform.cognitionStore?.upsertFollowUpAction?.({
          idempotency_key: `reflect_esc:${latestTension.id}:v${latestTension.evidence_version || 1}`,
          action_kind: 'reflect_escalate',
          target_kind: 'cognitive_tension',
          target_id: latestTension.id,
          room_id: latestTension.room_id || null,
          evidence_version: latestTension.evidence_version || 1,
          target_version: latestTension.revision || 1,
          owner_bot_id: bot.id,
          shadow: shadowMode,
          stop_epoch: latestTension.room_id ? (glance.platform.deliveries?.roomStopEpoch?.(latestTension.room_id) ?? 0) : 0,
          retry_reason: reason,
          next_run_at: new Date(Date.now() + 5 * 60_000).toISOString(),
          payload: {
            brief: brief || latestTension.summary,
            bot_id: bot.id,
            source_key: sourceKey,
          },
        });
      } catch {}
      glance.platform.field.updateCheckState(latestTension.id, {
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

function wakeMain({ glance, inbox, bot, route, finishRoute, isHandoff, isOnboarding, mode, brief, latestTension, sourceKey }) {
  const settings = glance.platform.nerves?.readProactiveSettings?.() || {};
  if (!isHandoff && !isOnboarding) {
    const liveRoom = latestTension.room_id ? glance.platform.store.get('rooms', latestTension.room_id) : null;
    const roomPolicy = liveRoom?.initiative_policy || (liveRoom?.id === 'summon-hub' ? 'ambient' : 'important_only');
    if (settings.implicit_proactive_enabled === false || roomPolicy === 'off') {
      finishRoute('processed', { pulse_glance_decision: 'sleep' });
      return;
    }
  }
  if (!isHandoff && !isOnboarding) {
    const userLimits = settings.user_configured_limits || {};
    const guard = glance.platform.deliveries.checkAutonomousWakeGuard(bot.id, sourceKey, `${latestTension.revision}:${mode}`, {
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
    const roomCheck = glance.platform.nerves?.canSendProactiveRoomMessage?.(latestTension.room_id, latestTension);
    if (roomCheck && !roomCheck.allowed) {
      const nextCheckAt = new Date(Date.now() + 60 * 60_000).toISOString();
      glance.platform.field.updateCheckState(latestTension.id, {
        last_checked_at: new Date().toISOString(),
        next_check_at: nextCheckAt,
      });
      glance.platform.field.markConsidered?.(latestTension.id, {
        processedEvidenceVersion: latestTension.evidence_version || 1,
        nextCheckAt,
        clearPendingSignals: true,
        releaseCognitiveOwner: false,
      });
      finishRoute('processed', { pulse_glance_decision: 'defer' });
      return;
    }
    if (latestTension.room_id && latestTension.subject) {
      glance.platform.nerves?.noteProactiveRoomMessageSent?.(latestTension.room_id, latestTension.subject);
    }
  }

  glance.platform.deliveries.recordAutonomousWake(bot.id, sourceKey, `${latestTension.revision}:${effectiveMode}`, {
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

export function applyGlanceDecision({ glance, inbox, bot, route, event, tension, finishRoute, isHandoff, isOnboarding, actor, readRevision, raw }) {
  const parsed = extractJsonObject(raw) || {};
  const action = typeof parsed.action === 'string' ? parsed.action.trim().toLowerCase() : 'sleep';
  const mode = parsed.mode === 'room' ? 'room' : 'private';
  const brief = typeof parsed.brief === 'string' ? parsed.brief.trim() : '';
  const resolveReason = typeof parsed.resolve_reason === 'string' ? parsed.resolve_reason.trim() : '';

  // Freshness re-check before applying side effects
  const latestTension = glance.platform.field.getTension(tension.id);
  if (!latestTension || !['open', 'active'].includes(latestTension.status)) {
    finishRoute('processed', { pulse_glance_decision: 'sleep' });
    return;
  }

  const sourceKey = event.source_key || `tension:${tension.id}`;
  const staleRevision = latestTension.revision !== readRevision;

  if (action === 'sleep') {
    return sleep({ glance, bot, event, finishRoute, actor, readRevision, resolveReason, latestTension, sourceKey, staleRevision });
  }

  if (action === 'defer') {
    return defer({ glance, bot, event, finishRoute, parsed, latestTension, sourceKey, staleRevision });
  }

  // PulseGlance (lightweight fast-read layer) must never fabricate user-facing approval cards.
  if (action === 'idea') {
    return suggestIdea({ glance, bot, event, finishRoute, actor, readRevision, parsed, latestTension, sourceKey, staleRevision });
  }

  if (action === 'reflect') {
    return requestReflection({ glance, bot, finishRoute, brief, latestTension, sourceKey, staleRevision });
  }

  if (action === 'wake_main') {
    return wakeMain({ glance, inbox, bot, route, finishRoute, isHandoff, isOnboarding, mode, brief, latestTension, sourceKey });
  }

  finishRoute('processed', { pulse_glance_decision: 'sleep' });
}
