import { IDB_NAME, IDB_VERSION } from '@shared/constants'

/**
 * Object store names used by the extension.
 */
export const STORE_VAULT_SNAPSHOTS = 'vault_snapshots'
export const STORE_VAULT_POINTER = 'vault_pointer'
export const STORE_SETTINGS = 'settings'
export const STORE_SYNC_METADATA = 'sync_metadata'

/**
 * Open (or create) the URL Vault IndexedDB database.
 * Creates all object stores on first open or version upgrade.
 */
export function openDatabase(indexedDB: IDBFactory = globalThis.indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, IDB_VERSION)

    request.onupgradeneeded = () => {
      const db = request.result

      // Encrypted vault snapshot blobs keyed by version number
      if (!db.objectStoreNames.contains(STORE_VAULT_SNAPSHOTS)) {
        db.createObjectStore(STORE_VAULT_SNAPSHOTS, { keyPath: 'version' })
      }

      // Pointer to the current vault version — single record keyed by "current"
      if (!db.objectStoreNames.contains(STORE_VAULT_POINTER)) {
        db.createObjectStore(STORE_VAULT_POINTER)
      }

      // Non-sensitive extension settings (plaintext key-value)
      if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
        db.createObjectStore(STORE_SETTINGS)
      }

      // Cloud sync metadata (single record)
      if (!db.objectStoreNames.contains(STORE_SYNC_METADATA)) {
        db.createObjectStore(STORE_SYNC_METADATA)
      }
    }

    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** Helper: wrap an IDBRequest in a Promise. */
export function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** Helper: wrap an IDBTransaction completion in a Promise. */
export function idbTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'))
  })
}
