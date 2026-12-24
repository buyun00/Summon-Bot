import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPersistedFoldWatermark, pruneOversizedTranscript } from '../../bot/src/context/room-history.mjs';

function fixture(calls = []) {
  let record = { id: 'run' };
  const inbox = {
    calls: () => calls,
    run: () => structuredClone(record),
    putRun: values => { record = structuredClone({ ...record, ...values }); },
  };
  return { runId: record.id, inbox };
}

test('a resumed run reuses the exact compacted prefix while appending new tool exchanges', () => {
  const job = fixture();
  const exchange = id => [
    { role: 'assistant', content: [{ type: 'toolCall', id, name: 'read', arguments: { path: id } }] },
    { role: 'toolResult', toolName: 'read', toolCallId: id, content: [{ type: 'text', text: id.repeat(3000) }] },
  ];
  const original = ['a', 'b', 'c', 'd', 'e'].flatMap(exchange);
  const first = pruneOversizedTranscript(job, structuredClone(original), [], 1);
  assert.equal(first.pruneMeta.stage, 1);
  assert.equal(JSON.parse(first.transcript[1].content[0].text).compacted_tool_result, true);
  assert.deepEqual(first.transcript.slice(2), original.slice(2));
  const next = exchange('f');
  const resumed = applyPersistedFoldWatermark({ ...job }, [...original, ...next]);
  assert.equal(resumed.foldedAny, true);
  assert.deepEqual(resumed.messages, [...first.transcript, ...next]);
});
