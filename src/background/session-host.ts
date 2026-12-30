import { VaultModel } from '../core/data/vault-model'
import { VaultPayload, SyncMetadata } from '../core/data/types'
import { ParsedNode } from '../core/data/html-codec'
import { isAllowedBookmarkUrl } from '../core/data/url-policy'
import {
  encodeSnapshot,
  decodeSnapshotWithKey,
  validateEnvelope,
  getEnvelopeSalt,
  SnapshotEnvelope,
} from '../core/crypto/snapshot-codec'
import { deriveVaultKey, generateSalt } from '../core/crypto/kdf'
import { exportKeyBytes, importKeyBytes, bytesToBase64, base64ToBytes } from '../core/crypto/key-io'
import { openDatabase } from '../core/storage/idb-schema'
import {
  saveEncryptedVault,
  loadEncryptedVault,
  getPointerVersion,
  clearVaultData,
} from '../core/storage/vault-store'
import { getSetting, setSetting, clearSettings } from '../core/storage/settings-store'
import { runMigrations } from '../core/data/schema-migration'
import { mergeVaults } from '../core/data/merge'
import { SyncEngine } from '../core/sync/sync-engine'
import { GoogleDriveProvider } from '../core/sync/google-drive'
import {
  SyncResult,
  SyncTestConnectionResult,
  SyncRestoreFromCloudResult,
  VaultRestoreFileResult,
  VaultImportResult,
  VaultMutation,
} from '../core/messaging/protocol'
import {
  DEFAULT_AUTO_LOGOUT_MINUTES,
  KDF_ITERATIONS,
  PENDING_CAPTURE_LIMIT,
  SCHEMA_VERSION,
  SESSION_ACTIVE_FOLDER_ID,
  SETTING_AUTO_LOGOUT_MINUTES,
  SETTING_SYNC_METADATA,
  SETTING_SYNC_REKEY_PENDING,
} from '../shared/constants'
import { SessionCacheStore, createDefaultSessionCache } from './session-cache'
import {
  PendingCapture,
  PendingCaptureStore,
  createDefaultPendingCaptureStore,
} from './pending-captures'
import { AutoSyncScheduler, createDefaultAutoSyncScheduler } from './auto-sync'
import { safeErrorLabel } from './log-safety'
import { parseSnapshot, decryptSnapshot, CorruptCode } from '../core/sync/decode-snapshot'
import { errorCodeOf, ErrorCode, UNKNOWN_ERROR } from '../shared/error-codes'
import { hasSyncDataConsent } from '../platform/data-consent'

export type SessionState = 'locked' | 'unlocked'

type ConflictResolution = 'merge' | 'keep_local' | 'keep_remote'

/** Optional collaborators, injected by unit tests. */
export interface VaultSessionOptions {
  autoSync?: AutoSyncScheduler
  pendingCaptures?: PendingCaptureStore
}

/** Error raised when the vault is locked, or a lock happened while an operation was in flight. */
const LOCKED_ERROR = 'VAULT_LOCKED'

/**
 * Error code of a sync whose result was discarded because the session key
 * changed while it ran (restore, import under another key, key recovery).
 */
export const SYNC_ABORTED = 'SYNC_ABORTED'

/** Snapshot of the session taken at the start of a sync, under the queue. */
interface SyncSnapshot {
  gen: number
  liveModel: VaultModel
  liveVersion: number
  copy: VaultModel
  key: CryptoKey
  salt: Uint8Array
  kdfIterations: number
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isDuplicateError(err: unknown): boolean {
  return errorMessage(err).startsWith('DUPLICATE_CAPTURE')
}

function isInvalidUrlError(err: unknown): boolean {
  return errorMessage(err).startsWith('INVALID_URL')
}

/**
 * Parses and validates an untrusted snapshot blob. `validateEnvelope` also
 * rejects unknown format versions and out-of-range KDF iteration counts.
 */
function parseEnvelope(blob: string): SnapshotEnvelope | null {
  try {
    return validateEnvelope(JSON.parse(blob))
  } catch {
    return null
  }
}

/** Builds a model from a decrypted payload; a payload the model rejects is `corruptCode`. */
function modelFrom(payload: VaultPayload, corruptCode: CorruptCode): VaultModel {
  try {
    return VaultModel.fromPayload(payload)
  } catch {
    throw new Error(corruptCode)
  }
}

/** Logs a failure that is reported as a code, without vault content. */
function codeFor(err: unknown, fallback: ErrorCode, context: string): ErrorCode {
  const code = errorCodeOf(err, fallback)
  if (code === fallback) console.error(`${context}:`, safeErrorLabel(err))
  return code
}

/** Counts a parsed node and all its descendants. */
function countNodes(node: ParsedNode): number {
  if (node.type !== 'folder') return 1
  return 1 + (node.children ?? []).reduce((sum, child) => sum + countNodes(child), 0)
}

/**
 * VaultSession manages the lifecycle of an unlocked vault inside the
 * background service worker.
 *
 * The background is stateless by design: everything this class holds in
 * memory (CryptoKey, decrypted VaultModel) is a pure cache that can be
 * rebuilt at any time from `chrome.storage.session` (key bytes) plus
 * IndexedDB (encrypted blob) via {@link ensureSession}. A killed and
 * restarted service worker must be indistinguishable from a live one.
 *
 * The password itself is never retained: it is consumed by `deriveVaultKey`
 * at unlock/restore/rekey and the session keeps only the derived CryptoKey
 * (held non-extractable once cached) plus the vault's stable KDF salt.
 *
 * Concurrency model:
 * - One exclusive queue (`exclusive`) runs every operation that reads and
 *   then changes session state: mutations, persist, imports, restores,
 *   password change, key recovery, lock, the locked-capture queue and
 *   rehydration. Operations inside the queue never wait for the queue again
 *   and never wait for a sync.
 * - A lock generation counter is captured when a public operation is called
 *   and checked after every await; `lock()` bumps it and wipes memory at
 *   once, so an operation that was in flight cannot bring the session back.
 * - Syncs run one at a time (`withSyncLock`). Their network part runs outside
 *   the exclusive queue; their result is applied inside it.
 */
export class VaultSession {
  private state: SessionState = 'locked'
  private key: CryptoKey | null = null
  private salt: Uint8Array | null = null
  private kdfIterations: number = KDF_ITERATIONS
  private model: VaultModel | null = null
  private lastActivityAt: number | null = null
  private db: IDBDatabase | null = null
  private deviceId: string | null = null
  private cache: SessionCacheStore
  private pendingCaptures: PendingCaptureStore
  private autoSyncScheduler: AutoSyncScheduler
  private lockGeneration = 0
  private opChain: Promise<void> = Promise.resolve()
  private syncChain: Promise<void> = Promise.resolve()
  private rehydration: Promise<boolean> | null = null

  // Callbacks for notifying listeners of state changes
  public onStateChange: ((state: SessionState) => void) | null = null
  public onVaultChange: ((payload: VaultPayload) => void) | null = null
  public onSyncProgress: ((status: string, progress?: number) => void) | null = null
  public onSyncCompleted: ((result: SyncResult) => void) | null = null
  /** Called after every lock, once the cached key is gone. */
  public onLocked: (() => void) | null = null

  constructor(cache?: SessionCacheStore, options: VaultSessionOptions = {}) {
    this.cache = cache ?? createDefaultSessionCache()
    this.pendingCaptures = options.pendingCaptures ?? createDefaultPendingCaptureStore()
    this.autoSyncScheduler = options.autoSync ?? createDefaultAutoSyncScheduler()
    this.initDb().catch(console.error)
  }

  private async initDb() {
    this.db = await openDatabase()
    // Load or generate device ID
    const storedDeviceId = await this.getSetting('device_id')
    if (storedDeviceId) {
      this.deviceId = storedDeviceId as string
    } else {
      this.deviceId = crypto.randomUUID()
      await this.setSetting('device_id', this.deviceId)
    }
  }

  private async getDb(): Promise<IDBDatabase> {
    if (!this.db) {
      this.db = await openDatabase()
    }
    return this.db
  }

  // --- Concurrency primitives ---

  /** Runs `fn` after every operation queued before it, one at a time. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.opChain.then(fn)
    this.opChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** Runs `fn` after every sync queued before it; a sync never overlaps another. */
  private withSyncLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.syncChain.then(fn)
    this.syncChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** Throws when a lock happened since `gen` was captured. */
  private assertGeneration(gen: number): void {
    if (gen !== this.lockGeneration) {
      throw new Error(LOCKED_ERROR)
    }
  }

  /** True when the in-memory session is complete. */
  private isLive(): boolean {
    return this.state === 'unlocked' && !!this.model && !!this.key && !!this.salt
  }

  /**
   * Synchronously reports whether the vault is unlocked in this worker's
   * memory. `false` also covers "unknown" after a worker restart, before
   * rehydration; callers that must act inside a user gesture (opening the
   * sidebar or side panel) treat that as locked.
   */
  isUnlockedInMemory(): boolean {
    return this.isLive()
  }

  // --- Session lifecycle ---

  /**
   * Ensures the in-memory session is live, rehydrating it from the cached
   * session key when the service worker was restarted. Returns `true` when
   * the vault is (now) unlocked, `false` when it is locked.
   *
   * Path B state machine:
   * 1. In-memory model + key present → auto-logout expiry check against the
   *    in-memory activity time; expired → lock; else use them (fast path).
   * 2. Otherwise read the key from `storage.session`. Absent → locked.
   * 3. Present → auto-logout expiry check; expired → clear key, locked.
   * 4. Otherwise import the key, decrypt the blob from IndexedDB, rebuild
   *    the VaultModel. No KDF is involved — rehydration uses the cached key.
   *
   * Concurrent calls share one rehydration (single flight).
   */
  async ensureSession(): Promise<boolean> {
    const gen = this.lockGeneration
    if (this.isLive()) {
      if (await this.isExpired(this.lastActivityAt)) {
        if (gen === this.lockGeneration) await this.lock()
        return false
      }
      return gen === this.lockGeneration && this.isLive()
    }
    if (!this.rehydration) {
      const flight = this.exclusive(() => this.ensureSessionLocked(gen))
      this.rehydration = flight
      flight
        .finally(() => {
          if (this.rehydration === flight) this.rehydration = null
        })
        .catch(() => {})
    }
    return this.rehydration
  }

  /**
   * `ensureSession` for code already running inside the exclusive queue.
   * `gen` is the generation captured when the public operation was called.
   */
  private async ensureSessionLocked(gen: number): Promise<boolean> {
    if (gen !== this.lockGeneration) return false
    if (this.isLive()) {
      if (await this.isExpired(this.lastActivityAt)) {
        if (gen === this.lockGeneration) {
          this.beginLock()
          await this.finishLockLocked()
        }
        return false
      }
      return gen === this.lockGeneration && this.isLive()
    }

    const cached = await this.cache.get()
    if (!cached || gen !== this.lockGeneration) return false

    // Defense in depth: the same expiry check the auto-logout alarm performs,
    // covering alarm granularity and alarms missed while the SW was dead.
    if (await this.isExpired(cached.lastActivityAt)) {
      await this.cache.clear()
      return false
    }

    try {
      const db = await this.getDb()
      const record = await loadEncryptedVault(db)
      if (!record) {
        if (gen === this.lockGeneration) await this.cache.clear()
        return false
      }
      const envelope = validateEnvelope(JSON.parse(record.blob))
      const key = await importKeyBytes(cached.keyB64)
      const payload = await decodeSnapshotWithKey<unknown>(envelope, key)
      const migratedPayload = runMigrations(payload, envelope.schemaVersion || 0)
      const model = VaultModel.fromPayload(migratedPayload)

      // A lock while we were decrypting wins: never bring the session back.
      if (gen !== this.lockGeneration) return false
      this.model = model
      this.key = key
      this.salt = base64ToBytes(cached.saltB64)
      this.kdfIterations = cached.kdfIterations
      this.lastActivityAt = cached.lastActivityAt
      this.state = 'unlocked'
      return true
    } catch (err) {
      // Cached key no longer decrypts the stored blob (e.g. the vault was
      // replaced under a different key) — drop the stale key and stay locked.
      console.error('Session rehydration failed:', safeErrorLabel(err))
      if (gen === this.lockGeneration) await this.cache.clear()
      return false
    }
  }

  /** True when `lastActivityAt` is older than the auto-logout timeout. */
  private async isExpired(lastActivityAt: number | null): Promise<boolean> {
    if (lastActivityAt === null) return false
    const autoLogoutMinutes = await this.getAutoLogoutMinutes()
    return autoLogoutMinutes > 0 && Date.now() - lastActivityAt > autoLogoutMinutes * 60_000
  }

  /**
   * Reads the auto-logout timeout from settings. Read at every check (not
   * cached at startup) so a changed setting always takes effect.
   */
  private async getAutoLogoutMinutes(): Promise<number> {
    const value = await this.getSetting(SETTING_AUTO_LOGOUT_MINUTES)
    if (value === undefined || value === null) {
      return DEFAULT_AUTO_LOGOUT_MINUTES
    }
    return Number(value) || 0
  }

  /** Encrypts `model` with the given key material and writes it atomically. */
  private async writeSnapshot(
    model: VaultModel,
    key: CryptoKey,
    salt: Uint8Array,
    kdfIterations: number,
  ): Promise<VaultPayload> {
    const db = await this.getDb()
    const payload = model.toPayload()
    // Reuses the session key and stable salt — no KDF on the mutation path
    const envelope = await encodeSnapshot(payload, key, salt, {
      dbVersion: payload.dbVersion,
      schemaVersion: SCHEMA_VERSION,
      iterations: kdfIterations,
    })
    await saveEncryptedVault(db, JSON.stringify(envelope))
    return payload
  }

  /**
   * Persists `model` with the current session key and makes it the live
   * model. Runs inside the exclusive queue. A lock during the write wins: the
   * (encrypted) blob stays written, but nothing is broadcast or kept in memory.
   */
  private async commitModelLocked(gen: number, model: VaultModel): Promise<VaultPayload> {
    this.assertGeneration(gen)
    const { key, salt, kdfIterations } = this
    if (!key || !salt) throw new Error(LOCKED_ERROR)
    const payload = await this.writeSnapshot(model, key, salt, kdfIterations)
    this.assertGeneration(gen)
    this.model = model
    this.onVaultChange?.(payload)
    return payload
  }

  /**
   * Installs freshly derived key material: caches the key bytes in
   * `storage.session`, then holds the key in memory as a non-extractable
   * CryptoKey (TECHNICAL_SPEC §2). With `persist`, the model is written under
   * the new key first. Key, salt, iterations and model are swapped together,
   * only after every await succeeded. Runs inside the exclusive queue.
   */
  private async establishSessionLocked(
    gen: number,
    model: VaultModel,
    derivedKey: CryptoKey,
    salt: Uint8Array,
    kdfIterations: number,
    persist: boolean,
  ): Promise<VaultPayload> {
    const keyB64 = await exportKeyBytes(derivedKey)
    const key = await importKeyBytes(keyB64)
    this.assertGeneration(gen)

    let payload: VaultPayload
    if (persist) {
      payload = await this.writeSnapshot(model, key, salt, kdfIterations)
      this.assertGeneration(gen)
    } else {
      payload = model.toPayload()
    }

    const now = Date.now()
    await this.cache.set({
      keyB64,
      saltB64: bytesToBase64(salt),
      kdfIterations,
      lastActivityAt: now,
    })
    // A lock during the cache write queued its cache clear behind us.
    this.assertGeneration(gen)

    this.key = key
    this.salt = salt
    this.kdfIterations = kdfIterations
    this.model = model
    this.lastActivityAt = now
    this.state = 'unlocked'
    if (persist) this.onVaultChange?.(payload)
    return payload
  }

  /**
   * Unlock the vault with the provided password.
   *
   * @throws `PASSWORD_MISMATCH` (wrong password), `INVALID_FORMAT` (the
   *   stored vault cannot be read), `UNSUPPORTED_SCHEMA` (written by a newer
   *   version), `VAULT_LOCKED` (a lock overtook the unlock).
   */
  async unlock(password: string): Promise<VaultPayload> {
    const gen = this.lockGeneration
    return this.exclusive(async () => {
      this.assertGeneration(gen)
      const db = await this.getDb()
      const record = await loadEncryptedVault(db)

      let model: VaultModel
      if (!record) {
        // First run: create empty vault with a fresh stable salt
        if (!this.deviceId) {
          this.deviceId = crypto.randomUUID()
          await this.setSetting('device_id', this.deviceId)
        }
        model = VaultModel.createEmpty(this.deviceId)
        const salt = generateSalt()
        const key = await deriveVaultKey(password, salt)
        await this.establishSessionLocked(gen, model, key, salt, KDF_ITERATIONS, true)
      } else {
        const { envelope, salt } = parseSnapshot(record.blob, 'INVALID_FORMAT')
        // Derive once from the envelope's stable salt; the password is not kept
        const key = await deriveVaultKey(password, salt, envelope.kdf.iterations)
        const payload = await decryptSnapshot(envelope, key, 'INVALID_FORMAT')
        model = modelFrom(payload, 'INVALID_FORMAT')
        await this.establishSessionLocked(gen, model, key, salt, envelope.kdf.iterations, false)
      }

      this.onStateChange?.(this.state)
      return model.toPayload()
    })
  }

  /** Synchronous half of a lock: new generation, memory wiped, auto-sync cancelled. */
  private beginLock(): void {
    this.lockGeneration++
    this.key = null
    this.salt = null
    this.model = null
    this.lastActivityAt = null
    this.state = 'locked'
    this.autoSyncScheduler.cancel()
  }

  /** Queued half of a lock: cached key and active-folder mirror removed, broadcast. */
  private async finishLockLocked(): Promise<void> {
    await this.cache.clear()
    // The active-folder mirror is ephemeral UI state — it must not survive a
    // lock (the app clears it too; this is defense in depth for auto-logout).
    if (typeof chrome !== 'undefined' && chrome.storage?.session) {
      try {
        await chrome.storage.session.remove(SESSION_ACTIVE_FOLDER_ID)
      } catch {
        // storage unavailable
      }
    }
    this.onStateChange?.(this.state)
    this.onLocked?.()
  }

  /**
   * Lock the vault, clearing all sensitive material from memory at once and
   * from `storage.session` in queue order. Operations in flight see the new
   * lock generation and stop without restoring anything.
   */
  lock(): Promise<void> {
    this.beginLock()
    return this.exclusive(() => this.finishLockLocked())
  }

  /**
   * Changes the vault password. Requires the old password for validation.
   *
   * Ordering matters when sync is configured (TECHNICAL_SPEC.md §4):
   * 1. Verify the old password (trial decrypt).
   * 2. Cancel any pending auto-sync and run a **merge sync with the old key
   *    first**, pulling any remote changes before the rekey so they cannot be
   *    destroyed by the `keep_local` upload. If this pre-sync fails, the
   *    password change is aborted (nothing has been modified yet).
   * 3. Derive the new key from a new salt, then re-encrypt and persist; key,
   *    salt and iterations are swapped together.
   * 4. Upload with `keep_local` (unconditional) — the remote must be rekeyed
   *    too. If that fails, `sync_rekey_pending` is set so every later sync
   *    runs as `keep_local` until one succeeds.
   *
   * The whole change holds the sync lock, so no other sync interleaves.
   * Never throws once the local re-encryption succeeded: a failed step 4
   * returns a `syncWarning` string the caller should surface to the user.
   */
  async changePassword(
    oldPassword: string,
    newPassword: string,
  ): Promise<{ syncWarning?: string }> {
    return this.withSyncLock(async () => {
      if (!(await this.ensureSession())) {
        throw new Error(LOCKED_ERROR)
      }
      const gen = this.lockGeneration
      const keyAtStart = this.key

      // Verify the old password by trial-decrypting the current blob
      // (the password itself is not retained, so no string compare is possible)
      const db = await this.getDb()
      const record = await loadEncryptedVault(db)
      if (!record) {
        throw new Error('NO_VAULT')
      }
      const { envelope, salt } = parseSnapshot(record.blob, 'INVALID_FORMAT')
      try {
        const oldKey = await deriveVaultKey(oldPassword, salt, envelope.kdf.iterations)
        await decodeSnapshotWithKey<unknown>(envelope, oldKey)
      } catch {
        throw new Error('PASSWORD_MISMATCH')
      }
      this.assertGeneration(gen)

      // A pending debounced sync would run with whatever key is current when
      // it fires; the pre-sync below covers it.
      this.autoSyncScheduler.cancel()

      // Merge sync with the old key before rekeying (see doc comment above)
      const metadata = (await this.getSetting(SETTING_SYNC_METADATA)) as SyncMetadata | null
      if (metadata?.provider) {
        const preSync = await this.runSync(metadata.provider, 'merge', true)
        if (!preSync.success) {
          // The detail is the sync code; the UI explains it and says that
          // the password was not changed.
          throw new Error(`PRESYNC_FAILED:${errorCodeOf(preSync.error, 'SYNC_FAILED')}`)
        }
      }
      this.assertGeneration(gen)

      // Derive first; swap key, salt and iterations together afterwards
      const newSalt = generateSalt()
      const newKey = await deriveVaultKey(newPassword, newSalt)

      await this.exclusive(async () => {
        this.assertGeneration(gen)
        if (!this.isLive() || this.key !== keyAtStart) {
          throw new Error('VAULT_CHANGED')
        }
        await this.establishSessionLocked(gen, this.model!, newKey, newSalt, KDF_ITERATIONS, true)
      })
      this.autoSyncScheduler.cancel()

      // Push the re-encrypted vault to the remote (unconditional overwrite).
      // The flag makes every later sync a keep_local push until one succeeds.
      if (metadata?.provider) {
        await this.setSetting(SETTING_SYNC_REKEY_PENDING, true)
        const push = await this.runSync(metadata.provider, 'keep_local', true)
        if (!push.success) {
          return {
            syncWarning:
              'Password changed locally but the cloud vault could not be updated. Sync manually to rekey the remote vault.',
          }
        }
      }

      return {}
    })
  }

  /**
   * Resets all local data (vault, settings and the locked-capture queue).
   */
  async reset(): Promise<void> {
    this.beginLock()
    await this.exclusive(async () => {
      const db = await this.getDb()
      await clearVaultData(db)
      await clearSettings(db)
      await this.pendingCaptures.clear()
      await this.finishLockLocked()
      this.deviceId = null
      await this.initDb() // Re-init device ID
    })
  }

  /**
   * Export the current encrypted vault snapshot.
   */
  async exportVault(): Promise<string> {
    const db = await this.getDb()
    const record = await loadEncryptedVault(db)
    if (!record) {
      throw new Error('NO_VAULT')
    }
    return record.blob
  }

  /**
   * Import an encrypted vault snapshot (encrypted with the current session
   * key), replacing the current vault data. Requires an unlocked session.
   *
   * Validates the envelope and its format version and decrypts it **before**
   * anything is written; nothing is written when it fails. The imported data
   * is re-encrypted with the session key and stable salt.
   *
   * Errors: `INVALID_FORMAT` (not a snapshot envelope, or an unsupported
   * format version), `PASSWORD_MISMATCH` (the current key does not decrypt
   * it; use "Restore from file" with that vault's password instead),
   * `UNSUPPORTED_SCHEMA` (written by a newer version).
   */
  async importVault(blob: string): Promise<VaultImportResult> {
    const gen = this.lockGeneration
    return this.exclusive(async () => {
      if (!(await this.ensureSessionLocked(gen))) {
        throw new Error(LOCKED_ERROR)
      }
      let model: VaultModel
      try {
        const { envelope } = parseSnapshot(blob, 'INVALID_FORMAT')
        const payload = await decryptSnapshot(envelope, this.key!, 'INVALID_FORMAT')
        model = modelFrom(payload, 'INVALID_FORMAT')
      } catch (err) {
        return { success: false, error: codeFor(err, 'INVALID_FORMAT', 'Vault import failed') }
      }

      await this.commitModelLocked(gen, model)
      this.autoSyncScheduler.schedule()
      return { success: true }
    })
  }

  /**
   * Import an unencrypted bookmarks HTML tree, merging it into the current
   * vault. Imported items go to the top of the root folder in their source
   * order. Nodes the model rejects (duplicates in the same folder, URLs that
   * are not http(s)) are skipped; a rejected folder skips its whole subtree.
   * The import is applied to a copy and committed at once.
   *
   * @returns the number of skipped nodes.
   */
  async importHtmlTree(tree: ParsedNode[]): Promise<{ skipped: number }> {
    const gen = this.lockGeneration
    const result = await this.exclusive(async () => {
      if (!(await this.ensureSessionLocked(gen))) {
        throw new Error(LOCKED_ERROR)
      }
      const model = VaultModel.fromPayload(this.model!.toPayload())
      let skipped = 0

      const addNodes = (nodes: ParsedNode[], parentId: string) => {
        // Explicit indexes keep the source order (each insert would otherwise
        // go to index 0 and reverse it).
        let index = 0
        for (const node of nodes) {
          if (node.type === 'bookmark') {
            try {
              model.addBookmark({
                url: node.url,
                title: node.title,
                parentFolderId: parentId,
                index,
              })
              index++
            } catch (err) {
              if (!isDuplicateError(err) && !isInvalidUrlError(err)) {
                console.warn('Skipping bookmark during import:', safeErrorLabel(err))
              }
              skipped++
            }
          } else if (node.type === 'folder') {
            let folderId: string
            try {
              folderId = model.addFolder({
                name: node.title || 'Untitled Folder',
                parentId,
                index,
              }).id
              index++
            } catch (err) {
              console.warn('Skipping folder during import:', safeErrorLabel(err))
              skipped += countNodes(node)
              continue
            }
            addNodes(node.children ?? [], folderId)
          }
        }
      }

      addNodes(tree, model.rootFolderId)
      await this.commitModelLocked(gen, model)
      return { skipped }
    })
    this.autoSyncScheduler.schedule()
    return result
  }

  // --- Sync ---

  /**
   * Synchronize with the cloud provider. Only one sync runs at a time; a
   * second request waits for the first.
   *
   * @param providerName - Override the provider from saved settings.
   * @param conflictResolution - How to handle a first-sync conflict. Defaults to `'merge'`.
   *   Ignored (forced to `'keep_local'`) while `sync_rekey_pending` is set.
   * @param options.interactive - `false` for syncs without a user action (after
   *   unlock, after mutations): authentication must not open a window and
   *   fails with `AUTH_REQUIRED` instead. Defaults to `true` (manual sync).
   */
  async triggerSync(
    providerName?: 'drive',
    conflictResolution?: ConflictResolution,
    options: { interactive?: boolean } = {},
  ): Promise<SyncResult> {
    return this.withSyncLock(() =>
      this.runSync(providerName, conflictResolution, options.interactive ?? true),
    )
  }

  /**
   * The debounced / on-unlock background sync: runs only when sync is
   * configured and the vault is unlocked, never opens an auth window, and
   * reports failures (including `AUTH_REQUIRED`) as a normal sync result.
   * Returns `null` when it did not run.
   */
  async autoSync(): Promise<SyncResult | null> {
    const metadata = (await this.getSetting(SETTING_SYNC_METADATA)) as SyncMetadata | null
    if (!metadata?.provider) return null
    if (!(await this.ensureSession())) return null
    return this.triggerSync(undefined, undefined, { interactive: false })
  }

  /** Takes a consistent snapshot of the session for a sync, under the queue. */
  private takeSyncSnapshot(): Promise<SyncSnapshot | null> {
    const gen = this.lockGeneration
    return this.exclusive(async () => {
      if (!(await this.ensureSessionLocked(gen))) return null
      const liveModel = this.model!
      return {
        gen,
        liveModel,
        liveVersion: liveModel.dbVersion,
        copy: VaultModel.fromPayload(liveModel.toPayload()),
        key: this.key!,
        salt: this.salt!,
        kdfIterations: this.kdfIterations,
      }
    })
  }

  /**
   * Applies a sync result inside the exclusive queue. When the live model
   * changed since the snapshot, the result is merged with it so no local
   * edit is lost and the local dbVersion stays ahead of the synced one (the
   * next sync uploads the difference). A lock or a key change while the sync
   * ran discards the result.
   */
  private applySyncResult(snapshot: SyncSnapshot, updated: VaultModel): Promise<void> {
    return this.exclusive(async () => {
      this.assertGeneration(snapshot.gen)
      if (!this.isLive()) throw new Error(LOCKED_ERROR)
      if (this.key !== snapshot.key || !bytesEqual(this.salt!, snapshot.salt)) {
        throw new Error(SYNC_ABORTED)
      }
      const live = this.model!
      const unchanged = live === snapshot.liveModel && live.dbVersion === snapshot.liveVersion
      const next = unchanged
        ? updated
        : VaultModel.fromPayload(mergeVaults(live.toPayload(), updated.toPayload()))
      await this.commitModelLocked(snapshot.gen, next)
      if (!unchanged) this.autoSyncScheduler.schedule()
    })
  }

  /** One sync cycle. The caller holds the sync lock. */
  private async runSync(
    providerName: 'drive' | undefined,
    conflictResolution: ConflictResolution | undefined,
    interactive: boolean,
  ): Promise<SyncResult> {
    const snapshot = await this.takeSyncSnapshot()
    if (!snapshot) {
      throw new Error(LOCKED_ERROR)
    }

    const metadata = (await this.getSetting(SETTING_SYNC_METADATA)) as SyncMetadata | null
    const finalProviderName = providerName || metadata?.provider
    if (!finalProviderName) {
      return { success: false, error: 'NO_PROVIDER' }
    }

    // Firefox 140+: the user can withdraw the data-collection consent in
    // about:addons at any time; no upload or download without it.
    if (!(await hasSyncDataConsent())) {
      const refused: SyncResult = { success: false, error: 'DATA_CONSENT_REQUIRED' }
      this.onSyncCompleted?.(refused)
      return refused
    }

    // After a password change whose push failed, only a keep_local push can
    // reconcile the remote (it still carries the old salt).
    const rekeyPending = (await this.getSetting(SETTING_SYNC_REKEY_PENDING)) === true
    const mode: ConflictResolution | undefined = rekeyPending ? 'keep_local' : conflictResolution

    let applied = false
    const applyMerged = async (model: VaultModel) => {
      applied = true
      await this.applySyncResult(snapshot, model)
    }

    const engine = new SyncEngine({
      provider: new GoogleDriveProvider(),
      providerName: finalProviderName,
      key: snapshot.key,
      salt: snapshot.salt,
      kdfIterations: snapshot.kdfIterations,
      deviceId: this.deviceId!,
      settingsStore: {
        getSetting: (key) => this.getSetting(key),
        setSetting: async (key, value) => {
          await this.setSetting(key, value)
        },
      },
      onProgress: (status, progress) => {
        this.onSyncProgress?.(status, progress)
      },
      conflictResolution: mode,
      interactive,
      applyMerged,
    })

    try {
      const result = await engine.triggerSync(snapshot.copy)
      // An engine that returns the model instead of calling applyMerged
      if (result.updatedModel && !applied) {
        await applyMerged(result.updatedModel)
      }
      if (rekeyPending) {
        await this.setSetting(SETTING_SYNC_REKEY_PENDING, false)
      }
      if (snapshot.gen === this.lockGeneration) {
        this.onStateChange?.(this.state)
      }
      const successResult: SyncResult = { success: true, lastSyncAt: result.lastSyncAt }
      this.onSyncCompleted?.(successResult)
      return successResult
    } catch (error: unknown) {
      console.error('Sync failed:', safeErrorLabel(error))
      const errResult: SyncResult = { success: false, error: errorCodeOf(error, 'SYNC_FAILED') }
      this.onSyncCompleted?.(errResult)
      return errResult
    }
  }

  /**
   * Disconnects cloud sync: signs out of the provider (revoking its token
   * where it can), then clears `sync_metadata` and the pending-rekey flag.
   * Waits for a running sync. Works while locked.
   */
  async disconnectSync(): Promise<{ success: boolean }> {
    return this.withSyncLock(async () => {
      this.autoSyncScheduler.cancel()
      try {
        await new GoogleDriveProvider().signOut()
      } catch (err) {
        // Local disconnect still happens; the token expires on its own.
        console.warn('Provider sign-out failed:', safeErrorLabel(err))
      }
      await this.setSetting(SETTING_SYNC_METADATA, null)
      await this.setSetting(SETTING_SYNC_REKEY_PENDING, false)
      return { success: true }
    })
  }

  /**
   * Restore the vault from a cloud provider. Does not require the vault to be
   * unlocked. Authenticates, downloads the remote vault and decrypts it with
   * the supplied password (one key derivation). When a local vault of the
   * same lineage (same root folder) exists and decrypts with the same
   * password, it is merged with the remote before persisting; otherwise the
   * remote replaces it. Then the session is set up like `unlock()` does.
   */
  async restoreFromCloud(
    providerName: 'drive',
    password: string,
  ): Promise<SyncRestoreFromCloudResult> {
    return this.withSyncLock(async () => {
      const gen = this.lockGeneration
      try {
        const remote = await this.downloadRemoteVault()
        const { envelope, salt } = remote

        // Adopt the remote vault's stable salt; derive once, the password is not kept
        const iterations = envelope.kdf.iterations
        const key = await deriveVaultKey(password, salt, iterations)
        const remotePayload = await decryptSnapshot(envelope, key, 'REMOTE_CORRUPT')
        const remoteModel = modelFrom(remotePayload, 'REMOTE_CORRUPT')

        const { model, merged } = await this.exclusive(async () => {
          this.assertGeneration(gen)
          const local = await this.loadLocalPayloadForMerge(password, salt, iterations, key)
          const mergedWithLocal = !!local && local.rootFolderId === remotePayload.rootFolderId
          const restored = mergedWithLocal
            ? VaultModel.fromPayload(mergeVaults(local!, remotePayload))
            : remoteModel
          await this.establishSessionLocked(gen, restored, key, salt, iterations, true)
          return { model: restored, merged: mergedWithLocal }
        })

        // Connect the restored vault to the cloud provider so no false
        // first-sync conflict dialog appears. lastSyncedDbVersion is what the
        // remote holds: a merged local vault is ahead and uploads next sync.
        await this.setSetting(SETTING_SYNC_METADATA, {
          provider: providerName,
          remoteFileId: remote.fileId,
          lastSyncAt: new Date().toISOString(),
          lastRemoteToken: remote.token,
          lastSyncedDbVersion: remotePayload.dbVersion,
        })
        await this.setSetting(SETTING_SYNC_REKEY_PENDING, false)
        if (merged) this.autoSyncScheduler.schedule()
        this.onStateChange?.(this.state)

        return { success: true, vaultState: model.toPayload() }
      } catch (err) {
        return { success: false, error: codeFor(err, UNKNOWN_ERROR, 'Restore from cloud failed') }
      }
    })
  }

  /**
   * Authenticates (interactive), probes the remote file (preferring the file
   * id of `sync_metadata`, as the sync engine does), downloads and parses it.
   * Never writes to the remote.
   *
   * @throws `DATA_CONSENT_REQUIRED` (Firefox 140+ without the data-collection
   *   grant), `NO_REMOTE_VAULT` (no file, or an empty one), `REMOTE_CORRUPT`
   *   (not a valid envelope), or the provider's auth and network codes.
   */
  private async downloadRemoteVault(): Promise<{
    fileId: string
    token: string
    envelope: SnapshotEnvelope
    salt: Uint8Array
  }> {
    if (!(await hasSyncDataConsent())) throw new Error('DATA_CONSENT_REQUIRED')
    const metadata = (await this.getSetting(SETTING_SYNC_METADATA)) as SyncMetadata | null
    const provider = new GoogleDriveProvider()
    await provider.authenticate()
    const probe = await provider.probeRemoteFile({
      preferredFileId: metadata?.remoteFileId || undefined,
    })
    if (!probe) throw new Error('NO_REMOTE_VAULT')
    const { data, token } = await provider.downloadSnapshot(probe.fileId)
    if (data.byteLength === 0) throw new Error('NO_REMOTE_VAULT')
    const { envelope, salt } = parseSnapshot(data, 'REMOTE_CORRUPT')
    return { fileId: probe.fileId, token: token || probe.token, envelope, salt }
  }

  /**
   * Loads and decrypts the local vault with `password` for a restore merge.
   * Reuses `key` when the local salt equals the remote one; derives again
   * only for a different salt. Returns `null` when there is no local vault or
   * it does not decrypt. Runs inside the exclusive queue.
   */
  private async loadLocalPayloadForMerge(
    password: string,
    remoteSalt: Uint8Array,
    remoteIterations: number,
    remoteKey: CryptoKey,
  ): Promise<VaultPayload | null> {
    const record = await loadEncryptedVault(await this.getDb())
    if (!record) return null
    const envelope = parseEnvelope(record.blob)
    if (!envelope) return null
    try {
      const localSalt = getEnvelopeSalt(envelope)
      const localKey =
        bytesEqual(localSalt, remoteSalt) && envelope.kdf.iterations === remoteIterations
          ? remoteKey
          : await deriveVaultKey(password, localSalt, envelope.kdf.iterations)
      const payload = await decodeSnapshotWithKey<unknown>(envelope, localKey)
      return runMigrations(payload, envelope.schemaVersion || 0)
    } catch {
      return null
    }
  }

  /**
   * Restore the vault from an exported encrypted snapshot blob (file contents).
   *
   * Does **not** require the vault to be unlocked — used by the first-run
   * LockScreen. Decrypts with the supplied password first (one key
   * derivation) and persists only on success, so a wrong password or corrupt
   * file leaves existing data untouched. On success the session is set up
   * exactly like `unlock()`. When the restored vault's salt differs from the
   * previous local vault's, `sync_metadata` is cleared so the next sync goes
   * through the first-sync conflict dialog instead of uploading over the
   * remote.
   *
   * Returns `{ success: false, error: 'INVALID_FORMAT' }` for a blob that is
   * not a valid snapshot envelope of a supported format version, and
   * `{ success: false, error: 'PASSWORD_MISMATCH' }` when decryption fails.
   */
  async restoreFromFile(blob: string, password: string): Promise<VaultRestoreFileResult> {
    const gen = this.lockGeneration
    try {
      const { envelope, salt } = parseSnapshot(blob, 'INVALID_FORMAT')

      // Adopt the snapshot's stable salt; derive once, the password is not kept
      const iterations = envelope.kdf.iterations
      const key = await deriveVaultKey(password, salt, iterations)
      const payload = await decryptSnapshot(envelope, key, 'INVALID_FORMAT')
      const model = modelFrom(payload, 'INVALID_FORMAT')

      await this.exclusive(async () => {
        this.assertGeneration(gen)
        const record = await loadEncryptedVault(await this.getDb())
        const previous = record ? parseEnvelope(record.blob) : null
        const sameSalt = !!previous && bytesEqual(getEnvelopeSalt(previous), salt)
        await this.establishSessionLocked(gen, model, key, salt, iterations, true)
        if (!sameSalt) {
          await this.setSetting(SETTING_SYNC_METADATA, null)
          await this.setSetting(SETTING_SYNC_REKEY_PENDING, false)
        }
      })
      this.onStateChange?.(this.state)

      return { success: true, vaultState: model.toPayload() }
    } catch (err) {
      return { success: false, error: codeFor(err, UNKNOWN_ERROR, 'Restore from file failed') }
    }
  }

  /**
   * Tests connectivity to the specified sync provider without requiring an unlocked vault.
   * Authenticates and **probes** the remote file (read-only — never creates it),
   * fetching its metadata when it exists. An existing but empty file (a v1
   * "Test Connection" side effect) is reported as `fileExists: false` so the
   * first-sync conflict dialog is not shown for a vault-less remote.
   */
  async testConnection(_providerName: 'drive' = 'drive'): Promise<SyncTestConnectionResult> {
    try {
      const metadata = (await this.getSetting(SETTING_SYNC_METADATA)) as SyncMetadata | null
      const provider = new GoogleDriveProvider()
      await provider.authenticate()
      const probe = await provider.probeRemoteFile({
        preferredFileId: metadata?.remoteFileId || undefined,
      })
      if (!probe) {
        return { success: true, fileExists: false }
      }
      const info = await provider.getRemoteInfo(probe.fileId)
      const fileExists = info.size === undefined || info.size > 0
      return { success: true, fileId: probe.fileId, fileExists, ...info }
    } catch (err) {
      return {
        success: false,
        fileExists: false,
        error: codeFor(err, UNKNOWN_ERROR, 'Test connection failed'),
      }
    }
  }

  /**
   * Reports the current session status, rehydrating from the cached session
   * key first so a freshly restarted service worker reports `unlocked` when
   * the key survives in `storage.session`.
   */
  async getStatus() {
    const active = await this.ensureSession()
    const db = await this.getDb()
    const version = await getPointerVersion(db)
    const metadata = (await this.getSetting(SETTING_SYNC_METADATA)) as SyncMetadata | null
    const live = active && this.isLive()

    return {
      isLocked: !live,
      vaultExists: version > 0,
      lastSyncAt: metadata?.lastSyncAt || null,
      vaultState: live ? this.model!.toPayload() : undefined,
    }
  }

  /** Refreshes the activity time in memory and in the cache. Inside the queue. */
  private async touchActivityLocked(gen: number): Promise<void> {
    const cached = await this.cache.get()
    if (!cached || gen !== this.lockGeneration) return
    const now = Date.now()
    if (this.isLive()) this.lastActivityAt = now
    await this.cache.set({ ...cached, lastActivityAt: now })
  }

  /**
   * Records user activity by refreshing `lastActivityAt` in memory and in the
   * session cache, postponing auto-logout. Runs in the exclusive queue, so a
   * lock cannot be undone by a ping that read the cache before it. A ping
   * never revives a session that is already past its auto-logout time: it
   * locks it instead.
   */
  async activityPing(): Promise<void> {
    const gen = this.lockGeneration
    await this.exclusive(async () => {
      if (gen !== this.lockGeneration) return
      const cached = await this.cache.get()
      if (!cached || gen !== this.lockGeneration) return
      if (await this.isExpired(cached.lastActivityAt)) {
        if (gen === this.lockGeneration) {
          this.beginLock()
          await this.finishLockLocked()
        }
        return
      }
      await this.touchActivityLocked(gen)
    })
  }

  /**
   * Auto-logout check, run by the periodic `chrome.alarms` tick. Compares the
   * elapsed time since `lastActivityAt` (from `storage.session`) against the
   * `auto_logout_minutes` setting (read fresh at each check) and locks the
   * vault when expired.
   */
  async checkAutoLogout(): Promise<void> {
    const gen = this.lockGeneration
    await this.exclusive(async () => {
      if (gen !== this.lockGeneration) return
      const cached = await this.cache.get()
      if (gen !== this.lockGeneration) return
      if (!cached) {
        // No cached key: if in-memory state still thinks it is unlocked the two
        // stores are inconsistent (should not happen) — fail safe by locking.
        if (this.state === 'unlocked' || this.model) {
          this.beginLock()
          await this.finishLockLocked()
        }
        return
      }
      if (await this.isExpired(cached.lastActivityAt)) {
        if (gen !== this.lockGeneration) return
        this.beginLock()
        await this.finishLockLocked()
      }
    })
  }

  // --- Mutation Handlers ---

  async applyMutation(
    mutation: VaultMutation,
  ): Promise<{ updatedState: VaultPayload; affectedId?: string }> {
    const gen = this.lockGeneration
    const result = await this.exclusive(async () => {
      if (!(await this.ensureSessionLocked(gen))) {
        throw new Error(LOCKED_ERROR)
      }
      const model = this.model!
      const { type, target, id, parentId, data, newIndex } = mutation
      let affectedId = id

      if (target === 'bookmark') {
        switch (type) {
          case 'CREATE': {
            // parentId lives on the mutation envelope; addBookmark expects it inside data.
            const bookmark = model.addBookmark({ ...(data as any), parentFolderId: parentId })
            affectedId = bookmark.id
            break
          }
          case 'UPDATE':
            if (id) model.updateBookmark(id, data as any)
            break
          case 'DELETE':
            if (id) model.deleteBookmark(id)
            break
          case 'MOVE':
            if (id && parentId) model.moveItem(id, parentId, newIndex)
            break
        }
      } else if (target === 'folder') {
        switch (type) {
          case 'CREATE': {
            // parentId lives on the mutation envelope; addFolder expects it inside data.
            const folder = model.addFolder({ ...(data as any), parentId })
            affectedId = folder.id
            break
          }
          case 'UPDATE':
            if (id) model.updateFolder(id, data as any)
            break
          case 'DELETE':
            if (id) model.deleteFolder(id)
            break
          case 'MOVE':
            if (id && parentId) model.moveItem(id, parentId, newIndex)
            break
        }
      }

      await this.touchActivityLocked(gen)
      const updatedState = await this.commitModelLocked(gen, model)
      return { updatedState, affectedId }
    })
    this.autoSyncScheduler.schedule()
    return result
  }

  // --- Locked-capture queue ---

  /**
   * Handles a context-menu capture as one atomic step: when the vault is
   * unlocked (or rehydrates), the bookmark is created in the folder
   * `resolveParent` returns and persisted; otherwise it is queued in
   * `storage.session` for replay on the next unlock.
   *
   * @throws `INVALID_URL` for a URL that is not http(s), `CAPTURE_QUEUE_FULL`
   *   when 100 captures are already queued, `DUPLICATE_CAPTURE:<folder>`
   *   when the destination already holds the URL.
   */
  async captureBookmark(
    url: string,
    title: string,
    resolveParent: (vaultState: VaultPayload) => Promise<string>,
  ): Promise<{ queued: boolean }> {
    const gen = this.lockGeneration
    const result = await this.exclusive(async () => {
      if (await this.ensureSessionLocked(gen)) {
        const parentFolderId = await resolveParent(this.model!.toPayload())
        this.assertGeneration(gen)
        const model = this.model!
        model.addBookmark({ url, title, parentFolderId, tags: [], notes: '' })
        await this.touchActivityLocked(gen)
        await this.commitModelLocked(gen, model)
        return { queued: false }
      }
      await this.enqueueCaptureLocked(url, title)
      return { queued: true }
    })
    if (!result.queued) this.autoSyncScheduler.schedule()
    return result
  }

  /**
   * Queues a capture made while the vault is locked (memory-only, in
   * `storage.session`), at most {@link PENDING_CAPTURE_LIMIT} entries.
   */
  async queuePendingCapture(url: string, title: string): Promise<void> {
    await this.exclusive(() => this.enqueueCaptureLocked(url, title))
  }

  private async enqueueCaptureLocked(url: string, title: string): Promise<void> {
    if (!isAllowedBookmarkUrl(url)) {
      throw new Error('INVALID_URL')
    }
    const items = await this.pendingCaptures.get()
    if (items.length >= PENDING_CAPTURE_LIMIT) {
      throw new Error('CAPTURE_QUEUE_FULL')
    }
    await this.pendingCaptures.set([...items, { url, title, timestamp: Date.now() }])
  }

  /**
   * Replays the captures queued while the vault was locked, **into the root
   * folder explicitly**, as one atomic step. Items that were added or are
   * duplicates leave the queue; items that failed for another reason stay for
   * the next unlock. Captures queued meanwhile are never lost, because every
   * queue operation runs in the exclusive queue.
   *
   * @returns how many were added and how many stay queued.
   */
  async replayPendingCaptures(): Promise<{ added: number; kept: number }> {
    const gen = this.lockGeneration
    const result = await this.exclusive(async () => {
      if (!(await this.ensureSessionLocked(gen))) {
        return { added: 0, kept: (await this.pendingCaptures.get()).length }
      }
      const items = await this.pendingCaptures.get()
      if (items.length === 0) return { added: 0, kept: 0 }
      this.assertGeneration(gen)

      const model = VaultModel.fromPayload(this.model!.toPayload())
      const rootFolderId = model.rootFolderId
      const remaining: PendingCapture[] = []
      let added = 0
      for (const item of items) {
        try {
          model.addBookmark({
            url: item.url,
            title: item.title,
            parentFolderId: rootFolderId,
            tags: [],
            notes: '',
          })
          added++
        } catch (err) {
          if (!isDuplicateError(err)) {
            console.error('Failed to replay pending capture:', safeErrorLabel(err))
            remaining.push(item)
          }
        }
      }

      if (added > 0) {
        await this.commitModelLocked(gen, model)
      }
      if (remaining.length === 0) {
        await this.pendingCaptures.clear()
      } else {
        await this.pendingCaptures.set(remaining)
      }
      return { added, kept: remaining.length }
    })
    if (result.added > 0) this.autoSyncScheduler.schedule()
    return result
  }

  /**
   * Recovers a vault that had its key rotated on another device.
   * Authenticates the provider, downloads the remote vault, decrypts it with
   * the new password (one key derivation against the remote salt), migrates
   * it, merges it with the local vault, re-keys the local vault to the remote
   * salt, persists it, updates the session cache, and runs a merge sync.
   */
  async recoverKey(password: string): Promise<SyncResult> {
    return this.withSyncLock(async () => {
      if (!(await this.ensureSession())) {
        throw new Error(LOCKED_ERROR)
      }
      const gen = this.lockGeneration
      const keyAtStart = this.key

      try {
        const metadata = (await this.getSetting(SETTING_SYNC_METADATA)) as SyncMetadata | null
        const providerName = metadata?.provider
        if (!providerName) {
          return { success: false, error: 'NO_PROVIDER' }
        }

        const { envelope, salt } = await this.downloadRemoteVault()
        const iterations = envelope.kdf.iterations
        const key = await deriveVaultKey(password, salt, iterations)
        // Decrypted, migrated and shape-checked before it is merged with the local vault
        const migratedRemote = await decryptSnapshot(envelope, key, 'REMOTE_CORRUPT')
        modelFrom(migratedRemote, 'REMOTE_CORRUPT')

        await this.exclusive(async () => {
          this.assertGeneration(gen)
          if (!this.isLive() || this.key !== keyAtStart) {
            throw new Error(SYNC_ABORTED)
          }
          const merged = VaultModel.fromPayload(
            mergeVaults(this.model!.toPayload(), migratedRemote),
          )
          await this.establishSessionLocked(gen, merged, key, salt, iterations, true)
        })
        await this.setSetting(SETTING_SYNC_REKEY_PENDING, false)

        // Upload the merged, re-keyed vault (we already hold the sync lock)
        return await this.runSync(providerName, 'merge', true)
      } catch (err) {
        console.error('Recover key failed:', safeErrorLabel(err))
        return { success: false, error: errorCodeOf(err, 'SYNC_FAILED') }
      }
    })
  }

  // --- Settings Handlers ---

  async getSetting(key: string) {
    const db = await this.getDb()
    return await getSetting(db, key)
  }

  async setSetting(key: string, value: unknown) {
    const db = await this.getDb()
    await setSetting(db, key, value)
    return value
  }
}
