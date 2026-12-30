import React, { useState, useMemo, useId } from 'react'
import {
  Plus,
  FolderPlus,
  Lock,
  Search,
  X,
  Settings,
  Folder as FolderIcon,
  ExternalLink,
  FolderInput,
  Trash2,
  Loader2,
  ChevronLeft,
  Dices,
} from 'lucide-react'
import { useStore } from '../store'
import { useSession } from '../hooks/useSession'
import { useBookmarks } from '../hooks/useBookmarks'
import { useFolders } from '../hooks/useFolders'
import { useSearch } from '../hooks/useSearch'
import { useBulkActions } from '../hooks/useBulkActions'
import { useTreeData } from '../hooks/useTreeData'
import { FolderForm } from './FolderForm'
import { SyncButton } from './SyncButton'
import { FolderPickerModal } from './FolderPickerModal'
import { ConfirmDialog } from './ConfirmDialog'
import { getActiveTabInfo } from '../utils/tab'
import { suggestNewFolderName } from '../utils/folderName'
import { resolveBookmarksToOpen } from '../utils/selectionUtils'

export function TopBar() {
  const rows = useTreeData()
  const vault = useStore((s) => s.vault)
  const addToast = useStore((s) => s.addToast)
  const activeFolderId = useStore((s) => s.activeFolderId)
  const setActiveFolderId = useStore((s) => s.setActiveFolderId)
  const organizeSelectedIds = useStore((s) => s.organizeSelectedIds)
  const clearOrganizeSelection = useStore((s) => s.clearOrganizeSelection)
  const selectAllOrganize = useStore((s) => s.selectAllOrganize)
  const lastOpenedBookmarkId = useStore((s) => s.lastOpenedBookmarkId)
  const { lock } = useSession()
  const { createBookmark, openSelectedBookmarks, openRandomBookmarks } = useBookmarks()
  const { createFolder } = useFolders()
  const { bulkMove, bulkDelete } = useBulkActions()
  const { localQuery, setLocalQuery, clearSearch } = useSearch()
  const searchInputId = useId()

  const [isAddingFolder, setIsAddingFolder] = useState(false)
  const [folderNameSuggestion, setFolderNameSuggestion] = useState('new')

  // Selection Action Modal states
  const [showMovePicker, setShowMovePicker] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [isBusy, setIsBusy] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)

  const selectedCount = organizeSelectedIds.size
  const isSelectionActive = selectedCount > 0

  const activeFolder =
    activeFolderId != null ? (vault?.folders.find((f) => f.id === activeFolderId) ?? null) : null
  const targetParentId = activeFolderId ?? vault?.rootFolderId

  const handleAddBookmark = async () => {
    if (!vault || !targetParentId) return
    const tabInfo = await getActiveTabInfo()
    if (!tabInfo) {
      addToast('Current tab cannot be bookmarked', 'error')
      return
    }
    await createBookmark(targetParentId, { url: tabInfo.url, title: tabInfo.title })
  }

  const handleOpenAddFolder = () => {
    if (vault && targetParentId) {
      setFolderNameSuggestion(suggestNewFolderName(vault, targetParentId))
    }
    setIsAddingFolder(true)
  }

  const handleAddFolder = async (name: string) => {
    if (vault && targetParentId) {
      await createFolder(targetParentId, name)
      setIsAddingFolder(false)
    }
  }

  // --- Multi-selection calculations and actions ---
  const selectedFolderIds = useMemo(() => {
    if (!vault) return [] as string[]
    const folderIdSet = new Set(vault.folders.filter((f) => !f.deletedAt).map((f) => f.id))
    return [...organizeSelectedIds].filter((id) => folderIdSet.has(id))
  }, [organizeSelectedIds, vault])

  const bookmarksToOpen = useMemo(() => {
    return resolveBookmarksToOpen(organizeSelectedIds, vault, rows, lastOpenedBookmarkId)
  }, [organizeSelectedIds, vault, rows, lastOpenedBookmarkId])

  const handleOpenSelected = async () => {
    await openSelectedBookmarks(organizeSelectedIds, { allRows: rows, excludeOpenedBookmark: true })
  }

  const handleBulkMove = async (targetFolderId: string) => {
    setShowMovePicker(false)
    setIsBusy(true)
    try {
      await bulkMove(organizeSelectedIds, targetFolderId, (done, total) =>
        setProgress(`Moving ${done} of ${total}…`),
      )
    } finally {
      setIsBusy(false)
      setProgress(null)
    }
  }

  const handleBulkDelete = async () => {
    setShowDeleteConfirm(false)
    setIsBusy(true)
    try {
      await bulkDelete(organizeSelectedIds, (done, total) =>
        setProgress(`Deleting ${done} of ${total}…`),
      )
    } finally {
      setIsBusy(false)
      setProgress(null)
    }
  }

  const allRowIds = rows.map((r) => r.id)
  const allSelected = allRowIds.length > 0 && allRowIds.every((id) => organizeSelectedIds.has(id))

  // Contextual Selection Header — active when 1+ items are selected
  if (isSelectionActive) {
    return (
      <header className="h-12 border-b bg-blue-50/80 border-blue-100 flex items-center justify-between px-2 sm:px-3 shrink-0">
        <div className="flex items-center space-x-2">
          <button
            onClick={() => clearOrganizeSelection()}
            disabled={isBusy}
            className="flex items-center gap-1 px-2 py-1.5 bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 rounded-sm text-xs font-medium transition-colors"
            title="Clear selection (Esc)"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            Done
          </button>

          <span className="text-xs text-blue-900 font-semibold select-none whitespace-nowrap">
            {isBusy ? (progress ?? '…') : `${selectedCount} selected`}
          </span>

          <span className="text-gray-300 text-xs select-none">|</span>

          <button
            onClick={() => (allSelected ? clearOrganizeSelection() : selectAllOrganize(allRowIds))}
            disabled={isBusy}
            className="text-xs text-blue-700 hover:text-blue-900 font-medium disabled:opacity-40 transition-colors whitespace-nowrap"
          >
            {allSelected ? 'Deselect all' : 'Select all'}
          </button>

          {isBusy && <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" />}
        </div>

        <div className="flex items-center space-x-1.5">
          {bookmarksToOpen.length > 0 && (
            <button
              onClick={handleOpenSelected}
              disabled={isBusy}
              className="flex items-center space-x-1 px-2 sm:px-2.5 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white rounded-sm text-xs font-medium transition-colors shadow-xs"
              title="Open selected URLs with configured delay"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>
                Open {bookmarksToOpen.length} tab{bookmarksToOpen.length !== 1 ? 's' : ''}
              </span>
            </button>
          )}

          <button
            onClick={() => setShowMovePicker(true)}
            disabled={isBusy}
            className="flex items-center gap-1 px-2 sm:px-2.5 py-1.5 bg-white border border-gray-200 hover:bg-gray-50 disabled:opacity-40 text-gray-700 rounded-sm text-xs font-medium transition-colors"
            title="Move selected items to a folder"
          >
            <FolderInput className="w-3.5 h-3.5 text-gray-500" />
            <span className="hidden sm:inline">Move</span>
          </button>

          <button
            onClick={() => setShowDeleteConfirm(true)}
            disabled={isBusy}
            className="flex items-center gap-1 px-2 sm:px-2.5 py-1.5 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-40 text-red-600 rounded-sm text-xs font-medium transition-colors"
            title="Delete selected items"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Delete</span>
          </button>
        </div>

        {vault && (
          <FolderPickerModal
            isOpen={showMovePicker}
            vault={vault}
            selectedFolderIds={selectedFolderIds}
            onSelect={handleBulkMove}
            onCancel={() => setShowMovePicker(false)}
          />
        )}

        <ConfirmDialog
          isOpen={showDeleteConfirm}
          title={`Delete ${selectedCount} item${selectedCount !== 1 ? 's' : ''}?`}
          message={`This will permanently delete ${selectedCount} item${selectedCount !== 1 ? 's' : ''} and cannot be undone. Folders will be deleted with all their contents.`}
          confirmLabel="Delete"
          isDestructive
          onConfirm={handleBulkDelete}
          onCancel={() => setShowDeleteConfirm(false)}
        />
      </header>
    )
  }

  // Normal Header
  return (
    <header className="h-12 border-b bg-gray-50 flex items-center justify-between px-2 sm:px-3 shrink-0">
      <div className="flex items-center gap-1">
        <h1 className="text-blue-600 font-bold text-lg mr-2 sm:mr-4 select-none">Vault</h1>

        <button
          onClick={handleAddBookmark}
          className="flex items-center gap-1 px-1.5 sm:px-2 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-sm text-xs font-medium transition-colors"
          title="Add Bookmark"
        >
          <Plus className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Bookmark</span>
        </button>

        <button
          onClick={handleOpenAddFolder}
          className="flex items-center gap-1 px-1.5 sm:px-2 py-1.5 bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 rounded-sm text-xs font-medium transition-colors"
          title="Add Folder"
        >
          <FolderPlus className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Folder</span>
        </button>

        <div
          className="flex items-center gap-1 px-2 py-1 bg-blue-50 border border-blue-200 rounded-sm text-xs text-blue-700 max-w-[130px]"
          title={activeFolder ? `Adding to: ${activeFolder.name}` : 'Adding to: Root'}
        >
          <FolderIcon className="w-3 h-3 shrink-0" />
          <span className="truncate">{activeFolder ? activeFolder.name : 'Root'}</span>
          {activeFolderId !== null && (
            <button
              onClick={() => setActiveFolderId(null)}
              className="shrink-0 text-blue-400 hover:text-blue-700 transition-colors"
              title="Clear active folder (add to root)"
              aria-label="Clear active folder"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 max-w-sm mx-4">
        <div className="relative group">
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
            <Search
              className="h-4 w-4 text-gray-400 group-focus-within:text-blue-500 transition-colors"
              aria-hidden="true"
            />
          </div>
          <label htmlFor={searchInputId} className="sr-only">
            Search bookmarks
          </label>
          <input
            id={searchInputId}
            type="search"
            className="block w-full pl-9 pr-8 py-1.5 bg-white border border-gray-200 rounded-sm text-sm placeholder-gray-400 focus:outline-hidden focus:ring-1 focus:ring-blue-500 focus:border-blue-500 transition-all"
            placeholder="Search bookmarks..."
            value={localQuery}
            onChange={(e) => setLocalQuery(e.target.value)}
          />
          {localQuery && (
            <button
              type="button"
              className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-gray-400 hover:text-gray-600"
              onClick={clearSearch}
              aria-label="Clear search"
              title="Clear search"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center space-x-1">
        <button
          onClick={() => openRandomBookmarks(activeFolderId, 10)}
          className="p-1.5 text-gray-500 hover:text-gray-800 hover:bg-white rounded-sm transition-colors"
          title={
            activeFolder ? `Open 10 random URLs from ${activeFolder.name}` : 'Open 10 random URLs'
          }
          aria-label="Open 10 random URLs"
        >
          <Dices className="w-4 h-4" />
        </button>
        <SyncButton />
        <button
          onClick={() => chrome.runtime.openOptionsPage()}
          className="p-1.5 text-gray-500 hover:text-gray-800 hover:bg-white rounded-sm transition-colors"
          title="Settings"
        >
          <Settings className="w-4 h-4" />
        </button>
        <button
          onClick={() => lock()}
          className="p-1.5 text-gray-500 hover:text-red-600 hover:bg-white rounded-sm transition-colors"
          title="Lock Vault"
        >
          <Lock className="w-4 h-4" />
        </button>
      </div>

      <FolderForm
        isOpen={isAddingFolder}
        initialName={folderNameSuggestion}
        title="New Folder"
        onSave={handleAddFolder}
        onCancel={() => setIsAddingFolder(false)}
      />
    </header>
  )
}
