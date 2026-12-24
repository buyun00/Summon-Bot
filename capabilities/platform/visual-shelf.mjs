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
export function getVisualShelfSummary(store, target, {
  currentMtimeMs = null,
  currentRevision = null,
  limit = 3,
  offset = 0,
  roomId = null,
  canReadRef = null,
  canReadRoom = null,
} = {}) {
  if (!store || !target) return [];
  const key = typeof target === 'string' ? target : shelfAssetKey(target);
  if (!key) return [];
  const rec = store.get(visualShelfRecords, key);
  if (!rec || !Array.isArray(rec.inspections) || !rec.inspections.length) return [];

  const visible = rec.inspections.filter(entry => {
    if (!entry) return false;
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
  if (!visible.length) return [];

  const safeLimit = Math.max(1, Number(limit) || 3);
  const safeOffset = Math.max(0, Number(offset) || 0);
  // Latest-first pagination when offset > 0; default returns latest `limit` entries in chronological order.
  const slice = safeOffset > 0
    ? [...visible].reverse().slice(safeOffset, safeOffset + safeLimit).reverse()
    : visible.slice(-safeLimit);
  const totalVisible = visible.length;
  return slice.map(entry => {
    let fileModifiedSince = null;
    if (Number.isFinite(currentMtimeMs) && Number.isFinite(entry.file_mtime_ms)) {
      fileModifiedSince = currentMtimeMs > (entry.file_mtime_ms + 50);
    } else if (currentRevision != null && entry.file_revision != null) {
      fileModifiedSince = String(currentRevision) !== String(entry.file_revision);
    }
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
      ...(origin ? { origin } : {}),
      ...(entry.question ? { question: entry.question } : {}),
      verdict: entry.verdict,
      ...(Number.isFinite(entry.file_mtime_ms) ? { inspected_file_updated_at: new Date(entry.file_mtime_ms).toISOString() } : {}),
      ...(Number.isFinite(currentMtimeMs) ? { current_file_updated_at: new Date(currentMtimeMs).toISOString() } : {}),
      ...(fileModifiedSince !== null ? { file_modified_since_inspection: fileModifiedSince } : {}),
      ...(Array.isArray(entry.compared_with) && entry.compared_with.length ? { compared_with: entry.compared_with } : {}),
      ...(Array.isArray(entry.target_refs) && entry.target_refs.length > 1 ? { target_refs: entry.target_refs } : {}),
      ...(totalVisible > slice.length ? { total_inspections: totalVisible } : {}),
      use: 'reference',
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
