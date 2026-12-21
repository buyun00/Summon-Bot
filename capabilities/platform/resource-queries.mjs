import { basename, resolve } from 'node:path';
import { listBotMemoryItems, readBotFolderFile, validateBotRelPath } from '../bot-management/folders.mjs';
import { readHostExperience, readHostProfile, readRoomMemory } from '../memory/store.mjs';
import { extractRelevanceTerms } from '../knowledge/service.mjs';
import { botRecords, directoryEntry } from '../bot-management/service.mjs';
import { isVerifiedNativeToolRecord, resolveSearchSurface, supportsSearchSource } from '../services/web-search.mjs';
import { waitRecords } from './calls.mjs';
import { page, reject, sameRef } from './contract.mjs';
import { canFindTeam } from './resource-visibility.mjs';

function goalDrivenCapabilitySearch(platform, rawQuery, context = null) {
  const query = String(rawQuery || '').trim();
  const terms = extractRelevanceTerms(query);
  const rawTokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const allTerms = [...new Set([...rawTokens, ...terms])];
  if (!allTerms.length) return [];

  const scoreText = (primaryText, secondaryText = '') => {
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

  const excerptFor = (text, needle) => {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (!needle) return clean.slice(0, 140);
    const idx = clean.toLowerCase().indexOf(needle.toLowerCase());
    if (idx < 0) return clean.slice(0, 140);
    const start = Math.max(0, idx - 40);
    return (start > 0 ? '…' : '') + clean.slice(start, start + 140) + (start + 140 < clean.length ? '…' : '');
  };

  const candidates = [];
  const profile = platform.capabilityProfile?.read?.() || {};
  const catalog = (() => { try { return platform.models?.catalog?.(); } catch { return null; } })();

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
        invoke: `open_session({ engine: "${eng.id}", ... })`,
        evidence: excerptFor(`${eng.summary || ''} ${prof.best_for || ''} ${skillText ? `skills: ${skillText}` : ''} ${mcpText ? `mcp: ${mcpText}` : ''}`, matchedTerm),
        ...(prof.skills?.length ? { skills: prof.skills.slice(0, 6).map(s => s.name) } : {}),
        ...(prof.mcp_servers?.length ? { mcp_servers: prof.mcp_servers.slice(0, 6) } : {}),
        _score: score + availBoost,
      });
    }
  }

  // 2. Native hosted capabilities (web_search / x_search) from the unified search surface
  const purpose = context?.session ? 'pi_session' : 'conversation';
  const resolvedBound = (() => {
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
  })();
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
    if (webOk) {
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
                : (inlineWebActive ? '已随本轮聊天请求直接声明原生搜索工具' : 'web_search({ query: "...", source: "web" })'))
            : (inlineWebActive
                ? '其他账号不代表当前模型能力；当前已随请求声明本模型原生 web_search，若需其他渠道请优先派发工作引擎'
                : `web_search({ query: "...", source: "web", connection: "${conn.id}" })（需用户授权该账号）`),
          evidence: excerptFor(`${conn.id} (${conn.name} / ${effectiveModel})`, matchedTerm),
          _score: score + (isCurrent ? (tempDown ? 0.5 : 2.0) : 0.8),
        });
      }
    }
    if (xOk) {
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
                : (searchSurface?.inline_native?.has_x ? '已随本轮聊天请求直接声明原生 X 搜索工具' : 'web_search({ query: "...", source: "x" })'))
            : (inlineWebActive
                ? '其他账号不代表当前模型能力；当前已随请求声明本模型原生 web_search（省略自定义 web_search），如需 X 检索请优先直接派发对应工作引擎'
                : `web_search({ query: "...", source: "x", connection: "${conn.id}" })（需用户授权该账号）`),
          evidence: excerptFor(`${conn.id} (${conn.name} / ${effectiveModel})`, matchedTerm),
          _score: score + (isCurrent ? (tempDown ? 0.5 : 2.2) : 1.0),
        });
      }
    }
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
        invoke: 'web_search({ query: "...", source: "web" })',
        evidence: searchSurface.basic_fallback.note,
        _score: score + 0.4,
      });
    }
  }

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
        invoke: `read({ ref: { kind: "capability", id: "${sk.id}" }, path: "SKILL.md" })`,
        evidence: excerptFor(`${sk.description || ''} ${secondary}`, matchedTerm),
        _score: score + 1.0,
      });
    }
  }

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
        invoke: isMissing ? '本机未安装，需先安装或寻找替代方案' : `open_session({ engine: "exec", input: "${name} ..." })`,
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
          invoke: 'read({ ref: { kind: "user", id: "user" }, path: "host-experience.md" })',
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
            invoke: 'read({ ref: { kind: "room" }, path: "playbook.md" })',
            evidence: line,
            _score: score + 1.0,
          });
        }
      }
    }
  }

  candidates.sort((a, b) => b._score - a._score || a.id.localeCompare(b.id));
  return candidates.map(({ _score, ...rest }) => rest);
}

function sessionReceiptPreview(platform, session, context) {
  if (!session?.latest_call_id) return '';
  const call = platform.store.get('platform-calls', session.latest_call_id);
  if (!call) return '';
  const texts = [];
  if (call.result_ref?.kind === 'event') {
    const event = platform.store.get('platform-events', call.result_ref.id);
    if (event && platform.visibility.canReadEvent(event, context)) {
      const out = event.result?.output;
      if (typeof out === 'string') texts.push(out);
      else if (out && typeof out === 'object') {
        if (typeof out.text === 'string') texts.push(out.text);
        if (typeof out.stdout === 'string') texts.push(out.stdout);
        if (typeof out.stderr === 'string') texts.push(out.stderr);
      }
      if (typeof event.result?.error === 'string') texts.push(event.result.error);
    }
  }
  const callOut = call.result?.output;
  if (typeof callOut === 'string') texts.push(callOut);
  else if (callOut && typeof callOut === 'object') {
    if (typeof callOut.text === 'string') texts.push(callOut.text);
    if (typeof callOut.stdout === 'string') texts.push(callOut.stdout);
  }
  return texts.join('\n');
}

function searchableTexts(platform, kind, item, context) {
  switch (kind) {
    case 'event': {
      const out = item.result?.output;
      return [
        item.id, item.roomId, item.room_name, item.senderId, item.senderName,
        item.content, item.text, item.type, item.call_id, item.work_summary,
        ...(Array.isArray(item.attachments) ? item.attachments.map(att => att?.name) : []),
        typeof out === 'string' ? out : null,
        out?.text, out?.stdout, out?.stderr, item.result?.error,
      ];
    }
    case 'session':
      return [
        item.id, item.engine, item.work_summary, item.status,
        item.origin_room?.id, item.origin_room_name, item.last_error?.message,
        sessionReceiptPreview(platform, item, context),
      ];
    case 'conversation':
      return [item.id, item.room_name, item.space?.id, item.status];
    case 'room':
      return [item.id, item.name, item.lastMessage?.content];
    case 'call':
      return [item.id, item.tool, item.status, item.target?.id];
    case 'capability':
      return [
        item.id, item.name, item.description, item.owner_bot, item.owner_name, item.room_id,
        ...(Array.isArray(item.env_slots) ? item.env_slots : []),
      ];
    case 'knowledge':
      return [item.id, item.path, item.title, item.summary, item._text];
    case 'vault':
      return [item.id, item.name, item.category, item.note, ...(item.fields || []).flatMap(f => [f.key, f.label, f.env_name, f.placeholder])];
    case 'tension':
      return [item.id, item.domain, item.subject, item.summary, item.deliverable, item.status, item.room_id, item.delivery_owner, item.owner_hint];
    case 'idea':
      return [item.id, item.domain, item.subject, item.title, item.summary, item.suggested_action, item.status, item.room_id];
    default:
      return [item.id, item.name, item.path, item.content, item.text, item.public_duty, item.role_id, item.summary, item.work_summary];
  }
}

function compactId(value) {
  return typeof value === 'string' && value.length >= 24 && /^[0-9a-f-]{24,}$/i.test(value) ? value.slice(0, 8) : value;
}

function resolveRecordCursor(store, kind, orderColumn, cursor, accept) {
  const exact = store.db.prepare(`SELECT rowid AS pos,${orderColumn} AS stamp,data FROM records WHERE kind=? AND id=?`).get(kind, cursor);
  if (exact) {
    const mapped = accept(JSON.parse(exact.data));
    if (mapped !== null && mapped !== undefined) return { stamp: exact.stamp, pos: exact.pos };
    reject('cursor_expired', 'The cursor is no longer readable', 409);
  }
  if (/^[0-9a-f]{8}$/i.test(cursor)) {
    const prefix = cursor.toLowerCase();
    const candidates = store.db.prepare(`SELECT rowid AS pos,${orderColumn} AS stamp,data FROM records
      WHERE kind=? AND id>=? AND id<=?`).all(kind, prefix, prefix + '\uffff');
    for (const row of candidates) {
      const record = JSON.parse(row.data);
      if (compactId(record.id) !== cursor) continue;
      const mapped = accept(record);
      if (mapped !== null && mapped !== undefined) return { stamp: row.stamp, pos: row.pos };
    }
  }
  reject('cursor_expired', 'The cursor is no longer readable', 409);
}

function scanBoundedRecords(store, kind, { orderColumn = 'created_at', direction = 'DESC', startAfter = null, targetCount = 25, batchSize = 80 } = {}, accept) {
  const results = [];
  const comparator = direction === 'DESC' ? '<' : '>';
  const stmtFirst = store.db.prepare(`SELECT rowid AS pos,${orderColumn} AS stamp,data FROM records WHERE kind=? ORDER BY ${orderColumn} ${direction},rowid ${direction} LIMIT ?`);
  const stmtNext = store.db.prepare(`SELECT rowid AS pos,${orderColumn} AS stamp,data FROM records WHERE kind=? AND (${orderColumn},rowid) ${comparator} (?,?) ORDER BY ${orderColumn} ${direction},rowid ${direction} LIMIT ?`);
  let cursorStamp = startAfter?.stamp ?? null;
  let cursorPos = startAfter?.pos ?? null;
  while (results.length < targetCount) {
    const rows = cursorStamp === null
      ? stmtFirst.all(kind, batchSize)
      : stmtNext.all(kind, cursorStamp, cursorPos, batchSize);
    if (!rows.length) break;
    for (const row of rows) {
      const record = JSON.parse(row.data);
      const mapped = accept(record);
      if (mapped !== null && mapped !== undefined) {
        results.push(mapped);
        if (results.length >= targetCount) break;
      }
    }
    if (rows.length < batchSize) break;
    const last = rows.at(-1);
    cursorStamp = last.stamp;
    cursorPos = last.pos;
  }
  return results;
}

export async function find(platform, { kind, scope, query, cursor }, context) {
  const { actor } = context;
  if (scope && !platform.visibility.canReadReference(scope, context)) reject('scope_unavailable', 'Search scope is unavailable', 404);
  const pageLimit = kind === 'session' ? 15 : ['call', 'event', 'wait', 'wakeup'].includes(kind) ? 20 : 50;
  const hasQuery = Boolean(query?.trim());
  const fastFirstPage = !hasQuery && !cursor;
  let cursorConsumed = false;
  let items;
  switch (kind) {
    case 'engine': {
      items = platform.engines.list({ fresh: actor.kind === 'user' });
      break;
    }
    case 'capability': {
      if (hasQuery) {
        const unified = goalDrivenCapabilitySearch(platform, query, context);
        const pagedCaps = page(unified, cursor, pageLimit);
        return {
          ...pagedCaps,
          total: unified.length,
          ...(unified.length ? {} : { hint: '当前本机能力、活经验与本项目活规矩中未命中该目标；可按需用 exec 只读探测本机 PATH/环境，或告知用户具体缺失环节。' }),
        };
      }
      items = platform.capabilities.list({ lookupBot: id => platform.store.get(botRecords, id) });
      break;
    }
    case 'knowledge': {
      items = platform.knowledge.list({ includeSnippet: Boolean(query?.trim()) });
      break;
    }
    case 'vault': {
      items = platform.secrets?.listVaultCatalog?.().items || [];
      break;
    }
    case 'bot': {
      const team = canFindTeam(context);
      const members = scope?.kind === 'room' ? new Set(platform.audience.roomMembers(scope.id)) : null;
      items = platform.manager.list().filter(bot => (!scope || members?.has(bot.id)) &&
        (team ? !bot.archivedAt : platform.visibleBot(bot, context)))
        .map(bot => team ? directoryEntry(bot) : platform.manager.view(bot, actor, { details: !context.session }));
      break;
    }
    case 'room': items = platform.room.readableRooms(actor.id, { includeCrossRoomGroups: actor.kind === 'bot' })
      .map(room => ({ ...room, kind: 'room' })); break;
    case 'event': {
      const allowCross = actor.kind === 'bot';
      const accessibleRooms = platform.room.readableRooms(actor.id, { includeCrossRoomGroups: allowCross })
        .filter(room => !scope || sameRef(scope, room.ref));
      const formatEvent = event => {
        const originRoomId = event.origin_room?.id || (event.space?.kind === 'room' ? event.space.id : null);
        const roomName = originRoomId ? platform.store.get('rooms', originRoomId)?.name : null;
        const sess = event.target?.kind === 'session' ? platform.executions.record(event.target) : null;
        return {
          ...event,
          ...(roomName ? { room_name: roomName } : {}),
          ...(sess?.work_summary ? { work_summary: sess.work_summary } : {}),
        };
      };
      const messages = accessibleRooms.flatMap(room =>
        (fastFirstPage
          ? platform.room.recentMessages(room.id, actor.id, 25, { allowCrossRoomGroup: allowCross })
          : platform.room.messages(room.id, actor.id, { allowCrossRoomGroup: allowCross })
        ).map(msg => ({
          ...msg,
          room_name: room.name,
          senderName: msg.senderName || platform.actorLabel(msg.senderId),
        })),
      );
      const platformEvents = fastFirstPage
        ? scanBoundedRecords(platform.store, 'platform-events', { orderColumn: 'created_at', direction: 'DESC', targetCount: 25 }, event =>
            platform.visibility.canReadEvent(event, context) && (!scope || sameRef(event.space || event.target, scope)) ? formatEvent(event) : null)
        : platform.store.list('platform-events')
          .filter(event => platform.visibility.canReadEvent(event, context) && (!scope || sameRef(event.space || event.target, scope)))
          .map(formatEvent);
      items = [...messages, ...platformEvents].sort((left, right) => {
        const lt = Date.parse(left.createdAt || left.time || 0) || 0;
        const rt = Date.parse(right.createdAt || right.time || 0) || 0;
        if (rt !== lt) return rt - lt;
        const seqDiff = (right.sequence ?? 0) - (left.sequence ?? 0);
        if (seqDiff !== 0) return seqDiff;
        return String(right.id || '').localeCompare(String(left.id || ''));
      });
      break;
    }
    case 'file':
      if (scope?.kind === 'workspace') return platform.projects.entries({ ref: scope, query, cursor }, context);
      items = platform.files.list(context, scope);
      break;
    case 'session': case 'conversation':
      if (kind === 'session') {
        const acceptSession = record => {
          const matchesScope = !scope || sameRef(record.space, scope) || sameRef(record.source_space, scope) ||
            sameRef(record.origin_room, scope) || scope.kind === 'bot' && record.bot_id === scope.id;
          if (!matchesScope || !platform.executions.canRead({ kind: 'session', id: record.id }, record, context)) return null;
          return platform.executions.baseView({ kind: 'session', id: record.id }, record, context);
        };
        if (!hasQuery) {
          const startAfter = cursor ? resolveRecordCursor(platform.store, 'platform-sessions', 'updated_at', cursor, acceptSession) : null;
          items = scanBoundedRecords(platform.store, 'platform-sessions', { orderColumn: 'updated_at', direction: 'DESC', startAfter, targetCount: pageLimit + 1 }, acceptSession);
          cursorConsumed = true;
        } else {
          items = platform.store.db.prepare(`SELECT data FROM records WHERE kind='platform-sessions' ORDER BY updated_at DESC,rowid DESC`).all()
            .map(row => acceptSession(JSON.parse(row.data))).filter(Boolean);
        }
      } else {
        items = platform.executions.list(context, scope).filter(item => item.kind === kind);
      }
      break;
    case 'workspace': {
      const origin = platform.projects.projectRoom(context);
      if (scope?.kind === 'room') {
        const room = (actor.kind === 'user' || sameRef(origin, scope) || platform.canReadSpace(actor, scope, context))
          ? platform.store.get('rooms', scope.id)
          : null;
        if (room) {
          const { roomWorkspace, attachedWorkspaces } = platform.projects.roomWorkspaces(room);
          items = [
            ...(roomWorkspace ? [{ id: roomWorkspace.id, name: roomWorkspace.name, path: roomWorkspace.path, write: true, role: 'room_default', room_workspace: true, room_id: room.id, kind: 'workspace' }] : []),
            ...attachedWorkspaces.map(({ id, name, path, write }) => ({ id, name, path, write, role: 'attached', kind: 'workspace' })),
          ];
        } else {
          items = [];
        }
      } else {
        items = platform.projects.records().filter(item =>
          platform.projects.available(item.id, actor, context))
          .map(({ id, name, path, write, revision }) => ({ id, name, path, write, revision, kind: 'workspace' }));
      }
      break;
    }
    case 'wakeup': items = platform.deliveries.list(context, scope); break;
    case 'call': {
      const acceptCall = call => {
        if (!platform.calls.canRead(actor, call, context)) return null;
        if (scope && !sameRef(call.target, scope) && !(scope.kind === 'conversation' && call.origin?.conversation_id === scope.id)) return null;
        return platform.calls.view(call, context);
      };
      if (!hasQuery) {
        const startAfter = cursor ? resolveRecordCursor(platform.store, 'platform-calls', 'updated_at', cursor, acceptCall) : null;
        items = scanBoundedRecords(platform.store, 'platform-calls', { orderColumn: 'updated_at', direction: 'DESC', startAfter, targetCount: pageLimit + 1 }, acceptCall);
        cursorConsumed = true;
      } else {
        items = platform.store.db.prepare(`SELECT data FROM records WHERE kind='platform-calls' ORDER BY updated_at DESC,rowid DESC`).all()
          .map(row => acceptCall(JSON.parse(row.data))).filter(Boolean);
      }
      break;
    }
    case 'wait': {
      const acceptWait = item => {
        if (actor.kind !== 'user' && actor.id !== item.bot_id) return null;
        if (context.session && item.session_id !== context.session.id) return null;
        if (scope && !(scope.kind === 'call' && item.call_id === scope.id || scope.kind === 'conversation' && item.conversation_id === scope.id)) return null;
        return { ...item, kind: 'wait' };
      };
      if (!hasQuery) {
        const startAfter = cursor ? resolveRecordCursor(platform.store, waitRecords, 'created_at', cursor, acceptWait) : null;
        items = scanBoundedRecords(platform.store, waitRecords, { orderColumn: 'created_at', direction: 'ASC', startAfter, targetCount: pageLimit + 1 }, acceptWait);
        cursorConsumed = true;
      } else {
        items = platform.store.list(waitRecords).map(acceptWait).filter(Boolean);
      }
      break;
    }
    case 'tension':
      items = platform.field ? platform.field.listTensions({
        actor,
        platform: platform.audience,
        room_id: scope?.kind === 'room' ? scope.id : null,
      }) : [];
      break;
    case 'idea':
      items = platform.field ? platform.field.listIdeas({
        actor,
        platform: platform.audience,
        room_id: scope?.kind === 'room' ? scope.id : null,
      }) : [];
      break;
    default: items = [];
  }
  if (items?.items) items = items.items;
  const tokens = (query?.trim().toLowerCase() || '').split(/\s+/).filter(Boolean);
  const filtered = (tokens.length ? items.filter(item => {
    const haystack = searchableTexts(platform, kind, item, context)
      .filter(value => typeof value === 'string' && value.length > 0)
      .join('\n')
      .toLowerCase();
    return tokens.every(token => haystack.includes(token));
  }) : items).map(item => {
    if (item && typeof item === 'object' && '_text' in item) {
      const { _text, ...cleanItem } = item;
      return cleanItem;
    }
    return item;
  });
  const compactRef = ref => (ref && typeof ref === 'object' && typeof ref.id === 'string'
    ? { kind: ref.kind, id: compactId(ref.id) }
    : ref);
  const clipText = (value, max = 180) => {
    if (typeof value !== 'string') return '';
    const clean = value.replace(/\s+/g, ' ').trim();
    return clean.length > max ? `${clean.slice(0, max)}…` : clean;
  };
  const summarizeCallResult = res => {
    if (!res || typeof res !== 'object') return null;
    const err = res.error?.message || (typeof res.error === 'string' ? res.error : null) || res.output?.stderr;
    if (err) return clipText(String(err), 160);
    const out = res.output?.stdout || (typeof res.output === 'string' ? res.output : null) || res.detail || res.message || res.guidance;
    if (out) return clipText(String(out), 160);
    if (res.status) return String(res.status);
    return null;
  };
  let projected = filtered;
  if (kind === 'session') {
    projected = filtered.map(item => ({
      kind: 'session',
      id: compactId(item.id),
      engine: item.engine,
      status: item.status,
      owner_bot_id: item.bot_id ?? item.execution_actor?.id ?? null,
      ...(item.task_id ? { task_id: compactId(item.task_id) } : {}),
      ...(item.origin_room ? { origin_room: item.origin_room } : {}),
      ...(item.origin_room_name ? { origin_room_name: item.origin_room_name } : {}),
      ...(item.work_summary ? { work_summary: item.work_summary } : {}),
      ...(item.live_progress ? { live_progress: clipText(item.live_progress, 120) } : {}),
      ...(item.waiting_reason ? { waiting_reason: clipText(item.waiting_reason, 120) } : {}),
      ...(item.last_error ? { last_error: clipText(item.last_error, 140) } : {}),
      ...(item.pending_requests?.length ? { pending_requests: item.pending_requests } : {}),
      can_steer: Boolean(item.can_steer),
      ...(item.steer_mode ? { steer_mode: item.steer_mode } : {}),
      can_continue: Boolean(item.can_continue),
      can_stop: Boolean(item.can_stop),
      ...(item.created_at ? { created_at: item.created_at } : {}),
      ...(item.updated_at ? { updated_at: item.updated_at } : {}),
    }));
  } else if (kind === 'call') {
    projected = filtered.map(item => {
      const summary = summarizeCallResult(item.result);
      return {
        kind: 'call',
        id: compactId(item.id),
        tool: item.tool,
        status: item.status,
        submitted_by: item.submitted_by?.id === 'user' ? 'user' : platform.actorLabel(item.submitted_by?.id),
        ...(item.target ? { target: compactRef(item.target) } : {}),
        ...(summary ? { summary } : {}),
        ...(item.result?.exit_code !== undefined ? { exit_code: item.result.exit_code } : {}),
        ...(item.result?.executed === false ? { executed: false } : {}),
        ...(item.result_ref ? { result_ref: compactRef(item.result_ref) } : {}),
        result_access: item.result_access,
      };
    });
  } else if (kind === 'event') {
    projected = filtered.map(item => {
      const isMsg = !item.type || item.type === 'message';
      const text = clipText(item.content ?? item.text ?? '', 220);
      const details = clipText(item.details ?? '', 180);
      return {
        kind: 'event',
        id: Number.isSafeInteger(item.sequence) && isMsg ? `#${item.sequence}` : compactId(item.id),
        ...(Number.isSafeInteger(item.sequence) ? { sequence: item.sequence } : {}),
        type: item.type || 'message',
        ...(item.room_name ? { room_name: item.room_name } : {}),
        ...(item.senderName ? { sender: item.senderName } : item.author?.id ? { sender: platform.actorLabel(item.author.id) } : {}),
        ...(text ? { text } : {}),
        ...(details ? { details } : {}),
        ...(item.work_summary ? { work_summary: item.work_summary } : {}),
        ...(item.taskId || item.task_id ? { task_id: compactId(item.taskId || item.task_id) } : {}),
        ...(item.target ? { target: compactRef(item.target) } : {}),
        ...(item.status ? { status: item.status } : {}),
        time: item.createdAt || item.time || null,
      };
    });
  } else if (kind === 'wait') {
    projected = filtered.map(item => ({
      kind: 'wait',
      id: compactId(item.id),
      call_id: compactId(item.call_id),
      status: item.status,
      ...(item.target ? { target: compactRef(item.target) } : {}),
      ...(item.updated_at || item.created_at ? { time: item.updated_at || item.created_at } : {}),
    }));
  }
  const paged = page(projected, cursorConsumed ? null : cursor, pageLimit);
  // Cap find() response size (~24KB) so no list query can blow up main-chat context.
  if (['call', 'event', 'session', 'wait', 'wakeup'].includes(kind) && Array.isArray(paged.items) && paged.items.length > 1) {
    const MAX_FIND_BYTES = 24_000;
    const kept = [];
    let usedBytes = 0;
    for (const item of paged.items) {
      const size = JSON.stringify(item).length + 2;
      if (kept.length > 0 && usedBytes + size > MAX_FIND_BYTES) break;
      kept.push(item);
      usedBytes += size;
    }
    if (kept.length < paged.items.length) {
      return {
        items: kept,
        next_cursor: kept.at(-1).id,
        hint: '列表已按摘要与体积分页；如需查看单条完整结果，请调 read({ref:{kind,id}}) 读取。',
      };
    }
  }
  return paged;
}

export async function read(platform, args, context) {
  const { ref } = args;
  if (ref.kind === 'wait') {
    const wait = platform.store.get(waitRecords, ref.id);
    if (!wait || context.actor.kind !== 'user' && wait.bot_id !== context.actor.id ||
        context.session && wait.session_id !== context.session.id) {
      reject('wait_not_found', 'Wait is unavailable', 404);
    }
    return { ...wait, kind: 'wait' };
  }
  if (ref.kind === 'user' && ref.id === 'user') {
    const cleanUserPath = String(args.path || '').trim();
    if (cleanUserPath === 'host-profile.md') {
      return { ref, kind: 'host_profile', path: 'host-profile.md', ...readHostProfile(platform.dataRoot) };
    }
    if (cleanUserPath === 'host-experience.md') {
      return { ref, kind: 'host_experience', path: 'host-experience.md', ...readHostExperience(platform.dataRoot) };
    }
  }
  if (ref.kind === 'file' && !platform.visibility.canReadReference(ref, context) && platform.capabilities) {
    const candidateRaw = String(args.path || args.directory || ref.id || '').trim().replace(/\\/g, '/');
    const dataSkillsPrefix = `${resolve(platform.dataRoot).replace(/\\/g, '/').replace(/\/+$/, '')}/skills`;
    let skillRel = null;
    if (candidateRaw === 'skills' || candidateRaw.startsWith('skills/')) {
      skillRel = candidateRaw.slice('skills'.length).replace(/^\/+/, '');
    } else if (candidateRaw.toLowerCase() === dataSkillsPrefix.toLowerCase() || candidateRaw.toLowerCase().startsWith(`${dataSkillsPrefix.toLowerCase()}/`)) {
      skillRel = candidateRaw.slice(dataSkillsPrefix.length).replace(/^\/+/, '');
    }
    if (skillRel !== null) {
      const lookupBot = id => platform.store.get(botRecords, id);
      if (!skillRel) {
        return {
          ref: { kind: 'capability', id: 'skills' },
          kind: 'capability_list',
          items: platform.capabilities.list({ lookupBot }),
          hint: '平台技能请使用 find({kind:"capability"}) 或 read({ref:{kind:"capability",id:"<id>"},path:"SKILL.md"}) 读取。',
        };
      }
      const [capId, ...rest] = skillRel.split('/').filter(Boolean);
      const relPath = rest.join('/');
      try {
        if (relPath) {
          return { ref: { kind: 'capability', id: capId }, ...platform.capabilities.readFile(capId, relPath) };
        }
        return platform.capabilities.get(capId, { lookupBot });
      } catch (err) {
        if (err?.status === 404) {
          const available = platform.capabilities.list().map(item => item.id);
          reject('capability_not_found', `未找到技能「${capId}」（可用技能：${available.join(', ') || '无'}；读取技能请用 read({ref:{kind:"capability",id:"<id>"}})）`, 404, { available_skills: available });
        }
        throw err;
      }
    }
  }
  if (!platform.visibility.canReadReference(ref, context)) reject('object_not_found', 'Object is unavailable', 404);
  switch (ref.kind) {
    case 'bot': {
      const bot = platform.manager.get(ref.id);
      const targetPath = args.path ?? args.directory;
      if (targetPath !== undefined) {
        const cleanTarget = validateBotRelPath(targetPath);
        if (!platform.manager.canConfigure(context.actor, bot) && (cleanTarget === '.local' || cleanTarget.startsWith('.local/'))) {
          reject('file_forbidden', 'Cannot read another Bot’s private local files', 403);
        }
        return { ref, ...readBotFolderFile(platform.dataRoot, bot.id, cleanTarget, { allowDirectory: true }) };
      }
      if (!platform.visibleBot(bot, context)) return directoryEntry(bot);
      const view = platform.manager.view(bot, context.actor, { details: !context.session });
      const memory_items = !context.session ? listBotMemoryItems(platform.dataRoot, bot.id) : undefined;
      return memory_items !== undefined ? { ...view, memory_items } : view;
    }
    case 'engine': {
      if (args.path !== undefined) {
        return { ref, ...platform.engines.readFile(ref.id, args.path) };
      }
      return platform.engines.get(ref.id, { fresh: context.actor.kind === 'user' });
    }
    case 'capability': {
      if (args.path !== undefined) {
        return { ref, ...platform.capabilities.readFile(ref.id, args.path) };
      }
      return platform.capabilities.get(ref.id, { lookupBot: id => platform.store.get(botRecords, id) });
    }
    case 'knowledge': {
      const targetPath = String(args.path || (ref.id !== 'shared' ? ref.id : '')).trim();
      if (!targetPath) {
        return { ref, kind: 'knowledge', id: 'shared', dir: platform.knowledge.dir(), items: platform.knowledge.list() };
      }
      const doc = platform.knowledge.read(targetPath);
      platform.knowledge.recordAdoption(doc.path);
      if (context.actor.kind === 'bot' || args.cursor != null || args.limit != null) {
        const { content, ...meta } = doc;
        return platform.files.pageText({ ref, ...meta }, content, args.cursor, args.limit);
      }
      return { ref, ...doc };
    }
    case 'room': {
      const cleanRoomPath = String(args.path || '').trim().toLowerCase();
      if (cleanRoomPath === 'playbook.md' || cleanRoomPath === 'memory.md') {
        const room = platform.store.get('rooms', ref.id);
        const snap = readRoomMemory(platform.dataRoot, ref.id);
        return {
          kind: 'project_memory',
          room_name: room?.name || '',
          path: 'playbook.md',
          content: snap.content,
          entry_count: snap.entry_count,
          updated_at: snap.updated_at,
          size: snap.size,
        };
      }
      const roomReadArgs = context.actor.kind === 'bot' && args.limit === undefined ? { ...args, limit: 15 } : args;
      return platform.room.read(roomReadArgs, context.actor.id, { allowCrossRoomGroup: context.actor.kind === 'bot' });
    }
    case 'event': {
      const event = platform.store.get('platform-events', ref.id) ?? platform.calls.resolveReceiptEvent(ref.id);
      return event ?? platform.room.read(args, context.actor.id, { allowCrossRoomGroup: context.actor.kind === 'bot' });
    }
    case 'file': return platform.files.readObject(ref.id, context, args.cursor, args.limit, args.revision);
    case 'workspace_file': return read(platform, { ...args, ref: { kind: 'workspace', id: ref.workspace_id }, path: ref.path }, context);
    case 'session': case 'conversation': return platform.executions.read(ref, context, args);
    case 'call': return platform.calls.view(platform.calls.get(ref.id), context);
    case 'wakeup': return platform.deliveries.list(context).find(item => item.id === ref.id);
    case 'tension': {
      const t = platform.field?.getTension(ref.id);
      if (!t || !platform.field.canReadTension(t, context.actor, platform.audience)) reject('object_not_found', 'Tension is unavailable', 404);
      return platform.field.projectTension(t);
    }
    case 'idea': {
      const idea = platform.field?.getIdea(ref.id);
      if (!idea || !platform.field.canReadIdea(idea, context.actor, platform.audience)) reject('object_not_found', 'Idea is unavailable', 404);
      return { ...idea, kind: 'idea' };
    }
    case 'workspace': {
      if (args.directory !== undefined) return platform.projects.entries(args, context);
      if (args.path === undefined) {
        const record = platform.projects.records().find(item => item.id === ref.id);
        if (record) return record;
        const ws = platform.projects.workspace(ref, context);
        return { id: ws.path, kind: 'workspace', name: basename(ws.path) || ws.path, path: ws.path, write: ws.write };
      }
      const workspace = platform.projects.fileAccess(ref, context);
      try {
        return await platform.files.readWorkspace(args, workspace, platform.projects.protectedDirectories(), () => {}, context);
      } catch (error) {
        if (error.status !== 404) throw error;
        let listing;
        try { listing = await platform.projects.entries({ ref, limit: 12 }, context); }
        catch (failure) {
          if (![403, 404].includes(failure.status) && !['ENOENT', 'EACCES', 'EPERM'].includes(failure.code)) throw failure;
        }
        error.details = { ...error.details, missing_path: args.path, workspace_entries: listing, room_originals: platform.roomWork.readSources(context) };
        throw error;
      }
    }
    default: reject('object_not_found', 'Object is unavailable', 404);
  }
}
