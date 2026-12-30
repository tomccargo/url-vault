import { SyncProvider } from './provider-interface'
import { VaultPayload, SyncMetadata } from '../data/types'
import { VaultModel } from '../data/vault-model'
import { mergeVaults } from '../data/merge'
import { encodeSnapshot } from '../crypto/snapshot-codec'
import { parseSnapshot, decryptSnapshot } from './decode-snapshot'

/** Minimal settings store interface required by the sync engine to persist sync metadata. */
export interface SettingsStoreInterface {
  getSetting(key: string): Promise<unknown>
  setSetting(key: string, value: unknown): Promise<void>
}

/** Configuration for a {@link SyncEngine} instance. */
export interface SyncEngineOptions {
  provider: SyncProvider
  /** The canonical provider name written into saved sync metadata. */
  providerName: 'drive'
  /** The vault's derived AES-GCM key (see `deriveVaultKey`). */
  key?: CryptoKey
  /** The vault's stable KDF salt, recorded in every uploaded envelope. */
  salt?: Uint8Array
  /** PBKDF2 iteration count `key` was derived with (envelope metadata). */
  kdfIterations?: number
  deviceId: string
  settingsStore: SettingsStoreInterface
  onProgress?: (status: string, progress?: number) => void
  /**
   * How to resolve a conflict on the very first sync (when both local and remote have content).
   * Defaults to `'merge'` (LWW). Only applies on the initial sync — subsequent syncs always merge.
   */
  conflictResolution?: 'merge' | 'keep_local' | 'keep_remote'
  /**
   * Passed to `provider.authenticate`. `false` (background or automatic sync)
   * never opens a sign-in window and fails with `AUTH_REQUIRED` instead.
   * Defaults to `true`.
   */
  interactive?: boolean
  /**
   * Called with the merged (or adopted remote) model before the sync
   * metadata is saved, so the caller can persist it locally first. If it
   * throws, the metadata is not saved and the error propagates; the next sync
   * then sees a token mismatch and merges again, which is safe. Without the
   * callback the caller must apply `updatedModel` itself.
   */
  applyMerged?: (model: VaultModel) => Promise<void>
}

/**
 * Maximum download→merge→upload attempts when uploads keep hitting 412 CONFLICT.
 * The Google Drive provider never throws `CONFLICT` (Drive v3 ignores
 * `If-Match` on media uploads; token comparison is the detector), so this
 * loop only serves providers with real upload preconditions.
 */
const MAX_CONFLICT_ATTEMPTS = 3

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function isConflictError(error: unknown): boolean {
  return error instanceof Error && error.message === 'CONFLICT'
}

/**
 * Orchestrates cloud sync using the token-comparison protocol (TECHNICAL_SPEC.md §4).
 *
 * The conflict detector is the stored `lastRemoteToken`: a probe token equal to
 * it means the remote has not changed since our last sync (safe to upload or
 * skip); a differing token means another device wrote, so the remote is
 * downloaded and merged before uploading.
 */
export class SyncEngine {
  constructor(private options: SyncEngineOptions) {}

  /**
   * Perform a full sync cycle against the configured cloud provider.
   *
   * Merge mode (default):
   * 1. Probe the remote file (read-only). No file → create, upload, done.
   * 2. Probe token equals stored `lastRemoteToken`:
   *    - local `dbVersion` also unchanged → no-op fast path;
   *    - else plain upload of the local snapshot.
   * 3. Token differs (remote changed) → download, verify salt, decrypt,
   *    merge (LWW + tombstones), upload merged.
   * 4. A 412 `CONFLICT` on upload re-enters the download→merge→upload loop,
   *    bounded to 3 attempts.
   *
   * Error signals (thrown as `Error.message`): `KEY_ROTATED` (remote salt
   * differs — password changed on another device), `PASSWORD_MISMATCH` (same
   * salt but decryption failed), `REMOTE_CORRUPT` (remote file is not a valid
   * envelope), `UNSUPPORTED_SCHEMA` (remote written by a newer schema — never
   * merged), `SYNC_CONFLICT_RETRY_EXHAUSTED` (retryable — remote kept
   * changing), plus the provider's `AUTH_REQUIRED`, `AUTH_FAILED`,
   * `NETWORK_ERROR` and `REMOTE_HTTP_ERROR`.
   *
   * @returns `updatedModel` when a merge or remote adoption occurred, plus the
   * `lastSyncAt` timestamp. When `applyMerged` is set it has already been
   * awaited with that model.
   */
  async triggerSync(currentModel: VaultModel): Promise<{
    updatedModel?: VaultModel
    lastSyncAt: string
  }> {
    const {
      provider,
      key,
      salt,
      onProgress,
      conflictResolution = 'merge',
      interactive = true,
    } = this.options

    if (!key || !salt) {
      throw new Error('VAULT_LOCKED') // no key: the session is locked
    }

    onProgress?.('authenticating')
    await provider.authenticate({ interactive })

    const localPayload = currentModel.toPayload()
    const metadata = (await this.options.settingsStore.getSetting(
      'sync_metadata',
    )) as SyncMetadata | null
    const preferredFileId = metadata?.remoteFileId || undefined

    if (conflictResolution === 'keep_local') {
      return this.syncKeepLocal(localPayload, preferredFileId)
    }
    if (conflictResolution === 'keep_remote') {
      return this.syncKeepRemote(preferredFileId)
    }
    return this.syncMerge(localPayload, metadata ?? null, preferredFileId)
  }

  /** keep_local: unconditional overwrite of remote (no token check, never downloads). */
  private async syncKeepLocal(localPayload: VaultPayload, preferredFileId: string | undefined) {
    const { provider, onProgress } = this.options

    onProgress?.('checking_remote')
    const { fileId } = await provider.ensureRemoteFile({ preferredFileId })

    onProgress?.('uploading')
    const { token } = await provider.uploadSnapshot(
      fileId,
      await this.encodePayload(localPayload),
      '', // '' = unconditional overwrite
    )

    const lastSyncAt = await this.saveMetadata(fileId, token, localPayload.dbVersion)
    return { lastSyncAt }
  }

  /** keep_remote: download remote and adopt it locally, never uploads. */
  private async syncKeepRemote(preferredFileId: string | undefined) {
    const { provider, onProgress } = this.options

    onProgress?.('checking_remote')
    const probe = await provider.probeRemoteFile({ preferredFileId })
    if (!probe) {
      throw new Error('NO_REMOTE_VAULT')
    }

    onProgress?.('downloading')
    const { data, token } = await provider.downloadSnapshot(probe.fileId)
    if (data.byteLength === 0) {
      throw new Error('NO_REMOTE_VAULT')
    }

    const remotePayload = await this.decodeRemote(data)
    const updatedModel = VaultModel.fromPayload(remotePayload)
    await this.options.applyMerged?.(updatedModel)
    const lastSyncAt = await this.saveMetadata(probe.fileId, token, remotePayload.dbVersion)
    return { updatedModel, lastSyncAt }
  }

  /** merge (default): the token-comparison protocol. */
  private async syncMerge(
    localPayload: VaultPayload,
    metadata: SyncMetadata | null,
    preferredFileId: string | undefined,
  ) {
    const { provider, onProgress, settingsStore } = this.options

    onProgress?.('checking_remote')
    const probe = await provider.probeRemoteFile({ preferredFileId })

    // Step 2: no remote file → create it and upload the local snapshot.
    if (!probe) {
      const { fileId } = await provider.ensureRemoteFile({ preferredFileId })
      onProgress?.('uploading')
      const { token } = await provider.uploadSnapshot(
        fileId,
        await this.encodePayload(localPayload),
        '',
      )
      const lastSyncAt = await this.saveMetadata(fileId, token, localPayload.dbVersion)
      return { lastSyncAt }
    }

    // Step 3: remote unchanged since our last sync.
    if (metadata && probe.token === metadata.lastRemoteToken) {
      if (localPayload.dbVersion === metadata.lastSyncedDbVersion) {
        // No-op fast path: neither side changed.
        const lastSyncAt = new Date().toISOString()
        await settingsStore.setSetting('sync_metadata', { ...metadata, lastSyncAt })
        return { lastSyncAt }
      }

      // Local-only changes → plain upload (if a CONFLICT is thrown,
      // the remote changed after the probe, so fall through to download→merge).
      try {
        onProgress?.('uploading')
        const { token } = await provider.uploadSnapshot(
          probe.fileId,
          await this.encodePayload(localPayload),
          probe.token,
        )
        const lastSyncAt = await this.saveMetadata(probe.fileId, token, localPayload.dbVersion)
        return { lastSyncAt }
      } catch (error: unknown) {
        if (!isConflictError(error)) throw error
      }
    }

    // Step 4: remote changed (token mismatch, first sync against an existing
    // remote, or a 412 from the upload above) → download, merge, upload.
    for (let attempt = 0; attempt < MAX_CONFLICT_ATTEMPTS; attempt++) {
      onProgress?.('downloading')
      const { data, token: downloadToken } = await provider.downloadSnapshot(probe.fileId)

      // File exists but has no content (e.g. created by the v1 side-effecting
      // "Test Connection" probe) → treat as no remote content.
      if (data.byteLength === 0) {
        onProgress?.('uploading')
        const { token } = await provider.uploadSnapshot(
          probe.fileId,
          await this.encodePayload(localPayload),
          downloadToken,
        )
        const lastSyncAt = await this.saveMetadata(probe.fileId, token, localPayload.dbVersion)
        return { lastSyncAt }
      }

      const remotePayload = await this.decodeRemote(data)

      onProgress?.('merging')
      const mergedPayload = mergeVaults(localPayload, remotePayload)

      onProgress?.('uploading')
      let uploadedToken: string
      try {
        const { token } = await provider.uploadSnapshot(
          probe.fileId,
          await this.encodePayload(mergedPayload),
          downloadToken,
        )
        uploadedToken = token
      } catch (error: unknown) {
        if (!isConflictError(error)) throw error
        // Remote changed again while we were merging — re-download and retry.
        continue
      }

      // Hand the merged model to the caller before the metadata records this
      // sync as done (outside the CONFLICT catch: a failing callback propagates).
      const updatedModel = VaultModel.fromPayload(mergedPayload)
      await this.options.applyMerged?.(updatedModel)
      const lastSyncAt = await this.saveMetadata(
        probe.fileId,
        uploadedToken,
        mergedPayload.dbVersion,
      )
      return { updatedModel, lastSyncAt }
    }

    throw new Error('SYNC_CONFLICT_RETRY_EXHAUSTED')
  }

  /** Encrypt a payload into snapshot-envelope wire bytes with the cached key (no KDF). */
  private async encodePayload(payload: VaultPayload): Promise<ArrayBuffer> {
    const { key, salt, kdfIterations } = this.options
    const envelope = await encodeSnapshot(payload, key!, salt!, {
      dbVersion: payload.dbVersion,
      iterations: kdfIterations,
    })
    return new TextEncoder().encode(JSON.stringify(envelope)).buffer as ArrayBuffer
  }

  /**
   * Parse, salt-check, decrypt and migrate downloaded remote bytes.
   * Not JSON or not a valid envelope → `REMOTE_CORRUPT`.
   * Salt mismatch → `KEY_ROTATED` (the password was changed on another device,
   * or the remote vault was created independently — either way this key cannot
   * decrypt it). Same salt but decryption fails → `PASSWORD_MISMATCH`.
   * Payload from a newer schema → `UNSUPPORTED_SCHEMA` (never merged: the
   * merge would drop fields this build does not know); an older one is
   * migrated before the merge.
   */
  private async decodeRemote(data: ArrayBuffer): Promise<VaultPayload> {
    const { key, salt } = this.options
    const parsed = parseSnapshot(data, 'REMOTE_CORRUPT')
    if (!bytesEqual(parsed.salt, salt!)) {
      throw new Error('KEY_ROTATED')
    }
    return decryptSnapshot(parsed.envelope, key!, 'REMOTE_CORRUPT')
  }

  /** Persist sync metadata after a successful cycle; returns the `lastSyncAt` timestamp. */
  private async saveMetadata(
    remoteFileId: string,
    lastRemoteToken: string,
    lastSyncedDbVersion: number,
  ): Promise<string> {
    const lastSyncAt = new Date().toISOString()
    const metadata: SyncMetadata = {
      provider: this.options.providerName,
      remoteFileId,
      lastRemoteToken,
      lastSyncAt,
      lastSyncedDbVersion,
    }
    await this.options.settingsStore.setSetting('sync_metadata', metadata)
    return lastSyncAt
  }
}
