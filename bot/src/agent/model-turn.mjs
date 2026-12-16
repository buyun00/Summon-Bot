import { Agent } from '@earendil-works/pi-agent-core';
import { toToolDeclaration } from '@earendil-works/pi-ai';
import { collectBotContextBundle } from '../../../capabilities/bot-management/folders.mjs';
import { eggbotRole } from '../../../capabilities/bot-management/roles.mjs';
import { auxiliaryOutputBudget, boundModel, lowestThinkingLevel } from './model.mjs';
import { textMessage } from '../context/projection.mjs';
import { runtimeFailure } from '../storage/runtime-records.mjs';
import { createTurnTools } from './turn-tools.mjs';
import { buildSystemMessage, prepareRequest, recordInjection } from './turn-request.mjs';
import { finishTurn, recordMessage } from './turn-results.mjs';

function createTurn(engine, job) {
  const { inbox, conversation, binding, runId, signal, refresh, check } = job;
  const model = boundModel(engine.model, binding.model);
  const isPiSession = Boolean(conversation.session_id);
  const isRoomConversation = conversation.kind === 'room' && !conversation.session_id;
  const isDeepDiscuss = Boolean(isRoomConversation && conversation.track === 'deep');
  const isEggBot = (binding.built_in_role?.id || 'default') === eggbotRole;
  const { tools, refreshToolProgress, isPiToolsExhausted } = createTurnTools(engine, job, model, { isPiSession, isRoomConversation, isEggBot });
  const folderBundle = collectBotContextBundle(engine.platform.dataRoot, conversation.bot_id);
  const systemBase = buildSystemMessage(
    { role: 'system', timestamp: Date.parse(conversation.created_at), toolsAdded: tools.map(toToolDeclaration) },
    { isRoomConversation, isDeepDiscuss, binding, duty: '', botId: conversation.bot_id, folderBundle },
  );
  const outputReserve = Math.max(128, Math.min(model.maxTokens, 65536, Math.floor(model.contextWindow * 0.15)));
  const outputTokens = outputReserve;
  const inputBudget = Math.max(1024, Math.min(
    Math.floor(model.contextWindow * 0.85),
    model.contextWindow - outputReserve - 512,
  ));
  const calibrationRatio = inbox.conversation(conversation.id)?.token_calibration_ratio ?? 1;
  const lastReportedInputTokens = inbox.conversation(conversation.id)?.last_input_tokens ?? 0;
  let compactPlan = null;
  let resumeCompactCheckedForStart = 0;
  const savedCompacted = isRoomConversation ? inbox.compactedPrefix(runId) : null;
  if (savedCompacted && Array.isArray(savedCompacted.messages) && Number.isSafeInteger(savedCompacted.prefixLen)) {
    compactPlan = {
      prefixLen: savedCompacted.prefixLen,
      fingerprint: savedCompacted.fingerprint || '',
      authorizedView: savedCompacted.authorizedView || null,
      prefixMessages: savedCompacted.messages,
      resumeStartCount: savedCompacted.resumeStartCount ?? 0,
      persisted: true,
    };
    resumeCompactCheckedForStart = savedCompacted.resumeStartCount ?? 0;
  }
  // The SDK hooks share state for this turn only. Parallel jobs get separate cursors and retry state.
  return {
    engine, job, inbox, conversation, binding, runId, signal, refresh, check, model, isPiSession,
    isRoomConversation, isDeepDiscuss, isEggBot, tools, refreshToolProgress, isPiToolsExhausted, systemBase,
    outputReserve, outputTokens, inputBudget, calibrationRatio, lastReportedInputTokens,
    lastRawEstimate: 0,
    last: undefined,
    boundary: undefined,
    failure: undefined,
    modelEventIds: [],
    authorizedView: undefined,
    roomCache: undefined,
    appendAtFetch: [],
    outcome: undefined,
    terminalOutputCompleted: false,
    currentCycleKey: null,
    cycleSentMessage: false,
    cycleClosedTask: false,
    cycleDispatchedWork: false,
    nudgedUnsentCycleKey: null,
    pendingUnsentCheckMessage: null,
    compactPlan,
    resumeCompactCheckedForStart,
    completedEvents: new Set(),
  };
}

function createAgent(turn) {
  const { conversation, engine, job, outputTokens, model, outputReserve, systemBase, tools, binding, check, isDeepDiscuss } = turn;
  const inject = () => recordInjection(turn);
  const requestPurpose = conversation.kind === 'fast_read' ? 'fast_read'
    : conversation.session_id ? 'pi_session'
    : isDeepDiscuss ? 'deep_discuss' : 'conversation';
  const onBeforeFetchError = error => { turn.failure = error; };
  const streamFn = (selected, context, options) => engine.stream(job, selected, context,
    {
      ...options,
      roomCache: turn.roomCache,
      inject,
      neededView: turn.authorizedView,
      onBeforeFetchError,
      currentInboundEvents: requestPurpose === 'conversation' || requestPurpose === 'deep_discuss' || requestPurpose === 'pi_session' ? (turn.boundary?.current || []) : [],
    }, outputTokens, requestPurpose)
    .catch(error => { turn.failure = error; throw error; });
  const compressReasoning = lowestThinkingLevel(model);
  const compressMaxTokens = auxiliaryOutputBudget(model, {
    targetOutputTokens: 8192,
    reasoningHeadroom: 16384,
    cap: Math.max(24576, outputReserve),
  });
  const compress = async messages => {
    const response = await engine.stream(
      job,
      model,
      { messages },
      { neededView: turn.authorizedView, onBeforeFetchError, reasoning: compressReasoning },
      compressMaxTokens,
      'compression',
    );
    const answer = await response.result();
    if (turn.failure) throw turn.failure;
    if (answer?.providerFault?.code) {
      throw runtimeFailure(
        answer.providerFault.code,
        answer.errorMessage || 'Model authentication or quota error',
        answer.providerFault.http_status || (answer.providerFault.code === 'quota_exhausted' ? 402 : 401),
        { connection_id: answer.providerFault.connection_id, http_status: answer.providerFault.http_status },
      );
    }
    if (answer?.transportFailure?.retryable) {
      throw runtimeFailure(
        'model_transport_interrupted',
        answer.errorMessage || 'Model connection was interrupted during compression',
        503,
        { phase: answer.transportFailure.phase },
      );
    }
    return answer;
  };
  const agent = new Agent({ initialState: { messages: [systemBase], model, tools, thinkingLevel: binding.model.thinking_level ?? 'off' },
    streamFn, sessionId: conversation.id, toolExecution: 'sequential' });
  const unsub = agent.subscribe(event => recordMessage(turn, event));
  agent.prepareRequest = request => prepareRequest(turn, request, compress);
  agent.beforeToolCall = async () => {
    try {
      await job.checkInstallation();
      check();
      const view = await job.view();
      if (view.view_revision !== turn.authorizedView) throw runtimeFailure('access_changed', 'Execution authorization changed before tool submission', 409);
      check();
    } catch (error) { turn.failure = error; throw error; }
  };
  agent.finishTurn = update => finishTurn(turn, update);
  return { agent, unsub };
}

export async function executeTurn(engine, job) {
  const turn = createTurn(engine, job);
  const { signal, check, runId } = turn;
  const { agent, unsub } = createAgent(turn);
  const abort = () => agent.abort();
  signal.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      check();
      job.preemptedForActivity = false;
      job.fastReadInterrupted = false;
      turn.failure = null;
      turn.last = null;
      turn.terminalOutputCompleted = false;
      try {
        await agent.prompt(textMessage({ type: 'execution_boundary', run_id: runId }));
      } catch (promptError) {
        if ((job.preemptedForActivity || job.fastReadInterrupted) && !signal.aborted) continue;
        throw promptError;
      }
      if (signal.aborted) signal.throwIfAborted();
      if ((job.preemptedForActivity || job.fastReadInterrupted) &&
          ((turn.last?.stopReason !== 'stop' && !turn.terminalOutputCompleted) || turn.failure?.code === 'room_activity_preempted' || turn.failure?.code === 'fast_read_interrupted')) {
        continue;
      }
      break;
    }
    if (turn.failure) throw turn.failure;
    if (turn.last?.stopReason !== 'stop' && !turn.terminalOutputCompleted) {
      if (turn.last?.providerFault?.code) {
        throw runtimeFailure(turn.last.providerFault.code, turn.last.errorMessage || 'Model authentication or quota error',
          turn.last.providerFault.http_status || (turn.last.providerFault.code === 'quota_exhausted' ? 402 : 401),
          { connection_id: turn.last.providerFault.connection_id, http_status: turn.last.providerFault.http_status });
      }
      if (turn.last?.transportFailure?.retryable)
        throw runtimeFailure('model_transport_interrupted', turn.last.errorMessage || 'Model connection was interrupted before output', 503,
          { phase: turn.last.transportFailure.phase });
      throw runtimeFailure('model_response_incomplete', turn.last?.errorMessage || 'The model did not complete the turn', 409);
    }
    return turn.outcome;
  } finally { signal.removeEventListener('abort', abort); unsub(); }
}
