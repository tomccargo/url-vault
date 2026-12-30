import { describe, it, expect, beforeEach, vi } from 'vitest'

// Test-speed PBKDF2; the envelope's minimum iteration bound follows it.
vi.mock('@shared/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/constants')>()),
  KDF_ITERATIONS: 1000,
}))

import { SyncEngine, SettingsStoreInterface } from '../../../src/core/sync/sync-engine'
import type { SyncProvider } from '../../../src/core/sync/provider-interface'
import { VaultModel } from '../../../src/core/data/vault-model'
import { deriveVaultKey, generateSalt } from '../../../src/core/crypto/kdf'
import { encodeSnapshot } from '../../../src/core/crypto/snapshot-codec'
import type { SyncMetadata } from '../../../src/core/data/types'

const TEST_ITERATIONS = 1000
const MASTER_PASSWORD = 'super-secret-password'
const VAULT_SALT = generateSalt()

/** In-memory simulated cloud file server (simulating Google Drive backend) */
class SimulatedCloudServer {
  public fileData: ArrayBuffer | null = null
  public version: number = 0

  asProvider(): SyncProvider {
    return {
      authenticate: async () => 'test-token',
      signOut: async () => {},
      probeRemoteFile: async () => {
        if (!this.fileData) return null
        return { fileId: 'simulated-vault-file', token: String(this.version) }
      },
      ensureRemoteFile: async () => {
        return { fileId: 'simulated-vault-file', token: String(this.version) }
      },
      downloadSnapshot: async () => {
        if (!this.fileData) throw new Error('Remote file not found')
        return { data: this.fileData, token: String(this.version) }
      },
      uploadSnapshot: async (_fileId, data, ifMatchToken) => {
        // If an ifMatchToken was provided and doesn't match current version, throw CONFLICT
        if (ifMatchToken && ifMatchToken !== String(this.version) && this.version > 0) {
          throw new Error('CONFLICT')
        }
        this.fileData = data
        this.version += 1
        return { token: String(this.version) }
      },
      getRemoteInfo: async () => ({
        size: this.fileData?.byteLength,
        lastModifiedAt: new Date().toISOString(),
      }),
    }
  }
}

function makeSettingsStore(): SettingsStoreInterface & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {}
  return {
    data,
    getSetting: async (key) => data[key] ?? null,
    setSetting: async (key, value) => {
      data[key] = value
    },
  }
}

describe('Multi-Client Cloud Sync Integration', () => {
  let cloud: SimulatedCloudServer
  let vaultKey: CryptoKey

  beforeEach(async () => {
    cloud = new SimulatedCloudServer()
    vaultKey = await deriveVaultKey(MASTER_PASSWORD, VAULT_SALT, TEST_ITERATIONS)
  })

  it('syncs new bookmarks from Client A to Client B', async () => {
    // 1. Setup Client A
    const settingsA = makeSettingsStore()
    const modelA = VaultModel.createEmpty('client-a')
    const engineA = new SyncEngine({
      provider: cloud.asProvider(),
      providerName: 'drive',
      key: vaultKey,
      salt: VAULT_SALT,
      deviceId: 'client-a',
      settingsStore: settingsA,
      kdfIterations: TEST_ITERATIONS,
    })

    // Client A adds bookmarks and folders
    const workFolder = modelA.addFolder({ name: 'Work' })
    modelA.addBookmark({
      title: 'GitHub',
      url: 'https://github.com',
      parentFolderId: workFolder.id,
    })
    modelA.addBookmark({ title: 'Hacker News', url: 'https://news.ycombinator.com' })

    // Client A performs sync
    const resA1 = await engineA.triggerSync(modelA)
    expect(resA1.updatedModel).toBeUndefined() // Pushed up without changes
    expect(cloud.version).toBe(1)

    // 2. Setup Client B (starts empty)
    const settingsB = makeSettingsStore()
    let modelB = VaultModel.createEmpty('client-b')
    const engineB = new SyncEngine({
      provider: cloud.asProvider(),
      providerName: 'drive',
      key: vaultKey,
      salt: VAULT_SALT,
      deviceId: 'client-b',
      settingsStore: settingsB,
      kdfIterations: TEST_ITERATIONS,
    })

    // Client B performs sync
    const resB1 = await engineB.triggerSync(modelB)
    expect(resB1.updatedModel).toBeDefined()

    // Apply merged model to Client B
    modelB = resB1.updatedModel!

    // Verify Client B has all data from Client A
    const userFoldersB = Array.from(modelB.foldersById.values()).filter(
      (f) => f.name !== 'Root' && !f.deletedAt,
    )
    const bookmarksB = Array.from(modelB.bookmarksById.values()).filter((b) => !b.deletedAt)
    expect(userFoldersB).toHaveLength(1)
    expect(userFoldersB[0].name).toBe('Work')
    expect(bookmarksB).toHaveLength(2)
    expect(bookmarksB.map((b) => b.title).sort()).toEqual(['GitHub', 'Hacker News'])
  })

  it('performs seamless 3-way merge on concurrent offline additions', async () => {
    // Initial sync of a baseline vault
    const settingsA = makeSettingsStore()
    let modelA = VaultModel.createEmpty('client-a')
    const baseFolder = modelA.addFolder({ name: 'Shared' })
    modelA.addBookmark({
      title: 'Search',
      url: 'https://google.com',
      parentFolderId: baseFolder.id,
    })

    const engineA = new SyncEngine({
      provider: cloud.asProvider(),
      providerName: 'drive',
      key: vaultKey,
      salt: VAULT_SALT,
      deviceId: 'client-a',
      settingsStore: settingsA,
      kdfIterations: TEST_ITERATIONS,
    })

    await engineA.triggerSync(modelA)

    // Client B joins and syncs baseline
    const settingsB = makeSettingsStore()
    let modelB = VaultModel.createEmpty('client-b')
    const engineB = new SyncEngine({
      provider: cloud.asProvider(),
      providerName: 'drive',
      key: vaultKey,
      salt: VAULT_SALT,
      deviceId: 'client-b',
      settingsStore: settingsB,
      kdfIterations: TEST_ITERATIONS,
    })

    const initialSyncB = await engineB.triggerSync(modelB)
    modelB = initialSyncB.updatedModel!

    // Now both clients make CONCURRENT offline edits:
    // Client A adds "Client A Bookmark"
    modelA.addBookmark({
      title: 'Client A Bookmark',
      url: 'https://a.example.com',
      parentFolderId: baseFolder.id,
    })

    // Client B adds "Client B Bookmark"
    modelB.addBookmark({
      title: 'Client B Bookmark',
      url: 'https://b.example.com',
      parentFolderId: baseFolder.id,
    })

    // Client A syncs first (succeeds)
    await engineA.triggerSync(modelA)

    // Client B syncs second (detects remote changed -> downloads -> 3-way merges -> uploads)
    const syncB2 = await engineB.triggerSync(modelB)
    expect(syncB2.updatedModel).toBeDefined()
    modelB = syncB2.updatedModel!

    // Client A syncs again to catch up with B's additions
    const syncA3 = await engineA.triggerSync(modelA)
    expect(syncA3.updatedModel).toBeDefined()
    modelA = syncA3.updatedModel!

    // Both clients now have identical sets of bookmarks!
    const titlesA = Array.from(modelA.bookmarksById.values())
      .map((b) => b.title)
      .sort()
    const titlesB = Array.from(modelB.bookmarksById.values())
      .map((b) => b.title)
      .sort()

    expect(titlesA).toEqual(['Client A Bookmark', 'Client B Bookmark', 'Search'])
    expect(titlesB).toEqual(['Client A Bookmark', 'Client B Bookmark', 'Search'])
  })

  it('propagates reorders and moves between clients without duplicating items', async () => {
    const makeEngine = (
      deviceId: string,
      settingsStore: SettingsStoreInterface,
      mode?: 'keep_remote',
    ) =>
      new SyncEngine({
        provider: cloud.asProvider(),
        providerName: 'drive',
        key: vaultKey,
        salt: VAULT_SALT,
        deviceId,
        settingsStore,
        kdfIterations: TEST_ITERATIONS,
        conflictResolution: mode,
      })

    const settingsA = makeSettingsStore()
    let modelA = VaultModel.createEmpty('client-a')
    const folder = modelA.addFolder({ name: 'Folder' })
    const x = modelA.addBookmark({ title: 'X', url: 'https://x.test' })
    const y = modelA.addBookmark({ title: 'Y', url: 'https://y.test' })
    const z = modelA.addBookmark({ title: 'Z', url: 'https://z.test' })
    const root = modelA.rootFolderId
    await makeEngine('client-a', settingsA).triggerSync(modelA)

    // B adopts A's vault (same root), then later syncs merge.
    const settingsB = makeSettingsStore()
    let modelB = (
      await makeEngine('client-b', settingsB, 'keep_remote').triggerSync(
        VaultModel.createEmpty('client-b'),
      )
    ).updatedModel!
    expect(modelB.childrenOrderByFolderId.get(root)).toEqual([z.id, y.id, x.id, folder.id])

    // Real clock: keep each change in a later millisecond than the previous one.
    const tick = () => new Promise((r) => setTimeout(r, 5))

    // A reorders (no item changes at all) and syncs.
    await tick()
    modelA.reorderItem(x.id, 0)
    await makeEngine('client-a', settingsA).triggerSync(modelA)

    // B syncs: the reorder arrives.
    modelB = (await makeEngine('client-b', settingsB).triggerSync(modelB)).updatedModel!
    expect(modelB.childrenOrderByFolderId.get(root)).toEqual([x.id, z.id, y.id, folder.id])

    // B moves Y into the folder; A reorders root concurrently (newer root order).
    await tick()
    modelB.moveItem(y.id, folder.id, 0)
    await makeEngine('client-b', settingsB).triggerSync(modelB)
    await tick()
    modelA.reorderItem(z.id, 0)
    modelA = (await makeEngine('client-a', settingsA).triggerSync(modelA)).updatedModel!

    expect(modelA.childrenOrderByFolderId.get(root)).toEqual([z.id, x.id, folder.id])
    expect(modelA.childrenOrderByFolderId.get(folder.id)).toEqual([y.id])
    expect(modelA.getChildren(root).map((i) => i.id)).not.toContain(y.id)
  })

  it('detects KEY_ROTATED when Client A changes master password', async () => {
    // 1. Initial sync with original password
    const settingsA = makeSettingsStore()
    const modelA = VaultModel.createEmpty('client-a')
    modelA.addBookmark({ title: 'Secret', url: 'https://vault.test' })

    const engineA = new SyncEngine({
      provider: cloud.asProvider(),
      providerName: 'drive',
      key: vaultKey,
      salt: VAULT_SALT,
      deviceId: 'client-a',
      settingsStore: settingsA,
      kdfIterations: TEST_ITERATIONS,
    })
    await engineA.triggerSync(modelA)

    // 2. Client B syncs original state
    const settingsB = makeSettingsStore()
    let modelB = VaultModel.createEmpty('client-b')
    const engineB = new SyncEngine({
      provider: cloud.asProvider(),
      providerName: 'drive',
      key: vaultKey,
      salt: VAULT_SALT,
      deviceId: 'client-b',
      settingsStore: settingsB,
      kdfIterations: TEST_ITERATIONS,
    })
    const resB1 = await engineB.triggerSync(modelB)
    modelB = resB1.updatedModel!

    // 3. Client A changes master password (new salt and key, uses keep_local to push new encrypted envelope)
    const newSalt = generateSalt()
    const newKey = await deriveVaultKey('brand-new-password', newSalt, TEST_ITERATIONS)

    const engineANew = new SyncEngine({
      provider: cloud.asProvider(),
      providerName: 'drive',
      key: newKey,
      salt: newSalt,
      deviceId: 'client-a',
      settingsStore: settingsA,
      conflictResolution: 'keep_local',
      kdfIterations: TEST_ITERATIONS,
    })
    await engineANew.triggerSync(modelA)

    // 4. Client B syncs with old key -> throws KEY_ROTATED error
    await expect(engineB.triggerSync(modelB)).rejects.toThrow('KEY_ROTATED')
  })
})
