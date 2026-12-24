import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { botRootDir, validateBotRelPath } from '../bot-management/folders.mjs';
import { acpBridgeScriptPath, detectHostCommand, engineRootDir, validateEngineRelPath } from '../engines/service.mjs';
import { reject } from '../platform/contract.mjs';
import { listRoomWorkspaceDocs } from '../platform/project-workspaces.mjs';
import { windows, plain, validText, resolveExecTimeoutMs } from './exec-records.mjs';
import { buildWindowsPowerShellLaunch, normalizeExecInput, parseWindowsPowerShellCommand } from './exec-shell.mjs';
import { buildSafeEnv } from './exec-environment.mjs';

function resolveBridge(runner, data) {
  const engineId = String(data.engine || '').trim();
  const engineDir = engineRootDir(runner.dataRoot, engineId);
  let meta = {};
  try { meta = JSON.parse(readFileSync(join(engineDir, 'engine.json'), 'utf8')); } catch {}
  const isAcp = meta.protocol === 'acp';
  const customRelScript = typeof meta.script === 'string' && meta.script.trim() ? validateEngineRelPath(meta.script) : null;
  const customScriptPath = customRelScript ? resolve(engineDir, customRelScript) : null;
  const hasCustomScript = Boolean(customScriptPath && customScriptPath.startsWith(engineDir + sep) && existsSync(customScriptPath));
  let scriptPath;
  if (isAcp && !hasCustomScript) {
    if (!existsSync(acpBridgeScriptPath)) {
      reject('engine_script_not_found', 'Built-in ACP bridge script is unavailable', 404);
    }
    scriptPath = acpBridgeScriptPath;
  } else {
    const relScript = customRelScript || 'bridge.mjs';
    scriptPath = resolve(engineDir, relScript);
    if (!scriptPath.startsWith(engineDir + sep) || !existsSync(scriptPath)) {
      reject('engine_script_not_found', `Engine script not found: ${engineId}/${relScript}`, 404);
    }
  }
  return { engineId, engineDir, meta, isAcp, scriptPath };
}

function sessionWorkspaceInfo(session) {
  return {
    roomWorkspace: session?.room_workspace || null,
    attachedWorkspaces: Array.isArray(session?.attached_workspaces) ? session.attached_workspaces : [],
    mountedWorkspaces: Array.isArray(session?.mounted_workspaces) ? session.mounted_workspaces : [],
  };
}

function collectExtraWorkspaceDirs(session, cwd) {
  // Isolated autonomous experiments NEVER receive prod/room extra writable roots!
  if (session?.experiment_isolated === true || session?.experiment_id) return [];
  const norm = p => {
    if (typeof p !== 'string' || !p.trim()) return '';
    const abs = resolve(p.trim());
    return windows ? abs.toLowerCase() : abs;
  };
  const cwdKey = norm(cwd);
  const seen = new Set(cwdKey ? [cwdKey] : []);
  const dirs = [];
  for (const item of (Array.isArray(session?.mounted_workspaces) ? session.mounted_workspaces : [])) {
    if (!item?.path || item.write === false || !existsSync(item.path)) continue;
    const abs = resolve(item.path);
    const key = norm(abs);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    dirs.push(abs);
  }
  return dirs;
}

function appendEngineContext(runner, basePayload, env, cognitionQuery, session = null, cwd = null, { sharedDaemon = false } = {}) {
  const contextBlocks = [];
  const roomWs = session?.room_workspace || null;
  const attachedWs = Array.isArray(session?.attached_workspaces) ? session.attached_workspaces : [];
  const isReadOnlySession = session?.access === 'read' || session?.internal_deep_discuss === true;
  const isScratchCwd = session?.workspace?.scratch === true;
  if ((roomWs?.path || attachedWs.length || isScratchCwd) && !basePayload.text.includes('[双工作区已同时挂载开放]') && !basePayload.text.includes('[隔离研究 Scratch 工作目录]')) {
    const wsLines = [roomWs?.path || attachedWs.length ? '[双工作区已同时挂载开放]' : '[隔离研究 Scratch 工作目录]'];
    if (cwd) {
      wsLines.push(isScratchCwd
        ? `- 当前默认工作目录 (cwd)：${cwd}（本会话专属隔离 scratch 目录：临时排查脚本、数值测算与中间文件一律落此目录，严禁修改下方正式项目/群目录）`
        : `- 当前默认工作目录 (cwd)：${cwd}`);
    }
    if (roomWs?.path) {
      const envHint = sharedDaemon ? '' : '$SUMMON_ROOM_WORKSPACE';
      const labelMeta = [envHint, isReadOnlySession ? '只读参考' : ''].filter(Boolean).join('，');
      wsLines.push(`- 群默认工作区${labelMeta ? ` (${labelMeta})` : ''}：${roomWs.path}（存放本群协作文档 docs/、参考资料 refs/、截图录屏与临时产出 artifacts/；Summon 过程文件与非代码资料一律放此目录，严禁污染附属代码仓）`);
      const docsSnap = listRoomWorkspaceDocs(roomWs.path, { maxFiles: 12 });
      if (docsSnap.docs.length) {
        wsLines.push(`  - 群工作区现有文档（docs/，开工前按需直读${docsSnap.total > docsSnap.docs.length ? `，共 ${docsSnap.total} 份，列前 ${docsSnap.docs.length} 份` : ''}）：`);
        for (const doc of docsSnap.docs) {
          wsLines.push(`    - ${doc.path}${doc.title ? ` — ${doc.title}` : ''}`);
        }
      }
    }
    if (attachedWs.length) {
      const attHint = sharedDaemon ? '' : `（${attachedWs.length === 1 ? '$SUMMON_CODE_WORKSPACE' : '$SUMMON_ATTACHED_WORKSPACES'}）`;
      wsLines.push(`- 附属项目工作区${attHint}：`);
      for (const att of attachedWs) {
        wsLines.push(`  - ${att.name || att.id} (${att.id}, ${isReadOnlySession || att.write === false ? '只读参考' : '可写'}): ${att.path}`);
      }
      wsLines.push(isReadOnlySession
        ? (isScratchCwd
          ? '  （当前为研究/只读核查会话：以上正式项目目录严禁修改或写入，临时脚本请放当前 scratch cwd）'
          : '  （当前为研究/只读核查会话：以上正式项目目录严禁修改或写入；如需写临时排查脚本请自行选临时目录并在完成后清理，勿在正式仓库残留改动）')
        : '  （仅存放干净的项目源码与工程资产，切勿把 Summon 讨论稿、临时脚本或截图放进代码仓）');
    }
    contextBlocks.push(wsLines.join('\n'));
  }
  if (basePayload.cognition_snapshot_path && existsSync(basePayload.cognition_snapshot_path)) {
    contextBlocks.push(`[一手需求与约束快照] 已物化于只读文件 ${basePayload.cognition_snapshot_path}（包含用户原话、生效约束、反例与上游建议区分；上游建议非硬约束，如与用户原话冲突以一手资料为准）。`);
  }
  if (cognitionQuery && env.SUMMON_COGNITION_QUERY_CLI) {
    const cfgFlag = cognitionQuery.configPath ? ` --config "${cognitionQuery.configPath}"` : '';
    contextBlocks.push(`[只读认知回查通道] 可通过 node "${env.SUMMON_COGNITION_QUERY_CLI}"${cfgFlag} --op packet|messages|attachments|constraints|search [--offset N --limit 12] 按当前会话授权范围回查原话、分页附件或反例。`);
  }
  if (basePayload.resource_batch_meta?.has_more) {
    contextBlocks.push(`[附件分批提示] 共有 ${basePayload.resource_batch_meta.total} 项关联附件，当前首批已挂载 ${basePayload.materialized_resources?.length || 0} 项；如需检查后续批次请用认知回查 --op attachments --offset ${basePayload.resource_batch_meta.next_offset}，严禁跳过未读附件宣称已核对。`);
  }
  if (Array.isArray(basePayload.unavailable_resources) && basePayload.unavailable_resources.length) {
    contextBlocks.push(`[不可读材料说明] ${basePayload.unavailable_resources.map(u => `${u.kind}:${u.id || u.path}(${u.reason})`).join('、')}。`);
  }
  const projectMemoryFile = env.SUMMON_PROJECT_MEMORY_FILE;
  if (projectMemoryFile && existsSync(projectMemoryFile)) {
    try {
      if (readFileSync(projectMemoryFile, 'utf8').trim() && !basePayload.text.includes(projectMemoryFile)) {
        const memPrefix = sharedDaemon ? `位于 ${projectMemoryFile}` : `已挂载于环境变量 SUMMON_PROJECT_MEMORY_FILE（${projectMemoryFile}）`;
        contextBlocks.push(`[本项目活规矩与避坑] ${memPrefix}（含当前项目的线上基线、生效口径与实操避坑，开工前优先直读）。`);
      }
    } catch {}
  }
  const indexFile = env.SUMMON_KNOWLEDGE_INDEX_FILE;
  if (indexFile) {
    if (!existsSync(indexFile)) {
      try { runner.ensureKnowledgeIndex?.(); } catch {}
    }
    if (existsSync(indexFile) && !basePayload.text.includes(indexFile)) {
      contextBlocks.push(`[共享知识与本机能力索引] 宿主画像、跨项目活经验（偏好与避坑）、长青领域文档及本机托管搜索直调入口均列于 ${indexFile}（按需直读/直调，无需退回 Bot 绕路）。`);
    }
  }
  if (contextBlocks.length) {
    basePayload.text = `${basePayload.text}\n\n${contextBlocks.join('\n')}`;
  }
}

function appendEngineResources(basePayload, brokerSummaries) {
  if (brokerSummaries.length && !basePayload.text.includes('[本机安全 API 代理已挂载]')) {
    const brokerLines = brokerSummaries.map(g =>
      `- ${g.alias} → ${g.upstream}（基地址环境变量 \`${g.url_env}\`，临时令牌环境变量 \`${g.token_env}\`，鉴权方式 ${g.auth}；请求发往该本机代理地址并携带该临时令牌，宿主机自动注入真实密钥转发，无需明文 Key）`,
    );
    basePayload.text = `${basePayload.text}\n\n[本机安全 API 代理已挂载]\n${brokerLines.join('\n')}`;
  }
  if (Array.isArray(basePayload.materialized_resources) && basePayload.materialized_resources.length) {
    const lines = basePayload.materialized_resources.map(r =>
      `- ${r.name} (${r.mimeType || 'binary'}${r.media_kind ? `, ${r.media_kind}` : ''}${r.size != null ? `, ${r.size} bytes` : ''}): ${r.host_path}`
    );
    if (!basePayload.text.includes('[已挂载只读附件路径]')) {
      basePayload.text = `${basePayload.text}\n\n[已挂载只读附件路径]\n${lines.join('\n')}`;
    }
  }
}

function engineDefaults(data, prior, basePayload, engineId, meta, isAcp) {
  const originModel = (typeof basePayload.model === 'string' && basePayload.model.trim())
    || (typeof data.model === 'string' && data.model.trim())
    || (typeof prior?.origin_exec_input?.model === 'string' && prior.origin_exec_input.model.trim())
    || null;
  const originEffort = (typeof basePayload.effort === 'string' && basePayload.effort.trim())
    || (typeof data.effort === 'string' && data.effort.trim())
    || (typeof prior?.origin_exec_input?.effort === 'string' && prior.origin_exec_input.effort.trim())
    || null;
  const originTier = (typeof data.tier === 'string' && data.tier.trim())
    || (typeof prior?.origin_exec_input?.tier === 'string' && prior.origin_exec_input.tier.trim())
    || null;
  if (!basePayload.model && originModel) basePayload.model = originModel;
  if (!basePayload.effort && originEffort) basePayload.effort = originEffort;
  const resolvedCmd = typeof meta.command === 'string' && meta.command.trim() ? (detectHostCommand(meta.command) || meta.command.trim()) : null;
  const acpDefaults = isAcp ? {
    engineId,
    engineName: typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : engineId,
    ...(resolvedCmd ? { executable: resolvedCmd, command: meta.command } : {}),
    acpArgs: Array.isArray(meta.args) ? meta.args.map(String) : ['acp'],
  } : {};
  return { originModel, originEffort, originTier, acpDefaults };
}

async function prepareEngine(runner, session, call, data, prior, cwd) {
  const { engineId, engineDir, meta, isAcp, scriptPath } = resolveBridge(runner, data);
  const defaultBridge = !isAcp && scriptPath === resolve(engineDir, 'bridge.mjs');
  const actorBotId = session.execution_actor?.kind === 'bot' ? session.execution_actor.id : null;
  const originRoomId = session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null);
  const optionalSlots = Array.isArray(meta.env_slots) ? meta.env_slots : [];
  const nativeSearch = runner.getNativeSearchConfig?.() || null;
  const autonomousIsolation = Boolean(session.source_kind === 'autonomous' || session.source_kind === 'mandate' || session.experiment_id);
  const basePayload = plain(data.payload) ? { ...data.payload } : typeof data.payload === 'string' ? { text: data.payload } : {};
  const cognitionToken = (typeof basePayload.cognition_query_token === 'string' && basePayload.cognition_query_token)
    || (typeof data.cognitionQueryToken === 'string' && data.cognitionQueryToken)
    || null;
  delete basePayload.cognition_query_token;
  const cognitionQueryUrl = runner.getCognitionQueryUrl?.() || null;
  const cognitionQuery = cognitionToken && cognitionQueryUrl ? { url: cognitionQueryUrl, token: cognitionToken } : null;
  const sessionWorkspaces = sessionWorkspaceInfo(session);
  const { env, secrets, placeholderMap } = buildSafeEnv(
    data.env,
    optionalSlots,
    runner.dataRoot,
    actorBotId,
    runner.releaseRoot,
    nativeSearch,
    originRoomId,
    runner.secrets,
    { cognitionQuery, autonomousIsolation, sessionWorkspaces },
  );
  const brokerSummaries = autonomousIsolation ? [] : runner.attachBrokerGrants(session.id, data.api_grants, env, secrets);

  // Use persistent shared loopback codex app-server daemon for standard Codex runs
  // (preserves loaded threads, MCP servers, and upstream KV cache across turns).
  // Fall back seamlessly to isolated stdio when custom env/api_grants/extraArgs/isolation are used.
  let codexDaemon = null;
  const hasCustomEnv = data.env !== undefined && (Array.isArray(data.env) ? data.env.length > 0 : Object.keys(data.env || {}).length > 0);
  const hasApiGrants = brokerSummaries.length > 0
    || (data.api_grants != null && (Array.isArray(data.api_grants)
      ? data.api_grants.length > 0
      : typeof data.api_grants === 'object' && Object.keys(data.api_grants).length > 0));
  const hasExtraArgs = Array.isArray(basePayload.extraArgs) && basePayload.extraArgs.length > 0;
  if (defaultBridge && engineId === 'codex' && !autonomousIsolation && !hasCustomEnv && !hasApiGrants && !hasExtraArgs && typeof runner.ensureCodexDaemon === 'function') {
    const resolvedCmd = typeof meta.command === 'string' && meta.command.trim() ? (detectHostCommand(meta.command) || meta.command.trim()) : null;
    codexDaemon = await runner.ensureCodexDaemon({ executable: basePayload.executable || resolvedCmd || null });
    if (codexDaemon?.daemonUrl && codexDaemon?.daemonToken) {
      env.SUMMON_CODEX_DAEMON_TOKEN = codexDaemon.daemonToken;
      secrets.push(codexDaemon.daemonToken);
      if (cognitionQuery && basePayload.session_resources_dir) {
        try {
          mkdirSync(basePayload.session_resources_dir, { recursive: true });
          const cfgPath = join(basePayload.session_resources_dir, '.cognition-query.json');
          writeFileSync(cfgPath, JSON.stringify({ url: cognitionQuery.url, token: cognitionQuery.token }), { encoding: 'utf8', mode: 0o600 });
          cognitionQuery.configPath = cfgPath;
        } catch {}
      }
    }
  }

  const rejectInlineSecrets = values => {
    if (secrets.length && values.some(v => typeof v === 'string' && secrets.some(s => v.includes(s)))) {
      reject('inline_credential_forbidden', 'Pass secret handles via env or api_grants instead of inline plaintext values');
    }
  };
  const scriptArgs = Array.isArray(data.args) ? data.args.map(String) : [];
  const resumeSessionId = prior?.native_session_id ?? data.payload?.sessionId ?? null;
  if (typeof basePayload.text === 'string' && basePayload.text.trim()) {
    if (!resumeSessionId) {
      appendEngineContext(runner, basePayload, env, cognitionQuery, session, cwd, { sharedDaemon: Boolean(codexDaemon?.daemonUrl) });
    } else {
      // P4.3: Even when resuming an existing native ADE session, explicitly deliver refreshed snapshot / goal_revision / query CLI if updated!
      const resumeBlocks = [];
      const currentGoalRev = Number.isSafeInteger(session?.goal_revision) ? session.goal_revision : 1;
      const prevDeliveredRev = Number.isSafeInteger(session?.delivered_goal_revision) ? session.delivered_goal_revision : 0;
      if (basePayload.cognition_snapshot_path && existsSync(basePayload.cognition_snapshot_path) && !basePayload.text.includes(basePayload.cognition_snapshot_path)) {
        resumeBlocks.push(`[续接目标与约束同步 g${prevDeliveredRev || currentGoalRev} -> g${currentGoalRev}] 最新一手需求、生效约束及已撤销选择已写入 ${basePayload.cognition_snapshot_path}，请先以新版快照与本轮新增要求为准，勿沿用已撤销方案。`);
      } else if (currentGoalRev > prevDeliveredRev && !basePayload.text.includes('[目标版本与需求变更同步')) {
        resumeBlocks.push(`[续接目标版本提醒] 当前目标已更新至 g${currentGoalRev}（此前送达 g${prevDeliveredRev}），请优先按本轮最新要求与生效约束执行。`);
      }
      if (cognitionQuery && env.SUMMON_COGNITION_QUERY_CLI && !basePayload.text.includes('SUMMON_COGNITION_QUERY_CLI') && !basePayload.text.includes(env.SUMMON_COGNITION_QUERY_CLI)) {
        const cfgFlag = cognitionQuery.configPath ? ` --config "${cognitionQuery.configPath}"` : '';
        resumeBlocks.push(`[只读认知回查通道已续期] 可通过 node "${env.SUMMON_COGNITION_QUERY_CLI}"${cfgFlag} --op packet|messages|attachments|constraints|search 回查最新原话与约束。`);
      }
      if (resumeBlocks.length) {
        basePayload.text = `${basePayload.text}\n\n${resumeBlocks.join('\n')}`;
      }
    }
    appendEngineResources(basePayload, brokerSummaries);
  }
  const { originModel, originEffort, originTier, acpDefaults } = engineDefaults(data, prior, basePayload, engineId, meta, isAcp);
  const engineSpeed = (defaultBridge && engineId === 'codex' && typeof runner.resolveEngineSpeed === 'function')
    ? runner.resolveEngineSpeed({
        roomId: originRoomId,
        taskId: session.task_id || null,
        sessionId: session.id,
        engineId,
        modelId: originModel,
      })
    : null;
  const extraDirs = collectExtraWorkspaceDirs(session, cwd);
  const initialInput = JSON.stringify({
    summonStart: {
      ...acpDefaults,
      ...basePayload,
      ...(engineSpeed?.serviceTierForTurn ? { serviceTierForTurn: engineSpeed.serviceTierForTurn } : {}),
      ...(engineSpeed?.requestedSpeed ? { requestedSpeed: engineSpeed.requestedSpeed } : {}),
      ...(codexDaemon?.daemonUrl ? { daemonUrl: codexDaemon.daemonUrl } : {}),
      ...(extraDirs.length ? { extra_dirs: extraDirs } : {}),
      ...(sessionWorkspaces.mountedWorkspaces.length ? { mounted_workspaces: sessionWorkspaces.mountedWorkspaces } : {}),
      ...(resumeSessionId ? { sessionId: resumeSessionId } : {}),
      callId: call.id, cwd, engineDir,
    },
  }) + '\n';
  rejectInlineSecrets([...scriptArgs, initialInput]);
  const canSteer = !defaultBridge || !['claude-code', 'grok-build'].includes(engineId);
  const steerMode = !canSteer ? 'none' : (defaultBridge && engineId === 'codex') ? 'live' : 'queued_or_interrupt';
  return {
    file: process.execPath,
    args: [scriptPath, ...scriptArgs],
    cwd, env, secrets, placeholderMap,
    protocol: 'summon-jsonl',
    keepInput: true,
    canSteer,
    steerMode,
    waitForCodexTurn: defaultBridge && engineId === 'codex',
    waitForSteerAck: defaultBridge && engineId === 'codex',
    initialInput,
    programLabel: `engine/${engineId}`,
    resumable: true,
    ...(engineSpeed ? { engineSpeed: { ...engineSpeed, roomId: originRoomId, taskId: session.task_id || null } } : {}),
    originExecInput: {
      engine: engineId,
      args: scriptArgs,
      ...(data.env !== undefined ? { env: data.env } : {}),
      ...(data.api_grants !== undefined ? { api_grants: data.api_grants } : {}),
      ...(originTier ? { tier: originTier } : {}),
      ...(originModel ? { model: originModel } : {}),
      ...(originEffort ? { effort: originEffort } : {}),
    },
  };
}

function prepareScript(runner, session, call, data, prior, launch) {
  const { cwd, env, secrets, placeholderMap, rejectInlineSecrets, resolveVault } = launch;
  const ownerBotId = data.bot || (session.execution_actor?.kind === 'bot' ? session.execution_actor.id : null);
  if (!ownerBotId) reject('invalid_exec_input', 'Specify bot id when running a Bot script as host user');
  let rel;
  try {
    rel = validateBotRelPath(data.script);
  } catch {
    reject('invalid_script', 'input.script only accepts a relative Bot file path like "scripts/<file>.mjs". To run inline PowerShell/shell commands, pass input: "<command>" or input: { shell: "<command>" } instead.');
  }
  if (!rel.startsWith('scripts/')) {
    reject('invalid_script', 'input.script must live under "scripts/" (e.g. "scripts/<file>.mjs"). For inline commands, use input: "<command>" or input: { shell: "<command>" }.', 403);
  }
  const botDir = botRootDir(runner.dataRoot, ownerBotId);
  const scriptPath = resolve(botDir, rel);
  if (!scriptPath.startsWith(join(botDir, 'scripts') + sep) || !existsSync(scriptPath)) {
    reject('script_not_found', `Bot script not found: ${rel}`, 404);
  }
  const rawScriptArgs = Array.isArray(data.args) ? data.args.map(String) : [];
  const useJsonl = data.protocol === 'summon-jsonl' || data.payload !== undefined;
  const resumeSessionId = prior?.native_session_id ?? data.payload?.sessionId ?? null;
  const rawInitialInput = useJsonl
    ? JSON.stringify({
        summonStart: {
          ...(plain(data.payload) ? data.payload : typeof data.payload === 'string' ? { text: data.payload } : {}),
          ...(resumeSessionId ? { sessionId: resumeSessionId } : {}),
          callId: call.id, cwd, botDir,
        },
      }) + '\n'
    : data.stdin;
  rejectInlineSecrets([...rawScriptArgs, rawInitialInput]);
  const scriptArgs = rawScriptArgs.map(resolveVault);
  const initialInput = typeof rawInitialInput === 'string' ? resolveVault(rawInitialInput) : rawInitialInput;
  const scriptKeepInput = Boolean(data.keep_input ?? useJsonl);
  return {
    file: process.execPath,
    args: [scriptPath, ...scriptArgs],
    cwd, env, secrets, placeholderMap,
    protocol: useJsonl ? 'summon-jsonl' : 'stdin',
    keepInput: scriptKeepInput,
    canSteer: scriptKeepInput,
    steerMode: scriptKeepInput ? 'live' : 'none',
    initialInput,
    programLabel: `${ownerBotId}/${rel}`,
    resumable: data.resume ?? useJsonl,
    timeoutMs: (!useJsonl && data.keep_input !== true) ? resolveExecTimeoutMs(data) : 0,
    originExecInput: {
      script: rel,
      bot: ownerBotId,
      args: rawScriptArgs,
      protocol: useJsonl ? 'summon-jsonl' : 'stdin',
      ...(data.env !== undefined ? { env: data.env } : {}),
      ...(data.api_grants !== undefined ? { api_grants: data.api_grants } : {}),
    },
  };
}

function prepareNode(data, launch) {
  const { cwd, env, secrets, placeholderMap, rejectInlineSecrets, resolveVault } = launch;
  const rawNodeSource = data.node;
  if (!validText(rawNodeSource, 131_072)) reject('invalid_exec_input', 'node must be a non-empty JavaScript source string');
  const rawNodeArgs = Array.isArray(data.args) ? data.args.map(String) : [];
  rejectInlineSecrets([rawNodeSource, ...rawNodeArgs, data.stdin]);
  const nodeSource = resolveVault(rawNodeSource);
  const nodeArgs = rawNodeArgs.map(resolveVault);
  const resolvedStdin = typeof data.stdin === 'string' ? resolveVault(data.stdin) : data.stdin;
  const looksEsm = /(?:^|\n)\s*(?:import|export)\b|\bimport\s*\(|\bawait\s+/m.test(nodeSource) && !/\brequire\s*\(/.test(nodeSource);
  const args = looksEsm ? ['--input-type=module', '-e', nodeSource, ...nodeArgs] : ['-e', nodeSource, ...nodeArgs];
  const nodeKeepInput = data.keep_input === true;
  return {
    file: process.execPath,
    args,
    cwd, env, secrets, placeholderMap,
    protocol: 'stdin',
    keepInput: nodeKeepInput,
    canSteer: nodeKeepInput,
    steerMode: nodeKeepInput ? 'live' : 'none',
    initialInput: resolvedStdin,
    programLabel: `node: ${rawNodeSource.replace(/\s+/g, ' ').trim().slice(0, 52)}`,
    resumable: false,
    timeoutMs: data.keep_input === true ? 0 : resolveExecTimeoutMs(data),
  };
}

function prepareShell(data, launch) {
  const { cwd, env, secrets, placeholderMap, rejectInlineSecrets, resolveVault } = launch;
  const parsed = parseWindowsPowerShellCommand(data.shell);
  const rawShellText = parsed.text;
  const explicitInterpreter = data.shell_interpreter || parsed.explicitInterpreter || null;
  if (!validText(rawShellText, 65_536)) reject('invalid_exec_input', 'shell must be a non-empty command string');
  rejectInlineSecrets([rawShellText, data.stdin]);
  const shellText = resolveVault(rawShellText);
  const resolvedStdin = typeof data.stdin === 'string' ? resolveVault(data.stdin) : data.stdin;
  const shellKeepInput = data.keep_input === true;
  let file = '/bin/sh';
  let args = ['-c', shellText];
  let shellInterpreterFallback = false;
  if (windows) {
    const psLaunch = buildWindowsPowerShellLaunch(shellText, { explicitInterpreter });
    if (!psLaunch) {
      reject('interpreter_unavailable', `Requested interpreter "${explicitInterpreter}" is not available on this host`, 400);
    }
    file = psLaunch.file;
    args = psLaunch.args;
    shellInterpreterFallback = psLaunch.kind === 'pwsh' && !psLaunch.explicit;
  }
  return {
    file,
    args,
    shellInterpreterFallback,
    cwd, env, secrets, placeholderMap,
    protocol: 'stdin',
    keepInput: shellKeepInput,
    canSteer: shellKeepInput,
    steerMode: shellKeepInput ? 'live' : 'none',
    initialInput: resolvedStdin,
    programLabel: rawShellText.replace(/\s+/g, ' ').trim().slice(0, 60),
    shellCommand: rawShellText,
    resumable: false,
    timeoutMs: data.keep_input === true ? 0 : resolveExecTimeoutMs(data),
  };
}

export async function prepareLaunch(runner, session, call, input, prior, cwd) {
  const data = normalizeExecInput(input);
  if (!plain(data)) reject('invalid_exec_input', 'Exec input must be a shell string or { engine | script | shell | node } object');
  const hasEngine = data.engine !== undefined;
  const hasScript = data.script !== undefined;
  const hasShell = data.shell !== undefined;
  const hasNode = data.node !== undefined;
  if (Number(hasEngine) + Number(hasScript) + Number(hasShell) + Number(hasNode) !== 1) {
    reject('invalid_exec_input', 'Provide exactly one of shell (inline command, or pass input as a string), node (inline UTF-8 JavaScript source), script (relative Bot file scripts/<file>.mjs), or engine');
  }
  if (hasEngine) return await prepareEngine(runner, session, call, data, prior, cwd);

  const actorBotId = session.execution_actor?.kind === 'bot' ? session.execution_actor.id : null;
  const originRoomId = session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null);
  const sessionWorkspaces = sessionWorkspaceInfo(session);
  const { env, secrets, placeholderMap } = buildSafeEnv(
    data.env,
    null,
    runner.dataRoot,
    actorBotId,
    runner.releaseRoot,
    runner.getNativeSearchConfig?.() || null,
    originRoomId,
    runner.secrets,
    { sessionWorkspaces },
  );
  runner.attachBrokerGrants(session.id, data.api_grants, env, secrets);
  const resolveVault = value => runner.resolveVaultText(value, secrets, placeholderMap);
  const rejectInlineSecrets = values => {
    if (secrets.length && values.some(v => typeof v === 'string' && secrets.some(s => v.includes(s)))) {
      reject('inline_credential_forbidden', 'Pass secret handles via env, api_grants, or {{vault:<id>.<key>}} placeholders instead of inline values');
    }
  };
  const launch = { cwd, env, secrets, placeholderMap, rejectInlineSecrets, resolveVault };
  if (hasScript) return prepareScript(runner, session, call, data, prior, launch);
  if (hasNode) return prepareNode(data, launch);
  return prepareShell(data, launch);
}
