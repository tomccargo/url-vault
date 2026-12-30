import { VaultPayload } from '../data/types'
import { ParsedNode } from '../data/html-codec'

/**
 * Message types for communication between contexts (app window, options page, background).
 */
export enum MessageType {
  // Session management
  SESSION_UNLOCK_REQUEST = 'SESSION_UNLOCK_REQUEST',
  SESSION_UNLOCK_RESULT = 'SESSION_UNLOCK_RESULT',
  SESSION_CHANGE_PASSWORD = 'SESSION_CHANGE_PASSWORD',
  SESSION_CHANGE_PASSWORD_RESULT = 'SESSION_CHANGE_PASSWORD_RESULT',
  SESSION_RESET = 'SESSION_RESET',
  SESSION_LOCK = 'SESSION_LOCK',
  SESSION_STATUS = 'SESSION_STATUS',
  SESSION_STATUS_RESPONSE = 'SESSION_STATUS_RESPONSE',
  ACTIVITY_PING = 'ACTIVITY_PING',
  /**
   * Fire-and-forget message (no correlation ID, no response) the UI sends
   * while visible so Chrome keeps the service worker alive. The router
   * ignores it without touching the session; it is not user activity.
   */
  KEEPALIVE = 'KEEPALIVE',
  /**
   * Response type of RPCs that only acknowledge (`SESSION_LOCK`,
   * `SESSION_RESET`, `ACTIVITY_PING`), so their `{ success }` payload is never
   * mistaken for a pushed `SESSION_STATUS_RESPONSE`.
   */
  RPC_ACK = 'RPC_ACK',

  // Vault operations
  VAULT_MUTATION = 'VAULT_MUTATION',
  VAULT_MUTATION_RESULT = 'VAULT_MUTATION_RESULT',
  VAULT_STATE_SYNC = 'VAULT_STATE_SYNC',
  VAULT_EXPORT = 'VAULT_EXPORT',
  VAULT_EXPORT_RESULT = 'VAULT_EXPORT_RESULT',
  VAULT_IMPORT = 'VAULT_IMPORT',
  VAULT_IMPORT_RESULT = 'VAULT_IMPORT_RESULT',
  VAULT_IMPORT_HTML = 'VAULT_IMPORT_HTML',
  VAULT_IMPORT_HTML_RESULT = 'VAULT_IMPORT_HTML_RESULT',
  VAULT_RESTORE_FILE = 'VAULT_RESTORE_FILE',
  VAULT_RESTORE_FILE_RESULT = 'VAULT_RESTORE_FILE_RESULT',

  // Sync operations
  SYNC_TRIGGER = 'SYNC_TRIGGER',
  SYNC_PROGRESS = 'SYNC_PROGRESS',
  SYNC_RESULT = 'SYNC_RESULT',
  SYNC_TEST_CONNECTION = 'SYNC_TEST_CONNECTION',
  SYNC_TEST_RESULT = 'SYNC_TEST_RESULT',
  SYNC_RESTORE_FROM_CLOUD = 'SYNC_RESTORE_FROM_CLOUD',
  SYNC_RESTORE_RESULT = 'SYNC_RESTORE_RESULT',
  SYNC_RECOVER_KEY = 'SYNC_RECOVER_KEY',
  SYNC_RECOVER_KEY_RESULT = 'SYNC_RECOVER_KEY_RESULT',
  /** Sign out of the provider, clear `sync_metadata` and the pending-rekey flag. */
  SYNC_DISCONNECT = 'SYNC_DISCONNECT',
  SYNC_DISCONNECT_RESULT = 'SYNC_DISCONNECT_RESULT',

  // Settings operations
  SETTINGS_GET = 'SETTINGS_GET',
  SETTINGS_SET = 'SETTINGS_SET',
  SETTINGS_RESULT = 'SETTINGS_RESULT',

  // Context menu
  ADD_BOOKMARK_FROM_CONTEXT = 'ADD_BOOKMARK_FROM_CONTEXT',
}

/** Base structure for all messages with RPC correlation. */
export interface MessageEnvelope<T = unknown> {
  type: MessageType
  correlationId?: string
  payload: T
  error?: string
}

// --- Payload Interfaces ---

export interface SessionUnlockRequest {
  password: string
}

export interface SessionUnlockResult {
  success: boolean
  vaultState?: VaultPayload
}

export interface SessionChangePasswordRequest {
  oldPassword: string
  newPassword: string
}

export interface SessionChangePasswordResult {
  success: boolean
  error?: string
  /** Set when the password was changed locally but the remote vault could not be updated. */
  syncWarning?: string
}

export interface SessionStatusResponse {
  isLocked: boolean
  vaultExists: boolean
  lastSyncAt: string | null
  vaultState?: VaultPayload
}

export type MutationType = 'CREATE' | 'UPDATE' | 'DELETE' | 'MOVE' | 'REORDER'

export interface VaultMutation {
  type: MutationType
  target: 'bookmark' | 'folder'
  id?: string
  parentId?: string
  data?: unknown
  newIndex?: number
}

export interface VaultMutationResult {
  success: boolean
  updatedState?: VaultPayload
  affectedId?: string
}

export interface VaultExportResult {
  blob: string // Encrypted snapshot JSON
}

export interface VaultImportRequest {
  blob: string // Encrypted snapshot JSON
  password?: string // Optional: if different from current session
}

/**
 * Result of `VAULT_IMPORT` and `VAULT_IMPORT_HTML`.
 *
 * `VAULT_IMPORT` errors: `INVALID_FORMAT`, `PASSWORD_MISMATCH` (the current
 * session key does not decrypt the snapshot; nothing was written),
 * `UNSUPPORTED_SCHEMA`.
 */
export interface VaultImportResult {
  success: boolean
  error?: string
  /** `VAULT_IMPORT_HTML` only: nodes skipped (duplicates, non-http(s) URLs). */
  skipped?: number
}

/** Result of `SYNC_DISCONNECT`. */
export interface SyncDisconnectResult {
  success: boolean
}

export interface VaultImportHtmlRequest {
  tree: ParsedNode[]
}

/**
 * Restore the vault from an exported encrypted snapshot blob (file contents).
 * Works without an unlocked session — used by the first-run LockScreen.
 */
export interface VaultRestoreFileRequest {
  blob: string
  password: string
}

export interface VaultRestoreFileResult {
  success: boolean
  vaultState?: VaultPayload
  /** `INVALID_FORMAT`, `PASSWORD_MISMATCH`, `UNSUPPORTED_SCHEMA` or another code of `src/shared/error-codes.ts`. */
  error?: string
}

export interface SyncProgress {
  status: string
  progress?: number // 0-100
}

export interface SyncResult {
  success: boolean
  lastSyncAt?: string
  error?: string
}

export interface SyncTestConnectionRequest {
  provider: 'drive'
}

export interface SyncTestConnectionResult {
  success: boolean
  fileId?: string
  fileExists: boolean
  size?: number
  lastModifiedAt?: string
  error?: string
}

export interface SyncRestoreFromCloudRequest {
  provider: 'drive'
  password: string
}

export interface SyncRestoreFromCloudResult {
  success: boolean
  vaultState?: VaultPayload
  error?: string
}

export interface SyncRecoverKeyRequest {
  password: string
}

export interface SyncRecoverKeyResult {
  success: boolean
  error?: string
}

export interface SettingsGet {
  key: string
}

export interface SettingsSet {
  key: string
  value: unknown
}

export interface SettingsResult {
  key: string
  value: unknown
}

/**
 * Discriminated union of all possible vault messages.
 */
export type VaultMessage =
  | { type: MessageType.SESSION_UNLOCK_REQUEST; payload: SessionUnlockRequest }
  | { type: MessageType.SESSION_UNLOCK_RESULT; payload: SessionUnlockResult }
  | { type: MessageType.SESSION_CHANGE_PASSWORD; payload: SessionChangePasswordRequest }
  | { type: MessageType.SESSION_CHANGE_PASSWORD_RESULT; payload: SessionChangePasswordResult }
  | { type: MessageType.SESSION_RESET; payload: null }
  | { type: MessageType.SESSION_LOCK; payload: null }
  | { type: MessageType.SESSION_STATUS; payload: null }
  | { type: MessageType.SESSION_STATUS_RESPONSE; payload: SessionStatusResponse }
  | { type: MessageType.ACTIVITY_PING; payload: null }
  | { type: MessageType.KEEPALIVE; payload: null }
  | { type: MessageType.RPC_ACK; payload: { success: boolean } }
  | { type: MessageType.SYNC_DISCONNECT; payload: null }
  | { type: MessageType.SYNC_DISCONNECT_RESULT; payload: SyncDisconnectResult }
  | { type: MessageType.VAULT_MUTATION; payload: VaultMutation }
  | { type: MessageType.VAULT_MUTATION_RESULT; payload: VaultMutationResult }
  | { type: MessageType.VAULT_STATE_SYNC; payload: VaultPayload }
  | { type: MessageType.VAULT_EXPORT; payload: null }
  | { type: MessageType.VAULT_EXPORT_RESULT; payload: VaultExportResult }
  | { type: MessageType.VAULT_IMPORT; payload: VaultImportRequest }
  | { type: MessageType.VAULT_IMPORT_RESULT; payload: VaultImportResult }
  | { type: MessageType.VAULT_IMPORT_HTML; payload: VaultImportHtmlRequest }
  | { type: MessageType.VAULT_IMPORT_HTML_RESULT; payload: VaultImportResult }
  | { type: MessageType.VAULT_RESTORE_FILE; payload: VaultRestoreFileRequest }
  | { type: MessageType.VAULT_RESTORE_FILE_RESULT; payload: VaultRestoreFileResult }
  | {
      type: MessageType.SYNC_TRIGGER
      payload: {
        provider?: 'drive'
        conflictResolution?: 'merge' | 'keep_local' | 'keep_remote'
      }
    }
  | { type: MessageType.SYNC_PROGRESS; payload: SyncProgress }
  | { type: MessageType.SYNC_RESULT; payload: SyncResult }
  | { type: MessageType.SYNC_TEST_CONNECTION; payload: SyncTestConnectionRequest }
  | { type: MessageType.SYNC_TEST_RESULT; payload: SyncTestConnectionResult }
  | { type: MessageType.SYNC_RESTORE_FROM_CLOUD; payload: SyncRestoreFromCloudRequest }
  | { type: MessageType.SYNC_RESTORE_RESULT; payload: SyncRestoreFromCloudResult }
  | { type: MessageType.SYNC_RECOVER_KEY; payload: SyncRecoverKeyRequest }
  | { type: MessageType.SYNC_RECOVER_KEY_RESULT; payload: SyncRecoverKeyResult }
  | { type: MessageType.SETTINGS_GET; payload: SettingsGet }
  | { type: MessageType.SETTINGS_SET; payload: SettingsSet }
  | { type: MessageType.SETTINGS_RESULT; payload: SettingsResult }
