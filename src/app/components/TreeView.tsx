import React, { useRef, useState, useCallback } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  DragDropContext,
  Droppable,
  Draggable,
  BeforeCapture,
  DragUpdate,
  DropResult,
} from '@hello-pangea/dnd'
import { Search } from 'lucide-react'
import { useTreeData } from '../hooks/useTreeData'
import type { TreeRow as TreeRowType } from '../hooks/useTreeData'
import { useStore } from '../store'
import { useFolders } from '../hooks/useFolders'
import { useBookmarks } from '../hooks/useBookmarks'
import { useBulkActions } from '../hooks/useBulkActions'
import { TreeRow } from './TreeRow'
import { treeRowDomId } from './rowShared'
import { BookmarkForm } from './BookmarkForm'
import { FolderForm } from './FolderForm'
import { ConfirmDialog } from './ConfirmDialog'
import { FolderPickerModal } from './FolderPickerModal'
import { ContextMenu, type ContextMenuTarget } from './ContextMenu'
import { isModalOpen } from './Modal'
import type { Bookmark, Folder } from '../../core/data/types'
import { useDragDrop } from '../hooks/useDragDrop'
import { getActiveTabInfo } from '../utils/tab'
import { suggestNewFolderName } from '../utils/folderName'
import { resolveBookmarksToOpen } from '../utils/selectionUtils'
import { resolveKeyboardMove } from '../utils/dropTarget'
import type { OpenGesture } from '../utils/openSettings'

/** How long a drag must hover over a collapsed folder before it springs open. */
const DRAG_EXPAND_DELAY_MS = 700

type PendingDelete =
  { kind: 'single'; id: string; type: 'bookmark' | 'folder' } | { kind: 'bulk'; ids: string[] }

export function TreeView() {
  const rows = useTreeData()
  const vault = useStore((s) => s.vault)
  const expandedFolderIds = useStore((s) => s.expandedFolderIds)
  const toggleFolderExpanded = useStore((s) => s.toggleFolderExpanded)
  const setFolderExpanded = useStore((s) => s.setFolderExpanded)
  const activeFolderId = useStore((s) => s.activeFolderId)
  const setActiveFolderId = useStore((s) => s.setActiveFolderId)
  const organizeSelectedIds = useStore((s) => s.organizeSelectedIds)
  const toggleOrganizeItem = useStore((s) => s.toggleOrganizeItem)
  const setSelectedItems = useStore((s) => s.setSelectedItems)
  const clearOrganizeSelection = useStore((s) => s.clearOrganizeSelection)
  const searchQuery = useStore((s) => s.searchQuery)
  const lastMutationId = useStore((s) => s.lastMutationId)
  const setLastMutationId = useStore((s) => s.setLastMutationId)
  const lastOpenedBookmarkId = useStore((s) => s.lastOpenedBookmarkId)
  const addToast = useStore((s) => s.addToast)

  const parentRef = useRef<HTMLDivElement>(null)
  const { onDragEnd } = useDragDrop()
  const selectionAnchorRef = useRef<string | null>(null)

  // Focus & Virtualizer States
  const [focusedIndex, setFocusedIndex] = useState<number>(0)
  const [isTreeFocused, setIsTreeFocused] = useState(false)

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 36, // h-9
    overscan: 10,
  })

  const focusRow = useCallback(
    (index: number) => {
      setFocusedIndex(index)
      const row = rows[index]
      if (row) selectionAnchorRef.current = row.id
    },
    [rows],
  )

  // Context Menu State
  const [contextMenuTarget, setContextMenuTarget] = useState<ContextMenuTarget | null>(null)
  const [showMovePicker, setShowMovePicker] = useState(false)
  const [itemsToMove, setItemsToMove] = useState<string[]>([])

  // Modal States
  const [editingBookmark, setEditingBookmark] = useState<Bookmark | null>(null)
  const [addingFolderTo, setAddingFolderTo] = useState<string | null>(null)
  const [renamingFolder, setRenamingFolder] = useState<Folder | null>(null)
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)

  // --- Drag & drop helpers ---
  const collapsedForDragRef = useRef<string | null>(null)
  const dragExpandTimerRef = useRef<number | null>(null)

  const clearDragExpandTimer = useCallback(() => {
    if (dragExpandTimerRef.current !== null) {
      window.clearTimeout(dragExpandTimerRef.current)
      dragExpandTimerRef.current = null
    }
  }, [])

  const handleBeforeCapture = useCallback(
    (before: BeforeCapture) => {
      const row = rows.find((r) => r.id === before.draggableId)
      if (row?.type === 'folder' && expandedFolderIds.has(row.id)) {
        toggleFolderExpanded(row.id)
        collapsedForDragRef.current = row.id
      }
    },
    [rows, expandedFolderIds, toggleFolderExpanded],
  )

  const handleDragUpdate = useCallback(
    (update: DragUpdate) => {
      clearDragExpandTimer()
      const combineId = update.combine?.draggableId
      if (!combineId) return
      const row = rows.find((r) => r.id === combineId)
      if (row?.type === 'folder' && !expandedFolderIds.has(combineId)) {
        dragExpandTimerRef.current = window.setTimeout(() => {
          dragExpandTimerRef.current = null
          toggleFolderExpanded(combineId)
        }, DRAG_EXPAND_DELAY_MS)
      }
    },
    [rows, expandedFolderIds, toggleFolderExpanded, clearDragExpandTimer],
  )

  const handleDragEnd = useCallback(
    async (result: DropResult) => {
      clearDragExpandTimer()
      const collapsed = collapsedForDragRef.current
      collapsedForDragRef.current = null
      await onDragEnd(result)
      if (collapsed) toggleFolderExpanded(collapsed)
    },
    [onDragEnd, toggleFolderExpanded, clearDragExpandTimer],
  )

  // Selection handlers
  const handleRangeSelect = useCallback(
    (id: string) => {
      const anchorId = selectionAnchorRef.current ?? rows[focusedIndex]?.id ?? id
      const anchorIdx = rows.findIndex((r) => r.id === anchorId)
      const clickIdx = rows.findIndex((r) => r.id === id)
      if (anchorIdx !== -1 && clickIdx !== -1) {
        const [from, to] = anchorIdx <= clickIdx ? [anchorIdx, clickIdx] : [clickIdx, anchorIdx]
        setSelectedItems(rows.slice(from, to + 1).map((r) => r.id))
      } else {
        setSelectedItems([id])
        selectionAnchorRef.current = id
      }
    },
    [rows, focusedIndex, setSelectedItems],
  )

  const handleToggleSelect = useCallback(
    (id: string) => {
      toggleOrganizeItem(id)
      selectionAnchorRef.current = id
    },
    [toggleOrganizeItem],
  )

  const isSearchActive = searchQuery.trim() !== ''

  const {
    createBookmark,
    updateBookmark,
    deleteBookmark,
    moveBookmark,
    openBookmark,
    openSelectedBookmarks,
  } = useBookmarks()
  const { createFolder, renameFolder, deleteFolder, moveFolder, openTabs } = useFolders()
  const { bulkMove, bulkDelete } = useBulkActions()

  const handleOpenAddBookmark = useCallback(
    async (folderId: string) => {
      const tabInfo = await getActiveTabInfo()
      if (!tabInfo) {
        addToast('Current tab cannot be bookmarked', 'error')
        return
      }
      setActiveFolderId(folderId)
      await createBookmark(folderId, { url: tabInfo.url, title: tabInfo.title })
    },
    [addToast, setActiveFolderId, createBookmark],
  )

  const handleOpenAddSubfolder = useCallback(
    (folderId: string) => {
      setActiveFolderId(folderId)
      setAddingFolderTo(folderId)
    },
    [setActiveFolderId],
  )

  const handleFolderToggle = useCallback(
    (folderId: string) => {
      toggleFolderExpanded(folderId)
      setActiveFolderId(folderId)
      selectionAnchorRef.current = folderId
    },
    [toggleFolderExpanded, setActiveFolderId],
  )

  const handleOpenBookmark = useCallback(
    (bookmark: Bookmark, gesture: OpenGesture) => void openBookmark(bookmark, { gesture }),
    [openBookmark],
  )
  const handleDeleteBookmark = useCallback(
    (id: string) => setPendingDelete({ kind: 'single', id, type: 'bookmark' }),
    [],
  )
  const handleDeleteFolder = useCallback(
    (id: string) => setPendingDelete({ kind: 'single', id, type: 'folder' }),
    [],
  )
  const handleOpenFolderTabs = useCallback((id: string) => void openTabs(id), [openTabs])

  React.useEffect(() => {
    if (focusedIndex >= rows.length) {
      setFocusedIndex(Math.max(0, rows.length - 1))
    }
  }, [rows.length, focusedIndex])

  React.useEffect(() => {
    if (lastMutationId) {
      const index = rows.findIndex((r) => r.id === lastMutationId)
      if (index !== -1) {
        focusRow(index)
        virtualizer.scrollToIndex(index, { align: 'center' })
        setLastMutationId(null)
      }
    }
  }, [lastMutationId, rows, virtualizer, setLastMutationId, focusRow])

  const handleContainerClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement
      if (target.closest('[role="treeitem"]') || target.closest('.fixed')) {
        return
      }
      setActiveFolderId(null)
      clearOrganizeSelection()
      setContextMenuTarget(null)
    },
    [setActiveFolderId, clearOrganizeSelection],
  )

  /** Opens the context menu for `row` at the given point. */
  const openContextMenu = useCallback(
    (row: TreeRowType, x: number, y: number) => {
      const isAlreadySelected = organizeSelectedIds.has(row.id)
      let activeSelection = organizeSelectedIds

      if (!isAlreadySelected) {
        setSelectedItems([row.id])
        selectionAnchorRef.current = row.id
        activeSelection = new Set([row.id])
      }

      const isMulti = activeSelection.size > 1
      const bookmarksToOpen = resolveBookmarksToOpen(
        activeSelection,
        vault,
        rows,
        isMulti ? lastOpenedBookmarkId : null,
      )

      setContextMenuTarget({
        x,
        y,
        row,
        isMultiSelect: isMulti,
        selectedCount: activeSelection.size,
        bookmarkCountToOpen: bookmarksToOpen.length,
      })
    },
    [organizeSelectedIds, setSelectedItems, vault, rows, lastOpenedBookmarkId],
  )

  const handleRowContextMenu = useCallback(
    (e: React.MouseEvent, row: TreeRowType) => openContextMenu(row, e.clientX, e.clientY),
    [openContextMenu],
  )

  const moveFocus = (index: number, extendSelection: boolean) => {
    if (rows.length === 0) return
    const next = Math.max(0, Math.min(index, rows.length - 1))
    if (extendSelection) {
      setFocusedIndex(next)
      const row = rows[next]
      if (row) handleRangeSelect(row.id)
    } else {
      focusRow(next)
    }
    virtualizer.scrollToIndex(next)
  }

  /** Moves `row` one position among its live siblings through the silent move hooks. */
  const moveFocusedRow = async (row: TreeRowType, direction: -1 | 1) => {
    if (!vault) return
    const target = resolveKeyboardMove(vault, row.parentId, row.id, direction)
    if (!target) return
    const move = row.type === 'folder' ? moveFolder : moveBookmark
    const outcome = await move(row.id, target.parentId, target.index)
    if (outcome.success) {
      // Keep keyboard focus on the moved row at its new position.
      setLastMutationId(row.id)
    } else {
      addToast('The item could not be moved.', 'error')
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Keys from inputs, row buttons, menus and dialogs are not tree navigation.
    if (e.target !== e.currentTarget || isModalOpen()) return

    const row = rows[focusedIndex]

    // Alt+ArrowUp / Alt+ArrowDown: reorder the focused row within its parent.
    // (Rows are not Tab stops, so @hello-pangea/dnd's keyboard drag cannot
    // start; moving into another folder goes through "Move to…".)
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      if (row && !isSearchActive) void moveFocusedRow(row, e.key === 'ArrowUp' ? -1 : 1)
      return
    }

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        moveFocus(focusedIndex + 1, e.shiftKey)
        return
      case 'ArrowUp':
        e.preventDefault()
        moveFocus(focusedIndex - 1, e.shiftKey)
        return
      case 'Home':
        e.preventDefault()
        moveFocus(0, e.shiftKey)
        return
      case 'End':
        e.preventDefault()
        moveFocus(rows.length - 1, e.shiftKey)
        return
      case 'ArrowRight':
        if (!row || row.type !== 'folder' || isSearchActive) return
        e.preventDefault()
        if (!row.isExpanded) {
          setFolderExpanded(row.id, true)
        } else if (rows[focusedIndex + 1]?.parentId === row.id) {
          moveFocus(focusedIndex + 1, false)
        }
        return
      case 'ArrowLeft': {
        if (!row || isSearchActive) return
        e.preventDefault()
        if (row.type === 'folder' && row.isExpanded) {
          setFolderExpanded(row.id, false)
        } else {
          const parentIndex = rows.findIndex((r) => r.id === row.parentId)
          if (parentIndex !== -1) moveFocus(parentIndex, false)
        }
        return
      }
      case 'ContextMenu':
      case 'F10':
        if (e.key === 'F10' && !e.shiftKey) return
        if (!row) return
        e.preventDefault()
        {
          const el = document.getElementById(treeRowDomId(row.id))
          const rect = el?.getBoundingClientRect()
          openContextMenu(row, (rect?.left ?? 0) + 24, (rect?.bottom ?? 0) - 4)
        }
        return
      case 'Escape':
        e.preventDefault()
        if (contextMenuTarget) {
          setContextMenuTarget(null)
        } else if (organizeSelectedIds.size > 0) {
          clearOrganizeSelection()
        } else {
          setActiveFolderId(null)
        }
        return
      case 'Enter':
      case ' ':
        if (organizeSelectedIds.size > 0) {
          e.preventDefault()
          void openSelectedBookmarks(organizeSelectedIds, {
            allRows: rows,
            excludeOpenedBookmark: true,
          })
          return
        }
        if (!row) return
        if (row.type === 'folder') {
          e.preventDefault()
          handleFolderToggle(row.id)
        } else if (e.key === 'Enter') {
          e.preventDefault()
          void openBookmark(row.data as Bookmark, {
            gesture: e.ctrlKey || e.metaKey ? 'ctrl' : 'plain',
          })
        }
        return
    }
  }

  const handleDeleteConfirm = async () => {
    const pending = pendingDelete
    setPendingDelete(null)
    if (!pending) return
    if (pending.kind === 'bulk') {
      await bulkDelete(pending.ids)
    } else if (pending.type === 'bookmark') {
      await deleteBookmark(pending.id)
    } else {
      await deleteFolder(pending.id)
    }
  }

  const handleMoveConfirm = async (targetFolderId: string) => {
    setShowMovePicker(false)
    const ids = itemsToMove
    setItemsToMove([])
    await bulkMove(ids, targetFolderId)
  }

  const deleteDialog = (() => {
    if (!pendingDelete) return { title: '', message: '' }
    if (pendingDelete.kind === 'bulk') {
      const n = pendingDelete.ids.length
      const items = `${n} item${n !== 1 ? 's' : ''}`
      return {
        title: `Delete ${items}?`,
        message: `This will delete ${items}. Folders are deleted with all their contents.`,
      }
    }
    return pendingDelete.type === 'bookmark'
      ? { title: 'Delete Bookmark?', message: 'Are you sure you want to delete this bookmark?' }
      : {
          title: 'Delete Folder?',
          message: 'Are you sure you want to delete this folder and all its contents?',
        }
  })()

  const renderRow = (
    row: TreeRowType,
    index: number,
    isDragging: boolean,
    isCombineTarget = false,
  ) => (
    <TreeRow
      row={row}
      isDragging={isDragging}
      isCombineTarget={isCombineTarget}
      isFocused={isTreeFocused && focusedIndex === index}
      isActive={row.id === activeFolderId}
      isSelected={organizeSelectedIds.has(row.id)}
      onToggle={handleFolderToggle}
      onOpenBookmark={handleOpenBookmark}
      onEditBookmark={setEditingBookmark}
      onDeleteBookmark={handleDeleteBookmark}
      onRenameFolder={setRenamingFolder}
      onDeleteFolder={handleDeleteFolder}
      onAddBookmark={handleOpenAddBookmark}
      onAddSubfolder={handleOpenAddSubfolder}
      onOpenFolderTabs={handleOpenFolderTabs}
      onRangeSelect={handleRangeSelect}
      onToggleSelect={handleToggleSelect}
      onContextMenu={handleRowContextMenu}
    />
  )

  const onRowClickCapture = (index: number) => (e: React.MouseEvent) => {
    if (!e.shiftKey) focusRow(index)
    // DnD sensors prevent native focus-on-mousedown; focus the tree explicitly.
    parentRef.current?.focus({ preventScroll: true })
  }

  const renderContent = () => {
    if (rows.length === 0) {
      if (isSearchActive) {
        return (
          <div className="flex flex-col items-center justify-center h-full text-gray-400 p-8 text-center">
            <Search className="w-12 h-12 mb-4 opacity-20" aria-hidden="true" />
            <p className="mb-1 font-medium text-gray-500">No results found</p>
            <p className="text-sm">Try searching for something else.</p>
          </div>
        )
      }
      return (
        <div className="flex flex-col items-center justify-center h-full text-gray-400 p-8 text-center">
          <p className="mb-2">No bookmarks yet.</p>
          <p className="text-sm">Click the + button to get started.</p>
        </div>
      )
    }

    if (isSearchActive) {
      return (
        <div
          role="presentation"
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: '100%',
            position: 'relative',
          }}
        >
          {virtualizer.getVirtualItems().map((virtualItem) => {
            const row = rows[virtualItem.index]
            if (!row) return null
            return (
              <div
                key={row.id}
                role="presentation"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: `${virtualItem.size}px`,
                  transform: `translateY(${virtualItem.start}px)`,
                }}
                onClickCapture={onRowClickCapture(virtualItem.index)}
              >
                {renderRow(row, virtualItem.index, false)}
              </div>
            )
          })}
        </div>
      )
    }

    return (
      <DragDropContext
        onBeforeCapture={handleBeforeCapture}
        onDragUpdate={handleDragUpdate}
        onDragEnd={handleDragEnd}
      >
        <Droppable
          droppableId="tree-droppable"
          mode="virtual"
          isCombineEnabled
          renderClone={(provided, snapshot, rubric) => {
            const row = rows[rubric.source.index]
            if (!row) return null
            return (
              <div
                ref={provided.innerRef}
                {...provided.draggableProps}
                {...provided.dragHandleProps}
                style={provided.draggableProps.style}
              >
                <TreeRow
                  row={row}
                  isDragging={snapshot.isDragging}
                  isFocused={isTreeFocused && focusedIndex === rubric.source.index}
                  onToggle={() => {}}
                  onEditBookmark={() => {}}
                  onDeleteBookmark={() => {}}
                  onRenameFolder={() => {}}
                  onDeleteFolder={() => {}}
                  onAddBookmark={() => {}}
                  onAddSubfolder={() => {}}
                />
              </div>
            )
          }}
        >
          {(provided) => (
            <div
              ref={provided.innerRef}
              role="presentation"
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {virtualizer.getVirtualItems().map((virtualItem) => {
                const row = rows[virtualItem.index]
                if (!row) return null
                return (
                  <Draggable draggableId={row.id} index={virtualItem.index} key={row.id}>
                    {(provided, snapshot) => (
                      <div
                        ref={provided.innerRef}
                        {...provided.draggableProps}
                        {...provided.dragHandleProps}
                        // The tree container owns keyboard focus (aria-activedescendant);
                        // rows are not separate tab stops.
                        tabIndex={-1}
                        role="presentation"
                        aria-describedby={undefined}
                        style={{
                          ...provided.draggableProps.style,
                          position: 'absolute',
                          top: `${virtualItem.start}px`,
                          left: 0,
                          width: '100%',
                          height: `${virtualItem.size}px`,
                        }}
                        onClickCapture={onRowClickCapture(virtualItem.index)}
                      >
                        {renderRow(
                          row,
                          virtualItem.index,
                          snapshot.isDragging,
                          Boolean(snapshot.combineTargetFor),
                        )}
                      </div>
                    )}
                  </Draggable>
                )
              })}
            </div>
          )}
        </Droppable>
      </DragDropContext>
    )
  }

  const focusedRow = rows[focusedIndex]

  return (
    <div className="flex flex-col" style={{ height: '100%' }}>
      {/* Scrollable tree */}
      <div
        ref={parentRef}
        className="flex-1 overflow-auto bg-white outline-hidden focus:ring-0"
        onKeyDown={handleKeyDown}
        onClick={handleContainerClick}
        onFocus={(e) => {
          // React focus events bubble through portals; count only real DOM descendants.
          if (e.currentTarget.contains(e.target as Node)) setIsTreeFocused(true)
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setIsTreeFocused(false)
          }
        }}
        tabIndex={0}
        role="tree"
        aria-label="Bookmarks"
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        aria-multiselectable="true"
        aria-activedescendant={
          isTreeFocused && focusedRow ? treeRowDomId(focusedRow.id) : undefined
        }
      >
        {renderContent()}

        {/* Right-click / keyboard context menu */}
        <ContextMenu
          target={contextMenuTarget}
          onClose={() => setContextMenuTarget(null)}
          returnFocusRef={parentRef}
          onOpenSelected={() => {
            void openSelectedBookmarks(organizeSelectedIds, {
              allRows: rows,
              excludeOpenedBookmark: true,
            })
          }}
          onMoveSelected={() => {
            setItemsToMove([...organizeSelectedIds])
            setShowMovePicker(true)
          }}
          onDeleteSelected={() => {
            const target = contextMenuTarget
            if (!target) return
            if (target.isMultiSelect) {
              setPendingDelete({ kind: 'bulk', ids: [...organizeSelectedIds] })
            } else {
              setPendingDelete({ kind: 'single', id: target.row.id, type: target.row.type })
            }
          }}
          onDeselectAll={() => clearOrganizeSelection()}
          onEditBookmark={(bookmark) => setEditingBookmark(bookmark)}
          onOpenSingleBookmark={(bookmark) => void openBookmark(bookmark, { gesture: 'newTab' })}
          onRenameFolder={(folder) => setRenamingFolder(folder)}
          onAddBookmarkToFolder={handleOpenAddBookmark}
          onAddSubfolderToFolder={handleOpenAddSubfolder}
          onOpenFolderTabs={handleOpenFolderTabs}
        />
      </div>

      {/* Modals render in a portal, outside the tree */}
      <BookmarkForm
        isOpen={!!editingBookmark}
        initialData={editingBookmark || undefined}
        title="Edit Bookmark"
        onSave={async (data) => {
          if (editingBookmark) {
            const outcome = await updateBookmark(editingBookmark.id, data)
            if (outcome.success) setEditingBookmark(null)
          }
        }}
        onCancel={() => setEditingBookmark(null)}
      />

      <FolderForm
        isOpen={!!renamingFolder}
        initialName={renamingFolder?.name}
        title="Rename Folder"
        onSave={async (name) => {
          if (renamingFolder) {
            await renameFolder(renamingFolder.id, name)
            setRenamingFolder(null)
          }
        }}
        onCancel={() => setRenamingFolder(null)}
      />

      <FolderForm
        isOpen={!!addingFolderTo}
        initialName={vault && addingFolderTo ? suggestNewFolderName(vault, addingFolderTo) : ''}
        title="New Subfolder"
        onSave={async (name) => {
          if (addingFolderTo) {
            await createFolder(addingFolderTo, name)
            setAddingFolderTo(null)
          }
        }}
        onCancel={() => setAddingFolderTo(null)}
      />

      <ConfirmDialog
        isOpen={!!pendingDelete}
        title={deleteDialog.title}
        message={deleteDialog.message}
        confirmLabel="Delete"
        isDestructive
        onConfirm={handleDeleteConfirm}
        onCancel={() => setPendingDelete(null)}
      />

      {vault && (
        <FolderPickerModal
          isOpen={showMovePicker}
          vault={vault}
          selectedFolderIds={itemsToMove.filter((id) =>
            vault.folders.some((f) => f.id === id && !f.deletedAt),
          )}
          onSelect={handleMoveConfirm}
          onCancel={() => {
            setShowMovePicker(false)
            setItemsToMove([])
          }}
        />
      )}
    </div>
  )
}
