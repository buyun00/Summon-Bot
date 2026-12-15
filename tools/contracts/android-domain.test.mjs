import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const directory = new URL('../../android/app/src/main/java/org/lin0/relay/', import.meta.url);
const source = readdirSync(directory).filter(file => file.endsWith('.kt'))
  .map(file => readFileSync(new URL(file, directory), 'utf8')).join('\n');

test('room playbook preserves edits on refresh and re-reads after a write conflict', () => {
  assert.match(source, /LaunchedEffect\(roomID, store\.protocolReady, room\?\.isProjectPlaybookRoom\)/);
  assert.match(source, /if \(preserveDirty && dirty\) return/);
  assert.match(source, /LaunchedEffect\(playbookRevision\)[\s\S]{0,250}loadPlaybook\(silent = true, preserveDirty = true\)/);
  assert.match(source, /"expected_mtime_ms" to SummonJson\.Num\(it\)[\s\S]{0,190}store\.request\(playbookPath, "PUT"/);
  assert.match(source, /failure\.status == 409[\s\S]{0,100}loadPlaybook\(silent = true, preserveDirty = false\)/);
});

test('bot and room webhooks reload when protocol readiness changes', () => {
  assert.equal(source.match(/LaunchedEffect\(botID, store\.protocolReady\)/g)?.length, 2);
  assert.match(source, /LaunchedEffect\(roomID, store\.protocolReady\)\s*\{\s*if \(store\.protocolReady\) reload\(\)/);
  assert.match(source, /store\.updateRoomWebhook\(roomID, hook\.id, enabled\)\s*reload\(\)/);
  assert.match(source, /store\.deleteRoomWebhook\(roomID, hook\.id\)\s*reload\(\)/);
});

test('field commands refresh diagnostics only after their mutation', () => {
  for (const action of ['confirm', 'pause', 'resume', 'revoke']) {
    const pair = 'store.actOnMandate(id, "' + action + '", version) store.loadFieldOverview()';
    assert.ok(source.replace(/\s+/g, ' ').includes(pair), action);
  }
});

test('subscription polling follows login identity and state and cancels with composition', () => {
  assert.match(source, /LaunchedEffect\((?:\w+\.)?login\["id"\]\.stringValue, (?:\w+\.)?login\["status"\]\.stringValue\)/);
  assert.match(source, /while \(isActive\)\s*\{\s*delay\(2000\)[\s\S]{0,300}result\["status"\]\.stringValue !in listOf\("starting", "waiting"\)/);
  assert.match(source, /result\["status"\]\.stringValue == "completed"[\s\S]{0,60}reload\(\)[\s\S]{0,300}CancellationException\) throw e/);
  assert.match(source, /LaunchedEffect\(store\.hostExperienceRevision\)[\s\S]{0,200}reloadHostExperience\(preserveDirty = true\)/);
});

test('route edits preserve merge semantics and the split between connection and model', () => {
  assert.match(source, /choiceKey\.split\("\|\|", limit = 2\)/);
  assert.match(source, /"thinking_level" to SummonJson\.Null/);
  assert.match(source, /"roleRouting" to SummonJson\.Obj\(next\), "merge" to SummonJson\.Bool\(true\)/);
});

test('resource pagination retains the current cursor only when appending', () => {
  assert.match(source, /LaunchedEffect\(path, store\.protocolReady\)/);
  assert.match(source, /store\.executionPage\(path, if \(more\) (?:\w+\.)?nextCursor else null\)/);
  assert.match(source, /if \(append\) (?:\w+\.)?pages\.lastOrNull\(\)\?\.get\("next_cursor"\)\?\.string else null/);
  assert.match(source, /next\["next_cursor"\]\.string != cursor \|\| next\["output_page"\]\["text"\]\.stringValue\.isNotEmpty\(\)/);
});

test('execution control checks identity and version and reuses pending request IDs', () => {
  assert.match(source, /val version = (?:\w+\.)?detail\["control_version"\]\.int \?: return/);
  assert.match(source, /execution != ref \|\| (?:\w+\.)?busy \|\| !store\.protocolReady/);
  assert.match(source, /pending\?\.takeIf \{ it\.kind == kind && it\.body == body \} \?: ExecutionRequest\(kind, body, SummonStore\.newID\(\)\)/);
  assert.match(source, /"POST", request\.body, request\.id/);
  assert.match(source, /"unknown", "prepared", "not_submitted", "failed", "unsupported"/);
});
