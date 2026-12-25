import { posix } from 'node:path';
import { botMaintenanceRoomId, eggbotRole, groupLeadRole } from '../../../capabilities/bot-management/roles.mjs';
import { getVisualShelfSummary } from '../../../capabilities/platform/visual-shelf.mjs';
import { mediaKindOf } from '../../../capabilities/shared/media-image.mjs';
import { resolveSearchSurface } from '../../../capabilities/services/web-search.mjs';
import { refKey } from '../storage/runtime-records.mjs';
import { textMessage } from './projection.mjs';

const TERMINAL_TASK_STATUSES = new Set(['completed', 'cancelled']);
const LIVE_TASK_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input']);
const MAX_RECENT_TERMINAL_TASKS = 4;

function selectCompactTaskSessions(sessions) {
  const list = Array.isArray(sessions) ? sessions : [];
  const live = list.filter(s => LIVE_TASK_SESSION_STATUSES.has(s.status));
  const warm = list.filter(s => !LIVE_TASK_SESSION_STATUSES.has(s.status) && s.can_continue && s.engine !== 'exec');
  const nonExec = list.filter(s => !LIVE_TASK_SESSION_STATUSES.has(s.status) && !s.can_continue && s.engine !== 'exec');
  const execDone = list.filter(s => !LIVE_TASK_SESSION_STATUSES.has(s.status) && s.engine === 'exec');
  const picked = [];
  const seen = new Set();
  // Always keep ALL live sessions intact (never truncate active parallel work at 4!); append recent warm/finished context.
  for (const s of live) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    picked.push(s);
  }
  let extra = 0;
  for (const s of [...warm.slice(-4), ...nonExec.slice(-2), ...execDone.slice(-2)]) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    picked.push(s);
    extra++;
    if (extra >= 4) break;
  }
  return picked;
}

function clipText(value, limit) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, Math.max(1, limit - 1))}…`;
}

function resolveLiveSpeedForTask(liveSpeedSummary, taskId) {
  const items = Array.isArray(liveSpeedSummary?.items) ? liveSpeedSummary.items : [];
  if (!items.length) return { speed: 'standard', status: null, reason: null };
  // Prefer task-scoped speed setting for THIS exact task; otherwise fall back to room-level settings (never bleed sibling task A's speed into task B!)
  const applicable = [
    ...items.filter(it => it && it.scope_kind === 'task_engine' && taskId && it.task_id === taskId),
    ...items.filter(it => it && it.scope_kind !== 'task_engine'),
  ];
  if (!applicable.length) return { speed: 'standard', status: null, reason: null };
  const eligible = applicable.find(it => !it.eligibility || it.eligibility === 'eligible');
  if (!eligible) {
    const first = applicable[0];
    return { speed: 'paused', status: first.eligibility || 'paused', reason: first.eligibility_reason || null };
  }
  const downgraded = eligible.last_result?.status === 'downgraded_standard';
  return {
    speed: downgraded ? 'standard' : (eligible.speed || 'fast'),
    status: downgraded ? 'downgraded_standard' : 'active',
    reason: null,
  };
}

function filterLiveExecutionPreferences(prefs, liveSpeedSummary = null, taskId = null) {
  if (!prefs || typeof prefs !== 'object') return null;
  const nowMs = Date.now();
  const out = {};
  for (const slot of ['speed', 'engine', 'parallelism', 'delivery_cadence']) {
    const item = prefs[slot];
    if (!item || typeof item !== 'object') continue;
    if (item.expires_at) {
      const exp = Date.parse(item.expires_at);
      if (Number.isFinite(exp) && exp <= nowMs) continue;
    }
    if (slot === 'speed') {
      // Never let stale free-text speed preference or another task's paused/active speed override this task's real platform inferenceSpeed truth!
      const live = resolveLiveSpeedForTask(liveSpeedSummary, taskId);
      out.speed = {
        ...item,
        live_platform_speed: live.speed,
        ...(live.status ? { live_speed_status: live.status } : {}),
        ...(live.reason ? { live_speed_reason: live.reason } : {}),
      };
    } else {
      out[slot] = item;
    }
  }
  return Object.keys(out).length ? out : null;
}

function compactActiveTask(task, liveSpeedSummary = null) {
  const effectivePrefs = filterLiveExecutionPreferences(task.execution_preferences, liveSpeedSummary, task.id);
  return {
    id: String(task.id).slice(0, 8),
    title: clipText(task.title, 120),
    intent: task.intent || 'inquiry',
    done_criteria: clipText(task.done_criteria || '', 280),
    status: task.status,
    ...(task.runtime_status ? { runtime_status: task.runtime_status } : {}),
    ...(task.gate ? { gate: { total: task.gate.total ?? null, current: task.gate.current ?? 0, locked: Boolean(task.gate.locked), ...(task.gate.reason ? { reason: clipText(task.gate.reason, 120) } : {}) } } : {}),
    ...(task.liveness ? { liveness: { state: task.liveness.state, live_session_count: task.liveness.live_session_count, silent_ms: task.liveness.silent_ms } } : {}),
    owner_bot_id: task.owner_bot_id,
    live_summary: clipText(task.live_summary || '', 200),
    ...(task.milestones?.length ? { recent_milestones: task.milestones.slice(-2).map(m => clipText(m.text, 120)) } : {}),
    ...(task.alert && !task.alert.resolved ? { alert: task.alert } : {}),
    ...(effectivePrefs ? { execution_preferences: effectivePrefs } : {}),
    ...(Array.isArray(task.rejected_routes) && task.rejected_routes.length ? { rejected_routes: task.rejected_routes } : {}),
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
      ...(s.bot_id ? { bot_id: s.bot_id } : {}),
      ...(s.can_continue ? { can_continue: true } : {}),
      ...(s.exclusive_resource ? { exclusive_resource: s.exclusive_resource } : {}),
      ...(s.work_summary ? { work_summary: clipText(s.work_summary, 100) } : {}),
      ...(s.waiting_reason ? { waiting_reason: clipText(s.waiting_reason, 120) } : {}),
      ...(s.updated_at ? { updated_at: s.updated_at } : {}),
    })),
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

function appendRoomPins({ platform, conversation, actor, room, canReadReference, facts }) {
  if (Array.isArray(room?.pins) && room.pins.length) {
    const readablePins = room.pins
      .filter(canReadReference)
      .sort((a, b) => refKey(a).localeCompare(refKey(b)))
      .map(ref => {
        if (ref.kind === 'file' && ref.id && platform.files?.getProjection) {
          try {
            const { projection } = platform.files.getProjection(ref.id, { actor });
            const name = projection?.name || ref.id;
            const mimeType = projection?.mimeType || '';
            const media_kind = mediaKindOf(mimeType, name);
            const mtimeMs = Date.parse(projection?.updated_at || projection?.created_at || 0) || null;
            const visualNotes = media_kind === 'image'
              ? getVisualShelfSummary(platform.store, { kind: 'file', id: ref.id }, {
                  currentMtimeMs: mtimeMs,
                  currentRevision: projection?.revision || 1,
                  limit: 1,
                  roomId: room?.id || conversation?.space?.id || null,
                  canReadRef: canReadReference,
                })
              : [];
            return {
              ref: { kind: 'file', id: ref.id },
              name,
              ...(mimeType ? { mimeType } : {}),
              media_kind,
              ...(projection?.size != null ? { size: projection.size } : {}),
              ...(projection?.revision != null ? { revision: projection.revision } : {}),
              ...(visualNotes.length ? { latest_visual_note: visualNotes[0] } : {}),
            };
          } catch {}
        }
        if (ref.kind === 'workspace_file' && ref.workspace_id && ref.path) {
          const name = posix.basename(ref.path);
          const media_kind = mediaKindOf('', name);
          const visualNotes = media_kind === 'image'
            ? getVisualShelfSummary(platform.store, { kind: 'workspace_file', workspace_id: ref.workspace_id, path: ref.path }, {
                limit: 1,
                roomId: room?.id || conversation?.space?.id || null,
                canReadRef: canReadReference,
              })
            : [];
          return {
            ref: { kind: 'workspace_file', workspace_id: ref.workspace_id, path: ref.path },
            name,
            media_kind,
            ...(visualNotes.length ? { latest_visual_note: visualNotes[0] } : {}),
          };
        }
        return { ref };
      });
    if (readablePins.length) {
      facts.push(textMessage({
        type: 'room_pins',
        room: conversation.space,
        pins: readablePins,
        note: '本群持久钉选的核心参考资产与视觉锚点（图片资产以轻句柄外挂，需要看图/对照时直接将 ref 传入 summon_inspect_visual / open_session.resource_refs / send_input.resource_refs）。',
      }));
    }
  }
}

function appendTasksAndPrompts(platform, taskRoomId, facts, allRoomTasks) {
  if (taskRoomId) {
    const openPrompts = platform.room?.listOpenPrompts?.(taskRoomId) || [];
    if (openPrompts.length) {
      facts.push(textMessage({
        type: 'room_open_prompts',
        room: { kind: 'room', id: taskRoomId },
        prompts: openPrompts.map(item => ({
          message_id: item.message_id,
          sender: item.sender_name,
          kind: item.kind,
          title: item.title,
          summary: clipText(item.preview || '', 120),
          ...(item.task_id ? { task_id: String(item.task_id).slice(0, 8) } : {}),
        })),
        note: '本群当前仍挂起的未答提问/选择框。若本轮用户已直接用文字回答、改主意或该问题已随对话翻篇，调 send 时在 close_prompts 中填入对应 message_id 顺手关闭；若仍在长期等待用户提供信息或拍板，则保持不动。',
      }));
    }
  }
  if (allRoomTasks.length) {
    const activeTasks = allRoomTasks.filter(task => !TERMINAL_TASK_STATUSES.has(task.status));
    const recentTerminalTasks = allRoomTasks
      .filter(task => TERMINAL_TASK_STATUSES.has(task.status))
      .slice(0, MAX_RECENT_TERMINAL_TASKS);
    const liveSpeedSummary = taskRoomId
      ? (platform.inferenceSpeed?.roomSpeedSummary?.(taskRoomId, { includePanel: false }) || null)
      : null;
    const projectedTasks = [
      ...activeTasks.map(task => compactActiveTask(task, liveSpeedSummary)),
      ...recentTerminalTasks.map(compactTerminalTask),
    ];
    if (projectedTasks.length) {
      let idleMembers = [];
      let exclusiveResources = [];
      if (activeTasks.length && taskRoomId) {
        try {
          const roomRec = platform.store?.get?.('rooms', taskRoomId);
          const liveRoomSessions = (platform.executions?.liveSessions?.() || []).filter(s =>
            !s.authority_revoked && s.control?.state === 'active' && LIVE_TASK_SESSION_STATUSES.has(s.status)
            && (s.origin_room?.id === taskRoomId || (s.space?.kind === 'room' && s.space.id === taskRoomId)),
          );
          const busyBotIds = new Set();
          for (const s of liveRoomSessions) {
            const bid = s.execution_actor?.id || s.owner?.id;
            if (bid) busyBotIds.add(bid);
            if (s.exclusive_resource) {
              exclusiveResources.push({
                resource: s.exclusive_resource,
                session_id: String(s.id).slice(0, 8),
                bot: bid ? (platform.actorLabel?.(bid) || bid) : null,
                engine: s.engine,
              });
            }
          }
          idleMembers = (roomRec?.members || [])
            .filter(id => id && id !== 'user' && !busyBotIds.has(id))
            .map(id => {
              const b = platform.store?.get?.('platform-bots', id);
              if (!b || b.enabled === false || b.archivedAt) return null;
              return { id, name: b.name || id, role: b.built_in_role?.id || 'default' };
            })
            .filter(Boolean);
        } catch {}
      }
      facts.push(textMessage({
        type: 'room_tasks',
        room: { kind: 'room', id: taskRoomId },
        tasks: projectedTasks,
        ...(idleMembers.length ? { idle_members: idleMembers } : {}),
        ...(exclusiveResources.length ? { exclusive_resources: exclusiveResources } : {}),
        note: '本群采用「并列顶层目标 + 宏观阶段路线图（steps 默认按 id 增量合并）」。active_tasks 展示全量活会话、execution_preferences（4 独立槽位）与 rejected_routes（已否决路线）；idle_members 列出此刻零活会话的空闲专员，exclusive_resources 列出正在占用的独占资源（用于区分合理串行与可立刻并行的独立线）。专员专注干活并填清 open_session.work_summary，无需维护任务卡片；顶层目标立项、宏观阶段调整、硬门控（gate.locked）与最终收官由群主统筹执行。',
      }));
    }
  }
}

function collectWorkbenchTools(platform) {
  const allEngines = platform.engines?.list?.() || [];
  const catalog = (() => { try { return platform.models?.catalog?.(); } catch { return null; } })();
  const staticTools = [];
  const liveEngines = [];
  for (const eng of allEngines.filter(e => e.available || (e.enabled && e.runtime_error))) {
    const cap = platform.capabilityProfile?.engineSummary?.(eng.id) || null;
    const tiers = platform.models?.engineTiersFor?.(catalog, eng.id) || null;
    const stamina = platform.models?.engineStaminaSummary?.(eng, catalog) || null;
    staticTools.push({
      id: eng.id,
      name: eng.name,
      runtime_shape: eng.runtime_shape || 'session',
      web_search_capable: Boolean(eng.available && !eng.runtime_error),
      ...(eng.protocol === 'acp' ? { protocol: 'acp' } : {}),
      ...(cap?.capabilities?.length ? { capabilities: cap.capabilities } : {}),
      ...(cap?.input_modalities?.length ? { input_modalities: cap.input_modalities } : {}),
      ...(cap?.transport_modalities?.length && !cap?.input_modalities?.includes('image') ? { transport_modalities: cap.transport_modalities } : {}),
      ...(cap?.best_for ? { best_for: cap.best_for } : {}),
      ...(cap?.skills?.length ? { skills: cap.skills } : {}),
      ...(cap?.mcp_servers?.length ? { mcp_servers: cap.mcp_servers } : {}),
      ...(tiers && Object.keys(tiers).length ? { tiers } : {}),
    });
    liveEngines.push({
      id: eng.id,
      status: stamina?.text || (eng.available ? 'ready' : 'unavailable'),
    });
  }

  const discoveredTools = (platform.capabilityProfile?.discoveredTools?.() || [])
    .slice(0, 10)
    .map(t => ({
      id: t.id,
      name: t.name,
      runtime_shape: 'discovered',
      status: 'discovered',
      ...(t.path ? { path: t.path } : {}),
      ...(t.note ? { note: t.note } : {}),
    }));

  const knownTools = platform.capabilityProfile?.knownHostTools?.() || {};
  return { catalog, staticTools, liveEngines, discoveredTools, knownTools };
}

function buildSearchCapabilities(platform, conversation, boundModel, catalog) {
  const searchSurface = (() => {
    try {
      return resolveSearchSurface(platform, {
        connectionId: boundModel?.connection_id || null,
        modelId: boundModel?.model_id || null,
        thinkingLevel: boundModel?.thinking_level ?? null,
        hasCustomTools: true,
        purpose: conversation.session_id ? 'pi_session' : 'conversation',
        catalog,
      });
    } catch {
      return null;
    }
  })();

  const compactSearchSide = side => ({
    status: side.status,
    mode: side.mode,
    usable: Boolean(side.usable),
    availability: side.availability,
    evidence: side.evidence,
    ...(side.inline_reason ? { note: side.inline_reason } : {}),
    ...(side.availability_error ? { availability_error: side.availability_error } : {}),
    ...(side.cooldown_until ? { cooldown_until: side.cooldown_until } : {}),
  });

  const searchCapabilities = searchSurface ? {
    current_model: {
      connection_id: searchSurface.current_model.connection_id,
      connection_name: searchSurface.current_model.connection_name,
      model_id: searchSurface.current_model.model_id,
      api: searchSurface.current_model.api,
      web_search: compactSearchSide(searchSurface.current_model.web_search),
      x_search: compactSearchSide(searchSurface.current_model.x_search),
    },
    ...(searchSurface.dispatchable_work_engines.length ? {
      work_engines_web_policy: '已启用且获授权的工作引擎默认可承接联网与深度调研任务，无需预先检查搜索记录；深入调查、当前模型无法联网、搜索失败或证据不足时直接派工。',
    } : {}),
    ...(searchSurface.other_search_connections.length ? {
      other_connections: searchSurface.other_search_connections,
      other_connections_note: searchSurface.inline_native.has_web
        ? '以上为本机其他账号连接，不代表当前模型能力，不会自动切换消费；本轮已随聊天请求直接声明当前模型的原生 web_search（已省略同名自定义 web_search 函数以避免冲突），如需其他渠道或 X 检索请优先直接派发对应工作引擎。'
        : '以上为本机其他账号连接，不代表当前模型能力，不会自动切换消费；仅在用户明确指定或已授权时显式传 connection 调用。',
    } : {}),
    ...(searchSurface.basic_fallback.eligible ? {
      basic_fallback: {
        available: true,
        scope: 'public_web_only',
        note: searchSurface.basic_fallback.note,
      },
    } : {}),
    ...(!searchSurface.current_model.web_search.usable && !searchSurface.dispatchable_work_engines.length && !searchSurface.basic_fallback.eligible ? {
      web_unavailable_note: '当前模型无可用原生搜索、无可用工作引擎且基础搜索未启用，当前无法联网，请如实告知用户。',
    } : {}),
  } : null;
  return searchCapabilities;
}

function collectWarmSessions(platform, conversation, actor, taskRoomId) {
  // Collect warm resumable sessions (can_continue: true) in this room/space so Bot never loses warm context
  const warmSessions = [];
  const warmCutoffMs = Date.now() - 24 * 3_600_000;
  try {
    const targetSpaceId = taskRoomId || (conversation.space?.kind === 'room' ? conversation.space.id : null);
    const rawCandidates = targetSpaceId
      ? platform.store.db.prepare(`WITH matched AS (
              SELECT rowid AS pos FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.origin_room.id')=?
              UNION
              SELECT rowid AS pos FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.project_room.id')=?
              UNION
              SELECT rowid AS pos FROM records WHERE kind='platform-sessions' AND json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=?
            )
            SELECT records.data FROM matched JOIN records ON records.rowid=matched.pos
            ORDER BY COALESCE(json_extract(records.data,'$.updated_at'), records.created_at) DESC LIMIT 20`)
          .all(targetSpaceId, targetSpaceId, targetSpaceId)
          .map(row => JSON.parse(row.data))
      : (actor.kind === 'bot' ? (platform.executions?.botWork?.(actor.id) || []).slice(-20) : []);
    const seenWarm = new Set();
    for (const s of rawCandidates) {
      if (!s || seenWarm.has(s.id) || s.authority_revoked || s.control?.state !== 'active') continue;
      if (s.engine === 'exec') continue;
      if (!s.can_continue) continue;
      const updatedMs = Date.parse(s.updated_at || s.created_at || 0) || 0;
      if (updatedMs && updatedMs < warmCutoffMs) continue;
      if (actor.kind === 'bot' && platform.executions && !platform.executions.permission({ kind: 'session', id: s.id }, s, { actor })) {
        continue;
      }
      seenWarm.add(s.id);
      warmSessions.push({
        id: String(s.id).slice(0, 8),
        engine: s.engine,
        status: s.status,
        can_continue: true,
        ...(s.workspace?.path ? { workspace: clipText(s.workspace.path, 120) } : {}),
        ...(s.work_summary ? { work_summary: clipText(s.work_summary, 90) } : {}),
        ...(s.task_id ? { task_id: String(s.task_id).slice(0, 8) } : {}),
        ...(s.updated_at ? { updated_at: s.updated_at } : {}),
      });
      if (warmSessions.length >= 6) break;
    }
  } catch {}
  return warmSessions;
}

function appendNamingRequest({ platform, conversation, actor, room, facts }) {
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
          `当前新建群聊尚未完成 AI 总结命名。请在调用 send 回复用户前，结合用户消息的核心目标与主题（严禁机械截取用户原话前几个字），调用 summon_configure_room({ room: "${room.id}", revision: ${room.revision}, title: "<2-12字简洁总结群名>" }) 更新群名（避开已有群名）；`,
          '仅当用户首条消息是完全没有主题的纯寒暄且未绑定明确目录时，可先问清目标待下轮再命名。',
        ].join(' '),
      }));
    }
  }
}

export function roomWorkFacts(platform, { conversation, actor, room, taskRoomId, canReadReference, boundModel = null }) {
  const facts = [];
  const isPiSession = Boolean(conversation?.session_id);
  appendRoomPins({ platform, conversation, actor, room, canReadReference, facts });
  const actorBotRecord = actor.kind === 'bot' ? platform.store.get('platform-bots', actor.id) : null;
  const isEggBotActor = actorBotRecord?.built_in_role?.id === eggbotRole;
  // Isolated pi_session workers do not manage room-wide tasks/open prompts or warm sibling sessions.
  const allRoomTasks = (!isEggBotActor && !isPiSession && taskRoomId) ? (platform.tasks?.listForRoom(taskRoomId) || []) : [];
  if (!isPiSession) appendTasksAndPrompts(platform, taskRoomId, facts, allRoomTasks);
  if (!isEggBotActor) {
    const { catalog, staticTools, liveEngines, discoveredTools, knownTools } = collectWorkbenchTools(platform);
    const searchCapabilities = buildSearchCapabilities(platform, conversation, boundModel, catalog);

    const warmSessions = isPiSession ? [] : collectWarmSessions(platform, conversation, actor, taskRoomId);

    if (staticTools.length || discoveredTools.length || Object.keys(knownTools).length || searchCapabilities) {
      facts.push(textMessage({
        type: 'workbench_static',
        tools: staticTools,
        ...(discoveredTools.length ? { discovered_tools: discoveredTools } : {}),
        ...(searchCapabilities ? { search_capabilities: searchCapabilities } : {}),
        ...(Object.keys(knownTools).length ? {
          host_capabilities: {
            known_tools: knownTools,
          },
        } : {}),
      }));
    }
    if (!isPiSession && (liveEngines.length || warmSessions.length)) {
      facts.push(textMessage({
        type: 'workbench_live',
        ...(liveEngines.length ? { engines: liveEngines } : {}),
        ...(warmSessions.length ? { warm_sessions: warmSessions } : {}),
      }));
    }
  }
  appendNamingRequest({ platform, conversation, actor, room, facts });
  return facts;
}
