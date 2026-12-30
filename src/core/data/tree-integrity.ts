import type { Folder, Bookmark } from './types'

/**
 * Check whether moving `folderId` to have `newParentId` would create a cycle.
 * Returns true if a cycle would be introduced.
 */
export function detectCycle(
  foldersById: ReadonlyMap<string, Folder>,
  folderId: string,
  newParentId: string,
): boolean {
  // Walk up from newParentId — if we reach folderId, it's a cycle.
  let current: string | null = newParentId
  while (current !== null) {
    if (current === folderId) return true
    const folder = foldersById.get(current)
    if (!folder) break
    current = folder.parentId
  }
  return false
}

/**
 * Rebuild every folder's children order so it matches the parent pointers.
 *
 * Invariant enforced: every live item (folder or bookmark without its own
 * tombstone) whose parent is a live folder appears exactly once, in the order
 * of that folder; no order lists an item whose parent is another folder, a
 * tombstoned item, or an unknown id. Tombstoned folders get no order entry
 * (their direct children are implicitly deleted). Items below a live folder
 * whose ancestor is tombstoned keep their place, so a later resurrection by
 * the merge keeps their order.
 *
 * Existing positions are kept; live children missing from their parent's
 * order are inserted at the top (newest `updatedAt` first), matching the
 * "insert at top" rule. Items whose parent is unknown or tombstoned are not
 * listed anywhere — `repairOrphans` reparents the unknown-parent case first.
 *
 * Pure: returns a new map and never changes timestamps.
 */
export function normalizeChildrenOrder(
  foldersById: ReadonlyMap<string, Folder>,
  bookmarksById: ReadonlyMap<string, Bookmark>,
  childrenOrder: ReadonlyMap<string, readonly string[]>,
): Map<string, string[]> {
  const isLiveFolder = (id: string | null): id is string => {
    if (id === null) return false
    const folder = foldersById.get(id)
    return folder !== undefined && folder.deletedAt === null
  }

  // Expected live children per live parent folder, from the parent pointers.
  const expected = new Map<string, Map<string, string>>() // parentId -> (childId -> updatedAt)
  const addExpected = (parentId: string, childId: string, updatedAt: string) => {
    let children = expected.get(parentId)
    if (!children) {
      children = new Map()
      expected.set(parentId, children)
    }
    children.set(childId, updatedAt)
  }

  for (const folder of foldersById.values()) {
    if (folder.deletedAt !== null) continue
    if (folder.parentId === null || folder.parentId === folder.id) continue
    if (!isLiveFolder(folder.parentId)) continue
    addExpected(folder.parentId, folder.id, folder.updatedAt)
  }
  for (const bookmark of bookmarksById.values()) {
    if (bookmark.deletedAt !== null) continue
    if (!isLiveFolder(bookmark.parentFolderId)) continue
    addExpected(bookmark.parentFolderId, bookmark.id, bookmark.updatedAt)
  }

  const result = new Map<string, string[]>()
  for (const folder of foldersById.values()) {
    if (folder.deletedAt !== null) continue
    const children = expected.get(folder.id) ?? new Map<string, string>()

    const kept: string[] = []
    const seen = new Set<string>()
    for (const id of childrenOrder.get(folder.id) ?? []) {
      if (children.has(id) && !seen.has(id)) {
        kept.push(id)
        seen.add(id)
      }
    }

    const missing = [...children.entries()]
      .filter(([id]) => !seen.has(id))
      .sort(([idA, a], [idB, b]) => (a === b ? (idA < idB ? -1 : 1) : a > b ? -1 : 1))
      .map(([id]) => id)

    result.set(folder.id, [...missing, ...kept])
  }

  return result
}

/**
 * Repair orphaned items by reparenting them to the root folder.
 * An orphan is a non-root folder whose parentId doesn't exist in foldersById,
 * or a bookmark whose parentFolderId doesn't exist in foldersById.
 *
 * Returns the count of repaired items.
 */
export function repairOrphans(
  foldersById: Map<string, Folder>,
  bookmarksById: Map<string, Bookmark>,
  childrenOrder: Map<string, string[]>,
  rootFolderId: string,
): number {
  let repaired = 0

  // Repair orphan folders
  for (const folder of foldersById.values()) {
    if (folder.id === rootFolderId) continue
    if (folder.deletedAt !== null) continue

    let currentParentId: string | null = folder.parentId
    let deletedAncestorTime: string | null = null
    const visited = new Set<string>()

    while (currentParentId !== null) {
      if (visited.has(currentParentId)) break
      visited.add(currentParentId)

      const parent = foldersById.get(currentParentId)
      if (!parent) {
        deletedAncestorTime = 'orphaned'
        break
      }
      if (parent.deletedAt !== null) {
        if (deletedAncestorTime === null || parent.deletedAt > deletedAncestorTime) {
          deletedAncestorTime = parent.deletedAt
        }
      }
      currentParentId = parent.parentId
    }

    const isOrphan = folder.parentId === null || deletedAncestorTime === 'orphaned'
    const isResurrected =
      deletedAncestorTime !== null &&
      deletedAncestorTime !== 'orphaned' &&
      folder.updatedAt > deletedAncestorTime

    if (isOrphan || isResurrected) {
      foldersById.set(folder.id, { ...folder, parentId: rootFolderId })
      // Add to root's children order if not already there
      const rootOrder = childrenOrder.get(rootFolderId) ?? []
      if (!rootOrder.includes(folder.id)) {
        childrenOrder.set(rootFolderId, [...rootOrder, folder.id])
      }
      repaired++
    }
  }

  // Repair orphan bookmarks
  for (const bookmark of bookmarksById.values()) {
    if (bookmark.deletedAt !== null) continue

    let currentParentId: string | null = bookmark.parentFolderId
    let deletedAncestorTime: string | null = null
    const visited = new Set<string>()

    while (currentParentId !== null) {
      if (visited.has(currentParentId)) break
      visited.add(currentParentId)

      const parent = foldersById.get(currentParentId)
      if (!parent) {
        deletedAncestorTime = 'orphaned'
        break
      }
      if (parent.deletedAt !== null) {
        if (deletedAncestorTime === null || parent.deletedAt > deletedAncestorTime) {
          deletedAncestorTime = parent.deletedAt
        }
      }
      currentParentId = parent.parentId
    }

    const isOrphan = deletedAncestorTime === 'orphaned'
    const isResurrected =
      deletedAncestorTime !== null &&
      deletedAncestorTime !== 'orphaned' &&
      bookmark.updatedAt > deletedAncestorTime

    if (isOrphan || isResurrected) {
      bookmarksById.set(bookmark.id, {
        ...bookmark,
        parentFolderId: rootFolderId,
      })
      const rootOrder = childrenOrder.get(rootFolderId) ?? []
      if (!rootOrder.includes(bookmark.id)) {
        childrenOrder.set(rootFolderId, [...rootOrder, bookmark.id])
      }
      repaired++
    }
  }

  return repaired
}
