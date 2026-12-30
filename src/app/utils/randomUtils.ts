import type { Bookmark, VaultPayload } from '../../core/data/types'

/**
 * Recursively collects all live (non-deleted) bookmarks contained within the specified
 * folder and all its live subfolders.
 *
 * Excludes any items where the bookmark or any ancestor folder is tombstoned (deletedAt != null).
 *
 * @param vault    The current vault payload.
 * @param folderId The ID of the starting folder (e.g. active folder ID or root folder ID).
 * @returns Array of active bookmarks belonging to the specified folder subtree.
 */
export function collectBookmarksRecursively(vault: VaultPayload, folderId: string): Bookmark[] {
  if (!vault) return []

  const activeFolders = new Map(vault.folders.filter((f) => !f.deletedAt).map((f) => [f.id, f]))

  // Verify that the starting folder itself exists and is not tombstoned
  if (!activeFolders.has(folderId)) {
    return []
  }

  // Build child folder lookup: parentFolderId -> childFolderIds
  const childFoldersByParent = new Map<string, string[]>()
  for (const folder of activeFolders.values()) {
    if (folder.parentId) {
      const list = childFoldersByParent.get(folder.parentId) ?? []
      list.push(folder.id)
      childFoldersByParent.set(folder.parentId, list)
    }
  }

  // Traverse subtree using BFS starting at folderId
  const targetFolderIds = new Set<string>()
  const queue: string[] = [folderId]
  targetFolderIds.add(folderId)

  while (queue.length > 0) {
    const currentId = queue.shift()!
    const children = childFoldersByParent.get(currentId)
    if (children) {
      for (const childId of children) {
        if (!targetFolderIds.has(childId)) {
          targetFolderIds.add(childId)
          queue.push(childId)
        }
      }
    }
  }

  // Filter bookmarks belonging to any folder in the subtree
  return vault.bookmarks.filter((b) => !b.deletedAt && targetFolderIds.has(b.parentFolderId))
}

/**
 * Randomly samples up to `count` items from an array without replacement
 * using the Fisher-Yates partial shuffle.
 *
 * Does not mutate the source array.
 *
 * @param items Array of items to sample from.
 * @param count Desired number of sampled items.
 * @returns Array of sampled items with length <= count.
 */
export function sampleRandomBookmarks<T>(items: T[], count: number): T[] {
  if (count <= 0 || items.length === 0) return []
  if (items.length <= count) {
    // Shuffle the items even when returning all to provide randomized order
    const copy = [...items]
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const temp = copy[i]
      copy[i] = copy[j]
      copy[j] = temp
    }
    return copy
  }

  const pool = [...items]
  const result: T[] = []
  const n = items.length

  for (let i = 0; i < count; i++) {
    const randIndex = i + Math.floor(Math.random() * (n - i))
    result.push(pool[randIndex])
    pool[randIndex] = pool[i]
  }

  return result
}
