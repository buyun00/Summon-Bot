import { userDisplayName } from '../../../capabilities/platform/user-profile.mjs';
import { roleNames } from '../../../capabilities/bot-management/roles.mjs';
import { textMessage } from '../context/projection.mjs';
import { botRef, runtimeFailure } from '../storage/runtime-records.mjs';
import { bindModel, boundModel, lowestThinkingLevel } from '../agent/model.mjs';
import { randomUUID } from 'node:crypto';
import { keyOf } from '../../../capabilities/platform/contract.mjs';
import { fastReadSessionKey } from './fast-read-batch.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { extractJsonObject } from './fast-read-decision.mjs';

function buildPeerWatchPrompt(reader, bot, room, activity) {
  const livePresence = reader.runtime.roomLivePresence?.(room.id) || [];
  const selfPresence = livePresence.find(p => p.bot_id === bot.id) || { phase: 'thinking', text: '正在处理中' };
  const memberNameById = new Map((room.members || []).map(id => [id, id === 'user' ? userDisplayName(reader.platform.dataRoot) : (reader.platform.store.get('platform-bots', id)?.name || id)]));
  const payload = {
    type: 'fast_read_peer_watch',
    self: { id: bot.id, name: bot.name, role: bot.built_in_role?.id || 'default', current_work: selfPresence.text },
    peer_activity: {
      actor_id: activity.actor_id,
      actor_name: activity.actor_name,
      tool: activity.tool,
      engine: activity.engine || null,
      ...(activity.workspace ? { workspace: activity.workspace } : {}),
      summary: activity.summary,
    },
    room_sessions: reader.listAllRoomSessions(room.id, memberNameById, bot.id),
    room_tasks: (reader.platform.tasks?.listForRoom(room.id) || [])
      .filter(t => ['active', 'waiting', 'awaiting_user'].includes(t.status))
      .map(t => ({ id: String(t.id).slice(0, 8), title: t.title, status: t.status, owner_bot_id: t.owner_bot_id })),
  };
  const messages = [
    {
      role: 'system',
      timestamp: 0,
      content: `你是 ${bot.name}（Bot ID: ${bot.id}，角色：${roleNames[bot.built_in_role?.id || 'default'] || 'default'}）专属的快速协同守门员。你自己的主对话此刻正在群里干活，刚监测到同伴新发起了一个工作会话。请判断同伴是否已经接手了你主对话正在做的同一件事，只输出单个 JSON 对象：{"action":"continue"|"hint"|"interrupt","reason":"20字以内中文原因"}。若互不冲突输出 continue；若有新背景值得告知输出 hint；若同伴明显已接走同一项活应立刻停止重复工作则输出 interrupt。`,
    },
    textMessage(payload),
  ];
  return messages;
}

export async function runPeerWatch(reader, bot, room, activity, mainJob, controller) {
  const actor = botRef(bot.id);
  const resolved = reader.platform.models.resolveForBot(bot, 'fast_read');
  if (!resolved || reader.platform.modelAccessBlocker(actor, resolved.connection_id)) return;
  if (!mainJob || reader.runtime.activeRoomMainJob?.(bot.id, room.id)?.runId !== mainJob.runId) return;
  const onMainEnd = () => {
    if (!controller.signal.aborted) controller.abort(runtimeFailure('cancelled', 'Main job ended', 409));
  };
  mainJob.signal?.addEventListener?.('abort', onMainEnd, { once: true });
  mainJob.done?.finally?.(onMainEnd);
  const modelSelection = bindModel(reader.runtime.model, resolved, 'fast_read');
  const model = boundModel(reader.runtime.model, modelSelection);
  const messages = buildPeerWatchPrompt(reader, bot, room, activity);
  const runId = randomUUID();
  const convId = keyOf('fast_read_watch', bot.id, room.id);
  const peerSessionKey = fastReadSessionKey('frw', bot.id, room.id);
  const lease = reader.platform.acquireModel({
    actor, execution_actor: actor, submitted_by: actor,
    origin: { bot_id: bot.id, conversation_id: convId, conversation_kind: 'fast_read', run_id: runId,
      event_ids: mainJob.context().origin.event_ids, space: { kind: 'room', id: room.id } },
  }, { reserve_tokens: 1500 });
  try {
    const auxRes = await runAuxModelWithTools({
      runtime: reader.runtime,
      model,
      messages,
      roomId: room.id,
      actor,
      allowReadOnlyEngine: true,
      streamOptions: {
        signal: controller.signal,
        // #12: Honor configured fast_read thinkingLevel instead of hard-locking to lowestThinkingLevel!
        reasoning: model.thinkingLevel || lowestThinkingLevel(model),
        cacheSessionId: peerSessionKey,
        usageContext: {
          purpose: 'fast_read',
          botId: bot.id,
          roomId: room.id,
          sessionId: peerSessionKey,
          runId,
          chargeAccount: 'host',
          hostUsageId: lease.id,
          submittedBy: actor,
        },
      },
    });
    const answer = auxRes.message;
    lease.finish({ tokens: auxRes.totalTokens, outcome: answer?.stopReason || 'unknown' });
    if (controller.signal.aborted || answer?.stopReason !== 'stop') return;
    if (reader.runtime.activeRoomMainJob?.(bot.id, room.id)?.runId !== mainJob.runId) return;
    const raw = auxRes.text || '';
    const parsed = extractJsonObject(raw);
    const action = typeof parsed?.action === 'string' ? parsed.action.trim().toLowerCase() : 'continue';
    if (action === 'hint' || action === 'interrupt') {
      reader.runtime.applyFastReadDirective?.(bot.id, room.id, {
        action,
        reason: parsed?.reason || `${activity.actor_name} 已启动 ${activity.engine || '工作会话'}：${activity.summary}`,
        source: 'fast_read_peer_watch',
        runId: mainJob.runId,
      });
    }
  } catch {
    lease.finish({ outcome: 'failed' });
  } finally {
    mainJob.signal?.removeEventListener?.('abort', onMainEnd);
  }
}
