import { runtimeRecords as R, now } from '../storage/runtime-records.mjs';
import { eggbotRole } from '../../../capabilities/bot-management/roles.mjs';
import { batchHasImages } from './fast-read-routing.mjs';
import { roomHasInspectableAttachedWorkspace } from '../../../capabilities/models/service.mjs';
import { wakeupRecords } from '../../../capabilities/platform/delivery.mjs';
import { keyOf } from '../../../capabilities/platform/contract.mjs';

function saveBatchWatermark({ inbox, bot, cacheThroughMessageId, roomId, maxSeqRoute }) {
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
}

function selectBatchTracks({ reader, bot, room, batch, decisions, msgById, roomId }) {
  const liveBot = reader.platform.store.get('platform-bots', bot.id) || bot;
  const isEggBot = (liveBot.built_in_role?.id || 'default') === eggbotRole;
  const liveRoom = reader.platform.store.get('rooms', roomId) || room;
  let batchWantsDeep = false;
  let batchHasResearch = false;
  let batchHasMain = false;
  let explicitlyAddressed = false;
  for (const route of batch) {
    const dec = decisions.get(route.event_id);
    if (dec?.route === 'main') {
      batchHasMain = true;
      if (dec.track === 'deep') batchWantsDeep = true;
      const hasResearchTarget = dec.work_kind === 'research'
        || (Array.isArray(dec.targets) && dec.targets.some(t => t.to === 'research' && ['wake', 'hint', 'interrupt'].includes(t.action)));
      if (hasResearchTarget) batchHasResearch = true;
      const mentions = route.event?.mentions || msgById?.get?.(route.event_id)?.mentions || [];
      if (Array.isArray(mentions) && mentions.includes(bot.id)) explicitlyAddressed = true;
    }
  }

  let resolvedMainTrack = 'normal';
  let resolvedResearchTrack = 'normal';
  let resolvedResearchBackend = null;
  const deepTrack = reader.runtime.deepTrack || null;
  if (!isEggBot && batchHasMain && deepTrack) {
    const hasImages = batchHasImages(batch, msgById, liveRoom);
    if (batchHasResearch) {
      const existing = deepTrack.get(roomId, Date.now(), bot.id);
      if (existing && existing.backend === 'engine') {
        deepTrack.touch(roomId, Date.now(), bot.id);
        resolvedResearchTrack = 'deep';
        resolvedResearchBackend = 'engine';
      } else {
        const hasAttachedWs = roomHasInspectableAttachedWorkspace(reader.platform, roomId);
        // Attached workspace is an environment fact; do not force every research topic into local code archaeology.
        const needsCodeInspection = false;
        const originalsToInspect = hasImages ? ['attachments'] : [];
        const target = reader.platform.models?.resolveDeepTrack?.(liveBot, {
          roomId,
          hasWorkspace: hasAttachedWs,
          hasImages,
          needsCodeInspection,
          originalsToInspect,
          allowEngine: true,
        });
        if (target && target.mode !== 'none') {
          const entered = deepTrack.enter(roomId, bot.id, target);
          if (entered) {
            resolvedResearchTrack = 'deep';
            resolvedResearchBackend = entered.backend;
          }
        }
      }
    }
    if (batchWantsDeep) {
      // Core main conversation ALWAYS elevates in-place via chat deep upgrade (never hijacked to deep_engine).
      const chatTarget = reader.platform.models?.resolveDeepTrack?.(liveBot, {
        roomId,
        hasImages,
        allowEngine: false,
      });
      if (chatTarget && chatTarget.mode === 'chat') {
        if (!batchHasResearch) deepTrack.enter(roomId, bot.id, chatTarget);
        resolvedMainTrack = 'deep';
      } else {
        resolvedMainTrack = 'deep';
      }
    } else if (!batchHasResearch) {
      // Explicit normal route for this member cleanly exits its own deep elevation window.
      deepTrack.exit(roomId, 'switched_to_normal', { onlyIfBotId: bot.id });
    }
  }
  return { liveRoom, resolvedMainTrack, resolvedResearchTrack, resolvedResearchBackend };
}

function publishBatchResults({ reader, inbox, bot, fallbackReason, naming, roomId, quietEventIds, mainEventIds, fallbackEventIds,
  maxQuietPos, plannedActivity, liveRoom, resolvedMainTrack, resolvedResearchTrack, resolvedResearchBackend }) {
  if (naming && (naming.roomTitle || naming.leadName)) {
    try {
      reader.platform.applyAutoGroupNaming?.(roomId, bot.id, naming);
    } catch {}
  }

  if (mainEventIds.length) {
    for (const eventId of mainEventIds) {
      reader.platform.room?.ackMessage?.(roomId, eventId, bot.id, '收到');
    }
    const anyDeep = resolvedMainTrack === 'deep' || resolvedResearchTrack === 'deep';
    const deepDefaultActivity = resolvedResearchBackend === 'engine' && Boolean(liveRoom?.attached_workspaces?.length)
      ? '正在结合源码深度推演方案'
      : '正在深度推演方案';
    const displayActivity = anyDeep
      ? (plannedActivity || deepDefaultActivity)
      : (plannedActivity || '正在分析需求');
    reader.runtime.setLiveActivity?.(bot.id, roomId, {
      phase: 'planned',
      text: displayActivity,
    });
  } else {
    reader.runtime.clearLiveActivity?.(bot.id, roomId, ['fast_read']);
  }

  if (quietEventIds.length) {
    reader.runtime.consumeDeliveries(inbox, quietEventIds);
    if (maxQuietPos) {
      reader.platform.deliveries.advanceObservationQuiet(bot.id, roomId, maxQuietPos, quietEventIds);
    } else {
      reader.platform.deliveries.releaseSuspendedObservation(bot.id, roomId, quietEventIds);
    }
    const base = reader.platform.store.get(wakeupRecords, keyOf('room_base', bot.id, roomId));
    if (base?.observation && base.enabled && base.member_active !== false && !base.observation.pending) {
      reader.platform.deliveries.queueDueObservation(base);
    }
  }

  reader.runtime.emit('fast_read.completed', {
    bot_id: bot.id,
    room_id: roomId,
    quiet: quietEventIds.length,
    main: mainEventIds.length,
    fallback: fallbackEventIds.length,
  });
  if (fallbackEventIds.length) {
    reader.runtime.emit('fast_read.fallback', {
      bot_id: bot.id,
      room_id: roomId,
      event_ids: fallbackEventIds,
      reason: fallbackReason || 'incomplete_fields',
    });
  }
  return {
    committedEventIds: [...quietEventIds, ...mainEventIds],
    quietEventIds,
    mainEventIds,
    fallbackEventIds,
  };
}

export async function commitDecisions(reader, inbox, bot, room, batch, decisions, cacheThroughMessageId, check, fallbackReason = null, diagnostic = null, naming = null, msgById = null) {
  const roomId = room.id;
  check();

  const quietEventIds = [];
  const mainEventIds = [];
  const fallbackEventIds = [];
  let maxSeqRoute = null;
  let maxQuietPos = null;
  let plannedActivity = null;

  const { liveRoom, resolvedMainTrack, resolvedResearchTrack, resolvedResearchBackend } = selectBatchTracks({ reader, bot, room, batch, decisions, msgById, roomId });

  inbox.store.transaction(() => {
    for (const route of batch) {
      const live = inbox.store.getRecord(R.route, route.id);
      if (!live || live.state !== 'pending' || live.run_id || live.fast_read_decision) continue;
      const seq = route.event?.sequence ?? 0;
      if (!maxSeqRoute || seq > (maxSeqRoute.event?.sequence ?? 0)) maxSeqRoute = route;
      const decision = decisions.get(route.event_id) || { route: 'main', track: 'normal', activity: null, fallback: true };
      if (decision.route === 'quiet') {
        inbox.store.putRecord(R.route, {
          ...live,
          state: 'processed',
          fast_read_decision: 'quiet',
          ...(Array.isArray(decision.targets) && decision.targets.length ? { fast_read_targets: decision.targets } : {}),
          ...(decision.fallback ? { fast_read_fallback: true } : {}),
          processed_at: now(),
        });
        quietEventIds.push(route.event_id);
        if (decision.fallback) fallbackEventIds.push(route.event_id);
        if (Number.isSafeInteger(seq) && (!maxQuietPos || seq > maxQuietPos.sequence)) {
          maxQuietPos = { id: route.event_id, sequence: seq };
        }
      } else {
        // #12: Only stamp deep track onto routes that actually asked for deep (or research); only research may use engine backend!
        const routeWantsResearch = decision.work_kind === 'research'
          || (Array.isArray(decision.targets) && decision.targets.some(t => t.to === 'research' && ['wake', 'hint', 'interrupt'].includes(t.action)));
        const routeTrack = routeWantsResearch
          ? (resolvedResearchBackend ? resolvedResearchTrack : (decision.track === 'deep' ? resolvedMainTrack : 'normal'))
          : (decision.track === 'deep' ? resolvedMainTrack : 'normal');
        const routeDeepBackend = routeWantsResearch
          ? resolvedResearchBackend
          : (routeTrack === 'deep' ? 'chat' : null);
        inbox.store.putRecord(R.route, {
          ...live,
          fast_read_decision: 'main',
          fast_read_track: routeTrack,
          ...(routeTrack === 'deep' && routeDeepBackend ? { fast_read_deep_backend: routeDeepBackend } : {}),
          ...(decision.work_kind ? { fast_read_work_kind: decision.work_kind } : {}),
          ...(decision.matter_key ? { fast_read_matter_key: decision.matter_key } : {}),
          ...(decision.elevated_effort ? { elevated_effort: decision.elevated_effort } : {}),
          ...(Array.isArray(decision.targets) && decision.targets.length ? { fast_read_targets: decision.targets } : {}),
          ...(decision.fallback ? { fast_read_fallback: true } : {}),
          ...(decision.fallback && diagnostic ? { fast_read_diagnostic: diagnostic } : {}),
          fast_read_at: now(),
        });
        mainEventIds.push(route.event_id);
        if (decision.activity) plannedActivity = decision.activity;
        if (decision.fallback) fallbackEventIds.push(route.event_id);
      }
    }
    saveBatchWatermark({ inbox, bot, cacheThroughMessageId, roomId, maxSeqRoute });
  });

  return publishBatchResults({ reader, inbox, bot, fallbackReason, naming, roomId, quietEventIds, mainEventIds, fallbackEventIds,
    maxQuietPos, plannedActivity, liveRoom, resolvedMainTrack, resolvedResearchTrack, resolvedResearchBackend });
}
