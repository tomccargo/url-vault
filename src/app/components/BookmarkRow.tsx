import React, { memo } from 'react'
import { Bookmark as BookmarkIcon, Trash2, Edit2 } from 'lucide-react'
import { Bookmark } from '../../core/data/types'
import { rowActionsClass, type RowAria } from './rowShared'
import type { OpenGesture } from '../utils/openSettings'

interface BookmarkRowProps {
  bookmark: Bookmark
  aria: RowAria
  depth: number
  isDragging?: boolean
  isFocused?: boolean
  /** Whether this item is currently selected in multi-selection. */
  isSelected?: boolean
  /** Opens the bookmark; the gesture decides new tab vs current tab. */
  onOpen?: (bookmark: Bookmark, gesture: OpenGesture) => void
  onEdit: (bookmark: Bookmark) => void
  onDelete: (id: string) => void
  /** Called when the user Shift+clicks this row to select a range. */
  onRangeSelect?: (id: string) => void
  /** Called when the user Ctrl/Cmd+clicks this row to toggle selection. */
  onToggleSelect?: (id: string) => void
  /** Called when the user right-clicks this row. */
  onContextMenu?: (e: React.MouseEvent) => void
}

export const BookmarkRow = memo(function BookmarkRow({
  bookmark,
  aria,
  depth,
  isDragging,
  isFocused,
  isSelected,
  onOpen,
  onEdit,
  onDelete,
  onRangeSelect,
  onToggleSelect,
  onContextMenu,
}: BookmarkRowProps) {
  const handleClick = (e: React.MouseEvent) => {
    if (e.shiftKey) {
      e.preventDefault()
      onRangeSelect?.(bookmark.id)
      return
    }
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      onToggleSelect?.(bookmark.id)
      return
    }
    e.preventDefault()
    onOpen?.(bookmark, 'plain')
  }

  // `click` never fires for the middle button; `auxclick` does.
  const handleAuxClick = (e: React.MouseEvent) => {
    if (e.button !== 1) return
    e.preventDefault()
    onOpen?.(bookmark, 'middle')
  }

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    onContextMenu?.(e)
  }

  const bgClass = isDragging
    ? 'bg-blue-100'
    : isSelected
      ? 'bg-blue-50/90 border-l-2 border-l-blue-500 hover:bg-blue-100/80 text-blue-900'
      : isFocused
        ? 'bg-blue-50 ring-1 ring-blue-400 ring-inset'
        : 'hover:bg-gray-100 bg-white'

  const tabIndex = isFocused ? 0 : -1
  const btn = 'p-1 text-gray-400 hover:bg-white focus:bg-white rounded-sm transition-colors'

  return (
    <div
      id={aria.id}
      className={`group flex items-center h-9 px-2 cursor-pointer select-none border-b border-gray-50 last:border-0 outline-hidden ${bgClass}`}
      style={{ paddingLeft: `${depth * 16 + 8}px` }}
      onClick={handleClick}
      onAuxClick={handleAuxClick}
      // Stop the middle button's autoscroll so auxclick opens the bookmark.
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault()
      }}
      onContextMenu={handleContextMenu}
      role="treeitem"
      aria-label={`${bookmark.title || bookmark.url}, bookmark`}
      aria-selected={!!isSelected}
      aria-level={aria.level}
      aria-setsize={aria.setSize}
      aria-posinset={aria.posInSet}
    >
      <BookmarkIcon
        className={`w-4 h-4 mr-2 shrink-0 ${isSelected ? 'text-blue-500' : 'text-gray-400'}`}
        aria-hidden="true"
      />
      <div className="flex-1 min-w-0 flex flex-col">
        <span
          className={`text-sm truncate font-medium ${isSelected ? 'text-blue-900 font-semibold' : 'text-gray-700'}`}
        >
          {bookmark.title || bookmark.url}
        </span>
      </div>

      <div className={rowActionsClass(isFocused)}>
        <button
          type="button"
          tabIndex={tabIndex}
          onClick={(e) => {
            e.stopPropagation()
            onEdit(bookmark)
          }}
          className={`${btn} hover:text-blue-600 focus:text-blue-600`}
          title="Edit"
          aria-label="Edit bookmark"
        >
          <Edit2 className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          tabIndex={tabIndex}
          onClick={(e) => {
            e.stopPropagation()
            onDelete(bookmark.id)
          }}
          className={`${btn} hover:text-red-600 focus:text-red-600`}
          title="Delete"
          aria-label="Delete bookmark"
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
})
