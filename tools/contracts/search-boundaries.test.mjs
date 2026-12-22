import assert from 'node:assert/strict';
import test from 'node:test';
import { createSearchEvidenceCollector, extractPlainTextUrls, isXPostUrl } from '../../capabilities/services/web-search-protocols.mjs';
import { runWebSearch } from '../../capabilities/services/web-search.mjs';
import { extractAcpModelsFromSession } from '../../capabilities/engines/acp-bridge.mjs';
import { readProjectDeep } from '../../capabilities/platform/local-history-scanner.mjs';

test('search evidence keeps call identity through streaming and excludes duplicate text URLs', () => {
  const evidence = createSearchEvidenceCollector();
  const url = 'https://example.org/a';
  const item = { type: 'web_search_call', id: 'r', action: { query: 'news', sources: [{ url }] } };
  evidence.observeStreamEvent({ type: 'response.output_item.added', item });
  assert.equal(evidence.finalize().evidence_status, 'tool_incomplete');
  evidence.observeResponse({ output: [{ ...item, status: 'completed' }] });
  const result = evidence.finalize(url + ' https://example.org/b');
  assert.equal(evidence.hasExecuted(), true);
  assert.equal(result.evidence_status, 'verified_with_sources');
  assert.deepEqual(result.tool_calls.map(c => c.query), ['news']);
  assert.deepEqual(result.structured_citations.map(c => c.url), [url]);
  assert.deepEqual(result.text_urls, ['https://example.org/b']);
});

test('X evidence rejects unrelated web calls, text-only citations and failed calls', () => {
  const e = createSearchEvidenceCollector({ source: 'x' });
  const url = 'https://x.com/person/status/123';
  e.observeResponse({ output: [{ type: 'web_search_call', status: 'completed' }] });
  assert.equal(e.finalize(url).evidence_status, 'unverified_text_only');
  assert.equal(isXPostUrl(url), true);
  assert.deepEqual(extractPlainTextUrls(url), [url]);
  e.observeResponse({ output: [{ type: 'x_search_call', status: 'failed', error: 'failed' }] });
  assert.equal(e.finalize().evidence_status, 'tool_error');
  assert.equal(e.hasExecuted(), false);
});

test('search validates arguments before reading the model catalog', async () => {
  for (const args of [{ query: ' ' }, { query: 'q', url: 'file:///x' }, { query: 'a'.repeat(501) }]) {
    await assert.rejects(runWebSearch({}, args), { code: 'invalid_arguments' });
  }
  const error = await runWebSearch({}, { query: ' q ', source: 'x' });
  assert.deepEqual([error.code, error.query, error.source, error.tool_executed], ['no_model_catalog', 'q', 'x', false]);
});

test('empty local project selection reads no global rules', () => {
  const result = readProjectDeep([], { sources: ['none'], includeGlobalRules: false });
  assert.deepEqual(result.projects, []);
  assert.deepEqual(result.global_rules, []);
});

test('ACP model configuration takes priority over duplicate legacy names', () => {
  const models = extractAcpModelsFromSession({
    configOptions: [{ category: 'model', options: [{ value: 'm', name: 'Choice' }] }],
    models: { availableModels: [{ id: 'm', name: 'Other' }, 'second'] },
  });
  assert.deepEqual(models, [{ id: 'm', name: 'Choice' }, { id: 'second', name: 'second' }]);
});
