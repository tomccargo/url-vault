import {
  STORE_VAULT_SNAPSHOTS,
  STORE_VAULT_POINTER,
  idbRequest,
  idbTransaction,
} from './idb-schema'
import { VAULT_POINTER_KEY, VAULT_RETENTION_COUNT } from '@shared/constants'

/** Record stored in vault_snapshots store. */
export interface VaultSnapshotRecord {
  version: number
  blob: string // JSON-stringified SnapshotEnvelope
  savedAt: string // ISO timestamp
}

/** Record stored in vault_pointer store. */
interface VaultPointerRecord {
  version: number
}

/**
 * Save an encrypted vault snapshot to IndexedDB using the atomic pointer-swap pattern:
 *  1. Read the pointer
 *  2. Write the new snapshot under version pointer+1 (never over the current blob)
 *  3. Update the pointer to the new version
 *  4. Delete versions beyond the retention count
 *
 * All four steps run in one readwrite transaction. IndexedDB runs readwrite
 * transactions with overlapping scopes one after another, so two concurrent
 * saves can never read the same pointer and write the same version key; if
 * any step fails the whole transaction aborts and the old pointer and blob
 * stay intact. The requests are chained from their success callbacks (no
 * `await` between them), so the transaction stays active until it commits.
 */
export function saveEncryptedVault(db: IDBDatabase, blob: string): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    let tx: IDBTransaction
    try {
      tx = db.transaction([STORE_VAULT_SNAPSHOTS, STORE_VAULT_POINTER], 'readwrite')
    } catch (err) {
      reject(err)
      return
    }
    const snapshotsStore = tx.objectStore(STORE_VAULT_SNAPSHOTS)
    const pointerStore = tx.objectStore(STORE_VAULT_POINTER)
    let newVersion = 0

    tx.oncomplete = () => resolve(newVersion)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'))

    const pointerRequest = pointerStore.get(VAULT_POINTER_KEY)
    pointerRequest.onsuccess = () => {
      const pointer = pointerRequest.result as VaultPointerRecord | undefined
      newVersion = (pointer?.version ?? 0) + 1

      const record: VaultSnapshotRecord = {
        version: newVersion,
        blob,
        savedAt: new Date().toISOString(),
      }
      snapshotsStore.put(record)
      pointerStore.put({ version: newVersion } satisfies VaultPointerRecord, VAULT_POINTER_KEY)

      // Prune versions at or below the retention cutoff (keys are numeric).
      const cutoff = newVersion - VAULT_RETENTION_COUNT
      if (cutoff > 0) {
        snapshotsStore.delete(IDBKeyRange.upperBound(cutoff))
      }
    }
  })
}

/**
 * Load the current encrypted vault snapshot from IndexedDB.
 * Returns null if no vault has been saved yet.
 */
export async function loadEncryptedVault(db: IDBDatabase): Promise<VaultSnapshotRecord | null> {
  const version = await getPointerVersion(db)
  if (version === 0) return null

  const tx = db.transaction(STORE_VAULT_SNAPSHOTS, 'readonly')
  const store = tx.objectStore(STORE_VAULT_SNAPSHOTS)
  const record = await idbRequest(store.get(version))

  return (record as VaultSnapshotRecord) ?? null
}

/**
 * Get the current vault pointer version.
 * Returns 0 if no vault has been saved yet.
 */
export async function getPointerVersion(db: IDBDatabase): Promise<number> {
  const tx = db.transaction(STORE_VAULT_POINTER, 'readonly')
  const store = tx.objectStore(STORE_VAULT_POINTER)
  const pointer = await idbRequest(store.get(VAULT_POINTER_KEY))

  if (!pointer) return 0
  return (pointer as VaultPointerRecord).version
}

/**
 * Delete all vault data from IndexedDB (for reset).
 */
export async function clearVaultData(db: IDBDatabase): Promise<void> {
  const tx = db.transaction([STORE_VAULT_SNAPSHOTS, STORE_VAULT_POINTER], 'readwrite')
  tx.objectStore(STORE_VAULT_SNAPSHOTS).clear()
  tx.objectStore(STORE_VAULT_POINTER).clear()
  await idbTransaction(tx)
}
