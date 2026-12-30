import { describe, it, expect, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'

// Drop PBKDF2 to test-speed iterations for every module importing the constant
vi.mock('@shared/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/constants')>()),
  KDF_ITERATIONS: 1000,
}))

vi.mock('@core/sync/google-drive', () => ({
  GoogleDriveProvider: vi.fn(),
}))

import { VaultSession, SYNC_ABORTED } from '../../src/background/session-host'
import { createMemorySessionCache } from '../../src/background/session-cache'
import { createMemoryPendingCaptureStore } from '../../src/background/pending-captures'
import { createManualAutoSyncScheduler } from '../../src/background/auto-sync'
import { GoogleDriveProvider } from '@core/sync/google-drive'
import type { SyncProvider } from '@core/sync/provider-interface'
import {
  decodeSnapshot,
  decodeSnapshotWithKey,
  encodeSnapshot,
  validateEnvelope,
  getEnvelopeSalt,
} from '@core/crypto/snapshot-codec'
import { deriveVaultKey, generateSalt } from '@core/crypto/kdf'
import { VaultModel } from '@core/data/vault-model'
import { openDatabase } from '@core/storage/idb-schema'
import { loadEncryptedVault, getPointerVersion } from '@core/storage/vault-store'
import type { VaultPayload, SyncMetadata } from '@core/data/types'
import type { ParsedNode } from '@core/data/html-codec'

const PASSWORD = 'session-password'
const NEW_PASSWORD = 'rotated-password'
const FILE_ID = 'remote-file-1'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function installProvider(overrides: Partial<SyncProvider> = {}): SyncProvider {
  const provider: SyncProvider = {
    authenticate: vi.fn().mockResolvedValue('access-token'),
    signOut: vi.fn().mockResolvedValue(undefined),
    probeRemoteFile: vi.fn().mockResolvedValue(null),
    ensureRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: '' }),
    downloadSnapshot: vi.fn().mockResolvedValue({ data: new ArrayBuffer(0), token: '' }),
    uploadSnapshot: vi.fn().mockResolvedValue({ token: 'token-after-upload' }),
    getRemoteInfo: vi.fn().mockResolvedValue({}),
    ...overrides,
  } as SyncProvider
  // A `function`, not an arrow: the code under test calls it with `new`.
  vi.mocked(GoogleDriveProvider).mockImplementation(function () {
    return provider as unknown as GoogleDriveProvider
  })
  return provider
}

async function currentEnvelope() {
  const db = await openDatabase(indexedDB)
  const record = await loadEncryptedVault(db)
  db.close()
  expect(record).not.toBeNull()
  return validateEnvelope(JSON.parse(record!.blob))
}

async function pointerVersion() {
  const db = await openDatabase(indexedDB)
  const version = await getPointerVersion(db)
  db.close()
  return version
}

async function persistedPayload(password: string): Promise<VaultPayload> {
  return decodeSnapshot<VaultPayload>(await currentEnvelope(), password)
}

function liveTitles(payload: VaultPayload | undefined): string[] {
  return (payload?.bookmarks ?? []).filter((b) => !b.deletedAt).map((b) => b.title)
}

/** The current vault key, derived like a second device would. */
async function currentKey(password = PASSWORD) {
  const envelope = await currentEnvelope()
  const salt = getEnvelopeSalt(envelope)
  return { salt, key: await deriveVaultKey(password, salt, envelope.kdf.iterations) }
}

async function encodeToBuffer(payload: VaultPayload, key: CryptoKey, salt: Uint8Array) {
  const envelope = await encodeSnapshot(payload, key, salt, {
    iterations: 1000,
    dbVersion: payload.dbVersion,
  })
  return new TextEncoder().encode(JSON.stringify(envelope)).buffer as ArrayBuffer
}

function makeSession(cache = createMemorySessionCache()) {
  const autoSync = createManualAutoSyncScheduler()
  const pendingCaptures = createMemoryPendingCaptureStore()
  const session = new VaultSession(cache, { autoSync, pendingCaptures })
  return { session, cache, autoSync, pendingCaptures }
}

async function rootId(session: VaultSession) {
  return (await session.getStatus()).vaultState!.rootFolderId
}

async function addBookmark(session: VaultSession, title: string, url: string) {
  return session.applyMutation({
    type: 'CREATE',
    target: 'bookmark',
    parentId: await rootId(session),
    data: { title, url },
  })
}

const SYNC_METADATA: SyncMetadata = {
  provider: 'drive',
  remoteFileId: FILE_ID,
  lastRemoteToken: 'token-old',
  lastSyncAt: null,
  lastSyncedDbVersion: 0,
}

afterEach(async () => {
  vi.restoreAllMocks()
  await new VaultSession(createMemorySessionCache(), {
    autoSync: createManualAutoSyncScheduler(),
    pendingCaptures: createMemoryPendingCaptureStore(),
  }).reset()
})

describe('exclusive queue: concurrent state changes', () => {
  it('keeps every one of many concurrent mutations, in memory and on disk', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    const parentId = await rootId(session)

    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        session.applyMutation({
          type: 'CREATE',
          target: 'bookmark',
          parentId,
          data: { title: `BM ${i}`, url: `https://m${i}.example` },
        }),
      ),
    )

    expect(liveTitles((await session.getStatus()).vaultState)).toHaveLength(20)
    expect(liveTitles(await persistedPayload(PASSWORD))).toHaveLength(20)
    await session.lock()
  })

  it('broadcasts vault states in commit order (dbVersion never goes back)', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    const parentId = await rootId(session)
    const versions: number[] = []
    session.onVaultChange = (payload) => versions.push(payload.dbVersion)

    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        session.applyMutation({
          type: 'CREATE',
          target: 'bookmark',
          parentId,
          data: { title: `BM ${i}`, url: `https://o${i}.example` },
        }),
      ),
    )
    expect(versions).toEqual([...versions].sort((a, b) => a - b))
    await session.lock()
  })

  it('shares one rehydration between concurrent calls after a worker restart', async () => {
    const cache = createMemorySessionCache()
    const first = makeSession(cache).session
    await first.unlock(PASSWORD)

    const { session: restarted } = makeSession(cache)
    const importSpy = vi.spyOn(crypto.subtle, 'importKey')
    const statuses = await Promise.all(Array.from({ length: 5 }, () => restarted.getStatus()))

    expect(statuses.every((s) => !s.isLocked)).toBe(true)
    expect(importSpy).toHaveBeenCalledTimes(1)
    await restarted.lock()
  })

  it('a lock called while a cold rehydration is pending wins', async () => {
    const cache = createMemorySessionCache()
    const first = makeSession(cache).session
    await first.unlock(PASSWORD)

    const { session: restarted } = makeSession(cache)
    const pending = restarted.getStatus()
    const lockDone = restarted.lock()
    const status = await pending
    await lockDone

    expect(status.isLocked).toBe(true)
    expect(restarted.isUnlockedInMemory()).toBe(false)
    expect(await cache.get()).toBeNull()
    expect((await restarted.getStatus()).isLocked).toBe(true)
  })

  it('an activity ping racing a lock never restores the cached key', async () => {
    const { session, cache } = makeSession()
    await session.unlock(PASSWORD)

    await Promise.all([session.activityPing(), session.lock(), session.activityPing()])

    expect(await cache.get()).toBeNull()
    expect((await session.getStatus()).isLocked).toBe(true)
  })

  it('a mutation in flight when the lock comes does not bring the session back', async () => {
    const { session, cache } = makeSession()
    await session.unlock(PASSWORD)
    const parentId = await rootId(session)

    const mutation = session.applyMutation({
      type: 'CREATE',
      target: 'bookmark',
      parentId,
      data: { title: 'Racing', url: 'https://race.example' },
    })
    await session.lock()
    await mutation.catch(() => undefined)

    expect(session.isUnlockedInMemory()).toBe(false)
    expect(await cache.get()).toBeNull()
  })
})

describe('auto-logout on the in-memory fast path', () => {
  it('locks on the next RPC once the in-memory activity time is past the timeout', async () => {
    const { session, cache } = makeSession()
    await session.unlock(PASSWORD)
    await session.setSetting('auto_logout_minutes', 1)
    let locked = 0
    session.onLocked = () => locked++

    const realNow = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 2 * 60_000)

    expect(await session.ensureSession()).toBe(false)
    expect(locked).toBe(1)
    expect(await cache.get()).toBeNull()
  })
})

describe('sync: edits during a sync, one sync at a time, lock and key change', () => {
  async function remoteWith(session: VaultSession, title: string) {
    const { key, salt } = await currentKey()
    const remote = VaultModel.fromPayload((await session.getStatus()).vaultState!)
    remote.addBookmark({ title, url: `https://${title.replace(/\s/g, '').toLowerCase()}.example` })
    return encodeToBuffer(remote.toPayload(), key, salt)
  }

  it('merges an edit made during the sync with the sync result', async () => {
    const { session, autoSync } = makeSession()
    await session.unlock(PASSWORD)
    await addBookmark(session, 'Local BM', 'https://local.example')
    await session.setSetting('sync_metadata', SYNC_METADATA)

    const remoteData = await remoteWith(session, 'Remote BM')
    const download = deferred<{ data: ArrayBuffer; token: string }>()
    const downloadStarted = deferred<void>()
    installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 'token-new' }),
      downloadSnapshot: vi.fn(() => {
        downloadStarted.resolve()
        return download.promise
      }),
      uploadSnapshot: vi.fn().mockResolvedValue({ token: 'token-merged' }),
    })

    const sync = session.triggerSync()
    await downloadStarted.promise
    await addBookmark(session, 'During Sync', 'https://during.example')
    autoSync.cancel()
    download.resolve({ data: remoteData, token: 'token-new' })
    const result = await sync

    expect(result.success).toBe(true)
    const live = (await session.getStatus()).vaultState!
    expect(liveTitles(live)).toEqual(
      expect.arrayContaining(['Local BM', 'Remote BM', 'During Sync']),
    )
    expect(liveTitles(await persistedPayload(PASSWORD))).toEqual(
      expect.arrayContaining(['Local BM', 'Remote BM', 'During Sync']),
    )
    // The local version stays ahead of the synced one, so the next sync
    // uploads the edit; an auto-sync was scheduled for it.
    const metadata = (await session.getSetting('sync_metadata')) as SyncMetadata
    expect(live.dbVersion).toBeGreaterThan(metadata.lastSyncedDbVersion)
    expect(autoSync.pending).toBe(true)
    await session.lock()
  })

  it('runs two sync requests one after the other, never at the same time', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    let inFlight = 0
    let maxInFlight = 0
    installProvider({
      authenticate: vi.fn(async () => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 10))
        inFlight--
        return 'token'
      }),
    })

    const results = await Promise.all([session.triggerSync('drive'), session.triggerSync('drive')])
    expect(results.every((r) => r.success)).toBe(true)
    expect(maxInFlight).toBe(1)
    await session.lock()
  })

  it('discards the result when the vault is locked during the sync', async () => {
    const { session, cache } = makeSession()
    await session.unlock(PASSWORD)
    await session.setSetting('sync_metadata', SYNC_METADATA)
    const remoteData = await remoteWith(session, 'Remote BM')
    const versionBefore = await pointerVersion()

    const download = deferred<{ data: ArrayBuffer; token: string }>()
    const downloadStarted = deferred<void>()
    installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 'token-new' }),
      downloadSnapshot: vi.fn(() => {
        downloadStarted.resolve()
        return download.promise
      }),
    })

    const sync = session.triggerSync()
    await downloadStarted.promise
    await session.lock()
    download.resolve({ data: remoteData, token: 'token-new' })
    const result = await sync

    expect(result.success).toBe(false)
    expect(session.isUnlockedInMemory()).toBe(false)
    expect(await cache.get()).toBeNull()
    expect(await pointerVersion()).toBe(versionBefore)
    // Metadata not advanced: the next sync downloads and merges again
    const metadata = (await session.getSetting('sync_metadata')) as SyncMetadata
    expect(metadata.lastRemoteToken).toBe('token-old')
  })

  it('discards the result when the key changed during the sync', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    await session.setSetting('sync_metadata', SYNC_METADATA)
    const remoteData = await remoteWith(session, 'Remote BM')

    // Another vault (other salt) to restore while the sync is in flight
    const otherSalt = generateSalt()
    const otherKey = await deriveVaultKey(PASSWORD, otherSalt, 1000)
    const other = VaultModel.createEmpty('device-c')
    other.addBookmark({ title: 'Other Vault BM', url: 'https://other.example' })
    const otherBlob = new TextDecoder().decode(
      await encodeToBuffer(other.toPayload(), otherKey, otherSalt),
    )

    const download = deferred<{ data: ArrayBuffer; token: string }>()
    const downloadStarted = deferred<void>()
    installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 'token-new' }),
      downloadSnapshot: vi.fn(() => {
        downloadStarted.resolve()
        return download.promise
      }),
    })

    const sync = session.triggerSync()
    await downloadStarted.promise
    expect((await session.restoreFromFile(otherBlob, PASSWORD)).success).toBe(true)
    download.resolve({ data: remoteData, token: 'token-new' })
    const result = await sync

    expect(result).toEqual({ success: false, error: SYNC_ABORTED })
    expect(liveTitles((await session.getStatus()).vaultState)).toEqual(['Other Vault BM'])
    await session.lock()
  })

  it('background syncs are non-interactive and report AUTH_REQUIRED as a sync error', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    await session.setSetting('sync_metadata', SYNC_METADATA)
    const provider = installProvider({
      authenticate: vi.fn().mockRejectedValue(new Error('AUTH_REQUIRED')),
    })
    const completed: unknown[] = []
    session.onSyncCompleted = (r) => completed.push(r)

    const result = await session.autoSync()

    expect(provider.authenticate).toHaveBeenCalledWith({ interactive: false })
    expect(result).toEqual({ success: false, error: 'AUTH_REQUIRED' })
    expect(completed).toEqual([{ success: false, error: 'AUTH_REQUIRED' }])
    await session.lock()
  })

  it('a manual sync stays interactive', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    const provider = installProvider()
    await session.triggerSync('drive')
    expect(provider.authenticate).toHaveBeenCalledWith({ interactive: true })
    await session.lock()
  })

  it('autoSync does nothing without sync configured', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    const provider = installProvider()
    expect(await session.autoSync()).toBeNull()
    expect(provider.authenticate).not.toHaveBeenCalled()
    await session.lock()
  })

  it('schedules the debounced auto-sync alarm after a mutation and cancels it on lock', async () => {
    const { session, autoSync } = makeSession()
    await session.unlock(PASSWORD)
    await addBookmark(session, 'A', 'https://a.example')
    expect(autoSync.pending).toBe(true)
    await session.lock()
    expect(autoSync.pending).toBe(false)
  })
})

describe('password change', () => {
  it('a mutation concurrent with the rekey ends up encrypted under the new password', async () => {
    const { session, cache } = makeSession()
    await session.unlock(PASSWORD)
    const parentId = await rootId(session)

    await Promise.all([
      session.changePassword(PASSWORD, NEW_PASSWORD),
      session.applyMutation({
        type: 'CREATE',
        target: 'bookmark',
        parentId,
        data: { title: 'Concurrent', url: 'https://concurrent.example' },
      }),
    ])

    const envelope = await currentEnvelope()
    const payload = await decodeSnapshot<VaultPayload>(envelope, NEW_PASSWORD)
    expect(liveTitles(payload)).toContain('Concurrent')
    // Cached salt and on-disk salt agree
    expect((await cache.get())!.saltB64).toBe(envelope.kdf.salt)
    await session.lock()
  })

  it('holds the session key non-extractable after unlock and after a rekey', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    expect((session as any).key.extractable).toBe(false)
    await session.changePassword(PASSWORD, NEW_PASSWORD)
    expect((session as any).key.extractable).toBe(false)
    await session.lock()
  })

  it('cancels a pending auto-sync before the rekey', async () => {
    const { session, autoSync } = makeSession()
    await session.unlock(PASSWORD)
    await addBookmark(session, 'A', 'https://a.example')
    expect(autoSync.pending).toBe(true)
    await session.changePassword(PASSWORD, NEW_PASSWORD)
    expect(autoSync.pending).toBe(false)
    await session.lock()
  })

  it('after a failed rekey push, the next sync runs as keep_local and clears the flag', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    await addBookmark(session, 'A', 'https://a.example')
    await session.setSetting('sync_metadata', { ...SYNC_METADATA, lastRemoteToken: 't1' })

    const provider = installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 't1' }),
      uploadSnapshot: vi
        .fn()
        .mockResolvedValueOnce({ token: 't2' }) // pre-sync plain upload, old key
        .mockRejectedValueOnce(new Error('NETWORK_ERROR')), // rekey push fails
    })

    const result = await session.changePassword(PASSWORD, NEW_PASSWORD)
    expect(result.syncWarning).toMatch(/Sync manually/)
    expect(await session.getSetting('sync_rekey_pending')).toBe(true)

    // The manual sync the warning asks for: a keep_local push, no download
    vi.mocked(provider.uploadSnapshot).mockResolvedValue({ token: 't3' })
    vi.mocked(provider.downloadSnapshot).mockClear()
    const sync = await session.triggerSync()
    expect(sync.success).toBe(true)
    expect(provider.downloadSnapshot).not.toHaveBeenCalled()
    const calls = vi.mocked(provider.uploadSnapshot).mock.calls
    const last = calls[calls.length - 1]
    expect(last[2]).toBe('')
    const pushed = validateEnvelope(JSON.parse(new TextDecoder().decode(last[1])))
    await expect(decodeSnapshot(pushed, NEW_PASSWORD)).resolves.toBeTruthy()
    expect(await session.getSetting('sync_rekey_pending')).toBe(false)
    await session.lock()
  })
})

describe('importVault verifies before it writes', () => {
  it('writes nothing and reports PASSWORD_MISMATCH for a snapshot of another key', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    await addBookmark(session, 'Mine', 'https://mine.example')
    const versionBefore = await pointerVersion()

    const salt = generateSalt()
    const key = await deriveVaultKey('other-password', salt, 1000)
    const foreign = new TextDecoder().decode(
      await encodeToBuffer(VaultModel.createEmpty('x').toPayload(), key, salt),
    )

    expect(await session.importVault(foreign)).toEqual({
      success: false,
      error: 'PASSWORD_MISMATCH',
    })
    expect(await pointerVersion()).toBe(versionBefore)
    expect(liveTitles((await session.getStatus()).vaultState)).toEqual(['Mine'])
    await session.lock()
  })

  it('replaces the vault with a snapshot of the current key', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    const blob = await session.exportVault()
    await addBookmark(session, 'After Export', 'https://after.example')

    expect(await session.importVault(blob)).toEqual({ success: true })
    expect(liveTitles((await session.getStatus()).vaultState)).toEqual([])
    expect(liveTitles(await persistedPayload(PASSWORD))).toEqual([])
    await session.lock()
  })

  it('requires an unlocked session', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    const blob = await session.exportVault()
    await session.lock()
    await expect(session.importVault(blob)).rejects.toThrow('VAULT_LOCKED')
  })
})

describe('restoreFromFile and sync metadata', () => {
  it('keeps sync_metadata when the restored vault has the same salt', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    await session.setSetting('sync_metadata', SYNC_METADATA)
    const blob = await session.exportVault()
    await session.lock()

    expect((await session.restoreFromFile(blob, PASSWORD)).success).toBe(true)
    expect(await session.getSetting('sync_metadata')).toEqual(SYNC_METADATA)
    await session.lock()
  })

  it('clears sync_metadata when the restored vault has another salt', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    await session.setSetting('sync_metadata', SYNC_METADATA)
    await session.lock()

    const salt = generateSalt()
    const key = await deriveVaultKey(PASSWORD, salt, 1000)
    const blob = new TextDecoder().decode(
      await encodeToBuffer(VaultModel.createEmpty('y').toPayload(), key, salt),
    )
    expect((await session.restoreFromFile(blob, PASSWORD)).success).toBe(true)
    expect(await session.getSetting('sync_metadata')).toBeNull()
    await session.lock()
  })

  it('derives the key once', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    const blob = await session.exportVault()
    await session.lock()

    const deriveSpy = vi.spyOn(crypto.subtle, 'deriveKey')
    expect((await session.restoreFromFile(blob, PASSWORD)).success).toBe(true)
    expect(deriveSpy).toHaveBeenCalledTimes(1)
    await session.lock()
  })
})

describe('restoreFromCloud merges a local vault of the same lineage', () => {
  it('merges the local vault when it decrypts with the password, deriving once', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    await addBookmark(session, 'Shared BM', 'https://shared.example')
    const { key, salt } = await currentKey()
    // The remote branches off here and gains a bookmark the local vault lacks
    const remote = VaultModel.fromPayload((await session.getStatus()).vaultState!)
    remote.addBookmark({ title: 'Remote BM', url: 'https://remote.example' })
    const remotePayload = remote.toPayload()
    // ...while the local vault gains one the remote lacks
    await addBookmark(session, 'Local Only', 'https://local-only.example')
    await session.lock()

    installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 't1' }),
      downloadSnapshot: vi.fn().mockResolvedValue({
        data: await encodeToBuffer(remotePayload, key, salt),
        token: 't1',
      }),
    })
    const deriveSpy = vi.spyOn(crypto.subtle, 'deriveKey')
    const result = await session.restoreFromCloud('drive', PASSWORD)

    expect(result.success).toBe(true)
    expect(liveTitles(result.vaultState)).toEqual(
      expect.arrayContaining(['Remote BM', 'Local Only']),
    )
    expect(deriveSpy).toHaveBeenCalledTimes(1)
    const metadata = (await session.getSetting('sync_metadata')) as SyncMetadata
    expect(metadata.lastSyncedDbVersion).toBe(remotePayload.dbVersion)
    expect(result.vaultState!.dbVersion).toBeGreaterThan(remotePayload.dbVersion)
    await session.lock()
  })

  it('replaces a local vault of another lineage', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    await addBookmark(session, 'Local BM', 'https://local.example')
    await session.lock()

    const salt = generateSalt()
    const key = await deriveVaultKey(PASSWORD, salt, 1000)
    const remote = VaultModel.createEmpty('device-b')
    remote.addBookmark({ title: 'Cloud BM', url: 'https://cloud.example' })
    installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 't1' }),
      downloadSnapshot: vi.fn().mockResolvedValue({
        data: await encodeToBuffer(remote.toPayload(), key, salt),
        token: 't1',
      }),
    })

    const result = await session.restoreFromCloud('drive', PASSWORD)
    expect(liveTitles(result.vaultState)).toEqual(['Cloud BM'])
    await session.lock()
  })
})

describe('recoverKey', () => {
  it('migrates and merges the remote vault and re-keys to the remote salt', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    await addBookmark(session, 'Local BM', 'https://local.example')
    await session.setSetting('sync_metadata', SYNC_METADATA)

    const remoteSalt = generateSalt()
    const remoteKey = await deriveVaultKey(NEW_PASSWORD, remoteSalt, 1000)
    const remote = VaultModel.fromPayload((await session.getStatus()).vaultState!)
    remote.addBookmark({ title: 'Remote BM', url: 'https://remote.example' })
    const remoteData = await encodeToBuffer(remote.toPayload(), remoteKey, remoteSalt)
    installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 't9' }),
      downloadSnapshot: vi.fn().mockResolvedValue({ data: remoteData, token: 't9' }),
      uploadSnapshot: vi.fn().mockResolvedValue({ token: 't10' }),
    })

    const result = await session.recoverKey(NEW_PASSWORD)
    expect(result.success).toBe(true)
    expect(liveTitles((await session.getStatus()).vaultState)).toEqual(
      expect.arrayContaining(['Local BM', 'Remote BM']),
    )
    const envelope = await currentEnvelope()
    expect(getEnvelopeSalt(envelope)).toEqual(remoteSalt)
    await expect(decodeSnapshot(envelope, NEW_PASSWORD)).resolves.toBeTruthy()
    await session.lock()
  })
})

describe('disconnectSync', () => {
  it('signs out and clears sync_metadata and the rekey flag', async () => {
    const { session } = makeSession()
    await session.setSetting('sync_metadata', SYNC_METADATA)
    await session.setSetting('sync_rekey_pending', true)
    const provider = installProvider()

    expect(await session.disconnectSync()).toEqual({ success: true })
    expect(provider.signOut).toHaveBeenCalled()
    expect(await session.getSetting('sync_metadata')).toBeNull()
    expect(await session.getSetting('sync_rekey_pending')).toBe(false)
  })
})

describe('locked-capture queue', () => {
  it('queues concurrent captures without losing any', async () => {
    const { session, pendingCaptures } = makeSession()
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        session.captureBookmark(`https://q${i}.example`, `Q${i}`, async (s) => s.rootFolderId),
      ),
    )
    expect(await pendingCaptures.get()).toHaveLength(10)
  })

  it('caps the queue at 100 entries', async () => {
    const { session, pendingCaptures } = makeSession()
    await pendingCaptures.set(
      Array.from({ length: 100 }, (_, i) => ({
        url: `https://c${i}.example`,
        title: `C${i}`,
        timestamp: i,
      })),
    )
    await expect(session.queuePendingCapture('https://one-more.example', 'x')).rejects.toThrow(
      'CAPTURE_QUEUE_FULL',
    )
    expect(await pendingCaptures.get()).toHaveLength(100)
  })

  it('rejects non-http(s) captures before queuing them', async () => {
    const { session, pendingCaptures } = makeSession()
    await expect(session.queuePendingCapture('javascript:alert(1)', 'x')).rejects.toThrow(
      'INVALID_URL',
    )
    expect(await pendingCaptures.get()).toHaveLength(0)
  })

  it('replays into root next to concurrent mutations without losing either', async () => {
    const { session, pendingCaptures } = makeSession()
    await session.unlock(PASSWORD)
    const parentId = await rootId(session)
    await session.lock()
    for (let i = 0; i < 3; i++) {
      await session.captureBookmark(`https://p${i}.example`, `P${i}`, async () => parentId)
    }
    await session.unlock(PASSWORD)

    await Promise.all([
      session.replayPendingCaptures(),
      addBookmark(session, 'M1', 'https://m1.example'),
      addBookmark(session, 'M2', 'https://m2.example'),
    ])

    const titles = liveTitles((await session.getStatus()).vaultState)
    expect(titles).toEqual(expect.arrayContaining(['P0', 'P1', 'P2', 'M1', 'M2']))
    expect(liveTitles(await persistedPayload(PASSWORD))).toHaveLength(5)
    expect(await pendingCaptures.get()).toHaveLength(0)
    await session.lock()
  })

  it('removes replayed and duplicate items, keeps items that failed otherwise', async () => {
    const { session, pendingCaptures } = makeSession()
    await session.unlock(PASSWORD)
    await addBookmark(session, 'Existing', 'https://dup.example')
    await pendingCaptures.set([
      { url: 'https://new.example', title: 'New', timestamp: 1 },
      { url: 'https://dup.example', title: 'Dup', timestamp: 2 },
      { url: 'not a url at all', title: 'Broken', timestamp: 3 },
    ])

    const result = await session.replayPendingCaptures()
    expect(result).toEqual({ added: 1, kept: 1 })
    expect((await pendingCaptures.get()).map((i) => i.title)).toEqual(['Broken'])
    await session.lock()
  })

  it('a capture queued during the replay is kept or replayed, never lost', async () => {
    const { session, pendingCaptures } = makeSession()
    await session.unlock(PASSWORD)
    await pendingCaptures.set([{ url: 'https://first.example', title: 'First', timestamp: 1 }])

    await Promise.all([
      session.replayPendingCaptures(),
      session.queuePendingCapture('https://late.example', 'Late'),
    ])

    const replayed = liveTitles((await session.getStatus()).vaultState)
    const queued = (await pendingCaptures.get()).map((i) => i.title)
    expect([...replayed, ...queued].sort()).toEqual(['First', 'Late'])
    await session.lock()
  })

  it('reset clears the queue', async () => {
    const { session, pendingCaptures } = makeSession()
    await session.queuePendingCapture('https://a.example', 'A')
    await session.reset()
    expect(await pendingCaptures.get()).toHaveLength(0)
  })
})

describe('importHtmlTree', () => {
  it('keeps the source order, skips rejected nodes and logs no URLs or titles', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    await addBookmark(session, 'Existing', 'https://existing.example')
    const warn = vi.spyOn(console, 'warn')
    const error = vi.spyOn(console, 'error')
    const log = vi.spyOn(console, 'log')

    const tree: ParsedNode[] = [
      {
        type: 'folder',
        title: 'Folder A',
        children: [
          { type: 'bookmark', title: 'Secret One', url: 'https://one.example' },
          { type: 'bookmark', title: 'Secret Two', url: 'https://two.example' },
        ],
      },
      { type: 'bookmark', title: 'Secret Three', url: 'https://three.example' },
      { type: 'bookmark', title: 'Secret Script', url: 'javascript:alert(1)' },
      { type: 'bookmark', title: 'Secret Dup', url: 'https://existing.example' },
      { type: 'folder', title: 'Folder B', children: [] },
    ]

    const { skipped } = await session.importHtmlTree(tree)
    expect(skipped).toBe(2)

    const state = (await session.getStatus()).vaultState!
    const nameOf = (id: string) =>
      state.folders.find((f) => f.id === id)?.name ??
      state.bookmarks.find((b) => b.id === id)?.title
    expect(state.childrenOrder[state.rootFolderId].map(nameOf)).toEqual([
      'Folder A',
      'Secret Three',
      'Folder B',
      'Existing',
    ])
    const folderA = state.folders.find((f) => f.name === 'Folder A')!
    expect(state.childrenOrder[folderA.id].map(nameOf)).toEqual(['Secret One', 'Secret Two'])

    const printed = JSON.stringify([...warn.mock.calls, ...error.mock.calls, ...log.mock.calls])
    expect(printed).not.toMatch(/Secret|example|javascript/)
    await session.lock()
  })
})

describe('lock push and decryption after lock', () => {
  it('calls onLocked on every lock, after the cached key is gone', async () => {
    const { session, cache } = makeSession()
    await session.unlock(PASSWORD)
    const seen: (unknown | null)[] = []
    session.onLocked = () => {
      void cache.get().then((c) => seen.push(c))
    }
    await session.lock()
    await new Promise((r) => setTimeout(r, 0))
    expect(seen).toEqual([null])
  })

  it('the persisted blob is still decryptable with the key derived by a second device', async () => {
    const { session } = makeSession()
    await session.unlock(PASSWORD)
    await addBookmark(session, 'X', 'https://x.example')
    const { key } = await currentKey()
    await expect(decodeSnapshotWithKey(await currentEnvelope(), key)).resolves.toBeTruthy()
    await session.lock()
  })
})
