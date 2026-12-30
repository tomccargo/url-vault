import React, { memo } from 'react'
import type { TreeRow as TreeRowType } from '../hooks/useTreeData'
import { FolderRow } from './FolderRow'
import { BookmarkRow } from './BookmarkRow'
import type { Bookmark, Folder } from '../../core/data/types'
import type { OpenGesture } from '../utils/openSettings'
import { treeRowDomId } from './rowShared'

interface TreeRowProps {
  row: TreeRowType
  isDragging?: boolean
  /** Whether a dragged item is hovering over this row as a combine target
   * (dropping would move the item into this folder). Folders only. */
  isCombineTarget?: boolean
  /** Whether this row is the tree's active descendant while the tree holds focus. */
  isFocused?: boolean
  /** Whether this folder row is the active destination for new bookmarks from the TopBar. */
  isActive?: boolean
  /** Whether this item is currently selected in multi-selection. */
  isSelected?: boolean
  onToggle: (id: string) => void
  onOpenBookmark?: (bookmark: Bookmark, gesture: OpenGesture) => void
  onEditBookmark: (bookmark: Bookmark) => void
  onDeleteBookmark: (id: string) => void
  onRenameFolder: (folder: Folder) => void
  onDeleteFolder: (id: string) => void
  onAddBookmark: (parentId: string) => void
  onAddSubfolder: (parentId: string) => void
  /** Called when the "Open all tabs" folder action is triggered. */
  onOpenFolderTabs?: (folderId: string) => void
  /** Called when the user Shift+clicks this row to select a range. */
  onRangeSelect?: (id: string) => void
  /** Called when the user Ctrl/Cmd+clicks this row to toggle selection. */
  onToggleSelect?: (id: string) => void
  /** Called when the user right-clicks this row. */
  onContextMenu?: (e: React.MouseEvent, row: TreeRowType) => void
}

export const TreeRow = memo(function TreeRow({
  row,
  isDragging,
  isCombineTarget,
  isFocused,
  isActive,
  isSelected,
  onToggle,
  onOpenBookmark,
  onEditBookmark,
  onDeleteBookmark,
  onRenameFolder,
  onDeleteFolder,
  onAddBookmark,
  onAddSubfolder,
  onOpenFolderTabs,
  onRangeSelect,
  onToggleSelect,
  onContextMenu,
}: TreeRowProps) {
  const aria = {
    id: treeRowDomId(row.id),
    level: row.depth + 1,
    setSize: row.setSize,
    posInSet: row.posInSet,
  }

  if (row.type === 'folder') {
    return (
      <FolderRow
        folder={row.data as Folder}
        aria={aria}
        depth={row.depth}
        isExpanded={row.isExpanded}
        isDragging={isDragging}
        isCombineTarget={isCombineTarget}
        isFocused={isFocused}
        isActive={isActive}
        isSelected={isSelected}
        onToggle={onToggle}
        onRename={onRenameFolder}
        onDelete={onDeleteFolder}
        onAddBookmark={onAddBookmark}
        onAddSubfolder={onAddSubfolder}
        onOpenTabs={onOpenFolderTabs}
        onRangeSelect={onRangeSelect}
        onToggleSelect={onToggleSelect}
        onContextMenu={(e) => onContextMenu?.(e, row)}
      />
    )
  }

  return (
    <BookmarkRow
      bookmark={row.data as Bookmark}
      aria={aria}
      depth={row.depth}
      isDragging={isDragging}
      isFocused={isFocused}
      isSelected={isSelected}
      onOpen={onOpenBookmark}
      onEdit={onEditBookmark}
      onDelete={onDeleteBookmark}
      onRangeSelect={onRangeSelect}
      onToggleSelect={onToggleSelect}
      onContextMenu={(e) => onContextMenu?.(e, row)}
    />
  )
})
