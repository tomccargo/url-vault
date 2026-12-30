import { useEffect, useCallback } from 'react'
import { useStore, type UnlockError } from '../store'
import { VaultPayload } from '../../core/data/types'
import {
  MessageType,
  SessionStatusResponse,
  SessionUnlockResult,
  SessionUnlockRequest,
  SyncResult,
  SyncProgress,
  SyncRestoreFromCloudRequest,
  SyncRestoreFromCloudResult,
  SyncTestConnectionRequest,
  SyncTestConnectionResult,
  VaultRestoreFileRequest,
  VaultRestoreFileResult,
} from '../../core/messaging/protocol'
import { rpcCall, UNLOCK_RPC_TIMEOUT_MS, SYNC_RPC_TIMEOUT_MS } from '../../core/messaging/rpc'
import type { TypedPort } from '../../core/messaging/ports'
import { syncErrorMessage } from '../utils/syncErrors'
import { rpcErrorCode, isRpcTimeout } from '../utils/rpcErrors'
import {
  createThrottle,
  setActivitySink,
  ACTIVITY_PING_INTERVAL_MS,
  KEEPALIVE_INTERVAL_MS,
} from '../utils/activity'
import { useMessaging } from './useMessaging'
import { dbg } from '../../shared/debug'

const log = dbg('useSession')

/**
 * Applies a session status (from the `SESSION_STATUS` RPC or a
 * `SESSION_STATUS_RESPONSE` push) to the store. A locked status wipes every
 * piece of unlocked UI state through `reset()`.
 */
export function applySessionStatus(status: SessionStatusResponse | null): void {
  if (!status) return
  const store = useStore.getState()
  if (status.isLocked) {
    store.reset()
  } else {
    store.setStatus('unlocked')
    if (status.vaultState) store.setVault(status.vaultState)
  }
  store.setFirstRun(!status.vaultExists)
  store.setLastSyncAt(status.lastSyncAt)
}

/**
 * Applies a finished sync (pushed `SYNC_RESULT` or the `SYNC_TRIGGER` response).
 * Bumps `syncGeneration` so readers of `sync_metadata` refetch it.
 */
export function applySyncResult(result: SyncResult | null): void {
  if (!result) return
  const store = useStore.getState()
  if (result.success) {
    store.setLastSyncAt(result.lastSyncAt || new Date().toISOString())
    store.setSyncError(null)
  } else if (result.error !== 'NO_PROVIDER') {
    store.setSyncError({ code: result.error ?? null, message: syncErrorMessage(result.error) })
  }
  store.setIsSyncing(false)
  store.setSyncProgress(null)
  store.bumpSyncGeneration()
}

/**
 * Maps an unlock failure code from the background to the lock-screen error;
 * never shows raw exception text. Only `PASSWORD_MISMATCH` means a wrong
 * password; a failure without a known code is a generic failure.
 */
export function unlockErrorFrom(code: string | null, timedOut = false): UnlockError {
  if (timedOut) return { message: 'Unlocking took too long. Try again.', kind: 'other' }
  switch (code) {
    case 'PASSWORD_MISMATCH':
      return { message: 'Invalid password', kind: 'password' }
    case 'INVALID_FORMAT':
    case 'REMOTE_CORRUPT':
      return { message: 'The vault data could not be read.', kind: 'corrupt' }
    case 'UNSUPPORTED_SCHEMA':
      return {
        message: 'This vault was written by a newer version of URL Vault. Update the extension.',
        kind: 'other',
      }
    default:
      return { message: 'Unlock failed. Try again.', kind: 'other' }
  }
}

/**
 * Maps a rejected unlock RPC to the lock-screen error: a timeout, a lost
 * port, or the background's error code (see `SessionUnlock` in
 * src/background/session-host.ts: `PASSWORD_MISMATCH`, `INVALID_FORMAT`,
 * `UNSUPPORTED_SCHEMA`).
 */
export function unlockErrorFromException(err: unknown): UnlockError {
  if (isRpcTimeout(err)) return unlockErrorFrom(null, true)
  const message = err instanceof Error ? err.message : ''
  if (/^RPC disconnected|Not connected/i.test(message)) {
    return { message: 'Lost the connection to the extension. Try again.', kind: 'other' }
  }
  return unlockErrorFrom(rpcErrorCode(err))
}

function postFireAndForget(port: TypedPort, type: MessageType): void {
  port.postMessage({ type, payload: null })
}

/**
 * Wires the background's pushes into the store and fetches the initial
 * status. Mount it exactly once per page (the app root and the options root).
 *
 * - `SESSION_STATUS_RESPONSE` / `SESSION_LOCK`: a locked status wipes the UI state
 * - `VAULT_STATE_SYNC`, `SYNC_PROGRESS`, `SYNC_RESULT`: mirrored into the store
 * - real user interaction (pointer, key, and `notifyActivity()` calls from src/app/utils/activity.ts) sends
 *   `ACTIVITY_PING`, at most once per 30 s, only while unlocked
 * - while unlocked and the document is visible, `KEEPALIVE` every 20 s so the
 *   idle worker is not stopped (does not count as activity)
 */
export function useSessionEvents(): void {
  const { port } = useMessaging()

  useEffect(() => {
    if (!port) return

    // cancelled becomes true when this effect is torn down (port changed / unmount).
    // Any in-flight fetchStatus must not update state after that point so a stale
    // RPC timeout from a dead initial port cannot overwrite state set by the
    // successful reconnected fetch.
    let cancelled = false

    const cleanup = port.onMessage((envelope) => {
      switch (envelope.type) {
        case MessageType.SESSION_STATUS_RESPONSE:
          applySessionStatus(envelope.payload as SessionStatusResponse)
          break
        case MessageType.SESSION_LOCK:
          log.info('SESSION_LOCK received, wiping UI state')
          useStore.getState().reset()
          break
        case MessageType.VAULT_STATE_SYNC: {
          const vp = envelope.payload as VaultPayload
          log.info('VAULT_STATE_SYNC received')
          if (useStore.getState().status === 'unlocked') useStore.getState().setVault(vp)
          break
        }
        case MessageType.SYNC_PROGRESS: {
          const store = useStore.getState()
          store.setSyncProgress(envelope.payload as SyncProgress)
          store.setIsSyncing(true)
          break
        }
        case MessageType.SYNC_RESULT:
          applySyncResult(envelope.payload as SyncResult)
          break
      }
    })

    rpcCall<null, SessionStatusResponse>(port, MessageType.SESSION_STATUS, null)
      .then((status) => {
        if (cancelled) return
        applySessionStatus(status)
      })
      .catch((err) => {
        if (cancelled) return // Port was replaced; the new port's fetch will update state
        log.error('Failed to fetch session status:', err)
        // Show the lock screen rather than an endless spinner; the next
        // reconnect re-fetches the status.
        if (useStore.getState().status === 'loading') useStore.getState().reset()
      })

    // Activity ping, throttled; only real interaction, only while unlocked.
    const shouldPing = createThrottle(ACTIVITY_PING_INTERVAL_MS)
    const reportActivity = () => {
      if (useStore.getState().status !== 'unlocked') return
      if (shouldPing()) postFireAndForget(port, MessageType.ACTIVITY_PING)
    }
    setActivitySink(reportActivity)
    window.addEventListener('pointerdown', reportActivity, { capture: true })
    window.addEventListener('keydown', reportActivity, { capture: true })

    // Keepalive while visible and unlocked; not activity.
    const keepalive = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      if (useStore.getState().status !== 'unlocked') return
      postFireAndForget(port, MessageType.KEEPALIVE)
    }, KEEPALIVE_INTERVAL_MS)

    return () => {
      cancelled = true
      cleanup()
      setActivitySink(null)
      window.removeEventListener('pointerdown', reportActivity, { capture: true })
      window.removeEventListener('keydown', reportActivity, { capture: true })
      window.clearInterval(keepalive)
    }
  }, [port])
}

/**
 * Imperative session actions over the background port. Has no effects of its
 * own (pushes are handled once by {@link useSessionEvents}).
 *
 * - `unlock(password)` — derive key, decrypt vault, and load state; returns `true` on success
 * - `lock()` — ask the background to lock and wipe the UI state
 * - `triggerSync(provider?)` — run a sync cycle; failures go to `syncError`, never raw text
 * - `restoreFromCloud`, `restoreFromFile`, `testCloudConnection` — first-run and locked flows
 */
export function useSession() {
  const { port } = useMessaging()

  const unlock = useCallback(
    async (password: string) => {
      const store = useStore.getState()
      if (!port) {
        store.setUnlockError({
          message: 'Not connected to the extension. Try again.',
          kind: 'other',
        })
        return false
      }
      store.setStatus('loading')
      store.setUnlockError(null)
      try {
        const result = await rpcCall<SessionUnlockRequest, SessionUnlockResult>(
          port,
          MessageType.SESSION_UNLOCK_REQUEST,
          { password },
          UNLOCK_RPC_TIMEOUT_MS,
        )
        if (result.success && result.vaultState) {
          store.setStatus('unlocked')
          store.setVault(result.vaultState)
          store.setFirstRun(false)
          return true
        }
        const code = (result as SessionUnlockResult & { error?: string }).error ?? null
        store.setStatus('locked')
        store.setUnlockError(unlockErrorFrom(code))
        return false
      } catch (err: unknown) {
        log.error('SESSION_UNLOCK_REQUEST failed')
        store.setStatus('locked')
        store.setUnlockError(unlockErrorFromException(err))
        return false
      }
    },
    [port],
  )

  const lock = useCallback(async () => {
    // Wipe locally first: the vault must leave the UI even if the RPC fails.
    useStore.getState().reset()
    if (!port) return
    try {
      await rpcCall(port, MessageType.SESSION_LOCK, null)
    } catch {
      log.warn('Lock RPC failed')
    }
  }, [port])

  const restoreFromCloud = useCallback(
    async (provider: 'drive', password: string): Promise<SyncRestoreFromCloudResult> => {
      if (!port) return { success: false, error: 'NOT_CONNECTED' }
      try {
        const result = await rpcCall<SyncRestoreFromCloudRequest, SyncRestoreFromCloudResult>(
          port,
          MessageType.SYNC_RESTORE_FROM_CLOUD,
          { provider, password },
          SYNC_RPC_TIMEOUT_MS,
        )
        if (result.success && result.vaultState) {
          const store = useStore.getState()
          store.setStatus('unlocked')
          store.setVault(result.vaultState)
          store.setFirstRun(false)
          store.setLastSyncAt(new Date().toISOString())
        }
        return result
      } catch (err: unknown) {
        return {
          success: false,
          error: isRpcTimeout(err) ? 'TIMEOUT' : (rpcErrorCode(err) ?? undefined),
        }
      }
    },
    [port],
  )

  const testCloudConnection = useCallback(
    async (provider: 'drive' = 'drive'): Promise<SyncTestConnectionResult> => {
      if (!port) return { success: false, fileExists: false, error: 'NOT_CONNECTED' }
      try {
        return await rpcCall<SyncTestConnectionRequest, SyncTestConnectionResult>(
          port,
          MessageType.SYNC_TEST_CONNECTION,
          { provider },
          SYNC_RPC_TIMEOUT_MS,
        )
      } catch (err: unknown) {
        return {
          success: false,
          fileExists: false,
          error: isRpcTimeout(err) ? 'TIMEOUT' : (rpcErrorCode(err) ?? undefined),
        }
      }
    },
    [port],
  )

  const restoreFromFile = useCallback(
    async (blob: string, password: string): Promise<VaultRestoreFileResult> => {
      if (!port) return { success: false, error: 'NOT_CONNECTED' }
      try {
        const result = await rpcCall<VaultRestoreFileRequest, VaultRestoreFileResult>(
          port,
          MessageType.VAULT_RESTORE_FILE,
          { blob, password },
          UNLOCK_RPC_TIMEOUT_MS,
        )
        if (result.success && result.vaultState) {
          const store = useStore.getState()
          store.setStatus('unlocked')
          store.setVault(result.vaultState)
          store.setFirstRun(false)
        }
        return result
      } catch (err: unknown) {
        return {
          success: false,
          error: isRpcTimeout(err) ? 'TIMEOUT' : (rpcErrorCode(err) ?? undefined),
        }
      }
    },
    [port],
  )

  const triggerSync = useCallback(
    async (provider?: 'drive'): Promise<SyncResult | undefined> => {
      if (!port) return
      const store = useStore.getState()
      store.setIsSyncing(true)
      store.setSyncProgress({ status: 'starting' })
      store.setSyncError(null)
      let result: SyncResult
      try {
        result = await rpcCall<{ provider?: 'drive' }, SyncResult>(
          port,
          MessageType.SYNC_TRIGGER,
          { provider },
          SYNC_RPC_TIMEOUT_MS,
        )
      } catch (err: unknown) {
        result = { success: false, error: rpcErrorCode(err) ?? 'SYNC_FAILED' }
      }
      applySyncResult(result)
      return result
    },
    [port],
  )

  return { unlock, lock, triggerSync, restoreFromCloud, restoreFromFile, testCloudConnection }
}
