import { readHostExperience, readRoomMemory } from '../memory/store.mjs';
import { botRecords } from '../bot-management/service.mjs';
import { extractRelevanceTerms } from '../knowledge/service.mjs';
import {
  isVerifiedNativeToolRecord, resolveSearchSurface, supportsSearchSource,
} from '../services/web-search.mjs';

function scoreFor(allTerms) {
  return (primaryText, secondaryText = '') => {
    const p = String(primaryText || '').toLowerCase();
    const s = String(secondaryText || '').toLowerCase();
    let score = 0;
    let matchedTerm = '';
    for (const t of allTerms) {
      if (!t) continue;
      if (p.includes(t)) {
        score += t.length >= 3 ? 4 : 2.5;
        if (!matchedTerm) matchedTerm = t;
      } else if (s.includes(t)) {
        score += t.length >= 3 ? 1.8 : 1.0;
        if (!matchedTerm) matchedTerm = t;
      }
    }
    return { score, matchedTerm };
  };
}

const excerptFor = (text, needle) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (!needle) return clean.slice(0, 140);
  const idx = clean.toLowerCase().indexOf(needle.toLowerCase());
  if (idx < 0) return clean.slice(0, 140);
  const start = Math.max(0, idx - 40);
  return (start > 0 ? '…' : '') + clean.slice(start, start + 140) + (start + 140 < clean.length ? '…' : '');
};

function collectEngines(platform, profile, catalog, scoreText, candidates) {
  // 1. Session work engines + skills + MCPs + live stamina (enabled engines are default web-capable!)
  for (const eng of (platform.engines?.list?.({ fresh: false }) || [])) {
    const prof = profile.engines?.[eng.id] || {};
    const stamina = platform.models?.engineStaminaSummary?.(eng, catalog) || null;
    const skillText = (prof.skills || []).map(sk => `${sk.name} ${sk.summary || ''}`).join(' ');
    const mcpText = (prof.mcp_servers || []).join(' ');
    const webTag = eng.available && !eng.runtime_error ? 'web_search search internet research 联网 搜索 调研' : '';
    const primary = `${eng.id} ${eng.name} ${eng.short_label || ''} ${(prof.capabilities || []).join(' ')} ${(prof.input_modalities || []).join(' ')} ${mcpText} ${webTag}`;
    const secondary = `${eng.summary || ''} ${prof.best_for || ''} ${skillText}`;
    const { score, matchedTerm } = scoreText(primary, secondary);
    if (score > 0) {
      const availBoost = eng.available ? 1.5 : 0;
      candidates.push({
        kind: 'capability',
        source: 'work_engine',
        id: `engine:${eng.id}`,
        name: eng.name,
        runtime_shape: eng.runtime_shape || 'session',
        default_web_capable: Boolean(eng.available && !eng.runtime_error),
        status: stamina?.text || (eng.available ? 'ready' : 'unavailable'),
        invoke: `summon_open_session({ engine: "${eng.id}", ... })`,
        evidence: excerptFor(`${eng.summary || ''} ${prof.best_for || ''} ${skillText ? `skills: ${skillText}` : ''} ${mcpText ? `mcp: ${mcpText}` : ''}`, matchedTerm),
        ...(prof.skills?.length ? { skills: prof.skills.slice(0, 6).map(s => s.name) } : {}),
        ...(prof.mcp_servers?.length ? { mcp_servers: prof.mcp_servers.slice(0, 6) } : {}),
        _score: score + availBoost,
      });
    }
  }
}

function boundModel(platform, context, purpose) {
  if (context?.boundModel?.connection_id || context?.boundModel?.model_id || context?.boundModel?.id) {
    return {
      connection_id: context.boundModel.connection_id || null,
      model_id: context.boundModel.model_id || context.boundModel.id || null,
      thinking_level: context.boundModel.thinking_level ?? null,
    };
  }
  if (context?.session?.model?.connection_id || context?.session?.model?.model_id || context?.session?.model?.id) {
    return {
      connection_id: context.session.model.connection_id || null,
      model_id: context.session.model.model_id || context.session.model.id || null,
      thinking_level: context.session.model.thinking_level ?? null,
    };
  }
  if (context?.actor?.kind === 'bot' && platform.models?.resolveForBot) {
    const botRec = platform.store?.get?.(botRecords, context.actor.id);
    if (botRec) {
      const sel = platform.models.resolveForBot(botRec, purpose);
      if (sel?.connection_id || sel?.model_id || sel?.id) {
        return {
          connection_id: sel.connection_id || null,
          model_id: sel.model_id || sel.id || null,
          thinking_level: sel.thinking_level ?? null,
        };
      }
    }
  }
  return null;
}

function collectWebSearch(candidates, scoreText, conn, isCurrent, effectiveModel, curWebEval, webRec, inlineWebActive) {
  const { score, matchedTerm } = scoreText(`web_search ${conn.id} ${conn.name} ${conn.provider || ''} 联网 搜索`, `${effectiveModel || ''} search web`);
  if (score > 0) {
    const tempDown = curWebEval?.mode === 'temporarily_unavailable';
    const verified = (curWebEval?.status || webRec?.status) === 'supported';
    candidates.push({
      kind: 'capability',
      source: 'native_capability',
      id: `native:web_search:${conn.id}`,
      name: `web_search (${conn.name}${isCurrent ? ' · 当前模型' : ' · 其他账号'})`,
      runtime_shape: 'oneshot',
      status: tempDown ? 'temporarily_unavailable' : (verified ? 'verified' : 'unknown'),
      availability: curWebEval?.availability || webRec?.availability || 'unknown',
      ...(curWebEval?.cooldown_until ? { cooldown_until: curWebEval.cooldown_until } : {}),
      current_model: isCurrent,
      ...(!isCurrent ? { separate_account: true } : {}),
      connection_id: conn.id,
      model: effectiveModel,
      invoke: isCurrent
        ? (tempDown
            ? `当前临时不可用（${curWebEval.availability}，冷却至 ${curWebEval.cooldown_until}），请直接派发已启用的工作引擎`
            : (inlineWebActive ? '已随本轮聊天请求直接声明原生搜索工具' : 'summon_web_search({ query: "...", source: "web" })'))
        : (inlineWebActive
            ? '其他账号不代表当前模型能力；当前已随请求声明本模型原生 web_search，若需其他渠道请优先派发工作引擎'
            : `summon_web_search({ query: "...", source: "web", connection: "${conn.id}" })（需用户授权该账号）`),
      evidence: excerptFor(`${conn.id} (${conn.name} / ${effectiveModel})`, matchedTerm),
      _score: score + (isCurrent ? (tempDown ? 0.5 : 2.0) : 0.8),
    });
  }
}

function collectXSearch(candidates, scoreText, conn, isCurrent, effectiveModel, curXEval, xRec, inlineWebActive, searchSurface) {
  const { score, matchedTerm } = scoreText(`x_search twitter x grok ${conn.id} ${conn.name} 推文 原帖`, `${effectiveModel || ''} x.com posts`);
  if (score > 0) {
    const tempDown = curXEval?.mode === 'temporarily_unavailable';
    const verified = (curXEval?.status || xRec?.status) === 'supported';
    candidates.push({
      kind: 'capability',
      source: 'native_capability',
      id: `native:x_search:${conn.id}`,
      name: `x_search (${conn.name}${isCurrent ? ' · 当前模型' : ' · 其他账号'})`,
      runtime_shape: 'oneshot',
      status: tempDown ? 'temporarily_unavailable' : (verified ? 'verified' : 'unknown'),
      availability: curXEval?.availability || xRec?.availability || 'unknown',
      ...(curXEval?.cooldown_until ? { cooldown_until: curXEval.cooldown_until } : {}),
      current_model: isCurrent,
      ...(!isCurrent ? { separate_account: true } : {}),
      connection_id: conn.id,
      model: effectiveModel,
      invoke: isCurrent
        ? (tempDown
            ? `当前临时不可用（${curXEval.availability}，冷却至 ${curXEval.cooldown_until}），请直接派发支持 X 检索的工作引擎`
            : (searchSurface?.inline_native?.has_x ? '已随本轮聊天请求直接声明原生 X 搜索工具' : 'summon_web_search({ query: "...", source: "x" })'))
        : (inlineWebActive
            ? '其他账号不代表当前模型能力；当前已随请求声明本模型原生 web_search（省略自定义 web_search），如需 X 检索请优先直接派发对应工作引擎'
            : `summon_web_search({ query: "...", source: "x", connection: "${conn.id}" })（需用户授权该账号）`),
      evidence: excerptFor(`${conn.id} (${conn.name} / ${effectiveModel})`, matchedTerm),
      _score: score + (isCurrent ? (tempDown ? 0.5 : 2.2) : 1.0),
    });
  }
}

function collectNativeSearch(platform, context, catalog, scoreText, candidates) {
  // 2. Native hosted capabilities (web_search / x_search) from the unified search surface
  const purpose = context?.session ? 'pi_session' : 'conversation';
  const resolvedBound = boundModel(platform, context, purpose);
  const searchSurface = (() => {
    try {
      return resolveSearchSurface(platform, {
        connectionId: resolvedBound?.connection_id || null,
        modelId: resolvedBound?.model_id || null,
        thinkingLevel: resolvedBound?.thinking_level ?? null,
        purpose,
        catalog,
      });
    } catch { return null; }
  })();
  const activeConnId = searchSurface?.current_model?.connection_id
    || resolvedBound?.connection_id
    || catalog?.roleRouting?.[purpose]?.connection_id
    || catalog?.roleRouting?.conversation?.connection_id
    || catalog?.activeId
    || null;
  const activeModelId = searchSurface?.current_model?.model_id || resolvedBound?.model_id || null;
  const inlineWebActive = Boolean(searchSurface?.inline_native?.has_web);
  const profileConns = platform.capabilityProfile?.refreshConnections?.({ write: false })?.connections || {};
  const webDisable = new Set(catalog?.searchRouting?.web_search?.disable || []);
  const xDisable = new Set(catalog?.searchRouting?.x_search?.disable || []);
  for (const conn of (catalog?.connections || [])) {
    if (!platform.models?.isConfigured?.(conn)) continue;
    const cp = profileConns[conn.id];
    const isCurrent = conn.id === activeConnId;
    const effectiveModel = (isCurrent && activeModelId) ? activeModelId : conn.model;
    const webRec = cp?.model_tools?.[effectiveModel]?.web_search || cp?.native_tools?.web_search;
    const xRec = cp?.model_tools?.[effectiveModel]?.x_search || cp?.native_tools?.x_search;
    const webVerified = isVerifiedNativeToolRecord(webRec);
    const xVerified = isVerifiedNativeToolRecord(xRec);
    const curWebEval = isCurrent ? searchSurface?.current_model?.web_search : null;
    const curXEval = isCurrent ? searchSurface?.current_model?.x_search : null;
    const webOk = curWebEval
      ? (curWebEval.usable || curWebEval.mode === 'temporarily_unavailable')
      : (!webDisable.has(conn.id) && supportsSearchSource(conn, 'web', effectiveModel, { verifiedSupported: webVerified }) && webRec?.status !== 'unsupported');
    const xOk = curXEval
      ? (curXEval.usable || curXEval.mode === 'temporarily_unavailable')
      : (!xDisable.has(conn.id) && supportsSearchSource(conn, 'x', effectiveModel, { verifiedSupported: xVerified }) && xRec?.status !== 'unsupported');
    if (webOk) collectWebSearch(candidates, scoreText, conn, isCurrent, effectiveModel, curWebEval, webRec, inlineWebActive);
    if (xOk) collectXSearch(candidates, scoreText, conn, isCurrent, effectiveModel, curXEval, xRec, inlineWebActive, searchSurface);
  }
  if (searchSurface?.basic_fallback?.eligible) {
    const { score } = scoreText('web_search basic fallback search internet 联网 搜索 兜底', 'public web parallel');
    if (score > 0) {
      candidates.push({
        kind: 'capability',
        source: 'basic_fallback',
        id: 'fallback:web_search:basic',
        name: '基础公开网页搜索兜底（Parallel 免 Key）',
        runtime_shape: 'oneshot',
        status: 'available',
        invoke: 'summon_web_search({ query: "...", source: "web" })',
        evidence: searchSurface.basic_fallback.note,
        _score: score + 0.4,
      });
    }
  }
}

function collectSkills(platform, scoreText, candidates) {
  // 3. Platform Skills (searching full SKILL.md body!)
  const lookupBot = id => platform.store.get(botRecords, id);
  for (const sk of (platform.capabilities?.list?.({ lookupBot, includeBody: true }) || [])) {
    if (sk.enabled === false) continue;
    const primary = `${sk.id} ${sk.name} ${sk.description || ''}`;
    const secondary = sk._body || '';
    const { score, matchedTerm } = scoreText(primary, secondary);
    if (score > 0) {
      candidates.push({
        kind: 'capability',
        source: 'platform_skill',
        id: sk.id,
        name: sk.name,
        runtime_shape: 'oneshot',
        status: 'ready',
        invoke: `summon_read({ ref: { kind: "capability", id: "${sk.id}" }, path: "SKILL.md" })`,
        evidence: excerptFor(`${sk.description || ''} ${secondary}`, matchedTerm),
        _score: score + 1.0,
      });
    }
  }
}

function collectTools(platform, profile, scoreText, candidates) {
  // 4. Remembered Host CLIs
  const knownTools = platform.capabilityProfile?.knownHostTools?.() || {};
  for (const [name, desc] of Object.entries(knownTools)) {
    const isMissing = String(desc).startsWith('missing');
    const { score, matchedTerm } = scoreText(`${name} cli tool`, String(desc));
    if (score > 0) {
      candidates.push({
        kind: 'capability',
        source: 'host_cli',
        id: `cli:${name}`,
        name,
        runtime_shape: 'oneshot',
        status: isMissing ? 'missing' : 'ready',
        invoke: isMissing ? '本机未安装，需先安装或寻找替代方案' : `summon_open_session({ engine: "exec", input: "${name} ..." })`,
        evidence: excerptFor(`${name}: ${desc}`, matchedTerm),
        _score: score + (isMissing ? -1 : 1.2),
      });
    }
  }

  // 5. Discovered Local Tools (unregistered AI/dev/media entries)
  for (const disc of (profile.discovered_tools || [])) {
    const primary = `${disc.id} ${disc.name} ${disc.category || ''}`;
    const secondary = `${disc.path || ''} ${disc.note || ''}`;
    const { score, matchedTerm } = scoreText(primary, secondary);
    if (score > 0) {
      candidates.push({
        kind: 'capability',
        source: 'discovered_tool',
        id: `discovered:${disc.id}`,
        name: disc.name,
        runtime_shape: 'discovered',
        status: 'discovered',
        ...(disc.path ? { path: disc.path } : {}),
        invoke: disc.path ? `按需先只读验证用法：exec("${disc.path} --help")` : '按需确认安装路径与用法',
        evidence: excerptFor(`${disc.name} (${disc.category || 'tool'}): ${disc.path || ''} ${disc.note || ''}`, matchedTerm),
        _score: score + 0.5,
      });
    }
  }
}

function collectExperience(platform, context, scoreText, candidates) {
  // 6. Host Living Experience (collect ALL matching entries; never stop on first line)
  const expSnap = readHostExperience(platform.dataRoot);
  const expText = expSnap.content.trim();
  if (expText) {
    let expIdx = 0;
    for (const line of expText.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))) {
      expIdx++;
      const { score } = scoreText(line);
      if (score >= 2.5) {
        candidates.push({
          kind: 'capability',
          source: 'host_experience',
          id: `host-experience.md#${expIdx}`,
          name: '本机活经验',
          file_path: expSnap.file_path,
          runtime_shape: 'knowledge',
          status: 'active',
          invoke: 'summon_read({ ref: { kind: "user", id: "user" }, path: "host-experience.md" })',
          evidence: line,
          _score: score + 0.6,
        });
      }
    }
  }

  // 7. Current Room Project Playbook (collect ALL matching entries; never stop on first line)
  const currentRoomId = context?.conversation?.space?.kind === 'room'
    ? context.conversation.space.id
    : (context?.session?.origin_room?.id ?? null);
  if (currentRoomId) {
    const roomSnap = readRoomMemory(platform.dataRoot, currentRoomId);
    const roomPlaybook = roomSnap.content.trim();
    if (roomPlaybook) {
      const roomName = platform.store.get('rooms', currentRoomId)?.name || '当前群';
      let lineIdx = 0;
      for (const line of roomPlaybook.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))) {
        lineIdx++;
        const { score } = scoreText(line);
        if (score >= 2.0) {
          candidates.push({
            kind: 'capability',
            source: 'project_memory',
            id: `room-playbook#${lineIdx}`,
            name: `项目活规矩（${roomName}）`,
            file_path: roomSnap.file_path,
            runtime_shape: 'knowledge',
            status: 'active',
            invoke: 'summon_read({ ref: { kind: "room" }, path: "playbook.md" })',
            evidence: line,
            _score: score + 1.0,
          });
        }
      }
    }
  }
}

export function goalDrivenCapabilitySearch(platform, rawQuery, context = null) {
  const query = String(rawQuery || '').trim();
  const terms = extractRelevanceTerms(query);
  const rawTokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const allTerms = [...new Set([...rawTokens, ...terms])];
  if (!allTerms.length) return [];

  const scoreText = scoreFor(allTerms);
  const candidates = [];
  const profile = platform.capabilityProfile?.read?.() || {};
  const catalog = (() => { try { return platform.models?.catalog?.(); } catch { return null; } })();

  collectEngines(platform, profile, catalog, scoreText, candidates);
  collectNativeSearch(platform, context, catalog, scoreText, candidates);
  collectSkills(platform, scoreText, candidates);
  collectTools(platform, profile, scoreText, candidates);
  collectExperience(platform, context, scoreText, candidates);

  candidates.sort((a, b) => b._score - a._score || a.id.localeCompare(b.id));
  return candidates.map(({ _score, ...rest }) => rest);
}
