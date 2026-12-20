import { initAuthCreds, BufferJSON, proto } from '@whiskeysockets/baileys';

/**
 * Almacenamiento persistente de sesión de WhatsApp (Baileys) en Supabase via REST API.
 * Sobrevive reinicios, despliegues y mantenimiento de Render sin volver a pedir QR.
 */
export async function useSupabaseAuthState({ url, key, table = 'whatsapp_auth', sessionPrefix = 'comelonches' }) {
  const baseUrl = url.replace(/\/+$/, '');
  const endpoint = `${baseUrl}/rest/v1/${table}`;
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  };

  const makeRowId = (file) => `${sessionPrefix}:${file.replace(/\//g, '__').replace(/:/g, '-')}`;
  const cache = new Map();

  // Precargar toda la sesión de este bot en memoria en una sola consulta al arrancar
  async function preloadAll() {
    const queryUrl = `${endpoint}?select=id,data&id=like.${encodeURIComponent(`${sessionPrefix}:*`)}`;
    const res = await fetch(queryUrl, { method: 'GET', headers });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Supabase preload error (${res.status}): ${errText}`);
    }
    const rows = await res.json();
    for (const row of rows) {
      if (row && row.id && typeof row.data === 'string') {
        cache.set(row.id, row.data);
      }
    }
    return rows.length;
  }

  async function upsertRows(rows) {
    if (!rows.length) return;
    const res = await fetch(`${endpoint}?on_conflict=id`, {
      method: 'POST',
      headers: {
        ...headers,
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(rows),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Supabase upsert error (${res.status}): ${errText}`);
    }
  }

  async function deleteRowIds(ids) {
    if (!ids.length) return;
    const inList = ids.map((id) => `"${id.replace(/"/g, '\\"')}"`).join(',');
    const res = await fetch(`${endpoint}?id=in.(${encodeURIComponent(inList)})`, {
      method: 'DELETE',
      headers,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Supabase delete error (${res.status}): ${errText}`);
    }
  }

  const readData = (file) => {
    const rowId = makeRowId(file);
    const raw = cache.get(rowId);
    if (!raw) return null;
    try {
      return JSON.parse(raw, BufferJSON.reviver);
    } catch {
      return null;
    }
  };

  const writeData = async (data, file) => {
    const rowId = makeRowId(file);
    const serialized = JSON.stringify(data, BufferJSON.replacer);
    cache.set(rowId, serialized);
    await upsertRows([{ id: rowId, data: serialized, updated_at: new Date().toISOString() }]);
  };

  const loadedCount = await preloadAll();
  const creds = readData('creds.json') || initAuthCreds();

  return {
    loadedCount,
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          for (const id of ids) {
            let value = readData(`${type}-${id}.json`);
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            data[id] = value;
          }
          return data;
        },
        set: async (data) => {
          const rowsToUpsert = [];
          const idsToDelete = [];
          const nowIso = new Date().toISOString();

          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              const rowId = makeRowId(`${category}-${id}.json`);
              if (value) {
                const serialized = JSON.stringify(value, BufferJSON.replacer);
                cache.set(rowId, serialized);
                rowsToUpsert.push({ id: rowId, data: serialized, updated_at: nowIso });
              } else {
                cache.delete(rowId);
                idsToDelete.push(rowId);
              }
            }
          }

          if (rowsToUpsert.length > 0) {
            await upsertRows(rowsToUpsert);
          }
          if (idsToDelete.length > 0) {
            await deleteRowIds(idsToDelete);
          }
        },
      },
    },
    saveCreds: async () => {
      await writeData(creds, 'creds.json');
    },
    clearState: async () => {
      cache.clear();
      const deleteUrl = `${endpoint}?id=like.${encodeURIComponent(`${sessionPrefix}:*`)}`;
      const res = await fetch(deleteUrl, { method: 'DELETE', headers });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.error(`⚠️ Error limpiando sesión en Supabase (${res.status}):`, errText);
      }
    },
  };
}
