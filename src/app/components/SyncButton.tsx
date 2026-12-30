import React, { useEffect } from 'react'
import { RefreshCw, Cloud } from 'lucide-react'
import { useSession } from '../hooks/useSession'
import { useStore } from '../store'
import { useSettings } from '../hooks/useSettings'
import { SyncMetadata } from '../../core/data/types'

export const SyncButton: React.FC = () => {
  const { triggerSync } = useSession()
  const isSyncing = useStore((s) => s.isSyncing)
  const syncProgress = useStore((s) => s.syncProgress)
  const lastSyncAt = useStore((s) => s.lastSyncAt)
  const syncGeneration = useStore((s) => s.syncGeneration)
  // Refetched after every sync, and when the window regains focus (sync may
  // have been connected or disconnected in the options page meanwhile).
  const { value: syncMetadata, refresh } = useSettings<SyncMetadata | null>(
    'sync_metadata',
    null,
    syncGeneration,
  )

  useEffect(() => {
    const onFocus = () => void refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  // No provider configured: open Options on the Sync tab.
  if (!syncMetadata?.provider) {
    const handleSetUpSync = () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html') + '#sync' })
    }

    return (
      <button
        type="button"
        onClick={handleSetUpSync}
        className="flex items-center gap-1.5 px-2 py-1 rounded-sm text-xs font-medium transition-colors hover:bg-gray-100 text-gray-600 active:bg-gray-200"
        title="Configure cloud sync"
      >
        <Cloud className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Set up Sync</span>
      </button>
    )
  }

  return (
    <button
      type="button"
      onClick={() => triggerSync()}
      disabled={isSyncing}
      className={`flex items-center gap-1.5 px-2 py-1 rounded-sm text-xs font-medium transition-colors ${
        isSyncing
          ? 'bg-blue-50 text-blue-500'
          : 'hover:bg-gray-100 text-gray-600 active:bg-gray-200'
      }`}
      title={lastSyncAt ? `Last synced: ${new Date(lastSyncAt).toLocaleString()}` : 'Not synced'}
    >
      {isSyncing ? (
        <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
      ) : (
        <Cloud className="w-3.5 h-3.5 text-blue-500" aria-hidden="true" />
      )}
      <span>{isSyncing ? syncProgress?.status || 'Syncing...' : 'Sync'}</span>
    </button>
  )
}
