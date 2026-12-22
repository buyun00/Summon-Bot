import { runtimeRecords as R, now } from '../storage/runtime-records.mjs';

function acceptFollowup({ platform, inbox, route, event, tension, finishRoute }) {
  const action = event.action_id ? platform.cognitionStore?.getFollowUpAction?.(event.action_id) : null;
  if (action && ['cancelled', 'completed', 'superseded', 'abandoned'].includes(action.status)) {
    finishRoute('processed', { pulse_glance_decision: 'sleep' });
    return;
  }
  if (event.mandate_id) {
    const m = platform.cognitionStore?.getMandate?.(event.mandate_id);
    if (!m || m.status !== 'active' || (event.mandate_version != null && m.version !== event.mandate_version)) {
      if (action) {
        platform.cognitionStore?.updateFollowUpAction?.(action.id, {
          status: 'cancelled',
          outcome_summary: '唤醒前复核：常驻授权已失效或变更，停止承接',
        });
      }
      finishRoute('processed', { pulse_glance_decision: 'sleep' });
      return;
    }
  }
  const live = inbox.store.getRecord(R.route, route.id);
  if (live && live.state === 'pending') {
    inbox.store.putRecord(R.route, {
      ...live,
      pulse_glance_decision: 'wake_main',
      pulse_glance_mode: event.handoff_mode === 'room' ? 'room' : 'private',
      pulse_glance_brief: event.handoff_brief || tension.summary,
      pulse_glance_at: now(),
    });
    if (action) {
      try {
        platform.cognitionStore?.updateFollowUpAction?.(action.id, {
          status: 'running',
          receipt_ref: {
            kind: 'tension',
            id: action.receipt_ref?.kind === 'tension' && action.receipt_ref?.id ? action.receipt_ref.id : tension.id,
            route_id: route.id,
          },
        });
      } catch {}
    }
  }
}

function acceptOnboarding(inbox, route, tension) {
  const live = inbox.store.getRecord(R.route, route.id);
  if (live && live.state === 'pending') {
    inbox.store.putRecord(R.route, {
      ...live,
      pulse_glance_decision: 'wake_main',
      pulse_glance_mode: 'room',
      pulse_glance_brief: `首次进入默认维护群，请自然简洁地向用户破冰问好，并结合本机快扫结果发起个性化识人引导（使用内联 prompt 选择卡让用户挑选要扫描的工具或近期项目）。张力 ID: ${tension.id}（revision: ${tension.revision}）。`,
      pulse_glance_at: now(),
    });
  }
}

function acceptResurface({ inbox, route, event, tension, finishRoute }) {
  const meta = tension.meta || {};
  const liveResurfaceAt = meta.resurface_at || null;
  const liveVersion = Number(meta.resurface_version) || 1;
  const cancelledOrRescheduled = !liveResurfaceAt
    || (event.horizon_version != null && liveVersion !== Number(event.horizon_version))
    || (event.horizon_at && liveResurfaceAt !== event.horizon_at)
    || (Date.parse(liveResurfaceAt) > Date.now() + 60_000);
  if (cancelledOrRescheduled) {
    finishRoute('processed', { pulse_glance_decision: 'sleep', pulse_glance_reason: 'horizon_cancelled_or_rescheduled' });
    return;
  }
  const live = inbox.store.getRecord(R.route, route.id);
  if (live && live.state === 'pending') {
    const targetAt = liveResurfaceAt;
    const reason = meta.resurface_reason || '预设关键时间窗口临近';
    inbox.store.putRecord(R.route, {
      ...live,
      pulse_glance_decision: 'wake_main',
      pulse_glance_mode: 'room',
      pulse_glance_brief: `【时间窗口临近 · 张力自然回浮】当前已进入本话题预设的关键时间节点（时间：${targetAt}，事由：${reason}）。请结合本房间历史上下文与当前真实日期时间：(1) 先判断是否仍具时效价值——若事项已取消、已过期或用户近期已自行办妥，请直接静默结束不调用 send（本房间将保持收纳状态不打扰用户）；(2) 若仍值得贴心接上，按需顺手联网核实当下最关键的实时变量（例如周末天气、花况/开放时间、交通/票务变化或待办准备要点），用自然、亲切、简短的 2–4 句话发一条有实质帮助的消息（不写长报告、不自称“系统定时提醒”）。消息发出后，本对话会自动自然浮回侧栏水面并带未读提示。`,
      pulse_glance_at: now(),
    });
  }
}

function acceptPromotion({ platform, inbox, route, tension, finishRoute }) {
  const promotedRoom = platform.store.get('rooms', tension.room_id);
  if (!promotedRoom || promotedRoom.archivedAt || (promotedRoom.room_lifecycle || 'project') !== 'project') {
    finishRoute('processed', { pulse_glance_decision: 'sleep', pulse_glance_reason: 'room_not_promoted_project' });
    return;
  }
  const live = inbox.store.getRecord(R.route, route.id);
  if (live && live.state === 'pending') {
    inbox.store.putRecord(R.route, {
      ...live,
      pulse_glance_decision: 'wake_main',
      pulse_glance_mode: 'room',
      pulse_glance_brief: '【用户已将本空间原地升级为正式项目群】当前会话已由轻量 Focus 升级为正式项目群（原有上下文、工作区与在途会话全部保留）。请结合当前群目标、工作区、在途工作与上下文中的可复用专员目录（available_team_bots）快速评估：(1) 是否需要按专业域复用已有专员（configure_room add_members）或补建长期专员（create_bot）进群并行协作与独立把关；若决定配人，立即办妥并用纯 details 交接各自职责与当前在途会话边界，避免重复开会话撞车；(2) 若当前已有在途任务在推进，配完人后无需向用户发多余套话或追问，直接继续推进；若评估暂无需新增专员，静默结束本轮即可。',
      pulse_glance_at: now(),
    });
  }
}

export function createGlanceRoute({ platform, runtime }, inbox, route) {
  const event = route.event || inbox.event(route.event_id);
  const tension = event?.tension_id ? platform.field?.getTension(event.tension_id) : null;
  const finishRoute = (state = 'processed', patch = {}) => {
    const live = inbox.store.getRecord(R.route, route.id);
    if (!live || live.state !== 'pending') return;
    inbox.store.putRecord(R.route, { ...live, state, processed_at: now(), ...patch });
    runtime.consumeDeliveries(inbox, [route.event_id]);
  };
  return { event, tension, finishRoute };
}

export function acceptStructuredRoute({ platform, inbox, route, event, tension, finishRoute }) {
  // Fast path for structured L4/L5 follow-up action handoffs directly into main conversation (private space by default)
  if (['handoff_main', 'autonomous_experiment', 'investigation_followup'].includes(event?.trigger_type)) {
    acceptFollowup({ platform, inbox, route, event, tension, finishRoute });
    return true;
  }

  // Fast path for initial onboarding landing: go straight to room main run so user sees prompt immediately.
  if (tension.domain === 'host.onboarding' && event.trigger_type === 'host_initialized') {
    acceptOnboarding(inbox, route, tension);
    return true;
  }

  // Fast path for temporal horizon resurgence: re-verify live horizon cancellation/reschedule BEFORE waking main!
  if (event.trigger_type === 'horizon_resurface' && tension.room_id) {
    acceptResurface({ inbox, route, event, tension, finishRoute });
    return true;
  }

  // Fast path for user-triggered Focus -> Project promotion: wake the room lead directly to assess team staffing without disrupting running sessions.
  if (event.trigger_type === 'room_promoted' && tension.room_id) {
    acceptPromotion({ platform, inbox, route, tension, finishRoute });
    return true;
  }
}
