import { describe, it, expect, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'

// Drop PBKDF2 to test-speed iterations for every module importing the constant
vi.mock('@shared/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/constants')>()),
  KDF_ITERATIONS: 1000,
}))

// Replace the real Drive adapter with a per-test scripted mock so session-host
// sync flows (password change, test connection, restore) run without network.
vi.mock('@core/sync/google-drive', () => ({
  GoogleDriveProvider: vi.fn(),
}))

import { VaultSession } from '../../src/background/session-host'
import { createMemorySessionCache } from '../../src/background/session-cache'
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
import { loadEncryptedVault } from '@core/storage/vault-store'
import type { VaultMutation } from '@core/messaging/protocol'
import type { VaultPayload, SyncMetadata } from '@core/data/types'

const PASSWORD = 'session-password'
const NEW_PASSWORD = 'rotated-password'
const FILE_ID = 'remote-file-1'

/** Install a scripted provider behind the mocked GoogleDriveProvider constructor. */
function installProvider(overrides: Partial<SyncProvider> = {}): SyncProvider {
  const provider: SyncProvider = {
    authenticate: vi.fn().mockResolvedValue('access-token'),
    probeRemoteFile: vi.fn().mockResolvedValue(null),
    ensureRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: '' }),
    downloadSnapshot: vi.fn().mockResolvedValue({ data: new ArrayBuffer(0), token: '' }),
    uploadSnapshot: vi.fn().mockResolvedValue({ token: 'token-after-upload' }),
    getRemoteInfo: vi.fn().mockResolvedValue({}),
    signOut: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as SyncProvider
  // A `function`, not an arrow: the code under test calls it with `new`.
  vi.mocked(GoogleDriveProvider).mockImplementation(function () {
    return provider as unknown as GoogleDriveProvider
  })
  return provider
}

/** Read the current envelope straight from (fake) IndexedDB. */
async function currentEnvelope() {
  const db = await openDatabase(indexedDB)
  const record = await loadEncryptedVault(db)
  db.close()
  expect(record).not.toBeNull()
  return validateEnvelope(JSON.parse(record!.blob))
}

async function unlockedSession(): Promise<VaultSession> {
  const session = new VaultSession()
  await session.unlock(PASSWORD)
  return session
}

afterEach(async () => {
  vi.restoreAllMocks()
  // Clear vault + settings between tests. deleteDatabase would block on the
  // sessions' open connections, so wipe the stores through a throwaway session.
  await new VaultSession().reset()
})

describe('VaultSession key model', () => {
  it('creates a vault on first unlock and can re-unlock it', async () => {
    const session = await unlockedSession()
    await session.lock()

    const again = new VaultSession()
    const payload = await again.unlock(PASSWORD)
    expect(payload.rootFolderId).toBeTruthy()
    await again.lock()
  })

  it('rejects a wrong password on unlock', async () => {
    const session = await unlockedSession()
    await session.lock()

    const again = new VaultSession()
    await expect(again.unlock('wrong-password')).rejects.toThrow()
  })

  it('reuses the stable salt across mutations and runs no KDF on the mutation path', async () => {
    const session = await unlockedSession()
    const saltBefore = (await currentEnvelope()).kdf.salt

    const mutation: VaultMutation = {
      type: 'CREATE',
      target: 'bookmark',
      parentId: (await session.getStatus()).vaultState!.rootFolderId,
      data: { title: 'A bookmark', url: 'https://example.com' },
    }
    const deriveSpy = vi.spyOn(crypto.subtle, 'deriveKey')
    const { updatedState } = await session.applyMutation(mutation)
    expect(deriveSpy).not.toHaveBeenCalled()

    expect(updatedState.bookmarks.some((b) => b.title === 'A bookmark')).toBe(true)
    expect((await currentEnvelope()).kdf.salt).toBe(saltBefore)
    await session.lock()
  })

  it('rotates the salt on password change and re-encrypts under the new password', async () => {
    const session = await unlockedSession()
    const saltBefore = (await currentEnvelope()).kdf.salt

    const result = await session.changePassword(PASSWORD, NEW_PASSWORD)
    expect(result).toEqual({})

    const envelope = await currentEnvelope()
    expect(envelope.kdf.salt).not.toBe(saltBefore)
    await expect(decodeSnapshot<VaultPayload>(envelope, NEW_PASSWORD)).resolves.toBeTruthy()
    await expect(decodeSnapshot(envelope, PASSWORD)).rejects.toThrow()
    await session.lock()
  })

  it('verifies the old password by trial decryption', async () => {
    const session = await unlockedSession()
    const saltBefore = (await currentEnvelope()).kdf.salt

    await expect(session.changePassword('not-the-password', NEW_PASSWORD)).rejects.toThrow(
      /^PASSWORD_MISMATCH$/,
    )

    // Vault unchanged: same salt, still decodable with the original password
    const envelope = await currentEnvelope()
    expect(envelope.kdf.salt).toBe(saltBefore)
    await expect(decodeSnapshot(envelope, PASSWORD)).resolves.toBeTruthy()
    await session.lock()
  })

  it('rejects non-envelope JSON on import as INVALID_FORMAT', async () => {
    const session = await unlockedSession()

    expect(await session.importVault('not json at all')).toEqual({
      success: false,
      error: 'INVALID_FORMAT',
    })
    expect(await session.importVault(JSON.stringify({ bookmarks: [] }))).toEqual({
      success: false,
      error: 'INVALID_FORMAT',
    })
    await session.lock()
  })
})

describe('VaultSession restoreFromFile', () => {
  it('restores an exported blob into a fresh session, preserving exact children order', async () => {
    const session = await unlockedSession()
    const rootId = (await session.getStatus()).vaultState!.rootFolderId

    // Insert three bookmarks, the last at index 0, so the stored order differs
    // from both insertion order and any natural sort — a faithful restore must
    // reproduce it exactly.
    await session.applyMutation({
      type: 'CREATE',
      target: 'bookmark',
      parentId: rootId,
      data: { title: 'First', url: 'https://a.example' },
    })
    await session.applyMutation({
      type: 'CREATE',
      target: 'bookmark',
      parentId: rootId,
      data: { title: 'Second', url: 'https://b.example' },
    })
    await session.applyMutation({
      type: 'CREATE',
      target: 'bookmark',
      parentId: rootId,
      data: { title: 'Third', url: 'https://c.example', index: 0 },
    })

    const before = (await session.getStatus()).vaultState!
    expect(before.childrenOrder[rootId]).toHaveLength(3)
    const blob = await session.exportVault()
    await session.reset()

    const fresh = new VaultSession()
    const result = await fresh.restoreFromFile(blob, PASSWORD)
    expect(result.success).toBe(true)
    expect(result.vaultState!.rootFolderId).toBe(rootId)
    expect(result.vaultState!.childrenOrder[rootId]).toEqual(before.childrenOrder[rootId])

    // The restore persisted and set up a real session — a brand-new session
    // unlocks with the same password and sees the same order.
    await fresh.lock()
    const again = new VaultSession()
    const payload = await again.unlock(PASSWORD)
    expect(payload.childrenOrder[rootId]).toEqual(before.childrenOrder[rootId])
    expect(payload.bookmarks.filter((b) => !b.deletedAt)).toHaveLength(3)
    await again.lock()
  })

  it('rejects a wrong password without persisting anything', async () => {
    const session = await unlockedSession()
    const blob = await session.exportVault()
    await session.reset()

    const fresh = new VaultSession()
    const result = await fresh.restoreFromFile(blob, 'wrong-password')
    expect(result).toEqual({ success: false, error: 'PASSWORD_MISMATCH' })

    // Still first-run: no vault record was written
    const db = await openDatabase(indexedDB)
    expect(await loadEncryptedVault(db)).toBeNull()
    db.close()
  })

  it('rejects non-envelope input as INVALID_FORMAT', async () => {
    const fresh = new VaultSession()
    expect(await fresh.restoreFromFile('not json at all', 'pw')).toEqual({
      success: false,
      error: 'INVALID_FORMAT',
    })
    expect(await fresh.restoreFromFile(JSON.stringify({ bookmarks: [] }), 'pw')).toEqual({
      success: false,
      error: 'INVALID_FORMAT',
    })
  })
})

describe('VaultSession password change with sync configured', () => {
  it('merges remote changes with the old key before rekeying (2c regression)', async () => {
    const session = await unlockedSession()
    await session.applyMutation({
      type: 'CREATE',
      target: 'bookmark',
      parentId: (await session.getStatus()).vaultState!.rootFolderId,
      data: { title: 'Local BM', url: 'https://local.example' },
    })

    // Device B's unsynced snapshot, encrypted under the same (old) key/salt
    const envelopeBefore = await currentEnvelope()
    const salt = getEnvelopeSalt(envelopeBefore)
    const oldKey = await deriveVaultKey(PASSWORD, salt, envelopeBefore.kdf.iterations)
    const remote = VaultModel.createEmpty('device-b')
    remote.addBookmark({ title: 'Remote BM', url: 'https://remote.example' })
    const remoteEnvelope = await encodeSnapshot(remote.toPayload(), oldKey, salt, {
      iterations: envelopeBefore.kdf.iterations,
      dbVersion: remote.toPayload().dbVersion,
    })
    const remoteData = new TextEncoder().encode(JSON.stringify(remoteEnvelope))
      .buffer as ArrayBuffer

    const provider = installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 'token-v2' }),
      downloadSnapshot: vi.fn().mockResolvedValue({ data: remoteData, token: 'token-v2' }),
      uploadSnapshot: vi
        .fn()
        .mockResolvedValueOnce({ token: 'token-v3' })
        .mockResolvedValueOnce({ token: 'token-v4' }),
    })
    const metadata: SyncMetadata = {
      provider: 'drive',
      remoteFileId: FILE_ID,
      lastRemoteToken: 'token-v1', // remote is ahead of us
      lastSyncAt: null,
      lastSyncedDbVersion: 0,
    }
    await session.setSetting('sync_metadata', metadata)

    const result = await session.changePassword(PASSWORD, NEW_PASSWORD)
    expect(result).toEqual({})

    // Device B's bookmark survived the rekey in the live session state
    const titles = (await session.getStatus())
      .vaultState!.bookmarks.filter((b) => !b.deletedAt)
      .map((b) => b.title)
    expect(titles).toContain('Remote BM')
    expect(titles).toContain('Local BM')

    // Two uploads: the merge under the old key, then the keep_local rekey push
    expect(provider.uploadSnapshot).toHaveBeenCalledTimes(2)
    const calls = (provider.uploadSnapshot as ReturnType<typeof vi.fn>).mock.calls as [
      string,
      ArrayBuffer,
      string,
    ][]

    const mergedPayload = await decodeSnapshotWithKey<VaultPayload>(
      validateEnvelope(JSON.parse(new TextDecoder().decode(calls[0][1]))),
      oldKey,
    )
    expect(mergedPayload.bookmarks.map((b) => b.title)).toContain('Remote BM')
    expect(mergedPayload.bookmarks.map((b) => b.title)).toContain('Local BM')

    // The rekey push is unconditional, carries a rotated salt, and decrypts
    // with the new password — including device B's merged bookmark
    expect(calls[1][2]).toBe('')
    const rekeyedEnvelope = validateEnvelope(JSON.parse(new TextDecoder().decode(calls[1][1])))
    expect(rekeyedEnvelope.kdf.salt).not.toBe(envelopeBefore.kdf.salt)
    const rekeyedPayload = await decodeSnapshot<VaultPayload>(rekeyedEnvelope, NEW_PASSWORD)
    expect(rekeyedPayload.bookmarks.map((b) => b.title)).toContain('Remote BM')

    // Local blob re-encrypted under the new password
    await expect(
      decodeSnapshot<VaultPayload>(await currentEnvelope(), NEW_PASSWORD),
    ).resolves.toBeTruthy()
    await session.lock()
  })

  it('aborts the password change when the pre-rekey sync fails', async () => {
    const session = await unlockedSession()
    const saltBefore = (await currentEnvelope()).kdf.salt

    const provider = installProvider({
      probeRemoteFile: vi.fn().mockRejectedValue(new Error('NETWORK_DOWN')),
    })
    const metadata: SyncMetadata = {
      provider: 'drive',
      remoteFileId: FILE_ID,
      lastRemoteToken: 'token-v1',
      lastSyncAt: null,
      lastSyncedDbVersion: 0,
    }
    await session.setSetting('sync_metadata', metadata)

    // The pre-sync's own failure (here a raw provider error) is reported as a code.
    await expect(session.changePassword(PASSWORD, NEW_PASSWORD)).rejects.toThrow(
      /^PRESYNC_FAILED:SYNC_FAILED$/,
    )
    expect(provider.uploadSnapshot).not.toHaveBeenCalled()

    // Vault untouched: same salt, still decodable with the original password
    const envelope = await currentEnvelope()
    expect(envelope.kdf.salt).toBe(saltBefore)
    await expect(decodeSnapshot(envelope, PASSWORD)).resolves.toBeTruthy()
    await session.lock()
  })
})

describe('VaultSession.testConnection', () => {
  it('probes read-only and reports a missing file without creating it', async () => {
    const provider = installProvider() // probe → null

    const result = await new VaultSession().testConnection('drive')

    expect(result).toEqual({ success: true, fileExists: false })
    expect(provider.ensureRemoteFile).not.toHaveBeenCalled()
    expect(provider.uploadSnapshot).not.toHaveBeenCalled()
  })

  it('reports an existing file with metadata', async () => {
    const provider = installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 't1' }),
      getRemoteInfo: vi
        .fn()
        .mockResolvedValue({ size: 2048, lastModifiedAt: '2026-07-01T00:00:00Z' }),
    })

    const result = await new VaultSession().testConnection('drive')

    expect(result.success).toBe(true)
    expect(result.fileExists).toBe(true)
    expect(result.fileId).toBe(FILE_ID)
    expect(result.size).toBe(2048)
    expect(provider.ensureRemoteFile).not.toHaveBeenCalled()
  })

  it('treats an existing but empty file as no remote vault', async () => {
    installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 't1' }),
      getRemoteInfo: vi.fn().mockResolvedValue({ size: 0 }),
    })

    const result = await new VaultSession().testConnection('drive')

    expect(result.success).toBe(true)
    expect(result.fileExists).toBe(false)
  })
})

describe('VaultSession.restoreFromCloud', () => {
  it('returns NO_REMOTE_VAULT when the probe finds nothing', async () => {
    const provider = installProvider()

    const result = await new VaultSession().restoreFromCloud('drive', PASSWORD)

    expect(result).toEqual({ success: false, error: 'NO_REMOTE_VAULT' })
    expect(provider.ensureRemoteFile).not.toHaveBeenCalled()
  })

  it('returns NO_REMOTE_VAULT for an existing but empty file', async () => {
    installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 't1' }),
      downloadSnapshot: vi.fn().mockResolvedValue({ data: new ArrayBuffer(0), token: 't1' }),
    })

    const result = await new VaultSession().restoreFromCloud('drive', PASSWORD)

    expect(result).toEqual({ success: false, error: 'NO_REMOTE_VAULT' })
  })

  it('restores and unlocks from a remote snapshot, adopting its salt', async () => {
    const salt = generateSalt()
    const key = await deriveVaultKey(PASSWORD, salt, 1000)
    const remote = VaultModel.createEmpty('device-b')
    remote.addBookmark({ title: 'Cloud BM', url: 'https://cloud.example' })
    const envelope = await encodeSnapshot(remote.toPayload(), key, salt, {
      iterations: 1000,
      dbVersion: remote.toPayload().dbVersion,
    })
    const data = new TextEncoder().encode(JSON.stringify(envelope)).buffer as ArrayBuffer
    installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 't1' }),
      downloadSnapshot: vi.fn().mockResolvedValue({ data, token: 't1' }),
    })

    const session = new VaultSession()
    const result = await session.restoreFromCloud('drive', PASSWORD)

    expect(result.success).toBe(true)
    expect(result.vaultState!.bookmarks.some((b) => b.title === 'Cloud BM')).toBe(true)
    // Adopted the remote salt: the persisted blob decodes with the password
    const persisted = await currentEnvelope()
    expect(persisted.kdf.salt).toBe(envelope.kdf.salt)
    await expect(decodeSnapshot<VaultPayload>(persisted, PASSWORD)).resolves.toBeTruthy()
    // Sync metadata is persisted so the restored vault is immediately connected
    const syncMeta = (await session.getSetting('sync_metadata')) as any
    expect(syncMeta).toMatchObject({
      provider: 'drive',
      remoteFileId: FILE_ID,
      lastRemoteToken: 't1',
      lastSyncedDbVersion: result.vaultState!.dbVersion,
    })
    expect(typeof syncMeta.lastSyncAt).toBe('string')
    await session.lock()
  })

  it('maps a remote that is not a vault envelope to REMOTE_CORRUPT and writes nothing', async () => {
    const data = new TextEncoder().encode('{"not":"an envelope"}').buffer as ArrayBuffer
    installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 't1' }),
      downloadSnapshot: vi.fn().mockResolvedValue({ data, token: 't1' }),
    })
    const session = new VaultSession()
    expect(await session.restoreFromCloud('drive', PASSWORD)).toEqual({
      success: false,
      error: 'REMOTE_CORRUPT',
    })
    expect(await session.getSetting('sync_metadata')).toBeFalsy()
  })

  it('maps a decrypted payload without the vault shape to REMOTE_CORRUPT', async () => {
    const salt = generateSalt()
    const key = await deriveVaultKey(PASSWORD, salt, 1000)
    const envelope = await encodeSnapshot({ hello: 'world' } as any, key, salt, {
      iterations: 1000,
      dbVersion: 1,
    })
    const data = new TextEncoder().encode(JSON.stringify(envelope)).buffer as ArrayBuffer
    installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 't1' }),
      downloadSnapshot: vi.fn().mockResolvedValue({ data, token: 't1' }),
    })
    const result = await new VaultSession().restoreFromCloud('drive', PASSWORD)
    expect(result).toEqual({ success: false, error: 'REMOTE_CORRUPT' })
  })

  it('reports a wrong password as PASSWORD_MISMATCH and a raw provider error as a code', async () => {
    const salt = generateSalt()
    const key = await deriveVaultKey(PASSWORD, salt, 1000)
    const model = VaultModel.createEmpty('device-b')
    const envelope = await encodeSnapshot(model.toPayload(), key, salt, {
      iterations: 1000,
      dbVersion: 1,
    })
    const data = new TextEncoder().encode(JSON.stringify(envelope)).buffer as ArrayBuffer
    installProvider({
      probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: 't1' }),
      downloadSnapshot: vi.fn().mockResolvedValue({ data, token: 't1' }),
    })
    expect(await new VaultSession().restoreFromCloud('drive', 'other-password')).toEqual({
      success: false,
      error: 'PASSWORD_MISMATCH',
    })

    vi.spyOn(console, 'error').mockImplementation(() => {})
    installProvider({ probeRemoteFile: vi.fn().mockRejectedValue(new TypeError('raw text')) })
    expect(await new VaultSession().restoreFromCloud('drive', PASSWORD)).toEqual({
      success: false,
      error: 'UNKNOWN_ERROR',
    })
  })

  it('probes with the remote file id from sync_metadata, as the sync engine does', async () => {
    const provider = installProvider()
    const session = new VaultSession()
    await session.setSetting('sync_metadata', {
      provider: 'drive',
      remoteFileId: 'known-file',
      lastRemoteToken: 't0',
      lastSyncAt: null,
      lastSyncedDbVersion: 0,
    } satisfies SyncMetadata)

    await session.restoreFromCloud('drive', PASSWORD)
    await session.testConnection('drive')

    for (const call of vi.mocked(provider.probeRemoteFile).mock.calls) {
      expect(call[0]).toEqual({ preferredFileId: 'known-file' })
    }
    expect(provider.probeRemoteFile).toHaveBeenCalledTimes(2)
  })
})

describe('VaultSession coded errors', () => {
  it('unlock: a wrong password is PASSWORD_MISMATCH', async () => {
    const session = await unlockedSession()
    await session.lock()
    await expect(new VaultSession().unlock('wrong-password')).rejects.toThrow(/^PASSWORD_MISMATCH$/)
  })

  it('restoreFromFile: an envelope with a newer schema is UNSUPPORTED_SCHEMA', async () => {
    const salt = generateSalt()
    const key = await deriveVaultKey(PASSWORD, salt, 1000)
    const payload = { ...VaultModel.createEmpty('d').toPayload(), schemaVersion: 99 }
    const envelope = await encodeSnapshot(payload, key, salt, { iterations: 1000, dbVersion: 1 })
    const result = await new VaultSession().restoreFromFile(JSON.stringify(envelope), PASSWORD)
    expect(result).toEqual({ success: false, error: 'UNSUPPORTED_SCHEMA' })
  })
})

describe('VaultSession rehydration (Path B state machine)', () => {
  const OLD_TIMESTAMP = () => Date.now() - 31 * 60_000 // past the default 30-minute expiry

  it('rehydrates an unlocked session from the cached key after an SW restart, with no KDF', async () => {
    const cache = createMemorySessionCache()
    const first = new VaultSession(cache)
    await first.unlock(PASSWORD)
    await first.applyMutation({
      type: 'CREATE',
      target: 'bookmark',
      parentId: (await first.getStatus()).vaultState!.rootFolderId,
      data: { title: 'Pre-restart BM', url: 'https://before.example' },
    })

    // Simulate the SW being killed: a fresh instance sharing only the cache
    const restarted = new VaultSession(cache)
    const deriveSpy = vi.spyOn(crypto.subtle, 'deriveKey')

    const status = await restarted.getStatus()
    expect(status.isLocked).toBe(false)
    expect(status.vaultState!.bookmarks.some((b) => b.title === 'Pre-restart BM')).toBe(true)
    expect(deriveSpy).not.toHaveBeenCalled()

    // Mutations keep working against the rehydrated session
    const { updatedState } = await restarted.applyMutation({
      type: 'CREATE',
      target: 'bookmark',
      parentId: status.vaultState!.rootFolderId,
      data: { title: 'Post-restart BM', url: 'https://after.example' },
    })
    expect(updatedState.bookmarks.some((b) => b.title === 'Post-restart BM')).toBe(true)
    expect(deriveSpy).not.toHaveBeenCalled()
    await restarted.lock()
  })

  it('reports locked when no cached key is present', async () => {
    const first = new VaultSession(createMemorySessionCache())
    await first.unlock(PASSWORD)
    await first.lock()

    // Fresh cache: the browser was restarted (storage.session is gone)
    const restarted = new VaultSession(createMemorySessionCache())
    const status = await restarted.getStatus()
    expect(status.isLocked).toBe(true)
    expect(status.vaultExists).toBe(true)
    expect(status.vaultState).toBeUndefined()
    await expect(
      restarted.applyMutation({ type: 'CREATE', target: 'bookmark', data: {} }),
    ).rejects.toThrow('VAULT_LOCKED')
  })

  it('treats a cached key past the auto-logout expiry as locked and clears it', async () => {
    const cache = createMemorySessionCache()
    const first = new VaultSession(cache)
    await first.unlock(PASSWORD)

    // Backdate the activity timestamp past the default 30-minute window
    const cached = await cache.get()
    await cache.set({ ...cached!, lastActivityAt: OLD_TIMESTAMP() })

    const restarted = new VaultSession(cache)
    const status = await restarted.getStatus()
    expect(status.isLocked).toBe(true)
    expect(await cache.get()).toBeNull() // stale key dropped
  })

  it('never expires the cached key when auto-logout is disabled (0)', async () => {
    const cache = createMemorySessionCache()
    const first = new VaultSession(cache)
    await first.unlock(PASSWORD)
    await first.setSetting('auto_logout_minutes', 0)

    const cached = await cache.get()
    await cache.set({ ...cached!, lastActivityAt: OLD_TIMESTAMP() })

    const restarted = new VaultSession(cache)
    expect((await restarted.getStatus()).isLocked).toBe(false)
    await restarted.lock()
  })

  it('clears the cached key on lock', async () => {
    const cache = createMemorySessionCache()
    const session = new VaultSession(cache)
    await session.unlock(PASSWORD)
    expect(await cache.get()).not.toBeNull()

    await session.lock()
    expect(await cache.get()).toBeNull()
  })

  it('drops a cached key that no longer decrypts the stored blob', async () => {
    const cache = createMemorySessionCache()
    const session = new VaultSession(cache)
    await session.unlock(PASSWORD)

    // Corrupt the cached key bytes (e.g. vault replaced under another key)
    const cached = await cache.get()
    const garbageKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))
    await cache.set({ ...cached!, keyB64: garbageKey })

    const restarted = new VaultSession(cache)
    expect((await restarted.getStatus()).isLocked).toBe(true)
    expect(await cache.get()).toBeNull()
  })
})

describe('VaultSession auto-logout (alarm expiry logic)', () => {
  it('locks the vault when the cached activity timestamp has expired', async () => {
    const cache = createMemorySessionCache()
    const session = new VaultSession(cache)
    await session.unlock(PASSWORD)

    let observedState: string | null = null
    session.onStateChange = (state) => {
      observedState = state
    }

    const cached = await cache.get()
    await cache.set({ ...cached!, lastActivityAt: Date.now() - 31 * 60_000 })

    await session.checkAutoLogout()
    expect(observedState).toBe('locked')
    expect(await cache.get()).toBeNull()
    expect((await session.getStatus()).isLocked).toBe(true)
  })

  it('leaves a recently active session unlocked', async () => {
    const cache = createMemorySessionCache()
    const session = new VaultSession(cache)
    await session.unlock(PASSWORD)

    await session.checkAutoLogout()
    expect((await session.getStatus()).isLocked).toBe(false)
    expect(await cache.get()).not.toBeNull()
    await session.lock()
  })

  it('activityPing postpones expiry by refreshing lastActivityAt', async () => {
    const cache = createMemorySessionCache()
    const session = new VaultSession(cache)
    await session.unlock(PASSWORD)

    // 29 minutes idle: still inside the default 30-minute window
    const cached = await cache.get()
    await cache.set({ ...cached!, lastActivityAt: Date.now() - 29 * 60_000 })

    await session.activityPing()
    expect(Date.now() - (await cache.get())!.lastActivityAt).toBeLessThan(5_000)
    await session.checkAutoLogout()
    expect((await session.getStatus()).isLocked).toBe(false)
    await session.lock()
  })

  it('activityPing never revives a session past its expiry: it locks it', async () => {
    const cache = createMemorySessionCache()
    const session = new VaultSession(cache)
    await session.unlock(PASSWORD)

    const cached = await cache.get()
    await cache.set({ ...cached!, lastActivityAt: Date.now() - 31 * 60_000 })

    await session.activityPing()
    expect(await cache.get()).toBeNull()
    expect((await session.getStatus()).isLocked).toBe(true)
  })
})
