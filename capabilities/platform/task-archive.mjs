import { reject } from './contract.mjs';

export function syncTaskOutcomeToWorkCase(platform, task, { terminalStatus = null } = {}) {
  if (!task?.id || !platform?.cognitionStore?.syncTaskOutcomeToWorkCase) return null;
  try {
    return platform.cognitionStore.syncTaskOutcomeToWorkCase(task, { terminalStatus });
  } catch {
    return null;
  }
}

export function checkTaskCompletion(platform, roomId, existing, actor) {
  // #20: Block Bots from closing a task while an active unresolved contested/user-objected proposal for this goal exists (ignoring superseded stop_epoch proposals).
  if (actor.kind === 'bot' && existing?.id && platform.cognitionStore?.listDecisions) {
    const liveStopEpoch = platform.deliveries?.roomStopEpoch?.(roomId);
    const contestedForTask = platform.cognitionStore.listDecisions({ room_id: roomId, goal_id: existing.id, limit: null })
      .find(d => {
        if (!d || d.decision_type !== 'proposal') return false;
        if (Number.isSafeInteger(liveStopEpoch) && Number.isSafeInteger(d.stop_epoch) && d.stop_epoch < liveStopEpoch) return false;
        const hasUnresolvedUserObj = (d.objections || []).some(o => !o.resolved && o.actor_kind === 'user');
        return d.proposal_status === 'contested' || hasUnresolvedUserObj;
      });
    if (contestedForTask) {
      reject(
        'proposal_contested',
        `目标「${existing.title}」仍存在未解决的方向异议（${contestedForTask.ai_introduced_choice}），暂不可直接结案；请先消解异议或取得用户拍板后再完成。`,
        409,
        { proposal_id: contestedForTask.id, objections: (contestedForTask.objections || []).filter(o => !o.resolved) },
      );
    }
  }
}
