/**
 * Map a raw sync error code from the sync engine to a user-facing message.
 * Named signals get actionable copy; anything else (including raw exception
 * text) gets a generic message — raw text is never shown to the user.
 * `NO_PROVIDER` is not mapped here — callers suppress it (no toast) and
 * reopen the provider picker instead.
 */
export function syncErrorMessage(error: string | undefined | null): string {
  switch (error) {
    case 'KEY_ROTATED':
      return 'The vault password was changed on another device. Enter the new password in the "Password Changed" dialog of the URL Vault window; it merges your local changes with the cloud vault.'
    case 'PASSWORD_MISMATCH':
      return 'The cloud vault uses a different password. All devices must use the same vault password. If you changed your password, go to Options → Change Password to change it, then sync again.'
    case 'SYNC_CONFLICT_RETRY_EXHAUSTED':
      return 'The cloud vault kept changing during sync. Try again in a moment.'
    case 'AUTH_REQUIRED':
      return 'Google Drive needs you to sign in again. Press Sync to sign in.'
    case 'AUTH_FAILED':
      return 'Signing in to Google Drive failed. Check your account and try again.'
    case 'NETWORK_ERROR':
      return 'Could not reach Google Drive. Check your connection and try again.'
    case 'REMOTE_HTTP_ERROR':
      return 'Google Drive returned an error. Try again in a moment.'
    case 'REMOTE_CORRUPT':
      return 'The vault file in Google Drive is damaged and cannot be read. Your local vault was not changed.'
    case 'UNSUPPORTED_SCHEMA':
      return 'The cloud vault was written by a newer version of URL Vault. Update the extension, then sync again.'
    case 'NO_REMOTE_VAULT':
      return 'No vault was found in Google Drive.'
    case 'INVALID_URL':
      return 'The vault contains a bookmark with a URL that is not allowed (only http and https).'
    case 'NO_PROVIDER':
      return 'Cloud sync is not set up.'
    case 'DATA_CONSENT_REQUIRED':
      return 'Firefox has not allowed URL Vault to send your bookmarks to Google Drive. Press Sync and allow it, or turn it on for URL Vault in about:addons.'
    case 'SYNC_NOT_CONFIGURED':
      return 'This build of URL Vault has no Google sign-in set up for this browser, so it cannot sync.'
    case 'SYNC_ABORTED':
      return 'The vault changed while syncing (it was restored or its password changed). Sync again.'
    case 'VAULT_LOCKED':
      return 'The vault is locked. Unlock it, then sync again.'
    default:
      return 'Sync failed. Try again in a moment.'
  }
}

/** Short label for the status footer; the full text goes in the tooltip. */
export function syncErrorShortLabel(error: string | undefined | null): string {
  switch (error) {
    case 'KEY_ROTATED':
      return 'Sync: password changed'
    case 'AUTH_REQUIRED':
      return 'Sync: sign in again'
    case 'NETWORK_ERROR':
      return 'Sync: offline'
    case 'DATA_CONSENT_REQUIRED':
      return 'Sync: not allowed'
    default:
      return 'Sync failed'
  }
}
