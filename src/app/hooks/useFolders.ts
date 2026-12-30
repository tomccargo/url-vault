import { useCallback } from 'react'
import { useStore } from '../store'
import { useMessaging } from './useMessaging'
import { useOpenTabs } from './useOpenTabs'
import { sendMutation, type MutationOutcome } from '../utils/mutations'
import type { VaultPayload } from '../../core/data/types'

/**
 * True when `folderId` is `deletedId` or lies below it (descendants are
 * implicitly deleted via the ancestor tombstone and never get their own).
 */
export function isSameOrDescendant(
  vault: VaultPayload,
  folderId: string,
  deletedId: string,
): boolean {
  const foldersById = new Map(vault.folders.map((f) => [f.id, f]))
  const seen = new Set<string>()
  for (
    let folder = foldersById.get(folderId);
    folder && !seen.has(folder.id);
    folder = folder.parentId ? foldersById.get(folder.parentId) : undefined
  ) {
    if (folder.id === deletedId) return true
    seen.add(folder.id)
  }
  return false
}

/**
 * Exposes folder CRUD, move and "open all tabs" operations over RPC.
 *
 * - `createFolder(parentId, name, index?)` — inserted at the top when `index` is omitted
 * - `updateFolder(id, name)` / `renameFolder(id, name)` — rename with a toast
 * - `deleteFolder(id, opts?)` — tombstone; clears the active folder when it is the deleted
 *   folder or below it; `{ quiet: true }` suppresses the toast. Resolves to the
 *   {@link MutationOutcome}.
 * - `moveFolder(id, newParentId, newIndex?)` — silent (no toast); resolves to the
 *   {@link MutationOutcome} so callers can roll back or count failures
 * - `openTabs(folderId)` — open the folder's direct, live child bookmarks through the
 *   shared open path ({@link useOpenTabs})
 */
export function useFolders() {
  const setVault = useStore((s) => s.setVault)
  const addToast = useStore((s) => s.addToast)
  const setLastMutationId = useStore((s) => s.setLastMutationId)
  const setActiveFolderId = useStore((s) => s.setActiveFolderId)
  const { port } = useMessaging()
  const { openUrls } = useOpenTabs()

  const createFolder = useCallback(
    async (parentId: string, name: string, index?: number): Promise<MutationOutcome> => {
      const outcome = await sendMutation(port, {
        type: 'CREATE',
        target: 'folder',
        parentId,
        data: { name, index },
      })
      if (outcome.success) {
        setVault(outcome.state)
        if (outcome.affectedId) setLastMutationId(outcome.affectedId)
        addToast('Folder created', 'success')
      } else {
        addToast('Failed to create folder', 'error')
      }
      return outcome
    },
    [port, setVault, addToast, setLastMutationId],
  )

  const updateFolder = useCallback(
    async (id: string, name: string): Promise<MutationOutcome> => {
      const outcome = await sendMutation(port, {
        type: 'UPDATE',
        target: 'folder',
        id,
        data: { name },
      })
      if (outcome.success) {
        setVault(outcome.state)
        if (outcome.affectedId) setLastMutationId(outcome.affectedId)
        addToast('Folder updated', 'success')
      } else {
        addToast('Failed to update folder', 'error')
      }
      return outcome
    },
    [port, setVault, addToast, setLastMutationId],
  )

  const deleteFolder = useCallback(
    async (id: string, opts?: { quiet?: boolean }): Promise<MutationOutcome> => {
      const outcome = await sendMutation(port, { type: 'DELETE', target: 'folder', id })
      if (outcome.success) {
        setVault(outcome.state)
        const { activeFolderId } = useStore.getState()
        if (activeFolderId && isSameOrDescendant(outcome.state, activeFolderId, id)) {
          setActiveFolderId(null)
        }
        if (!opts?.quiet) addToast('Folder deleted', 'success')
      } else if (!opts?.quiet) {
        addToast('Failed to delete folder', 'error')
      }
      return outcome
    },
    [port, setVault, addToast, setActiveFolderId],
  )

  const moveFolder = useCallback(
    async (id: string, newParentId: string, newIndex?: number): Promise<MutationOutcome> => {
      const outcome = await sendMutation(port, {
        type: 'MOVE',
        target: 'folder',
        id,
        parentId: newParentId,
        newIndex,
      })
      if (outcome.success) setVault(outcome.state)
      return outcome
    },
    [port, setVault],
  )

  const renameFolder = updateFolder

  const openTabs = useCallback(
    async (folderId: string) => {
      const { vault } = useStore.getState()
      if (!vault) return

      const bookmarks = vault.bookmarks.filter((b) => b.parentFolderId === folderId && !b.deletedAt)
      if (bookmarks.length === 0) {
        addToast('No bookmarks in this folder', 'info')
        return
      }
      await openUrls(bookmarks.map((b) => b.url))
    },
    [addToast, openUrls],
  )

  return {
    createFolder,
    updateFolder,
    deleteFolder,
    moveFolder,
    renameFolder,
    openTabs,
  }
}
