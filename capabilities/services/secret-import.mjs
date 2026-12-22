import { readFile } from 'node:fs/promises';
import { parseEnvEntries, slugifyVaultToken } from './secret-format.mjs';

export async function importVaultItems({ service, hasLegacyJson, existingIds, items, linkedEnvNames }) {
  let dirty = false;
  let jsonMigratedOk = false;
  const expectedJsonIds = [];
  if (hasLegacyJson) {
    try {
      const parsed = JSON.parse(await readFile(service.legacyVaultJsonPath, 'utf8'));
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
            dirty = true;
            for (const f of (legacyItem.fields || [])) {
              if (typeof f?.env_name === 'string' && f.env_name.trim()) linkedEnvNames.add(f.env_name.trim());
            }
          }
        }
        jsonMigratedOk = allEntriesValid;
        if (!allEntriesValid) {
          console.warn('[vault-migration] legacy vault.json contained invalid entries; preserving source file');
        }
      }
    } catch (err) {
      console.warn(`[vault-migration] failed reading legacy vault.json (${err?.message || 'parse_error'}); preserving source file`);
    }
  }
  return { jsonMigratedOk, expectedJsonIds, dirty };
}

export async function importEnvironmentItems({ service, hasLegacyEnv, linkedEnvNames, existingIds, items }) {
  let dirty = false;
  let envMigratedOk = false;
  const expectedEnvNames = [];
  if (hasLegacyEnv) {
    try {
      const content = await readFile(service.legacyRuntimeEnvPath, 'utf8');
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
        dirty = true;
      }
      envMigratedOk = true;
    } catch (err) {
      console.warn(`[vault-migration] failed reading legacy runtime.env (${err?.message || 'read_error'}); preserving source file`);
    }
  }
  return { envMigratedOk, expectedEnvNames, dirty };
}
