import { botMaintenanceRoomId, eggbotRole, groupLeadRole } from '../../../capabilities/bot-management/roles.mjs';
import { refKey } from '../storage/runtime-records.mjs';
import { textMessage } from './projection.mjs';

const TERMINAL_TASK_STATUSES = new Set(['completed', 'stopped']);
const LIVE_TASK_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'cooling_down', 'needs_input', 'awaiting_input']);
const MAX_RECENT_TERMINAL_TASKS = 4;

function selectCompactTaskSessions(sessions) {
  const list = Array.isArray(sessions) ? sessions : [];
  if (list.length <= 4) return list;
  const live = list.filter(s => LIVE_TASK_SESSION_STATUSES.has(s.status));
  const nonExec = list.filter(s => !LIVE_TASK_SESSION_STATUSES.has(s.status) && s.engine !== 'exec');
  const execDone = list.filter(s => !LIVE_TASK_SESSION_STATUSES.has(s.status) && s.engine === 'exec');
  const picked = [];
  const seen = new Set();
  for (const s of [...live.slice(-4), ...nonExec.slice(-4), ...execDone.slice(-2)]) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    picked.push(s);
    if (picked.length >= 4) break;
  }
  return picked;
}

function clipText(value, limit) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, Math.max(1, limit - 1))}…`;
}

function compactActiveTask(task) {
  return {
    id: String(task.id).slice(0, 8),
    title: clipText(task.title, 120),
    intent: task.intent || 'inquiry',
    done_criteria: clipText(task.done_criteria || '', 280),
    status: task.status,
    ...(task.status_label ? { status_label: task.status_label } : {}),
    ...(task.runtime_status ? { runtime_status: task.runtime_status } : {}),
    owner_bot_id: task.owner_bot_id,
    live_summary: clipText(task.live_summary || '', 200),
    ...(task.milestones?.length ? { recent_milestones: task.milestones.slice(-2).map(m => clipText(m.text, 120)) } : {}),
    ...(task.alert && !task.alert.resolved ? { alert: task.alert } : {}),
    ...(task.cooldown_until ? { cooldown_until: task.cooldown_until } : {}),
    ...(task.waiting_reason ? { waiting_reason: clipText(task.waiting_reason, 160) } : {}),
    stalled: Boolean(task.stalled),
    revision: task.revision,
    progress: task.progress,
    steps: (task.steps || []).map(step => ({
      ...step,
      ...(typeof step.title === 'string' ? { title: clipText(step.title, 120) } : {}),
      ...(typeof step.note === 'string' ? { note: clipText(step.note, 200) } : {}),
    })),
    sessions: selectCompactTaskSessions(task.sessions).map(s => ({
      id: String(s.id).slice(0, 8),
      engine: s.engine,
      status: s.status,
      ...(s.work_summary ? { work_summary: clipText(s.work_summary, 100) } : {}),
      ...(s.cooldown_until ? { cooldown_until: s.cooldown_until } : {}),
      ...(s.waiting_reason ? { waiting_reason: clipText(s.waiting_reason, 120) } : {}),
      ...(s.updated_at ? { updated_at: s.updated_at } : {}),
    })),
    ...(task.user_replied_at ? { user_replied_at: task.user_replied_at } : {}),
  };
}

function compactTerminalTask(task) {
  return {
    id: String(task.id).slice(0, 8),
    title: clipText(task.title, 100),
    status: task.status,
    owner_bot_id: task.owner_bot_id,
    ...(task.live_summary ? { live_summary: clipText(task.live_summary, 100) } : {}),
  };
}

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
  const allRoomTasks = (!isEggBotActor && taskRoomId) ? (platform.tasks?.listForRoom(taskRoomId) || []) : [];
  if (allRoomTasks.length) {
    const activeTasks = allRoomTasks.filter(task => !TERMINAL_TASK_STATUSES.has(task.status));
    const recentTerminalTasks = allRoomTasks
      .filter(task => TERMINAL_TASK_STATUSES.has(task.status))
      .slice(0, MAX_RECENT_TERMINAL_TASKS);
    const projectedTasks = [
      ...activeTasks.map(compactActiveTask),
      ...recentTerminalTasks.map(compactTerminalTask),
    ];
    if (projectedTasks.length) {
      facts.push(textMessage({
        type: 'room_tasks',
        room: { kind: 'room', id: taskRoomId },
        tasks: projectedTasks,
        note: '本群支持多任务并行独立管理（使用 8 位短 task_id 即可）。推进某任务时请在 update_task / open_session / send 中携带对应的 task_id；若处于 waiting 等待外部条件且刚到达的新事件已满足等待条件，请在回复同时将对应任务标为 completed。已结案任务仅保留简报，按需可 read。',
      }));
    }
  }
  const workEngines = isEggBotActor ? [] : (platform.workEngines?.() || []);
  const hostCaps = !isEggBotActor && (platform.capabilityProfile?.hostCapabilities || platform.capabilityProfile?.hostSearchCapabilities)
    ? (platform.capabilityProfile.hostCapabilities
        ? platform.capabilityProfile.hostCapabilities()
        : platform.capabilityProfile.hostSearchCapabilities())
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
