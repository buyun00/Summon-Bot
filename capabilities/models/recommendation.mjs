import { connectionModel, connectionRuntime, grokProxyHeaders, modelChoices, modelPurposes, engineTiers,
  defaultEngineTiers, INTERNAL_MANAGED_PURPOSES, resolveSemanticThinkingLevel, resolveModelSemanticThinking,
  validateModelPurpose } from '../../bot/src/agent/connections.mjs';
import { pickBalancedChatModel } from './deep-resolver.mjs';
import { validThinkingLevel } from './routing.mjs';

const VISION_REQUIRED_PURPOSES = new Set(['conversation', 'pi_session']);

function suggestRoles(chatInventory, catalog) {
  const isVisionEligible = m => m?.vision !== 'unsupported';
  const pickChatModel = (conn, role) => {
    const allModels = conn.models || [];
    const models = VISION_REQUIRED_PURPOSES.has(role)
      ? (allModels.filter(isVisionEligible).length ? allModels.filter(isVisionEligible) : allModels)
      : allModels;
    const ids = models.map(m => m.id);
    const findRe = re => models.find(m => re.test(m.id));
    let chosen = null;
    if (role === 'fast_read') {
      chosen = findRe(/flash|mini|haiku|terra|fast/i) || models.find(m => m.id === conn.currentModel) || models[0];
    } else if (role === 'pi_session') {
      chosen = findRe(/reasoner|sol|opus|pro|sonnet|flash|terra/i) || models.find(m => m.id === conn.currentModel) || models[0];
    } else {
      chosen = pickBalancedChatModel(models, { requireVision: true, currentModel: conn.currentModel })
        || models.find(m => m.id === conn.currentModel)
        || models[0];
    }
    const modelId = chosen?.id || conn.currentModel || ids[0] || '';
    const rawConn = catalog.connections.find(c => c.id === conn.id);
    const thinking = INTERNAL_MANAGED_PURPOSES.has(role)
      ? (rawConn
        ? resolveModelSemanticThinking(rawConn, modelId, role, { workStyle: catalog.workStyle })
        : resolveSemanticThinkingLevel(chosen?.thinkingLevels, 'lowest'))
      : null;
    return { connection_id: conn.id, model: modelId, thinking_level: thinking };
  };
  const visionConns = chatInventory.filter(c => c.vision !== 'unsupported' || (c.models || []).some(isVisionEligible));
  const activeConn = visionConns.find(c => c.id === catalog.activeId) || visionConns[0] || chatInventory.find(c => c.id === catalog.activeId) || chatInventory[0] || null;
  const fastConn = chatInventory.find(c => c.provider === 'deepseek' || c.provider === 'opencode-go' || c.models?.some(m => /flash|mini|haiku/i.test(m.id))) || activeConn;
  const roleRouting = {};
  if (activeConn) {
    roleRouting.fast_read = pickChatModel(fastConn || activeConn, 'fast_read');
    roleRouting.task_observer = null;
    roleRouting.conversation = pickChatModel(activeConn, 'conversation');
    roleRouting.pi_session = pickChatModel(activeConn, 'pi_session');
  }
  return roleRouting;
}

function suggestEngineTiers(eng) {
  const models = eng.models || [];
  const findRe = re => models.find(m => re.test(m.id));
  const effortOf = (m, fallback) => {
    const match = m?.id?.match(/-(low|medium|high|xhigh|max)$/i);
    if (match) return match[1].toLowerCase();
    if (m?.efforts?.includes(fallback)) return fallback;
    return m?.efforts?.[0] || fallback || null;
  };
  const preset = defaultEngineTiers(eng.id);
  let std = null, deep = null, fast = null;
  if (eng.id === 'agy') {
    std = findRe(/^gemini-4-hydrogen$/i) || findRe(/hydrogen|neon|sonnet/i) || models[0];
    deep = findRe(/^gemini-4-neon$/i) || findRe(/neon|opus/i) || std;
    fast = findRe(/^gemini-3\.8-flash$/i) || findRe(/flash/i) || std;
  } else if (eng.id === 'codex') {
    std = findRe(/gpt-6\.2-sol|sol/i) || findRe(/terra/i);
    deep = findRe(/gpt-6\.2-astra|astra/i) || std;
    fast = findRe(/terra|mini/i);
  } else if (eng.id === 'claude-code') {
    std = findRe(/sonnet/i);
    deep = findRe(/opus/i);
    fast = findRe(/haiku/i);
  } else if (eng.id === 'opencode') {
    std = findRe(/deepseek-v4\.1-flash/i) || findRe(/flash|sonnet|k3|qwen/i) || models[0];
    deep = findRe(/deepseek-v4-pro/i) || findRe(/pro|max|opus|k3/i) || std;
    fast = findRe(/deepseek-v4\.1-flash/i) || findRe(/flash|mini|haiku/i) || std;
  } else {
    std = findRe(/high|medium|sonnet|sol|grok-4/i) || models[0];
    deep = findRe(/xhigh|max|opus|astra|pro/i);
    fast = findRe(/flash|mini|haiku|fast|low/i);
  }
  const tiers = {};
  if (std?.id || preset.standard?.model) {
    tiers.standard = {
      model: std?.id || preset.standard.model,
      effort: effortOf(std, preset.standard?.effort || 'high'),
      when: preset.standard?.when || '常规现场摸底、排障、脚本与中等修改（默认）',
    };
  }
  if (deep?.id || preset.deep?.model) {
    tiers.deep = {
      model: deep?.id || preset.deep.model,
      effort: effortOf(deep, preset.deep?.effort || 'xhigh'),
      when: preset.deep?.when || '复杂多文件开发、深度架构设计与疑难根因攻关',
    };
  }
  if (fast?.id || preset.fast?.model) {
    tiers.fast = {
      model: fast?.id || preset.fast.model,
      effort: effortOf(fast, preset.fast?.effort || 'low'),
      when: preset.fast?.when || '极速轻量采样、小脚本或简单文件整理',
    };
  }
  return tiers;
}

function heuristicRecommend(chatInventory, engineInventory, catalog) {
  const roleRouting = suggestRoles(chatInventory, catalog);
  const engineRouting = {};
  for (const eng of engineInventory) {
    const tiers = suggestEngineTiers(eng);
    if (Object.keys(tiers).length) engineRouting[eng.id] = tiers;
  }
  return {
    roleRouting,
    engineRouting,
    rationale: '已根据当前已接入聊天模型与已启用工作引擎的实时目录完成分档匹配：快读与监督由系统托管最低思考档，主对话与独立 Pi 自动跟随当前工作风格语义映射，工作引擎常规档兼顾速度与质量、深度档专攻复杂工程。',
  };
}

async function chatInventoryFor(conn, catalog, choices, vision) {
  let models = [];
  try {
    const discovered = await Promise.race([
      choices(conn.id, conn.kind === 'api'),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000)),
    ]);
    models = discovered?.models || [];
  } catch {
    models = modelChoices(conn.kind, conn.provider);
  }
  if (!models.some(m => m.id === conn.model)) {
    models = [{ id: conn.model, name: conn.model }, ...models];
  }
  return {
    id: conn.id,
    name: conn.name,
    kind: conn.kind,
    provider: conn.provider,
    active: conn.id === catalog.activeId,
    currentModel: conn.model,
    thinkingLevel: conn.thinkingLevel ?? null,
    vision: vision.status(conn, conn.model)?.status || 'unprobed',
    models: models.slice(0, 30).map(m => {
      const mv = vision.status(conn, m.id)?.status;
      return {
        id: m.id,
        name: m.name || m.id,
        ...(m.thinkingLevels?.length ? { thinkingLevels: m.thinkingLevels } : {}),
        ...(mv ? { vision: mv } : {}),
      };
    }),
  };
}

async function engineInventoryFor(engines, reason) {
  const enabledList = engines?.available?.({ fresh: reason === 'manual' }) || [];
  return Promise.all(enabledList.map(async eng => {
    let discovered = { source: 'preset', models: [] };
    try { discovered = await engines.discoverModels(eng.id, { fresh: reason === 'manual' }); } catch {}
    return { id: eng.id, name: eng.name, summary: eng.summary, source: discovered.source, models: discovered.models.slice(0, 40) };
  }));
}

const systemPrompt = [
  '你是 Summon Bot 的模型与工作引擎配置顾问。请根据用户当前**真实已接入的聊天连接**与**真实已启用的工作引擎**及其最新模型目录，为每个角色挑选最合理的模型与思考深度。',
  '硬规则：',
  '1. 只能从输入 JSON 提供的 connection_id 和 model id 中选择，严禁编造不存在的模型或连接。',
  '2. 聊天角色（roleRouting）：',
  '   - fast_read：高频快读路由，优先速度最快/成本最低的模型，thinking_level 交由系统托管最低档（设 null 即可）。',
  '   - task_observer：任务轻观察轨（可选，默认设为 null 以自动跟随 fast_read；仅当有更合适的高性价比轻量模型时可单独指定，思考档同样由系统托管）。',
  '   - conversation：群聊主脑，必须支持图片视觉输入（严禁选择 vision="unsupported" 的纯文本模型），优先平衡对话理解、工具调用与缓存命中率，优先尊重当前 active 连接，thinking_level 设 null 以自动跟随用户「工作风格」语义映射。',
  '   - pi_session：独立轻量 Pi 工作会话（轻量多步小任务、日志/状态/CI 核查、截图验图与资料整理），同样必须支持图片视觉输入（严禁选择 vision="unsupported" 的模型），thinking_level 设 null 以自动按工作风格与会话 tier（fast/standard）语义映射（上限 high，不自动推 max）。',
  '3. 工作引擎分档（engineRouting，按每个已启用引擎的 id 分别配置）：',
  '   - standard（必填，默认档）：用于日常现场摸底、排障、脚本与常规改代码——**绝不要把最慢的 xhigh/max 档设为 standard**，优先选速度与能力兼顾的中高档（例如 AGY 选 gemini-4-hydrogen + effort "high"）。',
  '   - deep（可选）：用于复杂多文件工程、架构设计与疑难根因死磕，选最强思考档（例如 AGY 选 gemini-4-neon + effort "xhigh"，Codex 选 gpt-6.2-astra + effort "xhigh"）。',
  '   - fast（可选）：用于极速轻量采样/简单文件整理，选最快的 flash/mini/haiku/low 档（例如 AGY 选 gemini-3.8-flash + effort "low"）。',
  '   - 每个档位给一句 8–28 字简洁中文 when 说明适用场景。',
  '4. 仅输出一个合法 JSON 对象，不要输出任何额外解释或 markdown 围栏外文本，格式：',
  '{"roleRouting":{"fast_read":{"connection_id":"","model":"","thinking_level":null},"conversation":{"connection_id":"","model":"","thinking_level":null},"pi_session":{"connection_id":"","model":"","thinking_level":null}},"engineRouting":{"<engineId>":{"standard":{"model":"","effort":"","when":""},"deep":{"model":"","effort":"","when":""},"fast":{"model":"","effort":"","when":""}}},"rationale":"1-2句简洁中文说明分配理由"}',
].join('\n');

async function requestRecommendation(runnerConn, credentials, chatInventory, engineInventory) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('AI 自动配置超时')), 25_000);
  try {
    const model = connectionModel({ ...runnerConn, thinkingLevel: 'off' });
    const runtime = connectionRuntime(runnerConn, credentials, model);
    const resolved = await runtime.models.getAuth(runnerConn.id, { signal: controller.signal });
    if (!resolved && !runnerConn.allowNoKey) return null;
    const apiKey = resolved?.auth?.apiKey ?? 'no-key';
    const wireModel = runnerConn.kind === 'grok'
      ? { ...model, headers: { ...model.headers, ...grokProxyHeaders(runnerConn) } }
      : model;
    const promptPayload = {
      chat_connections: chatInventory,
      enabled_work_engines: engineInventory,
    };
    const stream = runtime.models.streamSimple(wireModel, {
      systemPrompt,
      messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify(promptPayload) }], timestamp: Date.now() }],
    }, {
      apiKey,
      maxTokens: 1400,
      signal: controller.signal,
      timeoutMs: 24_000,
      sessionId: `summon-auto-recommend-${runnerConn.id}`,
      maxRetries: 0,
      ...(model.thinkingLevels?.includes('off') ? { reasoning: 'off' } : {}),
      ...(runnerConn.kind === 'codex' ? { transport: 'sse' } : {}),
    });
    let text = '';
    for await (const event of stream) {
      if (event?.type === 'text_delta' && typeof event.delta === 'string') text += event.delta;
      if (event?.type === 'done') break;
    }
    const trimmed = text.trim();
    const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  finally { clearTimeout(timer); }
  return null;
}

function chooseRoles(catalog, chatInventory, aiResult, fallback, vision) {
  const connMap = new Map(chatInventory.map(c => [c.id, c]));
  const nextRoleRouting = {};
  for (const purpose of modelPurposes) {
    const candidate = aiResult?.roleRouting?.[purpose];
    const fb = fallback.roleRouting[purpose] || null;
    if (candidate && typeof candidate === 'object' && connMap.has(candidate.connection_id) && typeof candidate.model === 'string' && candidate.model.trim()) {
      const connInfo = connMap.get(candidate.connection_id);
      const rawConn = catalog.connections.find(c => c.id === connInfo.id);
      const modelId = candidate.model.trim();
      const modelAllowed = connInfo.models.some(m => m.id === modelId);
      const thinking = INTERNAL_MANAGED_PURPOSES.has(purpose)
        ? resolveModelSemanticThinking(rawConn, modelId, purpose, { workStyle: catalog.workStyle })
        : null;
      if (modelAllowed && rawConn && validThinkingLevel(thinking)) {
        const mv = vision.status(rawConn, modelId)?.status;
        if (!VISION_REQUIRED_PURPOSES.has(purpose) || mv !== 'unsupported') {
          try {
            validateModelPurpose(rawConn, modelId, thinking);
            nextRoleRouting[purpose] = { connection_id: rawConn.id, model: modelId, thinking_level: thinking };
            continue;
          } catch {}
        }
      }
    }
    nextRoleRouting[purpose] = fb;
  }
  return nextRoleRouting;
}

async function verifyRoles(catalog, configuredConns, nextRoleRouting, vision) {
  const verifiedSlots = new Map();
  const checkSlotVision = async slot => {
    if (!slot?.connection_id || !slot.model) return false;
    const key = `${slot.connection_id}|${slot.model}`;
    if (verifiedSlots.has(key)) return verifiedSlots.get(key);
    const rawConn = catalog.connections.find(c => c.id === slot.connection_id);
    if (!rawConn) { verifiedSlots.set(key, false); return false; }
    const res = await vision.probe(rawConn, slot.model, { force: false }).catch(() => ({ status: 'unknown' }));
    const ok = res?.status === 'supported';
    verifiedSlots.set(key, ok);
    return ok;
  };
  for (const purpose of ['conversation', 'pi_session']) {
    const chosen = nextRoleRouting[purpose];
    if (chosen && await checkSlotVision(chosen)) continue;
    // Try existing configured slot first, then other connections' current models
    const existingSlot = catalog.roleRouting?.[purpose];
    if (existingSlot && await checkSlotVision(existingSlot)) {
      nextRoleRouting[purpose] = existingSlot;
      continue;
    }
    let replacement = null;
    for (const rawConn of configuredConns) {
      const cand = { connection_id: rawConn.id, model: rawConn.model, thinking_level: chosen?.thinking_level ?? null };
      if (await checkSlotVision(cand)) {
        replacement = cand;
        break;
      }
    }
    nextRoleRouting[purpose] = replacement;
  }
}

function chooseEngines(engineInventory, aiResult, fallback) {
  const nextEngineRouting = {};
  for (const eng of engineInventory) {
    const aiEng = aiResult?.engineRouting?.[eng.id];
    const fbEng = fallback.engineRouting[eng.id] || {};
    const allowedIds = new Set(eng.models.map(m => m.id));
    const tiers = {};
    for (const tier of engineTiers) {
      const cand = aiEng?.[tier];
      const fb = fbEng[tier] || null;
      if (cand && typeof cand === 'object' && typeof cand.model === 'string' && allowedIds.has(cand.model.trim())) {
        const effort = cand.effort === '' || cand.effort === undefined || cand.effort === null ? null : String(cand.effort).trim().toLowerCase();
        tiers[tier] = {
          model: cand.model.trim(),
          effort: effort && validThinkingLevel(effort) ? effort : (fb?.effort ?? null),
          when: typeof cand.when === 'string' && cand.when.trim() ? cand.when.trim().slice(0, 120) : (fb?.when || ''),
        };
      } else if (fb) {
        tiers[tier] = fb;
      }
    }
    if (Object.keys(tiers).length) nextEngineRouting[eng.id] = tiers;
  }
  return nextEngineRouting;
}

export async function recommendRouting(catalog, configuredConns, { reason, onlyMissingEngines }, { choices, vision, engines, credentials }) {
  const chatInventory = await Promise.all(configuredConns.map(conn => chatInventoryFor(conn, catalog, choices, vision)));
  const engineInventory = await engineInventoryFor(engines, reason);
  const fallback = heuristicRecommend(chatInventory, engineInventory, catalog);
  const runnerConn = configuredConns.find(c => c.id === catalog.activeId) || configuredConns[0] || null;
  const aiResult = runnerConn && (chatInventory.length || engineInventory.length)
    ? await requestRecommendation(runnerConn, credentials, chatInventory, engineInventory)
    : null;

  // Accept only known models and verify live image support before replacing chat roles.
  const roleRouting = chooseRoles(catalog, chatInventory, aiResult, fallback, vision);
  if (!onlyMissingEngines) await verifyRoles(catalog, configuredConns, roleRouting, vision);
  const engineRouting = chooseEngines(engineInventory, aiResult, fallback);
  const rationale = typeof aiResult?.rationale === 'string' && aiResult.rationale.trim()
    ? aiResult.rationale.trim().slice(0, 600)
    : fallback.rationale;
  return { roleRouting, engineRouting, rationale, source: aiResult ? 'ai' : 'heuristic' };
}

export function applyRecommendation(cat, { roleRouting, engineRouting, source, rationale }, onlyMissingEngines) {
  if (!onlyMissingEngines) {
    for (const purpose of modelPurposes) {
      if (purpose === 'task_observer') {
        cat.roleRouting.task_observer = roleRouting.task_observer || null;
      } else if (roleRouting[purpose]) {
        cat.roleRouting[purpose] = roleRouting[purpose];
      }
    }
    if (cat.roleRouting.conversation?.connection_id) {
      cat.activeId = cat.roleRouting.conversation.connection_id;
    }
  }
  for (const [engId, tiers] of Object.entries(engineRouting)) {
    if (onlyMissingEngines && cat.engineRouting?.[engId]?.standard) continue;
    cat.engineRouting[engId] = tiers;
  }
  cat.autoConfig = {
    customized: onlyMissingEngines ? Boolean(cat.autoConfig?.customized) : false,
    updatedAt: new Date().toISOString(),
    source,
    rationale,
  };
}
