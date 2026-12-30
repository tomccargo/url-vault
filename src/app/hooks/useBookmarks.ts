import { useCallback } from 'react'
import { useStore } from '../store'
import { useMessaging } from './useMessaging'
import { useOpenTabs, openResultToast } from './useOpenTabs'
import { Bookmark } from '../../core/data/types'
import { dbg } from '../../shared/debug'
import { openSingleUrl } from '../utils/openTabs'
import { readOpenSettings, resolveNewTab, type OpenGesture } from '../utils/openSettings'
import { resolveBookmarksToOpen } from '../utils/selectionUtils'
import { collectBookmarksRecursively, sampleRandomBookmarks } from '../utils/randomUtils'
import { sendMutation, type MutationOutcome } from '../utils/mutations'
import { rpcErrorDetail } from '../utils/rpcErrors'
import { notifyActivity } from '../utils/activity'
import type { TreeRow } from './useTreeData'

const log = dbg('useBookmarks')

/** Options for {@link useBookmarks}' `openBookmark`. */
export interface OpenBookmarkOptions {
  /** How the user asked to open it; decides new tab vs current tab. Default `plain`. */
  gesture?: OpenGesture
  /** Overrides the "Always open in Incognito" preference. */
  incognito?: boolean
}

/**
 * Exposes bookmark CRUD and move operations that communicate with the background session host
 * via RPC. Each user-facing mutation updates the Zustand vault state on success and shows a toast.
 *
 * - `createBookmark(parentId, data, index?)` — add a bookmark under the given folder,
 *   optionally at a specific position in the parent's children order (inserted at top when omitted)
 * - `updateBookmark(id, data)` — edit URL, title, tags, or notes
 * - `deleteBookmark(id, opts?)` — tombstone the bookmark; pass `{ quiet: true }` to suppress the
 *   toast. Resolves to the {@link MutationOutcome}.
 * - `moveBookmark(id, newParentId, newIndex?)` — reposition bookmark; silent (no toast), resolves
 *   to the {@link MutationOutcome} so drag & drop can roll back and bulk moves can count failures
 * - `openBookmark(bookmark, options)` — open in the last focused normal window (new tab, current
 *   tab, or incognito) following the open preferences; the vault UI stays open
 * - `openSelectedBookmarks(selectedIds, options?)` — batch open selected bookmarks with delay
 * - `openRandomBookmarks(folderId?, count?)` — open N random URLs recursively from location with delay
 */
export function useBookmarks() {
  const setVault = useStore((s) => s.setVault)
  const addToast = useStore((s) => s.addToast)
  const setLastMutationId = useStore((s) => s.setLastMutationId)
  const clearOrganizeSelection = useStore((s) => s.clearOrganizeSelection)
  const { port } = useMessaging()
  const { openUrls } = useOpenTabs()

  const createBookmark = useCallback(
    async (parentId: string, data: Partial<Bookmark>, index?: number) => {
      const outcome = await sendMutation(port, {
        type: 'CREATE',
        target: 'bookmark',
        parentId,
        data: { ...data, index },
      })
      if (outcome.success) {
        setVault(outcome.state)
        if (outcome.affectedId) setLastMutationId(outcome.affectedId)
        addToast('Bookmark created', 'success')
      } else if (outcome.code === 'DUPLICATE_CAPTURE') {
        const folderName = rpcErrorDetail(outcome.cause, 'DUPLICATE_CAPTURE')
        addToast(
          folderName
            ? `Bookmark already exists in folder: ${folderName}`
            : 'Bookmark already exists in this folder',
          'info',
        )
      } else if (outcome.code === 'INVALID_URL') {
        addToast('Only http and https links can be bookmarked', 'error')
      } else {
        log.warn('createBookmark failed, code:', outcome.code)
        addToast('Failed to create bookmark', 'error')
      }
    },
    [port, setVault, addToast, setLastMutationId],
  )

  const updateBookmark = useCallback(
    async (id: string, data: Partial<Bookmark>): Promise<MutationOutcome> => {
      const outcome = await sendMutation(port, { type: 'UPDATE', target: 'bookmark', id, data })
      if (outcome.success) {
        setVault(outcome.state)
        if (outcome.affectedId) setLastMutationId(outcome.affectedId)
        addToast('Bookmark updated', 'success')
      } else if (outcome.code === 'INVALID_URL') {
        addToast('Only http and https links can be bookmarked', 'error')
      } else {
        addToast('Failed to update bookmark', 'error')
      }
      return outcome
    },
    [port, setVault, addToast, setLastMutationId],
  )

  const deleteBookmark = useCallback(
    async (id: string, opts?: { quiet?: boolean }): Promise<MutationOutcome> => {
      const outcome = await sendMutation(port, { type: 'DELETE', target: 'bookmark', id })
      if (outcome.success) {
        setVault(outcome.state)
        if (!opts?.quiet) addToast('Bookmark deleted', 'success')
      } else if (!opts?.quiet) {
        addToast('Failed to delete bookmark', 'error')
      }
      return outcome
    },
    [port, setVault, addToast],
  )

  const moveBookmark = useCallback(
    async (id: string, newParentId: string, newIndex?: number): Promise<MutationOutcome> => {
      const outcome = await sendMutation(port, {
        type: 'MOVE',
        target: 'bookmark',
        id,
        parentId: newParentId,
        newIndex,
      })
      if (outcome.success) setVault(outcome.state)
      return outcome
    },
    [port, setVault],
  )

  const openBookmark = useCallback(
    async (bookmark: Bookmark, options: OpenBookmarkOptions = {}) => {
      notifyActivity()
      useStore.getState().setLastOpenedBookmarkId(bookmark.id)
      const settings = await readOpenSettings(port)
      const result = await openSingleUrl(bookmark.url, {
        incognito: options.incognito ?? settings.incognito,
        newTab: resolveNewTab(options.gesture ?? 'plain', settings),
        background: settings.background,
      })
      // A single successful open needs no toast; report only problems.
      if (result.opened === 0) {
        const toast = openResultToast(result)
        if (toast) addToast(toast.message, toast.type)
      }
    },
    [port, addToast],
  )

  const openSelectedBookmarks = useCallback(
    async (
      selectedIds: Set<string> | string[],
      options: { allRows?: TreeRow[]; excludeOpenedBookmark?: boolean } = {},
    ) => {
      const { vault, lastOpenedBookmarkId } = useStore.getState()
      if (!vault) return

      const excludeId = options.excludeOpenedBookmark ? lastOpenedBookmarkId : null
      const bookmarksToOpen = resolveBookmarksToOpen(selectedIds, vault, options.allRows, excludeId)

      if (bookmarksToOpen.length === 0) {
        addToast('No bookmarks to open', 'info')
        return
      }

      const result = await openUrls(bookmarksToOpen.map((b) => b.url))
      if (result.opened > 0) clearOrganizeSelection()
    },
    [openUrls, addToast, clearOrganizeSelection],
  )

  const openRandomBookmarks = useCallback(
    async (folderId?: string | null, count: number = 10) => {
      const { vault, activeFolderId } = useStore.getState()
      if (!vault) return

      const targetFolderId = folderId ?? activeFolderId ?? vault.rootFolderId
      if (!targetFolderId) return

      const recursiveBookmarks = collectBookmarksRecursively(vault, targetFolderId)
      if (recursiveBookmarks.length === 0) {
        addToast('No bookmarks in this location', 'info')
        return
      }

      const sampled = sampleRandomBookmarks(recursiveBookmarks, count)
      if (sampled.length === 0) return

      const allAvailable = recursiveBookmarks.length < count
      await openUrls(
        sampled.map((b) => b.url),
        (n) =>
          allAvailable
            ? `Opening ${n} tab${n !== 1 ? 's' : ''} (all available)…`
            : `Opening ${n} random tab${n !== 1 ? 's' : ''}…`,
      )
    },
    [openUrls, addToast],
  )

  return {
    createBookmark,
    updateBookmark,
    deleteBookmark,
    moveBookmark,
    openBookmark,
    openSelectedBookmarks,
    openRandomBookmarks,
  }
}
