import { useEffect, useState, useCallback } from 'react'
import { useStore } from '../store'
import type { VaultPayload } from '../../core/data/types'
import { notifyActivity } from '../utils/activity'

/**
 * Searches the vault locally: live bookmarks (title, URL, tags, notes) and
 * live folders (name) whose ancestors are all live. The root folder is never
 * a result — it has no row actions that could work on it.
 */
export function searchVault(
  vault: VaultPayload,
  query: string,
): { bookmarks: string[]; folders: string[] } {
  const foldersById = new Map(vault.folders.map((f) => [f.id, f]))
  const isAncestorDeleted = (folderId: string | null): boolean => {
    const visited = new Set<string>()
    for (let current = folderId; current !== null;) {
      if (visited.has(current)) return false
      visited.add(current)
      const folder = foldersById.get(current)
      if (!folder) return false
      if (folder.deletedAt !== null) return true
      current = folder.parentId
    }
    return false
  }

  const q = query.toLowerCase()
  const bookmarks: string[] = []
  const folders: string[] = []

  for (const bookmark of vault.bookmarks) {
    if (bookmark.deletedAt !== null) continue
    if (isAncestorDeleted(bookmark.parentFolderId)) continue
    if (
      bookmark.title.toLowerCase().includes(q) ||
      bookmark.url.toLowerCase().includes(q) ||
      bookmark.tags.some((t) => t.toLowerCase().includes(q)) ||
      bookmark.notes.toLowerCase().includes(q)
    ) {
      bookmarks.push(bookmark.id)
    }
  }

  for (const folder of vault.folders) {
    if (folder.deletedAt !== null || folder.id === vault.rootFolderId) continue
    if (isAncestorDeleted(folder.parentId)) continue
    if (folder.name.toLowerCase().includes(q)) folders.push(folder.id)
  }

  return { bookmarks, folders }
}

/**
 * Hook for managing search state and debouncing ({@link searchVault} runs 200 ms
 * after the last keystroke). Typing reports user activity.
 */
export function useSearch() {
  const searchQuery = useStore((s) => s.searchQuery)
  const setSearchQuery = useStore((s) => s.setSearchQuery)
  const setSearchResults = useStore((s) => s.setSearchResults)
  const setIsSearching = useStore((s) => s.setIsSearching)
  const vault = useStore((s) => s.vault)

  const [localQuery, setLocalQueryState] = useState(searchQuery)

  const setLocalQuery = useCallback((query: string) => {
    notifyActivity()
    setLocalQueryState(query)
  }, [])

  const performSearch = useCallback(
    (query: string) => {
      if (query.trim() === '' || !vault) {
        setSearchResults(null)
        setIsSearching(false)
        return
      }
      setIsSearching(true)
      setSearchResults(searchVault(vault, query))
      setIsSearching(false)
    },
    [vault, setSearchResults, setIsSearching],
  )

  // Update store and trigger search with debounce
  useEffect(() => {
    setSearchQuery(localQuery)
    const timeout = setTimeout(() => {
      performSearch(localQuery)
    }, 200)

    return () => clearTimeout(timeout)
  }, [localQuery, setSearchQuery, performSearch])

  const clearSearch = useCallback(() => {
    setLocalQueryState('')
    setSearchQuery('')
    setSearchResults(null)
    setIsSearching(false)
  }, [setSearchQuery, setSearchResults, setIsSearching])

  return {
    localQuery,
    setLocalQuery,
    clearSearch,
  }
}
