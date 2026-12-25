import { deltaGroupKey, isDeltaFactType } from './prompt-state-delta.mjs';

function roomTasksSignature(parsed) {
  return {
    group: `room_tasks:${parsed.room?.id ?? ''}`,
    key: JSON.stringify({
      type: 'room_tasks',
      room: parsed.room?.id ?? null,
      idle_members: (parsed.idle_members || []).map(m => m.id ?? m),
      exclusive_resources: (parsed.exclusive_resources || []).map(r => [r.resource ?? null, r.session_id ?? null]),
      tasks: (parsed.tasks || []).map(task => ({
        id: task.id,
        title: task.title,
        done_criteria: task.done_criteria,
        status: task.status,
        gate: task.gate ? [task.gate.current ?? 0, task.gate.total ?? null, Boolean(task.gate.locked)] : null,
        intent: task.intent || 'inquiry',
        owner_bot_id: task.owner_bot_id || null,
        alert_id: task.alert?.id ?? null,
        waiting_reason: task.waiting_reason ?? null,
        stalled: Boolean(task.stalled),
        execution_preferences: task.execution_preferences ?? null,
        rejected_routes: (task.rejected_routes || []).map(r => [r.route ?? null, r.scope ?? null, r.reason ?? null, r.reconsider_if ?? null]),
        sessions: (task.sessions || [])
          .filter(s => s.engine !== 'exec' || ['running', 'opening', 'submitted', 'queued', 'waiting', 'failed'].includes(s.status))
          .map(s => [
            s.id,
            ['opening', 'submitted', 'queued'].includes(s.status) ? 'running' : s.status,
            Boolean(s.can_continue),
            s.exclusive_resource ?? null,
          ]),
        steps: (task.steps || []).map(step => [step.id, step.title, step.status, step.owner?.id ?? step.owner ?? null]),
      })),
    }),
  };
}

function originWorkStatusSignature(parsed) {
  return {
    group: `origin_work_status:${parsed.origin_room?.id ?? ''}:${parsed.origin_message_id ?? ''}`,
    key: JSON.stringify({
      type: 'origin_work_status',
      origin_room: parsed.origin_room?.id ?? null,
      origin_message_id: parsed.origin_message_id ?? null,
      sessions: (parsed.sessions || []).map(session => ({
        session_id: session.session_id,
        status: session.status,
        latest_call_id: session.latest_call_id ?? null,
        can_steer: Boolean(session.can_steer),
        can_continue: Boolean(session.can_continue),
        pending_requests: (session.pending_requests || []).map(req => req.id ?? req.request_id ?? req),
        descendants: (session.descendants || []).map(child => [child.session_id, child.status]),
      })),
    }),
  };
}

function priorCallFactsSignature(parsed) {
  return {
    group: 'prior_call_facts',
    key: JSON.stringify({
      type: 'prior_call_facts',
      calls: (parsed.calls || []).map(call => [call.id, call.status, call.target?.kind ?? null, call.target?.id ?? null]),
    }),
  };
}

function callResultSignature(parsed, text) {
  return {
    group: parsed.call_id ? `call_result:${parsed.call_id}` : null,
    key: parsed.call_id
      ? JSON.stringify({
          type: 'call_result',
          call_id: parsed.call_id,
          status: parsed.status ?? null,
          compacted: Boolean(parsed.compacted_call_result),
          characters: parsed.characters ?? text.length,
        })
      : text,
  };
}

function contextStatusSignature(parsed) {
  return {
    group: 'context_status',
    key: JSON.stringify({
      type: 'context_status',
      bucket: Math.floor((parsed.usage_ratio || 0) * 10),
    }),
  };
}

function roomSharedResultsSignature(parsed) {
  return {
    group: `room_shared_results:${parsed.room ?? ''}`,
    key: JSON.stringify({
      type: 'room_shared_results',
      room: parsed.room ?? null,
      files: (parsed.room_files || []).map(f => [f.id, f.revision]),
      sessions: (parsed.peer_completed_sessions || [])
        .filter(s => s.engine !== 'exec' || Boolean(s.finding))
        .map(s => [s.id, s.updated_at]),
    }),
  };
}

function roomPeerActivitiesSignature(parsed) {
  return {
    group: `room_peer_activities:${parsed.room ?? ''}`,
    key: JSON.stringify({
      type: 'room_peer_activities',
      room: parsed.room ?? null,
      active_workspace_sessions: (parsed.active_workspace_sessions || []).map(w => [
        w.session_id ?? (w.other_room_busy ? 'other_room' : null),
        w.status,
        w.workspace ?? null,
        w.engine ?? null,
      ]),
      activities: (parsed.activities || []).map(a => [a.seq, a.status]),
    }),
  };
}

function activeTensionsSignature(parsed) {
  return {
    group: 'active_tensions',
    key: JSON.stringify({
      type: 'active_tensions',
      items: (parsed.items || []).map(t => [t.id, t.revision, t.status]),
    }),
  };
}

function activeMandatesSignature(parsed) {
  return {
    group: `active_mandates:${parsed.room_id ?? 'global'}`,
    key: JSON.stringify({
      type: 'active_mandates',
      items: (parsed.items || []).map(m => [m.mandate_id, m.version, m.status, m.runs_used, m.minutes_used, m.cost_usd_used]),
    }),
  };
}

function recentPulseSignature(parsed) {
  return {
    group: 'recent_pulse',
    key: JSON.stringify({
      type: 'recent_pulse',
      items: (parsed.items || []).map(p => [p.tag, p.at]),
    }),
  };
}

function sharedKnowledgeIndexSignature(parsed) {
  return {
    group: 'shared_knowledge_index',
    key: JSON.stringify({
      type: 'shared_knowledge_index',
      evergreen: (parsed.evergreen || []).map(k => [k.path, k.title]),
      project_docs: (parsed.project_docs || []).map(k => [k.path, k.title]),
    }),
  };
}

function projectMemorySignature(parsed, text) {
  return {
    group: 'project_memory',
    key: text,
  };
}

function selfClonesSignature(parsed) {
  return {
    group: 'self_clones',
    key: JSON.stringify({
      type: 'self_clones',
      clones: (parsed.clones || []).map(c => [
        c.room_id ?? c.room?.id ?? null,
        c.status ?? c.state ?? null,
        Boolean(c.archived),
        c.last_host_input ?? null,
        c.last_self_conclusion ?? null,
        c.room_consensus_summary ?? c.latest_summary ?? c.summary ?? null,
        Array.isArray(c.active_sessions)
          ? c.active_sessions.map(s => [s.session_id ?? s.id ?? null, s.engine ?? null, s.status ?? null, s.work_summary ?? null])
          : [],
      ]),
    }),
  };
}

function workbenchStaticSignature(parsed) {
  return {
    group: 'workbench_static',
    key: JSON.stringify({
      type: 'workbench_static',
      tools: (parsed.tools || []).map(t => [
        t.id,
        Boolean(t.web_search_capable),
        t.tiers ?? null,
        t.skills ?? null,
        t.mcp_servers ?? null,
        t.input_modalities ?? null,
      ]),
      discovered: (parsed.discovered_tools || []).map(t => t.id),
      search: parsed.search_capabilities ? [
        parsed.search_capabilities.current_model?.connection_id ?? null,
        parsed.search_capabilities.current_model?.model_id ?? null,
        parsed.search_capabilities.current_model?.web_search?.status ?? null,
        parsed.search_capabilities.current_model?.web_search?.mode ?? null,
        parsed.search_capabilities.current_model?.web_search?.availability ?? null,
        parsed.search_capabilities.current_model?.x_search?.status ?? null,
        parsed.search_capabilities.current_model?.x_search?.mode ?? null,
        parsed.search_capabilities.current_model?.x_search?.availability ?? null,
        Boolean(parsed.search_capabilities.basic_fallback?.available),
        (parsed.search_capabilities.other_connections || []).map(c => [c.id, c.web_search?.status, c.x_search?.status]),
      ] : null,
    }),
  };
}

function workbenchLiveSignature(parsed) {
  return {
    group: 'workbench_live',
    key: JSON.stringify({
      type: 'workbench_live',
      engines: (parsed.engines || []).map(e => [e.id, e.status ?? null]),
      warm_sessions: (parsed.warm_sessions || []).map(s => [
        s.id,
        s.status ?? null,
        Boolean(s.can_continue),
        s.task_id ?? null,
        s.work_summary ?? null,
      ]),
    }),
  };
}

function roomMembersSignature(parsed) {
  return {
    group: `room_members:${parsed.room ?? ''}`,
    key: JSON.stringify({
      type: 'room_members',
      room: parsed.room ?? null,
      members: (parsed.members || []).map(member => [
        member.id ?? null,
        member.name ?? null,
        member.role ?? null,
        member.duty ?? null,
      ]),
    }),
  };
}

function roomPinsSignature(parsed) {
  return {
    group: `room_pins:${parsed.room?.id ?? ''}`,
    key: JSON.stringify({
      type: 'room_pins',
      room: parsed.room?.id ?? null,
      pins: (parsed.pins || []).map(p => [
        p.ref?.kind ?? null,
        p.ref?.id ?? p.ref?.workspace_id ?? null,
        p.ref?.path ?? null,
        p.revision ?? null,
      ]),
    }),
  };
}

function staticFactSignature(parsed, text) {
  return {
    group: parsed.type,
    key: text,
  };
}

function roomOpenPromptsSignature(parsed) {
  return {
    group: `room_open_prompts:${parsed.room?.id ?? ''}`,
    key: JSON.stringify({
      type: 'room_open_prompts',
      room: parsed.room?.id ?? null,
      ids: (parsed.prompts || []).map(p => p.message_id),
    }),
  };
}

function scopedFactSignature(parsed, text) {
  return {
    group: `${parsed.type}:${parsed.room_id ?? ''}`,
    key: text,
  };
}

export function runtimeFactSignature(text) {
  if (typeof text !== 'string' || !text.startsWith('{')) return { group: null, key: text };
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { group: null, key: text }; }
  if (isDeltaFactType(parsed?.type)) {
    return { group: deltaGroupKey(parsed), key: text };
  }
  switch (parsed?.type) {
    case 'room_tasks': return roomTasksSignature(parsed);
    case 'origin_work_status': return originWorkStatusSignature(parsed);
    case 'prior_call_facts': return priorCallFactsSignature(parsed);
    case 'call_result': return callResultSignature(parsed, text);
    case 'context_status': return contextStatusSignature(parsed);
    case 'room_shared_results': return roomSharedResultsSignature(parsed);
    case 'room_peer_activities': return roomPeerActivitiesSignature(parsed);
    case 'active_tensions': return activeTensionsSignature(parsed);
    case 'active_mandates': return activeMandatesSignature(parsed);
    case 'recent_pulse': return recentPulseSignature(parsed);
    case 'shared_knowledge_index': return sharedKnowledgeIndexSignature(parsed);
    case 'project_memory': return projectMemorySignature(parsed, text);
    case 'self_clones': return selfClonesSignature(parsed);
    case 'workbench_static': return workbenchStaticSignature(parsed);
    case 'workbench_live': return workbenchLiveSignature(parsed);
    case 'room_members': return roomMembersSignature(parsed);
    case 'room_pins': return roomPinsSignature(parsed);
    case 'project_workspace':
    case 'room_workspaces':
    case 'room_workspace_docs':
    case 'room_origin':
    case 'user_profile':
    case 'host_profile':
    case 'host_experience':
    case 'vault_index':
    case 'bot_memory': return staticFactSignature(parsed, text);
    case 'room_open_prompts': return roomOpenPromptsSignature(parsed);
    case 'cognition_context':
    case 'member_temporary_focus':
    case 'room_state_summary':
    case 'available_team_bots': return scopedFactSignature(parsed, text);
    default:
      return { group: null, key: text };
  }
}
