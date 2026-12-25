export const visualShelfRecords = 'visual-shelf';

export function shelfAssetKey(target) {
  if (!target || typeof target !== 'object') return null;
  if (target.kind === 'file' && target.id) return `file:${String(target.id).trim()}`;
  if (target.kind === 'workspace_file' && target.workspace_id && target.path) {
    const cleanPath = String(target.path).trim().replace(/\\/g, '/').replace(/^\/+/, '');
    return `ws:${String(target.workspace_id).trim()}:${cleanPath}`;
  }
  if (target.kind === 'workspace' && target.id && target.path) {
    const cleanPath = String(target.path).trim().replace(/\\/g, '/').replace(/^\/+/, '');
    return `ws:${String(target.id).trim()}:${cleanPath}`;
  }
  return null;
}

/**
 * Return externalized inspection notes for an asset with:
 * - Cross-room readability for ordinary same-user group rooms (keeping DMs strictly restricted to participants),
 * - Mandatory per-ref read verification on EVERY ref in `target_refs` (multi-image comparisons fail closed if ANY compared image is unreadable or revoked!),
 * - Full origin provenance (`origin: { room_id, room_name, archived }`) and objective timestamp/revision facts ONLY.
 */
function resolveLinkedKeys(store, key, { currentRevision = null, currentMtimeMs = null } = {}) {
  const keys = [{
    assetKey: key,
    relation: 'direct',
    linkedRef: null,
    snapshotRevision: currentRevision,
    snapshotMtimeMs: currentMtimeMs,
    snapshotSize: null,
  }];
  if (!store || typeof key !== 'string') return keys;
  try {
    if (key.startsWith('file:')) {
      const fileId = key.slice(5);
      const rev = currentRevision != null ? Number(currentRevision) : null;
      const revRec = Number.isSafeInteger(rev) && rev >= 1
        ? store.get('platform-file-revisions', JSON.stringify([fileId, rev]))
        : null;
      const fileRec = revRec || store.get('platform-files', fileId);
      const sr = fileRec?.source_ref;
      if (sr?.kind === 'workspace_file' && sr.workspace_id && sr.path) {
        const wsKey = shelfAssetKey(sr);
        if (wsKey && wsKey !== key) {
          keys.push({
            assetKey: wsKey,
            relation: 'workspace_origin',
            linkedRef: { kind: 'workspace_file', workspace_id: sr.workspace_id, path: sr.path },
            snapshotRevision: sr.revision ?? null,
            snapshotMtimeMs: Number.isFinite(sr.mtime_ms) ? sr.mtime_ms : null,
            snapshotSize: Number.isFinite(sr.size) ? sr.size : null,
          });
        }
      }
    } else if (key.startsWith('ws:')) {
      const parts = key.slice(3);
      const sep = parts.indexOf(':');
      if (sep > 0) {
        const wsId = parts.slice(0, sep);
        const wsPath = parts.slice(sep + 1);
        const seenLinks = new Set();
        const addFileLink = f => {
          const fid = f?.file_id || f?.id;
          if (!fid) return;
          const fKey = `file:${fid}`;
          const fRev = f.revision ?? null;
          const linkSig = `${fKey}:r${fRev ?? 'cur'}`;
          if (fKey === key || seenLinks.has(linkSig)) return;
          seenLinks.add(linkSig);
          keys.push({
            assetKey: fKey,
            relation: 'chat_file_copy',
            linkedRef: { kind: 'file', id: fid },
            snapshotRevision: fRev,
            sourceWsRevision: f.source_ref?.revision ?? null,
            snapshotMtimeMs: Number.isFinite(f.source_ref?.mtime_ms) ? f.source_ref.mtime_ms : null,
            snapshotSize: Number.isFinite(f.source_ref?.size) ? f.source_ref.size : null,
          });
        };
        if (store.db) {
          // Query BOTH current files AND historical revisions so overwriting a file with another source
          // never loses the older revision's link! No blind pre-filter truncation.
          const currentMatches = store.db.prepare(`SELECT data FROM records WHERE kind='platform-files'
              AND json_extract(data,'$.source_ref.workspace_id')=?
              AND json_extract(data,'$.source_ref.path')=?
              ORDER BY updated_at DESC`).all(wsId, wsPath).map(r => JSON.parse(r.data));
          for (const f of currentMatches) addFileLink(f);
          const revMatches = store.db.prepare(`SELECT data FROM records WHERE kind='platform-file-revisions'
              AND json_extract(data,'$.source_ref.workspace_id')=?
              AND json_extract(data,'$.source_ref.path')=?
              ORDER BY updated_at DESC`).all(wsId, wsPath).map(r => JSON.parse(r.data));
          for (const f of revMatches) addFileLink(f);
        }
      }
    }
  } catch {}
  return keys;
}

export function getVisualShelfSummary(store, target, {
  currentMtimeMs = null,
  currentRevision = null,
  currentSize = null,
  limit = 3,
  offset = 0,
  roomId = null,
  canReadRef = null,
  canReadRoom = null,
} = {}) {
  if (!store || !target) return [];
  const key = typeof target === 'string' ? target : shelfAssetKey(target);
  if (!key) return [];
  const linkedKeys = resolveLinkedKeys(store, key, { currentRevision, currentMtimeMs });
  const candidates = [];
  for (const link of linkedKeys) {
    const rec = store.get(visualShelfRecords, link.assetKey);
    if (!rec || !Array.isArray(rec.inspections) || !rec.inspections.length) continue;
    for (const entry of rec.inspections) {
      if (!entry) continue;
      candidates.push({ entry, link });
    }
  }
  if (!candidates.length) return [];

  const permitted = candidates.filter(({ entry, link }) => {
    if (!entry) return false;
    // Linked cross-asset notes (workspace_origin / chat_file_copy) MUST verify caller read access on the linked source asset!
    if (link.relation !== 'direct') {
      if (typeof canReadRef !== 'function' || !link.linkedRef) return false;
      try { if (!canReadRef(link.linkedRef)) return false; } catch { return false; }
    }
    if (entry.room_id) {
      const originRoom = store.get('rooms', entry.room_id);
      if (originRoom?.mode === 'direct') {
        if (typeof canReadRoom === 'function') {
          try { if (!canReadRoom(entry.room_id)) return false; } catch { return false; }
        } else if (!roomId || entry.room_id !== roomId) {
          return false;
        }
      } else if (typeof canReadRoom === 'function') {
        try { if (!canReadRoom(entry.room_id)) return false; } catch { return false; }
      }
    }
    const targetRefs = Array.isArray(entry.target_refs) ? entry.target_refs : [];
    if (targetRefs.length > 0) {
      if (typeof canReadRef !== 'function') {
        // Fail closed for multi-image conclusions when caller did not supply per-ref read verification!
        if (targetRefs.length > 1) return false;
      } else {
        for (const ref of targetRefs) {
          try {
            if (!canReadRef(ref)) return false;
          } catch {
            return false;
          }
        }
      }
    }
    return true;
  });
  if (!permitted.length) return [];

  const evalFreshness = ({ entry, link }) => {
    let fileModifiedSince = null;
    if (link.relation === 'direct') {
      const hasRevCheck = currentRevision != null && entry.file_revision != null;
      const revChanged = hasRevCheck ? String(currentRevision) !== String(entry.file_revision) : false;
      const hasMtimeCheck = Number.isFinite(currentMtimeMs) && Number.isFinite(entry.file_mtime_ms);
      // Compare absolute delta (catches both newer saves AND rollbacks to an older timestamp!).
      const mtimeChanged = hasMtimeCheck ? Math.abs(currentMtimeMs - entry.file_mtime_ms) > 50 : false;
      const hasSizeCheck = Number.isFinite(currentSize) && Number.isFinite(entry.file_size);
      const sizeChanged = hasSizeCheck ? Number(currentSize) !== Number(entry.file_size) : false;
      if (revChanged || mtimeChanged || sizeChanged) {
        fileModifiedSince = true;
      } else if (hasRevCheck || hasMtimeCheck) {
        fileModifiedSince = false;
      } else {
        fileModifiedSince = null;
      }
    } else if (link.relation === 'workspace_origin') {
      // Linked ws: inspection matches this file: snapshot ONLY if rev/mtime/size proof matches!
      const hasRevProof = link.snapshotRevision != null && entry.file_revision != null;
      const hasMtimeProof = Number.isFinite(link.snapshotMtimeMs) && Number.isFinite(entry.file_mtime_ms);
      const revMismatch = hasRevProof && String(link.snapshotRevision) !== String(entry.file_revision);
      const mtimeMismatch = hasMtimeProof && Math.abs(link.snapshotMtimeMs - entry.file_mtime_ms) > 50;
      const sizeMismatch = Number.isFinite(link.snapshotSize) && Number.isFinite(entry.file_size) && link.snapshotSize !== entry.file_size;
      if (revMismatch || mtimeMismatch || sizeMismatch) fileModifiedSince = true;
      else if (hasRevProof || hasMtimeProof) fileModifiedSince = false;
      else fileModifiedSince = null;
    } else if (link.relation === 'chat_file_copy') {
      const hasWsRevProof = currentRevision != null && link.sourceWsRevision != null;
      const hasFileRevProof = link.snapshotRevision != null && entry.file_revision != null;
      const hasMtimeProof = Number.isFinite(currentMtimeMs) && Number.isFinite(link.snapshotMtimeMs);
      const wsRevMismatch = hasWsRevProof && String(currentRevision) !== String(link.sourceWsRevision);
      const fileRevMismatch = hasFileRevProof && String(link.snapshotRevision) !== String(entry.file_revision);
      const mtimeMismatch = hasMtimeProof && Math.abs(currentMtimeMs - link.snapshotMtimeMs) > 50;
      const wsSizeMismatch = Number.isFinite(currentSize) && Number.isFinite(link.snapshotSize) && Number(currentSize) !== Number(link.snapshotSize);
      const entrySizeMismatch = Number.isFinite(currentSize) && Number.isFinite(entry.file_size) && Number(currentSize) !== Number(entry.file_size);
      if (wsRevMismatch || fileRevMismatch || mtimeMismatch || wsSizeMismatch || entrySizeMismatch) fileModifiedSince = true;
      else if ((hasWsRevProof || hasMtimeProof) && (!entry.file_revision || hasFileRevProof)) fileModifiedSince = false;
      else fileModifiedSince = null;
    }
    const rank = (link.relation === 'direct' ? 100 : 0)
      + (fileModifiedSince === false ? 50 : (fileModifiedSince === null ? 20 : 0));
    return { entry, link, fileModifiedSince, rank };
  };

  // Deduplicate by inspection_id AFTER evaluating exact revision/mtime/size match so a stale v2 link
  // never steals an inspection away from the true matching v1 link!
  const bestByInspectionId = new Map();
  const anonymous = [];
  for (const item of permitted) {
    const evaluated = evalFreshness(item);
    const id = evaluated.entry.inspection_id;
    if (!id) {
      anonymous.push(evaluated);
      continue;
    }
    const prev = bestByInspectionId.get(id);
    if (!prev || evaluated.rank > prev.rank) {
      bestByInspectionId.set(id, evaluated);
    }
  }
  const visible = [...bestByInspectionId.values(), ...anonymous];
  if (!visible.length) return [];
  visible.sort((a, b) => String(a.entry.inspected_at || '').localeCompare(String(b.entry.inspected_at || '')));

  const safeLimit = Math.max(1, Number(limit) || 3);
  const safeOffset = Math.max(0, Number(offset) || 0);
  // Latest-first pagination when offset > 0; default returns latest `limit` entries in chronological order.
  const slice = safeOffset > 0
    ? [...visible].reverse().slice(safeOffset, safeOffset + safeLimit).reverse()
    : visible.slice(-safeLimit);
  const totalVisible = visible.length;
  return slice.map(({ entry, link, fileModifiedSince }) => {
    const useKind = fileModifiedSince === false
      ? 'reference'
      : (fileModifiedSince === true ? 'historical_reference' : 'unverified_reference');
    const originRoom = entry.room_id ? store.get('rooms', entry.room_id) : null;
    const origin = entry.room_id
      ? {
          room_id: entry.room_id,
          ...(originRoom?.name ? { room_name: originRoom.name } : {}),
          archived: Boolean(originRoom?.archivedAt),
        }
      : null;
    return {
      inspection_id: entry.inspection_id,
      inspected_at: entry.inspected_at,
      inspector: entry.inspector || null,
      model_id: entry.model_id || null,
      ...(link.relation !== 'direct' ? { linked_via: link.relation } : {}),
      ...(origin ? { origin } : {}),
      ...(entry.question ? { question: entry.question } : {}),
      verdict: entry.verdict,
      ...(Number.isFinite(entry.file_mtime_ms) ? { inspected_file_updated_at: new Date(entry.file_mtime_ms).toISOString() } : {}),
      ...(Number.isFinite(currentMtimeMs) ? { current_file_updated_at: new Date(currentMtimeMs).toISOString() } : {}),
      ...(fileModifiedSince !== null ? { file_modified_since_inspection: fileModifiedSince } : {}),
      ...(Array.isArray(entry.compared_with) && entry.compared_with.length ? { compared_with: entry.compared_with } : {}),
      ...(Array.isArray(entry.target_refs) && entry.target_refs.length > 1 ? { target_refs: entry.target_refs } : {}),
      ...(totalVisible > slice.length ? { total_inspections: totalVisible } : {}),
      use: useKind,
    };
  });
}

export function recordVisualInspection(store, assetKey, {
  inspectionId,
  inspectedAt,
  inspector,
  modelId,
  roomId,
  question,
  verdict,
  fileMtimeMs,
  fileRevision,
  fileSize,
  ref,
  comparedWith = [],
  targetRefs = [],
}) {
  if (!store || !assetKey) return;
  try {
    const existing = store.get(visualShelfRecords, assetKey);
    const list = Array.isArray(existing?.inspections) ? [...existing.inspections] : [];
    list.push({
      inspection_id: inspectionId,
      inspected_at: inspectedAt,
      inspector: inspector || null,
      model_id: modelId || null,
      room_id: roomId || null,
      question: question || null,
      verdict,
      file_mtime_ms: Number.isFinite(fileMtimeMs) ? fileMtimeMs : null,
      file_revision: fileRevision ?? null,
      file_size: Number.isFinite(fileSize) ? fileSize : null,
      compared_with: comparedWith,
      target_refs: Array.isArray(targetRefs) && targetRefs.length ? targetRefs : (ref ? [ref] : []),
    });
    // Preserve complete inspection history in storage without silent truncation (view-layer `limit` controls prompt slice).
    store.save(visualShelfRecords, {
      id: assetKey,
      ref,
      inspections: list,
      last_inspected_at: inspectedAt,
      updated_at: inspectedAt,
    });
  } catch {}
}
