import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cleanShort } from './cognition-store.mjs';

export function captureGitDirtyBaseline(workspacePath) {
  if (!workspacePath || !existsSync(workspacePath)) return null;
  try {
    const out = execFileSync('git', ['-C', workspacePath, 'status', '--porcelain'], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split(/\r?\n/).filter(Boolean).sort();
  } catch {
    return null;
  }
}

function sendExperimentSummary({ scheduler, shouldDeliver, exp, deliveryError, deliveryChannel, experimentId, fullDeliveryLines, resultId, nextRev, deliveryMessage }) {
  if (shouldDeliver) {
    const target = String(exp.delivery_target || 'summon_hub').trim();
    try {
      if (target.startsWith('room:') && scheduler.platform.room?.send) {
        const targetRoomId = target.slice('room:'.length).trim() || exp.room_id;
        if (targetRoomId) {
          deliveryChannel = `room:${targetRoomId}`;
          const sent = scheduler.platform.room.send(targetRoomId, {
            text: `【自主实验成果】${exp.title || experimentId}\n${fullDeliveryLines}`,
            delivery_meta: {
              result_id: resultId,
              result_revision: nextRev,
              experiment_id: experimentId,
              mandate_id: exp.mandate_id || null,
            },
          }, 'system', { skipDelivery: true, webhookNotify: false, senderName: exp.title || '自主实验成果' });
          deliveryMessage = sent?.message || sent || null;
          if (!deliveryMessage?.id) {
            deliveryError = 'room_send_returned_no_message_id';
          }
        } else {
          deliveryError = 'missing_target_room_id';
        }
      } else if (scheduler.platform.surfaceToSummon) {
        deliveryChannel = 'summon_hub';
        const surfaced = scheduler.platform.surfaceToSummon({
          kind: 'relay',
          title: `自主实验成果 · ${exp.title || experimentId}`,
          summary: fullDeliveryLines,
          badge: exp.evaluation_verdict,
          sourceRoomId: exp.room_id || null,
          sourceKey: `experiment:${experimentId}`,
          resultId,
          resultRevision: nextRev,
          respectPresence: false,
        });
        deliveryMessage = surfaced?.message || null;
        if (!deliveryMessage?.id) {
          deliveryError = surfaced?.reason || 'surface_to_summon_no_message_id';
        }
      } else {
        deliveryError = 'delivery_channel_unavailable';
      }
    } catch (err) {
      deliveryError = err?.message || String(err || 'delivery_failed');
    }
    if (deliveryError) {
      exp.delivery_error = cleanShort(deliveryError, 320);
      scheduler._saveExperimentRecord(exp);
    }
  }
  return { deliveryChannel, deliveryMessage, deliveryError };
}

export function deliverExperimentResult({ scheduler, experimentId, mandateActive, actionCancelled, exp, cleanEvaluatorRef }) {
  let deliveryResult = null;
  let deliveryMessage = null;
  let deliveryChannel = null;
  let deliveryError = null;
  const resultId = `experiment:${experimentId}`;
  const shouldDeliver = Boolean(mandateActive && !actionCancelled && exp.evaluation_verdict !== 'rejected');
  if (exp.delivery_summary || exp.observed_result) {
    const existingRevs = (scheduler.platform.store?.list?.('delivery-results') || [])
      .filter(r => r?.result_id === resultId)
      .map(r => Number(r.result_revision) || 1);
    const nextRev = existingRevs.length ? (Math.max(...existingRevs) + 1) : 1;
    const evalSummary = `[${exp.evaluation_verdict}] ${exp.observed_result || ''}${cleanEvaluatorRef ? ` (独立评价来源: ${cleanEvaluatorRef})` : ' (自评结果，未提供独立评价来源)'}`.trim();
    const summaryText = exp.delivery_summary || exp.observed_result || '';
    const fullDeliveryLines = [
      summaryText,
      `评估结论：${evalSummary}`,
      exp.applicable_conditions ? `适用条件：${exp.applicable_conditions}` : '',
      exp.known_limitations ? `已知局限：${exp.known_limitations}` : '',
      exp.unverified_items.length ? `未验证项：${exp.unverified_items.join('；')}` : '',
    ].filter(Boolean).join('\n');

    ({ deliveryChannel, deliveryMessage, deliveryError } = sendExperimentSummary({ scheduler, shouldDeliver, exp, deliveryError, deliveryChannel, experimentId, fullDeliveryLines, resultId, nextRev, deliveryMessage }));

    try {
      deliveryResult = scheduler.cognitionStore.registerDeliveryResult({
        user_id: 'user',
        result_id: resultId,
        result_revision: nextRev,
        room_id: exp.room_id || null,
        decision_id: exp.decision_id || null,
        mandate_id: exp.mandate_id || null,
        experiment_id: experimentId,
        title: exp.title || `自主实验 ${experimentId}`,
        summary: summaryText,
        evaluation_summary: evalSummary,
        applicable_conditions: exp.applicable_conditions,
        known_limitations: exp.known_limitations,
        unverified_items: exp.unverified_items,
        artifacts: Array.isArray(exp.artifacts) ? exp.artifacts : [],
        channel: deliveryChannel,
        message_id: deliveryMessage?.id || null,
        status: deliveryMessage?.id ? 'delivered' : (deliveryError ? 'failed' : 'generated'),
      });
    } catch {}
  }
  return { deliveryResult, deliveryMessage, deliveryChannel, deliveryError };
}

export function checkDeliveryMandate(scheduler, exp) {
  const nowMs = Date.now();
  const liveMandate = exp.mandate_id ? scheduler.cognitionStore.getMandate(exp.mandate_id) : null;
  const mandateExpired = Boolean(liveMandate?.valid_until && Date.parse(liveMandate.valid_until) <= nowMs);
  if (mandateExpired && liveMandate?.status === 'active') {
    try {
      scheduler.platform.store?.save?.('platform-mandates', {
        id: liveMandate.id,
        status: 'expired',
        updated_at: new Date(nowMs).toISOString(),
      });
    } catch {}
  }
  const mandateActive = Boolean(
    liveMandate
    && liveMandate.status === 'active'
    && !mandateExpired
    && (exp.mandate_version == null || liveMandate.version === exp.mandate_version),
  );
  const linkedAction = exp.action_id ? scheduler.cognitionStore.getFollowUpAction?.(exp.action_id) : null;
  const actionCancelled = Boolean(linkedAction && linkedAction.status === 'cancelled');
  return { mandateActive, actionCancelled, mandateExpired };
}

export async function stopExperimentSessions(scheduler, exp) {
  const stopUnconfirmed = [];
  for (const sid of (exp.session_ids || [])) {
    try { scheduler.cognitionResolver?.revokeSessionQueryTokens?.(sid); } catch {}
    const sess = scheduler.platform.store.get('platform-sessions', sid);
    if (sess && scheduler.platform.isActiveSession(sess)) {
      try {
        const { record } = scheduler.platform.calls.begin('stop_session', { actor: { kind: 'platform', id: 'attention_scheduler' } });
        await scheduler.platform.executions.stop(
          { target: { kind: 'session', id: sid }, scope: 'target_and_owned_calls' },
          { actor: { kind: 'user', id: 'user' } },
          record,
          { suppressReceipt: true, suppressWake: true },
        );
        const afterSess = scheduler.platform.store.get('platform-sessions', sid);
        if (afterSess && scheduler.platform.isActiveSession(afterSess)) {
          stopUnconfirmed.push(sid);
        }
      } catch {
        stopUnconfirmed.push(sid);
      }
    }
  }
  return stopUnconfirmed;
}
