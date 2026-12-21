import { ModelProvider } from './provider.mjs';
import { getPiWatch } from './turn-tools.mjs';
import { fitConversation } from './conversation-history.mjs';
import { streamModel } from './model-stream.mjs';
import { executeTurn } from './model-turn.mjs';
import { invokeTool } from './tool-invocation.mjs';

export class BotEngine {
  constructor({ model, platform, usage, toolSpecs, emit, clean, reportUsageError }) {
    Object.assign(this, { model, platform, toolSpecs, emit, clean });
    this.provider = new ModelProvider({ ...model, redact: clean, recordUsage: record => usage?.save(record),
      reportUsageError,
      onVisionUnsupported: info => this.platform?.models?.handleRuntimeVisionFailure?.(info),
      onSpeedInFlight: (settingId, tokenId, active) => this.platform?.inferenceSpeed?.markInFlight?.(settingId, tokenId, active),
      onSpeedResult: info => this.platform?.inferenceSpeed?.recordChatResult?.(info) });
    this.piSessionWatch = new Map();
  }

  getPiWatch(sessionId) {
    return getPiWatch(this.piSessionWatch, sessionId);
  }

  async execute(job) {
    return executeTurn(this, job);
  }

  async stream(job, model, context, options, maxTokens, purpose) {
    return streamModel(this, job, model, context, options, maxTokens, purpose);
  }

  async invoke(job, name, modelCallId, args, signal, model) {
    return invokeTool(this, job, name, modelCallId, args, signal, model);
  }

  async fit(job, compress, system, history, transcript, tail, budget, boundary, calibrationRatio = 1, callByModelId = null) {
    return fitConversation(job, compress, system, history, transcript, tail, budget, boundary, calibrationRatio, callByModelId);
  }

  stop() { this.provider.stop(); }
}
