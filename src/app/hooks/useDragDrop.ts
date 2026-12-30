import { useCallback } from 'react'
import { DropResult } from '@hello-pangea/dnd'
import { useStore } from '../store'
import { useTreeData } from './useTreeData'
import { useBookmarks } from './useBookmarks'
import { useFolders } from './useFolders'
import { detectCycle } from '../../core/data/tree-integrity'
import { VaultPayload } from '../../core/data/types'
import { insertAtPosition, removeFromOrder } from '../../core/data/ordering'
import { now } from '../../shared/time'
import { resolveDropBetween, resolveDropOnto } from '../utils/dropTarget'

/**
 * Provides a `@hello-pangea/dnd` compatible `onDragEnd` handler for the vault tree.
 *
 * Resolves the target parent and index from the drop result
 * ({@link resolveDropBetween} / {@link resolveDropOnto}), performs an optimistic
 * local state update for instant feedback, then sends the silent move RPC. When
 * the move fails the optimistic order is rolled back (unless newer state has
 * arrived meanwhile) and an error toast is shown.
 */
export function useDragDrop() {
  const rows = useTreeData()
  const vault = useStore((s) => s.vault)
  const setVault = useStore((s) => s.setVault)
  const addToast = useStore((s) => s.addToast)
  const { moveBookmark } = useBookmarks()
  const { moveFolder } = useFolders()

  const onDragEnd = useCallback(
    async (result: DropResult) => {
      const { source, destination, draggableId, combine } = result
      if (!vault) return

      const draggedRow = rows.find((r) => r.id === draggableId)
      if (!draggedRow) return

      let target
      if (combine) {
        target = resolveDropOnto(rows, vault, draggableId, combine.draggableId)
      } else if (destination) {
        if (source.droppableId === destination.droppableId && source.index === destination.index) {
          return
        }
        target = resolveDropBetween(rows, vault, draggableId, destination.index)
      }
      if (!target) return
      const { parentId: newParentId, index: newIndex } = target
      const oldParentId = draggedRow.parentId

      if (draggedRow.type === 'folder') {
        const foldersById = new Map(vault.folders.map((f) => [f.id, f]))
        if (detectCycle(foldersById, draggedRow.id, newParentId)) {
          addToast('A folder cannot be moved into itself or its own subfolder', 'error')
          return
        }
      }

      // Optimistic update
      const originalVault = vault
      const nextVault: VaultPayload = {
        ...vault,
        childrenOrder: { ...vault.childrenOrder },
        dbVersion: vault.dbVersion + 1,
      }
      nextVault.childrenOrder[oldParentId] = removeFromOrder(
        nextVault.childrenOrder[oldParentId] || [],
        draggableId,
      )
      nextVault.childrenOrder[newParentId] = insertAtPosition(
        removeFromOrder(nextVault.childrenOrder[newParentId] || [], draggableId),
        draggableId,
        newIndex,
      )
      const timestamp = now()
      if (draggedRow.type === 'folder') {
        nextVault.folders = vault.folders.map((f) =>
          f.id === draggableId ? { ...f, parentId: newParentId, updatedAt: timestamp } : f,
        )
      } else {
        nextVault.bookmarks = vault.bookmarks.map((b) =>
          b.id === draggableId ? { ...b, parentFolderId: newParentId, updatedAt: timestamp } : b,
        )
      }
      setVault(nextVault)

      const outcome =
        draggedRow.type === 'folder'
          ? await moveFolder(draggedRow.id, newParentId, newIndex)
          : await moveBookmark(draggedRow.id, newParentId, newIndex)

      if (!outcome.success) {
        // Roll back only if nothing newer (a state push) replaced our optimistic state.
        if (useStore.getState().vault === nextVault) setVault(originalVault)
        addToast('Could not move the item', 'error')
      }
    },
    [rows, vault, moveBookmark, moveFolder, setVault, addToast],
  )

  return { onDragEnd }
}
