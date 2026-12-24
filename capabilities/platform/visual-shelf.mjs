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
 * - Strict cross-room privacy isolation (entries scoped to room A NEVER leak into room B, even on shared workspaces;
 *   multi-image entries additionally require read access to every compared target ref when `canReadRef` is supplied).
 * - Objective timestamp/revision facts ONLY — NEVER programmatically invalidates or hides old conclusions when a file changes!
 */
export function getVisualShelfSummary(store, target, {
  currentMtimeMs = null,
  currentRevision = null,
  limit = 3,
  roomId = null,
  canReadRef = null,
} = {}) {
  if (!store || !target) return [];
  const key = typeof target === 'string' ? target : shelfAssetKey(target);
  if (!key) return [];
  const rec = store.get(visualShelfRecords, key);
  if (!rec || !Array.isArray(rec.inspections) || !rec.inspections.length) return [];

  const visible = rec.inspections.filter(entry => {
    if (!entry) return false;
    // Strict cross-room isolation: room-scoped inspections stay strictly inside their originating room.
    if (entry.room_id) {
      if (!roomId || entry.room_id !== roomId) return false;
    }
    if (typeof canReadRef === 'function' && Array.isArray(entry.target_refs) && entry.target_refs.length) {
      for (const ref of entry.target_refs) {
        try {
          if (!canReadRef(ref)) return false;
        } catch {
          return false;
        }
      }
    }
    return true;
  });
  if (!visible.length) return [];

  const recent = visible.slice(-Math.max(1, limit));
  return recent.map(entry => {
    let fileModifiedSince = null;
    if (Number.isFinite(currentMtimeMs) && Number.isFinite(entry.file_mtime_ms)) {
      fileModifiedSince = currentMtimeMs > (entry.file_mtime_ms + 50);
    } else if (currentRevision != null && entry.file_revision != null) {
      fileModifiedSince = String(currentRevision) !== String(entry.file_revision);
    }
    return {
      inspection_id: entry.inspection_id,
      inspected_at: entry.inspected_at,
      inspector: entry.inspector || null,
      model_id: entry.model_id || null,
      ...(entry.question ? { question: entry.question } : {}),
      verdict: entry.verdict,
      ...(Number.isFinite(entry.file_mtime_ms) ? { inspected_file_updated_at: new Date(entry.file_mtime_ms).toISOString() } : {}),
      ...(Number.isFinite(currentMtimeMs) ? { current_file_updated_at: new Date(currentMtimeMs).toISOString() } : {}),
      ...(fileModifiedSince !== null ? { file_modified_since_inspection: fileModifiedSince } : {}),
      ...(Array.isArray(entry.compared_with) && entry.compared_with.length ? { compared_with: entry.compared_with } : {}),
      ...(Array.isArray(entry.target_refs) && entry.target_refs.length > 1 ? { target_refs: entry.target_refs } : {}),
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
