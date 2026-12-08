import { collectBotContextBundle, rankBotMemoryItems, readHostExperience, readHostProfile } from '../../../capabilities/bot-management/folders.mjs';
import { builtInInstructions } from '../../../capabilities/bot-management/roles.mjs';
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
            parent_id: task.parent_id ?? null,
            title: task.title,
            done_criteria: task.done_criteria,
            status: task.status,
            status_label: task.status_label ?? null,
            runtime_status: task.runtime_status ?? null,
            gate: task.gate ? [task.gate.current ?? 0, task.gate.total ?? null, task.gate.next_at ?? null, Boolean(task.gate.locked)] : null,
            intent: task.intent || 'inquiry',
            owner_bot_id: task.owner_bot_id || null,
            alert_id: task.alert?.id ?? null,
            cooldown_until: task.cooldown_until ?? null,
            waiting_reason: task.waiting_reason ?? null,
            stalled: Boolean(task.stalled),
            user_replied_at: task.user_replied_at ?? null,
            sessions: (task.sessions || [])
              .filter(s => s.engine !== 'exec' || ['running', 'opening', 'submitted', 'queued', 'waiting', 'cooling_down', 'failed'].includes(s.status))
              .map(s => [
                s.id,
                ['opening', 'submitted', 'queued'].includes(s.status) ? 'running' : s.status,
                Boolean(s.can_continue),
                s.cooldown_until ?? null,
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
          items: (parsed.items || []).map(k => [k.path, k.size]),
        }),
      };
    case 'self_clones':
      return {
        group: 'self_clones',
        key: text,
      };
    case 'workbench':
      return {
        group: 'workbench',
        key: text,
      };
    case 'room_pins':
      return {
        group: `room_pins:${parsed.room?.id ?? ''}`,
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
    default:
      return { group: null, key: text };
  }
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
  const duty = builtInInstructions(binding.built_in_role, conversation.bot_id, roomId);
  const currentFolderBundle = collectBotContextBundle(platform.dataRoot, conversation.bot_id);
  const roomForRank = roomId ? platform.store.get('rooms', roomId) : null;
  const boundWs = roomForRank?.workspace?.id
    ? platform.workspaceRecords?.().find(w => w.id === roomForRank.workspace.id)
    : null;
  const activeTaskTitles = roomId
    ? (platform.tasks?.listForRoom?.(roomId) || []).filter(t => !['completed', 'stopped'].includes(t.status)).map(t => t.title).slice(0, 4)
    : [];
  const recentPromptSnippet = sameRun
    .slice(-4)
    .filter(m => !m?.runtime_fact && m?.role === 'user')
    .map(m => (Array.isArray(m.content) ? m.content.map(c => c?.text || '').join(' ') : ''))
    .join(' ')
    .slice(0, 500);
  const relevanceQuery = [
    roomForRank?.name || '',
    boundWs?.name || '',
    boundWs?.path || '',
    ...activeTaskTitles,
    recentPromptSnippet,
  ].filter(Boolean).join(' ');

  const alreadyHasMemoryFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"bot_memory"'));
  if (!alreadyHasMemoryFact && currentFolderBundle?.privateMemory?.length) {
    const rankedMemory = rankBotMemoryItems(conversation.bot_id, currentFolderBundle.privateMemory, {
      queryText: relevanceQuery,
      limit: 16,
    });
    const omittedCount = Math.max(0, currentFolderBundle.privateMemory.length - rankedMemory.length);
    facts.push({
      ...textMessage({
        type: 'bot_memory',
        files: rankedMemory.map(item => (
          item.content.length <= 1600
            ? { path: item.path, content: item.content }
            : { path: item.path, summary: `${item.content.slice(0, 260)}…`, size: item.content.length, read_hint: '用 read({ref:{kind:"bot",id},path}) 读取全文' }
        )),
        ...(omittedCount > 0 ? { more_files_hint: `另有 ${omittedCount} 份历史私有笔记未全量展开，可按需 read({ref:{kind:"bot",id:"${conversation.bot_id}"},directory:".local/memory"}) 检索。` } : {}),
      }),
      view_revision: authorizedView,
    });
  }
  if (platform.knowledge) {
    const allKnowledge = platform.knowledge.list();
    // Rank by relevance + explicit active adoption heat (automatic prompt injection NEVER increments adoption).
    const rankedKnowledge = platform.knowledge.rankForContext(allKnowledge, {
      queryText: relevanceQuery,
      limit: 14,
    });
    const knowledgePayload = rankedKnowledge.map(({ path, title, summary, size }) => ({ path, title, summary, size }));
    const knowledgeSig = JSON.stringify(knowledgePayload.map(k => [k.path, k.size]));
    const lastKnowledgeSig = job.lastSharedKnowledgeSig ?? null;
    if (knowledgePayload.length && knowledgeSig !== lastKnowledgeSig) {
      job.lastSharedKnowledgeSig = knowledgeSig;
      const omittedKnowledge = Math.max(0, allKnowledge.length - knowledgePayload.length);
      facts.push({
        ...textMessage({
          type: 'shared_knowledge_index',
          items: knowledgePayload,
          ...(omittedKnowledge > 0 ? { more_hint: `共 ${allKnowledge.length} 份共享知识，以上按相关度与真实采用热度优先呈现，其余可按需 find({kind:"knowledge",query})。` } : {}),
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
          usage: '在 exec 的 shell/node/args/stdin 中直接使用以下 {{vault:<id>.<key>}} 替代符，执行器运行前自动替换并脱敏，明文永不进上下文。',
          items: vaultItems.slice(0, 24).map(item => ({
            id: item.id,
            name: item.name,
            category: item.category,
            ...(item.note ? { note: item.note } : {}),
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
    const currentHostProfile = readHostProfile(platform.dataRoot).content.trim();
    if (currentHostProfile || isRoomConversation) {
      facts.push({
        ...textMessage({
          type: 'host_profile',
          path: 'host-profile.md',
          content: currentHostProfile || null,
          ...(!currentHostProfile && isRoomConversation ? { hint: '暂无记录；若已摸清用户擅长/不熟领域或跨项目个人底线，可顺手用 save_file({ space:{kind:"user",id:"user"}, path:"host-profile.md", content_or_source:"..." }) 精简记下（严禁密钥/隐私）。' } : {}),
        }),
        view_revision: authorizedView,
      });
    }
  }
  const alreadyHasHostExpFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"host_experience"'));
  if ((isRoomConversation || isPiSession) && !alreadyHasHostExpFact) {
    const currentHostExp = readHostExperience(platform.dataRoot).content.trim();
    if (currentHostExp) {
      facts.push({
        ...textMessage({
          type: 'host_experience',
          path: 'host-experience.md',
          note: '本机活经验（用户工具取向/套餐原则与本机实操避坑，Bot 与工作引擎共读；用户新表态或纠偏时用 manage_settings({ action: "record_capability_memory", experience_text: "...", experience_section: "...", replaces: "..." }) 增量新覆旧更新）。',
          content: currentHostExp,
        }),
        view_revision: authorizedView,
      });
    }
  }
  if (isRoomConversation && platform.field) {
    const runRecord = job.inbox?.run?.(job.runId);
    const activeRoutes = (runRecord?.route_ids || [])
      .map(id => job.inbox.store.getRecord(R.route, id))
      .filter(r => r && r.pulse_glance_brief);
    if (activeRoutes.length) {
      const briefs = activeRoutes.map(r => {
        const ev = job.inbox.event(r.event_id);
        const tension = ev?.tension_id ? platform.field.getTension(ev.tension_id) : null;
        return {
          mode: r.pulse_glance_mode || 'private',
          brief: r.pulse_glance_brief,
          ...(tension ? {
            tension: {
              id: tension.id,
              revision: tension.revision,
              domain: tension.domain,
              subject: tension.subject,
              summary: tension.summary,
              room_id: tension.room_id,
              deliverable: tension.deliverable,
              delivery_owner: tension.delivery_owner,
              contributions: tension.contributions || [],
              ...(tension.meta ? { meta: tension.meta } : {}),
            },
          } : {}),
        };
      });
      const isPrivateSpace = conversation.space?.kind === 'bot';
      facts.push({
        ...textMessage({
          type: 'activation_brief',
          mode: isPrivateSpace ? 'private' : 'room',
          guidance: isPrivateSpace
            ? '当前处于 Bot 私有后台空间（不会污染任何群聊上下文）。请专注执行 brief 指定的查证、体检、子步贡献或经验沉淀（反复踩坑/纠偏/新工具路径请直接增量融进 host-experience.md 或对应项目知识，不要烂在 platform-ideas；仅确需用户拍板新建专员/重大调整时才 record_idea）；默认无需向群聊发言，仅当完成核实且确有高价值结果需要通知原群（并确认原群未自行解决）时，才显式传 to 发一条极简人话并结案张力。'
            : '本次唤醒来自平台活体激活（PulseGlance）。请结合原群最新上下文复核新鲜度：若用户或同伴已解决则静默结案张力不打扰；若确需发言，自然简洁地开口并在完成后更新或结案对应张力。',
          items: briefs,
        }),
        view_revision: authorizedView,
      });
    }
    const visibleTensions = platform.field.listTensions({
      actor: { kind: 'bot', id: conversation.bot_id },
      platform,
      ...(roomId ? { room_id: roomId } : {}),
    }).slice(0, 8).map(t => ({
      id: t.id,
      revision: t.revision,
      domain: t.domain,
      subject: t.subject,
      summary: t.summary.slice(0, 180),
      status: t.status,
      delivery_owner: t.delivery_owner,
      ...(t.deliverable ? { deliverable: t.deliverable } : {}),
      ...(t.contributions?.length ? { contributions: t.contributions.map(c => ({ step_key: c.step_key, owner_bot_id: c.owner_bot_id, status: c.status })) } : {}),
      energy: t.effective_energy,
    }));
    const tensionSig = JSON.stringify(visibleTensions.map(t => [t.id, t.revision, t.status]));
    if (visibleTensions.length && tensionSig !== (job.lastActiveTensionsSig ?? null)) {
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
    const roomRec = roomId ? platform.store.get('rooms', roomId) : null;
    const recentPulse = platform.field.readRecentPulse();
    if (recentPulse.length && (!roomRec || roomRec.proactivity_tier === 'companion' || conversation.space?.kind === 'bot')) {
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
  }
  return { newFacts: newPromptFacts(facts, sameRun), currentFolderBundle, duty };
}
