import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

function sources(folder, pattern) {
  const dir = new URL('../../' + folder + '/', import.meta.url);
  return readdirSync(dir).filter(name => pattern.test(name))
    .map(name => readFileSync(new URL(name, dir), 'utf8')).join('\n');
}

const markdown = sources('ios/Summon/Components', /Markdown.*\.swift$/);
const views = sources('ios/Summon/Views', /\.swift$/);
const store = sources('ios/Summon/Store', /\.swift$/);
const details = sources('android/app/src/main/java/org/lin0/relay', /Details.*\.kt$/);
const paper = sources('android/app/src/main/java/org/lin0/relay', /^Paper.*\.kt$/);

function ordered(source, ...tokens) {
  let offset = 0;
  for (const token of tokens) {
    const at = source.indexOf(token, offset);
    assert.notEqual(at, -1, token);
    offset = at + token.length;
  }
}

test('iOS markup bounds nested lists and quotes and limits link schemes', () => {
  assert.equal(markdown.match(/depth < maxBlockDepth/g)?.length, 2);
  assert.ok(markdown.includes('maxBlockDepth = 8'));
  const scanner = markdown.includes('enum MarkdownInlineScanner') ? 'MarkdownInlineScanner.' : '';
  ordered(markdown, 'func splitTableRow(', 'if let close = ' + scanner + 'findClosingBackticks(chars, start: i + run, count: run)',
    'current.append(String(chars[i..<(close + run)]))', 'i = close + run', 'cells.append(current)');
  ordered(markdown, 'func safeURL(', 'guard !value.isEmpty', 'lower.hasPrefix("https://") || lower.hasPrefix("http://")', 'return URL(string: value)');
  ordered(markdown, 'func matchBareURL(', 'trailingPunctChars.contains(last)', 'return (url, trailing, end - start)');
  ordered(markdown.replaceAll('MarkdownInlineScanner.', ''), 'let url = safeURL(dest.url)', 'piece.link = url', 'let url = safeURL(dest.url)', 'inLink: true', 'linkPiece.link = url');
});

test('iOS focus ordering and shelved rooms stay separate', () => {
  ordered(views, 'var focusEntries:', 'guard trimmedQuery.isEmpty', 'hubNode.isEmpty', 'a.isWorking != b.isWorking',
    'a.room.pending_prompt', 'a.room.attention?.energy', 'a.sortDate > b.sortDate');
  ordered(views, 'var assistantRooms:', 'store.shelvedRooms + store.archivedRooms', 'localizedStandardCompare');
});

test('iOS room work cannot regress across a stop epoch', () => {
  ordered(store, 'func applyCurrentRoom(', 'incomingEpoch! < knownEpoch', 'if !isStaleWorkState', 'roomActivities[id] = nextActivities',
    'if !isStaleWorkState', 'roomStopEpochs[id] = max(', 'updateTaskSnapshot(', 'updatedRoom.work_state = isStaleWorkState ?',
    'upsertRoom(updatedRoom)', 'roomVersions[id, default: 0] += 1');
});

test('Android memory reloads keep a dirty editor and persist its expected revision', () => {
  ordered(details, 'fun applyPlaybookResponse(', 'val dirty = playbookLoaded && playbookText != playbookSavedText',
    'if (preserveDirty && dirty) return', 'playbookMtimeMs =', 'playbookSavedText = serverContent', 'playbookText = serverContent');
  ordered(details, 'LaunchedEffect(roomID, store.protocolReady, room?.isProjectPlaybookRoom)', 'preserveDirty = false',
    'LaunchedEffect(playbookRevision)', 'preserveDirty = true');
  ordered(details, 'fun RoomDetailsContext.PlaybookSaveBar(', 'val payloadText = playbookText', 'val expected = playbookMtimeMs',
    '"expected_mtime_ms"', 'store.request(playbookPath, "PUT"', 'finally', 'playbookSaving = false');
});

test('Android avatar rendering tracks the active lifecycle and releases the shared clock', () => {
  ordered(paper, 'fun BotAvatar(', 'remember(role, identity)', 'lifecycle.isAtLeast(Lifecycle.State.RESUMED)',
    'previousMotion == "work" && requested == "idle"', 'DisposableEffect(shouldAnimate)', 'PaperClock.acquire()', 'PaperClock.release()');
  ordered(paper, 'Canvas(modifier.size(size))', 'PaperClock.tickNanos', 'driver.sample(requested, now, ambient = animated)');
});
