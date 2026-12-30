import React, { useState } from 'react'
import { useMessaging } from '../../app/hooks/useMessaging'
import { useStore } from '../../app/store'
import {
  MessageType,
  SessionChangePasswordRequest,
  SessionChangePasswordResult,
} from '../../core/messaging/protocol'
import { rpcCall, SYNC_RPC_TIMEOUT_MS } from '../../core/messaging/rpc'
import { passwordPolicyError } from '../../app/utils/passwordPolicy'
import { errorText, isRpcTimeout, rpcErrorCode, rpcErrorDetail } from '../../app/utils/rpcErrors'
import { syncErrorMessage } from '../../app/utils/syncErrors'

/**
 * User text for a failed password change. In every case the password was
 * not changed: the background verifies the old password and runs the
 * pre-sync before it modifies anything.
 */
function changePasswordErrorText(code: string | null, presyncCode: string): string {
  switch (code) {
    case 'PASSWORD_MISMATCH':
      return 'Incorrect old password. The password was not changed.'
    case 'PRESYNC_FAILED':
      return (
        'Could not sync with the cloud before changing the password, so the password was not changed. ' +
        `${syncErrorMessage(presyncCode || null)} Resolve the sync issue or disconnect sync, then try again.`
      )
    default:
      return errorText(code, 'The password could not be changed. Try again.')
  }
}

export function ChangePasswordSection() {
  const { port } = useMessaging()
  const status = useStore((state) => state.status)
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const [syncWarning, setSyncWarning] = useState<string | null>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!port) return

    if (newPassword !== confirmPassword) {
      setError('New passwords do not match')
      return
    }

    const policyError = passwordPolicyError(newPassword)
    if (policyError) {
      setError(policyError)
      return
    }

    setLoading(true)
    setError(null)
    setSuccess(false)
    setSyncWarning(null)

    try {
      const result = await rpcCall<SessionChangePasswordRequest, SessionChangePasswordResult>(
        port,
        MessageType.SESSION_CHANGE_PASSWORD,
        { oldPassword, newPassword },
        // Re-keying runs the KDF and, with sync set up, a merge sync before and
        // an upload after: allow as long as a sync.
        SYNC_RPC_TIMEOUT_MS,
      )

      if (result.success) {
        setSuccess(true)
        setSyncWarning(result.syncWarning ?? null)
        setOldPassword('')
        setNewPassword('')
        setConfirmPassword('')
      } else {
        setError(changePasswordErrorText(result.error ?? null, ''))
      }
    } catch (err) {
      setError(
        isRpcTimeout(err)
          ? 'The password change did not finish in time. Unlock again with the old password to check whether it was applied.'
          : changePasswordErrorText(rpcErrorCode(err), rpcErrorDetail(err, 'PRESYNC_FAILED')),
      )
    } finally {
      setLoading(false)
    }
  }

  if (status === 'locked') {
    return (
      <div className="bg-yellow-50 border-l-4 border-yellow-400 p-4">
        <div className="flex">
          <div className="ml-3">
            <p className="text-sm text-yellow-700">
              You must unlock the vault before you can change your password.
            </p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-medium text-gray-900">Change Password</h3>
        <p className="mt-1 text-sm text-gray-500">
          Re-encrypts your entire vault with a new master password.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4 max-w-md">
        <div>
          <label htmlFor="old_password" className="block text-sm font-medium text-gray-700">
            Old Password
          </label>
          <input
            type="password"
            id="old_password"
            required
            value={oldPassword}
            onChange={(e) => setOldPassword(e.target.value)}
            className="mt-1 block w-full border border-gray-300 rounded-md shadow-xs py-2 px-3 focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
          />
        </div>

        <div>
          <label htmlFor="new_password" className="block text-sm font-medium text-gray-700">
            New Password
          </label>
          <input
            type="password"
            id="new_password"
            required
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="mt-1 block w-full border border-gray-300 rounded-md shadow-xs py-2 px-3 focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
          />
        </div>

        <div>
          <label htmlFor="confirm_password" className="block text-sm font-medium text-gray-700">
            Confirm New Password
          </label>
          <input
            type="password"
            id="confirm_password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="mt-1 block w-full border border-gray-300 rounded-md shadow-xs py-2 px-3 focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
          />
        </div>

        {error && (
          <div role="alert" className="text-sm text-red-600">
            {error}
          </div>
        )}

        {loading && (
          <div role="status" className="text-sm text-gray-600">
            Re-encrypting the vault. With sync set up this includes a sync before and after, and can
            take up to a minute.
          </div>
        )}

        {success && !syncWarning && (
          <div className="rounded-md bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700">
            Password changed. Remote vault updated successfully.
          </div>
        )}

        {success && syncWarning && (
          <div className="rounded-md bg-orange-50 border border-orange-200 px-4 py-3 text-sm text-orange-800 space-y-1">
            <p className="font-medium">Password changed.</p>
            <p>{syncWarning}</p>
          </div>
        )}

        <div>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex justify-center py-2 px-4 border border-transparent shadow-xs text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50"
          >
            {loading ? 'Changing...' : 'Update Password'}
          </button>
        </div>
      </form>
    </div>
  )
}
