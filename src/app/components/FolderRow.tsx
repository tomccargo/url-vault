import React, { memo } from 'react'
import {
  Folder as FolderIcon,
  FolderOpen,
  ChevronRight,
  Trash2,
  Edit2,
  Plus,
  FolderPlus,
  ExternalLink,
} from 'lucide-react'
import { Folder } from '../../core/data/types'
import { rowActionsClass, type RowAria } from './rowShared'

interface FolderRowProps {
  folder: Folder
  aria: RowAria
  depth: number
  isExpanded: boolean
  isDragging?: boolean
  /** Whether a dragged item hovers over this folder as a combine target —
   * dropping now would move the item inside. Painted as a strong highlight. */
  isCombineTarget?: boolean
  isFocused?: boolean
  /** Whether this folder is the active destination for new bookmarks from the TopBar. */
  isActive?: boolean
  /** Whether this item is currently selected in multi-selection. */
  isSelected?: boolean
  onToggle: (id: string) => void
  onRename: (folder: Folder) => void
  onDelete: (id: string) => void
  onAddBookmark: (parentId: string) => void
  onAddSubfolder: (parentId: string) => void
  /** Called when the user clicks "Open all tabs" for this folder. */
  onOpenTabs?: (folderId: string) => void
  /** Called when the user Shift+clicks this row to select a range. */
  onRangeSelect?: (id: string) => void
  /** Called when the user Ctrl/Cmd+clicks this row to toggle selection. */
  onToggleSelect?: (id: string) => void
  /** Called when the user right-clicks this row. */
  onContextMenu?: (e: React.MouseEvent) => void
}

export const FolderRow = memo(function FolderRow({
  folder,
  aria,
  depth,
  isExpanded,
  isDragging,
  isCombineTarget,
  isFocused,
  isActive,
  isSelected,
  onToggle,
  onRename,
  onDelete,
  onAddBookmark,
  onAddSubfolder,
  onOpenTabs,
  onRangeSelect,
  onToggleSelect,
  onContextMenu,
}: FolderRowProps) {
  const handleClick = (e: React.MouseEvent) => {
    if (e.shiftKey) {
      e.preventDefault()
      onRangeSelect?.(folder.id)
      return
    }
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      onToggleSelect?.(folder.id)
      return
    }
    onToggle(folder.id)
  }

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    onContextMenu?.(e)
  }

  const bgClass = isCombineTarget
    ? 'bg-blue-100 ring-2 ring-blue-500 ring-inset'
    : isDragging
      ? 'bg-blue-100'
      : isSelected
        ? 'bg-blue-50/90 border-l-2 border-l-blue-500 hover:bg-blue-100/80 text-blue-900'
        : isFocused
          ? 'bg-blue-50 ring-1 ring-blue-400 ring-inset'
          : isActive
            ? 'bg-blue-50 hover:bg-blue-100'
            : 'hover:bg-gray-100 bg-white'

  // Only the focused row's buttons are in the Tab order (Tab from the tree reaches them).
  const tabIndex = isFocused ? 0 : -1
  const btn = 'p-1 text-gray-400 hover:bg-white focus:bg-white rounded-sm transition-colors'

  return (
    <div
      id={aria.id}
      className={`group flex items-center h-9 px-2 cursor-pointer select-none border-b border-gray-50 last:border-0 outline-hidden ${isActive && !isSelected ? 'border-l-2 border-l-blue-400' : ''} ${bgClass}`}
      style={{ paddingLeft: `${depth * 16 + 8}px` }}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      role="treeitem"
      aria-expanded={isExpanded}
      aria-label={`${folder.name}, folder`}
      aria-selected={!!isSelected}
      aria-level={aria.level}
      aria-setsize={aria.setSize}
      aria-posinset={aria.posInSet}
    >
      {/* Chevron — click expands/collapses */}
      <div
        className={`w-5 h-5 flex items-center justify-center mr-1 text-gray-400 transition-transform duration-200 ${isExpanded ? 'rotate-90' : 'rotate-0'}`}
        aria-hidden="true"
        onClick={(e) => {
          e.stopPropagation()
          onToggle(folder.id)
        }}
      >
        <ChevronRight className="w-4 h-4" />
      </div>

      {isExpanded ? (
        <FolderOpen className="w-4 h-4 text-blue-500 mr-2 shrink-0" aria-hidden="true" />
      ) : (
        <FolderIcon className="w-4 h-4 text-blue-400 mr-2 shrink-0" aria-hidden="true" />
      )}

      <span
        className={`flex-1 text-sm truncate ${isSelected ? 'text-blue-900 font-bold' : 'text-gray-700 font-semibold'}`}
      >
        {folder.name}
      </span>

      <div className={rowActionsClass(isFocused)}>
        {onOpenTabs && (
          <button
            type="button"
            tabIndex={tabIndex}
            onClick={(e) => {
              e.stopPropagation()
              onOpenTabs(folder.id)
            }}
            className={`${btn} hover:text-violet-600 focus:text-violet-600`}
            title="Open all tabs in folder"
            aria-label="Open all tabs in folder"
          >
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          tabIndex={tabIndex}
          onClick={(e) => {
            e.stopPropagation()
            onAddBookmark(folder.id)
          }}
          className={`${btn} hover:text-green-600 focus:text-green-600`}
          title="Add Bookmark"
          aria-label="Add Bookmark"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          tabIndex={tabIndex}
          onClick={(e) => {
            e.stopPropagation()
            onAddSubfolder(folder.id)
          }}
          className={`${btn} hover:text-blue-600 focus:text-blue-600`}
          title="Add Subfolder"
          aria-label="Add Subfolder"
        >
          <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          tabIndex={tabIndex}
          onClick={(e) => {
            e.stopPropagation()
            onRename(folder)
          }}
          className={`${btn} hover:text-blue-600 focus:text-blue-600`}
          title="Rename"
          aria-label="Rename folder"
        >
          <Edit2 className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          tabIndex={tabIndex}
          onClick={(e) => {
            e.stopPropagation()
            onDelete(folder.id)
          }}
          className={`${btn} hover:text-red-600 focus:text-red-600`}
          title="Delete"
          aria-label="Delete folder"
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
})
