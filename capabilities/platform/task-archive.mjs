export function syncTaskOutcomeToWorkCase(platform, task, { terminalStatus = null } = {}) {
  if (!task?.id || !platform?.cognitionStore?.syncTaskOutcomeToWorkCase) return null;
  try {
    return platform.cognitionStore.syncTaskOutcomeToWorkCase(task, { terminalStatus });
  } catch {
    return null;
  }
}

/**
 * Soft check on task completion: never 409-blocks completion; returns any unresolved
 * objections for transparent visibility and post-completion audit.
 */
export function checkTaskCompletion(platform, roomId, existing, actor) {
  if (actor?.kind !== 'bot' || !existing?.id || !platform.cognitionStore?.listDecisions) return [];
  const liveStopEpoch = platform.deliveries?.roomStopEpoch?.(roomId);
  const unresolved = platform.cognitionStore.listDecisions({ room_id: roomId, goal_id: existing.id, limit: null })
    .filter(d => {
      if (!d || d.decision_type !== 'proposal') return false;
      if (Number.isSafeInteger(liveStopEpoch) && Number.isSafeInteger(d.stop_epoch) && d.stop_epoch < liveStopEpoch) return false;
      const hasUnresolvedObj = (d.objections || []).some(o => !o.resolved);
      return d.proposal_status === 'contested' || hasUnresolvedObj;
    })
    .map(d => ({
      proposal_id: d.id,
      choice: d.ai_introduced_choice || d.chosen_option || '',
      objections: (d.objections || []).filter(o => !o.resolved),
    }));
  return unresolved;
}
