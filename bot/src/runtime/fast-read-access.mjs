import { botRef, runtimeFailure } from '../storage/runtime-records.mjs';
import { randomUUID } from 'node:crypto';
import { keyOf } from '../../../capabilities/platform/contract.mjs';

export function permissionFallback(stage, connectionId) {
  const preflight = stage === 'preflight';
  return { stage, code: preflight ? 'model_grant_required' : 'connection_forbidden',
    connection_id: connectionId, route: 'main', ...(preflight ? {} : { status: 403 }),
    message: preflight ? `快读预检发现此 Bot 缺少模型连接 ${connectionId} 的授权。消息已转交群主对话。` :
      `发送快读请求前，模型连接 ${connectionId} 的权限检查未通过（平台 403）。消息已转交群主对话。` };
}

export function createFastReadGuard({ reader, bot, roomId, batch, controller }) {
  const actor = botRef(bot.id);
  const space = { kind: 'room', id: roomId };
  const botVersion = bot.control?.control_version;
  const fastReadRunId = randomUUID();
  const eventIds = batch.map(route => route.event_id);
  const conversationId = keyOf('fast_read', bot.id, roomId);
  const context = () => ({
    actor,
    execution_actor: actor,
    controls: [{ target: actor, control_version: botVersion }],
    submitted_by: actor,
    signal: controller.signal,
    origin: {
      bot_id: bot.id,
      conversation_id: conversationId,
      conversation_kind: 'fast_read',
      run_id: fastReadRunId,
      event_ids: eventIds,
      space,
    },
  });
  const check = () => {
    controller.signal.throwIfAborted();
    if (reader.runtime.closed) throw runtimeFailure('runtime_closed', 'The Bot runtime is closing', 503);
    if (reader.runtime.draining || reader.platform.draining)
      throw runtimeFailure('updating', 'Fast-read intake is paused for the update window', 503);
    const currentBot = reader.platform.getBot(bot.id);
    if (!currentBot.enabled || currentBot.control?.control_version !== botVersion)
      throw runtimeFailure('bot_paused', 'The Bot is paused', 409);
    const canJoin = reader.platform.canParticipateInSpace
    ? reader.platform.canParticipateInSpace(actor, space, { requireUnarchived: true })
    : reader.platform.canReadSpace(actor, space);
  if (!canJoin)
      throw runtimeFailure('access_revoked', 'Room access was revoked', 403);
    reader.platform.assertRunAllowed(context());
  };
  return { actor, space, fastReadRunId, eventIds, context, check };
}
