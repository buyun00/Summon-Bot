import { textMessage } from './projection.mjs';
import { runtimeRecords as R } from '../storage/runtime-records.mjs';

export function appendRouteNotices({ job, authorizedView, isRoomConversation, conversation, facts }) {
  if (isRoomConversation && Array.isArray(job.pendingFastReadNotices) && job.pendingFastReadNotices.length) {
    const notices = job.pendingFastReadNotices.splice(0, job.pendingFastReadNotices.length);
    facts.push({
      ...textMessage({
        type: 'fast_read_notice',
        notices,
        guidance: notices.some(n => n.action === 'interrupt')
          ? '快速对话（fast_read）监测到群内已有同伴接手当前工作或出现关键变化，已中断你刚才的思考流。请核对群内最新动态：若同伴已接手同一项工作，立即收口静默不要重复开会话；若只需调整范围或回应新信息，按最新事实继续。'
          : '快速对话（fast_read）同步了群内最新实时动态，供本轮决策参考。',
      }),
      view_revision: authorizedView,
    });
  }
  if (isRoomConversation && job.inbox) {
    const curRun = job.inbox.run?.(job.runId);
    const curRoutes = (curRun?.route_ids || [])
      .map(id => job.inbox.store.getRecord(R.route, id))
      .filter(Boolean);
    const siblingTargets = [...new Set(curRoutes.flatMap(r => Array.isArray(r.sibling_work_targets) ? r.sibling_work_targets : []))];
    if (siblingTargets.length) {
      const currentChannel = conversation.work_kind || 'main';
      const sliceSig = `${currentChannel}:${siblingTargets.join(',')}:${curRoutes.map(r => r.event_id).slice(-2).join(',')}`;
      if (sliceSig !== (job.lastParallelSliceSig ?? null)) {
        job.lastParallelSliceSig = sliceSig;
        facts.push({
          ...textMessage({
            type: 'parallel_work_slice',
            current_channel: currentChannel,
            sibling_channels: siblingTargets,
            guidance: `本条用户消息已由平台并行分派至兄弟通道 [${siblingTargets.join(', ')}]；当前你是 [${currentChannel}] 通道，请只处理本通道职责切片，勿重复起草、抢答或覆盖兄弟通道的工作。`,
          }),
          view_revision: authorizedView,
        });
      }
    }
  }
}

export function appendPeerActivity({ platform, job, authorizedView, sameRun, isRoomConversation, conversation, facts }) {
  if (isRoomConversation && platform.currentRoomActivitySeq) {
    const roomId = conversation.space.id;
    const latestActivitySeq = platform.currentRoomActivitySeq(roomId);
    job.seenRoomActivitySeq = Math.max(job.seenRoomActivitySeq ?? 0, latestActivitySeq);
    const peerActivities = platform.recentRoomActivities(
      roomId,
      job.roomActivityStartSeq ?? 0,
      conversation.bot_id,
      job.ownRunActivityCallIds,
    ).filter(item => item.tool !== 'send');
    const activeWorkspaceSessions = platform.executions?.activeWorkspaceWriteSessions?.({
      roomId,
      botId: conversation.bot_id,
    }) || [];
    const hadActiveWorkspaceFact = sameRun.some(msg => {
      if (!msg?.runtime_fact) return false;
      const t = msg.content?.[0]?.text;
      return typeof t === 'string' && t.startsWith('{"type":"room_peer_activities"') && t.includes('"active_workspace_sessions":[{');
    });
    if (peerActivities.length || activeWorkspaceSessions.length || hadActiveWorkspaceFact) {
      facts.push({
        ...textMessage({
          type: 'room_peer_activities',
          room: roomId,
          note: activeWorkspaceSessions.length
            ? 'active_workspace_sessions 列出当前同工作区在跑的写型会话（含你本人 is_self:true，发起写入或打包前请先避让同文件碰撞与同 Bot 双开）；activities 为同伴近期工具活动（非你本人），仅供协作参考。'
            : (hadActiveWorkspaceFact && !peerActivities.length
                ? '当前同工作区已无运行中的写型会话。'
                : '以下均为群内其他同伴（非你本人）的近期工具活动，仅供避让协作参考，绝非你本人发起的会话。'),
          latest_activity_seq: latestActivitySeq,
          ...((activeWorkspaceSessions.length || hadActiveWorkspaceFact) ? { active_workspace_sessions: activeWorkspaceSessions } : {}),
          ...(peerActivities.length ? {
            activities: peerActivities.slice(-8).map(item => ({
              seq: item.seq,
              actor_id: item.actor_id,
              actor_name: item.actor_name,
              tool: item.tool,
              summary: item.summary,
              status: item.status,
              ...(item.engine ? { engine: item.engine } : {}),
              ...(item.access ? { access: item.access } : {}),
              ...(item.workspace ? { workspace: item.workspace } : {}),
              ...(item.method ? { method: item.method } : {}),
              ...(item.target ? { target: item.target } : {}),
              time: item.time,
            })),
          } : {}),
        }),
        view_revision: authorizedView,
      });
    }
  }
}
