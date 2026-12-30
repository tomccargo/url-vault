import React from 'react'
import { useStore } from '../store'
import { ShieldCheck, Clock, AlertCircle, Loader2 } from 'lucide-react'
import { syncErrorShortLabel } from '../utils/syncErrors'

export function StatusFooter() {
  const vault = useStore((s) => s.vault)
  const lastSyncAt = useStore((s) => s.lastSyncAt)
  const syncError = useStore((s) => s.syncError)
  const isSyncing = useStore((s) => s.isSyncing)
  const syncProgress = useStore((s) => s.syncProgress)

  const bookmarkCount = vault?.bookmarks.filter((b) => !b.deletedAt).length || 0
  const folderCount = vault?.folders.filter((f) => !f.deletedAt).length || 0

  return (
    <footer className="h-8 border-t bg-gray-50 flex items-center justify-between px-3 shrink-0 text-[10px] text-gray-500 uppercase tracking-wider font-semibold">
      <div className="flex items-center gap-3">
        <div className="flex items-center space-x-1">
          <ShieldCheck className="w-3 h-3 text-green-500" aria-hidden="true" />
          <span>Encrypted</span>
        </div>
        <div className="hidden sm:block">
          {bookmarkCount} {bookmarkCount === 1 ? 'Bookmark' : 'Bookmarks'} in {folderCount}{' '}
          {folderCount === 1 ? 'Folder' : 'Folders'}
        </div>
      </div>

      <div className="flex items-center space-x-1">
        {isSyncing ? (
          <div className="flex items-center space-x-1 text-blue-500">
            <Loader2 className="w-3 h-3 animate-spin shrink-0" aria-hidden="true" />
            <span className="truncate">
              {syncProgress?.status ? `Sync: ${syncProgress.status}` : 'Syncing...'}
            </span>
          </div>
        ) : syncError ? (
          <div
            className="flex items-center space-x-1 text-red-500 max-w-[180px] sm:max-w-xs truncate"
            title={syncError.message}
          >
            <AlertCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{syncErrorShortLabel(syncError.code)}</span>
          </div>
        ) : (
          <>
            <Clock className="w-3 h-3" aria-hidden="true" />
            <span>Sync: {lastSyncAt ? new Date(lastSyncAt).toLocaleTimeString() : 'Never'}</span>
          </>
        )}
      </div>
    </footer>
  )
}
