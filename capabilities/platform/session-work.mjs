import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { keyOf } from './contract.mjs';

export function workGroup(session) {
  return keyOf(session.origin_room?.id, session.origin_message_id ?? session.id);
}

export function sessionResourcesDir(dataRoot, sessionId) {
  return join(resolve(dataRoot), 'capabilities', 'session-resources', sessionId);
}

/**
 * Materialize file/attachment and workspace_file resource_refs into a read-only host staging folder
 * with explicit batching and per-item failure reporting (never silently dropping items beyond 12!).
 */
export async function materializeSessionResourcesBatch(platform, session, context, extraRefs = null, { offset = 0, limit = 12 } = {}) {
  const allRefs = Array.isArray(extraRefs) ? extraRefs : (Array.isArray(session?.resource_refs) ? session.resource_refs : []);
  const fileRefs = allRefs.filter(ref => ref && typeof ref === 'object' && (ref.kind === 'file' || ref.kind === 'workspace_file'));
  if (!fileRefs.length || !platform?.files) {
    return { materialized: [], unavailable: [], total: 0, offset: 0, limit, has_more: false, next_offset: null };
  }
  const destDir = sessionResourcesDir(platform.dataRoot, session.id);
  const safeOffset = Math.max(0, Number(offset) || 0);
  const safeLimit = Math.max(1, Math.min(24, Number(limit) || 12));
  const slice = fileRefs.slice(safeOffset, safeOffset + safeLimit);
  const materialized = [];
  const unavailable = [];
  const seen = new Set();

  for (const ref of slice) {
    try {
      let entry = null;
      if (ref.kind === 'file' && typeof ref.id === 'string' && ref.id.trim()) {
        const revKey = ref.revision !== undefined && ref.revision !== null ? `v${ref.revision}` : 'latest';
        const dedup = `file:${ref.id.trim()}:${revKey}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        if (!platform.canReadReference?.(ref, context)) {
          unavailable.push({ kind: 'file', id: ref.id.trim(), reason: 'access_denied' });
          continue;
        }
        if (platform.files.materializeToHostPath) {
          entry = await platform.files.materializeToHostPath(ref.id.trim(), context, destDir, ref.revision);
        }
        if (!entry?.host_path) unavailable.push({ kind: 'file', id: ref.id.trim(), reason: 'not_found_or_unavailable' });
      } else if (ref.kind === 'workspace_file' && typeof ref.workspace_id === 'string' && ref.workspace_id.trim() && typeof ref.path === 'string' && ref.path.trim()) {
        const dedup = `ws:${ref.workspace_id.trim()}:${ref.path.trim()}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        if (!platform.canReadReference?.(ref, context)) {
          unavailable.push({ kind: 'workspace_file', workspace_id: ref.workspace_id.trim(), path: ref.path.trim(), reason: 'access_denied' });
          continue;
        }
        if (platform.files.materializeWorkspaceFileToHostPath) {
          entry = await platform.files.materializeWorkspaceFileToHostPath(
            { kind: 'workspace', id: ref.workspace_id.trim() },
            ref.path.trim(),
            context,
            destDir,
          );
        }
        if (!entry?.host_path) unavailable.push({ kind: 'workspace_file', workspace_id: ref.workspace_id.trim(), path: ref.path.trim(), reason: 'not_found_or_unavailable' });
      }
      if (entry?.host_path) materialized.push(entry);
    } catch (error) {
      unavailable.push({
        kind: ref.kind,
        ...(ref.id ? { id: ref.id } : {}),
        ...(ref.path ? { path: ref.path } : {}),
        reason: error?.code || error?.message || 'materialization_failed',
      });
    }
  }
  const hasMore = safeOffset + safeLimit < fileRefs.length;
  return {
    materialized,
    unavailable,
    total: fileRefs.length,
    offset: safeOffset,
    limit: safeLimit,
    has_more: hasMore,
    next_offset: hasMore ? (safeOffset + safeLimit) : null,
  };
}

export async function materializeSessionResources(platform, session, context, extraRefs = null) {
  const batch = await materializeSessionResourcesBatch(platform, session, context, extraRefs);
  return batch.materialized;
}

export function mergeSessionMaterializedManifest(existing = [], entries = []) {
  const byPath = new Map();
  for (const item of Array.isArray(existing) ? existing : []) {
    if (item?.host_path) byPath.set(item.host_path, item);
  }
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry?.host_path) continue;
    const isWorkspaceFile = entry.kind === 'workspace_file'
      || Boolean(entry.workspace_id)
      || (typeof entry.id === 'string' && entry.id.startsWith('ws:'));
    byPath.set(entry.host_path, isWorkspaceFile
      ? {
          kind: 'workspace_file',
          ...(entry.id ? { id: entry.id } : {}),
          workspace_id: entry.workspace_id || null,
          path: entry.path || null,
          host_path: entry.host_path,
          name: entry.name || null,
        }
      : {
          kind: 'file',
          id: entry.id,
          revision: entry.revision ?? 1,
          host_path: entry.host_path,
          name: entry.name || null,
        });
  }
  return [...byPath.values()];
}

// Re-materialize exact immutable file revisions if session-resources/<sid> was evicted under disk cap before kind:"next"!
// Reports any missing items that cannot be restored (e.g. deleted workspace_file snapshot or revoked file access).
export async function restoreMissingSessionResources(platform, session, context) {
  const manifest = Array.isArray(session?.materialized_manifest) ? session.materialized_manifest : [];
  if (!manifest.length) return { restored: [], failed: [] };
  const missingItems = manifest.filter(item => item?.host_path && !existsSync(item.host_path));
  if (!missingItems.length) return { restored: [], failed: [] };
  const destDir = sessionResourcesDir(platform.dataRoot, session.id);
  const restored = [];
  const failed = [];
  for (const item of missingItems) {
    if (item.kind === 'workspace_file' || item.workspace_id || (typeof item.id === 'string' && item.id.startsWith('ws:'))) {
      failed.push({
        kind: 'workspace_file',
        ...(item.workspace_id ? { workspace_id: item.workspace_id } : {}),
        ...(item.path ? { path: item.path } : {}),
        host_path: item.host_path,
        name: item.name || null,
        reason: 'workspace_snapshot_missing',
      });
      continue;
    }
    if (!item.id || !platform?.files?.materializeToHostPath) {
      failed.push({ kind: 'file', id: item.id || null, host_path: item.host_path, reason: 'unavailable_file_service' });
      continue;
    }
    try {
      const ref = { kind: 'file', id: item.id };
      if (!platform.canReadReference?.(ref, context)) {
        failed.push({ kind: 'file', id: item.id, revision: item.revision ?? 1, host_path: item.host_path, reason: 'access_denied' });
        continue;
      }
      const entry = await platform.files.materializeToHostPath(item.id, context, destDir, item.revision);
      if (entry?.host_path) restored.push(entry);
      else failed.push({ kind: 'file', id: item.id, revision: item.revision ?? 1, host_path: item.host_path, reason: 'not_found' });
    } catch (error) {
      failed.push({
        kind: 'file',
        id: item.id,
        revision: item.revision ?? 1,
        host_path: item.host_path,
        reason: error?.code || error?.message || 'restore_failed',
      });
    }
  }
  return { restored, failed };
}
