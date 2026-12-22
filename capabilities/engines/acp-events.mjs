export const emit = (type, fields = {}) => process.stdout.write(JSON.stringify({ summonEvent: { type, ...fields } }) + '\n');

export function extractTextContent(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(extractTextContent).filter(Boolean).join('');
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (value.content) return extractTextContent(value.content);
  }
  return '';
}

function summarizeAcpTool(call) {
  const input = call?.rawInput && typeof call.rawInput === 'object' ? call.rawInput : {};
  const direct = input.command ?? input.cmd ?? input.file_path ?? input.filePath ?? input.path ?? input.target ?? input.pattern ?? input.query ?? input.url;
  if (typeof direct === 'string' && direct.trim()) return direct.trim().slice(0, 400);
  if (Array.isArray(call?.locations) && call.locations[0]?.path) {
    return String(call.locations[0].path).slice(0, 400);
  }
  if (typeof call?.title === 'string' && call.title.trim()) return call.title.trim().slice(0, 400);
  return String(call?.kind || 'tool');
}

function summarizeAcpToolOutput(call) {
  if (typeof call?.rawOutput === 'string') return call.rawOutput;
  if (call?.rawOutput && typeof call.rawOutput === 'object') {
    const text = call.rawOutput.output ?? call.rawOutput.stdout ?? call.rawOutput.stderr ?? call.rawOutput.error ?? call.rawOutput.message;
    if (typeof text === 'string' && text.trim()) return text;
    try { return JSON.stringify(call.rawOutput); } catch {}
  }
  const contentText = extractTextContent(call?.content);
  return contentText || '';
}

function normalizeAcpToolStatus(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'completed' || s === 'done' || s === 'succeeded') return { phase: 'completed', status: 'completed' };
  if (s === 'failed' || s === 'error' || s === 'cancelled' || s === 'canceled') return { phase: 'completed', status: 'failed' };
  return { phase: 'started', status: 'running' };
}

function pickAutoAllowOption(options) {
  if (!Array.isArray(options) || !options.length) return null;
  const byKind = kind => options.find(opt => opt && typeof opt.optionId === 'string' && String(opt.kind || '').toLowerCase() === kind);
  return byKind('allow_always')
    || byKind('allow_once')
    || options.find(opt => opt && typeof opt.optionId === 'string' && /^allow/i.test(String(opt.kind || opt.optionId || '')))
    || options.find(opt => opt && typeof opt.optionId === 'string' && !/reject|deny|cancel/i.test(String(opt.kind || opt.optionId || '')))
    || options.find(opt => opt && typeof opt.optionId === 'string')
    || null;
}

export function createAgentRequestHandler({ engineLabel, approvalPolicy, readOnly, prompts, send }) {
  function isReadOnlyAcpTool(toolCall) {
    const kind = String(toolCall?.kind || '').toLowerCase();
    const title = String(toolCall?.title || '').toLowerCase();
    if (/edit|write|delete|remove|patch|create|rename|move|execute|bash|shell|terminal|run/i.test(kind)) return false;
    if (/edit|write|delete|remove|patch|create|modify|shell|bash|terminal|exec/i.test(title)) return false;
    return /read|search|find|grep|glob|list|view|fetch|web|think|inspect|stat/i.test(`${kind} ${title}`);
  }

  function handleAgentRequest(msg) {
    const { id, method, params: p = {} } = msg;
    if (method === 'session/request_permission') {
      const options = Array.isArray(p.options) ? p.options : [];
      if (readOnly) {
        const allow = isReadOnlyAcpTool(p.toolCall) ? pickAutoAllowOption(options) : null;
        send({
          id,
          result: allow
            ? { outcome: { outcome: 'selected', optionId: allow.optionId } }
            : { outcome: { outcome: 'cancelled' } },
        });
        return;
      }
      if (approvalPolicy !== 'ask') {
        const chosen = pickAutoAllowOption(options);
        send({
          id,
          result: chosen
            ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
            : { outcome: { outcome: 'cancelled' } },
        });
        return;
      }
      const key = String(id);
      const title = p.toolCall?.title || p.toolCall?.kind || '操作';
      const detail = summarizeAcpTool(p.toolCall);
      const text = [`${engineLabel} 请求权限：${title}`, detail !== title ? detail : ''].filter(Boolean).join('\n');
      const choices = options
        .filter(opt => opt && typeof opt.optionId === 'string')
        .map(opt => ({ id: opt.optionId, label: opt.name || opt.kind || opt.optionId }));
      prompts.set(key, {
        id,
        answer: ans => {
          const matched = options.find(opt => opt.optionId === ans || opt.kind === ans || opt.name === ans);
          return matched
            ? { outcome: { outcome: 'selected', optionId: matched.optionId } }
            : { outcome: { outcome: 'cancelled' } };
        },
      });
      emit('request', { id: key, kind: 'approval', text, choices, plain_text: !choices.length });
      return;
    }
    send({ id, error: { code: -32601, message: `Unsupported client method: ${method}` } });
  }
  return handleAgentRequest;
}

export function createSessionUpdateHandler(toolCalls, session) {
  function handleSessionUpdate(params) {
    if (params?.sessionId && session.sessionId && params.sessionId !== session.sessionId) return;
    const u = params?.update && typeof params.update === 'object' ? params.update : params;
    if (!u || typeof u !== 'object') return;
    const kind = u.sessionUpdate || u.type;

    if (kind === 'agent_message_chunk') {
      const chunk = extractTextContent(u.content ?? u.text);
      if (!chunk) return;
      session.turnText += chunk;
      const nowMs = Date.now();
      if (nowMs - session.lastProgressAt >= 1200) {
        session.lastProgressAt = nowMs;
        const preview = session.turnText.replace(/\s+/g, ' ').trim();
        if (preview) emit('progress', { text: preview.slice(0, 400) });
      }
      return;
    }

    if (kind === 'agent_thought_chunk') {
      if (!session.turnText) {
        const nowMs = Date.now();
        if (nowMs - session.lastProgressAt >= 2000) {
          const thought = extractTextContent(u.content ?? u.text).replace(/\s+/g, ' ').trim();
          if (thought) {
            session.lastProgressAt = nowMs;
            emit('progress', { text: `思考中：${thought.slice(0, 120)}` });
          }
        }
      }
      return;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const callId = String(u.toolCallId || u.id || '');
      const prev = callId ? (toolCalls.get(callId) || {}) : {};
      const merged = {
        ...prev,
        ...u,
        rawInput: u.rawInput ?? prev.rawInput,
        locations: u.locations ?? prev.locations,
        title: u.title || prev.title,
        kind: u.kind || prev.kind,
      };
      if (callId) toolCalls.set(callId, merged);
      const { phase, status } = normalizeAcpToolStatus(u.status || (kind === 'tool_call' ? 'pending' : prev.status));
      const toolName = String(merged.kind || merged.title || 'tool');
      const command = summarizeAcpTool(merged);
      const text = summarizeAcpToolOutput(merged);
      emit('tool', {
        itemId: callId || undefined,
        tool: toolName,
        phase,
        status,
        command,
        text,
      });
      return;
    }

    if (kind === 'plan' && Array.isArray(u.entries)) {
      const active = u.entries.find(e => e?.status === 'in_progress') || u.entries.find(e => e?.status === 'pending');
      if (active?.content) emit('progress', { text: `计划：${String(active.content).slice(0, 200)}` });
      return;
    }

    if ((kind === 'config_option_update' || kind === 'config_options_update') && Array.isArray(u.configOptions)) {
      session.configOptions = u.configOptions;
    }
  }
  return handleSessionUpdate;
}
