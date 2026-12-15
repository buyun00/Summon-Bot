import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const folder = new URL('../../android/app/src/main/java/org/lin0/relay/', import.meta.url);
const files = readdirSync(folder).filter(n => /^Store\w*\.kt$/.test(n))
  .map(name => readFileSync(new URL(name, folder), 'utf8'));

function ordered(...parts) {
  const candidates = files.filter(file => file.includes(parts[0]));
  assert.ok(candidates.some(file => {
    let position = 0;
    return parts.every(part => {
      const i = file.indexOf(part, position);
      position = i + part.length;
      return i >= 0;
    });
  }), parts.join(' -> '));
}

test('disconnect captures the outgoing connection and announces hidden before resetting jobs', () => {
  ordered('val outgoingClient = client', 'val wasReady = protocolReady', 'presence_hidden_at_v1',
    'outgoingClient.requestJson(', '/api/presence/transition', 'Str("hidden")',
    'connectionGeneration++', 'foreground = false', 'streamJob?.cancel()');
});

test('refresh discards responses from a replaced client or node before applying snapshots', () => {
  ordered('val nodes = withContext(Dispatchers.IO) { api.hubNodes() }',
    'if (connection != connectionGeneration || node != nodeGeneration) return', 'hubNodes = nodes',
    'val startup = withContext(Dispatchers.IO) { activeApi.bootstrap() }',
    'if (connection != connectionGeneration || node != nodeGeneration) return', 'acceptStartup(startup)',
    'val requestedVersions = roomVersions.toMap()', 'activeApi.requestJson("/api/state")',
    'if (connection != connectionGeneration || node != nodeGeneration) return',
    'if (requestedEpoch != historyEpoch && epoch != historyEpoch)');
});

test('room refresh checks cursor and epoch before adopting late pages and removes staged data only after saving', () => {
  ordered('val previousTasks = taskSnapshots[id]', '?taskSync=1&cursor=', '&sinceTask=',
    'if (connection != connectionGeneration || node != nodeGeneration) return',
    'if (older && (cursor != cursors[id] || requestedEpoch != historyEpoch)) return',
    'val confirmed = page.filter(SummonMessage::isOwn)', 'pendingMessages = pendingMessages.filterNot',
    'if (staged.isNotEmpty() && persistComposer()) staged.forEach(::discardStagedAttachment)');
});

test('outbox checks receipts before uploading and rejects a foreign confirmation', () => {
  ordered('if (!persistComposer()) throw', 'if (queryFirst)', '/receipt?clientId=', 'if (error.status != 404) throw error',
    'for (file in message.attachments)', 'submittingMessage = true', 'api.requestJson(path, "POST", body, id)');
  ordered('message.clientId != id || message.roomId != item.roomID || !message.isOwn || message.id.isEmpty()',
    'status = "sent"', 'if (persistComposer()) item.message.attachments.forEach(::discardStagedAttachment)');
});

test('sensitive answers remain redacted and invite codes are withheld from summaries', () => {
  ordered('val secret = q["mode"].string == "secret"', 'fields[key] = if (secret) raw else trimmed',
    'if (!secret && !inviteCode) visibleValues += trimmed', 'secret -> put("redacted", SummonJson.Bool(true))');
  ordered('if (key in submittingSecrets) return@async', 'origin.requestJson("/api/secrets/deliver"',
    'if (connection != connectionGeneration) return@async', 'secretDelivery = SummonJson.Obj(receipt)',
    'if (connection == connectionGeneration) submittingSecrets = submittingSecrets - key');
});
