import React, { useEffect, useRef } from 'react'
import { ExternalLink, Trash2, Edit2, FolderInput, Plus, FolderPlus, X } from 'lucide-react'
import type { TreeRow } from '../hooks/useTreeData'
import type { Bookmark, Folder } from '../../core/data/types'

export interface ContextMenuTarget {
  x: number
  y: number
  row: TreeRow
  isMultiSelect: boolean
  selectedCount: number
  bookmarkCountToOpen: number
}

interface ContextMenuProps {
  target: ContextMenuTarget | null
  onClose: () => void
  /** Where focus goes when the menu is closed with Escape or Tab (the tree). */
  returnFocusRef?: React.RefObject<HTMLElement | null>
  onOpenSelected: () => void
  onMoveSelected: () => void
  onDeleteSelected: () => void
  onDeselectAll: () => void
  onEditBookmark: (bookmark: Bookmark) => void
  onOpenSingleBookmark: (bookmark: Bookmark) => void
  onRenameFolder: (folder: Folder) => void
  onAddBookmarkToFolder: (folderId: string) => void
  onAddSubfolderToFolder: (folderId: string) => void
  onOpenFolderTabs: (folderId: string) => void
}

interface MenuItem {
  key: string
  label: string
  icon: React.ReactNode
  className: string
  run: () => void
  separatorBefore?: boolean
}

const ITEM = 'w-full flex items-center gap-2 px-3 py-1.5 transition-colors text-left outline-hidden'

/**
 * Row context menu (right click, the ContextMenu key or Shift+F10 on the tree).
 * Follows the APG menu pattern: `role="menu"` with `menuitem`s, focus on the
 * first item when it opens, Arrow Up/Down and Home/End move, Escape and Tab
 * close it and return focus to the tree.
 */
export function ContextMenu({
  target,
  onClose,
  returnFocusRef,
  onOpenSelected,
  onMoveSelected,
  onDeleteSelected,
  onDeselectAll,
  onEditBookmark,
  onOpenSingleBookmark,
  onRenameFolder,
  onAddBookmarkToFolder,
  onAddSubfolderToFolder,
  onOpenFolderTabs,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!target) return

    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    const handleScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return
      onClose()
    }

    window.addEventListener('mousedown', handleClickOutside, { capture: true })
    window.addEventListener('scroll', handleScroll, { capture: true })
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true })

    return () => {
      window.removeEventListener('mousedown', handleClickOutside, { capture: true })
      window.removeEventListener('scroll', handleScroll, { capture: true })
    }
  }, [target, onClose])

  if (!target) return null

  const { row } = target
  const items: MenuItem[] = []
  const neutral = `${ITEM} hover:bg-gray-100 focus:bg-gray-100`
  const primary = `${ITEM} hover:bg-blue-50 hover:text-blue-700 focus:bg-blue-50 focus:text-blue-700`
  const danger = `${ITEM} hover:bg-red-50 focus:bg-red-50 text-red-600`
  const grey = (Icon: typeof Edit2) => <Icon className="w-3.5 h-3.5 text-gray-500" />

  if (target.isMultiSelect) {
    if (target.bookmarkCountToOpen > 0) {
      const n = target.bookmarkCountToOpen
      items.push({
        key: 'open',
        label: `Open ${n} tab${n !== 1 ? 's' : ''}`,
        icon: <ExternalLink className="w-3.5 h-3.5 text-blue-600" />,
        className: primary,
        run: onOpenSelected,
      })
    }
    items.push(
      {
        key: 'move',
        label: 'Move to…',
        icon: grey(FolderInput),
        className: neutral,
        run: onMoveSelected,
      },
      {
        key: 'delete',
        label: `Delete (${target.selectedCount})`,
        icon: <Trash2 className="w-3.5 h-3.5" />,
        className: danger,
        run: onDeleteSelected,
      },
      {
        key: 'deselect',
        label: 'Deselect all',
        icon: <X className="w-3.5 h-3.5" />,
        className: `${neutral} text-gray-500`,
        run: onDeselectAll,
        separatorBefore: true,
      },
    )
  } else if (row.type === 'bookmark') {
    const bookmark = row.data as Bookmark
    items.push(
      {
        key: 'open',
        label: 'Open in new tab',
        icon: <ExternalLink className="w-3.5 h-3.5 text-blue-600" />,
        className: primary,
        run: () => onOpenSingleBookmark(bookmark),
      },
      {
        key: 'edit',
        label: 'Edit bookmark…',
        icon: grey(Edit2),
        className: neutral,
        run: () => onEditBookmark(bookmark),
      },
      {
        key: 'move',
        label: 'Move to…',
        icon: grey(FolderInput),
        className: neutral,
        run: onMoveSelected,
      },
      {
        key: 'delete',
        label: 'Delete bookmark',
        icon: <Trash2 className="w-3.5 h-3.5" />,
        className: danger,
        run: onDeleteSelected,
        separatorBefore: true,
      },
    )
  } else {
    const folder = row.data as Folder
    items.push(
      {
        key: 'open',
        label: 'Open all tabs in folder',
        icon: <ExternalLink className="w-3.5 h-3.5 text-blue-600" />,
        className: primary,
        run: () => onOpenFolderTabs(row.id),
      },
      {
        key: 'add',
        label: 'Add bookmark here',
        icon: grey(Plus),
        className: neutral,
        run: () => onAddBookmarkToFolder(row.id),
      },
      {
        key: 'sub',
        label: 'New subfolder',
        icon: grey(FolderPlus),
        className: neutral,
        run: () => onAddSubfolderToFolder(row.id),
      },
      {
        key: 'rename',
        label: 'Rename folder…',
        icon: grey(Edit2),
        className: neutral,
        run: () => onRenameFolder(folder),
      },
      {
        key: 'delete',
        label: 'Delete folder',
        icon: <Trash2 className="w-3.5 h-3.5" />,
        className: danger,
        run: onDeleteSelected,
        separatorBefore: true,
      },
    )
  }

  const closeAndReturnFocus = () => {
    onClose()
    returnFocusRef?.current?.focus({ preventScroll: true })
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const menuItems = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    )
    const at = menuItems.indexOf(document.activeElement as HTMLElement)
    const focusAt = (i: number) => menuItems[(i + menuItems.length) % menuItems.length]?.focus()
    // Keep the tree's key handler out of menu navigation.
    e.stopPropagation()
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        focusAt(at + 1)
        break
      case 'ArrowUp':
        e.preventDefault()
        focusAt(at - 1)
        break
      case 'Home':
        e.preventDefault()
        focusAt(0)
        break
      case 'End':
        e.preventDefault()
        focusAt(menuItems.length - 1)
        break
      case 'Escape':
      case 'Tab':
        e.preventDefault()
        closeAndReturnFocus()
        break
    }
  }

  // Adjust coordinates to prevent menu clipping off screen
  const menuWidth = 190
  const menuHeight = items.length * 28 + 24
  const adjustedX = Math.min(target.x, window.innerWidth - menuWidth - 8)
  const adjustedY = Math.min(target.y, window.innerHeight - menuHeight - 8)

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={
        target.isMultiSelect
          ? `${target.selectedCount} items selected`
          : `${row.type === 'folder' ? (row.data as Folder).name : (row.data as Bookmark).title || 'Bookmark'} actions`
      }
      className="fixed z-50 min-w-[180px] bg-white border border-gray-200 rounded-lg shadow-xl py-1 text-xs text-gray-700 select-none animate-in fade-in zoom-in-95 duration-75"
      style={{
        left: `${Math.max(8, adjustedX)}px`,
        top: `${Math.max(8, adjustedY)}px`,
      }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={handleKeyDown}
    >
      {target.isMultiSelect && (
        <div
          className="px-3 py-1.5 text-[11px] font-semibold text-gray-400 uppercase tracking-wider border-b border-gray-100"
          aria-hidden="true"
        >
          {target.selectedCount} item{target.selectedCount !== 1 ? 's' : ''} selected
        </div>
      )}
      {items.map((item) => (
        <React.Fragment key={item.key}>
          {item.separatorBefore && (
            <div role="separator" className="my-1 border-t border-gray-100" />
          )}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              onClose()
              item.run()
            }}
            className={item.className}
          >
            <span aria-hidden="true">{item.icon}</span>
            <span>{item.label}</span>
          </button>
        </React.Fragment>
      ))}
    </div>
  )
}
