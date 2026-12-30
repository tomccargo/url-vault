import { useCallback } from 'react'
import { useStore } from '../store'
import { useBookmarks } from './useBookmarks'
import { useFolders } from './useFolders'
import { planBulkOperation } from '../utils/selectionUtils'
import type { MutationOutcome } from '../utils/mutations'

/** Counts of a finished bulk operation, in selected items. */
export interface BulkResult {
  succeeded: number
  failed: number
}

/** Summary toast text for a bulk operation (`verb` is "Moved" or "Deleted"). */
export function bulkSummary(
  verb: 'Moved' | 'Deleted',
  { succeeded, failed }: BulkResult,
): { message: string; type: 'success' | 'error' } {
  const items = (n: number) => `${n} item${n !== 1 ? 's' : ''}`
  if (failed === 0) return { message: `${verb} ${items(succeeded)}`, type: 'success' }
  const total = succeeded + failed
  return {
    message: `${verb} ${succeeded} of ${items(total)}; ${failed} could not be ${verb.toLowerCase()}`,
    type: 'error',
  }
}

/**
 * Bulk move and delete of the multi-selection, shared by the selection header
 * and the tree's context menu. Each item is sent as one silent RPC (folders
 * first, items below a selected folder are left to it), progress is reported
 * per item, and one summary toast gives the real success and failure counts.
 * The selection is cleared afterwards.
 *
 * - `bulkMove(ids, targetFolderId, onProgress?)` resolves to the {@link BulkResult}
 * - `bulkDelete(ids, onProgress?)` resolves to the {@link BulkResult}
 */
export function useBulkActions() {
  const addToast = useStore((s) => s.addToast)
  const clearOrganizeSelection = useStore((s) => s.clearOrganizeSelection)
  const { moveBookmark, deleteBookmark } = useBookmarks()
  const { moveFolder, deleteFolder } = useFolders()

  const run = useCallback(
    async (
      ids: Iterable<string>,
      op: (id: string, isFolder: boolean) => Promise<MutationOutcome>,
      verb: 'Moved' | 'Deleted',
      onProgress?: (done: number, total: number) => void,
    ): Promise<BulkResult> => {
      const plan = planBulkOperation(ids, useStore.getState().vault)
      const steps = [
        ...plan.folderIds.map((id) => ({ id, isFolder: true })),
        ...plan.bookmarkIds.map((id) => ({ id, isFolder: false })),
      ]
      const result: BulkResult = { succeeded: 0, failed: 0 }
      for (let i = 0; i < steps.length; i++) {
        onProgress?.(i + 1, steps.length)
        const { id, isFolder } = steps[i]
        const outcome = await op(id, isFolder)
        const weight = plan.weight.get(id) ?? 1
        if (outcome.success) result.succeeded += weight
        else result.failed += weight
      }
      clearOrganizeSelection()
      if (steps.length > 0) {
        const toast = bulkSummary(verb, result)
        addToast(toast.message, toast.type)
      }
      return result
    },
    [addToast, clearOrganizeSelection],
  )

  const bulkMove = useCallback(
    (ids: Iterable<string>, targetFolderId: string, onProgress?: (d: number, t: number) => void) =>
      run(
        ids,
        (id, isFolder) =>
          isFolder ? moveFolder(id, targetFolderId) : moveBookmark(id, targetFolderId),
        'Moved',
        onProgress,
      ),
    [run, moveFolder, moveBookmark],
  )

  const bulkDelete = useCallback(
    (ids: Iterable<string>, onProgress?: (d: number, t: number) => void) =>
      run(
        ids,
        (id, isFolder) =>
          isFolder ? deleteFolder(id, { quiet: true }) : deleteBookmark(id, { quiet: true }),
        'Deleted',
        onProgress,
      ),
    [run, deleteFolder, deleteBookmark],
  )

  return { bulkMove, bulkDelete }
}
