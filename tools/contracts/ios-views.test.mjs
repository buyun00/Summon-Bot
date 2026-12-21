import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

// One app target. Look up types instead of pinning UI behavior to a file layout.
const folder = new URL('../../ios/Summon/Views/', import.meta.url);
const sources = readdirSync(folder).filter(name => name.endsWith('.swift'))
  .map(name => readFileSync(new URL(name, folder), 'utf8').replaceAll('\r', ''));
const views = sources.join('\n');

function block(marker, source = views) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, marker);
  const indent = source.slice(source.lastIndexOf('\n', start) + 1, start).match(/^ */)[0];
  const end = source.indexOf('\n' + indent + '}', start);
  assert.ok(end > start, marker);
  return source.slice(start, end);
}

function sequence(source, ...fragments) {
  let last = 0;
  for (const fragment of fragments) {
    const pos = source.indexOf(fragment, last);
    assert.ok(pos !== -1, 'Missing or out of order: ' + fragment);
    last = pos + fragment.length;
  }
}

test('detail forms keep async bot permissions separate from bot settings and avatar limits', () => {
  const bot = block('struct BotDetailsView:');
  sequence(block('func reload(', bot), 'async let latest', 'async let policy', 'async let catalog', 'async let locations',
    'try? await policy', 'selectedModels = Set(', 'selectedWorkspaces = Set(', 'try? await catalog', 'try? await locations',
    'try await latest', 'if current == nil { populate(value) }', 'current = value');
  sequence(block('func saveAccess(', bot), 'access["revision"].int', 'method: "PATCH"', 'selectedModels.sorted()', 'selectedWorkspaces.sorted()');
  sequence(block('func loadAvatar(', bot), 'defer { photo = nil }', 'item.loadTransferable', '256 / max(', 'png.base64EncodedString().count <= 390_000', 'avatar.image =');
  sequence(block('func hiddenGrants(', bot), 'Set(records.compactMap', '!visible.contains($0)', '.sorted()');
});

test('webhook tokens use the server URL first and clear all copyable values on dismissal', () => {
  const hooks = block('struct RoomWebhooksView:');
  sequence(hooks, 'createdToken = nil', 'createdURL = nil', 'createdCurl = nil');
  sequence(hooks, 'webhookID: item.id, rotate: true', 'createdToken = res["token"].string',
    'createdURL = res["hub_url"].string ?? url', 'createdCurl = res["curl_example"].string', 'await reload()');
  sequence(hooks, 'store.createRoomWebhook(', 'newBotID.isEmpty ? nil : newBotID', 'createdToken = res["token"].string',
    'res["short_path"].string ?? res["ingest_path"].string', 'res["hub_url"].string ?? (base.isEmpty ? fallbackPath : base + fallbackPath)',
    'showCreate = false', 'await reload()');
  sequence(hooks, 'editBotID.isEmpty ? nil : editBotID', 'includeBotID: true', 'pushApns: editPushApns', 'editingItem = nil', 'await reload()');
});

test('project playbook protects unsaved edits except on explicit conflict refresh', () => {
  const details = block('struct RoomDetailsView:');
  sequence(details, 'store.roomMemoryRevisions[roomID]', 'store.roomMemoryRevisions[""]');
  sequence(block('func applyPlaybookResponse(', details), 'playbookText != playbookSavedText', 'if preserveDirty && dirty', 'return',
    'playbookMtimeMs =', 'playbookSavedText = serverContent', 'playbookText = serverContent');
  sequence(block('func savePlaybook(', details), 'guard store.protocolReady, playbookLoaded, !playbookSaving',
    'let expected = playbookMtimeMs', 'defer { playbookSaving = false }', 'body["expected_mtime_ms"]', 'method: "PUT"',
    'applyPlaybookResponse(saved, preserveDirty: false)', '!Task.isCancelled', 'http(409,', 'await loadPlaybook(silent: true, preserveDirty: false)');
  sequence(details, '.onChange(of: playbookRevisionToken)', 'await loadPlaybook(silent: true, preserveDirty: true)');
});

test('field overview respects mandate states, versions and the adopted room callback order', () => {
  const field = block('struct FieldOverviewSheetView:');
  for (const [status, action] of [['draft', 'confirm'], ['active', 'pause'], ['paused', 'resume']]) {
    sequence(field, 'if status == "' + status + '"', 'busyID = id', 'defer { busyID = nil }',
      'store.actOnMandate(id, action: "' + action + '", version: version)', 'await store.loadFieldOverview()');
  }
  sequence(field, 'if status == "draft" || status == "active" || status == "paused"', 'action: "revoke", version: version');
  sequence(field, 'action: "adopt"', 'if let roomID, let onOpenRoom', 'dismiss()', 'onOpenRoom(roomID)');
  sequence(field, '["quiet_hours"]["start"].string ?? "23:00"', '["quiet_hours"]["end"].string ?? "08:00"');
});

test('execution paging handles cancellation and engine and workspace records load together', () => {
  const list = block('struct SummonObjectList:');
  sequence(block('func reload(', list), 'guard store.protocolReady, !loading', 'defer { loading = false }',
    'store.executionPage(path, cursor: more ? nextCursor : nil)', 'guard !Task.isCancelled', 'items = (more ? items : [])',
    'nextCursor =', 'async let enginesRes', 'async let workspaces', 'try await (enginesRes, workspaces)');
  const overview = block('struct WorkspaceOverviewList:');
  sequence(block('func ensureBotDetails(', overview), 'botDetails[botID] == nil', '!loadingBotIDs.contains(botID)', 'loadingBotIDs.insert(botID)',
    'defer { loadingBotIDs.remove(botID) }', 'await store.fetchBot(botID)');
  sequence(block('func reload(', overview), 'guard !Task.isCancelled', 'executions = (more ? executions : [])', 'if !more', 'store.list("/api/files")', 'botDetails = [:]');
});

test('file append rejects revision mismatch before updating content or cursor', () => {
  const file = block('struct SummonFileView:');
  sequence(block('func load(', file), 'previousRevision = value["revision"].int', 'if append, let cursor', 'if let rev = selectedRevision',
    'queryItems.joined(separator: "&")', 'if append && page["revision"].int != previousRevision', 'http(409,',
    'value = page', 'cursor = page["next_cursor"].string', 'text = (append ? text : "")');
  sequence(file, 'store.attachmentFileURL(attachment)', 'store.downloadFile(id: ref.id', 'revision: selectedRevision)');
});

test('execution command retries keep the request ID only for identical target and payload', () => {
  const exec = block('struct SummonExecutionView:');
  sequence(block('func command(', exec), 'execution == ref', 'detail["control_version"].int', 'if kind == "stop", let scope',
    'body["scope"]', 'body["request_id"]', '$0.kind == kind && $0.body == payload', 'SummonStore.newID()', 'pendingCommand = request',
    'clientID: request.id', '["unknown", "prepared", "not_submitted", "failed", "unsupported"]', 'pendingCommand = nil',
    'stopResults = result["targets"].array ?? result["results"].array', 'await store.read(ref)', 'logPages = [next]');
  sequence(exec, 'scope: "target"', 'scope: "target_and_owned_calls"');
});

test('wakeup editors preserve millisecond precision, event reference pairs and revisions', () => {
  const wake = block('func save(', block('struct SummonWakeupEditor:'));
  sequence(wake, 'case "time":', 'initial == interval ? stored.map(Double.init)', '($0 * 60_000).rounded()',
    'milliseconds >= 1000, milliseconds <= 9_007_199_254_740_991', 'rule["scope"]["kind"].string != "room"',
    'guard type.isEmpty == id.isEmpty', 'item["revision"].int', 'body["revision"]', '"/api/wakeups"');
});

test('quota slots prefer selected tank identifiers and fall back to at most two tanks', () => {
  sequence(block('func modelQuotaSidebarSlots('), 'guard !tanks.isEmpty', 'summary["sidebarSlots"].array',
    '$0["id"].stringValue == tid', 'if resolved.count >= 2 { break }', 'if !resolved.isEmpty { return resolved }', 'tanks.prefix(2)',
    'tank["sidebarRole"]', 'tank["connectionIds"]', 'tank["engineIds"]');
  sequence(block('func sortSwiftEngines('), 'aAvail != bAvail', 'aInst != bInst', 'ra != rb', 'a["id"].stringValue < b["id"].stringValue');
});

test('iOS brand catalog matches model prefixes and keeps aliases separate from executor branding', () => {
  const brand = block('enum ModelBrandLibrary');
  sequence(brand, 'forResource: "ai-brands"', 'item["role"].stringValue == "executor"', 'catalog["models"]', 'catalog["aliases"]', 'catalog["hosts"]');
  const data = JSON.parse(readFileSync(new URL('../Resources/ai-brands.json', folder), 'utf8'));
  for (const [name, expected] of [['gpt-test', 'openai'], ['vendor/claude-test', 'claude'], ['api:gemini-test', 'gemini'], ['notgpt-test', undefined]]) {
    assert.equal(data.models.find(([pattern]) => new RegExp(pattern).test(name))?.[1], expected);
  }
  assert.equal(data.aliases.codex, 'openai');
});

test('model retry distinguishes a vision error from host experience conflict and protects dirty text', () => {
  const model = block('struct ModelSettingsView:');
  sequence(block('func run(', model), 'guard !busy', 'defer { busy = false }', '!Task.isCancelled', 'http(422,',
    '"vision_unsupported_for_chat"', '"vision_probe_inconclusive"', 'self.data = refreshed', 'self.draft = updated',
    'http(409,', 'await reloadHostExperience(preserveDirty: false)');
  sequence(block('func reloadHostExperience(', model), 'hostExperienceText != hostExperienceSavedText',
    'if preserveDirty && dirty', 'return', 'hostExperienceMtimeMs =', 'hostExperienceSavedText = content');
});

test('model defaults, connection identity and login polling stay ordered', () => {
  const model = block('struct ModelSettingsView:');
  sequence(block('func reload()', model), 'await reloadEnginesOnly()', 'if draft.object == nil', '$0["active"].bool == true',
    'chatTab = "codex"', 'chatTab = "grok"', 'chatTab = "api"', 'selectDraftForTab(chatTab)', 'await store.refreshModelUsage()');
  sequence(block('func save(', model), 'let ids = Set(', '"/api/model-settings/connections"', '!ids.contains(', 'draft = entry',
    'entry["kind"].stringValue != "api"', 'entry["configured"].bool != true', '/login"', 'store.refreshModelUsage(force: true)');
  sequence(block('func pollLogin(', model), '["starting", "waiting"]', 'while !Task.isCancelled', '.seconds(2)', 'await store.request(',
    'login = result', '== "completed"', 'try await reload()', 'break');
});

test('API form clears the key on appearance and removes derived fields from saved data', () => {
  const api = block('struct ModelApiCompactForm:');
  sequence(api, 'payload["kind"] = .string("api")', '"availableModels", "vision"', 'payload.removeValue(forKey: key)',
    '["contextWindow", "maxTokens"]', 'payload["thinkingLevel"] = level.isEmpty ? .null', 'save(.object(payload))');
  sequence(api, '.onAppear', 'fields = entry.object ?? [:]', 'fields["apiKey"] = .string("")',
    '"openai-compatible"', '"openai-completions"');
});

test('folder persistence scopes records by endpoint and keeps hidden and pinned sets exclusive', () => {
  const org = block('struct HomeOrganization:');
  sequence(block('func load(for endpoint:', org), 'endpoint.isEmpty ? "default" : endpoint', 'JSONDecoder().decode(HomeOrganization.self',
    'saved.collapsedFolderIDs.removeAll { $0 == defaultFolderID }');
  sequence(block('func save(for endpoint:', org), 'endpoint.isEmpty ? "default" : endpoint', 'persisted.collapsedFolderIDs.removeAll',
    'JSONEncoder().encode(persisted)', 'UserDefaults.standard.set');
  sequence(block('func togglePin(', org), 'hiddenKeys.removeAll', 'pinnedKeys.append(itemKey)');
  sequence(block('func setHidden(', org), 'pinnedKeys.removeAll', '!hiddenKeys.contains(itemKey)', 'hiddenKeys.append(itemKey)');
  sequence(block('func move(', org), 'folders[idx].keys.removeAll', 'if let folderID', 'folders[idx].keys.append(itemKey)');
});

test('conversation identities and search account for node, hidden rows, hub and system folders', () => {
  sequence(block('var allEntries:'), 'store.onlineNodes.count > 1', 'store.mixedGroupRooms', 'store.isConnected && sameNode',
    'multiOnline && !nodeID.isEmpty', '"room:\\(nodeID):\\(room.id)"', '$0.sortDate > $1.sortDate', 'localizedStandardCompare');
  sequence(block('var filteredEntries:'), 'return visibleEntries', '$0.title.localizedCaseInsensitiveContains', '$0.preview.localizedCaseInsensitiveContains');
  sequence(block('var nonHubProjectVisible:'), 'visibleEntries.filter', '!$0.isHub && !$0.isFocus');
  sequence(block('var pinnedEntries:'), 'guard trimmedQuery.isEmpty', 'nonHubProjectVisible.map',
    '!$0.isSystem && $0.room.isPinnedByPolicy', 'org.pinnedKeys.compactMap', '$0.isSystem || serverPinnedKeys.contains($0.key)',
    'return byLocalOrder + serverExtra');
  assert.ok(block('var defaultFolderEntries:').includes('!assigned.contains($0.key) && !$0.isSystem'));
  assert.ok(block('var systemFolderEntries:').includes('!assigned.contains($0.key) && $0.isSystem'));
});

test('notification routing rechecks the destination after switching nodes and clears only accepted routes', () => {
  sequence(block('func openEntry('), 'entry.nodeID != store.activeNodeID', 'await store.switchNode(entry.nodeID)', 'openRoom(entry.room.id)');
  sequence(block('func openNotification('), '!openingPush', '!store.onlineNodes.contains', 'guard store.protocolReady ||',
    'openingPush = true', 'defer', 'openingPush = false', 'openNotification()', 'await store.openPushRoom(id, nodeID: targetNode)',
    'destinationRoomID == id', 'destinationNodeID == targetNode', 'activeSheet = nil', 'path = [.room(id)]', 'destinationRoomID = nil', 'destinationNodeID = nil');
  sequence(views, '.onChange(of: store.settings.baseURL)', 'org = HomeOrganization.load(for: newURL)', '.onChange(of: org)', 'updated.save(for: store.settings.baseURL)');
});

test('shared view helpers resolve in every caller and keep summary precedence and truncation', () => {
  for (const name of ['executionTitle', 'executionReadableSummary', 'cleanSummaryLine', 'modelQuotaTanks', 'modelQuotaSidebarSlots']) {
    const marker = 'func ' + name + '(';
    const owners = sources.filter(source => source.includes(marker));
    assert.equal(owners.length, 1, name);
    if (sources.some(source => source !== owners[0] && source.includes(name + '('))) {
      assert.ok(!owners[0].includes('private ' + marker), 'Cross-file access to private ' + name);
    }
  }
  sequence(block('func executionReadableSummary('), 'status == "needs_input" || status == "awaiting_input"',
    'item["waiting_summary"].string ?? item["live_progress"].string', 'overviewLiveStatuses.contains(status)',
    'item["live_progress"].string ?? item["work_summary"].string', 'if status == "failed"', 'item["work_summary"].string ?? err',
    'item["work_summary"].string ?? item["last_output_summary"].string');
  sequence(block('func cleanSummaryLine('), 'guard !trimmed.isEmpty else { return fallback }',
    '["summary", "title", "message", "text", "result"]', 'clean.count > 100', 'clean.prefix(98)', 'trimmed.count > 100', 'trimmed.prefix(98)');
});
