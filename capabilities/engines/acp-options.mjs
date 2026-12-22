import { emit } from './acp-events.mjs';

export function flattenConfigOptions(opt) {
  if (!opt || !Array.isArray(opt.options)) return [];
  const out = [];
  for (const item of opt.options) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.options)) {
      for (const sub of item.options) {
        if (sub && typeof sub.value === 'string') out.push(sub);
      }
    } else if (typeof item.value === 'string') {
      out.push(item);
    }
  }
  return out;
}

export function findConfigOption(configOptions, matcher) {
  if (!Array.isArray(configOptions)) return null;
  return configOptions.find(opt => opt && typeof opt === 'object' && matcher(opt)) || null;
}

function matchModelValue(candidates, wanted) {
  const target = String(wanted || '').trim();
  if (!target) return null;
  const lower = target.toLowerCase();
  const bare = target.includes('/') ? target.slice(target.indexOf('/') + 1).toLowerCase() : lower;
  for (const raw of candidates) {
    const val = typeof raw === 'string' ? raw : (raw?.value ?? raw?.modelId ?? raw?.id ?? '');
    if (!val) continue;
    if (val.toLowerCase() === lower) return val;
  }
  for (const raw of candidates) {
    const val = typeof raw === 'string' ? raw : (raw?.value ?? raw?.modelId ?? raw?.id ?? '');
    if (!val) continue;
    const vl = val.toLowerCase();
    if (vl.endsWith(`/${lower}`) || vl.endsWith(`/${bare}`) || vl === bare) return val;
  }
  return null;
}

function matchEffortValue(candidates, wanted) {
  const target = String(wanted || '').trim().toLowerCase();
  if (!target) return null;
  for (const raw of candidates) {
    const val = typeof raw === 'string' ? raw : (raw?.value ?? '');
    if (val && val.toLowerCase() === target) return val;
  }
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordBoundary = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
  for (const raw of candidates) {
    const val = typeof raw === 'string' ? raw : (raw?.value ?? '');
    const name = typeof raw === 'object' ? String(raw?.name || '') : '';
    if (val && (wordBoundary.test(val) || (name && wordBoundary.test(name)))) return val;
  }
  return null;
}

export function createAcpConfigurator(session, rpc) {
  async function applyModelAndEffort(requestedModel, requestedEffort) {
    if (requestedModel) {
      const modelOpt = findConfigOption(
        session.configOptions,
        opt => String(opt.category || '').toLowerCase() === 'model' || String(opt.id || '').toLowerCase() === 'model',
      );
      if (modelOpt) {
        const candidates = flattenConfigOptions(modelOpt);
        const target = matchModelValue(candidates, requestedModel) || requestedModel;
        if (target !== modelOpt.currentValue) {
          try {
            const res = await rpc('session/set_config_option', { sessionId: session.sessionId, configId: modelOpt.id, value: target }, 20_000);
            if (Array.isArray(res?.configOptions)) session.configOptions = res.configOptions;
          } catch (err) {
            emit('progress', { text: `模型切换已跳过（沿用默认模型）：${err.message.slice(0, 140)}` });
          }
        }
      } else {
        const target = matchModelValue(session.availableModels, requestedModel) || requestedModel;
        try {
          await rpc('session/set_model', { sessionId: session.sessionId, modelId: target }, 20_000);
        } catch (err) {
          if (err?.rpcCode !== -32601) {
            emit('progress', { text: `模型切换已跳过（沿用默认模型）：${err.message.slice(0, 140)}` });
          }
        }
      }
    }

    if (requestedEffort) {
      const effortOpt = findConfigOption(
        session.configOptions,
        opt => String(opt.category || '').toLowerCase() === 'thought_level'
          || /^(?:thought|thinking|reasoning|effort|variant)/i.test(String(opt.category || opt.id || '')),
      );
      if (!effortOpt) {
        emit('progress', { text: `思考深度 ${requestedEffort} 未确认生效（当前 ACP 引擎未暴露可配项，沿用默认）` });
      } else {
        const target = matchEffortValue(flattenConfigOptions(effortOpt), requestedEffort);
        if (!target) {
          emit('progress', { text: `思考深度 ${requestedEffort} 未匹配到 ACP 合法选项（沿用当前值 ${effortOpt.currentValue || '默认'}）` });
        } else if (target !== effortOpt.currentValue) {
          try {
            const res = await rpc('session/set_config_option', { sessionId: session.sessionId, configId: effortOpt.id, value: target }, 20_000);
            if (Array.isArray(res?.configOptions)) session.configOptions = res.configOptions;
          } catch (err) {
            emit('progress', { text: `思考深度切换未确认生效（沿用默认）：${String(err?.message || err).slice(0, 140)}` });
          }
        }
      }
    }
  }
  return applyModelAndEffort;
}
