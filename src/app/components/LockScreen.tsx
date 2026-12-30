import React, { useState, useEffect, useId, useRef } from 'react'
import { useStore } from '../store'
import {
  Lock,
  ShieldAlert,
  KeyRound,
  Loader2,
  Settings,
  Cloud,
  FileUp,
  CheckCircle,
} from 'lucide-react'
import {
  SyncRestoreFromCloudResult,
  SyncTestConnectionResult,
  VaultRestoreFileResult,
} from '../../core/messaging/protocol'
import { requestSyncPermissions } from '../../options/utils/syncPermissions'
import { passwordPolicyError } from '../utils/passwordPolicy'
import { errorText } from '../utils/rpcErrors'

/** User text for a cloud check/restore failure code; never the raw error. */
function cloudErrorText(code: string | undefined, fallback: string): string {
  if (code === 'TIMEOUT') return 'Google Drive did not answer in time. Try again.'
  return errorText(code, fallback)
}

interface LockScreenProps {
  onUnlock: (password: string) => Promise<boolean>
  onRestoreFromCloud: (provider: 'drive', password: string) => Promise<SyncRestoreFromCloudResult>
  onRestoreFromFile: (blob: string, password: string) => Promise<VaultRestoreFileResult>
  onTestCloudConnection?: (provider?: 'drive') => Promise<SyncTestConnectionResult>
}

type FirstRunMode = 'create' | 'restore' | 'restore-file'

export function LockScreen({
  onUnlock,
  onRestoreFromCloud,
  onRestoreFromFile,
  onTestCloudConnection,
}: LockScreenProps) {
  const isFirstRun = useStore((s) => s.isFirstRun)
  const unlockError = useStore((s) => s.unlockError)
  const status = useStore((s) => s.status)
  const setUnlockError = useStore((s) => s.setUnlockError)
  const ids = {
    restorePassword: useId(),
    fileLabel: useId(),
    filePassword: useId(),
    password: useId(),
    confirm: useId(),
  }
  const [firstRunMode, setFirstRunMode] = useState<FirstRunMode>('create')
  const [lockedRestoreMode, setLockedRestoreMode] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [failedAttempts, setFailedAttempts] = useState(0)
  const [cooldown, setCooldown] = useState(0)
  // Restore-from-cloud state
  const [restorePassword, setRestorePassword] = useState('')
  const [restoreLoading, setRestoreLoading] = useState(false)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const [cloudCheckLoading, setCloudCheckLoading] = useState(false)
  const [cloudCheckResult, setCloudCheckResult] = useState<SyncTestConnectionResult | null>(null)
  // Restore-from-file state
  const [restoreFileBlob, setRestoreFileBlob] = useState<string | null>(null)
  const [restoreFileName, setRestoreFileName] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const isCloudRestoreView =
    (isFirstRun && firstRunMode === 'restore') || (!isFirstRun && lockedRestoreMode)

  useEffect(() => {
    if (status === 'locked' && !cooldown) {
      inputRef.current?.focus()
    }
  }, [status, cooldown])

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    if (cooldown > 0) {
      timer = setInterval(() => {
        setCooldown((prev) => Math.max(0, prev - 1))
      }, 1000)
    }
    return () => {
      if (timer) clearInterval(timer)
    }
  }, [cooldown])

  // Reset restore error and check state when mode changes
  useEffect(() => {
    setRestoreError(null)
    setCloudCheckResult(null)
  }, [firstRunMode, lockedRestoreMode])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (status === 'loading' || cooldown > 0) return

    if (!password) {
      setUnlockError({ message: 'Password is required', kind: 'other' })
      return
    }

    if (isFirstRun) {
      const policyError = passwordPolicyError(password)
      if (policyError) {
        setUnlockError({ message: policyError, kind: 'other' })
        return
      }
      if (password !== confirmPassword) {
        setUnlockError({ message: 'Passwords do not match', kind: 'other' })
        return
      }
    }

    const success = await onUnlock(password)

    if (!success) {
      const nextAttempts = failedAttempts + 1
      setFailedAttempts(nextAttempts)
      // Exponential backoff: 2^(n-1) seconds, starting from 1s after 1st failure
      // 1st: 1s, 2nd: 2s, 3rd: 4s, 4th: 8s, 5th: 16s, 6th+: 30s
      const wait = nextAttempts >= 6 ? 30 : Math.pow(2, nextAttempts - 1)
      setCooldown(wait)
      setPassword('')
    } else {
      setFailedAttempts(0)
    }
  }

  const handleCheckCloudBackup = async () => {
    if (cloudCheckLoading || restoreLoading || !onTestCloudConnection) return
    setRestoreError(null)
    setCloudCheckResult(null)
    setCloudCheckLoading(true)
    try {
      const granted = await requestSyncPermissions()
      if (!granted) {
        setRestoreError(
          'Permission denied — Google Drive access is required to check for a cloud backup.',
        )
        return
      }
      const result = await onTestCloudConnection('drive')
      setCloudCheckResult(result)
      if (!result.success) {
        setRestoreError(cloudErrorText(result.error, 'Could not connect to Google Drive.'))
      }
    } finally {
      setCloudCheckLoading(false)
    }
  }

  const handleRestore = async (e: React.FormEvent) => {
    e.preventDefault()
    if (restoreLoading) return
    setRestoreError(null)
    setRestoreLoading(true)
    try {
      const granted = await requestSyncPermissions()
      if (!granted) {
        setRestoreError(
          'Permission denied — Google Drive access is required to restore from cloud.',
        )
        return
      }
      const result = await onRestoreFromCloud('drive', restorePassword)
      if (!result.success) {
        if (result.error === 'NO_REMOTE_VAULT') {
          setRestoreError('No vault found in Google Drive. Create a new vault instead.')
        } else if (result.error === 'PASSWORD_MISMATCH') {
          setRestoreError('Incorrect password for the Google Drive vault.')
        } else {
          setRestoreError(cloudErrorText(result.error, 'Restore failed. Try again.'))
        }
      }
      // On success, useSession sets status to 'unlocked' and the parent re-renders
    } finally {
      setRestoreLoading(false)
    }
  }

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setRestoreError(null)
    const file = e.target.files?.[0]
    if (!file) {
      setRestoreFileBlob(null)
      setRestoreFileName(null)
      return
    }
    setRestoreFileBlob(await file.text())
    setRestoreFileName(file.name)
  }

  const handleRestoreFile = async (e: React.FormEvent) => {
    e.preventDefault()
    if (restoreLoading || !restoreFileBlob) return
    setRestoreError(null)
    setRestoreLoading(true)
    try {
      const result = await onRestoreFromFile(restoreFileBlob, restorePassword)
      if (!result.success) {
        if (result.error === 'INVALID_FORMAT') {
          setRestoreError('This is not a valid vault backup file.')
        } else if (result.error === 'PASSWORD_MISMATCH') {
          setRestoreError('Incorrect password for this backup file.')
        } else if (result.error === 'TIMEOUT') {
          setRestoreError('The restore took too long. Try again.')
        } else {
          setRestoreError(errorText(result.error, 'Restore failed. Try again.'))
        }
      }
      // On success, useSession sets status to 'unlocked' and the parent re-renders
    } finally {
      setRestoreLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-4 sm:p-6 relative">
      <button
        onClick={() => chrome.runtime.openOptionsPage()}
        className="absolute top-3 right-3 p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-200 rounded-sm transition-colors"
        title="Settings"
      >
        <Settings className="w-4 h-4" />
      </button>
      <div className="w-full max-w-md bg-white rounded-2xl shadow-xl border border-gray-100 p-6 sm:p-8">
        {/* Header */}
        <div className="flex flex-col items-center mb-6">
          <div className="bg-blue-50 p-4 rounded-full mb-4">
            {isCloudRestoreView ? (
              <Cloud className="w-10 h-10 text-blue-600" />
            ) : !isFirstRun ? (
              <Lock className="w-10 h-10 text-blue-600" />
            ) : firstRunMode === 'restore-file' ? (
              <FileUp className="w-10 h-10 text-blue-600" />
            ) : (
              <KeyRound className="w-10 h-10 text-blue-600" />
            )}
          </div>
          <h1 className="text-2xl font-bold text-gray-900">
            {isCloudRestoreView
              ? 'Restore from Cloud'
              : !isFirstRun
                ? 'Vault Locked'
                : firstRunMode === 'restore-file'
                  ? 'Restore from File'
                  : 'Set Up Your Vault'}
          </h1>
          <p className="text-gray-500 text-center mt-2">
            {isCloudRestoreView
              ? 'Enter the password you used when you created your vault.'
              : !isFirstRun
                ? 'Enter your password to unlock your private bookmarks.'
                : firstRunMode === 'restore-file'
                  ? 'Select an exported vault backup and enter the password it was encrypted with.'
                  : 'Create a strong password to encrypt your private bookmarks.'}
          </p>
        </div>

        {/* Mode selector — first-run only */}
        {isFirstRun && (
          <div className="flex rounded-lg border border-gray-200 mb-6 overflow-hidden">
            <button
              type="button"
              onClick={() => setFirstRunMode('create')}
              className={`flex-1 py-2 text-sm font-medium transition-colors ${
                firstRunMode === 'create'
                  ? 'bg-blue-600 text-white'
                  : 'bg-white text-gray-600 hover:bg-gray-50'
              }`}
            >
              Create new vault
            </button>
            <button
              type="button"
              onClick={() => setFirstRunMode('restore')}
              className={`flex-1 py-2 text-sm font-medium transition-colors ${
                firstRunMode === 'restore'
                  ? 'bg-blue-600 text-white'
                  : 'bg-white text-gray-600 hover:bg-gray-50'
              }`}
            >
              Restore from cloud
            </button>
            <button
              type="button"
              onClick={() => setFirstRunMode('restore-file')}
              className={`flex-1 py-2 text-sm font-medium transition-colors ${
                firstRunMode === 'restore-file'
                  ? 'bg-blue-600 text-white'
                  : 'bg-white text-gray-600 hover:bg-gray-50'
              }`}
            >
              Restore from file
            </button>
          </div>
        )}

        {/* Restore from cloud form (first-run or from locked screen) */}
        {isCloudRestoreView ? (
          <form onSubmit={handleRestore} className="space-y-5">
            <div className="p-3 rounded-xl bg-blue-50/60 border border-blue-100 text-blue-900 text-sm space-y-2.5">
              <div className="flex items-center gap-2.5">
                <Cloud className="w-4 h-4 text-blue-600 shrink-0" />
                <span>Restoring from your private Google Drive App Data folder.</span>
              </div>
              {onTestCloudConnection && (
                <button
                  type="button"
                  onClick={handleCheckCloudBackup}
                  disabled={cloudCheckLoading || restoreLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-blue-200 text-blue-700 text-xs font-medium hover:bg-blue-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {cloudCheckLoading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Checking Google Drive…
                    </>
                  ) : (
                    'Check for backup first'
                  )}
                </button>
              )}
            </div>

            {!isFirstRun && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                Restoring replaces the local vault on this browser with your Google Drive backup.
                Your cloud backup is read-only during restore and will not be modified.
              </div>
            )}

            {cloudCheckResult?.success && cloudCheckResult.fileExists && (
              <div className="flex items-start gap-2 text-green-800 bg-green-50 p-3 rounded-xl text-xs border border-green-200">
                <CheckCircle className="w-4 h-4 text-green-600 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <p className="font-medium">Cloud backup found</p>
                  <p className="text-green-700">
                    {cloudCheckResult.size !== undefined &&
                      `${Math.ceil(cloudCheckResult.size / 1024)} KB`}
                    {cloudCheckResult.size !== undefined &&
                      cloudCheckResult.lastModifiedAt &&
                      ' · '}
                    {cloudCheckResult.lastModifiedAt &&
                      `Last modified ${new Date(cloudCheckResult.lastModifiedAt).toLocaleString()}`}
                  </p>
                </div>
              </div>
            )}

            {cloudCheckResult?.success && !cloudCheckResult.fileExists && (
              <div className="flex items-center gap-2 text-amber-800 bg-amber-50 p-3 rounded-xl text-xs border border-amber-200">
                <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
                <span>No vault backup found in this Google Drive account.</span>
              </div>
            )}

            <div>
              <label
                htmlFor={ids.restorePassword}
                className="block text-sm font-medium text-gray-700 mb-2"
              >
                Vault Password
              </label>
              <input
                id={ids.restorePassword}
                ref={inputRef}
                type="password"
                value={restorePassword}
                onChange={(e) => setRestorePassword(e.target.value)}
                disabled={restoreLoading}
                className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all outline-hidden disabled:bg-gray-50 disabled:text-gray-400"
                placeholder="••••••••"
                autoComplete="current-password"
              />
            </div>

            {restoreError && (
              <div
                role="alert"
                className="flex items-center gap-2 text-red-600 bg-red-50 p-4 rounded-xl text-sm border border-red-100"
              >
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{restoreError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={restoreLoading || !restorePassword}
              className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 rounded-xl transition-colors disabled:bg-blue-400 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {restoreLoading ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  Restoring…
                </>
              ) : (
                'Restore Vault'
              )}
            </button>

            {!isFirstRun && (
              <button
                type="button"
                onClick={() => setLockedRestoreMode(false)}
                disabled={restoreLoading}
                className="w-full text-center text-sm text-gray-500 hover:text-gray-700 transition-colors"
              >
                Back to unlock
              </button>
            )}
          </form>
        ) : isFirstRun && firstRunMode === 'restore-file' ? (
          /* Restore from file form */
          <form onSubmit={handleRestoreFile} className="space-y-5">
            <div>
              <span id={ids.fileLabel} className="block text-sm font-medium text-gray-700 mb-2">
                Backup file
              </span>
              <label
                className={`flex items-center gap-3 px-4 py-3 rounded-xl border cursor-pointer transition-colors ${
                  restoreFileName
                    ? 'border-blue-500 bg-blue-50 text-blue-700'
                    : 'border-gray-200 bg-white text-gray-500 hover:bg-gray-50'
                }`}
              >
                <input
                  type="file"
                  accept=".json,.txt,application/json,text/plain"
                  onChange={handleFileSelected}
                  disabled={restoreLoading}
                  className="sr-only"
                  aria-label="Vault backup file"
                />
                <FileUp className="w-4 h-4 shrink-0" />
                <span className="text-sm truncate">
                  {restoreFileName ?? 'Choose a vault backup file…'}
                </span>
              </label>
            </div>

            <div>
              <label
                htmlFor={ids.filePassword}
                className="block text-sm font-medium text-gray-700 mb-2"
              >
                Password
              </label>
              <input
                id={ids.filePassword}
                ref={inputRef}
                type="password"
                value={restorePassword}
                onChange={(e) => setRestorePassword(e.target.value)}
                disabled={restoreLoading}
                className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all outline-hidden disabled:bg-gray-50 disabled:text-gray-400"
                placeholder="••••••••"
                autoComplete="current-password"
              />
            </div>

            {restoreError && (
              <div
                role="alert"
                className="flex items-center gap-2 text-red-600 bg-red-50 p-4 rounded-xl text-sm border border-red-100"
              >
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{restoreError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={restoreLoading || !restorePassword || !restoreFileBlob}
              className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 rounded-xl transition-colors disabled:bg-blue-400 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {restoreLoading ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  Restoring…
                </>
              ) : (
                'Restore Vault'
              )}
            </button>
          </form>
        ) : (
          /* Create / unlock form */
          <form onSubmit={handleSubmit} className="space-y-6">
            <div>
              <label
                htmlFor={ids.password}
                className="block text-sm font-medium text-gray-700 mb-2"
              >
                Password
              </label>
              <input
                id={ids.password}
                ref={inputRef}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={status === 'loading' || cooldown > 0}
                className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all outline-hidden disabled:bg-gray-50 disabled:text-gray-400"
                placeholder="••••••••"
                autoComplete={isFirstRun ? 'new-password' : 'current-password'}
              />
            </div>

            {isFirstRun && (
              <div>
                <label
                  htmlFor={ids.confirm}
                  className="block text-sm font-medium text-gray-700 mb-2"
                >
                  Confirm Password
                </label>
                <input
                  id={ids.confirm}
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  disabled={status === 'loading' || cooldown > 0}
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all outline-hidden disabled:bg-gray-50 disabled:text-gray-400"
                  placeholder="••••••••"
                  autoComplete="new-password"
                />
              </div>
            )}

            {unlockError && (
              <div
                role="alert"
                className="flex flex-col gap-3 text-red-600 bg-red-50 p-4 rounded-xl text-sm border border-red-100"
              >
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="font-medium">{unlockError.message}</span>
                </div>
                {unlockError.kind === 'corrupt' && (
                  <div className="flex flex-col gap-2 pt-2 border-t border-red-200">
                    <p className="text-xs text-red-500">
                      Your vault data appears to be corrupted or in an invalid format.
                    </p>
                    <button
                      type="button"
                      onClick={() => chrome.runtime.openOptionsPage()}
                      className="text-left text-red-700 underline font-semibold hover:text-red-800"
                    >
                      Go to Options to Reset Vault
                    </button>
                  </div>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={status === 'loading' || cooldown > 0 || !password}
              className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 rounded-xl transition-colors disabled:bg-blue-400 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {status === 'loading' ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  {isFirstRun ? 'Creating Vault...' : 'Unlocking...'}
                </>
              ) : cooldown > 0 ? (
                `Try again in ${cooldown}s`
              ) : isFirstRun ? (
                'Create Vault'
              ) : (
                'Unlock Vault'
              )}
            </button>
          </form>
        )}

        {!isFirstRun && !lockedRestoreMode && (
          <div className="mt-6 text-center">
            <button
              type="button"
              onClick={() => setLockedRestoreMode(true)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-600 hover:text-blue-700 transition-colors"
            >
              <Cloud className="w-4 h-4" />
              Restore from cloud instead
            </button>
            <p className="mt-2 text-xs text-gray-400">
              Forgot your password? You'll need to reset the vault from the options page.
            </p>
          </div>
        )}
      </div>

      <div className="mt-8 text-gray-400 text-xs flex items-center gap-1">
        <ShieldAlert className="w-3 h-3" />
        All data is encrypted locally using AES-256-GCM.
      </div>
    </div>
  )
}
