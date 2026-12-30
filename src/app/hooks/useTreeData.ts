import { useMemo } from 'react'
import { useStore } from '../store'
import { Bookmark, Folder, VaultPayload } from '../../core/data/types'

export interface TreeRow {
  id: string
  type: 'folder' | 'bookmark'
  /** Indentation depth; 0 for children of the root (and for search results). */
  depth: number
  isExpanded: boolean
  data: Folder | Bookmark
  /** Folder this row is rendered under (its parent pointer); the root folder id at depth 0. */
  parentId: string
  /** 1-based position among its rendered siblings (`aria-posinset`). */
  posInSet: number
  /** Number of rendered siblings (`aria-setsize`). */
  setSize: number
}

/**
 * Derives the flat row list. Pure so it can be unit tested; see {@link useTreeData}.
 *
 * Tree mode walks `childrenOrder` from the root depth-first. A child is
 * rendered only under the folder its own parent pointer names, and every id
 * at most once (a visited set), so a damaged order can neither duplicate an
 * item nor recurse forever. Deleted items, and the root itself, are omitted.
 *
 * Search mode lists the matching folders, then bookmarks, flat at depth 0;
 * the root folder is never a result.
 */
export function buildTreeRows(
  vault: VaultPayload | null,
  expandedFolderIds: Set<string>,
  searchQuery: string,
  searchResults: { bookmarks: string[]; folders: string[] } | null,
): TreeRow[] {
  if (!vault) return []

  const folders = vault.folders ?? []
  const bookmarks = vault.bookmarks ?? []
  const childrenOrder = vault.childrenOrder ?? {}
  const rootFolderId = vault.rootFolderId
  const foldersById = new Map(folders.map((f) => [f.id, f]))
  const bookmarksById = new Map(bookmarks.map((b) => [b.id, b]))

  if (searchQuery.trim() !== '' && searchResults) {
    const found: Array<Pick<TreeRow, 'id' | 'type' | 'data' | 'parentId'>> = []
    for (const id of searchResults.folders ?? []) {
      const folder = foldersById.get(id)
      if (folder && !folder.deletedAt && folder.id !== rootFolderId) {
        found.push({ id, type: 'folder', data: folder, parentId: folder.parentId ?? rootFolderId })
      }
    }
    for (const id of searchResults.bookmarks ?? []) {
      const bookmark = bookmarksById.get(id)
      if (bookmark && !bookmark.deletedAt) {
        found.push({ id, type: 'bookmark', data: bookmark, parentId: bookmark.parentFolderId })
      }
    }
    return found.map((r, i) => ({
      ...r,
      depth: 0,
      isExpanded: false,
      posInSet: i + 1,
      setSize: found.length,
    }))
  }

  const result: TreeRow[] = []
  const visited = new Set<string>([rootFolderId])

  const walk = (folderId: string, depth: number) => {
    const children: Array<Folder | Bookmark> = []
    for (const childId of childrenOrder[folderId] ?? []) {
      if (visited.has(childId)) continue
      const folder = foldersById.get(childId)
      if (folder) {
        if (folder.deletedAt || folder.parentId !== folderId) continue
        visited.add(childId)
        children.push(folder)
        continue
      }
      const bookmark = bookmarksById.get(childId)
      if (!bookmark || bookmark.deletedAt || bookmark.parentFolderId !== folderId) continue
      visited.add(childId)
      children.push(bookmark)
    }

    children.forEach((child, i) => {
      const isFolder = foldersById.get(child.id) === child
      const isExpanded = isFolder && expandedFolderIds.has(child.id)
      result.push({
        id: child.id,
        type: isFolder ? 'folder' : 'bookmark',
        depth,
        isExpanded,
        data: child,
        parentId: folderId,
        posInSet: i + 1,
        setSize: children.length,
      })
      if (isExpanded) walk(child.id, depth + 1)
    })
  }

  const root = foldersById.get(rootFolderId)
  if (root && !root.deletedAt) walk(rootFolderId, 0)
  return result
}

/**
 * Derives a flat, ordered list of {@link TreeRow} items from the current vault state
 * (see {@link buildTreeRows}). Subscribes only to the four store slices it reads.
 */
export function useTreeData() {
  const vault = useStore((s) => s.vault)
  const expandedFolderIds = useStore((s) => s.expandedFolderIds)
  const searchQuery = useStore((s) => s.searchQuery)
  const searchResults = useStore((s) => s.searchResults)

  return useMemo(
    () => buildTreeRows(vault, expandedFolderIds, searchQuery, searchResults),
    [vault, expandedFolderIds, searchQuery, searchResults],
  )
}
