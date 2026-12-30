/**
 * Core data types for the URL Vault data model.
 *
 * All timestamps are ISO 8601 strings.
 * All ids are UUID v4 strings.
 */

/** A folder in the bookmark hierarchy. */
export interface Folder {
  id: string
  parentId: string | null // null only for root
  name: string
  createdAt: string
  updatedAt: string
  deletedAt: string | null
  /**
   * When this folder's children order last changed (add, move, delete or
   * reorder of a direct child). Separate from `updatedAt` so a reorder does
   * not win over a concurrent rename in the merge. Absent in data written
   * before this field existed, which the merge treats as older than any value.
   */
  orderUpdatedAt?: string
}

/** A bookmark entry. */
export interface Bookmark {
  id: string
  parentFolderId: string
  url: string
  title: string
  tags: string[]
  notes: string
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

/**
 * The plaintext vault payload stored inside the encrypted snapshot.
 * childrenOrder maps each folder id to an ordered array of child ids
 * (both folders and bookmarks interleaved).
 */
export interface VaultPayload {
  rootFolderId: string
  dbVersion: number
  schemaVersion: number
  lastWriterDeviceId: string
  folders: Folder[]
  bookmarks: Bookmark[]
  childrenOrder: Record<string, string[]>
}

/** Metadata tracking cloud sync state. */
export interface SyncMetadata {
  provider: 'drive'
  remoteFileId: string
  lastRemoteToken: string
  lastSyncAt: string | null
  lastSyncedDbVersion: number
}

/** Union type for items that live in the tree. */
export type TreeItem = Folder | Bookmark

/** Discriminator: returns true if the item is a Bookmark. */
export function isBookmark(item: TreeItem): item is Bookmark {
  return 'url' in item
}

/** Discriminator: returns true if the item is a Folder. */
export function isFolder(item: TreeItem): item is Folder {
  return 'parentId' in item && !('url' in item)
}
