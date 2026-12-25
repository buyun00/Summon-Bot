import { listBotPrivateMemoryCatalog } from '../../../capabilities/bot-management/folders.mjs';
import { textMessage } from './projection.mjs';
import { summarizeMemoryCatalog, readHostProfile } from '../../../capabilities/memory/store.mjs';

export function appendPrivateMemory({ platform, authorizedView, sameRun, conversation, facts }) {
  const alreadyHasMemoryFact = sameRun.some(message => message.runtime_fact && message.content[0]?.text?.startsWith('{"type":"bot_memory"'));
  if (!alreadyHasMemoryFact) {
    const privateCatalog = listBotPrivateMemoryCatalog(platform.dataRoot, conversation.bot_id);
    if (privateCatalog.length) {
      facts.push({
        ...textMessage({
          type: 'bot_memory',
          note: '个人私有笔记目录（仅列路径、显式标题/摘要与大小，不将正文塞进上下文；需要哪份请直接用 summon_read({ref:{kind:"bot",id:"' + conversation.bot_id + '"},path}) 读取完整原文）。',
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
}

export function appendProjectMemory({ platform, authorizedView, sameRun, isRoomConversation, isPiSession, facts, effectiveRoomId, effectiveRoomRec }) {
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
          note: '本项目活规矩与踩坑板目录（仅列分区与 [topic] 主题目录，不直接塞正文；请按需用 summon_read({ref:{kind:"room"},path:"playbook.md"}) 或直接读取 file_path 查看全文；更新请调 summon_record_memory({ topic, section, text })）。',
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
}

export function appendSharedCatalogs({ platform, authorizedView, sameRun, isRoomConversation, isPiSession, facts, effectiveRoomRec, effectiveRoomWs,
  attachedWsList, primaryAttachedWs, currentProjectMemory }) {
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
          note: '共享知识库目录（仅列路径、标题、显式摘要与大小，不塞正文；按需用 summon_read({ref:{kind:"knowledge",id:"shared"},path}) 读全文或 summon_find({kind:"knowledge",query}) 检索）。',
          knowledge_dir: platform.knowledge.dir(),
          ...(split.evergreen.length ? { evergreen: split.evergreen } : {}),
          ...(split.projectDocs.length ? { project_docs: split.projectDocs } : {}),
          ...(split.projectCandidates?.length ? {
            project_candidates: split.projectCandidates,
            project_candidates_note: '以下文档仅因群名相近列出为候选，请先核对是否属于同一项目再引用。',
          } : {}),
          ...(omittedKnowledge > 0 ? { more_hint: `知识库共 ${split.totalCount} 份文档，其余项目文档可按需 summon_find({kind:"knowledge",query}) 或 summon_read({ref:{kind:"knowledge",id:"shared"}}) 浏览完整目录。` } : {}),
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
          usage: `当前群默认工作区 docs/ 下的项目文档目录（仅列目录与摘要，不塞正文）；按需直接用 summon_read({ref:{kind:"workspace",id:"${docsSnap.workspace_id}"},path}) 直读全文。`,
          docs: docsSnap.docs,
        }),
        view_revision: authorizedView,
      });
    }
  }
}

export function appendSharedResultsAndVault({ platform, job, authorizedView, sameRun, isRoomConversation, isPiSession, isEggBot, conversation, facts,
  roomId }) {
  if (!isEggBot && isRoomConversation && roomId && platform.roomSharedResults) {
    const shared = platform.roomSharedResults(roomId, { excludeBotId: conversation.bot_id, limit: 10 });
    if (shared.files.length || shared.sessions.length) {
      const sharedSig = JSON.stringify([
        shared.files.map(f => [f.id, f.revision]),
        shared.sessions.filter(s => s.engine !== 'exec' || Boolean(s.finding)).map(s => [s.id, s.updated_at]),
      ]);
      const hasSharedInRun = sameRun.some(m => m?.runtime_fact && (m.content?.[0]?.text?.startsWith('{"type":"room_shared_results"') || m.content?.[0]?.text?.startsWith('{"type":"room_shared_results_delta"')));
      if (!hasSharedInRun || sharedSig !== (job.lastRoomSharedResultsSig ?? null)) {
        job.lastRoomSharedResultsSig = sharedSig;
        facts.push({
          ...textMessage({
            type: 'room_shared_results',
            room: roomId,
            usage: '本群共享成果库（同伴已落盘的群文件与已完成查证会话），可直接用 summon_read({ref}) 复用，避免重复盲查；你有复用价值的快照/清单也可 save_file({space:{kind:"room",id},path,content_or_source}) 共享给同伴。',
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
}

export function appendProfileFacts({ platform, authorizedView, sameRun, currentUserName, isRoomConversation, isPiSession, facts }) {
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
            note: '完整个人画像与延伸长篇档案见 host-profile.md、host-experience.md 及 knowledge/ 目录（可用 read 或 summon_find({kind:"knowledge"}) 读取完整原文）。',
          },
          content: currentHostProfile || null,
          ...(!currentHostProfile && isRoomConversation ? { hint: '暂无记录；群主摸清用户背景或跨项目个人底线后，可用 summon_record_memory({ scope:"host_profile", topic, section, text }) 记下（严禁密钥/隐私）。' } : {}),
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
          note: '跨项目本机活经验目录（仅列分区与 [topic] 目录，不塞正文；按需用 summon_read({ref:{kind:"user",id:"user"},path:"host-experience.md"}) 或直接读 file_path 查看全文；更新用 summon_record_memory({ scope:"host_experience", topic, section, text })）。',
        }),
        view_revision: authorizedView,
      });
    }
  }
}
