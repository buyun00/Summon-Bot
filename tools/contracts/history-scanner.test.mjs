import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os, { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { zstdCompressSync } from 'node:zlib';

const synthetic = 'password=fixture-only-value';
const masked = 'password=[redacted]';
const lines = (...items) => items.map(item => JSON.stringify(item)).join('\n{invalid\n');

function write(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
  return file;
}

function database(file, setup) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try { setup(db); } finally { db.close(); }
}

async function fixture(t) {
  const home = mkdtempSync(join(os.tmpdir(), 'history-contract-'));
  const codex = join(home, 'codex-custom');
  const claude = join(home, 'claude-custom');
  const cwd = join(home, 'sample repo');
  const env = { HOME: home, USERPROFILE: home, CODEX_HOME: codex, CLAUDE_CONFIG_DIR: claude, GROK_HOME: join(home, 'grok') };
  const previous = Object.entries(env).map(([key]) => [key, process.env[key]]);
  Object.assign(process.env, env);
  // AGY uses the named node:os export directly, including on Windows.
  const mockHome = t.mock.method(os, 'homedir', () => home);
  syncBuiltinESMExports();
  t.after(() => {
    mockHome.mock.restore();
    syncBuiltinESMExports();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  assert.equal(homedir(), home);
  mkdirSync(cwd);
  const scanner = await import('../../capabilities/platform/local-history-scanner.mjs');
  return { home, codex, claude, cwd, ...scanner };
}

function agyIndex(home, kind, cwd, time) {
  const path = join(home, '.gemini', kind, 'conversation_summaries.db');
  database(path, db => {
    db.exec('CREATE TABLE conversation_summaries(conversation_id, title, preview, step_count, last_modified_time, workspace_uris, parent_conversation_id, nesting_depth, last_user_input_time)');
    const insert = db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, NULL, 2, ?, ?, ?, ?, NULL)');
    const uris = JSON.stringify([home, pathToFileURL(cwd).href]);
    insert.run('shared', kind + ' ' + synthetic, time, uris, null, 0);
    insert.run('child', 'hidden', time, uris, 'shared', 1);
    if (kind === 'antigravity-cli') {
      db.exec('CREATE TABLE conversations_fts(conversation_id, title, workspace, chunk_index, user_body, assistant_body, last_modified_time)');
      const chunk = db.prepare("INSERT INTO conversations_fts VALUES ('shared', NULL, NULL, ?, ?, ?, ?)");
      chunk.run(1, 'follow up', '', time);
      chunk.run(0, synthetic, 'answer', time);
    }
  });
  return path;
}

test('history merges Codex and AGY workspaces, de-duplicates references and reads all ordered chunks', async t => {
  const { home, cwd, codex, quickPreview, readProjectDeep } = await fixture(t);
  const rollout = write(join(codex, 'custom.jsonl'), lines(
    { payload: { type: 'user_message', message: synthetic } },
    { payload: { type: 'agent_message', message: 'finished' } },
  ));
  write(join(cwd, 'package.json'), '{}');
  const doc = write(join(cwd, 'README.md'), 'doc');
  write(join(codex, 'AGENTS.md'), synthetic);
  write(join(codex, 'state_9.sqlite'), 'bad database');
  database(join(codex, 'state_10.sqlite'), db => {
    db.exec('CREATE TABLE threads(id, title, cwd, source, archived, created_at, updated_at, rollout_path)');
    const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, NULL, 1700000000, ?)');
    insert.run('manual', synthetic + '\nextra', cwd, 'cli', 1, rollout);
    insert.run('auto', 'hidden', cwd, 'exec', 0, null);
    insert.run('nested', 'hidden', cwd, '{"subagent":1}', 0, null);
    insert.run('job', 'summon-exec task', cwd, 'cli', 0, null);
  });
  agyIndex(home, 'antigravity', cwd, 1700000001);
  const ftsPath = agyIndex(home, 'antigravity-cli', cwd, 1700000002000);
  const preview = quickPreview();
  assert.deepEqual(preview.tools.map(tool => tool.id), ['codex', 'agy']);
  assert.deepEqual(preview.tools[0].details, {
    source_backend: 'state_db', total_threads_all: 4, interactive_threads: 1,
    active_threads: 3, archived_threads: 1, archived_rollout_files: 0,
  });
  assert.deepEqual(preview.tools[1].details, {
    desktop_summaries: 1, cli_summaries: 1, brain_only: 0, with_workspace_count: 1,
  });
  assert.equal(preview.total_count, 2);
  assert.equal(preview.total_projects, 1);
  assert.deepEqual(preview.projects, [{
    id: 'proj:sample repo', name: 'sample repo', kind: 'directory', cwd, tech_stack: ['Node.js/JS'],
    session_count: 2, last_active_at: '2023-11-14T22:13:22.000Z', sources: ['codex', 'agy'],
    sample_titles: [masked, 'antigravity ' + masked], activity: 'frequent', session_refs: ['codex:manual', 'agy:shared'],
  }]);
  assert.deepEqual(preview.global_rules, [{ source: 'codex', path: join(codex, 'AGENTS.md'), chars: synthetic.length }]);
  const deep = readProjectDeep(preview.projects);
  assert.equal(deep.global_rules[0].content, masked);
  const entry = deep.projects[0];
  assert.deepEqual(entry.docs, [{ file: 'README.md', path: doc, size: 3 }]);
  assert.deepEqual(entry.session_excerpts.map(e => e.source), ['codex:manual', 'agy:shared']);
  const [codexLog, agyLog] = entry.session_excerpts;
  assert.equal(codexLog.file_path, rollout);
  assert.deepEqual(codexLog.turns.map(turn => turn.text), [masked, 'finished']);
  assert.deepEqual(agyLog.coverage, {
    bidirectional: true, has_agent_body: true, file_path: ftsPath, chunk_count: 2, truncated: false, read_range: 'all_chunks',
  });
  assert.deepEqual(agyLog.turns.map(turn => [turn.chunk_index, turn.role, turn.text]), [
    [0, 'user', masked], [0, 'assistant', 'answer'], [1, 'user', 'follow up'],
  ]);
  assert.doesNotMatch(JSON.stringify(deep), /fixture-only-value/);
});

test('history recovers from malformed Codex state, skips automation and respects archive and credential boundaries', async t => {
  const { codex, cwd, quickPreview, readProjectDeep } = await fixture(t);
  write(join(codex, 'state_11.sqlite'), 'invalid');
  write(join(codex, 'session_index.jsonl'), lines(
    { id: 'missing', cwd }, { id: 'auto', source: 'exec' }, { id: 'task', title: 'summon-exec job' },
    { id: 'manual', thread_name: 'selected', cwd }, { id: 'broken', cwd },
  ));
  const long = 'abc'.repeat(20000);
  write(join(codex, 'archived_sessions', 'manual.jsonl.zst'), zstdCompressSync(Buffer.from(lines(
    { role: 'user', content: '<environment_context>ignore' },
    { role: 'user', content: [{ input_text: long }, { type: 'thinking', text: 'hidden' }] },
    { role: 'assistant', content: [{ output_text: synthetic }] },
  ))));
  write(join(codex, 'sessions', 'manual.jsonl'), lines({ role: 'user', content: 'stale' }));
  write(join(codex, 'sessions', 'broken.jsonl.zst'), 'bad');
  write(join(codex, 'sessions', 'secrets', 'missing.jsonl'), 'ignored');
  const preview = quickPreview({ sources: ['CODEX'] });
  assert.deepEqual(preview.tools[0].details, { source_backend: 'session_index', archived_rollout_files: 1 });
  assert.deepEqual(preview.projects[0].session_refs, ['codex:broken', 'codex:manual', 'codex:missing']);
  const [entry] = readProjectDeep(preview.projects).projects;
  assert.deepEqual(entry.missing_sources, [{ source: 'codex:missing', reason: 'rollout_file_not_found' }]);
  const [broken, manual] = entry.session_excerpts;
  assert.equal(broken.coverage.read_range, 'missing');
  assert.deepEqual(manual.turns.map(turn => turn.text), [long, masked]);
  assert.equal(manual.coverage.total_messages, 2);
  assert.equal(manual.coverage.truncated, false);
});

test('history scopes Claude reads, falls back to AGY artifacts and explains missing references', async t => {
  const { home, claude, codex, quickPreview, readProjectDeep } = await fixture(t);
  write(join(codex, 'AGENTS.md'), 'unselected');
  write(join(claude, 'CLAUDE.md'), synthetic);
  for (const [i, file] of ['a', 'b', 'c'].entries()) {
    const path = write(join(claude, 'projects', 'fixture--history', file + '.jsonl'), lines(
      { message: { role: 'user', content: file } },
      { message: { role: 'assistant', content: [{ type: 'tool_use', text: 'hidden' }, { text: synthetic }] } },
    ));
    utimesSync(path, 1700000000, 1700000000 + i);
  }
  write(join(claude, 'projects', 'cache', 'other.jsonl'), 'ignored');
  const brain = join(home, '.gemini', 'antigravity', 'brain');
  write(join(brain, 'artifact', 'notes.md'), '# Notes\n' + synthetic);
  write(join(brain, 'secrets', 'hidden.md'), 'ignore');
  const preview = quickPreview({ sources: ['CLAUDE-CODE', 'agy'] });
  assert.deepEqual(preview.tools.map(tool => tool.id), ['claude-code', 'agy']);
  assert.equal(preview.tools[1].details.brain_only, 1);
  const topic = preview.projects.find(p => p.sources.includes('claude-code'));
  assert.equal(topic.name, 'history');
  assert.equal(topic.session_count, 3);
  const deep = readProjectDeep(preview.projects);
  assert.deepEqual(deep.global_rules.map(rule => rule.content), [masked]);
  const logs = deep.projects.flatMap(p => p.session_excerpts);
  const artifact = logs.find(e => e.source === 'agy:artifact/notes.md');
  assert.equal(artifact.turns[0].text, '# Notes\n' + masked);
  assert.equal(artifact.coverage.bidirectional, false);
  const selected = readProjectDeep([{ session_refs: ['agy:artifact', ...topic.session_refs] }], {
    sources: ['claude-code'], includeGlobalRules: false,
  });
  assert.deepEqual(selected.global_rules, []);
  assert.deepEqual(selected.projects[0].session_excerpts.map(e => e.turns.map(turn => turn.text)), [['c', masked], ['b', masked]]);
  const [missing] = readProjectDeep([{ session_refs: ['agy:absent', 'claude-code:absent'] }]).projects;
  assert.deepEqual(missing.missing_sources, [
    { source: 'agy:absent', reason: 'agy_fts_and_brain_unavailable' },
    { source: 'claude-code:absent', reason: 'project_dir_not_found' },
  ]);
});
