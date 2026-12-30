import React, { useState, useEffect, useCallback } from 'react'
import { Cloud, RefreshCw, CheckCircle, XCircle, Copy } from 'lucide-react'
import { useSettings } from '../../app/hooks/useSettings'
import { useMessaging } from '../../app/hooks/useMessaging'
import { useStore } from '../../app/store'
import { SyncMetadata } from '../../core/data/types'
import {
  MessageType,
  SyncDisconnectResult,
  SyncResult,
  SyncTestConnectionRequest,
  SyncTestConnectionResult,
} from '../../core/messaging/protocol'
import { rpcCall, SYNC_RPC_TIMEOUT_MS } from '../../core/messaging/rpc'
import { syncErrorMessage } from '../../app/utils/syncErrors'
import { isRpcTimeout, rpcErrorCode } from '../../app/utils/rpcErrors'
import { applySyncResult } from '../../app/hooks/useSession'
import { Platform } from '../../platform/platform'
import { requestSyncPermissions } from '../utils/syncPermissions'

const PERMISSION_DENIED_TEXT =
  'Sync needs permission to reach Google Drive. Press the button again and allow the request.'

type ConflictResolution = 'merge' | 'keep_local' | 'keep_remote'
type ConflictStep = 'idle' | 'probing' | 'awaiting_choice'

const PROGRESS_LABELS: Record<string, string> = {
  starting: 'Starting sync…',
  authenticating: 'Authenticating…',
  checking_remote: 'Checking remote file…',
  uploading: 'Uploading encrypted vault…',
  downloading: 'Downloading remote version…',
  merging: 'Merging remote changes…',
}

/** Sync configuration and status section for the Options page. */
export function SyncSection() {
  const syncGeneration = useStore((s) => s.syncGeneration)
  // Refetched after every sync result (bumped by applySyncResult) and after
  // Disconnect, so the status card never shows stale metadata.
  const { value: syncMetadata, refresh: refreshSyncMetadata } = useSettings<SyncMetadata | null>(
    'sync_metadata',
    null,
    syncGeneration,
  )
  const { port } = useMessaging()
  const isSyncing = useStore((s) => s.isSyncing)
  const syncProgress = useStore((s) => s.syncProgress)
  const status = useStore((s) => s.status)
  const vault = useStore((s) => s.vault)
  const syncError = useStore((s) => s.syncError)
  const setIsSyncing = useStore((s) => s.setIsSyncing)
  const setSyncProgress = useStore((s) => s.setSyncProgress)
  const setSyncError = useStore((s) => s.setSyncError)
  const addToast = useStore((s) => s.addToast)
  const keyRotatedError = syncError?.code === 'KEY_ROTATED'
  const liveBookmarkCount = vault ? vault.bookmarks.filter((b) => !b.deletedAt).length : 0

  const [testState, setTestState] = useState<'idle' | 'testing' | 'success' | 'failed'>('idle')
  const [testResult, setTestResult] = useState<SyncTestConnectionResult | null>(null)
  const [conflictStep, setConflictStep] = useState<ConflictStep>('idle')
  const [conflictInfo, setConflictInfo] = useState<{
    size?: number
    lastModifiedAt?: string
  } | null>(null)
  const [conflictChoice, setConflictChoice] = useState<ConflictResolution>('merge')

  const isUnlocked = status === 'unlocked'
  const isConnected = !!syncMetadata?.provider
  const isBusy = isSyncing || testState === 'testing' || conflictStep === 'probing'

  const handleTestConnection = useCallback(async () => {
    if (!port) return
    setTestState('testing')
    setTestResult(null)
    try {
      const granted = await requestSyncPermissions()
      if (!granted) {
        setTestResult({ success: false, fileExists: false, error: PERMISSION_DENIED_TEXT })
        setTestState('failed')
        return
      }
      const result = await rpcCall<SyncTestConnectionRequest, SyncTestConnectionResult>(
        port,
        MessageType.SYNC_TEST_CONNECTION,
        { provider: 'drive' },
        SYNC_RPC_TIMEOUT_MS,
      )
      setTestResult(result.success ? result : { ...result, error: syncErrorMessage(result.error) })
      setTestState(result.success ? 'success' : 'failed')
    } catch (err: unknown) {
      setTestResult({
        success: false,
        fileExists: false,
        error: isRpcTimeout(err)
          ? 'Google Drive did not answer in time. Try again.'
          : syncErrorMessage(rpcErrorCode(err) ?? undefined),
      })
      setTestState('failed')
    }
  }, [port])

  const runSync = useCallback(
    async (conflictResolution?: ConflictResolution) => {
      if (!port) return
      const granted = await requestSyncPermissions()
      if (!granted) {
        addToast(PERMISSION_DENIED_TEXT, 'error')
        return
      }
      setIsSyncing(true)
      setSyncError(null)
      setSyncProgress({ status: 'starting' })
      try {
        const result = await rpcCall<
          { provider?: 'drive'; conflictResolution?: ConflictResolution },
          SyncResult
        >(
          port,
          MessageType.SYNC_TRIGGER,
          {
            provider: 'drive',
            conflictResolution,
          },
          SYNC_RPC_TIMEOUT_MS,
        )
        // Shared with the app window: sets lastSyncAt / syncError and bumps
        // syncGeneration, which refetches sync_metadata here and in SyncButton.
        applySyncResult(result)
        if (result.success) {
          addToast('Sync complete', 'success')
        } else if (result.error !== 'KEY_ROTATED') {
          // KEY_ROTATED has its own panel below.
          addToast(syncErrorMessage(result.error), 'error')
        }
      } catch (err: unknown) {
        addToast(
          isRpcTimeout(err)
            ? 'Sync did not finish in time. Try again.'
            : syncErrorMessage(rpcErrorCode(err) ?? undefined),
          'error',
        )
      } finally {
        setIsSyncing(false)
        setSyncProgress(null)
      }
    },
    [port, setIsSyncing, setSyncProgress, setSyncError, addToast],
  )

  const handleSync = useCallback(async () => {
    if (!port) return

    // Request permissions synchronously inside the user click handler BEFORE
    // probing the remote (on Chrome/Edge, chrome.identity is undefined until
    // granted, so probing first would silently fail and skip the conflict check).
    const granted = await requestSyncPermissions()
    if (!granted) {
      addToast(PERMISSION_DENIED_TEXT, 'error')
      return
    }

    // On first sync (no saved metadata), probe the remote to check for a conflict
    if (!syncMetadata) {
      setConflictStep('probing')
      try {
        const probe = await rpcCall<SyncTestConnectionRequest, SyncTestConnectionResult>(
          port,
          MessageType.SYNC_TEST_CONNECTION,
          { provider: 'drive' },
          SYNC_RPC_TIMEOUT_MS,
        )
        if (probe.success && probe.fileExists) {
          setConflictInfo({ size: probe.size, lastModifiedAt: probe.lastModifiedAt })
          setConflictChoice('merge')
          setConflictStep('awaiting_choice')
          return // Wait for user to choose
        }
      } catch {
        // Probe failed — proceed with normal sync and let the engine handle it
      }
      setConflictStep('idle')
    }

    await runSync()
  }, [port, syncMetadata, runSync, addToast])

  const handleConflictContinue = useCallback(async () => {
    setConflictStep('idle')
    setConflictInfo(null)
    await runSync(conflictChoice)
  }, [runSync, conflictChoice])

  const handleDisconnect = useCallback(async () => {
    if (!port) return
    // The background owns sync_metadata (and any cached auth); clearing it
    // there keeps every page and the background in step.
    let ok: boolean
    try {
      const result = await rpcCall<null, SyncDisconnectResult>(
        port,
        MessageType.SYNC_DISCONNECT,
        null,
      )
      ok = result.success
    } catch {
      ok = false
    }
    await refreshSyncMetadata()
    if (!ok) {
      addToast('Sync could not be disconnected. Try again.', 'error')
      return
    }
    setTestState('idle')
    setTestResult(null)
    setSyncError(null)
    useStore.getState().bumpSyncGeneration()
    addToast('Google Drive sync disconnected', 'info')
  }, [port, refreshSyncMetadata, setSyncError, addToast])

  const handleCopyFileId = useCallback((fileId: string) => {
    navigator.clipboard.writeText(fileId).catch(() => undefined)
  }, [])

  const syncButtonLabel = isConnected ? 'Sync Now' : 'Connect & Sync'

  const progressLabel = syncProgress?.status
    ? (PROGRESS_LABELS[syncProgress.status] ?? syncProgress.status.replace(/_/g, ' '))
    : 'Syncing…'

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-medium text-gray-900">Cloud Sync</h3>
        <p className="mt-1 text-sm text-gray-500">
          Sync your encrypted vault to your private Google Drive App Data folder. The vault is
          always encrypted on your device before upload — your password never leaves your browser.
        </p>
      </div>

      {/* Status card */}
      <div className="rounded-md border border-gray-200 bg-gray-50 px-4 py-3 text-sm">
        {isConnected ? (
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-medium text-gray-800">
              <Cloud className="w-4 h-4 text-blue-500" />
              <span>Google Drive — Connected</span>
              {syncMetadata!.lastSyncAt && (
                <span className="font-normal text-gray-500">
                  · Last synced: {new Date(syncMetadata!.lastSyncAt).toLocaleString()}
                </span>
              )}
            </div>
            {syncMetadata!.remoteFileId && (
              <button
                onClick={() => handleCopyFileId(syncMetadata!.remoteFileId!)}
                title="Copy file ID"
                className="flex items-center gap-1.5 text-gray-400 text-xs font-mono hover:text-gray-600 transition-colors"
              >
                <Copy className="w-3 h-3 shrink-0" />
                <span className="truncate max-w-xs">{syncMetadata!.remoteFileId}</span>
              </button>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2 text-gray-600">
            <Cloud className="w-4 h-4 text-gray-400" />
            <span>
              Google Drive sync is not connected. Stored securely in your private Google Drive
              AppData folder.
            </span>
          </div>
        )}
      </div>

      {/* Test connection result */}
      {testState === 'success' && testResult?.success && (
        <div className="rounded-md bg-green-50 border border-green-200 px-4 py-3 text-sm text-green-800 space-y-1">
          <div className="flex items-center gap-2 font-medium">
            <CheckCircle className="w-4 h-4" />
            Connection verified ✓
          </div>
          <div className="text-green-700 text-xs space-y-0.5 pl-6">
            <p>
              {testResult.fileExists
                ? 'File found on remote'
                : 'File will be created on first sync'}
            </p>
            {testResult.size !== undefined && <p>Size: {Math.ceil(testResult.size / 1024)} KB</p>}
            {testResult.lastModifiedAt && (
              <p>Cloud last modified: {new Date(testResult.lastModifiedAt).toLocaleString()}</p>
            )}
            {testResult.fileExists && !isUnlocked && (
              <p className="pt-1 font-medium text-green-800">
                To load this cloud backup on this browser, open URL Vault and click &ldquo;Restore
                from cloud&rdquo;.
              </p>
            )}
          </div>
        </div>
      )}

      {keyRotatedError && (
        <div className="rounded-md bg-amber-50 border border-amber-300 px-4 py-3 text-sm text-amber-900 space-y-1">
          <p className="font-semibold">The cloud vault uses a different password</p>
          <p className="text-xs text-amber-800">{syncErrorMessage('KEY_ROTATED')}</p>
          <p className="text-xs text-amber-800">
            Your cloud vault has not been modified. If this local vault was created separately
            instead of restored, the password from the other device unlocks the cloud vault and the
            merge keeps the bookmarks from both.
          </p>
        </div>
      )}

      {testState === 'failed' && testResult && (
        <div className="rounded-md bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-800 space-y-1">
          <div className="flex items-center gap-2 font-medium">
            <XCircle className="w-4 h-4" />
            Connection failed
          </div>
          {testResult.error && <p className="text-xs pl-6">{testResult.error}</p>}
        </div>
      )}

      {/* Conflict probe indicator */}
      {conflictStep === 'probing' && (
        <div className="flex items-center gap-2 text-sm text-blue-600">
          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          <span>Checking remote vault…</span>
        </div>
      )}

      {/* Sync progress */}
      {isSyncing && (
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm text-blue-600">
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            <span>{progressLabel}</span>
          </div>
          <div className="w-full bg-gray-200 rounded-full h-1.5">
            <div
              className="bg-blue-500 h-1.5 rounded-full transition-all"
              style={{ width: `${syncProgress?.progress ?? 30}%` }}
            />
          </div>
        </div>
      )}

      {/* First-sync conflict dialog */}
      {conflictStep === 'awaiting_choice' && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-4 text-sm space-y-4">
          <div>
            <p className="font-semibold text-amber-900">Remote vault found</p>
            <p className="text-amber-800 mt-1">
              Your cloud storage already has a vault
              {conflictInfo?.lastModifiedAt &&
                ` (last modified: ${new Date(conflictInfo.lastModifiedAt).toLocaleString()}${conflictInfo.size !== undefined ? `, ${Math.ceil(conflictInfo.size / 1024)} KB` : ''})`}
              .
              {vault !== null &&
                ` Your local vault has ${liveBookmarkCount} bookmark${liveBookmarkCount !== 1 ? 's' : ''}.`}
            </p>
            {vault !== null && liveBookmarkCount === 0 && (
              <p className="text-xs text-amber-900 bg-amber-100/70 rounded-sm px-2.5 py-2 mt-2">
                Tip: Your local vault is empty. If you created it on a new browser and want to load
                your existing cloud backup without modifying it, lock URL Vault and click{' '}
                <strong>Restore from cloud instead</strong>.
              </p>
            )}
          </div>

          <div className="space-y-2">
            {(
              [
                {
                  value: 'merge' as ConflictResolution,
                  label: 'Merge both (recommended)',
                  description:
                    'Items from both vaults are combined. Most recently modified version wins.',
                },
                {
                  value: 'keep_local' as ConflictResolution,
                  label: 'Keep local, overwrite remote',
                  description:
                    'Your local bookmarks replace the cloud. Remote content is permanently lost.',
                },
                {
                  value: 'keep_remote' as ConflictResolution,
                  label: 'Keep remote, discard local',
                  description:
                    'Cloud bookmarks replace your local ones. Local-only content is permanently lost.',
                },
              ] as const
            ).map(({ value, label, description }) => (
              <label
                key={value}
                className={`flex items-start gap-3 p-3 rounded-md border cursor-pointer transition-colors ${
                  conflictChoice === value
                    ? 'border-indigo-500 bg-indigo-50'
                    : 'border-gray-200 bg-white hover:bg-gray-50'
                }`}
              >
                <input
                  type="radio"
                  name="conflict_resolution"
                  value={value}
                  checked={conflictChoice === value}
                  onChange={() => setConflictChoice(value)}
                  className="mt-0.5"
                />
                <div>
                  <p className="font-medium text-gray-800">{label}</p>
                  <p className="text-xs text-gray-500">{description}</p>
                </div>
              </label>
            ))}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-amber-200">
            <button
              onClick={() => {
                setConflictStep('idle')
                setConflictInfo(null)
              }}
              className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleConflictContinue}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 transition-colors"
            >
              Continue →
            </button>
          </div>
        </div>
      )}

      {/* Vault-locked notice */}
      {!isUnlocked && (
        <div className="rounded-md bg-yellow-50 border border-yellow-200 px-4 py-3 text-sm text-yellow-800">
          Unlock the vault to sync. Test Connection works while locked.
        </div>
      )}

      {/* Action buttons */}
      <div className="flex items-center gap-3 pt-2 border-t border-gray-100">
        <button
          onClick={handleTestConnection}
          disabled={isBusy}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border border-gray-300 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {testState === 'testing' ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <CheckCircle className="w-3.5 h-3.5" />
          )}
          Test Connection
        </button>

        <button
          onClick={handleSync}
          disabled={!isUnlocked || isBusy}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
          {syncButtonLabel}
        </button>

        {isConnected && (
          <button
            onClick={handleDisconnect}
            disabled={isBusy}
            className="inline-flex items-center px-4 py-2 rounded-md border border-gray-300 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            Disconnect
          </button>
        )}
      </div>
    </div>
  )
}
