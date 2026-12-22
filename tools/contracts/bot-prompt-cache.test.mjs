import assert from 'node:assert/strict';
import test from 'node:test';
import { injectReadImages } from '../../bot/src/agent/model-images.mjs';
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

test('read images stay append-only through eight, fold to four and remain folded after resume', async () => {
  const calls = Array.from({ length: 10 }, (_, i) => ({
    model_call_id: 'read-' + i, tool: 'read', state: 'completed', result: { content_status: 'image', id: i },
  }));
  const job = fixture(calls);
  const engine = { platform: { files: { modelImage: async result => ({ type: 'image', data: result.id }) } } };
  const messages = calls.map(call => ({
    role: 'toolResult', toolName: 'read', toolCallId: call.model_call_id, details: call.result, content: [],
  }));
  async function read(count, expected) {
    const images = [];
    const result = await injectReadImages(engine, { ...job }, messages.slice(0, count), images);
    assert.deepEqual(images.map(item => item.id), expected);
    return result;
  }
  await read(8, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(job.inbox.run().folded_image_call_ids, undefined);
  const folded = await read(9, [5, 6, 7, 8]);
  assert.deepEqual(job.inbox.run().folded_image_call_ids, calls.slice(0, 5).map(c => c.model_call_id));
  assert.equal(folded[0].content[0].type, 'text');
  const resumed = await read(10, [5, 6, 7, 8, 9]);
  assert.deepEqual(resumed.slice(0, 9), folded);
});
