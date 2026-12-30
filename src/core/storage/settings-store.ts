import { STORE_SETTINGS, idbRequest, idbTransaction } from './idb-schema'

/**
 * Get a single setting value by key.
 * Returns undefined if the key does not exist.
 */
export async function getSetting<T = unknown>(
  db: IDBDatabase,
  key: string,
): Promise<T | undefined> {
  const tx = db.transaction(STORE_SETTINGS, 'readonly')
  const store = tx.objectStore(STORE_SETTINGS)
  const result = await idbRequest(store.get(key))
  return result as T | undefined
}

/**
 * Set a single setting value by key.
 */
export async function setSetting(db: IDBDatabase, key: string, value: unknown): Promise<void> {
  const tx = db.transaction(STORE_SETTINGS, 'readwrite')
  const store = tx.objectStore(STORE_SETTINGS)
  store.put(value, key)
  await idbTransaction(tx)
}

/**
 * Get all settings as a key-value record.
 */
export async function getAllSettings(db: IDBDatabase): Promise<Record<string, unknown>> {
  const tx = db.transaction(STORE_SETTINGS, 'readonly')
  const store = tx.objectStore(STORE_SETTINGS)

  return new Promise((resolve, reject) => {
    const result: Record<string, unknown> = {}
    const request = store.openCursor()

    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        resolve(result)
        return
      }
      result[cursor.key as string] = cursor.value
      cursor.continue()
    }
    request.onerror = () => reject(request.error)
  })
}

/**
 * Delete a single setting by key.
 */
export async function deleteSetting(db: IDBDatabase, key: string): Promise<void> {
  const tx = db.transaction(STORE_SETTINGS, 'readwrite')
  const store = tx.objectStore(STORE_SETTINGS)
  store.delete(key)
  await idbTransaction(tx)
}

/**
 * Clear all settings.
 */
export async function clearSettings(db: IDBDatabase): Promise<void> {
  const tx = db.transaction(STORE_SETTINGS, 'readwrite')
  tx.objectStore(STORE_SETTINGS).clear()
  await idbTransaction(tx)
}
