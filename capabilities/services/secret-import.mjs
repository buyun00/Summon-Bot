import { parseEnvEntries, slugifyVaultToken } from './secret-format.mjs';

export function createMigration(items) {
  const existingIds = new Set(items.map(i => i.id));
  const linkedEnvNames = new Set();
  for (const item of items) {
    for (const f of (item.fields || [])) {
      if (typeof f?.env_name === 'string' && f.env_name.trim()) linkedEnvNames.add(f.env_name.trim());
    }
  }
  return {
    items, existingIds, linkedEnvNames,
    dirty: false, jsonMigratedOk: false, envMigratedOk: false,
    expectedJsonIds: [], expectedEnvNames: [],
  };
}

export function importVaultItems(migration, content) {
  const { items, existingIds, linkedEnvNames, expectedJsonIds } = migration;
  const parsed = JSON.parse(content);
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) {
    console.warn('[vault-migration] legacy vault.json has unexpected structure; preserving source file');
  } else {
    let allEntriesValid = true;
    for (const legacyItem of parsed.items) {
      if (!legacyItem || typeof legacyItem !== 'object' || typeof legacyItem.id !== 'string' || !legacyItem.id.trim()) {
        allEntriesValid = false;
        continue;
      }
      expectedJsonIds.push(legacyItem.id);
      if (!existingIds.has(legacyItem.id)) {
        items.push(legacyItem);
        existingIds.add(legacyItem.id);
        migration.dirty = true;
        for (const f of (legacyItem.fields || [])) {
          if (typeof f?.env_name === 'string' && f.env_name.trim()) linkedEnvNames.add(f.env_name.trim());
        }
      }
    }
    migration.jsonMigratedOk = allEntriesValid;
    if (!allEntriesValid) {
      console.warn('[vault-migration] legacy vault.json contained invalid entries; preserving source file');
    }
  }
}

export function importEnvironmentItems(migration, content) {
  const { items, existingIds, linkedEnvNames, expectedEnvNames } = migration;
  const { keys } = parseEnvEntries(content);
  const nowIso = new Date().toISOString();
  for (const [envName, envVal] of keys.entries()) {
    if (!envVal) continue;
    expectedEnvNames.push(envName);
    if (linkedEnvNames.has(envName)) continue;
    let id = slugifyVaultToken(envName, 'env');
    while (existingIds.has(id)) id = `${id}_${Math.random().toString(36).slice(2, 5)}`;
    existingIds.add(id);
    linkedEnvNames.add(envName);
    items.push({
      id,
      name: envName,
      category: 'env',
      note: '已迁移至加密保险箱',
      fields: [{ key: 'value', label: envName, value: envVal, secret: true, env_name: envName }],
      created_at: nowIso,
      updated_at: nowIso,
    });
    migration.dirty = true;
  }
  migration.envMigratedOk = true;
}
