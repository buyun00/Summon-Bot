import { bindModel, boundModel } from '../agent/model.mjs';
import { recordKey } from '../storage/runtime-records.mjs';
import { buildFastReadRequest, resolveFastReadAuthAndWorkspace, FAST_READ_MAX_TRACK_TOKENS } from './fast-read-request.mjs';
import { parseFastReadResponse } from './fast-read-decision.mjs';
import { contextTokens } from '../context/projection.mjs';

function shortKeyPart(value, max = 16) {
  const cleaned = String(value || '').trim().replace(/^bot-/, '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!cleaned) return 'x';
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 5)}${cleaned.slice(-5)}`;
}

export function fastReadSessionKey(prefix, botId, roomId) {
  return `${prefix}:${shortKeyPart(botId, 16)}:${shortKeyPart(roomId, 16)}`;
}

export function buildBatchRequest({ reader, bot, roomId, room, liveBot, snapshot, namingContext, evalBatch, evalEventIds, resolved }) {
  const modelSelection = bindModel(reader.runtime.model, resolved, 'fast_read');
  const model = boundModel(reader.runtime.model, modelSelection);
  const modelKey = `${modelSelection.connection_id}:${model.id}`;
  const trackKey = recordKey(bot.id, roomId);
  const existingTrack = reader.tracks.get(trackKey) || null;

  const request = buildFastReadRequest(reader, {
    bot,
    liveBot,
    room,
    roomId,
    batch: evalBatch,
    eventIds: evalEventIds,
    snapshot,
    namingContext,
    model,
    modelKey,
    connectionId: modelSelection.connection_id,
    track: existingTrack,
  });
  return { modelSelection, model, trackKey, request };
}

export function mergeBatchDecisions({ namingContext, fallbackRouteForId, preResolvedDecisions, evalEventIds, forcedMainIds, openPromptIds, answer }) {
  const parsed = parseFastReadResponse(answer, evalEventIds, namingContext, fallbackRouteForId, openPromptIds);
  const mergedDecisions = preResolvedDecisions ? new Map(preResolvedDecisions) : new Map();
  for (const [id, decision] of parsed.decisions.entries()) {
    if (forcedMainIds.has(id) && decision.route !== 'main') {
      mergedDecisions.set(id, { ...decision, route: 'main', activity: decision.activity || '正在查看你的消息' });
    } else {
      mergedDecisions.set(id, decision);
    }
  }
  return { parsed, mergedDecisions };
}

export function publishBatchObservations({ reader, bot, roomId, batch, isGroupLead, evalEventIds, mainRunId, parsed, commitResult }) {
  const committedSet = new Set(commitResult?.committedEventIds || []);
  const allEvalCommitted = evalEventIds.length > 0 && evalEventIds.every(id => committedSet.has(id));

  if (parsed.ok && committedSet.size > 0) {
    if (parsed.closePrompts?.length) {
      try {
        reader.platform.room?.closePrompts?.(roomId, parsed.closePrompts, {
          by: bot.id,
          defaultReason: '已随对话翻篇',
          allowedSenderId: isGroupLead ? null : bot.id,
        });
      } catch {}
    }
    if (parsed.mainDirective && mainRunId && reader.runtime.activeRoomMainJob(bot.id, roomId)?.runId === mainRunId) {
      for (const route of batch) {
        if (committedSet.has(route.event_id) && (route.event?.author?.id === 'user' || route.event?.senderId === 'user')) {
          reader.platform.room?.ackMessage?.(roomId, route.event_id, bot.id, '收到');
        }
      }
      reader.runtime.applyFastReadDirective?.(bot.id, roomId, {
        action: parsed.mainDirective.action,
        reason: parsed.mainDirective.reason,
        source: 'fast_read_message',
        runId: mainRunId,
      });
    }
  }
  return allEvalCommitted;
}

export function commitFastReadTrack({ reader, bot, roomId, controller, namingContext, modelSelection, trackKey, trackPlan, answer, usedAttempt,
  toolCallsUsed, parsed, allEvalCommitted }) {
  // Commit to FastReadTrack ONLY when: first-attempt clean 1-turn parse (no intermediate tool loop),
  // all evaluated items actually committed, same epoch & auth stamp still valid, and resulting track fits budget.
  if (parsed.ok && usedAttempt === 0 && toolCallsUsed === 0 && allEvalCommitted && trackPlan && !controller.signal.aborted) {
    const latestRoom = reader.platform.room.room(roomId, bot.id);
    const latestAuth = resolveFastReadAuthAndWorkspace(reader.platform, bot.id, latestRoom, modelSelection.connection_id);
    if (latestAuth.authStamp !== trackPlan.authStamp || (namingContext && parsed.naming?.roomTitle)) {
      reader.tracks.delete(trackKey);
    } else {
      const current = reader.tracks.get(trackKey);
      const cleanAssistant = reader.runtime.clean(answer);
      if (trackPlan.reuse) {
        if (current && current.epochId === trackPlan.epochId) {
          const nextHistory = [...current.history, trackPlan.deltaMessage, cleanAssistant];
          if (contextTokens([current.systemMessage, current.anchorMessage, ...nextHistory]) <= FAST_READ_MAX_TRACK_TOKENS) {
            current.history = nextHistory;
            current.turns += 1;
            current.lastUsedMs = Date.now();
            current.lastSeenSeq = Math.max(current.lastSeenSeq || 0, trackPlan.maxBatchSeq || 0);
            current.lastStateSigs = trackPlan.stateSigs;
            current.lastStateNonEmpty = trackPlan.stateNonEmpty;
          } else {
            reader.tracks.delete(trackKey);
          }
        }
      } else {
        const nextHistory = [trackPlan.deltaMessage, cleanAssistant];
        if (contextTokens([trackPlan.systemMessage, trackPlan.anchorMessage, ...nextHistory]) <= FAST_READ_MAX_TRACK_TOKENS) {
          reader.tracks.set(trackKey, {
            botId: bot.id,
            roomId,
            epochId: trackPlan.epochId,
            anchorFingerprint: trackPlan.anchorFingerprint,
            systemMessage: trackPlan.systemMessage,
            anchorMessage: trackPlan.anchorMessage,
            history: nextHistory,
            turns: 1,
            lastUsedMs: Date.now(),
            lastSeenSeq: trackPlan.maxBatchSeq || 0,
            lastStateSigs: trackPlan.stateSigs,
            lastStateNonEmpty: trackPlan.stateNonEmpty,
          });
        } else {
          reader.tracks.delete(trackKey);
        }
      }
    }
  }
}
