import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

// Source contracts for native-only code. No simulator, URLSession, Keychain or app data.
const root = new URL('../../ios/', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8').replaceAll('\r', '');
function files(folder, pattern) {
  const directory = 'Summon/' + folder + '/';
  const names = readdirSync(new URL(directory, root)).filter(name => pattern.test(name));
  assert.ok(names.length);
  return names.map(name => read(directory + name)).join('\n');
}
const chat = files('Views', /^Chat.*\.swift$/);
const store = files('Store', /^Summon.*\.swift$/);

test('creating a group omits empty projects while updating it can explicitly detach the last project', () => {
  assert.match(body(store, 'func createConversationalGroup('), /attachedWorkspaceIDs: attachedWorkspaceIDs/);
  assert.match(body(store, 'func createRoom('), /if !cleanedAttached\.isEmpty \{\s*body\["attached_workspaces"\] = \.array\(cleanedAttached\.map/);
  assert.match(body(store, 'func updateRoom('), /if attachedWorkspaceIDs != currentIDs \{\s*changes\["attached_workspaces"\] = \.array\(attachedWorkspaceIDs\.map/);
});

function body(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, 'Missing ' + signature);
  const indent = source.slice(source.lastIndexOf('\n', start) + 1, start).match(/^ */)[0];
  const end = source.indexOf('\n' + indent + '}', start);
  assert.notEqual(end, -1, 'Missing close for ' + signature);
  return source.slice(start, end);
}
// Follow synchronous state changes at their call sites, whether inline or extracted.
function storeFlow(signature, ...transactions) {
  let flow = body(store, signature);
  for (const transaction of transactions) {
    const call = transaction + '(';
    if (flow.includes(call)) flow = flow.replace(call, () => body(store, 'func ' + call));
  }
  return flow;
}

function ordered(source, ...parts) {
  let from = 0;
  for (const part of parts) {
    const found = source.indexOf(part, from);
    assert.notEqual(found, -1, 'Missing or out of order: ' + part);
    from = found + part.length;
  }
}

test('Swift member functions close before the next declaration at their own indentation', () => {
  // A missing member brace can still parse as a nested function in Swift.
  for (const source of [store, chat]) {
    const method = /^    (?:(?:private|nonisolated|static|override) )*func \w+[^\n]*/gm;
    for (const declaration of source.matchAll(method)) {
      const firstLine = declaration[0];
      if (firstLine.endsWith('}')) continue;
      const end = source.indexOf('\n    }', declaration.index);
      assert.ok(end > declaration.index, firstLine);
      assert.doesNotMatch(source.slice(declaration.index + firstLine.length, end), method, firstLine);
    }
  }
});

test('iOS sources belong to the synchronized app group, with one environment owner', () => {
  const project = read('Summon.xcodeproj/project.pbxproj');
  ordered(project, 'isa = PBXFileSystemSynchronizedRootGroup;', 'path = Summon;', 'fileSystemSynchronizedGroups = (');
  assert.doesNotMatch(project.match(/membershipExceptions = \([\s\S]*?\);/)[0], /\.swift/);
  assert.match(read('Summon/SummonApp.swift'), /@State private var store = SummonStore\(\)/);
  assert.match(store, /@MainActor\s+@Observable\s+final class SummonStore/);
  assert.equal(chat.match(/struct ChatView: View/g).length, 1);
  assert.match(files('Views', /^Conversation.*\.swift$/), /ChatView\(roomID: id, onJumpRoom:/);
  for (const field of ['settings', 'drafts', 'pendingMessages', 'rooms', 'submittingSecrets', 'protocolReady']) {
    assert.ok(store.includes('private(set) var ' + field), field);
  }
});

test('chat timeline keeps room, message, quote and paging anchors independent', () => {
  ordered(chat, '.task(id: roomID)', 'await store.selectRoom(roomID)', 'store.ensureRoomActive(roomID)', 'store.deactivateRoom(roomID)');
  assert.ok(chat.includes('chatScrollTimeline.id(roomID)'));
  ordered(body(chat, 'func timelineRow('), '$0 >= 300', '(0...120).contains($0)', 'lastBotByTask[tid] == message.id', '.id(message.stableListID)');
  ordered(body(chat, 'var timelineRows:'), 'id: \\.element.stableListID', '.onScrollVisibilityChange(threshold: 0.3)', 'for meta in item.element.effectiveDeliveryMetas', 'store.noteVisibleDeliveryResult');
  ordered(chat, 'await store.loadRoom(roomID, older: true)', 'gesture == scrollGesture, !nearBottom', 'proxy.scrollTo(first, anchor: .top)');
  ordered(chat, '.onChange(of: quoteScrollID)', 'nearBottom = false', 'proxy.scrollTo(id, anchor: .center)', 'quoteScrollID = nil');
});

test('hub and prompt selection filter internal messages, answered prompts and archived rooms', () => {
  ordered(body(chat, 'var visibleMessages:'), 'msg.isInternalOnly', 'isLegacySupersededHubCard(msg)', 'hubFilter != "all"', 'msg.card?["kind"].string == hubFilter');
  ordered(body(chat, 'var answeredPromptIDs:'), 'includePending: false', 'msg.promptAnswer', 'msg.promptResponse?["prompt_message_id"]');
  ordered(body(chat, 'var unansweredStructuredPrompts:'), 'room?.isArchived != true', 'visibleMessages.reversed()', '!answered.contains(msg.id)', '["confirm", "permission", "secret"]');
  ordered(body(chat, 'var waitingUserTask:'), 'task.isWaiting', '!task.isGateLocked', 'task.effectiveRuntimeStatus == nil');
  assert.ok(chat.includes('MessagePromptCardView(message: msg, roomID: roomID, prompt: prompt).id(msg.id)'));
});

test('drawer associates live sessions, favors heavy runs, and gives the approval gate priority', () => {
  const drawer = body(chat, 'func buildWorkDrawerData(');
  ordered(drawer, 'roomWorkState?.live_executions ?? roomExecutions', '["kind"].string == "session"',
    'return lTime > rTime', '$0.isGateLocked', 'lockedTask == nil ?', 'ex["task_id"].string == task.id',
    'taskSessionSet.contains(rid)', 'boundSessionIDs.insert(rid)', '!heavy.isEmpty ? heavy : Array(items.prefix(1))',
    '!boundSessionIDs.contains(rid)', '!heavyLoose.isEmpty ? heavyLoose : unboundItems', 'goals.isEmpty && looseExecs.isEmpty');
  const statusSets = [...(chat + store).matchAll(/(?:liveExecutionStatuses|workingExecutionStatuses): Set<String> = \[([^\]]+)\]/g)];
  assert.equal(statusSets.length, 2);
  for (const [, statuses] of statusSets) {
    assert.deepEqual(JSON.parse('[' + statuses + ']'), ['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input']);
  }
});

test('execution answers key by reference, version and request and clear only on success', () => {
  ordered(body(chat, 'var executionPromptIdentity:'), '["kind"]', '["id"]', '["control_version"]');
  assert.match(chat, /ForEach\(chatData\.pendingInputExecutions, id: \\\.executionPromptIdentity\)/);
  assert.match(chat, /ForEach\(pendingRequests, id: \\\.pendingRequestID\)/);
  ordered(body(chat, 'func submitValue('), '!busy, !value.isEmpty', 'defer { busy = false }',
    'try await store.submitPendingExecutionInput', 'exec["control_version"].int ?? 1', 'request["request_id"].string ?? request["id"].string',
    'selectedChoice = ""', 'freeText = ""', 'catch', 'onError(');
  ordered(body(store, 'func submitPendingExecutionInput('), 'guard protocolReady', '"control_version"', 'body["request_id"]', '"/api/executions/input"', 'await refresh()');
});

test('attachments enforce selection, cancellation and storage boundaries on both paths', () => {
  assert.ok(chat.includes('maxSelectionCount: max(1, 8 - files.count)'));
  ordered(body(chat, 'func stageFiles('), 'files.count < 8', 'await store.attachmentStaging.stageAttachment', 'Task.isCancelled', 'settings.activeNodeID != store.activeNodeID',
    'store.attachmentStaging.discardStagedAttachment(file)', 'store.setDraftAttachments');
  ordered(body(chat, 'func stagePhotos('), 'files.count < 8', 'await item.loadTransferable', '!Task.isCancelled',
    'settings.activeNodeID == store.activeNodeID', 'compressionQuality: 0.88', 'store.attachmentStaging.stageAttachment', 'store.setDraftAttachments');
  ordered(body(store, 'func stageAttachment(fileURL:'), 'startAccessingSecurityScopedResource()', 'stopAccessingSecurityScopedResource()', '20 * 1024 * 1024', 'Data(contentsOf:');
  ordered(body(store, 'func stageAttachment(data:'), '20 * 1024 * 1024', 'stagingURL(id)', '.atomic, .completeFileProtectionUntilFirstUserAuthentication');
  assert.ok(body(store, 'func stagingURL(').includes('UUID(uuidString: id) != nil'));
});

test('media previews preserve query strings, unavailable files and separate thumbnail identities', () => {
  ordered(body(chat, 'static func extract(from message:'), 'att.isImage, let preview', 'preview.contains("?") ? "&" : "?"', 'id: "att:',
    'ref.kind == "workspace_file"', 'isImageFileName(fp)', 'basePath.contains("?") ? "&" : "?"', '"preview=1"', '"&thumb=1"', 'id: "ws:');
  ordered(body(store, 'func imageData('), '!path.contains("thumb=")', 'path.contains("?") ? "&" : "?"', 'apiClient().data(path: target)');
  assert.ok(chat.includes('.task(id: "\\(cacheKey):\\(store.protocolReady)")'));
});

test('mention parsing uses UTF-16 ranges, longest match, deduplication and a bounded query', () => {
  ordered(body(store, 'func findMatches('), '$0.name.utf16.count > $1.name.utf16.count', 'text as NSString',
    'ch == 0x0040 || ch == 0xFF20', '!isASCIIBeforeAt(', 'isBoundaryAfter(', 'NSRange(location: i, length: 1 + matchedLen)');
  ordered(body(store, 'func extractMentionIDs('), '!ids.contains(match.botID)', 'ids.append(match.botID)');
  ordered(body(store, 'func detectQuery('), 'min(max(0, caretLocation), ns.length)', 'caret - 25', 'ch == 0x3000', 'isASCIIBeforeAt(', 'range: NSRange(location: i, length: caret - i)');
  ordered(storeFlow('func sendMessage(', 'enqueueMessage'), 'SummonMentionParser.extractMentionIDs', '!resolvedMentions.contains(legacyID)', 'mentions: resolvedMentions');
});

test('secret inputs clear on submit and disappear, and model keys stay outside the vault', () => {
  const prompt = body(chat, 'struct MessagePromptCardView:');
  assert.match(prompt, /SecureField\(/);
  assert.ok(prompt.includes('.onDisappear { if kind == "secret" { customByQuestion.removeAll() } }'));
  ordered(body(prompt, 'func submit(overrideSelected:'), 'defer { localSubmitting = false }', 'if kind == "secret"',
    'customByQuestion.removeAll()', 'store.submitSecretPrompt', 'saveToVault && target != "model_api_key"', 'return',
    'item["redacted"] = .bool(true)', 'continue', 'item["custom_text"]');
  assert.ok(prompt.includes('guard kind != "secret", questions.count == 1'));
});

test('privacy pattern from Swift classifies supported English and Chinese metadata', () => {
  const pattern = store.match(/sensitiveMeta\.range\(of: #"(.*?)"#, options: \[\.regularExpression, \.caseInsensitive\]/);
  assert.ok(pattern);
  // Run the shared regex subset on synthetic ASCII and Chinese labels, without account data.
  const sensitive = new RegExp(pattern[1], 'iu');
  for (const label of ['API-Key', 'private_key', 'secret', 'Auth', 'token', 'pwd', 'certificate', '密钥', '密码', '令牌', '口令']) {
    assert.ok(sensitive.test(label), label);
  }
  for (const label of ['user_name', '模型名称', 'displayName', 'invite_code']) assert.ok(!sensitive.test(label), label);
  ordered(store, '|| looksSensitive', 'fields[key] = secret ? raw : trimmed', 'if !secret, !inviteCode', 'if secret { answer["redacted"]');
  ordered(storeFlow('func submitSecretPrompt(', 'beginSecretSubmission', 'endSecretSubmission'), 'submittingSecrets.insert(key)', 'submittingSecrets.remove(key)',
    '"/api/secrets/deliver"', '["target_kind", "target_label", "configured_keys", "detail"]', 'guard connection == connectionGeneration',
    'originIsLocal ?', 'await sendPromptResponse', 'originNodeID: owner', 'try await finishHubAuth');
});

test('connection generations isolate node switches and discard stale business replies', () => {
  ordered(body(store, 'func activateNode('), 'otherComposers[previous] = currentComposer()', 'nodeGeneration += 1',
    'activeRoomRefreshTask?.cancel()', 'clearServerState()', 'activeNodeID = id', 'client = baseClient.forNode(id)',
    'otherComposers.removeValue(forKey: id)', 'loadComposer(composer)', 'protocolReady = false', 'persistNow()');
  ordered(body(store, 'func business<'), 'connectionGeneration', 'nodeGeneration', 'await apiClient().request',
    'guard connection == connectionGeneration, node == nodeGeneration else { throw CancellationError() }');
  ordered(storeFlow('func disconnect(', 'interrupt'), 'connectionGeneration += 1', 'streamTask?.cancel()', 'submittingSecrets.removeAll()', 'protocolReady = false',
    'status == "sending"', 'status = "failed"', 'persistNow()');
});

test('refresh and paging check generation, history epoch and cursor before accepting snapshots', () => {
  ordered(body(store, 'func refresh('), 'if isRefreshing', 'refreshAgain = true', 'defer', 'await client.hubNodes()',
    'node == nodeGeneration', 'await activeClient.bootstrap', 'acceptStartup(startup)', '"/api/state"', 'node == nodeGeneration',
    'requestedEpoch != historyEpoch', 'resetRoomHistory(', 'schedulePersistence()');
  ordered(body(store, 'func loadRoom('), 'olderReads.insert(id)', 'roomReads.insert(id)', 'latestReadsWaiting.insert(id)',
    'defer', 'latestReadsWaiting.remove(id)', 'older ? cursors[id] : nil', '&sinceTask=', 'await client.request',
    'node == nodeGeneration', 'snapshot.room.id == id', 'cursor != cursors[id] || requestedEpoch != historyEpoch', 'resetRoomHistory(');
  ordered(store, 'let retainCache = older || cached.contains', 'sorted(by: Self.messageOrder)', 'oldest == snapshot.messages.first?.id',
    'deliveries.merge(snapshot.deliveries', 'merged.merge(states)');
});

test('stop epochs invalidate task patches and reject stale work', () => {
  ordered(body(store, 'func applyWorkState('), 'guard incoming >= known', 'if incoming > known { taskSnapshots[roomID] = nil }',
    'roomStopEpochs[roomID] = incoming', 'roomWorkStates[roomID] = workState');
  ordered(store, 'if let wsTasks = snapshot.work_state?.tasks', 'else if let full = snapshot.tasks',
    'let patches = snapshot.taskPatches', 'patches.reduce(previousTasks.records)', 'taskSnapshots[id] = nil',
    'if previousTasks != nil { latestReadsWaiting.insert(id) }');
  ordered(body(store, 'func stopRoom('), 'optimisticRoomWork.removeValue', '"/stop"', 'res["stop_epoch"]', 'max(roomStopEpochs',
    'roomActivities[roomID] = []', 'applyWorkState(', 'roomExecutions[roomID] = []', 'delayMs: 120');
});

test('gate approval passes revisions and refreshes after applying the response', () => {
  ordered(body(store, 'func approveRoomGate('), '"approve_gate"', 'payload["gate_id"]', 'payload["goal_revision"]',
    'payload["revision"]', 'payload["stage_id"]', 'try await request(', 'applyWorkState(', 'delayMs: 80', 'scheduleRefresh()');
  ordered(storeFlow('func clearRoomTask(', 'removeClearedTask', 'clearAwaitingReplies'), 'let wasWaiting', 'try await request(', 'if draftTaskIDs', 'if wasWaiting',
    'history[idx].awaitingReply = false', 'rooms[index].pending_prompt = nil', 'scheduleRefresh()');
});

test('composer queues locally before draft clearing, preserves remote replies and excludes confirmed duplicates', () => {
  ordered(storeFlow('func sendMessage(', 'enqueueMessage', 'enqueue'), '!sendingRoomIDs.contains(roomID)', 'attachments.count <= 8',
    'pendingMessages.append', 'drafts[roomID] = nil', 'draftTaskTitles[roomID] = nil', 'await deliver(');
  ordered(storeFlow('func sendPromptResponse(', 'queuePromptReply', 'enqueue'), 'owner = originNodeID ?? activeNodeID', 'if let owner, owner != activeNodeID',
    'otherComposers[owner, default: empty]', 'persistComposer()', 'return', 'pendingMessages.append(item)', 'persistComposer()', 'await deliver(');
  ordered(body(store, 'func messagesForRoom('), 'filter(\\.isOwn).compactMap(\\.clientId)', 'includePending || $0.status == "sent"', '!confirmed.contains($0.clientID)');
});

test('outbox persists before sending, queries first on retry and treats plaintext rejection separately', () => {
  ordered(storeFlow('func deliver(', 'beginDelivery', 'endDelivery', 'prepareDelivery', 'acceptReceipt'), 'sendingRoomIDs.insert(item.roomID)', 'defer', 'sendingRoomIDs.remove(item.roomID)',
    'guard persistComposer()', 'if queryFirst', 'receipt?clientId=', 'catch SummonAPIError.http(404', 'if receipt == nil',
    'await attachmentStaging.preparedAttachment', 'submittingMessage = true', 'method: "POST"', 'receipt.message.clientId == id',
    'receipt.message.roomId == item.roomID', 'receipt.message.isOwn');
  ordered(storeFlow('func deliver(', 'rejectDelivery'), 'code == "plaintext_secret_blocked"', 'pendingMessages.removeAll', 'persistComposer()', 'return',
    '[400, 413, 415, 422].contains(status)', 'rejected ? "rejected" : "failed"');
  ordered(storeFlow('func restoreRejectedMessage(', 'removeRejected'), 'status == "rejected"', 'draft(for: id).isEmpty', 'draftReplies[id] == nil',
    'pendingMessages.removeAll', 'persistComposer()');
});

test('snapshots are endpoint-scoped, omit live state and recover interrupted sends as failed', () => {
  ordered(storeFlow('func restoreSnapshot(', 'restoreNodeComposers'), 'snapshot.endpoint == settings.storageKey', 'snapshot.nodeID == activeNodeID',
    'composer.endpoint == settings.storageKey', 'owner == activeNodeID', 'otherComposers[owner] = previous');
  ordered(storeFlow('func loadComposer(', 'restorePending'), 'entry.status == "sending" || entry.status == "queued"', 'value.status = "failed"', 'drafts.merge');
  ordered(storeFlow('func persistNow(', 'cachedSnapshot', 'makeSnapshot'), 'persistComposer()', 'suffix(100)', 'cached.activities = nil', 'cached.work_state = nil', 'try saveLocal(');
  assert.ok(body(store, 'func saveLocal(').includes('.atomic, .completeFileProtectionUntilFirstUserAuthentication'));
});

test('presence sends only visible results, by revision, in acknowledged batches of at most 64', () => {
  ordered(body(store, 'func recordRoomOpenedPresence('), 'now - prev >= 12 * 3600', 'lastReadSeq: nil, visibleResults: []');
  ordered(body(store, 'func noteVisibleDeliveryResult('), 'meta.resolvedRevision', 'sentVisibilityKeys.contains', 'sequence > (entry.lastSeq ?? 0)',
    '.milliseconds(600)', '!Task.isCancelled', 'self.reportVisibilitySnapshot');
  ordered(body(store, 'func reportVisibilitySnapshot('), 'guard !batch.isEmpty', 'guard let client, protocolReady', 'batch.prefix(64)',
    '"/api/delivery/visibility"', 'self.sentVisibilityKeys.insert', 'latest.removeValue', 'catch', 'encode(batch)');
});
