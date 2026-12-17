import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

// Lifecycle keys and gesture wiring are checked in source here. AndroidScreenContracts
// exercises the UI's data rules in the compiled JVM output without a device.
const dir = new URL('../../android/app/src/main/java/org/lin0/relay/', import.meta.url);
function sources(pattern) {
  return readdirSync(dir).filter(name => pattern.test(name))
    .map(name => readFileSync(new URL(name, dir), 'utf8')).join('\n');
}
const chat = sources(/^Chat\w+\.kt$/);
const home = sources(/^(List|Home|NewGroup|Settings)\w+\.kt$/);

test('chat activates and disposes the same room and animates only while following', () => {
  assert.match(chat, /LaunchedEffect\(roomID\)\s*\{\s*store\.selectRoom\(roomID\)/);
  assert.match(chat, /DisposableEffect\(roomID\)\s*\{\s*onDispose\s*\{\s*store\.deactivateRoom\(roomID\)/);
  assert.match(chat, /LaunchedEffect\((?:\w+\.)?visibleMessages\.lastOrNull\(\)\?\.stableListID, (?:\w+\.)?sentRevision\)/);
  assert.match(chat, /if \((?:\w+\.)?nearBottom && last >= 0\) listState\.animateScrollToItem\(last\)/);
  assert.match(chat, /LaunchedEffect\(dragging, listState\.canScrollForward\)/);
});

test('chat visibility is sampled after settling and reported with sequence and delivery metadata', () => {
  assert.match(chat, /LaunchedEffect\(roomID, visibleMessages\)[\s\S]*?delay\(600L\)\s*if \(listState\.isScrollInProgress\) return@collect\s*val settledKeys = listState\.layoutInfo\.visibleItemsInfo/);
  assert.match(chat, /visibleMsgs\.mapNotNull \{ it\.sequence \}\.maxOrNull\(\)/);
  assert.match(chat, /store\.reportVisibilitySnapshot\(roomID, lastReadSeq = maxSeq, visibleResults = metas\)/);
  assert.match(chat, /if \((?:\w+\.)?nearBottom && !listState\.isScrollInProgress && listState\.layoutInfo\.totalItemsCount > 0\)/);
});

test('chat stream retains server handoffs, grouping and stable lazy list identities', () => {
  assert.match(chat, /remember\(roomTasks, messages\)/);
  assert.match(chat, /existing\.none \{ it\.id == m\.id \}/);
  assert.match(chat, /remember\(messages, isHub, hubFilter\)/);
  assert.match(chat, /key = \{ _, it -> it\.stableListID \}/);
  assert.match(chat, /lastBotMsgIdByTask\[msgTaskId\] == message\.id/);
  assert.match(chat, /gapSeconds >= 300L/);
  assert.match(chat, /gapSeconds in 0L\.\.120L/);
  assert.match(chat, /hub-q:\$\{r\.id\}:\$\{p\.messageId\}/);
});

test('file staging checks both endpoint and node again after awaiting the staged file', () => {
  assert.match(chat, /current\.size >= 8[\s\S]{0,180}store\.stageAttachment\(uri\)\s*if \(settings\.baseURL != store\.settings\.baseURL \|\| settings\.activeNodeID != store\.activeNodeID\)\s*\{\s*store\.discardStagedAttachment\(file\)\s*break/);
  assert.match(chat, /catch \(error: kotlinx\.coroutines\.CancellationException\) \{ throw error \}/);
  assert.match(chat, /galleryPhotos\.launch\("image\/\*"\)[\s\S]{0,150}files\.launch\(arrayOf\("image\/\*"\)\)/);
});

test('ticker completion, media reload and prompt reset keep their effect keys', () => {
  assert.match(chat, /rememberUpdatedState\(nextWorkingTickerItem\)/);
  assert.match(chat, /LaunchedEffect\(completingTickerItem\?\.key, tickerCompletionDuration\)/);
  assert.match(chat, /LaunchedEffect\(activeBotItems\.map \{ it\.key \}\)/);
  assert.match(chat, /LaunchedEffect\(cacheKey, store\.protocolReady\)/);
  assert.match(chat, /LaunchedEffect\(message\.id, answeredItems != null\)/);
  assert.match(chat, /customByQ = emptyMap\(\)\s*store\.submitSecretPrompt\(message, values, activeSelected, (?:\w+\.)?saveToVault && targetKind != "model_api_key"/);
});

test('home organization and conversations stay scoped to the appropriate node', () => {
  assert.match(home, /remember\(store\.settings\.baseURL\)/);
  assert.match(home, /"v1:" \+ endpoint\.ifEmpty \{ "default" \}/);
  assert.match(home, /collapsedIds\.filterNot \{ it == DEFAULT_FOLDER_ID \}/);
  assert.match(home, /if \(multiOnline && nodeId\.isNotEmpty\(\)\) "room:\$nodeId:\$\{room\.id\}" else "room:\$\{room\.id\}"/);
  assert.match(home, /store\.switchNode\(entry\.nodeId\)\s*onOpenRoom\(entry\.room\.id\)/);
  assert.match(home, /compareByDescending<HomeEntry> \{ it\.sortDate \}\.thenBy \{ it\.title \}/);
});

test('home swipe stays item keyed, bounded, and handles release and cancellation', () => {
  assert.match(home, /remember\(entry\.key\) \{ mutableFloatStateOf\(0f\) \}/);
  assert.match(home, /LaunchedEffect\(isSwipedOpen\)/);
  assert.match(home, /pointerInput\(entry\.key, revealWidthPx\)/);
  assert.match(home, /coerceIn\(-revealWidthPx, 0f\)/);
  assert.match(home, /dragOffset < -revealWidthPx \* 0\.42f/);
  assert.match(home, /onDragEnd = /);
  assert.match(home, /onDragCancel = /);
});

test('settings refreshes on node changes and a new group accepts multiple optional writable projects', () => {
  assert.match(home, /LaunchedEffect\(store\.activeNodeID, store\.protocolReady\)/);
  assert.match(home, /LaunchedEffect\(store\.protocolReady\)/);
  assert.match(home, /it\["write"\]\.bool != false && !it\["id"\]\.string\.isNullOrEmpty\(\)/);
  assert.match(home, /trimmed\.isEmpty\(\) \|\| (?:\w+\.)?busy \|\| !store\.protocolReady/);
  assert.match(home, /selectedWorkspaceIds - wsId[\s\S]{0,120}selectedWorkspaceIds \+ wsId/);
  assert.match(home, /store\.createConversationalGroup\(trimmed, draft\.selectedWorkspaceIds\)[\s\S]{0,160}draft\.selectedWorkspaceIds = emptyList\(\)[\s\S]{0,160}onCreated\(room\.id\)/);
  const rooms = sources(/^StoreRooms\.kt$/);
  assert.match(rooms, /attachedWorkspaceIDs = attachedWorkspaceIDs/);
  assert.match(rooms, /if \(cleanedAttached\.isNotEmpty\(\)\) put\("attached_workspaces", cleanedAttached\.toJsonStrings\(\)\)/);
  assert.match(rooms, /attachedWorkspaceIDs != room\.attachedWorkspaces\.map \{ it\.id \}\)\s*\{\s*put\("attached_workspaces", attachedWorkspaceIDs\.toJsonStrings\(\)\)/);
});
