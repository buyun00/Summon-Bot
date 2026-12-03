import { botMaintenanceRoomId, eggbotRole, groupLeadRole } from '../../../capabilities/bot-management/roles.mjs';
import { refKey } from '../storage/runtime-records.mjs';
import { textMessage } from './projection.mjs';

export function roomWorkFacts(platform, { conversation, actor, room, taskRoomId, canReadReference }) {
  const facts = [];
  if (Array.isArray(room?.pins) && room.pins.length) {
    const readablePins = room.pins
      .filter(canReadReference)
      .sort((a, b) => refKey(a).localeCompare(refKey(b)));
    if (readablePins.length) {
      facts.push(textMessage({ type: 'room_pins', room: conversation.space, pins: readablePins }));
    }
  }
  const actorBotRecord = actor.kind === 'bot' ? platform.store.get('platform-bots', actor.id) : null;
  const isEggBotActor = actorBotRecord?.built_in_role?.id === eggbotRole;
  const activeRoomTasks = (!isEggBotActor && taskRoomId) ? (platform.tasks?.listForRoom(taskRoomId) || []) : [];
  if (activeRoomTasks.length) {
    facts.push(textMessage({
      type: 'room_tasks',
      room: { kind: 'room', id: taskRoomId },
      tasks: activeRoomTasks.map(task => ({
        id: String(task.id).slice(0, 8),
        title: task.title,
        intent: task.intent || 'inquiry',
        done_criteria: task.done_criteria || '',
        status: task.status,
        ...(task.status_label ? { status_label: task.status_label } : {}),
        ...(task.runtime_status ? { runtime_status: task.runtime_status } : {}),
        owner_bot_id: task.owner_bot_id,
        live_summary: task.live_summary || '',
        ...(task.milestones?.length ? { recent_milestones: task.milestones.slice(-3).map(m => m.text) } : {}),
        ...(task.alert && !task.alert.resolved ? { alert: task.alert } : {}),
        ...(task.cooldown_until ? { cooldown_until: task.cooldown_until } : {}),
        ...(task.waiting_reason ? { waiting_reason: task.waiting_reason } : {}),
        stalled: Boolean(task.stalled),
        revision: task.revision,
        progress: task.progress,
        steps: task.steps,
        sessions: (task.sessions || []).slice(-6).map(s => ({
          id: String(s.id).slice(0, 8),
          engine: s.engine,
          status: s.status,
          ...(s.work_summary ? { work_summary: s.work_summary } : {}),
          ...(s.cooldown_until ? { cooldown_until: s.cooldown_until } : {}),
          ...(s.waiting_reason ? { waiting_reason: s.waiting_reason } : {}),
          ...(s.updated_at ? { updated_at: s.updated_at } : {}),
        })),
        ...(task.user_replied_at ? { user_replied_at: task.user_replied_at } : {}),
      })),
      note: '本群支持多任务并行独立管理（使用 8 位短 task_id 即可）。推进某任务时请在 update_task / open_session / send 中携带对应的 task_id；若处于 waiting 等待外部条件且刚到达的新事件已满足等待条件，请在回复同时将对应任务标为 completed。',
    }));
  }
  const workEngines = isEggBotActor ? [] : (platform.workEngines?.() || []);
  const hostCaps = !isEggBotActor && platform.capabilityProfile?.hostSearchCapabilities
    ? platform.capabilityProfile.hostSearchCapabilities()
    : null;
  if (workEngines.length || hostCaps) {
    facts.push(textMessage({
      type: 'work_engines',
      ...(hostCaps ? { host_capabilities: hostCaps } : {}),
      engines: workEngines.map(({ id, name, protocol, primary, tiers, cooldown }) => {
        const cap = platform.capabilityProfile?.engineSummary?.(id) || null;
        return {
          id,
          name,
          ...(protocol === 'acp' ? { protocol: 'acp' } : {}),
          ...(primary ? { primary: true } : {}),
          ...(cap?.capabilities?.length ? { capabilities: cap.capabilities } : {}),
          ...(cap?.input_modalities?.length ? { input_modalities: cap.input_modalities } : {}),
          ...(cap?.best_for ? { best_for: cap.best_for } : {}),
          ...(cap?.skills?.length ? { skills: cap.skills } : {}),
          ...(tiers && Object.keys(tiers).length ? { tiers } : {}),
          ...(cooldown ? { cooldown } : {}),
        };
      }),
    }));
  }
  if (!conversation.session_id && room && room.mode === 'group' && room.id !== botMaintenanceRoomId) {
    const leadBot = platform.store.get('platform-bots', actor.id);
    const isRoomLead = room.lead_bot_id === actor.id || leadBot?.built_in_role?.id === groupLeadRole;
    const needsRoomTitle = isRoomLead && room.auto_title_pending === true;
    if (needsRoomTitle) {
      const existingGroupNames = platform.store.list('rooms')
        .filter(item => item.mode === 'group' && item.id !== room.id && item.name)
        .map(item => item.name)
        .slice(0, 40);
      facts.push(textMessage({
        type: 'room_naming_required',
        room: { id: room.id, name: room.name, revision: room.revision },
        needs_room_title: true,
        ...(existingGroupNames.length ? { existing_group_names: existingGroupNames } : {}),
        instruction: [
          `当前新建群聊尚未完成 AI 总结命名。请在调用 send 回复用户前，结合用户消息的核心目标与主题（严禁机械截取用户原话前几个字），调用 configure_room({ room: "${room.id}", revision: ${room.revision}, title: "<2-12字简洁总结群名>" }) 更新群名（避开已有群名）；`,
          '仅当用户首条消息是完全没有主题的纯寒暄且未绑定明确目录时，可先问清目标待下轮再命名。',
        ].join(' '),
      }));
    }
  }
  return facts;
}
