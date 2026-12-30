import { create } from 'zustand'
import { VaultPayload } from '../core/data/types'
import { SESSION_ACTIVE_FOLDER_ID } from '../shared/constants'

export type SessionStatus = 'locked' | 'unlocked' | 'loading'

/**
 * Mirrors the active folder ID into `chrome.storage.session` so the
 * background's context-menu capture targets the same destination as the
 * TopBar "+ Bookmark" button. `storage.session` is memory-backed, so this
 * never persists to disk. No-op outside the extension (unit tests under Node).
 */
export function mirrorActiveFolderId(id: string | null): void {
  if (typeof chrome === 'undefined' || !chrome.storage?.session) return
  if (id === null) {
    void chrome.storage.session.remove(SESSION_ACTIVE_FOLDER_ID)
  } else {
    void chrome.storage.session.set({ [SESSION_ACTIVE_FOLDER_ID]: id })
  }
}

export interface Toast {
  id: string
  message: string
  type: 'success' | 'error' | 'info'
}

/** An error shown on the lock screen (unlock, create, restore). */
export interface UnlockError {
  message: string
  /** `corrupt` adds the "reset the vault in Options" hint. */
  kind: 'password' | 'corrupt' | 'other'
}

/** The last failed sync, shown in the status footer (and the key recovery dialog). */
export interface SyncError {
  /** Raw error code from the background, e.g. `KEY_ROTATED`. */
  code: string | null
  /** User-facing text (from `syncErrorMessage`). */
  message: string
}

/** State and actions of the UI's Zustand store (`useStore`). */
export interface VaultStore {
  // Session state
  status: SessionStatus
  isFirstRun: boolean
  /** Lock-screen error. Transient action errors are toasts, never stored here. */
  unlockError: UnlockError | null
  /** Last sync failure; cleared by a successful sync and on lock. */
  syncError: SyncError | null
  lastSyncAt: string | null
  isSyncing: boolean
  syncProgress: { status: string; progress?: number } | null
  toasts: Toast[]
  /** Increments after every completed sync, so settings readers (sync_metadata) refetch. */
  syncGeneration: number

  // Vault data (mirrored from the background session host)
  vault: VaultPayload | null
  expandedFolderIds: Set<string>
  /** The folder currently designated as the destination for new bookmarks/folders from the TopBar.
   * `null` means "root" (the default state). Ephemeral — resets on vault lock.
   * Mirrored into `chrome.storage.session` for the background's context-menu capture. */
  activeFolderId: string | null

  // Multi-selection state (for bulk move/delete and batch open)
  /** Set of item IDs (bookmarks and folders) currently selected. */
  organizeSelectedIds: Set<string>
  /** ID of the most recently clicked and opened bookmark (used to avoid duplicate open when range selecting). */
  lastOpenedBookmarkId: string | null

  // Search state
  searchQuery: string
  searchResults: { bookmarks: string[]; folders: string[] } | null
  isSearching: boolean
  lastMutationId: string | null

  // Actions
  setStatus: (status: SessionStatus) => void
  setVault: (vault: VaultPayload | null) => void
  setFirstRun: (isFirstRun: boolean) => void
  setUnlockError: (error: UnlockError | null) => void
  setSyncError: (error: SyncError | null) => void
  setLastSyncAt: (lastSyncAt: string | null) => void
  setIsSyncing: (isSyncing: boolean) => void
  setSyncProgress: (progress: { status: string; progress?: number } | null) => void
  bumpSyncGeneration: () => void
  addToast: (message: string, type: 'success' | 'error' | 'info') => void
  removeToast: (id: string) => void
  toggleFolderExpanded: (folderId: string) => void
  setFolderExpanded: (folderId: string, expanded: boolean) => void
  setActiveFolderId: (id: string | null) => void
  toggleOrganizeItem: (id: string) => void
  addOrganizeItems: (ids: string[]) => void
  setSelectedItems: (ids: string[]) => void
  clearOrganizeSelection: () => void
  selectAllOrganize: (ids: string[]) => void
  setLastOpenedBookmarkId: (id: string | null) => void
  setSearchQuery: (query: string) => void
  setSearchResults: (results: { bookmarks: string[]; folders: string[] } | null) => void
  setIsSearching: (isSearching: boolean) => void
  setLastMutationId: (id: string | null) => void
  /**
   * Wipes everything that belongs to an unlocked session: the decrypted vault,
   * expansion, active folder, selection, search, last-opened id, sync state and
   * errors. Called on every transition to locked (any message, app window and
   * options page alike). Keeps `isFirstRun`, `lastSyncAt` and toasts.
   */
  reset: () => void
}

export const useStore = create<VaultStore>((set) => ({
  status: 'loading',
  isFirstRun: false,
  unlockError: null,
  syncError: null,
  lastSyncAt: null,
  isSyncing: false,
  syncProgress: null,
  toasts: [],
  syncGeneration: 0,
  vault: null,
  expandedFolderIds: new Set<string>(),
  activeFolderId: null,
  organizeSelectedIds: new Set<string>(),
  lastOpenedBookmarkId: null,
  searchQuery: '',
  searchResults: null,
  isSearching: false,
  lastMutationId: null,

  setStatus: (status) => set({ status }),
  setVault: (vault) => set({ vault }),
  setFirstRun: (isFirstRun) => set({ isFirstRun }),
  setUnlockError: (unlockError) => set({ unlockError }),
  setSyncError: (syncError) => set({ syncError }),
  setLastSyncAt: (lastSyncAt) => set({ lastSyncAt }),
  setIsSyncing: (isSyncing) => set({ isSyncing }),
  setSyncProgress: (syncProgress) => set({ syncProgress }),
  bumpSyncGeneration: () => set((state) => ({ syncGeneration: state.syncGeneration + 1 })),
  addToast: (message, type) =>
    set((state) => ({
      toasts: [...state.toasts, { id: Math.random().toString(36).slice(2, 11), message, type }],
    })),
  removeToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),
  toggleFolderExpanded: (folderId) =>
    set((state) => {
      const next = new Set(state.expandedFolderIds)
      if (next.has(folderId)) {
        next.delete(folderId)
      } else {
        next.add(folderId)
      }
      return { expandedFolderIds: next }
    }),
  setFolderExpanded: (folderId, expanded) =>
    set((state) => {
      if (state.expandedFolderIds.has(folderId) === expanded) return {}
      const next = new Set(state.expandedFolderIds)
      if (expanded) next.add(folderId)
      else next.delete(folderId)
      return { expandedFolderIds: next }
    }),
  setActiveFolderId: (activeFolderId) => {
    mirrorActiveFolderId(activeFolderId)
    set({ activeFolderId })
  },
  toggleOrganizeItem: (id) =>
    set((state) => {
      const next = new Set(state.organizeSelectedIds)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return { organizeSelectedIds: next }
    }),
  addOrganizeItems: (ids) =>
    set((state) => {
      const next = new Set(state.organizeSelectedIds)
      for (const id of ids) next.add(id)
      return { organizeSelectedIds: next }
    }),
  setSelectedItems: (ids) => set({ organizeSelectedIds: new Set(ids) }),
  clearOrganizeSelection: () => set({ organizeSelectedIds: new Set<string>() }),
  selectAllOrganize: (ids) => set({ organizeSelectedIds: new Set(ids) }),
  setLastOpenedBookmarkId: (lastOpenedBookmarkId) => set({ lastOpenedBookmarkId }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setSearchResults: (searchResults) => set({ searchResults }),
  setIsSearching: (isSearching) => set({ isSearching }),
  setLastMutationId: (lastMutationId) => set({ lastMutationId }),
  reset: () => {
    mirrorActiveFolderId(null)
    set({
      status: 'locked',
      vault: null,
      unlockError: null,
      syncError: null,
      isSyncing: false,
      syncProgress: null,
      expandedFolderIds: new Set<string>(),
      activeFolderId: null,
      organizeSelectedIds: new Set<string>(),
      lastOpenedBookmarkId: null,
      searchQuery: '',
      searchResults: null,
      isSearching: false,
      lastMutationId: null,
    })
  },
}))
