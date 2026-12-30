import { SESSION_CACHE_KEY } from '../shared/constants'

/**
 * The cached session record kept in `chrome.storage.session` while the vault
 * is unlocked. `storage.session` is memory-backed: it never touches disk, is
 * cleared when the browser exits, and stays at the default `TRUSTED_CONTEXTS`
 * access level (extension pages only).
 */
export interface SessionCacheData {
  /** Raw AES-GCM key bytes, base64-encoded (`exportKeyBytes`). */
  keyB64: string
  /** The vault's stable KDF salt, base64-encoded. */
  saltB64: string
  /** PBKDF2 iteration count the key was derived with. */
  kdfIterations: number
  /** Epoch ms of the last user activity, for auto-logout expiry checks. */
  lastActivityAt: number
}

/**
 * Storage abstraction for the cached session key. The production
 * implementation wraps `chrome.storage.session`; unit tests inject an
 * in-memory store instead.
 */
export interface SessionCacheStore {
  get(): Promise<SessionCacheData | null>
  set(data: SessionCacheData): Promise<void>
  clear(): Promise<void>
}

/**
 * `SessionCacheStore` backed by `chrome.storage.session` — the production
 * store used by the background service worker.
 */
export function createChromeSessionCache(): SessionCacheStore {
  return {
    async get() {
      const result = await chrome.storage.session.get(SESSION_CACHE_KEY)
      return (result[SESSION_CACHE_KEY] as SessionCacheData | undefined) ?? null
    },
    async set(data) {
      await chrome.storage.session.set({ [SESSION_CACHE_KEY]: data })
    },
    async clear() {
      await chrome.storage.session.remove(SESSION_CACHE_KEY)
    },
  }
}

/**
 * In-memory `SessionCacheStore` for unit tests and non-extension environments.
 * Sharing one instance across two `VaultSession` objects simulates a service
 * worker restart with a surviving `storage.session`.
 */
export function createMemorySessionCache(): SessionCacheStore {
  let data: SessionCacheData | null = null
  return {
    async get() {
      return data
    },
    async set(next) {
      data = next
    },
    async clear() {
      data = null
    },
  }
}

/**
 * Picks the right default store for the current environment: the
 * `chrome.storage.session` store inside the extension, an in-memory store
 * elsewhere (unit tests under Node).
 */
export function createDefaultSessionCache(): SessionCacheStore {
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    return createChromeSessionCache()
  }
  return createMemorySessionCache()
}
