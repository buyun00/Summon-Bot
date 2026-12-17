import { textMessage } from '../context/projection.mjs';

export function recordMessage(turn, event) {
  const { engine, job, inbox, runId, conversation, isRoomConversation, completedEvents } = turn;
  if (event.type === 'message_end' && event.message.role !== 'system' && event.message.role !== 'user') {
    const message = engine.clean(event.message);
    if (message.role === 'assistant' && message.stopReason === 'aborted' && (job.preemptedForActivity || job.fastReadInterrupted)) {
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
    const looksIntentionalSilence = !plainText || /^(?:静默|保持静默|无需发言|无需回复|不打扰|已处理|跳过|silent|no reply)[\s。！.!]*$/i.test(plainText);
    const hasOpenWaits = inbox.hasOpenWaits(runId);
    const claimsAsyncWaitWithoutWait = !hasOpenWaits && Boolean(plainText) && /(?:等待.{0,12}(?:回执|完成|跑完|结果)|已启动.{0,12}(?:后台|会话|执行)|waiting for.{0,20}(?:receipt|session|result))/i.test(plainText);
    const wokenByUser = (turn.boundary?.current || []).some(event => event?.type === 'message' && event.author?.kind === 'user');
    const wokenByUserOrReceipt = wokenByUser || (turn.boundary?.current || []).some(event => event?.type === 'call.receipt' && event.status === 'completed');
    if (claimsAsyncWaitWithoutWait) {
      turn.nudgedUnsentCycleKey = turn.currentCycleKey;
      turn.pendingUnsentCheckMessage = {
        ...textMessage({
          type: 'empty_wait_check',
          note: '你刚才提到正在等待后台会话/回执，但平台核查到你当前并没有任何在途异步等待（open_waits = 0）。若遗漏了派工请立即调用 open_session 启动，若任务已结束请直接通过 send 汇报结果或结束。',
        }),
        view_revision: turn.authorizedView,
        unsent_check: true,
      };
      return { action: 'continue' };
    }
    // #6: Internal read-only research work conversations intentionally do not have `send`; never nag them to call `send`!
    const isResearchWork = turn.job.conversation?.work_kind === 'research';
    const needsUnsentNudge = !isResearchWork && (
      (!hasOpenWaits && (turn.cycleClosedTask || (wokenByUserOrReceipt && plainText.length >= 40)))
      || (hasOpenWaits && wokenByUser && !turn.cycleDispatchedWork && plainText.length >= 40)
    );
    if (!looksIntentionalSilence && needsUnsentNudge) {
      turn.nudgedUnsentCycleKey = turn.currentCycleKey;
      turn.pendingUnsentCheckMessage = {
        ...textMessage({
          type: 'unsent_text_check',
          note: '你刚才输出了一段总结文本，但未调用 send，群里用户看不到。若这是要给用户的回复或任务交付汇报，请立即调用 send（省略 to 默认发本群，带 end_turn:true）发出；若你本意就是保持静默不打扰，请直接回复“静默”结束。',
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
    const allowedEndTools = new Set(['send', 'open_session', 'send_input', 'update_task']);
    if (toolCalls.length > 0 && toolCalls.every(part => allowedEndTools.has(part.name))) {
      const hasToolError = Array.isArray(toolResults) && toolResults.some(res => res?.isError);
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
        const emptyWaitClaim = dispatchCalls.length === 0 && !inbox.hasOpenWaits(runId) && sendCalls.some(part => {
          const txt = String(part.arguments?.message?.text || part.arguments?.text || '');
          return /(?:等待.{0,12}(?:回执|完成|跑完|结果)|已启动.{0,12}(?:后台|会话|执行)|waiting for.{0,20}(?:receipt|session|result))/i.test(txt);
        });
        if (endTurnCandidates.length > 0 && requestedEndTurn && allSendsDelivered && allDispatchesAccepted && !emptyWaitClaim) {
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
  return { eventIds: [...events], text: message.content.filter(part => part.type === 'text').map(part => part.text).join('\n'),
    model: message.model, response_id: message.responseId };
}
