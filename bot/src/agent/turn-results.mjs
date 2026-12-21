import { textMessage } from '../context/projection.mjs';

export function recordMessage(turn, event) {
  const { engine, job, inbox, runId, conversation, isRoomConversation, completedEvents } = turn;
  if (event.type === 'message_end' && event.message.role !== 'system' && event.message.role !== 'user') {
    const message = engine.clean(event.message);
    if (message.role === 'assistant' && message.stopReason === 'aborted' && (job.preemptedForActivity || job.fastReadInterrupted)) {
      if (Array.isArray(message.nativeSearchEvidence) && message.nativeSearchEvidence.length) {
        turn.pendingNativeSearchEvidence = message.nativeSearchEvidence.map(item => ({
          source: item.source || 'web',
          tool_execution_status: item.tool_execution_status || (item.tool_executed ? 'completed' : 'not_observed'),
          evidence_status: item.evidence_status || 'unknown',
          ...(Array.isArray(item.tool_calls) && item.tool_calls.length ? { tool_calls: item.tool_calls } : {}),
          ...(Array.isArray(item.structured_citations) && item.structured_citations.length ? { structured_citations: item.structured_citations } : {}),
          ...(Array.isArray(item.text_urls) && item.text_urls.length ? { text_urls: item.text_urls } : {}),
          ...(item.tool_error ? { tool_error: item.tool_error } : {}),
        }));
      }
      turn.last = message;
      return;
    }
    inbox.append(runId, { ...message, view_revision: turn.authorizedView });
    if (message.role === 'assistant') {
      const reportedInput = message.generationBudget?.input;
      const convPatch = {};
      if (Number.isSafeInteger(reportedInput) && reportedInput > 0) {
        turn.lastReportedInputTokens = reportedInput;
        const prevPeak = inbox.conversation(conversation.id)?.peak_input_tokens ?? 0;
        convPatch.last_input_tokens = reportedInput;
        if (reportedInput > prevPeak) convPatch.peak_input_tokens = reportedInput;
        if (turn.lastRawEstimate > 0) {
          const observedRatio = reportedInput / turn.lastRawEstimate;
          if (observedRatio >= 0.6 && observedRatio <= 2.5) {
            turn.calibrationRatio = Number((turn.calibrationRatio * 0.3 + observedRatio * 0.7).toFixed(3));
            convPatch.token_calibration_ratio = turn.calibrationRatio;
          }
        }
      }
      if (message.roomCacheThroughMessageId && isRoomConversation) {
        convPatch.room_cache_through_message_id = message.roomCacheThroughMessageId;
      }
      convPatch.last_model_call_at = Date.now();
      if (Object.keys(convPatch).length) {
        inbox.putConversation({ id: conversation.id, ...convPatch });
      }
      if (Array.isArray(message.nativeSearchEvidence) && message.nativeSearchEvidence.length) {
        turn.pendingNativeSearchEvidence = message.nativeSearchEvidence.map(item => ({
          source: item.source || 'web',
          tool_execution_status: item.tool_execution_status || (item.tool_executed ? 'completed' : 'not_observed'),
          evidence_status: item.evidence_status || 'unknown',
          ...(Array.isArray(item.tool_calls) && item.tool_calls.length ? { tool_calls: item.tool_calls } : {}),
          ...(Array.isArray(item.structured_citations) && item.structured_citations.length ? { structured_citations: item.structured_citations } : {}),
          ...(Array.isArray(item.text_urls) && item.text_urls.length ? { text_urls: item.text_urls } : {}),
          ...(item.tool_error ? { tool_error: item.tool_error } : {}),
        }));
      }
      turn.last = message;
      if (['stop', 'toolUse'].includes(message.stopReason)) for (const id of turn.modelEventIds) completedEvents.add(id);
      if (message.stopReason === 'stop') {
        turn.outcome = responseResult(message, completedEvents);
        if (!job.hasNewInput(turn.boundary.current.map(event => event.id)))
          inbox.putRun({ id: runId, model_outcome: turn.outcome, model_outcome_uses_view: turn.authorizedView });
      }
    }
  }
}

export async function finishTurn(turn, { message, toolResults }) {
  const { signal, job } = turn;
  if (signal.aborted || turn.failure || ['error', 'aborted', 'length'].includes(message.stopReason)) return { action: 'end' };
  if (message.stopReason === 'stop' && job.hasNewInput(turn.boundary.current.map(event => event.id))) return { action: 'continue' };
  if (message.stopReason === 'stop') return finishResponse(turn, message);
  if (turn.isRoomConversation && message.stopReason === 'toolUse') return finishRoomTools(turn, message, toolResults);
}

function finishResponse(turn, message) {
  const { isRoomConversation, conversation, inbox, runId, job } = turn;
  const isPublicRoomSpace = isRoomConversation && conversation.space?.kind === 'room';
  if (isPublicRoomSpace && turn.nudgedUnsentCycleKey !== turn.currentCycleKey && !turn.cycleSentMessage) {
    const plainText = (message.content || [])
      .filter(part => part.type === 'text' && typeof part.text === 'string')
      .map(part => part.text)
      .join('')
      .trim();
    const hasOpenWaits = inbox.hasOpenWaits(runId);
    const wokenByUser = (turn.boundary?.current || []).some(event => event?.type === 'message' && event.author?.kind === 'user');
    const wokenByUserOrReceipt = wokenByUser || (turn.boundary?.current || []).some(event => event?.type === 'call.receipt' && event.status === 'completed');
    const isResearchWork = turn.job.conversation?.work_kind === 'research';
    // Purely structural check: zero natural-language wordlists or character-length gates.
    const needsUnsentNudge = !isResearchWork && Boolean(plainText) && (
      (!hasOpenWaits && (turn.cycleClosedTask || wokenByUserOrReceipt))
      || (hasOpenWaits && wokenByUser && !turn.cycleDispatchedWork)
    );
    if (needsUnsentNudge) {
      turn.nudgedUnsentCycleKey = turn.currentCycleKey;
      turn.pendingUnsentCheckMessage = {
        ...textMessage({
          type: 'unsent_text_check',
          note: '你刚才输出了文本但未调用 send，群里用户看不到。若这是要给用户的回复或汇报，请调用 send（省略 to 默认发本群，带 end_turn:true）发出；若你本意就是保持静默，直接结束即可。',
        }),
        view_revision: turn.authorizedView,
        unsent_check: true,
      };
      return { action: 'continue' };
    }
  }
  job.finishInput();
}

function finishRoomTools(turn, message, toolResults) {
  const { inbox, runId, job, completedEvents } = turn;
  const toolCalls = (message.content || []).filter(part => part.type === 'toolCall');
  const callRecordsByModelId = new Map(inbox.calls(runId).map(call => [call.model_call_id, call]));
  for (const part of toolCalls) {
    const rec = callRecordsByModelId.get(part.id);
    if (part.name === 'send' && rec?.state === 'completed' && rec.result?.sent !== false && Boolean(rec.result?.message?.id)) {
      turn.cycleSentMessage = true;
    }
    if (part.name === 'detach_to_focus' && rec?.state === 'completed' && Boolean(rec.result?.id)) {
      turn.cycleSentMessage = true;
    }
    if (part.name === 'update_task' && rec?.state === 'completed') {
      const nextStatus = rec.result?.status || part.arguments?.status;
      if (nextStatus === 'completed' || nextStatus === 'waiting' || nextStatus === 'awaiting_user') turn.cycleClosedTask = true;
      const nextIntent = rec.result?.intent || part.arguments?.intent;
      if (nextIntent === 'execute') job.cycleEnteredExecution = true;
    }
    if ((part.name === 'open_session' || part.name === 'send_input' || part.name === 'stop_session') &&
        ['completed', 'submitted'].includes(rec?.state) && rec?.result?.executed !== false) {
      turn.cycleDispatchedWork = true;
      if (part.name === 'open_session') {
        job.cycleOpenedSession = true;
        const eng = String(part.arguments?.engine || '').trim().toLowerCase();
        if (part.arguments?.access !== 'read' && eng !== 'exec') job.cycleEnteredExecution = true;
      }
    }
  }
  if (!job.hasNewInput(turn.boundary.current.map(event => event.id))) {
    const hasToolError = Array.isArray(toolResults) && toolResults.some(res => res?.isError);
    if (!hasToolError && toolCalls.length > 0 && toolCalls.every(part => part.name === 'detach_to_focus')) {
      const allDetached = toolCalls.every(part => {
        const rec = callRecordsByModelId.get(part.id);
        return rec?.state === 'completed' && Boolean(rec.result?.id);
      });
      if (allDetached) {
        turn.outcome = responseResult(message, completedEvents);
        inbox.putRun({ id: runId, model_outcome: turn.outcome, model_outcome_uses_view: turn.authorizedView });
        job.finishInput();
        turn.terminalOutputCompleted = true;
        return { action: 'end' };
      }
    }
    const allowedEndTools = new Set(['send', 'open_session', 'send_input', 'update_task']);
    if (toolCalls.length > 0 && toolCalls.every(part => allowedEndTools.has(part.name))) {
      if (!hasToolError) {
        const sendCalls = toolCalls.filter(part => part.name === 'send');
        const dispatchCalls = toolCalls.filter(part => part.name === 'open_session' || part.name === 'send_input');
        const endTurnCandidates = [...sendCalls, ...dispatchCalls];
        const requestedEndTurn = endTurnCandidates.some(part => part.arguments?.message?.end_turn === true || part.arguments?.end_turn === true);
        const allSendsDelivered = sendCalls.every(part => {
          const rec = callRecordsByModelId.get(part.id);
          return rec?.state === 'completed' && rec.result?.sent !== false && Boolean(rec.result?.message?.id);
        });
        const allDispatchesAccepted = dispatchCalls.every(part => {
          const rec = callRecordsByModelId.get(part.id);
          return ['completed', 'submitted'].includes(rec?.state) && rec.result?.executed !== false && rec.result?.status !== 'room_activity_changed';
        });
        if (endTurnCandidates.length > 0 && requestedEndTurn && allSendsDelivered && allDispatchesAccepted) {
          turn.outcome = responseResult(message, completedEvents);
          inbox.putRun({ id: runId, model_outcome: turn.outcome, model_outcome_uses_view: turn.authorizedView });
          job.finishInput();
          turn.terminalOutputCompleted = true;
          return { action: 'end' };
        }
      }
    }
  }
}

function responseResult(message, events) {
  return {
    eventIds: [...events],
    text: message.content.filter(part => part.type === 'text').map(part => part.text).join('\n'),
    model: message.model,
    response_id: message.responseId,
    ...(Array.isArray(message.nativeSearchEvidence) && message.nativeSearchEvidence.length
      ? { native_search_evidence: message.nativeSearchEvidence }
      : {}),
  };
}
