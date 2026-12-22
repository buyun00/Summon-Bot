export function segmentTranscriptUnits(messages) {
  const units = [];
  let i = 0;
  while (i < messages.length) {
    const msg = messages[i];
    if (msg?.role === 'assistant') {
      const callIds = new Set((msg.content || []).filter(part => part?.type === 'toolCall' && part.id).map(part => part.id));
      if (callIds.size > 0) {
        const group = [msg];
        const remaining = new Set(callIds);
        let j = i + 1;
        while (j < messages.length && messages[j]?.role === 'toolResult' && remaining.has(messages[j].toolCallId)) {
          group.push(messages[j]);
          remaining.delete(messages[j].toolCallId);
          j++;
        }
        units.push({
          kind: 'tool_group',
          messages: group,
          callIds: [...callIds],
          toolNames: [...new Set((msg.content || []).filter(part => part?.type === 'toolCall').map(part => part.name).filter(Boolean))],
          unfinished: remaining.size > 0,
        });
        i = j;
        continue;
      }
      units.push({ kind: 'assistant_text', messages: [msg] });
      i++;
      continue;
    }
    if (msg?.role === 'toolResult') {
      units.push({ kind: 'orphan_tool_result', messages: [msg], toolNames: [msg.toolName].filter(Boolean) });
      i++;
      continue;
    }
    const isEssential = Boolean(msg?.origin_event_ids?.length || msg?.runtime_fact || msg?.fork_public_event || msg?.room_input_pointer);
    units.push({ kind: isEssential ? 'essential' : 'other', messages: [msg] });
    i++;
  }
  return units;
}

export const ACTION_RECEIPT_TOOLS = new Set(['send', 'open_session', 'send_input', 'stop_session', 'update_task', 'save_file']);

export function transcriptUnitKey(unit) {
  if (!unit) return null;
  if (unit.kind === 'tool_group') {
    if (Array.isArray(unit.callIds) && unit.callIds.length) return `tg:${unit.callIds.join(',')}`;
    const first = unit.messages?.[0];
    return `tg:${first?.timestamp || 0}:${(unit.toolNames || []).join(',')}`;
  }
  if (unit.kind === 'orphan_tool_result') {
    const first = unit.messages?.[0];
    return `otr:${first?.toolCallId || first?.timestamp || 0}`;
  }
  const first = unit.messages?.[0];
  if (first?.runtime_fact && typeof first?.content?.[0]?.text === 'string' && first.content[0].text.startsWith('{"type":"call_result"')) {
    try {
      const parsed = JSON.parse(first.content[0].text);
      if (parsed?.call_id) return `cf:${parsed.call_id}`;
    } catch {}
    const orig = Array.isArray(first.origin_event_ids) && first.origin_event_ids.length ? first.origin_event_ids.join(',') : (first.timestamp || 0);
    return `cf:${orig}`;
  }
  return null;
}
