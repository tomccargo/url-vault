import type { Folder, Bookmark, VaultPayload, TreeItem } from './types'
import { insertAtPosition, removeFromOrder, moveWithinOrder } from './ordering'
import { detectCycle, repairOrphans, normalizeChildrenOrder } from './tree-integrity'
import { isAllowedBookmarkUrl } from './url-policy'
import { uuid } from '@shared/uuid'
import { now } from '@shared/time'
import { SCHEMA_VERSION } from '@shared/constants'

/**
 * Normalize a URL by prepending protocol if missing, converting host and protocol
 * to lowercase, stripping trailing pathname slash, and converting everything to lowercase.
 */
export function normalizeUrl(urlStr: string): string {
  let url = urlStr.trim()
  if (!/^https?:\/\//i.test(url)) {
    url = 'https://' + url
  }
  try {
    const urlObj = new URL(url)
    let pathname = urlObj.pathname
    if (pathname.endsWith('/') && pathname.length > 1) {
      pathname = pathname.slice(0, -1)
    }
    return `${urlObj.protocol}//${urlObj.host}${pathname}${urlObj.search}`.toLowerCase()
  } catch {
    return urlStr.trim().toLowerCase()
  }
}

/**
 * In-memory normalized model of the vault.
 * All mutations update `updatedAt` and bump `dbVersion`.
 */
export class VaultModel {
  foldersById: Map<string, Folder>
  bookmarksById: Map<string, Bookmark>
  childrenOrderByFolderId: Map<string, string[]>
  rootFolderId: string
  dbVersion: number
  schemaVersion: number
  lastWriterDeviceId: string
  /** Lazy duplicate-check cache of `parentFolderId + '\n' + normalizedUrl` keys. */
  private folderUrlKeys: Set<string> | null = null

  constructor(opts: {
    rootFolderId: string
    dbVersion: number
    schemaVersion: number
    lastWriterDeviceId: string
    foldersById?: Map<string, Folder>
    bookmarksById?: Map<string, Bookmark>
    childrenOrderByFolderId?: Map<string, string[]>
  }) {
    this.rootFolderId = opts.rootFolderId
    this.dbVersion = opts.dbVersion
    this.schemaVersion = opts.schemaVersion
    this.lastWriterDeviceId = opts.lastWriterDeviceId
    this.foldersById = opts.foldersById ?? new Map()
    this.bookmarksById = opts.bookmarksById ?? new Map()
    this.childrenOrderByFolderId = opts.childrenOrderByFolderId ?? new Map()
    this.folderUrlKeys = null
  }

  // ---- Factory ----

  /** Create an empty vault with a root folder. */
  static createEmpty(deviceId: string): VaultModel {
    const rootId = uuid()
    const timestamp = now()
    const root: Folder = {
      id: rootId,
      parentId: null,
      name: 'Root',
      createdAt: timestamp,
      updatedAt: timestamp,
      deletedAt: null,
    }
    const foldersById = new Map([[rootId, root]])
    const childrenOrderByFolderId = new Map<string, string[]>([[rootId, []]])

    return new VaultModel({
      rootFolderId: rootId,
      dbVersion: 1,
      schemaVersion: SCHEMA_VERSION,
      lastWriterDeviceId: deviceId,
      foldersById,
      bookmarksById: new Map(),
      childrenOrderByFolderId,
    })
  }

  /**
   * Reconstruct a VaultModel from a deserialized VaultPayload.
   *
   * The children orders are normalized against the parent pointers
   * (`normalizeChildrenOrder`), so a payload damaged by the old order-union
   * merge (an item listed in two folders, or in a folder it no longer
   * belongs to) heals on load. Every live folder gets an order entry.
   * Bookmarks with URLs the current policy would reject still load.
   */
  static fromPayload(payload: VaultPayload): VaultModel {
    const foldersById = new Map<string, Folder>()
    for (const f of payload.folders) {
      foldersById.set(f.id, f)
    }

    const bookmarksById = new Map<string, Bookmark>()
    for (const b of payload.bookmarks) {
      bookmarksById.set(b.id, b)
    }

    const rawOrder = new Map<string, string[]>()
    for (const [folderId, order] of Object.entries(payload.childrenOrder ?? {})) {
      if (Array.isArray(order)) rawOrder.set(folderId, order)
    }

    const childrenOrderByFolderId = normalizeChildrenOrder(foldersById, bookmarksById, rawOrder)

    return new VaultModel({
      rootFolderId: payload.rootFolderId,
      dbVersion: payload.dbVersion,
      schemaVersion: payload.schemaVersion,
      lastWriterDeviceId: payload.lastWriterDeviceId,
      foldersById,
      bookmarksById,
      childrenOrderByFolderId,
    })
  }

  /** Serialize to a plain VaultPayload. */
  toPayload(): VaultPayload {
    const childrenOrder: Record<string, string[]> = {}
    for (const [folderId, order] of this.childrenOrderByFolderId) {
      childrenOrder[folderId] = order
    }

    return {
      rootFolderId: this.rootFolderId,
      dbVersion: this.dbVersion,
      schemaVersion: this.schemaVersion,
      lastWriterDeviceId: this.lastWriterDeviceId,
      folders: [...this.foldersById.values()],
      bookmarks: [...this.bookmarksById.values()],
      childrenOrder,
    }
  }

  // ---- Private helpers ----

  private static urlKey(parentFolderId: string, normalizedUrl: string): string {
    return `${parentFolderId}\n${normalizedUrl}`
  }

  private getFolderUrlKeys(): Set<string> {
    if (this.folderUrlKeys === null) {
      this.folderUrlKeys = new Set()
      for (const b of this.bookmarksById.values()) {
        if (b.deletedAt === null && !this.isAncestorDeleted(b.parentFolderId)) {
          this.folderUrlKeys.add(VaultModel.urlKey(b.parentFolderId, normalizeUrl(b.url)))
        }
      }
    }
    return this.folderUrlKeys
  }

  private bump(): void {
    this.dbVersion++
  }

  /**
   * Replace a folder's children order and record when it changed
   * (`orderUpdatedAt`), so the merge can prefer the newer order. The folder's
   * own `updatedAt` is left alone: a reorder must not win over a concurrent
   * rename.
   */
  private setOrder(folderId: string, order: string[], timestamp: string): void {
    this.childrenOrderByFolderId.set(folderId, order)
    const folder = this.foldersById.get(folderId)
    if (folder) {
      this.foldersById.set(folderId, { ...folder, orderUpdatedAt: timestamp })
    }
  }

  // ---- Bookmark CRUD ----

  /**
   * Create a new bookmark and insert it into the parent folder's children order
   * (at the top / index 0 by default, or at `index` when specified).
   * Defaults to root if `parentFolderId` is omitted.
   * @throws if the parent folder does not exist
   * @throws `DUPLICATE_CAPTURE:<folderName>` if a non-deleted bookmark with the
   *   same normalized URL already exists in the destination folder (the same
   *   URL is allowed in different folders)
   * @throws `INVALID_URL` if the URL is not a well-formed http(s) URL
   *   (see `isAllowedBookmarkUrl`)
   */
  addBookmark(data: {
    url: string
    title: string
    parentFolderId?: string
    tags?: string[]
    notes?: string
    index?: number
  }): Bookmark {
    if (!isAllowedBookmarkUrl(data.url)) {
      throw new Error('INVALID_URL')
    }
    const parentFolderId = data.parentFolderId ?? this.rootFolderId
    if (!this.foldersById.has(parentFolderId)) {
      throw new Error(`Parent folder ${parentFolderId} does not exist`)
    }

    // Duplicate check scoped to the destination folder: the same normalized URL
    // may live in different folders, but not twice in the same one (this still
    // catches double-captures, which always target a single folder).
    const normalizedNew = normalizeUrl(data.url)
    if (this.getFolderUrlKeys().has(VaultModel.urlKey(parentFolderId, normalizedNew))) {
      const parentFolder = this.foldersById.get(parentFolderId)
      throw new Error(`DUPLICATE_CAPTURE:${parentFolder ? parentFolder.name : 'Root'}`)
    }

    const timestamp = now()
    const bookmark: Bookmark = {
      id: uuid(),
      parentFolderId,
      url: data.url,
      title: data.title,
      tags: data.tags ?? [],
      notes: data.notes ?? '',
      createdAt: timestamp,
      updatedAt: timestamp,
      deletedAt: null,
    }

    this.bookmarksById.set(bookmark.id, bookmark)

    const order = this.childrenOrderByFolderId.get(parentFolderId) ?? []
    const index = data.index ?? 0
    this.setOrder(parentFolderId, insertAtPosition(order, bookmark.id, index), timestamp)

    if (this.folderUrlKeys) {
      this.folderUrlKeys.add(VaultModel.urlKey(parentFolderId, normalizedNew))
    }

    this.bump()
    return bookmark
  }

  /**
   * Update mutable fields of an existing bookmark and bump `updatedAt`.
   * @throws if the bookmark is not found or has been deleted
   * @throws `INVALID_URL` if `data.url` is given and is not a well-formed
   *   http(s) URL (see `isAllowedBookmarkUrl`)
   */
  updateBookmark(
    id: string,
    data: Partial<Pick<Bookmark, 'url' | 'title' | 'tags' | 'notes'>>,
  ): Bookmark {
    if (data.url !== undefined && !isAllowedBookmarkUrl(data.url)) {
      throw new Error('INVALID_URL')
    }
    const existing = this.bookmarksById.get(id)
    if (!existing) throw new Error(`Bookmark ${id} not found`)
    if (existing.deletedAt !== null) throw new Error(`Bookmark ${id} is deleted`)

    const updated: Bookmark = {
      ...existing,
      ...data,
      updatedAt: now(),
    }
    this.bookmarksById.set(id, updated)
    this.folderUrlKeys = null
    this.bump()
    return updated
  }

  /**
   * Tombstone a bookmark by setting `deletedAt` and remove it from its
   * parent folder's children order.
   * @throws if the bookmark is not found
   */
  deleteBookmark(id: string): void {
    const existing = this.bookmarksById.get(id)
    if (!existing) throw new Error(`Bookmark ${id} not found`)

    const timestamp = now()
    this.bookmarksById.set(id, {
      ...existing,
      deletedAt: timestamp,
      updatedAt: timestamp,
    })

    // Remove from parent's children order
    const order = this.childrenOrderByFolderId.get(existing.parentFolderId)
    if (order) {
      this.setOrder(existing.parentFolderId, removeFromOrder(order, id), timestamp)
    }

    this.folderUrlKeys = null
    this.bump()
  }

  // ---- Folder CRUD ----

  /**
   * Create a new folder and insert it into the parent folder's children order
   * (at the top / index 0 by default, or at `index` when specified).
   * Defaults to root if `parentId` is omitted.
   * @throws if the parent folder does not exist
   */
  addFolder(data: { name: string; parentId?: string; index?: number }): Folder {
    const parentId = data.parentId ?? this.rootFolderId
    if (!this.foldersById.has(parentId)) {
      throw new Error(`Parent folder ${parentId} does not exist`)
    }

    const timestamp = now()
    const folder: Folder = {
      id: uuid(),
      parentId,
      name: data.name,
      createdAt: timestamp,
      updatedAt: timestamp,
      deletedAt: null,
    }

    this.foldersById.set(folder.id, folder)
    this.childrenOrderByFolderId.set(folder.id, [])

    const order = this.childrenOrderByFolderId.get(parentId) ?? []
    const index = data.index ?? 0
    this.setOrder(parentId, insertAtPosition(order, folder.id, index), timestamp)

    this.bump()
    return folder
  }

  /**
   * Rename an existing folder.
   * @throws if the folder is not found, has been deleted, or is the root folder
   */
  updateFolder(id: string, data: { name: string }): Folder {
    const existing = this.foldersById.get(id)
    if (!existing) throw new Error(`Folder ${id} not found`)
    if (existing.deletedAt !== null) throw new Error(`Folder ${id} is deleted`)
    if (id === this.rootFolderId) throw new Error('Cannot rename root folder')

    const updated: Folder = {
      ...existing,
      name: data.name,
      updatedAt: now(),
    }
    this.foldersById.set(id, updated)
    this.bump()
    return updated
  }

  /**
   * Tombstone a folder by setting `deletedAt` and remove it from its parent's
   * children order. Descendants are implicitly deleted via ancestor tombstone
   * semantics — no individual tombstones are set on them.
   * @throws if `id` is the root folder or is not found
   */
  deleteFolder(id: string): void {
    if (id === this.rootFolderId) throw new Error('Cannot delete root folder')
    const existing = this.foldersById.get(id)
    if (!existing) throw new Error(`Folder ${id} not found`)

    const timestamp = now()

    // Tombstone the folder (implicit ancestor deletion handles descendants)
    this.foldersById.set(id, {
      ...existing,
      deletedAt: timestamp,
      updatedAt: timestamp,
    })

    // Remove from parent's children order
    if (existing.parentId) {
      const order = this.childrenOrderByFolderId.get(existing.parentId)
      if (order) {
        this.setOrder(existing.parentId, removeFromOrder(order, id), timestamp)
      }
    }

    this.folderUrlKeys = null
    this.bump()
  }

  // ---- Move ----

  /**
   * Move a bookmark or folder to a different parent folder.
   * Updates the source and destination children order arrays and the item's
   * own `parentId` / `parentFolderId` field.
   * @throws if the item or target folder is not found, or if the move would
   *         create a cycle (folder moved into its own descendant)
   */
  moveItem(itemId: string, newParentId: string, index?: number): void {
    const folder = this.foldersById.get(itemId)
    const bookmark = this.bookmarksById.get(itemId)

    if (!folder && !bookmark) throw new Error(`Item ${itemId} not found`)
    if (!this.foldersById.has(newParentId)) {
      throw new Error(`Target folder ${newParentId} does not exist`)
    }

    const timestamp = now()

    if (folder) {
      if (folder.id === this.rootFolderId) {
        throw new Error('Cannot move root folder')
      }
      if (detectCycle(this.foldersById, folder.id, newParentId)) {
        throw new Error('Move would create a cycle')
      }

      // Update parentId first, so the order updates below (which touch the
      // parents' orderUpdatedAt) cannot be overwritten by a stale copy.
      this.foldersById.set(itemId, {
        ...folder,
        parentId: newParentId,
        updatedAt: timestamp,
      })
      this.moveInOrders(itemId, folder.parentId!, newParentId, index, timestamp)
    } else if (bookmark) {
      this.moveInOrders(itemId, bookmark.parentFolderId, newParentId, index, timestamp)

      // Update parentFolderId
      this.bookmarksById.set(itemId, {
        ...bookmark,
        parentFolderId: newParentId,
        updatedAt: timestamp,
      })
    }

    this.folderUrlKeys = null
    this.bump()
  }

  /** Remove `itemId` from the old parent's order and insert it into the new one. */
  private moveInOrders(
    itemId: string,
    oldParentId: string,
    newParentId: string,
    index: number | undefined,
    timestamp: string,
  ): void {
    const oldOrder = this.childrenOrderByFolderId.get(oldParentId) ?? []
    this.setOrder(oldParentId, removeFromOrder(oldOrder, itemId), timestamp)

    const newOrder = this.childrenOrderByFolderId.get(newParentId) ?? []
    const insertIdx = index ?? newOrder.length
    this.setOrder(newParentId, insertAtPosition(newOrder, itemId, insertIdx), timestamp)
  }

  /**
   * Reorder an item within its current parent folder. Records the change in
   * the parent's `orderUpdatedAt` (not its `updatedAt`) so the new order
   * propagates through sync.
   */
  reorderItem(itemId: string, newIndex: number): void {
    const folder = this.foldersById.get(itemId)
    const bookmark = this.bookmarksById.get(itemId)
    if (!folder && !bookmark) throw new Error(`Item ${itemId} not found`)

    const parentId = folder ? folder.parentId! : bookmark!.parentFolderId

    const order = this.childrenOrderByFolderId.get(parentId)
    if (!order || !order.includes(itemId)) {
      throw new Error(`Item ${itemId} not in parent order`)
    }

    this.setOrder(parentId, moveWithinOrder(order, itemId, newIndex), now())
    this.bump()
  }

  // ---- Queries ----

  /**
   * Get the ordered children of a folder (non-deleted only). Defensive
   * against damaged orders: an id is returned only once, and only when its
   * parent pointer names this folder.
   */
  getChildren(folderId: string): TreeItem[] {
    const order = this.childrenOrderByFolderId.get(folderId) ?? []
    const result: TreeItem[] = []
    const seen = new Set<string>()

    for (const childId of order) {
      if (seen.has(childId)) continue
      const folder = this.foldersById.get(childId)
      if (folder) {
        if (folder.deletedAt === null && folder.parentId === folderId && childId !== folderId) {
          result.push(folder)
          seen.add(childId)
        }
        continue
      }
      const bookmark = this.bookmarksById.get(childId)
      if (bookmark && bookmark.deletedAt === null && bookmark.parentFolderId === folderId) {
        result.push(bookmark)
        seen.add(childId)
      }
    }

    return result
  }

  /** Get ancestors of an item from immediate parent up to (but not including) root. */
  getAncestors(itemId: string): Folder[] {
    const ancestors: Folder[] = []
    const folder = this.foldersById.get(itemId)
    const bookmark = this.bookmarksById.get(itemId)

    let parentId: string | null = folder
      ? folder.parentId
      : bookmark
        ? bookmark.parentFolderId
        : null

    const visited = new Set<string>()
    while (parentId !== null) {
      if (visited.has(parentId)) break // safety
      visited.add(parentId)

      const parent = this.foldersById.get(parentId)
      if (!parent) break
      ancestors.push(parent)
      parentId = parent.parentId
    }

    return ancestors
  }

  /** Basic substring search across non-deleted bookmarks and folders. */
  search(query: string): TreeItem[] {
    const q = query.toLowerCase()
    const results: TreeItem[] = []

    for (const bookmark of this.bookmarksById.values()) {
      if (bookmark.deletedAt !== null) continue
      if (this.isAncestorDeleted(bookmark.parentFolderId)) continue
      if (
        bookmark.title.toLowerCase().includes(q) ||
        bookmark.url.toLowerCase().includes(q) ||
        bookmark.tags.some((t) => t.toLowerCase().includes(q)) ||
        bookmark.notes.toLowerCase().includes(q)
      ) {
        results.push(bookmark)
      }
    }

    for (const folder of this.foldersById.values()) {
      if (folder.deletedAt !== null) continue
      if (folder.parentId && this.isAncestorDeleted(folder.parentId)) continue
      if (folder.name.toLowerCase().includes(q)) {
        results.push(folder)
      }
    }

    return results
  }

  /** Check if any ancestor of the given folder id is deleted (implicit deletion). */
  private isAncestorDeleted(folderId: string): boolean {
    let current: string | null = folderId
    const visited = new Set<string>()
    while (current !== null) {
      if (visited.has(current)) return false // safety
      visited.add(current)
      const folder = this.foldersById.get(current)
      if (!folder) return false
      if (folder.deletedAt !== null) return true
      current = folder.parentId
    }
    return false
  }

  /** Run orphan repair, reparenting orphaned items to root. Returns count of repaired items. */
  repairOrphans(): number {
    const repaired = repairOrphans(
      this.foldersById,
      this.bookmarksById,
      this.childrenOrderByFolderId,
      this.rootFolderId,
    )
    if (repaired > 0) {
      this.folderUrlKeys = null
    }
    return repaired
  }

  /** Count non-deleted bookmarks (excluding those under deleted ancestors). */
  get bookmarkCount(): number {
    let count = 0
    for (const bookmark of this.bookmarksById.values()) {
      if (bookmark.deletedAt !== null) continue
      if (this.isAncestorDeleted(bookmark.parentFolderId)) continue
      count++
    }
    return count
  }

  /** Count non-deleted folders (excluding root and those under deleted ancestors). */
  get folderCount(): number {
    let count = 0
    for (const folder of this.foldersById.values()) {
      if (folder.id === this.rootFolderId) continue
      if (folder.deletedAt !== null) continue
      if (folder.parentId && this.isAncestorDeleted(folder.parentId)) continue
      count++
    }
    return count
  }
}
