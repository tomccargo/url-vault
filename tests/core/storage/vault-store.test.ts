import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import 'fake-indexeddb/auto'
import { openDatabase } from '@core/storage/idb-schema'
import {
  saveEncryptedVault,
  loadEncryptedVault,
  getPointerVersion,
  clearVaultData,
} from '@core/storage/vault-store'
import {
  getSetting,
  setSetting,
  getAllSettings,
  deleteSetting,
  clearSettings,
} from '@core/storage/settings-store'

let db: IDBDatabase

beforeEach(async () => {
  db = await openDatabase(indexedDB)
})

afterEach(() => {
  db.close()
  // Reset fake-indexeddb between tests
  indexedDB.deleteDatabase('url-vault')
})

describe('openDatabase', () => {
  it('creates all required object stores', () => {
    const storeNames = Array.from(db.objectStoreNames)
    expect(storeNames).toContain('vault_snapshots')
    expect(storeNames).toContain('vault_pointer')
    expect(storeNames).toContain('settings')
    expect(storeNames).toContain('sync_metadata')
  })
})

describe('vault-store', () => {
  it('returns null when no vault exists', async () => {
    const record = await loadEncryptedVault(db)
    expect(record).toBeNull()
  })

  it('returns version 0 when no vault exists', async () => {
    const version = await getPointerVersion(db)
    expect(version).toBe(0)
  })

  it('saves and loads an encrypted vault', async () => {
    const blob = JSON.stringify({ encrypted: 'data' })
    const version = await saveEncryptedVault(db, blob)

    expect(version).toBe(1)

    const record = await loadEncryptedVault(db)
    expect(record).not.toBeNull()
    expect(record!.version).toBe(1)
    expect(record!.blob).toBe(blob)
    expect(record!.savedAt).toBeTruthy()
  })

  it('increments version on subsequent saves', async () => {
    await saveEncryptedVault(db, 'blob-1')
    await saveEncryptedVault(db, 'blob-2')
    const version = await saveEncryptedVault(db, 'blob-3')

    expect(version).toBe(3)

    const record = await loadEncryptedVault(db)
    expect(record!.version).toBe(3)
    expect(record!.blob).toBe('blob-3')
  })

  it('pointer always points to latest version', async () => {
    await saveEncryptedVault(db, 'blob-1')
    await saveEncryptedVault(db, 'blob-2')

    const version = await getPointerVersion(db)
    expect(version).toBe(2)
  })

  it('cleans up old versions beyond retention count', async () => {
    // Retention count is 3, so after 5 saves, versions 1 and 2 should be cleaned up
    for (let i = 1; i <= 5; i++) {
      await saveEncryptedVault(db, `blob-${i}`)
    }

    // Versions 1 and 2 should be deleted, 3-5 should remain
    const tx = db.transaction('vault_snapshots', 'readonly')
    const store = tx.objectStore('vault_snapshots')

    const allRecords = await new Promise<unknown[]>((resolve, reject) => {
      const request = store.getAll()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })

    // Exactly VAULT_RETENTION_COUNT (3) records remain: versions 3, 4, 5
    expect((allRecords as { version: number }[]).map((r) => r.version).sort()).toEqual([3, 4, 5])
  })

  it('concurrent saves get distinct versions and never overwrite each other', async () => {
    const versions = await Promise.all(
      Array.from({ length: 5 }, (_, i) => saveEncryptedVault(db, `blob-${i + 1}`)),
    )

    expect([...versions].sort()).toEqual([1, 2, 3, 4, 5])
    expect(await getPointerVersion(db)).toBe(5)

    // The pointer names the blob of the save that got version 5.
    const record = await loadEncryptedVault(db)
    expect(record!.blob).toBe(`blob-${versions.indexOf(5) + 1}`)

    // Each retained version still holds the blob of the save that got it.
    const tx = db.transaction('vault_snapshots', 'readonly')
    const all = await new Promise<{ version: number; blob: string }[]>((resolve, reject) => {
      const request = tx.objectStore('vault_snapshots').getAll()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    expect(all.map((r) => r.version).sort()).toEqual([3, 4, 5])
    for (const r of all) {
      expect(r.blob).toBe(`blob-${versions.indexOf(r.version) + 1}`)
    }
  })

  it('clearVaultData removes all vault data', async () => {
    await saveEncryptedVault(db, 'blob-1')
    await saveEncryptedVault(db, 'blob-2')

    await clearVaultData(db)

    const version = await getPointerVersion(db)
    expect(version).toBe(0)

    const record = await loadEncryptedVault(db)
    expect(record).toBeNull()
  })
})

describe('settings-store', () => {
  it('returns undefined for non-existent key', async () => {
    const value = await getSetting(db, 'nonexistent')
    expect(value).toBeUndefined()
  })

  it('sets and gets a string setting', async () => {
    await setSetting(db, 'theme', 'dark')
    const value = await getSetting<string>(db, 'theme')
    expect(value).toBe('dark')
  })

  it('sets and gets a number setting', async () => {
    await setSetting(db, 'timeout', 30)
    const value = await getSetting<number>(db, 'timeout')
    expect(value).toBe(30)
  })

  it('sets and gets a boolean setting', async () => {
    await setSetting(db, 'enabled', true)
    const value = await getSetting<boolean>(db, 'enabled')
    expect(value).toBe(true)
  })

  it('sets and gets an object setting', async () => {
    const obj = { width: 420, height: 600 }
    await setSetting(db, 'window', obj)
    const value = await getSetting<typeof obj>(db, 'window')
    expect(value).toEqual(obj)
  })

  it('overwrites existing setting', async () => {
    await setSetting(db, 'key', 'old')
    await setSetting(db, 'key', 'new')
    const value = await getSetting<string>(db, 'key')
    expect(value).toBe('new')
  })

  it('gets all settings', async () => {
    await setSetting(db, 'a', 1)
    await setSetting(db, 'b', 'two')
    await setSetting(db, 'c', true)

    const all = await getAllSettings(db)
    expect(all).toEqual({ a: 1, b: 'two', c: true })
  })

  it('returns empty object when no settings exist', async () => {
    const all = await getAllSettings(db)
    expect(all).toEqual({})
  })

  it('deletes a setting', async () => {
    await setSetting(db, 'key', 'value')
    await deleteSetting(db, 'key')
    const value = await getSetting(db, 'key')
    expect(value).toBeUndefined()
  })

  it('clearSettings removes all settings', async () => {
    await setSetting(db, 'a', 1)
    await setSetting(db, 'b', 2)
    await clearSettings(db)

    const all = await getAllSettings(db)
    expect(all).toEqual({})
  })
})
