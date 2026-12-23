import { collectCitationRefs, resolveCitationSpans } from './search-citations.mjs';
import { cleanStr, X_SEARCH_TOOL_NAMES, WEB_SEARCH_TOOL_NAMES, extractPlainTextUrls, isXPostUrl } from './search-sources.mjs';

function extractQueryFromToolInput(rawInput) {
  if (typeof rawInput !== 'string' || !rawInput.trim()) return '';
  const trimmed = rawInput.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        return cleanStr(parsed.query || parsed.q || parsed.username || parsed.handle || parsed.post_id || parsed.url || '');
      }
    } catch {}
  }
  return cleanStr(trimmed);
}

export function createSearchEvidenceCollector({ protocol = 'responses', source = 'web' } = {}) {
  const state = {
    protocol,
    isX: source === 'x',
    toolObserved: false,
    toolCompleted: false,
    searchUsageCount: 0,
    toolError: null,
    callsByKey: new Map(),
    citationsByUrl: new Map(),
    citationParts: new Map(),
    observedEventTypes: new Set(),
  };
  return {
    observeStreamEvent: event => observeStreamEvent(state, event),
    observeResponse: data => observeResponse(state, data),
    finalize: (text = '') => finalize(state, text),
    hasExecuted: () => Boolean(state.toolCompleted && !state.toolError),
  };
}

function matchesToolName(state, name) {
  const clean = String(name || '').trim().toLowerCase();
  return state.isX ? X_SEARCH_TOOL_NAMES.has(clean) : WEB_SEARCH_TOOL_NAMES.has(clean);
}

function matchesResponsesItem(state, item) {
  const itemType = String(item?.type || '');
  if (state.isX) {
    return itemType === 'x_search_call'
      || ((itemType === 'custom_tool_call' || itemType === 'server_tool_call')
        && matchesToolName(state, item.name || item.tool_name));
  }
  return itemType === 'web_search_call'
    || ((itemType === 'custom_tool_call' || itemType === 'server_tool_call')
      && matchesToolName(state, item.name || item.tool_name));
}

function recordCall(state, key, patch) {
  const k = String(key || `call_${state.callsByKey.size + 1}`);
  const prev = state.callsByKey.get(k) || {
    id: k,
    tool_type: state.isX ? 'x_search' : 'web_search',
    status: 'in_progress',
    action_type: null,
    query: null,
    url: null,
    sources_count: 0,
  };
  const next = {
    ...prev,
    ...(patch.tool_type ? { tool_type: patch.tool_type } : {}),
    ...(patch.status ? { status: patch.status } : {}),
    ...(patch.action_type ? { action_type: patch.action_type } : {}),
    ...(patch.query ? { query: patch.query } : {}),
    ...(patch.url ? { url: patch.url } : {}),
    ...(Number.isFinite(patch.sources_count) && patch.sources_count > prev.sources_count ? { sources_count: patch.sources_count } : {}),
    ...(patch.error ? { error: patch.error } : {}),
  };
  state.callsByKey.set(k, next);
}

function pushCitation(state, { url, title = '', date = '', excerpt = '', origin = 'structured' } = {}) {
  const cleanUrl = cleanStr(url);
  if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) return;
  const cleanTitle = cleanStr(title);
  const cleanDate = cleanStr(date);
  const cleanExcerpt = cleanStr(excerpt);
  const existing = state.citationsByUrl.get(cleanUrl);
  if (existing) {
    if (!existing.title && cleanTitle) existing.title = cleanTitle;
    if (!existing.date && cleanDate) existing.date = cleanDate;
    if (!existing.excerpt && cleanExcerpt) existing.excerpt = cleanExcerpt;
    return existing;
  }
  const citation = {
    url: cleanUrl,
    ...(cleanTitle ? { title: cleanTitle } : {}),
    ...(cleanDate ? { date: cleanDate } : {}),
    ...(cleanExcerpt ? { excerpt: cleanExcerpt } : {}),
    origin,
  };
  state.citationsByUrl.set(cleanUrl, citation);
  return citation;
}

function observeAnnotation(state, ann, origin = 'annotation', part) {
  if (!ann || typeof ann !== 'object') return;
  const target = ann.url_citation && typeof ann.url_citation === 'object' ? ann.url_citation : ann;
  if (target.url) {
    const citation = pushCitation(state, {
      url: target.url,
      title: target.title || target.site_name || target.text || '',
      date: target.published_at || target.publish_date || target.date || '',
      excerpt: target.cited_text || target.snippet || target.content || '',
      origin,
    });
    collectCitationRefs(citation, target, part);
    if (target !== ann) collectCitationRefs(citation, ann, part);
  }
}

function observeSourcesList(state, sources, origin = 'tool_source') {
  if (!Array.isArray(sources)) return 0;
  let count = 0;
  for (const s of sources) {
    if (typeof s === 'string') {
      pushCitation(state, { url: s, origin });
      count++;
    } else if (s && typeof s === 'object') {
      const u = s.url || s.link || s.href || '';
      if (u) {
        const citation = pushCitation(state, {
          url: u,
          title: s.title || s.name || s.site_name || '',
          date: s.published_at || s.publish_date || s.date || s.page_age || '',
          excerpt: s.snippet || s.excerpt || s.content || s.cited_text || '',
          origin,
        });
        collectCitationRefs(citation, s);
        count++;
      }
    }
  }
  return count;
}

function observeResponsesItem(state, item, { isDone = false } = {}) {
  if (!item || typeof item !== 'object') return false;
  const itemType = String(item.type || '');
  if (matchesResponsesItem(state, item)) {
    state.toolObserved = true;
    const action = item.action && typeof item.action === 'object' ? item.action : null;
    const sourcesCount = observeSourcesList(state, action?.sources || item.sources, 'search_action_source');
    if (action?.url) {
      const citation = pushCitation(state, { url: action.url, title: action.title || '', origin: 'search_action_url' });
      collectCitationRefs(citation, action);
    }
    const query = cleanStr(
      action?.query
      || (Array.isArray(action?.queries) ? action.queries.join(' | ') : '')
      || item.query
      || extractQueryFromToolInput(item.input)
      || '',
    );
    const rawStatus = String(item.status || '').toLowerCase();
    const failed = rawStatus === 'failed' || rawStatus === 'error' || Boolean(item.error);
    const completed = !failed && (rawStatus === 'completed' || (isDone && !rawStatus));
    const normalizedStatus = failed ? 'failed' : (completed ? 'completed' : (rawStatus || 'in_progress'));
    if (failed) {
      state.toolError ||= typeof item.error === 'string' ? item.error : (item.error?.message || 'search_call_failed');
    } else if (completed) {
      state.toolCompleted = true;
    }
    recordCall(state, item.id || item.call_id, {
      tool_type: item.name || item.tool_name || itemType,
      status: normalizedStatus,
      action_type: action?.type || item.kind || null,
      query: query || null,
      url: cleanStr(action?.url) || null,
      sources_count: sourcesCount,
      ...(item.error ? { error: typeof item.error === 'string' ? item.error : JSON.stringify(item.error) } : {}),
    });
    return true;
  }
  if (itemType === 'message' && Array.isArray(item.content)) {
    for (const [index, part] of item.content.entries()) {
      const key = rememberPart(state, item.id, index, part?.text);
      if (Array.isArray(part?.annotations)) {
        for (const ann of part.annotations) observeAnnotation(state, ann, 'message_annotation', key);
      }
    }
  }
  if (itemType === 'function_call' && item.name === 'summon_send') rememberSend(state, item.id, item.arguments);
  if (Array.isArray(item.citations)) {
    observeSourcesList(state, item.citations, 'item_citation');
  }
  return false;
}

function observeDeepSeekServerToolCalls(state, list) {
  if (state.isX) return false;
  const items = Array.isArray(list) ? list : (list && typeof list === 'object' ? [list] : []);
  let matched = false;
  for (const entry of items) {
    if (!entry || typeof entry !== 'object') continue;
    const nestedCalls = Array.isArray(entry.calls) ? entry.calls : [entry];
    for (const call of nestedCalls) {
      if (!call || typeof call !== 'object') continue;
      const callType = String(call.type || entry.type || '');
      if (!callType && !call.sources && !call.status && !call.action) continue;
      if (callType && !matchesToolName(state, callType) && !callType.toLowerCase().includes('search') && !callType.toLowerCase().includes('read_url')) {
        continue;
      }
      matched = true;
      state.toolObserved = true;
      const sourcesCount = observeSourcesList(state, call.sources || call.results, 'deepseek_source');
      if (call.url) {
        const citation = pushCitation(state, { url: call.url, title: call.title || '', origin: 'deepseek_url' });
        collectCitationRefs(citation, call);
      }
      const rawStatus = String(call.status || entry.status || '').toLowerCase();
      const errObj = call.error || entry.error;
      const failed = rawStatus === 'failed' || rawStatus === 'error' || Boolean(errObj);
      const completed = !failed && (rawStatus === 'completed' || (!rawStatus && sourcesCount > 0));
      const normalizedStatus = failed ? 'failed' : (completed ? 'completed' : (rawStatus || 'in_progress'));
      if (failed) {
        state.toolError ||= typeof errObj === 'string' ? errObj : (errObj?.message || 'deepseek_search_call_failed');
      } else if (completed) {
        state.toolCompleted = true;
      }
      recordCall(state, call.id || entry.id || `${callType || 'deepseek'}_${state.callsByKey.size + 1}`, {
        tool_type: callType || 'deepseek_web_search',
        status: normalizedStatus,
        action_type: call.action?.type || call.action || call.kind || null,
        query: cleanStr(call.query || call.action?.query || '') || null,
        url: cleanStr(call.url || call.action?.url || '') || null,
        sources_count: sourcesCount,
        ...(errObj ? { error: typeof errObj === 'string' ? errObj : JSON.stringify(errObj) } : {}),
      });
    }
  }
  return matched;
}

function observeUsageObject(state, usage) {
  if (!usage || typeof usage !== 'object') return false;
  let sawConfirmed = false;
  const stu = usage.server_tool_use;
  if (stu && typeof stu === 'object') {
    const n = state.isX
      ? Number(stu.x_search_requests || 0)
      : Number(stu.tool_search || 0) + Number(stu.tool_fetch || 0) + Number(stu.web_search_requests || 0);
    if (n > 0) {
      state.toolObserved = true;
      state.toolCompleted = true;
      state.searchUsageCount = Math.max(state.searchUsageCount, n);
      sawConfirmed = true;
    }
  }
  const stud = usage.server_tool_use_details;
  if (stud && typeof stud === 'object') {
    const n = state.isX ? Number(stud.x_search_requests || 0) : Number(stud.web_search_requests || 0);
    if (n > 0) {
      state.toolObserved = true;
      state.toolCompleted = true;
      state.searchUsageCount = Math.max(state.searchUsageCount, n);
      sawConfirmed = true;
    }
  }
  const tu = usage.tool_usage;
  if (tu && typeof tu === 'object') {
    const n = state.isX ? Number(tu.x_search || 0) : Number(tu.web_search || 0);
    if (n > 0) {
      state.toolObserved = true;
      state.toolCompleted = true;
      state.searchUsageCount = Math.max(state.searchUsageCount, n);
      sawConfirmed = true;
    }
  }
  const sstud = usage.server_side_tool_usage_details;
  if (sstud && typeof sstud === 'object') {
    const xCalls = Number(sstud.x_search_calls || 0);
    const xItems = Number(sstud.x_posts_fetched || 0) + Number(sstud.x_users_fetched || 0);
    const n = state.isX ? (xCalls + xItems) : Number(sstud.web_search_calls || 0);
    if (n > 0) {
      state.toolObserved = true;
      state.toolCompleted = true;
      state.searchUsageCount = Math.max(state.searchUsageCount, state.isX ? (xCalls || xItems) : n);
      sawConfirmed = true;
    }
  }
  const sstu = usage.server_side_tool_usage;
  if (sstu && typeof sstu === 'object') {
    const n = state.isX
      ? Number(sstu.SERVER_SIDE_TOOL_X_SEARCH || sstu.x_search || 0)
      : Number(sstu.SERVER_SIDE_TOOL_WEB_SEARCH || sstu.web_search || 0);
    if (n > 0) {
      state.toolObserved = true;
      state.toolCompleted = true;
      state.searchUsageCount = Math.max(state.searchUsageCount, n);
      sawConfirmed = true;
    }
  }
  if (!state.isX) {
    const xToolsCount = Number(usage.x_tools?.search?.count || 0);
    if (xToolsCount > 0) {
      // Per Bailian docs, usage.x_tools.search.count may reflect intent detection alone;
      // keep diagnostic count only and require search_info.search_results or citations to confirm execution.
      state.searchUsageCount = Math.max(state.searchUsageCount, xToolsCount);
    }
  }
  return sawConfirmed;
}

function observeAnthropicBlock(state, block) {
  if (!block || typeof block !== 'object' || state.isX) return false;
  if (block.type === 'server_tool_use') {
    if (!matchesToolName(state, block.name)) return false;
    state.toolObserved = true;
    recordCall(state, block.id, {
      tool_type: block.name || 'web_search',
      status: 'in_progress',
      action_type: 'search',
      query: cleanStr(block.input?.query || '') || null,
    });
    return true;
  }
  if (block.type === 'web_search_tool_result') {
    state.toolObserved = true;
    const content = block.content;
    if (content && !Array.isArray(content) && content.type === 'web_search_tool_result_error') {
      const errCode = content.error_code || 'web_search_tool_result_error';
      state.toolError ||= String(errCode);
      recordCall(state, block.tool_use_id, { status: 'failed', error: String(errCode) });
    } else if (Array.isArray(content)) {
      state.toolCompleted = true;
      const sourcesCount = observeSourcesList(state, content, 'anthropic_tool_result');
      recordCall(state, block.tool_use_id, { status: 'completed', sources_count: sourcesCount });
    }
    return true;
  }
  if (block.type === 'text' && Array.isArray(block.citations)) {
    for (const c of block.citations) observeAnnotation(state, c, 'anthropic_citation');
  }
  return false;
}

function rememberPart(state, itemId, index, text) {
  if (!itemId) return undefined;
  const key = itemId + ':' + (index ?? 0);
  if (typeof text === 'string' && text.includes('\uE200cite')) {
    if (!state.citationParts.has(key)) state.citationParts.set(key, new Set());
    state.citationParts.get(key).add(text);
  }
  return key;
}

function rememberSend(state, itemId, args) {
  // An annotation on a function call may use offsets into the wire JSON
  // or into the decoded message. Keep both scoped to that output item.
  rememberPart(state, itemId, 0, args);
  if (typeof args !== 'string') return;
  try {
    const parsed = JSON.parse(args);
    const message = parsed?.message ?? parsed;
    rememberPart(state, itemId, 0, message?.text);
    rememberPart(state, itemId, 0, message?.details);
  } catch {}
}

function observeStreamEvent(state, event) {
  if (!event || typeof event !== 'object') return false;
  let sawSearchSignal = false;
  const evType = typeof event.type === 'string' ? event.type : '';
  if (evType) state.observedEventTypes.add(evType);

  // 1. OpenAI / Codex / xAI / Kimi / Bailian Responses SSE events (strictly isolated by source)
  const matchesResponsesPhase = state.isX
    ? evType.startsWith('response.x_search_call.')
    : evType.startsWith('response.web_search_call.');
  if (matchesResponsesPhase) {
    state.toolObserved = true;
    sawSearchSignal = true;
    const phase = evType.split('.').at(-1) || 'in_progress';
    if (phase === 'completed') state.toolCompleted = true;
    else if (phase === 'failed') state.toolError ||= 'search_call_failed';
    recordCall(state, event.item_id || event.id, {
      tool_type: state.isX ? 'x_search_call' : 'web_search_call',
      status: phase === 'completed' ? 'completed' : (phase === 'failed' ? 'failed' : 'in_progress'),
    });
  }
  if ((evType === 'response.output_item.added' || evType === 'response.output_item.done') && event.item) {
    if (observeResponsesItem(state, event.item, { isDone: evType === 'response.output_item.done' })) {
      sawSearchSignal = true;
    }
  }
  if (evType === 'response.output_text.done') rememberPart(state, event.item_id, event.content_index, event.text);
  if (evType === 'response.function_call_arguments.done' && event.name === 'summon_send') rememberSend(state, event.item_id, event.arguments);
  if (evType === 'response.output_text.annotation.added' && event.annotation) {
    observeAnnotation(state, event.annotation, 'response_annotation', rememberPart(state, event.item_id, event.content_index));
    sawSearchSignal = true;
  }
  if ((evType === 'response.completed' || evType === 'response.done' || evType === 'response.incomplete') && event.response) {
    observeResponse(state, event.response);
  }

  // 2. Anthropic Messages SSE events (web search only)
  if (!state.isX) {
    if (evType === 'content_block_start' && event.content_block) {
      if (observeAnthropicBlock(state, event.content_block)) sawSearchSignal = true;
    }
    if (evType === 'content_block_delta' && event.delta?.type === 'citations_delta' && event.delta.citation) {
      observeAnnotation(state, event.delta.citation, 'anthropic_citation');
      sawSearchSignal = true;
    }
    if ((evType === 'message_start' && event.message?.usage) || (evType === 'message_delta' && event.usage)) {
      if (observeUsageObject(state, event.message?.usage || event.usage)) sawSearchSignal = true;
    }
  }

  return observeCompletionsAndUsage(state, event, sawSearchSignal);
}

function observeResponse(state, data) {
  if (!data || typeof data !== 'object') return;
  if (Array.isArray(data.output)) {
    for (const item of data.output) observeResponsesItem(state, item, { isDone: true });
  }
  if (!state.isX && Array.isArray(data.content)) {
    for (const block of data.content) observeAnthropicBlock(state, block);
  }
  if (!state.isX && Array.isArray(data.choices)) {
    observeStreamEvent(state, { choices: data.choices, usage: data.usage });
  }
  if (!state.isX && Array.isArray(data.web_search) && data.web_search.length) {
    state.toolObserved = true;
    state.toolCompleted = true;
    observeSourcesList(state, data.web_search, 'zhipu_web_search');
  }
  if (!state.isX && Array.isArray(data.search_info?.search_results) && data.search_info.search_results.length) {
    state.toolObserved = true;
    state.toolCompleted = true;
    observeSourcesList(state, data.search_info.search_results, 'bailian_search_info');
  }
  if (Array.isArray(data.citations)) {
    observeSourcesList(state, data.citations, 'top_level_citation');
  }
  if (data.usage) observeUsageObject(state, data.usage);
  if (data.server_side_tool_usage) observeUsageObject(state, { server_side_tool_usage: data.server_side_tool_usage });
}

function finalize(state, finalText = '') {
  const text = typeof finalText === 'string' ? finalText.trim() : '';
  const textUrls = extractPlainTextUrls(text).filter(url => !state.citationsByUrl.has(url));
  const structuredCitations = [...state.citationsByUrl.values()];
  for (const citation of structuredCitations) resolveCitationSpans(citation, state.citationParts, finalText);
  const toolCalls = [...state.callsByKey.values()];
  const hasRealXPostCitation = structuredCitations.some(c => isXPostUrl(c.url));
  const toolExecuted = Boolean(state.toolCompleted && !state.toolError);

  let toolExecutionStatus = 'not_observed';
  if (state.toolError) toolExecutionStatus = 'error';
  else if (state.toolCompleted) toolExecutionStatus = 'completed';
  else if (state.toolObserved) toolExecutionStatus = 'in_progress';

  let evidenceStatus;
  if (state.toolError) {
    evidenceStatus = 'tool_error';
  } else if (!state.toolCompleted) {
    evidenceStatus = state.toolObserved ? 'tool_incomplete' : 'unverified_text_only';
  } else if (state.isX) {
    evidenceStatus = hasRealXPostCitation ? 'verified_with_sources' : 'executed_no_x_post_citations';
  } else {
    evidenceStatus = structuredCitations.length > 0 ? 'verified_with_sources' : 'executed_no_structured_citations';
  }

  return {
    tool_observed: state.toolObserved,
    tool_executed: toolExecuted,
    tool_execution_status: toolExecutionStatus,
    tool_calls: toolCalls,
    search_usage_count: state.searchUsageCount,
    structured_citations: structuredCitations,
    text_urls: textUrls,
    evidence_status: evidenceStatus,
    ...(state.toolError ? { tool_error: state.toolError } : {}),
  };
}

function observeCompletionsAndUsage(state, event, sawSearchSignal) {
  // 3. Chat Completions chunks (DeepSeek, OpenRouter, Bailian/Qwen, Doubao, Zhipu, OpenAI search-api; web search only)
  if (!state.isX && Array.isArray(event.choices)) {
    for (const choice of event.choices) {
      const delta = choice?.delta || choice?.message;
      if (!delta || typeof delta !== 'object') continue;
      if (delta.server_tool_calls && observeDeepSeekServerToolCalls(state, delta.server_tool_calls)) {
        sawSearchSignal = true;
      }
      if (Array.isArray(delta.annotations)) {
        for (const ann of delta.annotations) observeAnnotation(state, ann, 'chat_annotation');
        if (delta.annotations.length) {
          if (state.protocol === 'openai_completions' || state.protocol === 'openrouter_completions' || state.protocol === 'bailian_completions') {
            state.toolObserved = true;
            state.toolCompleted = true;
          }
          sawSearchSignal = true;
        }
      }
      if (Array.isArray(delta.search_results) && delta.search_results.length) {
        state.toolObserved = true;
        state.toolCompleted = true;
        observeSourcesList(state, delta.search_results, 'chat_search_results');
        sawSearchSignal = true;
      }
    }
  }
  if (!state.isX && Array.isArray(event.web_search) && event.web_search.length) {
    state.toolObserved = true;
    state.toolCompleted = true;
    observeSourcesList(state, event.web_search, 'zhipu_web_search');
    sawSearchSignal = true;
  }
  if (!state.isX && Array.isArray(event.search_info?.search_results) && event.search_info.search_results.length) {
    state.toolObserved = true;
    state.toolCompleted = true;
    observeSourcesList(state, event.search_info.search_results, 'bailian_search_info');
    sawSearchSignal = true;
  }
  if (Array.isArray(event.citations) && event.citations.length) {
    observeSourcesList(state, event.citations, 'top_level_citation');
    sawSearchSignal = true;
  }
  if (event.usage) {
    if (observeUsageObject(state, event.usage)) sawSearchSignal = true;
  }
  if (event.server_side_tool_usage) {
    if (observeUsageObject(state, { server_side_tool_usage: event.server_side_tool_usage })) sawSearchSignal = true;
  }

  return sawSearchSignal;
}
