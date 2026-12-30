import React, { useMemo, useRef } from 'react'
import { Folder as FolderIcon, X } from 'lucide-react'
import { VaultPayload } from '../../core/data/types'
import { Modal } from './Modal'

interface FlatFolder {
  id: string
  name: string
  depth: number
}

/**
 * Collect all folder IDs in the subtree rooted at `folderId` (not including itself).
 */
function getFolderSubtreeIds(folderId: string, vault: VaultPayload): Set<string> {
  const folderIdSet = new Set(vault.folders.map((f) => f.id))
  const result = new Set<string>()
  const visit = (id: string) => {
    for (const childId of vault.childrenOrder[id] ?? []) {
      if (folderIdSet.has(childId)) {
        result.add(childId)
        visit(childId)
      }
    }
  }
  visit(folderId)
  return result
}

/**
 * Flatten the folder hierarchy into a DFS-ordered list with depths.
 * Excludes any folder ID in `excludeIds`.
 */
function flattenFolders(vault: VaultPayload, excludeIds: Set<string>): FlatFolder[] {
  const foldersById = new Map(vault.folders.map((f) => [f.id, f]))
  const result: FlatFolder[] = []

  const visit = (folderId: string, depth: number) => {
    for (const childId of vault.childrenOrder[folderId] ?? []) {
      const folder = foldersById.get(childId)
      if (!folder || folder.deletedAt || excludeIds.has(childId)) continue
      result.push({ id: folder.id, name: folder.name, depth })
      visit(folder.id, depth + 1)
    }
  }
  visit(vault.rootFolderId, 0)
  return result
}

interface FolderPickerModalProps {
  isOpen: boolean
  vault: VaultPayload
  /** IDs of folders that are being moved — they and their subtrees are excluded from the picker. */
  selectedFolderIds: string[]
  onSelect: (folderId: string) => void
  onCancel: () => void
}

/**
 * Modal for selecting a destination folder for a bulk move of the selection.
 * Excludes the selected folders themselves and their subtrees to prevent cycle-moves.
 */
export function FolderPickerModal({
  isOpen,
  vault,
  selectedFolderIds,
  onSelect,
  onCancel,
}: FolderPickerModalProps) {
  const rootRef = useRef<HTMLButtonElement>(null)
  const folders = useMemo(() => {
    if (!isOpen) return []
    const excluded = new Set<string>()
    for (const id of selectedFolderIds) {
      excluded.add(id)
      for (const descId of getFolderSubtreeIds(id, vault)) {
        excluded.add(descId)
      }
    }
    return flattenFolders(vault, excluded)
  }, [isOpen, vault, selectedFolderIds])

  const itemClass =
    'w-full flex items-center gap-2 py-2 pr-4 text-sm text-left hover:bg-blue-50 focus:bg-blue-50 focus:outline-hidden transition-colors text-gray-700'

  return (
    <Modal
      isOpen={isOpen}
      onClose={onCancel}
      title="Move to…"
      initialFocusRef={rootRef}
      panelClassName="max-w-xs"
      headerAddon={
        <button
          type="button"
          onClick={onCancel}
          className="text-gray-400 hover:text-gray-600 transition-colors"
          aria-label="Cancel"
        >
          <X className="w-4 h-4" />
        </button>
      }
    >
      <div className="-mx-6 -mb-6 max-h-80 overflow-y-auto border-t">
        <button
          type="button"
          ref={rootRef}
          onClick={() => onSelect(vault.rootFolderId)}
          className={`${itemClass} pl-4 font-semibold`}
        >
          <FolderIcon className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
          Root (top level)
        </button>

        {folders.map((f) => (
          <button
            type="button"
            key={f.id}
            onClick={() => onSelect(f.id)}
            className={itemClass}
            style={{ paddingLeft: `${f.depth * 16 + 16}px` }}
          >
            <FolderIcon className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
            {f.name}
          </button>
        ))}

        {folders.length === 0 && (
          <p className="px-4 py-3 text-xs text-gray-400 text-center">No other folders available</p>
        )}
      </div>
    </Modal>
  )
}
