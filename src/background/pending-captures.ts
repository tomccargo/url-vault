import { SETTING_PENDING_BOOKMARKS } from '../shared/constants'

/** A context-menu capture made while the vault was locked. */
export interface PendingCapture {
  url: string
  title: string
  timestamp: number
}

/**
 * Storage of the locked-capture queue. The production store wraps
 * `chrome.storage.session` (memory-only: plaintext never touches disk, and the
 * queue does not survive a browser restart). `VaultSession` is the only
 * writer and runs every read-modify-write through its exclusive queue, so the
 * store itself needs no locking.
 */
export interface PendingCaptureStore {
  get(): Promise<PendingCapture[]>
  set(items: PendingCapture[]): Promise<void>
  clear(): Promise<void>
}

/** `PendingCaptureStore` backed by `chrome.storage.session`. */
export function createChromePendingCaptureStore(): PendingCaptureStore {
  return {
    async get() {
      const result = await chrome.storage.session.get(SETTING_PENDING_BOOKMARKS)
      const items = result[SETTING_PENDING_BOOKMARKS]
      return Array.isArray(items) ? (items as PendingCapture[]) : []
    },
    async set(items) {
      await chrome.storage.session.set({ [SETTING_PENDING_BOOKMARKS]: items })
    },
    async clear() {
      await chrome.storage.session.remove(SETTING_PENDING_BOOKMARKS)
    },
  }
}

/** In-memory `PendingCaptureStore` for unit tests. */
export function createMemoryPendingCaptureStore(): PendingCaptureStore {
  let items: PendingCapture[] = []
  return {
    async get() {
      return [...items]
    },
    async set(next) {
      items = [...next]
    },
    async clear() {
      items = []
    },
  }
}

/** The `chrome.storage.session` store inside the extension, memory elsewhere. */
export function createDefaultPendingCaptureStore(): PendingCaptureStore {
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    return createChromePendingCaptureStore()
  }
  return createMemoryPendingCaptureStore()
}
