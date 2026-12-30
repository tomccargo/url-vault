import React, { useEffect, useId, useRef, useState } from 'react'
import { useStore } from '../store'
import { useMessaging } from '../hooks/useMessaging'
import { rpcCall, SYNC_RPC_TIMEOUT_MS } from '../../core/messaging/rpc'
import {
  MessageType,
  SyncRecoverKeyRequest,
  SyncRecoverKeyResult,
} from '../../core/messaging/protocol'
import { KeyRound, Loader2, AlertCircle } from 'lucide-react'
import { Modal } from './Modal'
import { syncErrorMessage } from '../utils/syncErrors'
import { isRpcTimeout, rpcErrorCode } from '../utils/rpcErrors'

/**
 * Shown when a sync fails with `KEY_ROTATED` (the password was changed on
 * another device). Re-keys this vault with the new password and merges it with
 * the cloud vault (`SYNC_RECOVER_KEY`). Closing it keeps the footer's sync
 * error; the next failed sync opens it again.
 */
export function KeyRecoveryModal() {
  const syncError = useStore((s) => s.syncError)
  const setSyncError = useStore((s) => s.setSyncError)
  const addToast = useStore((s) => s.addToast)
  const { port } = useMessaging()

  const [dismissed, setDismissed] = useState(false)
  const [password, setPassword] = useState('')
  const [isPending, setIsPending] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const inputId = useId()
  const descId = useId()

  // A new KEY_ROTATED failure re-opens the dialog.
  useEffect(() => {
    setDismissed(false)
    setLocalError(null)
    setPassword('')
  }, [syncError])

  const isOpen = syncError?.code === 'KEY_ROTATED' && !dismissed

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!password.trim() || !port) return

    setIsPending(true)
    setLocalError(null)
    try {
      const result = await rpcCall<SyncRecoverKeyRequest, SyncRecoverKeyResult>(
        port,
        MessageType.SYNC_RECOVER_KEY,
        { password },
        SYNC_RPC_TIMEOUT_MS,
      )
      if (result.success) {
        addToast('Vault re-keyed and synced', 'success')
        setSyncError(null)
      } else if (result.error === 'PASSWORD_MISMATCH') {
        setLocalError('Incorrect password. Please try again.')
      } else {
        setLocalError(syncErrorMessage(result.error))
      }
    } catch (err: unknown) {
      setLocalError(
        isRpcTimeout(err)
          ? 'This took too long. Try again.'
          : syncErrorMessage(rpcErrorCode(err) ?? undefined),
      )
    } finally {
      setIsPending(false)
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => setDismissed(true)}
      preventClose={isPending}
      title="Password Changed"
      describedById={descId}
      initialFocusRef={inputRef}
      headerAddon={
        <div className="p-2 bg-yellow-50 rounded-full text-yellow-600" aria-hidden="true">
          <KeyRound className="w-5 h-5" />
        </div>
      }
    >
      <p id={descId} className="text-sm text-gray-600 mb-4">
        The password for this vault was changed on another device. Enter the new password to re-key
        this device and merge it with the cloud vault. Your local changes are kept.
      </p>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor={inputId}
            className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1"
          >
            New Password
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={isPending}
            placeholder="Enter new password"
            autoComplete="current-password"
            className="w-full px-3 py-2 text-sm border rounded-md focus:outline-hidden focus:ring-1 focus:ring-blue-500 disabled:opacity-50"
          />
        </div>

        {localError && (
          <div
            role="alert"
            className="flex items-center space-x-1.5 text-xs text-red-600 bg-red-50 p-2.5 rounded-sm border border-red-100"
          >
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{localError}</span>
          </div>
        )}

        <div className="flex justify-end space-x-3 pt-2">
          <button
            type="button"
            onClick={() => setDismissed(true)}
            disabled={isPending}
            className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-md transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isPending || !password.trim()}
            className="flex items-center space-x-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors disabled:opacity-50"
          >
            {isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            <span>Sync & Re-key</span>
          </button>
        </div>
      </form>
    </Modal>
  )
}
