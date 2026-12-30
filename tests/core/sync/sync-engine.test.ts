import { describe, it, expect, vi, beforeEach } from 'vitest'

// Test-speed PBKDF2; the envelope's minimum iteration bound follows it.
vi.mock('@shared/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/constants')>()),
  KDF_ITERATIONS: 1000,
}))

import { SyncEngine, SettingsStoreInterface, SyncEngineOptions } from '@core/sync/sync-engine'
import type { SyncProvider } from '@core/sync/provider-interface'
import { VaultModel } from '@core/data/vault-model'
import {
  encodeSnapshot,
  decodeSnapshotWithKey,
  validateEnvelope,
} from '@core/crypto/snapshot-codec'
import { deriveVaultKey, generateSalt } from '@core/crypto/kdf'
import type { VaultPayload, SyncMetadata } from '@core/data/types'

// Use low KDF iterations for test speed
const TEST_ITERATIONS = 1000
const TEST_PASSWORD = 'test-password'
const WRONG_PASSWORD = 'wrong-password'
// The vault's stable salt/key — shared by the engine and the "remote device"
// (same password + same salt = same key bytes on every device)
const TEST_SALT = generateSalt()
const TEST_KEY = await deriveVaultKey(TEST_PASSWORD, TEST_SALT, TEST_ITERATIONS)
// A key from a different password: decryption must fail (salt in the envelope
// stays TEST_SALT, so this exercises PASSWORD_MISMATCH, not KEY_ROTATED)
const WRONG_KEY = await deriveVaultKey(WRONG_PASSWORD, TEST_SALT, TEST_ITERATIONS)
// A rotated vault: different salt entirely (password change on another device)
const ROTATED_SALT = generateSalt()
const ROTATED_KEY = await deriveVaultKey('rotated-password', ROTATED_SALT, TEST_ITERATIONS)
const DEVICE_ID = 'test-device'
const FILE_ID = 'remote-file-1'
const STORED_TOKEN = 'token-v1'
const CHANGED_TOKEN = 'token-v2'
const TOKEN_AFTER_UPLOAD = 'token-v3'

// --- Helpers ---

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

function makeProvider(overrides: Partial<SyncProvider> = {}): SyncProvider {
  return {
    authenticate: vi.fn().mockResolvedValue('access-token'),
    signOut: vi.fn().mockResolvedValue(undefined),
    probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: STORED_TOKEN }),
    ensureRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: '' }),
    downloadSnapshot: vi.fn().mockResolvedValue({ data: new ArrayBuffer(0), token: STORED_TOKEN }),
    uploadSnapshot: vi.fn().mockResolvedValue({ token: TOKEN_AFTER_UPLOAD }),
    getRemoteInfo: vi.fn().mockResolvedValue({}),
    ...overrides,
  }
}

function makeEngine(
  provider: SyncProvider,
  settings: SettingsStoreInterface,
  overrides: Partial<SyncEngineOptions> = {},
): SyncEngine {
  return new SyncEngine({
    provider,
    providerName: 'drive',
    key: TEST_KEY,
    salt: TEST_SALT,
    kdfIterations: TEST_ITERATIONS,
    deviceId: DEVICE_ID,
    settingsStore: settings,
    ...overrides,
  })
}

/** Encode a VaultPayload into the wire format the provider would serve. */
async function encodePayloadAsRemote(
  payload: VaultPayload,
  key = TEST_KEY,
  salt = TEST_SALT,
): Promise<ArrayBuffer> {
  const envelope = await encodeSnapshot(payload, key, salt, {
    iterations: TEST_ITERATIONS,
    dbVersion: payload.dbVersion,
  })
  return new TextEncoder().encode(JSON.stringify(envelope)).buffer as ArrayBuffer
}

/** Decode wire bytes that the engine handed to `uploadSnapshot`. */
async function decodeUploadedData(data: ArrayBuffer, key = TEST_KEY): Promise<VaultPayload> {
  const envelope = validateEnvelope(JSON.parse(new TextDecoder().decode(data)))
  return decodeSnapshotWithKey<VaultPayload>(envelope, key)
}

function uploadCall(provider: SyncProvider, index = 0): [string, ArrayBuffer, string] {
  return (provider.uploadSnapshot as ReturnType<typeof vi.fn>).mock.calls[index] as [
    string,
    ArrayBuffer,
    string,
  ]
}

function localModel(): VaultModel {
  const m = VaultModel.createEmpty(DEVICE_ID)
  m.addBookmark({ title: 'Local BM', url: 'http://local.example' })
  return m
}

function remoteModel(): VaultModel {
  const m = VaultModel.createEmpty('remote-device')
  m.addBookmark({ title: 'Remote BM', url: 'http://remote.example' })
  return m
}

function storedMetadata(overrides: Partial<SyncMetadata> = {}): SyncMetadata {
  return {
    provider: 'drive',
    remoteFileId: FILE_ID,
    lastRemoteToken: STORED_TOKEN,
    lastSyncAt: '2026-01-01T00:00:00.000Z',
    lastSyncedDbVersion: 0,
    ...overrides,
  }
}

// --- Tests ---

describe('SyncEngine.triggerSync', () => {
  let settings: ReturnType<typeof makeSettingsStore>

  beforeEach(() => {
    settings = makeSettingsStore()
  })

  // ----------------------------------------------------------------
  // keep_local
  // ----------------------------------------------------------------
  describe('conflictResolution: keep_local', () => {
    it('ensures the remote file and uploads unconditionally (empty If-Match)', async () => {
      const provider = makeProvider()
      const engine = makeEngine(provider, settings, { conflictResolution: 'keep_local' })

      const result = await engine.triggerSync(localModel())

      expect(provider.ensureRemoteFile).toHaveBeenCalledOnce()
      expect(provider.uploadSnapshot).toHaveBeenCalledOnce()
      const [, , ifMatchToken] = uploadCall(provider)
      expect(ifMatchToken).toBe('')
      expect(provider.downloadSnapshot).not.toHaveBeenCalled()
      expect(result.updatedModel).toBeUndefined()
      expect(result.lastSyncAt).toBeTruthy()
    })

    it('saves sync metadata with the token returned from upload', async () => {
      const provider = makeProvider()
      const engine = makeEngine(provider, settings, { conflictResolution: 'keep_local' })

      await engine.triggerSync(localModel())

      const meta = settings.data.sync_metadata as SyncMetadata
      expect(meta.lastRemoteToken).toBe(TOKEN_AFTER_UPLOAD)
      expect(meta.remoteFileId).toBe(FILE_ID)
      expect(meta.provider).toBe('drive')
    })
  })

  // ----------------------------------------------------------------
  // keep_remote
  // ----------------------------------------------------------------
  describe('conflictResolution: keep_remote', () => {
    it('downloads remote, returns remote model, never uploads', async () => {
      const remoteData = await encodePayloadAsRemote(remoteModel().toPayload())
      const provider = makeProvider({
        downloadSnapshot: vi.fn().mockResolvedValue({ data: remoteData, token: STORED_TOKEN }),
      })
      const engine = makeEngine(provider, settings, { conflictResolution: 'keep_remote' })

      const result = await engine.triggerSync(localModel())

      expect(provider.downloadSnapshot).toHaveBeenCalledOnce()
      expect(provider.uploadSnapshot).not.toHaveBeenCalled()
      expect(provider.ensureRemoteFile).not.toHaveBeenCalled()
      expect(result.updatedModel).toBeDefined()
      // The returned model should contain the remote bookmark, not the local one
      const bookmarks = result.updatedModel!.toPayload().bookmarks.filter((b) => !b.deletedAt)
      expect(bookmarks.some((b) => b.title === 'Remote BM')).toBe(true)
      expect(bookmarks.some((b) => b.title === 'Local BM')).toBe(false)

      const meta = settings.data.sync_metadata as SyncMetadata
      expect(meta.lastRemoteToken).toBe(STORED_TOKEN)
      expect(meta.remoteFileId).toBe(FILE_ID)
    })

    it('throws NO_REMOTE_VAULT when no remote file exists', async () => {
      const provider = makeProvider({ probeRemoteFile: vi.fn().mockResolvedValue(null) })
      const engine = makeEngine(provider, settings, { conflictResolution: 'keep_remote' })

      await expect(engine.triggerSync(localModel())).rejects.toThrow('NO_REMOTE_VAULT')
      expect(provider.ensureRemoteFile).not.toHaveBeenCalled()
    })

    it('throws PASSWORD_MISMATCH when remote is encrypted with a different password', async () => {
      const remoteData = await encodePayloadAsRemote(remoteModel().toPayload(), WRONG_KEY)
      const provider = makeProvider({
        downloadSnapshot: vi.fn().mockResolvedValue({ data: remoteData, token: STORED_TOKEN }),
      })
      const engine = makeEngine(provider, settings, { conflictResolution: 'keep_remote' })

      await expect(engine.triggerSync(localModel())).rejects.toThrow('PASSWORD_MISMATCH')
      expect(provider.uploadSnapshot).not.toHaveBeenCalled()
    })

    it('throws KEY_ROTATED when the remote envelope carries a different salt', async () => {
      const remoteData = await encodePayloadAsRemote(
        remoteModel().toPayload(),
        ROTATED_KEY,
        ROTATED_SALT,
      )
      const provider = makeProvider({
        downloadSnapshot: vi.fn().mockResolvedValue({ data: remoteData, token: STORED_TOKEN }),
      })
      const engine = makeEngine(provider, settings, { conflictResolution: 'keep_remote' })

      await expect(engine.triggerSync(localModel())).rejects.toThrow('KEY_ROTATED')
    })
  })

  // ----------------------------------------------------------------
  // merge (default): token-comparison protocol
  // ----------------------------------------------------------------
  describe('conflictResolution: merge (default)', () => {
    it('creates the remote file and uploads when no remote exists', async () => {
      const provider = makeProvider({ probeRemoteFile: vi.fn().mockResolvedValue(null) })
      const engine = makeEngine(provider, settings)

      const result = await engine.triggerSync(localModel())

      expect(provider.ensureRemoteFile).toHaveBeenCalledOnce()
      expect(provider.uploadSnapshot).toHaveBeenCalledOnce()
      const [, , ifMatchToken] = uploadCall(provider)
      expect(ifMatchToken).toBe('')
      expect(provider.downloadSnapshot).not.toHaveBeenCalled()
      expect(result.updatedModel).toBeUndefined()
      expect((settings.data.sync_metadata as SyncMetadata).lastRemoteToken).toBe(TOKEN_AFTER_UPLOAD)
    })

    it('no-op fast path: token and dbVersion unchanged → neither uploads nor downloads', async () => {
      const model = localModel()
      settings.data.sync_metadata = storedMetadata({
        lastSyncedDbVersion: model.toPayload().dbVersion,
      })
      const provider = makeProvider() // probe returns STORED_TOKEN — unchanged
      const engine = makeEngine(provider, settings)

      const result = await engine.triggerSync(model)

      expect(provider.uploadSnapshot).not.toHaveBeenCalled()
      expect(provider.downloadSnapshot).not.toHaveBeenCalled()
      expect(provider.ensureRemoteFile).not.toHaveBeenCalled()
      expect(result.updatedModel).toBeUndefined()
      // lastSyncAt refreshed, token untouched
      const meta = settings.data.sync_metadata as SyncMetadata
      expect(meta.lastRemoteToken).toBe(STORED_TOKEN)
      expect(meta.lastSyncAt).toBe(result.lastSyncAt)
    })

    it('local-only changes: remote unchanged → plain upload, no download', async () => {
      const model = localModel()
      settings.data.sync_metadata = storedMetadata({ lastSyncedDbVersion: 0 }) // local is ahead
      const provider = makeProvider()
      const engine = makeEngine(provider, settings)

      const result = await engine.triggerSync(model)

      expect(provider.downloadSnapshot).not.toHaveBeenCalled()
      expect(provider.uploadSnapshot).toHaveBeenCalledOnce()
      const [, uploadedData, ifMatchToken] = uploadCall(provider)
      expect(ifMatchToken).toBe(STORED_TOKEN)
      const uploaded = await decodeUploadedData(uploadedData)
      expect(uploaded.bookmarks.some((b) => b.title === 'Local BM')).toBe(true)
      expect(result.updatedModel).toBeUndefined()
      expect((settings.data.sync_metadata as SyncMetadata).lastSyncedDbVersion).toBe(
        model.toPayload().dbVersion,
      )
    })

    it('remote ahead (2a regression): token mismatch → download, merge, upload — device B changes survive', async () => {
      // Device B synced after us: the probe token differs from our stored one.
      // The old v1 protocol uploaded with a freshly-fetched token and clobbered
      // device B's changes without ever downloading — this is the regression test.
      const remoteData = await encodePayloadAsRemote(remoteModel().toPayload())
      settings.data.sync_metadata = storedMetadata() // lastRemoteToken: STORED_TOKEN
      const provider = makeProvider({
        probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: CHANGED_TOKEN }),
        downloadSnapshot: vi.fn().mockResolvedValue({ data: remoteData, token: CHANGED_TOKEN }),
      })
      const engine = makeEngine(provider, settings)

      const result = await engine.triggerSync(localModel())

      expect(provider.downloadSnapshot).toHaveBeenCalledOnce()
      expect(provider.uploadSnapshot).toHaveBeenCalledOnce()
      const [, uploadedData, ifMatchToken] = uploadCall(provider)
      // Upload precondition uses the token from the download
      expect(ifMatchToken).toBe(CHANGED_TOKEN)

      // Both the uploaded content and the returned model contain both devices' bookmarks
      const uploaded = await decodeUploadedData(uploadedData)
      const uploadedTitles = uploaded.bookmarks.filter((b) => !b.deletedAt).map((b) => b.title)
      expect(uploadedTitles).toContain('Local BM')
      expect(uploadedTitles).toContain('Remote BM')

      expect(result.updatedModel).toBeDefined()
      const mergedTitles = result
        .updatedModel!.toPayload()
        .bookmarks.filter((b) => !b.deletedAt)
        .map((b) => b.title)
      expect(mergedTitles).toContain('Local BM')
      expect(mergedTitles).toContain('Remote BM')

      expect((settings.data.sync_metadata as SyncMetadata).lastRemoteToken).toBe(TOKEN_AFTER_UPLOAD)
    })

    it('first sync against an existing remote (no stored metadata) merges', async () => {
      const remoteData = await encodePayloadAsRemote(remoteModel().toPayload())
      const provider = makeProvider({
        downloadSnapshot: vi.fn().mockResolvedValue({ data: remoteData, token: STORED_TOKEN }),
      })
      const engine = makeEngine(provider, settings) // settings empty: no sync_metadata

      const result = await engine.triggerSync(localModel())

      expect(provider.downloadSnapshot).toHaveBeenCalledOnce()
      expect(result.updatedModel).toBeDefined()
      const titles = result
        .updatedModel!.toPayload()
        .bookmarks.filter((b) => !b.deletedAt)
        .map((b) => b.title)
      expect(titles).toContain('Local BM')
      expect(titles).toContain('Remote BM')
    })

    it('remote file exists but is empty → plain upload of the local snapshot', async () => {
      const provider = makeProvider({
        probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: CHANGED_TOKEN }),
        downloadSnapshot: vi
          .fn()
          .mockResolvedValue({ data: new ArrayBuffer(0), token: CHANGED_TOKEN }),
      })
      const engine = makeEngine(provider, settings)

      const result = await engine.triggerSync(localModel())

      expect(provider.uploadSnapshot).toHaveBeenCalledOnce()
      const [, uploadedData] = uploadCall(provider)
      const uploaded = await decodeUploadedData(uploadedData)
      expect(uploaded.bookmarks.some((b) => b.title === 'Local BM')).toBe(true)
      expect(result.updatedModel).toBeUndefined()
    })

    it('412 CONFLICT on the local-only upload falls through to download → merge → retry', async () => {
      const model = localModel()
      settings.data.sync_metadata = storedMetadata({ lastSyncedDbVersion: 0 })
      const remoteData = await encodePayloadAsRemote(remoteModel().toPayload())
      const provider = makeProvider({
        // Remote changed between the probe and the upload (concurrent write race)
        uploadSnapshot: vi
          .fn()
          .mockRejectedValueOnce(new Error('CONFLICT'))
          .mockResolvedValueOnce({ token: TOKEN_AFTER_UPLOAD }),
        downloadSnapshot: vi.fn().mockResolvedValue({ data: remoteData, token: CHANGED_TOKEN }),
      })
      const engine = makeEngine(provider, settings)

      const result = await engine.triggerSync(model)

      expect(provider.uploadSnapshot).toHaveBeenCalledTimes(2)
      expect(provider.downloadSnapshot).toHaveBeenCalledOnce()
      // Retry upload uses the token from the download
      const [, uploadedData, secondToken] = uploadCall(provider, 1)
      expect(secondToken).toBe(CHANGED_TOKEN)
      const uploaded = await decodeUploadedData(uploadedData)
      const titles = uploaded.bookmarks.filter((b) => !b.deletedAt).map((b) => b.title)
      expect(titles).toContain('Local BM')
      expect(titles).toContain('Remote BM')
      expect(result.updatedModel).toBeDefined()
    })

    it('gives up with SYNC_CONFLICT_RETRY_EXHAUSTED after 3 conflicted merge attempts', async () => {
      const remoteData = await encodePayloadAsRemote(remoteModel().toPayload())
      const provider = makeProvider({
        probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: CHANGED_TOKEN }),
        downloadSnapshot: vi.fn().mockResolvedValue({ data: remoteData, token: CHANGED_TOKEN }),
        uploadSnapshot: vi.fn().mockRejectedValue(new Error('CONFLICT')),
      })
      const engine = makeEngine(provider, settings)

      await expect(engine.triggerSync(localModel())).rejects.toThrow(
        'SYNC_CONFLICT_RETRY_EXHAUSTED',
      )
      expect(provider.downloadSnapshot).toHaveBeenCalledTimes(3)
      expect(provider.uploadSnapshot).toHaveBeenCalledTimes(3)
    })

    it('throws KEY_ROTATED on salt mismatch (password changed on another device)', async () => {
      const remoteData = await encodePayloadAsRemote(
        remoteModel().toPayload(),
        ROTATED_KEY,
        ROTATED_SALT,
      )
      const provider = makeProvider({
        probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: CHANGED_TOKEN }),
        downloadSnapshot: vi.fn().mockResolvedValue({ data: remoteData, token: CHANGED_TOKEN }),
      })
      const engine = makeEngine(provider, settings)

      await expect(engine.triggerSync(localModel())).rejects.toThrow('KEY_ROTATED')
      expect(provider.uploadSnapshot).not.toHaveBeenCalled()
    })

    it('throws PASSWORD_MISMATCH when the salt matches but decryption fails', async () => {
      const remoteData = await encodePayloadAsRemote(remoteModel().toPayload(), WRONG_KEY)
      const provider = makeProvider({
        probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: CHANGED_TOKEN }),
        downloadSnapshot: vi.fn().mockResolvedValue({ data: remoteData, token: CHANGED_TOKEN }),
      })
      const engine = makeEngine(provider, settings)

      await expect(engine.triggerSync(localModel())).rejects.toThrow('PASSWORD_MISMATCH')
      expect(provider.uploadSnapshot).not.toHaveBeenCalled()
    })

    it('rethrows non-CONFLICT upload errors', async () => {
      const provider = makeProvider({
        probeRemoteFile: vi.fn().mockResolvedValue(null),
        uploadSnapshot: vi.fn().mockRejectedValue(new Error('NETWORK_ERROR')),
      })
      const engine = makeEngine(provider, settings)

      await expect(engine.triggerSync(localModel())).rejects.toThrow('NETWORK_ERROR')
    })

    it('throws when no key is configured', async () => {
      const provider = makeProvider()
      const engine = makeEngine(provider, settings, { key: undefined, salt: undefined })

      await expect(engine.triggerSync(localModel())).rejects.toThrow(/^VAULT_LOCKED$/)
    })

    it('passes the stored remoteFileId to the probe', async () => {
      settings.data.sync_metadata = storedMetadata({ remoteFileId: 'stored-id' })
      const provider = makeProvider()
      await makeEngine(provider, settings).triggerSync(localModel())
      expect(provider.probeRemoteFile).toHaveBeenCalledWith({ preferredFileId: 'stored-id' })
    })
  })

  // ----------------------------------------------------------------
  // interactive flag
  // ----------------------------------------------------------------
  describe('interactive', () => {
    it('defaults to interactive authentication', async () => {
      const provider = makeProvider({ probeRemoteFile: vi.fn().mockResolvedValue(null) })
      await makeEngine(provider, settings).triggerSync(localModel())
      expect(provider.authenticate).toHaveBeenCalledWith({ interactive: true })
    })

    it('passes interactive: false through and surfaces AUTH_REQUIRED', async () => {
      const provider = makeProvider({
        authenticate: vi.fn().mockRejectedValue(new Error('AUTH_REQUIRED')),
      })
      const engine = makeEngine(provider, settings, { interactive: false })
      await expect(engine.triggerSync(localModel())).rejects.toThrow('AUTH_REQUIRED')
      expect(provider.authenticate).toHaveBeenCalledWith({ interactive: false })
      expect(provider.probeRemoteFile).not.toHaveBeenCalled()
    })
  })

  // ----------------------------------------------------------------
  // applyMerged
  // ----------------------------------------------------------------
  describe('applyMerged', () => {
    function mergingProvider(remoteData: ArrayBuffer) {
      return makeProvider({
        probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: CHANGED_TOKEN }),
        downloadSnapshot: vi.fn().mockResolvedValue({ data: remoteData, token: CHANGED_TOKEN }),
      })
    }

    it('is awaited with the merged model before the metadata is saved', async () => {
      settings.data.sync_metadata = storedMetadata()
      const provider = mergingProvider(await encodePayloadAsRemote(remoteModel().toPayload()))
      const events: string[] = []
      const realSet = settings.setSetting
      settings.setSetting = async (k, v) => {
        events.push(`set:${k}`)
        await realSet(k, v)
      }
      const applyMerged = vi.fn(async (model: VaultModel) => {
        await Promise.resolve()
        events.push(`apply:${model.bookmarkCount}`)
      })

      const result = await makeEngine(provider, settings, { applyMerged }).triggerSync(localModel())

      expect(applyMerged).toHaveBeenCalledOnce()
      expect(applyMerged).toHaveBeenCalledWith(result.updatedModel)
      expect(events).toEqual(['apply:2', 'set:sync_metadata'])
    })

    it('a throwing callback leaves the metadata unsaved and propagates', async () => {
      const before = storedMetadata()
      settings.data.sync_metadata = before
      const provider = mergingProvider(await encodePayloadAsRemote(remoteModel().toPayload()))
      const applyMerged = vi.fn().mockRejectedValue(new Error('PERSIST_FAILED'))

      await expect(
        makeEngine(provider, settings, { applyMerged }).triggerSync(localModel()),
      ).rejects.toThrow('PERSIST_FAILED')
      expect(settings.data.sync_metadata).toBe(before)
      // Not mistaken for a CONFLICT: exactly one upload.
      expect(provider.uploadSnapshot).toHaveBeenCalledOnce()
    })

    it('keep_remote: called with the adopted model before metadata is saved', async () => {
      const provider = makeProvider({
        downloadSnapshot: vi.fn().mockResolvedValue({
          data: await encodePayloadAsRemote(remoteModel().toPayload()),
          token: STORED_TOKEN,
        }),
      })
      const applyMerged = vi.fn().mockRejectedValue(new Error('PERSIST_FAILED'))
      await expect(
        makeEngine(provider, settings, {
          conflictResolution: 'keep_remote',
          applyMerged,
        }).triggerSync(localModel()),
      ).rejects.toThrow('PERSIST_FAILED')
      expect(applyMerged).toHaveBeenCalledOnce()
      expect(settings.data.sync_metadata).toBeUndefined()
    })

    it('not called when nothing was merged (plain upload)', async () => {
      settings.data.sync_metadata = storedMetadata({ lastSyncedDbVersion: 0 })
      const applyMerged = vi.fn()
      await makeEngine(makeProvider(), settings, { applyMerged }).triggerSync(localModel())
      expect(applyMerged).not.toHaveBeenCalled()
    })
  })

  // ----------------------------------------------------------------
  // remote validation: REMOTE_CORRUPT and UNSUPPORTED_SCHEMA
  // ----------------------------------------------------------------
  describe('remote validation', () => {
    const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer

    it.each([
      ['not JSON', bytes('<html>not json</html>')],
      ['JSON but not an envelope', bytes(JSON.stringify({ hello: 'world' }))],
      ['an envelope with a non-base64 salt', null],
    ])('%s → REMOTE_CORRUPT, nothing uploaded', async (_label, data) => {
      let payload = data
      if (payload === null) {
        const env = JSON.parse(
          new TextDecoder().decode(await encodePayloadAsRemote(remoteModel().toPayload())),
        )
        env.kdf.salt = '***not base64***'
        payload = bytes(JSON.stringify(env))
      }
      const provider = makeProvider({
        probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: CHANGED_TOKEN }),
        downloadSnapshot: vi.fn().mockResolvedValue({ data: payload, token: CHANGED_TOKEN }),
      })
      await expect(makeEngine(provider, settings).triggerSync(localModel())).rejects.toThrow(
        'REMOTE_CORRUPT',
      )
      expect(provider.uploadSnapshot).not.toHaveBeenCalled()
    })

    it('a decrypted payload that is not a vault → REMOTE_CORRUPT', async () => {
      const envelope = await encodeSnapshot([1, 2, 3], TEST_KEY, TEST_SALT, {
        iterations: TEST_ITERATIONS,
      })
      const provider = makeProvider({
        probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: CHANGED_TOKEN }),
        downloadSnapshot: vi.fn().mockResolvedValue({
          data: bytes(JSON.stringify(envelope)),
          token: CHANGED_TOKEN,
        }),
      })
      await expect(makeEngine(provider, settings).triggerSync(localModel())).rejects.toThrow(
        'REMOTE_CORRUPT',
      )
    })

    it.each(['merge', 'keep_remote'] as const)(
      '%s: a remote from a newer schema is refused with UNSUPPORTED_SCHEMA',
      async (mode) => {
        const newer = { ...remoteModel().toPayload(), schemaVersion: 99 }
        const provider = makeProvider({
          probeRemoteFile: vi.fn().mockResolvedValue({ fileId: FILE_ID, token: CHANGED_TOKEN }),
          downloadSnapshot: vi.fn().mockResolvedValue({
            data: await encodePayloadAsRemote(newer),
            token: CHANGED_TOKEN,
          }),
        })
        const applyMerged = vi.fn()
        await expect(
          makeEngine(provider, settings, { conflictResolution: mode, applyMerged }).triggerSync(
            localModel(),
          ),
        ).rejects.toThrow('UNSUPPORTED_SCHEMA')
        expect(provider.uploadSnapshot).not.toHaveBeenCalled()
        expect(applyMerged).not.toHaveBeenCalled()
        expect(settings.data.sync_metadata).toBeUndefined()
      },
    )
  })
})
