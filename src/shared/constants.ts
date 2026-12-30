// --- Crypto parameters ---

/** PBKDF2 iteration count (OWASP 2024 recommendation for SHA-256) */
export const KDF_ITERATIONS = 600_000

/** PBKDF2 hash algorithm */
export const KDF_HASH = 'SHA-256'

/** Salt length in bytes */
export const KDF_SALT_LENGTH = 16

/** AES-GCM key length in bits */
export const AES_KEY_LENGTH = 256

/** AES-GCM IV/nonce length in bytes */
export const AES_IV_LENGTH = 12

/** Compression algorithm identifier */
export const COMPRESSION_ALGORITHM = 'gzip'

// --- Vault schema ---

/** Current vault schema version */
export const SCHEMA_VERSION = 1

// --- IndexedDB ---

/** IndexedDB database name */
export const IDB_NAME = 'url-vault'

/** IndexedDB database version (schema version for IDB, not vault schema) */
export const IDB_VERSION = 1

// --- Storage keys ---

/** Key for the vault pointer in IndexedDB */
export const VAULT_POINTER_KEY = 'current'

/** Number of old vault snapshots to retain */
export const VAULT_RETENTION_COUNT = 3

/** Key for the app window ID in session storage */
export const APP_WINDOW_ID_KEY = 'app_window_id'

/** Key for window geometry in sync/local storage */
export const SETTING_WINDOW_GEOMETRY = 'window_geometry'

/** Key for context menu setting */
export const SETTING_SHOW_CONTEXT_MENU = 'show_context_menu'

/** Key for always incognito setting */
export const SETTING_ALWAYS_INCOGNITO = 'always_incognito'

/** Key for open in new tab by default setting */
export const SETTING_OPEN_IN_NEW_TAB = 'open_in_new_tab'

/** Key for ctrl-click opens in current tab setting */
export const SETTING_CTRL_CLICK_CURRENT_TAB = 'ctrl_click_current_tab'

/** Key for auto-logout minutes setting */
export const SETTING_AUTO_LOGOUT_MINUTES = 'auto_logout_minutes'

/** Key for using side panel instead of popup */
export const SETTING_USE_SIDE_PANEL = 'use_side_panel'

/** Key for pending bookmarks added while locked (stored in chrome.storage.session) */
export const SETTING_PENDING_BOOKMARKS = 'pending_bookmarks'

/** Key for the inter-tab delay when opening folder tabs (seconds) */
export const SETTING_OPEN_TABS_DELAY = 'open_tabs_delay'

/** Default inter-tab delay in seconds (0 = no delay) */
export const DEFAULT_OPEN_TABS_DELAY = 0.5

/** Key for opening folder tabs in the background (no tab/window focus change) */
export const SETTING_OPEN_TABS_IN_BACKGROUND = 'open_tabs_in_background'

// --- Session ---

/** Key for the cached session key material in chrome.storage.session */
export const SESSION_CACHE_KEY = 'vault_session'

/**
 * Key for the active destination folder ID mirrored into
 * `chrome.storage.session` by the app window, so context-menu captures use the
 * same destination as the TopBar "+ Bookmark" button. Memory-only and
 * ephemeral: cleared on app-page load/unload and on vault lock.
 */
export const SESSION_ACTIVE_FOLDER_ID = 'active_folder_id'

/** Name of the periodic auto-logout check alarm */
export const AUTO_LOGOUT_ALARM = 'auto-logout-check'

/**
 * Name of the one-shot debounced auto-sync alarm. Re-created (and so pushed
 * back) after every mutation; handled at the top level of the service worker.
 * A `setTimeout` in the evictable worker would not survive a restart.
 */
export const AUTO_SYNC_ALARM = 'auto-sync'

/**
 * Delay of the debounced auto-sync after the last mutation, in minutes. 0.5 is
 * the shortest delay Chrome honours for packed extensions (Chrome 120+).
 */
export const AUTO_SYNC_DELAY_MINUTES = 0.5

/** Settings key (IndexedDB settings store) of the cloud sync metadata. */
export const SETTING_SYNC_METADATA = 'sync_metadata'

/**
 * Settings key (IndexedDB settings store) set to `true` when a password change
 * re-encrypted the local vault but could not push it to the remote. While set,
 * every sync runs as `keep_local` (it rekeys the remote) until one succeeds.
 */
export const SETTING_SYNC_REKEY_PENDING = 'sync_rekey_pending'

/** Maximum number of context-menu captures queued while the vault is locked. */
export const PENDING_CAPTURE_LIMIT = 100

/** Default auto-logout timeout in minutes (0 = disabled) */
export const DEFAULT_AUTO_LOGOUT_MINUTES = 30

/**
 * Minimum length of a vault password, the same for creating a vault and for
 * changing its password. (RPC timeouts live in src/core/messaging/rpc.ts.)
 */
export const MIN_PASSWORD_LENGTH = 8
