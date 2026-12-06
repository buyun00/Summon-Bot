import { reject, sameRef, user } from './contract.mjs';

const kinds = ['platform-sessions', 'platform-conversations'];
const refs = ['space', 'source_space', 'origin_room'];

export function matchesExecutionScope(record, scope) {
  return !scope || refs.some(field => sameRef(record[field], scope)) || scope.kind === 'bot' && record.bot_id === scope.id;
}

export function indexExecutionPages(db) {
  for (const kind of kinds) {
    const table = kind.split('-')[1];
    for (const field of refs) {
      db.exec(`CREATE INDEX IF NOT EXISTS page_${table}_${field} ON records(
        json_extract(data,'$.${field}.kind'),json_extract(data,'$.${field}.id'),created_at) WHERE kind='${kind}'`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS page_${table}_bot ON records(json_extract(data,'$.bot_id'),created_at) WHERE kind='${kind}'`);
  }
}

function cursorRow(db, scope, cursor, recent) {
  if (!cursor) return null;
  let id = cursor, rank;
  if (cursor.startsWith('exec.')) {
    try {
      const [savedKind, savedID, savedScope, savedRecent] = JSON.parse(Buffer.from(cursor.slice(5), 'base64url').toString());
      if (!kinds.includes(savedKind) || typeof savedID !== 'string' || savedRecent !== recent ||
          (scope || savedScope) && !sameRef(scope, savedScope)) throw Error();
      rank = kinds.indexOf(savedKind);
      id = savedID;
    } catch { reject('cursor_expired', 'The cursor is no longer readable', 409); }
  }
  // Existing clients may resume a page with its last plain record ID.
  for (const [index, kind] of kinds.entries()) {
    if (rank !== undefined && rank !== index) continue;
    const row = db.prepare('SELECT rowid AS pos,created_at,data FROM records WHERE kind=? AND id=?').get(kind, id);
    if (row && matchesExecutionScope(JSON.parse(row.data), scope)) return { ...row, rank: index };
  }
  reject('cursor_expired', 'The cursor is no longer readable', 409);
}

// The gateway user can read both execution kinds. Scope access is checked by
// the route, including on continuation. Bot tool searches have a different ACL.
export function userExecutionPage(executions, scope, cursor, recent = false) {
  const db = executions.store.db, after = cursorRow(db, scope, cursor, recent);
  const direction = recent ? 'DESC' : 'ASC';
  const ordered = `stamp ${direction},pos ${direction}`;
  const branches = [], args = [];
  for (const [rank, kind] of kinds.entries()) {
    if (!recent && after && rank < after.rank) continue;
    const table = kind.split('-')[1];
    const filters = scope ? refs.map(field => [`page_${table}_${field}`,
      `json_extract(data,'$.${field}.kind')=? AND json_extract(data,'$.${field}.id')=?`, scope.kind, scope.id]) : [['records_kind','1']];
    if (scope?.kind === 'bot') filters.push([`page_${table}_bot`, "json_extract(data,'$.bot_id')=?", scope.id]);
    for (const [index, filter, ...params] of filters) {
      const seek = after && (recent || rank === after.rank);
      branches.push(`SELECT * FROM (SELECT rowid AS pos,created_at AS stamp,${rank} AS rank FROM records INDEXED BY ${index}
        WHERE kind='${kind}' AND ${filter} ${seek ? `AND (created_at,rowid) ${recent ? '<' : '>'} (?,?)` : ''}
        ORDER BY ${ordered} LIMIT 51)`);
      args.push(...params);
      if (seek) args.push(after.created_at, after.pos);
    }
  }
  // Each indexed branch contributes at most one page plus the lookahead.
  // UNION removes executions whose space, source and origin match the same scope.
  const rows = db.prepare(`WITH candidates AS (${branches.join(' UNION ')}),
    slice AS MATERIALIZED (SELECT * FROM candidates ORDER BY ${recent ? '' : 'rank,'}${ordered} LIMIT 51)
    SELECT records.data,slice.rank FROM slice JOIN records ON records.rowid=slice.pos
    ORDER BY ${recent ? '' : 'rank,'}${ordered}`).all(...args);
  const items = rows.slice(0, 50).map(row => {
    const record = JSON.parse(row.data);
    return executions.baseView({ kind: row.rank === 0 ? 'session' : 'conversation', id: record.id }, record, { actor: user });
  });
  const last = items.at(-1);
  const next = rows.length > items.length
    ? 'exec.' + Buffer.from(JSON.stringify([kinds[rows[49].rank], last.id, scope ?? null, recent])).toString('base64url') : null;
  return { items, next_cursor: next };
}
