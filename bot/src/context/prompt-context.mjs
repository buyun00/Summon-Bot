import { collectBotContextBundle, listBotPrivateMemoryCatalog } from '../../../capabilities/bot-management/folders.mjs';
import { builtInInstructions, defaultPublicDuty, eggbotRole, groupLeadRole, isBuiltinSystemRoom } from '../../../capabilities/bot-management/roles.mjs';
import { listMemberTemporaryFocus } from '../../../capabilities/bot-management/service.mjs';
import { isSurfaceLifecycleTension } from '../../../capabilities/platform/attention-surface.mjs';
import { buildRoomStateSummary } from '../../../capabilities/platform/room-state-summary.mjs';
import { readHostProfile, readRoomMemory, summarizeMemoryCatalog } from '../../../capabilities/memory/store.mjs';
import { runtimeRecords as R } from '../storage/runtime-records.mjs';
import { textMessage } from './projection.mjs';

export function runtimeFactSignature(text) {
  if (typeof text !== 'string' || !text.startsWith('{')) return { group: null, key: text };
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { group: null, key: text }; }
  switch (parsed?.type) {
    case 'room_tasks':
      return {
        group: `room_tasks:${parsed.room?.id ?? ''}`,
        key: JSON.stringify({
          type: 'room_tasks',
          room: parsed.room?.id ?? null,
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
            sessions: (task.sessions || [])
              .filter(s => s.engine !== 'exec' || ['running', 'opening', 'submitted', 'queued', 'waiting', 'failed'].includes(s.status))
              .map(s => [
                s.id,
                ['opening', 'submitted', 'queued'].includes(s.status) ? 'running' : s.status,
                Boolean(s.can_continue),
              ]),
            steps: (task.steps || []).map(step => [step.id, step.title, step.status, step.owner?.id ?? step.owner ?? null]),
          })),
        }),
      };
    case 'origin_work_status':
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
    case 'prior_call_facts':
      return {
        group: 'prior_call_facts',
        key: JSON.stringify({
          type: 'prior_call_facts',
          calls: (parsed.calls || []).map(call => [call.id, call.status, call.target?.kind ?? null, call.target?.id ?? null]),
        }),
      };
    case 'call_result':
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
    case 'context_status':
      return {
        group: 'context_status',
        key: JSON.stringify({
          type: 'context_status',
          bucket: Math.floor((parsed.usage_ratio || 0) * 10),
        }),
      };
    case 'room_shared_results':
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
    case 'room_peer_activities':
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
    case 'active_tensions':
      return {
        group: 'active_tensions',
        key: JSON.stringify({
          type: 'active_tensions',
          items: (parsed.items || []).map(t => [t.id, t.revision, t.status]),
        }),
      };
    case 'active_mandates':
      return {
        group: `active_mandates:${parsed.room_id ?? 'global'}`,
        key: JSON.stringify({
          type: 'active_mandates',
          items: (parsed.items || []).map(m => [m.mandate_id, m.version, m.status, m.runs_used, m.minutes_used, m.cost_usd_used]),
        }),
      };
    case 'recent_pulse':
      return {
        group: 'recent_pulse',
        key: JSON.stringify({
          type: 'recent_pulse',
          items: (parsed.items || []).map(p => [p.tag, p.at]),
        }),
      };
    case 'shared_knowledge_index':
      return {
        group: 'shared_knowledge_index',
        key: JSON.stringify({
          type: 'shared_knowledge_index',
          evergreen: (parsed.evergreen || []).map(k => [k.path, k.title]),
          project_docs: (parsed.project_docs || []).map(k => [k.path, k.title]),
        }),
      };
    case 'project_memory':
      return {
        group: 'project_memory',
        key: text,
      };
    case 'self_clones':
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
    case 'workbench_static':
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
    case 'workbench_live':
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
    case 'room_pins':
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
    case 'project_workspace':
    case 'room_origin':
    case 'user_profile':
    case 'host_profile':
    case 'host_experience':
    case 'vault_index':
    case 'bot_memory':
      return {
        group: parsed.type,
        key: text,
      };
    case 'room_open_prompts':
      return {
        group: `room_open_prompts:${parsed.room?.id ?? ''}`,
        key: JSON.stringify({
          type: 'room_open_prompts',
          room: parsed.room?.id ?? null,
          ids: (parsed.prompts || []).map(p => p.message_id),
        }),
      };
    case 'cognition_context':
    case 'member_temporary_focus':
    case 'room_state_summary':
    case 'available_team_bots':
      return {
        group: `${parsed.type}:${parsed.room_id ?? ''}`,
        key: text,
      };
    default:
      return { group: null, key: text };
  }
}

const L1_PRE_FACT_ORDER = new Map([
  ['user_profile', 0],
  ['host_profile', 1],
  ['host_experience', 2],
  ['vault_index', 3],
  ['workbench_static', 4],
  ['shared_knowledge_index', 5],
  ['project_workspace', 6],
  ['room_origin', 7],
  ['project_memory', 8],
  ['room_pins', 9],
]);

const L1_POST_FACT_TYPES = new Set(['bot_memory']);

function parseFactPayload(message) {
  const raw = message?.content?.[0]?.text;
  if (typeof raw !== 'string' || !raw.startsWith('{')) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function hadNonEmptyFactInRun(sameRun, factType, arrayField) {
  for (let i = sameRun.length - 1; i >= 0; i--) {
    const msg = sameRun[i];
    if (!msg?.runtime_fact) continue;
    const parsed = parseFactPayload(msg);
    if (parsed?.type !== factType) continue;
    return Array.isArray(parsed[arrayField]) && parsed[arrayField].length > 0;
  }
  return false;
}

function orderAndTagLayeredFacts(newFacts, sameRun) {
  const prefixAnchored = sameRun.some(msg => msg?.static_prefix_fact === true || msg?.role === 'assistant');
  if (prefixAnchored) return newFacts;
  const l1Pre = [];
  const l1Post = [];
  const l3 = [];
  for (const msg of newFacts) {
    const type = parseFactPayload(msg)?.type || null;
    if (type && L1_PRE_FACT_ORDER.has(type)) {
      l1Pre.push({ order: L1_PRE_FACT_ORDER.get(type), msg: { ...msg, static_prefix_fact: true } });
    } else if (type && L1_POST_FACT_TYPES.has(type)) {
      l1Post.push(msg);
    } else {
      l3.push(msg);
    }
  }
  l1Pre.sort((a, b) => a.order - b.order);
  return [...l1Pre.map(item => item.msg), ...l1Post, ...l3];
}

function newPromptFacts(facts, sameRun) {
  const previousExactFacts = new Set();
  const latestGroupedFacts = new Map();
  for (const message of sameRun) {
    if (!message.runtime_fact) continue;
    const sig = runtimeFactSignature(message.content[0]?.text);
    if (sig.group) latestGroupedFacts.set(sig.group, sig.key);
    else previousExactFacts.add(sig.key);
  }
  const newFacts = [];
  for (const message of facts) {
    const sig = runtimeFactSignature(message.content[0]?.text);
    if (sig.group) {
      if (latestGroupedFacts.get(sig.group) === sig.key) continue;
      latestGroupedFacts.set(sig.group, sig.key);
    } else {
      if (previousExactFacts.has(sig.key)) continue;
      previousExactFacts.add(sig.key);
    }
    newFacts.push({ ...message, runtime_fact: true });
  }
  return newFacts;
}

export function collectPromptContext(platform, job, { boundaryFacts, authorizedView, sameRun, currentUserName, isRoomConversation, isPiSession, isEggBot }) {
  const { conversation, binding } = job;
  const facts = boundaryFacts.map(message => ({ ...message, view_revision: authorizedView }));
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
  const roomId = conversation.space?.kind === 'room' ? conversation.space.id : null;
  const effectiveRoomId = roomId
    || conversation.origin_room?.id
    || (isPiSession && conversation.session_id
      ? platform.executions?.record?.({ kind: 'session', id: conversation.session_id })?.origin_room?.id
      : null);
  const duty = builtInInstructions(binding.built_in_role, conversation.bot_id, roomId);
  const currentFolderBundle = collectBotContextBundle(platform.dataRoot, conversation.bot_id);
  const effectiveRoomRec = effectiveRoomId ? platform.store.get('rooms', effectiveRoomId) : null;
  const effectiveRoomWs = effectiveRoomRec ? platform.roomWorkspaces?.(effectiveRoomRec.id) : null;
  const attachedWsList = effectiveRoomWs?.attachedWorkspaces || [];
  const primaryAttachedWs = attachedWsList[0] || null;
  const currentProjectMemory = effectiveRoomId ? readRoomMemory(platform.dataRoot, effectiveRoomId).content.trim() : '';

  const alreadyHasMemoryFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"bot_memory"'));
  if (!alreadyHasMemoryFact) {
    const privateCatalog = listBotPrivateMemoryCatalog(platform.dataRoot, conversation.bot_id);
    if (privateCatalog.length) {
      facts.push({
        ...textMessage({
          type: 'bot_memory',
          note: '个人私有笔记目录（仅列路径、显式标题/摘要与大小，不将正文塞进上下文；需要哪份请直接用 read({ref:{kind:"bot",id:"' + conversation.bot_id + '"},path}) 读取完整原文）。',
          files: privateCatalog.map(item => ({
            path: item.path,
            ...(item.summary ? { summary: item.summary } : {}),
            size: item.size,
            updated_at: item.updated_at,
          })),
        }),
        view_revision: authorizedView,
      });
    }
  }

  const alreadyHasProjectMemoryFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"project_memory"'));
  if ((isRoomConversation || isPiSession) && effectiveRoomId && !alreadyHasProjectMemoryFact) {
    const originRoomId = effectiveRoomRec?.origin_room?.id || null;
    const originRoomRec = originRoomId ? platform.store.get('rooms', originRoomId) : null;
    const currentCatalog = summarizeMemoryCatalog(platform.dataRoot, 'room', { roomId: effectiveRoomId });
    const originCatalog = originRoomId ? summarizeMemoryCatalog(platform.dataRoot, 'room', { roomId: originRoomId }) : null;
    if (currentCatalog.exists || originCatalog?.exists) {
      facts.push({
        ...textMessage({
          type: 'project_memory',
          room_name: effectiveRoomRec?.name || '',
          note: '本项目活规矩与踩坑板目录（仅列分区与 [topic] 主题目录，不直接塞正文；请按需用 read({ref:{kind:"room"},path:"playbook.md"}) 或直接读取 file_path 查看全文；更新请调 record_memory({ topic, section, text })）。',
          ...(currentCatalog.exists ? {
            playbook: {
              read_handle: { ref: { kind: 'room', id: effectiveRoomId }, path: 'playbook.md' },
              file_path: currentCatalog.file_path,
              size: currentCatalog.size,
              updated_at: currentCatalog.updated_at,
              entry_count: currentCatalog.entry_count,
              sections: currentCatalog.sections,
            },
          } : {}),
          ...(originCatalog?.exists ? {
            origin_room_playbook: {
              room_id: originRoomId,
              room_name: originRoomRec?.name || '',
              read_handle: { ref: { kind: 'room', id: originRoomId }, path: 'playbook.md' },
              file_path: originCatalog.file_path,
              size: originCatalog.size,
              updated_at: originCatalog.updated_at,
              entry_count: originCatalog.entry_count,
              sections: originCatalog.sections,
            },
          } : {}),
        }),
        view_revision: authorizedView,
      });
    }
  }

  const alreadyHasSharedKnowledgeFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"shared_knowledge_index"'));
  if (platform.knowledge && !alreadyHasSharedKnowledgeFact) {
    const split = platform.knowledge.listForContext({
      roomName: effectiveRoomRec?.name || '',
      workspaceName: primaryAttachedWs?.name || '',
      workspacePath: primaryAttachedWs?.path || '',
      workspaces: attachedWsList,
      projectMemoryContent: currentProjectMemory,
    });
    if (split.evergreen.length || split.projectDocs.length || split.projectCandidates?.length) {
      const shownCount = split.evergreen.length + split.projectDocs.length;
      const omittedKnowledge = Math.max(0, split.totalCount - shownCount);
      facts.push({
        ...textMessage({
          type: 'shared_knowledge_index',
          note: '共享知识库目录（仅列路径、标题、显式摘要与大小，不塞正文；按需用 read({ref:{kind:"knowledge",id:"shared"},path}) 读全文或 find({kind:"knowledge",query}) 检索）。',
          knowledge_dir: platform.knowledge.dir(),
          ...(split.evergreen.length ? { evergreen: split.evergreen } : {}),
          ...(split.projectDocs.length ? { project_docs: split.projectDocs } : {}),
          ...(split.projectCandidates?.length ? {
            project_candidates: split.projectCandidates,
            project_candidates_note: '以下文档仅因群名相近列出为候选，请先核对是否属于同一项目再引用。',
          } : {}),
          ...(omittedKnowledge > 0 ? { more_hint: `知识库共 ${split.totalCount} 份文档，其余项目文档可按需 find({kind:"knowledge",query}) 或 read({ref:{kind:"knowledge",id:"shared"}}) 浏览完整目录。` } : {}),
        }),
        view_revision: authorizedView,
      });
    }
  }
  const alreadyHasRoomDocsFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"room_workspace_docs"'));
  if ((isRoomConversation || isPiSession) && effectiveRoomWs?.roomWorkspace && !alreadyHasRoomDocsFact && platform.roomWorkspaceDocs) {
    const docsSnap = platform.roomWorkspaceDocs(effectiveRoomRec.id, { maxFiles: 1000 });
    if (docsSnap?.docs?.length) {
      facts.push({
        ...textMessage({
          type: 'room_workspace_docs',
          workspace_id: docsSnap.workspace_id,
          room_name: effectiveRoomRec?.name || '',
          usage: `当前群默认工作区 docs/ 下的项目文档目录（仅列目录与摘要，不塞正文）；按需直接用 read({ref:{kind:"workspace",id:"${docsSnap.workspace_id}"},path}) 直读全文。`,
          docs: docsSnap.docs,
        }),
        view_revision: authorizedView,
      });
    }
  }
  if (!isEggBot && isRoomConversation && roomId && platform.roomSharedResults) {
    const shared = platform.roomSharedResults(roomId, { excludeBotId: conversation.bot_id, limit: 10 });
    if (shared.files.length || shared.sessions.length) {
      const sharedSig = JSON.stringify([
        shared.files.map(f => [f.id, f.revision]),
        shared.sessions.filter(s => s.engine !== 'exec' || Boolean(s.finding)).map(s => [s.id, s.updated_at]),
      ]);
      if (sharedSig !== (job.lastRoomSharedResultsSig ?? null)) {
        job.lastRoomSharedResultsSig = sharedSig;
        facts.push({
          ...textMessage({
            type: 'room_shared_results',
            room: roomId,
            usage: '本群共享成果库（同伴已落盘的群文件与已完成查证会话），可直接用 read({ref}) 复用，避免重复盲查；你有复用价值的快照/清单也可 save_file({space:{kind:"room",id},path,content_or_source}) 共享给同伴。',
            ...(shared.files.length ? { room_files: shared.files } : {}),
            ...(shared.sessions.length ? { peer_completed_sessions: shared.sessions } : {}),
          }),
          view_revision: authorizedView,
        });
      }
    }
  }
  const alreadyHasVaultFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"vault_index"'));
  if (!isEggBot && (isRoomConversation || isPiSession) && !alreadyHasVaultFact && platform.secrets?.listVaultCatalog) {
    const vaultItems = platform.secrets.listVaultCatalog().items || [];
    if (vaultItems.length) {
      facts.push({
        ...textMessage({
          type: 'vault_index',
          usage: '调用 HTTP API 时优先在 open_session 传 api_grants（exec 与外部工作引擎通用，子进程零明文接触）；非 HTTP 工具优先通过 open_session 的 env: { KEY: "{{vault:<id>.<key>}}" } 绑定；仅在必要时于 exec 的 shell/node/args/stdin 直接写 {{vault:<id>.<key>}} 句柄。明文永不进上下文。',
          items: vaultItems.map(item => ({
            id: item.id,
            name: item.name,
            category: item.category,
            ...(item.note ? { note: item.note } : {}),
            ...(item.http_policy?.allowed_hosts?.length ? { allowed_hosts: item.http_policy.allowed_hosts } : {}),
            fields: (item.fields || []).map(f => ({
              label: f.label,
              placeholder: f.placeholder,
              ...(f.env_name ? { env_name: f.env_name } : {}),
            })),
          })),
        }),
        view_revision: authorizedView,
      });
    }
  }
  const alreadyHasUserProfileFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"user_profile"'));
  if ((isRoomConversation || isPiSession) && !alreadyHasUserProfileFact) {
    facts.push({
      ...textMessage({
        type: 'user_profile',
        displayName: currentUserName,
      }),
      view_revision: authorizedView,
    });
  }
  const alreadyHasHostProfileFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"host_profile"'));
  if ((isRoomConversation || isPiSession) && !alreadyHasHostProfileFact) {
    const hostProfileSnap = readHostProfile(platform.dataRoot);
    const currentHostProfile = hostProfileSnap.content.trim();
    if (currentHostProfile || isRoomConversation) {
      facts.push({
        ...textMessage({
          type: 'host_profile',
          path: 'host-profile.md',
          file_path: hostProfileSnap.file_path,
          full_archive_handles: {
            host_profile: { read: { ref: { kind: 'user', id: 'user' }, path: 'host-profile.md' }, file_path: hostProfileSnap.file_path },
            host_experience: { read: { ref: { kind: 'user', id: 'user' }, path: 'host-experience.md' } },
            knowledge_dir: platform.knowledge ? platform.knowledge.dir() : null,
            note: '完整个人画像与延伸长篇档案见 host-profile.md、host-experience.md 及 knowledge/ 目录（可用 read 或 find({kind:"knowledge"}) 读取完整原文）。',
          },
          content: currentHostProfile || null,
          ...(!currentHostProfile && isRoomConversation ? { hint: '暂无记录；群主摸清用户背景或跨项目个人底线后，可用 record_memory({ scope:"host_profile", topic, section, text }) 记下（严禁密钥/隐私）。' } : {}),
        }),
        view_revision: authorizedView,
      });
    }
  }
  const alreadyHasHostExpFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"host_experience"'));
  if ((isRoomConversation || isPiSession) && !alreadyHasHostExpFact) {
    const hostExpCatalog = summarizeMemoryCatalog(platform.dataRoot, 'host_experience');
    if (hostExpCatalog.exists) {
      facts.push({
        ...textMessage({
          type: 'host_experience',
          path: 'host-experience.md',
          file_path: hostExpCatalog.file_path,
          read_handle: { ref: { kind: 'user', id: 'user' }, path: 'host-experience.md' },
          size: hostExpCatalog.size,
          updated_at: hostExpCatalog.updated_at,
          entry_count: hostExpCatalog.entry_count,
          sections: hostExpCatalog.sections,
          note: '跨项目本机活经验目录（仅列分区与 [topic] 目录，不塞正文；按需用 read({ref:{kind:"user",id:"user"},path:"host-experience.md"}) 或直接读 file_path 查看全文；更新用 record_memory({ scope:"host_experience", topic, section, text })）。',
        }),
        view_revision: authorizedView,
      });
    }
  }
  let activeTensionsRead = false;
  let activeTensionsEmpty = false;
  const briefMandateIds = new Set();
  if (isRoomConversation && platform.field) {
    const runRecord = job.inbox?.run?.(job.runId);
    const activeRoutes = (runRecord?.route_ids || [])
      .map(id => job.inbox.store.getRecord(R.route, id))
      .filter(r => r && r.pulse_glance_brief);
    if (activeRoutes.length) {
      const shortenUuid = value => String(value || '').replace(/\b([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '$1');
      const briefs = activeRoutes.map(r => {
        const ev = job.inbox.event(r.event_id);
        const tension = ev?.tension_id ? platform.field.getTension(ev.tension_id) : null;
        if (ev?.trigger_type === 'horizon_resurface') {
          const hMeta = tension?.meta || {};
          if (!tension || ['resolved', 'dismissed', 'expired'].includes(tension.status)) return null;
          if (hMeta.resurface_cancelled_at || !hMeta.resurface_at) return null;
          if (ev.horizon_version != null && hMeta.resurface_version != null && Number(ev.horizon_version) !== Number(hMeta.resurface_version)) {
            return null;
          }
          if (ev.horizon_at && hMeta.resurface_at !== ev.horizon_at) return null;
        }
        if (ev?.mandate_id) briefMandateIds.add(ev.mandate_id);
        if (tension?.meta?.mandate_id) briefMandateIds.add(tension.meta.mandate_id);
        const tensionRoomName = tension?.room_id ? (platform.store.get('rooms', tension.room_id)?.name || '') : '';
        const cleanMeta = tension?.meta && typeof tension.meta === 'object'
          ? (() => {
              const { room_id: _droppedRoomId, ...rest } = tension.meta;
              return Object.keys(rest).length ? rest : null;
            })()
          : null;
        return {
          mode: r.pulse_glance_mode || ev?.handoff_mode || 'private',
          brief: shortenUuid(r.pulse_glance_brief),
          ...(ev?.trigger_type ? { trigger_type: ev.trigger_type } : {}),
          ...(ev?.action_id ? { action_id: ev.action_id } : {}),
          ...(ev?.decision_id ? { decision_id: ev.decision_id } : {}),
          ...(ev?.mandate_id ? { mandate_id: ev.mandate_id } : {}),
          ...(ev?.mandate_version != null ? { mandate_version: ev.mandate_version } : {}),
          ...(tension ? {
            tension: {
              id: tension.id,
              revision: tension.revision,
              domain: tension.domain,
              subject: shortenUuid(tension.subject),
              summary: tension.summary,
              ...(tensionRoomName ? { room_name: tensionRoomName } : {}),
              ...(tension.room_id ? { room_short_id: String(tension.room_id).slice(0, 8) } : {}),
              deliverable: tension.deliverable,
              delivery_owner: tension.delivery_owner,
              contributions: tension.contributions || [],
              ...(cleanMeta ? { meta: cleanMeta } : {}),
            },
          } : {}),
        };
      }).filter(Boolean);
      const isPrivateSpace = conversation.space?.kind === 'bot';
      if (briefs.length) {
        facts.push({
          ...textMessage({
            type: 'activation_brief',
            mode: isPrivateSpace ? 'private' : 'room',
            guidance: isPrivateSpace
              ? '当前处于 Bot 私有后台空间（不会污染任何群聊上下文）。请专注执行 brief 指定的查证、体检、子步贡献、受托实验或经验沉淀（单项目规矩/避坑用 record_memory({ scope:"room", room:"<群名>", topic, section, text }) 写入项目活规矩板，跨项目本机经验用 record_memory({ scope:"host_experience", topic, section, text })，长手册合并进 knowledge/，不要烂在 platform-ideas；仅确需用户拍板新建专员/重大调整时才 record_idea）；默认无需向群聊发言，仅当完成核实且确有高价值结果需要通知原群（并确认原群未自行解决）时，才显式传 to 发一条极简人话并结案张力。'
              : '本次唤醒来自平台活体激活（PulseGlance / 自主决策移交）。请结合原群最新上下文复核新鲜度：若用户或同伴已解决则静默结案张力不打扰；若携带 mandate_id 请严格在常驻授权范围内执行；若确需发言，自然简洁地开口并在完成后更新或结案对应张力。',
            items: briefs,
          }),
          view_revision: authorizedView,
        });
      }
    }
    const visibleTensions = platform.field.listTensions({
      actor: { kind: 'bot', id: conversation.bot_id },
      platform,
      ...(roomId ? { room_id: roomId } : {}),
    }).filter(t => !isSurfaceLifecycleTension(t)).map(t => ({
      id: t.id,
      revision: t.revision,
      domain: t.domain,
      subject: t.subject,
      summary: t.summary,
      status: t.status,
      delivery_owner: t.delivery_owner,
      ...(t.deliverable ? { deliverable: t.deliverable } : {}),
      ...(t.contributions?.length ? { contributions: t.contributions.map(c => ({ step_key: c.step_key, owner_bot_id: c.owner_bot_id, status: c.status })) } : {}),
      energy: t.effective_energy,
    }));
    const tensionSig = JSON.stringify(visibleTensions.map(t => [t.id, t.revision, t.status]));
    activeTensionsRead = true;
    activeTensionsEmpty = visibleTensions.length === 0;
    if (visibleTensions.length === 0) {
      job.lastActiveTensionsSig = null;
    } else if (tensionSig !== (job.lastActiveTensionsSig ?? null)) {
      job.lastActiveTensionsSig = tensionSig;
      facts.push({
        ...textMessage({
          type: 'active_tensions',
          usage: '共享张力场活跃事项：若你要对最终交付物负责到底请用 manage_field(action:"claim_delivery")；若只承担其中子步骤（如搜集资料/原帖）请用 claim_step + contribute_step，绝不抢占 delivery_owner，也不可越权 resolve。',
          items: visibleTensions,
        }),
        view_revision: authorizedView,
      });
    }
    if (platform.cognitionStore?.listMandates) {
      try {
        const rawMandates = platform.cognitionStore.listMandates({ status: 'active' }).filter(m => {
          const allowedRooms = Array.isArray(m.scope?.rooms) && m.scope.rooms.length
            ? m.scope.rooms
            : (m.room_id ? [m.room_id] : []);
          if (!roomId) {
            // In private bot space, only inject cross-room mandates or mandates explicitly referenced by current activation_brief!
            return allowedRooms.length === 0 || briefMandateIds.has(m.id);
          }
          return !allowedRooms.length || allowedRooms.includes(roomId);
        });
        const mandateItems = rawMandates.map(m => ({
          mandate_id: m.mandate_id || m.id,
          version: m.version || 1,
          status: m.status,
          title: m.title,
          summary: m.summary,
          scope: m.scope,
          allowed_actions: m.allowed_actions || [],
          forbidden_actions: m.forbidden_actions || [],
          resources: m.resources || {},
          frequency_limit: m.frequency_limit || {},
          duration_limit_minutes: m.duration_limit_minutes || 120,
          delivery_target: m.delivery_target || 'summon_hub',
          valid_until: m.valid_until || null,
          runs_used: m.usage_ledger?.total_runs || 0,
          minutes_used: m.usage_ledger?.total_minutes || 0,
          cost_usd_used: m.usage_ledger?.total_cost_usd || 0,
        }));
        const mandateSig = JSON.stringify(mandateItems.map(m => [m.mandate_id, m.version, m.runs_used, m.minutes_used, m.cost_usd_used]));
        if (mandateItems.length === 0) {
          if (job.lastActiveMandatesSig || hadNonEmptyFactInRun(sameRun, 'active_mandates', 'items')) {
            job.lastActiveMandatesSig = null;
            facts.push({
              ...textMessage({
                type: 'active_mandates',
                room_id: roomId || null,
                items: [],
                note: '当前已无生效中的常驻委托（可能已暂停、撤销或到期）。',
              }),
              view_revision: authorizedView,
            });
          }
        } else if (mandateSig !== (job.lastActiveMandatesSig ?? null)) {
          job.lastActiveMandatesSig = mandateSig;
          facts.push({
            ...textMessage({
              type: 'active_mandates',
              room_id: roomId || null,
              usage: '当前生效的用户常驻委托（Mandate）。在授权范围、允许动作、禁用条款、预算与时长内可直接执行；无人值守隔离实验须先调 manage_field({action:"prepare_experiment", mandate_id, mandate_version, ...}) 再 open_session，完成后调 manage_field({action:"complete_experiment", ...}) 独立评价并结算；需扩大范围时用 manage_field({action:"draft_mandate", ...}) 起草交用户确认，绝不越权。',
              items: mandateItems,
            }),
            view_revision: authorizedView,
          });
        }
      } catch {}
    }
    const roomRec = roomId ? platform.store.get('rooms', roomId) : null;
    const roomPresentation = roomRec?.room_presentation || (roomRec?.id === 'summon-hub' ? 'companion' : 'work');
    const recentPulse = platform.field.readRecentPulse();
    if (recentPulse.length && (!roomRec || roomPresentation === 'companion' || conversation.space?.kind === 'bot')) {
      const pulseSig = JSON.stringify(recentPulse.map(p => [p.tag, p.at]));
      if (pulseSig !== (job.lastRecentPulseSig ?? null)) {
        job.lastRecentPulseSig = pulseSig;
        facts.push({
          ...textMessage({
            type: 'recent_pulse',
            note: '近 24 小时已脱敏跨群状态信号，仅用于把握沟通分寸与打扰节奏。',
            items: recentPulse.map(({ tag, summary, at }) => ({ tag, summary, at })),
          }),
          view_revision: authorizedView,
        });
      }
    }
    // Recoverable Room State Summary derived from authoritative records (P2 / Section 5)
    if (roomId && platform.store) {
      try {
        const roomState = buildRoomStateSummary(platform, roomId, { actor: { kind: 'bot', id: conversation.bot_id } });
        if (roomState && roomState.state_version !== (job.lastRoomStateSummarySig ?? null)) {
          job.lastRoomStateSummarySig = roomState.state_version;
          const { state_version: _sig, ...compactSummary } = roomState;
          facts.push({
            ...textMessage({
              ...compactSummary,
              note: '由平台权威记录实时生成的可恢复群状态摘要；派工、扩围、纠偏或结案前请核对 goal_revision、stop_epoch 与待决决定。',
            }),
            view_revision: authorizedView,
          });
        }
      } catch {}
    }
    // Reusable platform specialist directory for formal Project groups (always available at any stage, no message-count cap or truncation)
    if (
      roomId && platform.store && roomRec
      && roomRec.mode === 'group'
      && (roomRec.room_lifecycle || 'project') !== 'focus'
      && !isBuiltinSystemRoom(roomId)
      && (binding?.built_in_role?.id === groupLeadRole || isEggBot)
    ) {
      try {
        const roomMemberIdSet = new Set(roomRec.members || []);
        const teamCatalog = (platform.store.list('platform-bots') || [])
          .filter(b => b && !b.archivedAt && b.enabled !== false && !roomMemberIdSet.has(b.id)
            && (b.built_in_role?.id || 'default') !== groupLeadRole && b.built_in_role?.id !== eggbotRole)
          .map(b => ({
            id: b.id,
            name: b.name || b.id,
            duty: b.public_duty || defaultPublicDuty(b) || '',
          }));
        const teamCatalogSig = JSON.stringify([roomRec.promoted_at || '', ...teamCatalog.map(b => [b.id, b.name, b.duty])]);
        if (teamCatalogSig !== (job.lastTeamCatalogSig ?? null)) {
          job.lastTeamCatalogSig = teamCatalogSig;
          if (teamCatalog.length) {
            facts.push({
              ...textMessage({
                type: 'available_team_bots',
                room_id: roomId,
                note: '平台当前可随时跨群复用的常驻专员完整目录（未在当前群内；正式项目群任意阶段——含开场、从 Focus 升格后或中途扩展新专业域时——均可直接 configure_room(add_members) 复用或 create_bot 补建长期专员）。',
                items: teamCatalog,
              }),
              view_revision: authorizedView,
            });
          } else if (hadNonEmptyFactInRun(sameRun, 'available_team_bots', 'items')) {
            facts.push({
              ...textMessage({
                type: 'available_team_bots',
                room_id: roomId,
                items: [],
                note: '平台当前暂无群外可复用常驻专员，确有长期新职能缺口时可按需 create_bot 补建。',
              }),
              view_revision: authorizedView,
            });
          }
        }
      } catch {}
    }
    // Per-room, per-matter temporary focus directives (isolated from long-term Bot instructions; P1.5 & P3)
    if (roomId && platform.store) {
      try {
        const focusItems = listMemberTemporaryFocus(platform.store, { roomId, botId: conversation.bot_id });
        const focusSig = JSON.stringify(focusItems.map(f => `${f.id}:v${f.version}`));
        if (focusSig !== (job.lastTemporaryFocusSig ?? null)) {
          job.lastTemporaryFocusSig = focusSig;
          if (focusItems.length) {
            facts.push({
              ...textMessage({
                type: 'member_temporary_focus',
                room_id: roomId,
                note: '以下为当前群/事项的临时关注指令（随事项结束自动清除，不影响长期身份与跨群复用；你始终保留独立专业判断与异议权）。',
                items: focusItems.map(f => ({
                  matter_key: f.matter_key,
                  version: f.version,
                  ...(f.goal ? { goal: f.goal } : {}),
                  ...(f.watch_changes ? { watch_changes: f.watch_changes } : {}),
                  ...(f.allowed_actions ? { allowed_actions: f.allowed_actions } : {}),
                  ...(f.stop_conditions ? { stop_conditions: f.stop_conditions } : {}),
                })),
              }),
              view_revision: authorizedView,
            });
          } else if (hadNonEmptyFactInRun(sameRun, 'member_temporary_focus', 'items')) {
            facts.push({
              ...textMessage({ type: 'member_temporary_focus', room_id: roomId, items: [], note: '此前临时关注指令已清除。' }),
              view_revision: authorizedView,
            });
          }
        }
      } catch {}
    }
    // Scoped cognition context (active instructions, counterexamples, related work cases & rejected versions) via CognitionResolver
    if (platform.cognitionResolver && roomId) {
      try {
        const activeRoomTasks = platform.tasks?.rawForRoom?.(roomId)?.filter(t => ['active', 'waiting'].includes(t.status)) || [];
        const primaryTask = activeRoomTasks[0] || null;
        const recentUserTexts = (platform.room?.recentMessages?.(roomId, conversation.bot_id, 6) || [])
          .filter(m => m?.senderId === 'user' && typeof m.content === 'string' && m.content.trim())
          .slice(-3)
          .map(m => m.content.trim());
        const taskTerms = activeRoomTasks.flatMap(t => [
          t.title,
          t.done_criteria,
          t.original_request_snapshot?.text,
        ]);
        const qText = [
          ...taskTerms,
          ...recentUserTexts,
          roomRec?.name,
        ].filter(Boolean).join(' ');
        const cog = platform.cognitionResolver.resolveForQuery({
          actor: { kind: 'bot', id: conversation.bot_id },
          roomId,
          goalId: primaryTask?.id || null,
          query: qText,
          limit: 24,
          budgetChars: 16000,
        });
        const activePrefs = (platform.cognitionResolver.resolvePreferences({
          actor: { kind: 'bot', id: conversation.bot_id },
          roomId,
        }) || []).filter(p => !p.unknown && !p.auto_apply_paused);
        const hasCog = cog.instructions.length || activePrefs.length || cog.counterexamples.length || cog.related_cases.length;
        if (hasCog) {
          const cogSig = JSON.stringify([
            cog.instructions.map(i => `${i.id}:${i.revision}`),
            activePrefs.map(p => `${p.id}:${p.estimate}`),
            cog.counterexamples.map(c => c.id),
            cog.related_cases.map(rc => `${rc.id}:${rc.rejected_versions?.length || 0}`),
          ]);
          if (cogSig !== (job.lastCognitionSig ?? null)) {
            job.lastCognitionSig = cogSig;
            facts.push({
              ...textMessage({
                type: 'cognition_context',
                note: '按当前权限、项目关联与当前问题召回的生效指令、偏好、反例、历史案例与被否决版本（反例与被否决理由不可忽略；跨群结论须先核实当前环境）。',
                instructions: cog.instructions.map(i => ({ scope: i.scope, subject: i.subject, proposition: i.proposition })),
                ...(activePrefs.length ? {
                  preferences: activePrefs.map(p => ({
                    subject: p.subject,
                    proposition: p.proposition,
                    estimate: p.estimate,
                    sample_bias: p.sample_bias,
                  })),
                } : {}),
                counterexamples: cog.counterexamples.map(c => ({ subject: c.subject, proposition: c.proposition })),
                related_cases: cog.related_cases.map(rc => ({
                  title: rc.title,
                  status: rc.terminal_status,
                  usability: rc.usability_status,
                  repair_count: rc.repair_count,
                  ...(rc.rejected_versions?.length ? { rejected_versions: rc.rejected_versions } : {}),
                  feedback: rc.feedback_summary,
                })),
              }),
              view_revision: authorizedView,
            });
          }
        }
      } catch {}
    }
  }
  // Explicit empty-state tombstones when previously non-empty snapshots clear to empty mid-run.
  const presentFactTypes = new Map();
  for (const msg of facts) {
    const parsed = parseFactPayload(msg);
    if (parsed?.type) presentFactTypes.set(parsed.type, { msg, parsed });
  }
  if (isRoomConversation && roomId) {
    if (!presentFactTypes.has('room_pins') && hadNonEmptyFactInRun(sameRun, 'room_pins', 'pins')) {
      facts.push({
        ...textMessage({ type: 'room_pins', room: conversation.space, pins: [], note: '本群当前已无钉选参考资产。' }),
        view_revision: authorizedView,
      });
    }
    if (!presentFactTypes.has('room_open_prompts') && hadNonEmptyFactInRun(sameRun, 'room_open_prompts', 'prompts')) {
      facts.push({
        ...textMessage({ type: 'room_open_prompts', room: { kind: 'room', id: roomId }, prompts: [], note: '本群当前已无未答提问/选择框。' }),
        view_revision: authorizedView,
      });
    }
    if (!presentFactTypes.has('room_tasks') && hadNonEmptyFactInRun(sameRun, 'room_tasks', 'tasks')) {
      facts.push({
        ...textMessage({ type: 'room_tasks', room: { kind: 'room', id: roomId }, tasks: [] }),
        view_revision: authorizedView,
      });
    }
    if (activeTensionsRead && activeTensionsEmpty && !presentFactTypes.has('active_tensions') && hadNonEmptyFactInRun(sameRun, 'active_tensions', 'items')) {
      facts.push({
        ...textMessage({ type: 'active_tensions', items: [], note: '当前已无活跃共享张力。' }),
        view_revision: authorizedView,
      });
    }
  }
  if (!isEggBot && hadNonEmptyFactInRun(sameRun, 'workbench_live', 'warm_sessions')) {
    const existingLive = presentFactTypes.get('workbench_live');
    if (!existingLive) {
      facts.push({
        ...textMessage({ type: 'workbench_live', warm_sessions: [] }),
        view_revision: authorizedView,
      });
    } else if (!Array.isArray(existingLive.parsed.warm_sessions)) {
      const idx = facts.indexOf(existingLive.msg);
      if (idx >= 0) {
        facts[idx] = {
          ...textMessage({ ...existingLive.parsed, warm_sessions: [] }),
          view_revision: authorizedView,
        };
      }
    }
  }

  const dedupedFacts = newPromptFacts(facts, sameRun);
  return { newFacts: orderAndTagLayeredFacts(dedupedFacts, sameRun), currentFolderBundle, duty };
}
