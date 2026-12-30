import type { Folder, Bookmark, VaultPayload } from './types'
import { reconcileOrders } from './ordering'
import { repairOrphans, detectCycle, normalizeChildrenOrder } from './tree-integrity'
import { now } from '@shared/time'

/**
 * Decide whether the remote side's children order of a folder wins.
 *
 * The newer `orderUpdatedAt` wins; a missing value counts as older than any
 * value. When both are equal or both absent, the old rule applies: the side
 * whose folder record has the later `updatedAt`, local on a tie, and the
 * remote side when only it knows the folder.
 */
function preferRemoteOrder(l: Folder | undefined, r: Folder | undefined): boolean {
  const lT = l?.orderUpdatedAt
  const rT = r?.orderUpdatedAt
  if (lT !== rT) {
    if (lT === undefined) return true
    if (rT === undefined) return false
    return rT > lT
  }
  if (l && r) return r.updatedAt > l.updatedAt
  return r !== undefined && l === undefined
}

/** Later of two optional ISO timestamps (`undefined` when both are absent). */
function laterOf(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined) return b
  if (b === undefined) return a
  return a >= b ? a : b
}

/**
 * Merges two vault payloads using Last-Write-Wins (LWW) with tombstones.
 *
 * Conflict resolution rules:
 * 1. For each item (folder or bookmark), if it exists in both payloads,
 *    keep the one with the later `updatedAt` timestamp (local on a tie).
 * 2. If an item is deleted (`deletedAt !== null`) and it's the latest write,
 *    it remains deleted.
 * 3. Each folder's children order comes from the side with the newer
 *    `orderUpdatedAt` (see `preferRemoteOrder`); ids only the other side
 *    lists are inserted at the top. The merged folder keeps the later
 *    `orderUpdatedAt` of both sides.
 * 4. Orphans and parent-pointer cycles are repaired, then
 *    `normalizeChildrenOrder` makes every order agree with the merged parent
 *    pointers: each live item appears exactly once, in its parent's order.
 * 5. Merged payload gets `dbVersion = max(local.dbVersion, remote.dbVersion) + 1`.
 */
export function mergeVaults(local: VaultPayload, remote: VaultPayload): VaultPayload {
  const rootFolderId = local.rootFolderId
  const timestamp = now()

  const localFolders = new Map(local.folders.map((f) => [f.id, f]))
  const remoteFolders = new Map(remote.folders.map((f) => [f.id, f]))
  const localBookmarks = new Map(local.bookmarks.map((b) => [b.id, b]))
  const remoteBookmarks = new Map(remote.bookmarks.map((b) => [b.id, b]))

  const mergedFolders = new Map<string, Folder>()
  const mergedBookmarks = new Map<string, Bookmark>()

  // 1. Process Folders
  const allFolderIds = new Set([...localFolders.keys(), ...remoteFolders.keys()])
  for (const id of allFolderIds) {
    const l = localFolders.get(id)
    const r = remoteFolders.get(id)

    if (l && r) {
      const winner = l.updatedAt >= r.updatedAt ? l : r
      const orderUpdatedAt = laterOf(l.orderUpdatedAt, r.orderUpdatedAt)
      mergedFolders.set(
        id,
        orderUpdatedAt === winner.orderUpdatedAt ? winner : { ...winner, orderUpdatedAt },
      )
    } else if (l) {
      mergedFolders.set(id, l)
    } else if (r) {
      mergedFolders.set(id, r)
    }
  }

  // 2. Process Bookmarks
  const allBookmarkIds = new Set([...localBookmarks.keys(), ...remoteBookmarks.keys()])
  for (const id of allBookmarkIds) {
    const l = localBookmarks.get(id)
    const r = remoteBookmarks.get(id)

    if (l && r) {
      mergedBookmarks.set(id, l.updatedAt >= r.updatedAt ? l : r)
    } else if (l) {
      mergedBookmarks.set(id, l)
    } else if (r) {
      mergedBookmarks.set(id, r)
    }
  }

  // 3. Reconcile Children Order (per folder: choose the newer order as base)
  const mergedChildrenOrderMap = new Map<string, string[]>()
  const allParentIds = new Set([
    ...Object.keys(local.childrenOrder),
    ...Object.keys(remote.childrenOrder),
  ])

  const validIds = new Set([...allFolderIds, ...allBookmarkIds])

  for (const parentId of allParentIds) {
    const lOrder = local.childrenOrder[parentId] ?? []
    const rOrder = remote.childrenOrder[parentId] ?? []

    const preferRemote = preferRemoteOrder(localFolders.get(parentId), remoteFolders.get(parentId))
    const preferred = preferRemote ? rOrder : lOrder
    const other = preferRemote ? lOrder : rOrder

    mergedChildrenOrderMap.set(parentId, reconcileOrders(preferred, other, validIds))
  }

  // 4. Integrity Checks
  // Repair orphans (modifies maps in-place)
  repairOrphans(mergedFolders, mergedBookmarks, mergedChildrenOrderMap, rootFolderId)

  // Cycle detection and repair: break a cycle by reparenting to root. The
  // order of root is fixed up by the normalization below.
  for (const folder of mergedFolders.values()) {
    if (folder.id === rootFolderId) continue
    if (folder.deletedAt !== null) continue
    if (folder.parentId && detectCycle(mergedFolders, folder.id, folder.parentId)) {
      mergedFolders.set(folder.id, {
        ...folder,
        parentId: rootFolderId,
        updatedAt: timestamp,
      })
    }
  }

  // 5. Make every order agree with the merged parent pointers (drops items
  // moved elsewhere, tombstoned or unknown ids, and the orders of tombstoned
  // folders; adds live children that no order lists).
  const normalized = normalizeChildrenOrder(mergedFolders, mergedBookmarks, mergedChildrenOrderMap)

  const childrenOrder: Record<string, string[]> = {}
  for (const [id, order] of normalized) {
    childrenOrder[id] = order
  }

  return {
    rootFolderId,
    dbVersion: Math.max(local.dbVersion, remote.dbVersion) + 1,
    schemaVersion: local.schemaVersion,
    lastWriterDeviceId: local.lastWriterDeviceId,
    folders: [...mergedFolders.values()],
    bookmarks: [...mergedBookmarks.values()],
    childrenOrder,
  }
}
