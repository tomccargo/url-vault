import React, { useState } from 'react'
import { useMessaging } from '../../app/hooks/useMessaging'
import { MessageType } from '../../core/messaging/protocol'
import { rpcCall, HEAVY_RPC_TIMEOUT_MS } from '../../core/messaging/rpc'
import { isRpcTimeout } from '../../app/utils/rpcErrors'

export function ResetSection() {
  const { port } = useMessaging()
  const [confirmed, setConfirmed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleReset = async () => {
    if (!port || !confirmed) return

    if (
      !window.confirm(
        'Are you ABSOLUTELY sure? This will delete all your bookmarks and settings permanently.',
      )
    ) {
      return
    }

    setLoading(true)
    setError(null)
    try {
      // Deleting the database can take a while on a large vault.
      await rpcCall(port, MessageType.SESSION_RESET, null, HEAVY_RPC_TIMEOUT_MS)
      setSuccess(true)
      // The reset locks the session; the SESSION_LOCK broadcast clears the UI.
    } catch (err) {
      setError(
        isRpcTimeout(err)
          ? 'The reset did not finish in time. Reload this page to see whether the vault is gone.'
          : 'The reset failed. Try again.',
      )
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-medium text-red-600">Danger Zone</h3>
        <p className="mt-1 text-sm text-gray-500">
          Resetting the vault will permanently destroy all local data.
        </p>
      </div>

      <div className="bg-red-50 border-l-4 border-red-400 p-4">
        <div className="flex">
          <div className="ml-3">
            <h3 className="text-sm font-medium text-red-800">Warning</h3>
            <div className="mt-2 text-sm text-red-700">
              <p>
                This action cannot be undone. Your master password cannot be recovered. If you
                haven't synced your data to a cloud provider, all bookmarks will be lost forever.
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="space-y-4">
        <div className="flex items-start">
          <div className="flex items-center h-5">
            <input
              id="confirm_reset"
              name="confirm_reset"
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className="focus:ring-red-500 h-4 w-4 text-red-600 border-gray-300 rounded-sm"
            />
          </div>
          <div className="ml-3 text-sm">
            <label htmlFor="confirm_reset" className="font-medium text-gray-700">
              I understand that all my data will be permanently deleted.
            </label>
          </div>
        </div>

        <div>
          <button
            type="button"
            disabled={!confirmed || loading}
            onClick={handleReset}
            className="inline-flex justify-center py-2 px-4 border border-transparent shadow-xs text-sm font-medium rounded-md text-white bg-red-600 hover:bg-red-700 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-red-500 disabled:opacity-50"
          >
            {loading ? 'Resetting...' : 'Destroy All Local Data'}
          </button>
        </div>

        {error && (
          <p role="alert" className="text-sm text-red-600 font-medium">
            {error}
          </p>
        )}

        {success && (
          <p className="text-sm text-green-600 font-medium">
            Vault has been reset. You can now close this page or set up a new vault.
          </p>
        )}
      </div>
    </div>
  )
}
