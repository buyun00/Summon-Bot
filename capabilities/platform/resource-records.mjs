import { waitRecords } from './calls.mjs';
import { reject, sameRef } from './contract.mjs';
import { compactId } from './resource-projections.mjs';

function resolveRecordCursor(store, kind, orderColumn, cursor, accept) {
  const exact = store.db.prepare(`SELECT rowid AS pos,${orderColumn} AS stamp,data FROM records WHERE kind=? AND id=?`).get(kind, cursor);
  if (exact) {
    const mapped = accept(JSON.parse(exact.data));
    if (mapped !== null && mapped !== undefined) return { stamp: exact.stamp, pos: exact.pos };
    reject('cursor_expired', 'The cursor is no longer readable', 409);
  }
  if (/^[0-9a-f]{8}$/i.test(cursor)) {
    const prefix = cursor.toLowerCase();
    const candidates = store.db.prepare(`SELECT rowid AS pos,${orderColumn} AS stamp,data FROM records
      WHERE kind=? AND id>=? AND id<=?`).all(kind, prefix, prefix + '\uffff');
    for (const row of candidates) {
      const record = JSON.parse(row.data);
      if (compactId(record.id) !== cursor) continue;
      const mapped = accept(record);
      if (mapped !== null && mapped !== undefined) return { stamp: row.stamp, pos: row.pos };
    }
  }
  reject('cursor_expired', 'The cursor is no longer readable', 409);
}

function scanBoundedRecords(store, kind, { orderColumn = 'created_at', direction = 'DESC', startAfter = null, targetCount = 25, batchSize = 80 } = {}, accept) {
  const results = [];
  const comparator = direction === 'DESC' ? '<' : '>';
  const stmtFirst = store.db.prepare(`SELECT rowid AS pos,${orderColumn} AS stamp,data FROM records WHERE kind=? ORDER BY ${orderColumn} ${direction},rowid ${direction} LIMIT ?`);
  const stmtNext = store.db.prepare(`SELECT rowid AS pos,${orderColumn} AS stamp,data FROM records WHERE kind=? AND (${orderColumn},rowid) ${comparator} (?,?) ORDER BY ${orderColumn} ${direction},rowid ${direction} LIMIT ?`);
  let cursorStamp = startAfter?.stamp ?? null;
  let cursorPos = startAfter?.pos ?? null;
  while (results.length < targetCount) {
    const rows = cursorStamp === null
      ? stmtFirst.all(kind, batchSize)
      : stmtNext.all(kind, cursorStamp, cursorPos, batchSize);
    if (!rows.length) break;
    for (const row of rows) {
      const record = JSON.parse(row.data);
      const mapped = accept(record);
      if (mapped !== null && mapped !== undefined) {
        results.push(mapped);
        if (results.length >= targetCount) break;
      }
    }
    if (rows.length < batchSize) break;
    const last = rows.at(-1);
    cursorStamp = last.stamp;
    cursorPos = last.pos;
  }
  return results;
}

export function findEvents(platform, actor, scope, context, fastFirstPage) {
  const allowCross = actor.kind === 'bot';
  const accessibleRooms = platform.room.readableRooms(actor.id, { includeCrossRoomGroups: allowCross })
    .filter(room => !scope || sameRef(scope, room.ref));
  const formatEvent = event => {
    const originRoomId = event.origin_room?.id || (event.space?.kind === 'room' ? event.space.id : null);
    const roomName = originRoomId ? platform.store.get('rooms', originRoomId)?.name : null;
    const sess = event.target?.kind === 'session' ? platform.executions.record(event.target) : null;
    return {
      ...event,
      ...(roomName ? { room_name: roomName } : {}),
      ...(sess?.work_summary ? { work_summary: sess.work_summary } : {}),
    };
  };
  const messages = accessibleRooms.flatMap(room =>
    (fastFirstPage
      ? platform.room.recentMessages(room.id, actor.id, 25, { allowCrossRoomGroup: allowCross })
      : platform.room.messages(room.id, actor.id, { allowCrossRoomGroup: allowCross })
    ).map(msg => ({
      ...msg,
      room_name: room.name,
      senderName: msg.senderName || platform.actorLabel(msg.senderId),
    })),
  );
  const platformEvents = fastFirstPage
    ? scanBoundedRecords(platform.store, 'platform-events', { orderColumn: 'created_at', direction: 'DESC', targetCount: 25 }, event =>
        platform.visibility.canReadEvent(event, context) && (!scope || sameRef(event.space || event.target, scope)) ? formatEvent(event) : null)
    : platform.store.list('platform-events')
      .filter(event => platform.visibility.canReadEvent(event, context) && (!scope || sameRef(event.space || event.target, scope)))
      .map(formatEvent);
  return [...messages, ...platformEvents].sort((left, right) => {
    const lt = Date.parse(left.createdAt || left.time || 0) || 0;
    const rt = Date.parse(right.createdAt || right.time || 0) || 0;
    if (rt !== lt) return rt - lt;
    const seqDiff = (right.sequence ?? 0) - (left.sequence ?? 0);
    if (seqDiff !== 0) return seqDiff;
    return String(right.id || '').localeCompare(String(left.id || ''));
  });
}

export function findSessions(platform, { scope, context, hasQuery, cursor, pageLimit }) {
  const acceptSession = record => {
    const matchesScope = !scope || sameRef(record.space, scope) || sameRef(record.source_space, scope) ||
      sameRef(record.origin_room, scope) || scope.kind === 'bot' && record.bot_id === scope.id;
    if (!matchesScope || !platform.executions.canRead({ kind: 'session', id: record.id }, record, context)) return null;
    return platform.executions.baseView({ kind: 'session', id: record.id }, record, context);
  };
  if (!hasQuery) {
    const startAfter = cursor ? resolveRecordCursor(platform.store, 'platform-sessions', 'updated_at', cursor, acceptSession) : null;
    return scanBoundedRecords(platform.store, 'platform-sessions', { orderColumn: 'updated_at', direction: 'DESC', startAfter, targetCount: pageLimit + 1 }, acceptSession);
  }
  let rows;
  if (scope?.kind === 'room' && scope.id) {
    rows = platform.store.db.prepare(
      `SELECT data FROM records WHERE kind='platform-sessions'
        AND (json_extract(data,'$.origin_room.id')=? OR json_extract(data,'$.space.id')=? OR json_extract(data,'$.source_space.id')=?)
       ORDER BY updated_at DESC,rowid DESC`,
    ).all(scope.id, scope.id, scope.id);
  } else if (scope?.kind === 'bot' && scope.id) {
    rows = platform.store.db.prepare(
      `SELECT data FROM records WHERE kind='platform-sessions'
        AND (json_extract(data,'$.bot_id')=? OR json_extract(data,'$.space.id')=?)
       ORDER BY updated_at DESC,rowid DESC`,
    ).all(scope.id, scope.id);
  } else {
    rows = platform.store.db.prepare(`SELECT data FROM records WHERE kind='platform-sessions' ORDER BY updated_at DESC,rowid DESC`).all();
  }
  return rows.map(row => acceptSession(JSON.parse(row.data))).filter(Boolean);
}

export function findCalls(platform, { actor, scope, context, hasQuery, query, cursor, pageLimit }) {
  const acceptCall = call => {
    if (!platform.calls.canRead(actor, call, context)) return null;
    if (scope && !sameRef(call.target, scope) && !(scope.kind === 'conversation' && call.origin?.conversation_id === scope.id)) return null;
    return platform.calls.view(call, context);
  };
  if (!hasQuery) {
    const startAfter = cursor ? resolveRecordCursor(platform.store, 'platform-calls', 'updated_at', cursor, acceptCall) : null;
    return scanBoundedRecords(platform.store, 'platform-calls', { orderColumn: 'updated_at', direction: 'DESC', startAfter, targetCount: pageLimit + 1 }, acceptCall);
  }
  const where = [`kind='platform-calls'`];
  const bindings = [];
  if (scope?.kind === 'conversation' && scope.id) {
    where.push(`(json_extract(data,'$.origin.conversation_id')=? OR json_extract(data,'$.target.id')=?)`);
    bindings.push(scope.id, scope.id);
  } else if (scope?.id) {
    where.push(`json_extract(data,'$.target.id')=?`);
    bindings.push(scope.id);
  }
  // Pre-filter in SQL on the exact searchable call fields (id, tool, status, target.id) to avoid parsing tens of thousands of JSON blobs.
  const tokens = (String(query || '').trim().toLowerCase()).split(/\s+/).filter(Boolean);
  const haystackSql = `lower(id || char(10) || COALESCE(json_extract(data,'$.tool'),'') || char(10) || COALESCE(json_extract(data,'$.status'),'') || char(10) || COALESCE(json_extract(data,'$.target.id'),''))`;
  for (const token of tokens) {
    where.push(`instr(${haystackSql}, ?) > 0`);
    bindings.push(token);
  }
  const rows = platform.store.db.prepare(
    `SELECT data FROM records WHERE ${where.join(' AND ')} ORDER BY updated_at DESC,rowid DESC`,
  ).all(...bindings);
  return rows.map(row => acceptCall(JSON.parse(row.data))).filter(Boolean);
}

export function findWaits(platform, { actor, scope, context, hasQuery, cursor, pageLimit }) {
  const acceptWait = item => {
    if (actor.kind !== 'user' && actor.id !== item.bot_id) return null;
    if (context.session && item.session_id !== context.session.id) return null;
    if (scope && !(scope.kind === 'call' && item.call_id === scope.id || scope.kind === 'conversation' && item.conversation_id === scope.id)) return null;
    return { ...item, kind: 'wait' };
  };
  if (!hasQuery) {
    const startAfter = cursor ? resolveRecordCursor(platform.store, waitRecords, 'created_at', cursor, acceptWait) : null;
    return scanBoundedRecords(platform.store, waitRecords, { orderColumn: 'created_at', direction: 'ASC', startAfter, targetCount: pageLimit + 1 }, acceptWait);
  } else {
    return platform.store.list(waitRecords).map(acceptWait).filter(Boolean);
  }
}
