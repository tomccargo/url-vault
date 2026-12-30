import type { VaultPayload, Bookmark } from '../../core/data/types'
import type { TreeRow } from '../hooks/useTreeData'

/** A bulk move or delete, planned so each selected item is touched once. */
export interface BulkPlan {
  /** Selected live folders that are not below another selected folder, in selection order. */
  folderIds: string[]
  /** Selected live bookmarks that are not below a selected folder, in selection order. */
  bookmarkIds: string[]
  /**
   * For each acted-on id, how many selected items its outcome stands for
   * (itself plus selected items below it, which move or die with it).
   */
  weight: Map<string, number>
  /** Number of selected ids that are live items. */
  total: number
}

/**
 * Plans a bulk move or delete: folders first, then bookmarks, skipping items
 * that lie below a selected folder (they move with it, or are deleted
 * implicitly by its tombstone) and ids that are not live items.
 */
export function planBulkOperation(
  selectedIds: Iterable<string>,
  vault: VaultPayload | null,
): BulkPlan {
  const plan: BulkPlan = { folderIds: [], bookmarkIds: [], weight: new Map(), total: 0 }
  if (!vault) return plan
  const ids = [...new Set(selectedIds)]
  const folders = new Map(vault.folders.filter((f) => !f.deletedAt).map((f) => [f.id, f]))
  const bookmarks = new Map(vault.bookmarks.filter((b) => !b.deletedAt).map((b) => [b.id, b]))
  const selectedFolders = new Set(ids.filter((id) => folders.has(id)))

  /** The outermost selected folder strictly above `folderId` (walking up from it inclusive). */
  const outermostSelected = (startFolderId: string | null): string | null => {
    let found: string | null = null
    const seen = new Set<string>()
    for (let id = startFolderId; id && !seen.has(id); id = folders.get(id)?.parentId ?? null) {
      seen.add(id)
      if (selectedFolders.has(id)) found = id
    }
    return found
  }

  for (const id of ids) {
    const folder = folders.get(id)
    const bookmark = folder ? undefined : bookmarks.get(id)
    if (!folder && !bookmark) continue
    plan.total++
    const owner = folder
      ? outermostSelected(folder.parentId)
      : outermostSelected(bookmark!.parentFolderId)
    if (owner) {
      plan.weight.set(owner, (plan.weight.get(owner) ?? 1) + 1)
      continue
    }
    if (!plan.weight.has(id)) plan.weight.set(id, 1)
    if (folder) plan.folderIds.push(id)
    else plan.bookmarkIds.push(id)
  }
  return plan
}

/**
 * Resolves a list of non-deleted Bookmarks to open from a set of selected item IDs.
 *
 * Traverses items in top-to-bottom visual order (using `allRows` when provided, or vault hierarchy).
 * If a selected item is a folder, all its live descendant bookmarks are included.
 * If `excludeBookmarkId` is provided (e.g. an anchor bookmark that was already opened on click),
 * it is omitted from the resulting list.
 *
 * @param selectedIds        Set of selected bookmark/folder IDs.
 * @param vault              Current vault data.
 * @param allRows            Optional visual row list for exact top-to-bottom ordering.
 * @param excludeBookmarkId  Optional bookmark ID to exclude from opening.
 * @returns Ordered, deduplicated array of Bookmark objects to open.
 */
export function resolveBookmarksToOpen(
  selectedIds: Set<string> | string[],
  vault: VaultPayload | null,
  allRows?: TreeRow[],
  excludeBookmarkId?: string | null,
): Bookmark[] {
  if (!vault) return []
  const idSet = selectedIds instanceof Set ? selectedIds : new Set(selectedIds)
  if (idSet.size === 0) return []

  const activeBookmarks = new Map<string, Bookmark>()
  for (const b of vault.bookmarks) {
    if (!b.deletedAt) activeBookmarks.set(b.id, b)
  }

  // Find all selected folder IDs and collect their subtrees
  const activeFolders = new Map(vault.folders.filter((f) => !f.deletedAt).map((f) => [f.id, f]))
  const selectedFolderIds = new Set<string>()
  for (const id of idSet) {
    if (activeFolders.has(id)) {
      selectedFolderIds.add(id)
    }
  }

  // Helper to check if a folder ID is a descendant of any selected folder
  const isDescendantOfSelectedFolder = (folderId: string): boolean => {
    let current: string | undefined = folderId
    while (current) {
      if (selectedFolderIds.has(current)) return true
      const folder = activeFolders.get(current)
      current = folder?.parentId ?? undefined
    }
    return false
  }

  // Set of all target bookmark IDs
  const targetBookmarkIds = new Set<string>()
  for (const [id, bookmark] of activeBookmarks) {
    if (excludeBookmarkId && id === excludeBookmarkId) continue

    if (idSet.has(id)) {
      targetBookmarkIds.add(id)
    } else if (isDescendantOfSelectedFolder(bookmark.parentFolderId)) {
      targetBookmarkIds.add(id)
    }
  }

  if (targetBookmarkIds.size === 0) return []

  // If allRows is provided, order bookmarks according to visual rows
  if (allRows && allRows.length > 0) {
    const result: Bookmark[] = []
    const seen = new Set<string>()

    for (const row of allRows) {
      if (row.type === 'bookmark' && targetBookmarkIds.has(row.id)) {
        result.push(row.data as Bookmark)
        seen.add(row.id)
      }
    }

    // For bookmarks inside collapsed selected folders not present in allRows:
    for (const id of targetBookmarkIds) {
      if (!seen.has(id)) {
        const bookmark = activeBookmarks.get(id)
        if (bookmark) result.push(bookmark)
      }
    }

    return result
  }

  // Fallback: order by vault appearance
  const result: Bookmark[] = []
  for (const b of vault.bookmarks) {
    if (targetBookmarkIds.has(b.id)) {
      result.push(b)
    }
  }
  return result
}
