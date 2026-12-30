import { syncErrorMessage } from './syncErrors'

/**
 * Extracts the error code from an RPC rejection. `rpcCall` rejects with
 * `RPC error: <message>`; the background only sends codes from
 * `src/shared/error-codes.ts` (`CODE` or `CODE:detail`, e.g.
 * `DUPLICATE_CAPTURE:<folder>`). Returns `null` for timeouts, disconnects and
 * anything without a code.
 */
export function rpcErrorCode(err: unknown): string | null {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  const body = message.startsWith('RPC error: ') ? message.slice('RPC error: '.length) : message
  const match = /^([A-Z][A-Z0-9_]{2,})(?::|$|\s)/.exec(body)
  return match ? match[1] : null
}

/** The text after `CODE:` in an RPC error (e.g. the folder name of `DUPLICATE_CAPTURE`). */
export function rpcErrorDetail(err: unknown, code: string): string {
  const message = err instanceof Error ? err.message : String(err ?? '')
  const at = message.indexOf(`${code}:`)
  return at === -1 ? '' : message.slice(at + code.length + 1).trim()
}

/** True when the RPC failed because no answer came in time. */
export function isRpcTimeout(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith('RPC timeout')
}

/** Codes whose text lives in `syncErrorMessage`. */
const SYNC_CODES = new Set([
  'KEY_ROTATED',
  'SYNC_CONFLICT_RETRY_EXHAUSTED',
  'AUTH_REQUIRED',
  'AUTH_FAILED',
  'NETWORK_ERROR',
  'REMOTE_HTTP_ERROR',
  'REMOTE_CORRUPT',
  'NO_REMOTE_VAULT',
  'NO_PROVIDER',
  'DATA_CONSENT_REQUIRED',
  'SYNC_NOT_CONFIGURED',
  'SYNC_ABORTED',
])

/**
 * User text for an error code that means the same everywhere. Codes whose
 * meaning depends on the action (`PASSWORD_MISMATCH`: wrong unlock password,
 * wrong old password, other cloud password) are mapped by the caller first;
 * a code without its own text, and `UNKNOWN_ERROR`, give `fallback`. Raw
 * exception text is never shown.
 */
export function errorText(code: string | null | undefined, fallback: string): string {
  switch (code) {
    case 'VAULT_LOCKED':
      return 'The vault is locked. Unlock it and try again.'
    case 'NO_VAULT':
      return 'There is no vault yet. Create one first.'
    case 'INVALID_FORMAT':
      return 'The vault data could not be read.'
    case 'UNSUPPORTED_SCHEMA':
      return 'This vault was written by a newer version of URL Vault. Update the extension.'
    case 'VAULT_CHANGED':
      return 'The vault changed while this was running, so nothing was changed. Try again.'
    case 'INVALID_URL':
      return 'Only http and https links can be bookmarked.'
    case 'DUPLICATE_CAPTURE':
      return 'This link is already in that folder.'
    case 'CAPTURE_QUEUE_FULL':
      return '100 links are already waiting for the vault to be unlocked. Unlock it to save them.'
    case 'TIMEOUT':
      return 'The extension did not answer in time. Try again.'
    case 'NOT_CONNECTED':
      return 'Not connected to the extension. Try again.'
    default:
      return code && SYNC_CODES.has(code) ? syncErrorMessage(code) : fallback
  }
}
