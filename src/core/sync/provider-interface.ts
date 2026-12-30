/**
 * Interface for cloud storage providers (Google Drive).
 *
 * Change tokens are **opaque** and compared only for equality against the
 * stored `lastRemoteToken` (see TECHNICAL_SPEC.md §4). No other semantics
 * (ordering, format) may be assumed. Google Drive uses the file `version` field.
 *
 * Errors are thrown as `Error` objects whose `message` is one of the sync
 * error codes in {@link SyncErrorCode}, never raw HTTP or provider text.
 */
export interface SyncProvider {
  /**
   * Authenticates with the provider and returns an access token.
   *
   * With `interactive: false` only a cached or silently refreshed token is
   * used, no window is ever opened, and `AUTH_REQUIRED` is thrown when that
   * is impossible. Defaults to `interactive: true`.
   */
  authenticate(options?: { interactive?: boolean }): Promise<string>

  /**
   * Removes every stored and cached token for this provider and revokes it
   * at the provider where possible. Never throws.
   */
  signOut(): Promise<void>

  /**
   * Read-only probe for the remote vault file. Never creates anything —
   * "Test Connection" must have no side effects.
   * `preferredFileId` (the `remoteFileId` from saved sync metadata) is used
   * when that file still exists; otherwise the provider searches with a
   * deterministic order.
   * Returns `null` when the file does not exist.
   */
  probeRemoteFile(options?: {
    preferredFileId?: string
  }): Promise<{ fileId: string; token: string } | null>

  /**
   * Ensures the remote vault file exists, creating it if absent.
   * Returns the file ID and its current change token (`''` when the file
   * has no content yet).
   */
  ensureRemoteFile(options?: {
    preferredFileId?: string
  }): Promise<{ fileId: string; token: string }>

  /**
   * Downloads the remote vault file.
   * Returns the encrypted data as an ArrayBuffer and the change token the
   * content corresponds to.
   */
  downloadSnapshot(fileId: string): Promise<{ data: ArrayBuffer; token: string }>

  /**
   * Uploads a new vault snapshot.
   * An empty `ifMatchToken` means unconditional overwrite. A provider that
   * supports preconditions throws `CONFLICT` when the token no longer matches.
   * Returns the change token of the newly uploaded revision.
   */
  uploadSnapshot(
    fileId: string,
    data: ArrayBuffer,
    ifMatchToken: string,
  ): Promise<{ token: string }>

  /**
   * Retrieves metadata about the remote file (size and last-modified timestamp).
   * Returns an empty object if the file does not yet exist on the remote.
   */
  getRemoteInfo(fileId: string): Promise<{ size?: number; lastModifiedAt?: string }>
}

/**
 * Error codes the sync engine and providers throw as `Error.message`.
 * The UI maps them to user-facing text (`src/app/utils/syncErrors.ts`).
 *
 * - `AUTH_REQUIRED`: a non-interactive sync needs the user to sign in.
 * - `AUTH_FAILED`: sign-in was refused or cancelled, or the provider kept rejecting the token.
 * - `NETWORK_ERROR`: the request did not reach the provider.
 * - `REMOTE_HTTP_ERROR`: the provider answered with an unexpected HTTP error.
 * - `REMOTE_CORRUPT`: the remote file is not valid JSON or not a valid snapshot envelope.
 * - `UNSUPPORTED_SCHEMA`: the remote vault was written by a newer schema.
 * - `KEY_ROTATED`: the remote envelope has a different salt (password changed elsewhere).
 * - `PASSWORD_MISMATCH`: same salt, but decryption failed.
 * - `NO_REMOTE_VAULT`: there is no remote vault to download.
 * - `SYNC_CONFLICT_RETRY_EXHAUSTED`: the remote kept changing during merge.
 */
export type SyncErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_FAILED'
  | 'NETWORK_ERROR'
  | 'REMOTE_HTTP_ERROR'
  | 'REMOTE_CORRUPT'
  | 'UNSUPPORTED_SCHEMA'
  | 'KEY_ROTATED'
  | 'PASSWORD_MISMATCH'
  | 'NO_REMOTE_VAULT'
  | 'SYNC_CONFLICT_RETRY_EXHAUSTED'
