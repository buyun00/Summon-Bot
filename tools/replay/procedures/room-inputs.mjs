import { content, facts, tool } from '../protocol.mjs';
import { requireThat } from '../scenarios.mjs';

export async function routeInputs(run, request, pick) {
  const batch = facts(request.messages).findLast(f => f.type === 'fast_read_batch');
  requireThat(batch?.pending_message_ids?.length, 'behavior', 'Missing fast-read batch');
  const items = [];
  for (const id of batch.pending_message_ids) {
    const msg = await run.api.get('/events/' + encodeURIComponent(id));
    items.push({ message_id: id, route: pick(msg, batch) ? 'main' : 'quiet' });
  }
  return { text: JSON.stringify({ items }) };
}

export function toolResult(request, call, name) {
  const issued = request.messages.flatMap(m => m.role === 'assistant' ? m.tool_calls || [] : [])
    .find(t => t.id === call && t.function?.name === name);
  const result = request.messages.findLast(m => m.role === 'tool' && m.tool_call_id === call);
  requireThat(issued && result, 'behavior', 'Missing matching SDK tool response for ' + name + '/' + call);
  return content(result).join('\n');
}

export function receiptText(receipt) {
  const output = receipt?.result?.output;
  return typeof output === 'string' ? output : output?.text;
}

export function say(request, text, fields = {}) {
  return tool('send', { message: { text, end_turn: true, ...fields } }, request);
}

export async function roomHistory(api, id) {
  return (await api.get('/rooms/' + encodeURIComponent(id) + '/messages?limit=100')).messages;
}
