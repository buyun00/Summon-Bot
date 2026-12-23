import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { requireThat } from './scenarios.mjs';

export function content(message) {
  return typeof message.content === 'string' ? [message.content] :
    (message.content || []).filter(part => part.type === 'text').map(part => part.text);
}
function object(text) { try { return JSON.parse(text); } catch { return null; } }
export function facts(messages) {
  return messages.filter(m => m.role === 'user').flatMap(content).map(object).filter(f => f?.type);
}
export function fastReadBatch(messages) {
  const fs = facts(messages);
  const delta = fs.findLast(f => f.type === 'fast_read_delta');
  if (delta) {
    const anchor = fs.findLast(f => f.type === 'fast_read_anchor');
    return anchor ? { ...anchor, ...delta } : delta;
  }
  return fs.findLast(f => f.type === 'fast_read_batch') || null;
}
// A wire fault upstream of the scripted endpoint. Leave storage, the call id and the event id intact.
export function dropReceiptBody(payload, callId) {
  let changes = 0;
  function redact(text) {
    const f = object(text);
    if (f?.type !== 'call_result' || f.call_id !== callId || f.status !== 'completed' || !f.result?.output) return text;
    delete f.result.output;
    changes++;
    return JSON.stringify(f);
  }
  for (const msg of payload.messages) {
    if (msg.role !== 'user') continue;
    if (typeof msg.content === 'string') msg.content = redact(msg.content);
    else for (const part of msg.content || []) if (part.type === 'text') part.text = redact(part.text);
  }
  return changes;
}
export function capture(text, rule, id) {
  const match = typeof text === 'string' && new RegExp(rule.capture, 'u').exec(text);
  requireThat(match?.[1], 'behavior', 'capture_missing: ' + id + ' lacks ' + rule.capture);
  return rule.reply.replaceAll('{{capture}}', () => match[1]);
}
export const wireToolName = name => 'summon_' + name;
export function tool(name, args, request) {
  requireThat(request.tools?.some(t => t.function?.name === wireToolName(name)), 'behavior', 'Required tool absent from model request: ' + name);
  return { tool: name, args, callId: 'call_' + randomUUID().replaceAll('-', '') };
}
export async function completion(response, model, requestId, answer) {
  const base = { id: requestId, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model };
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  async function frame(delta, finish_reason = null, usage) {
    if (response.destroyed) return;
    const chunk = { ...base, choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) };
    if (!response.write('data: ' + JSON.stringify(chunk) + '\n\n')) {
      await once(response, 'drain', { signal: AbortSignal.timeout(2000) });
    }
  }
  if (answer.frames !== undefined) {
    requireThat(Array.isArray(answer.frames) && ['done', 'eof', 'disconnect'].includes(answer.end || 'done'), 'scenario', 'Invalid scripted SSE frames');
    response.flushHeaders();
    for (const part of answer.frames) {
      requireThat(part && typeof part.delta === 'object' && part.delta !== null, 'scenario', 'Missing SSE delta');
      await frame(part.delta, part.finish_reason ?? null, part.usage);
    }
    if (answer.end === 'disconnect') {
      // Give the peer a chance to consume the headers and partial SSE body.
      await new Promise(resolve => setImmediate(resolve));
      response.destroy();
    } else response.end(answer.end === 'eof' ? undefined : 'data: [DONE]\n\n');
    return;
  }
  await frame({ role: 'assistant' });
  if (answer.tool) {
    const args = JSON.stringify(answer.args), half = Math.ceil(args.length / 2);
    await frame({ tool_calls: [{ index: 0, id: answer.callId, type: 'function', function: { name: wireToolName(answer.tool), arguments: args.slice(0, half) } }] });
    await frame({ tool_calls: [{ index: 0, function: { arguments: args.slice(half) } }] });
  } else await frame({ content: answer.text });
  await frame({}, answer.tool ? 'tool_calls' : 'stop', { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 });
  if (!response.destroyed) response.end('data: [DONE]\n\n');
}
