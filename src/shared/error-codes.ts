/**
 * Error codes that cross the background/UI boundary. The background throws or
 * returns only these (`CODE` or `CODE:detail`); the UI maps each to its own
 * text. Raw exception text (WebCrypto, IndexedDB, model invariants) never
 * reaches a port: it becomes {@link UNKNOWN_ERROR} and is only logged.
 */
export const ERROR_CODES = [
  // vault and session
  'VAULT_LOCKED',
  'NO_VAULT',
  'PASSWORD_MISMATCH',
  'INVALID_FORMAT',
  'UNSUPPORTED_SCHEMA',
  'VAULT_CHANGED',
  'PRESYNC_FAILED',
  // capture and mutations
  'INVALID_URL',
  'DUPLICATE_CAPTURE',
  'CAPTURE_QUEUE_FULL',
  // sync
  'NO_PROVIDER',
  'NO_REMOTE_VAULT',
  'REMOTE_CORRUPT',
  'KEY_ROTATED',
  'SYNC_ABORTED',
  'SYNC_CONFLICT_RETRY_EXHAUSTED',
  'SYNC_NOT_CONFIGURED',
  'DATA_CONSENT_REQUIRED',
  'AUTH_REQUIRED',
  'AUTH_FAILED',
  'NETWORK_ERROR',
  'REMOTE_HTTP_ERROR',
  'CONFLICT',
  // fallbacks
  'SYNC_FAILED',
  'UNKNOWN_ERROR',
] as const

/** One of {@link ERROR_CODES}. */
export type ErrorCode = (typeof ERROR_CODES)[number]

/** Fallback for any failure that carries no known code. */
export const UNKNOWN_ERROR: ErrorCode = 'UNKNOWN_ERROR'

const KNOWN = new Set<string>(ERROR_CODES)

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : typeof err === 'string' ? err : ''
}

/** True when `value` is one of {@link ERROR_CODES}. */
export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && KNOWN.has(value)
}

/**
 * The known code at the start of an error's message (`CODE` or `CODE:detail`),
 * or `fallback` when the message carries none.
 */
export function errorCodeOf(err: unknown, fallback: ErrorCode = UNKNOWN_ERROR): ErrorCode {
  const code = leadingCode(messageOf(err))
  return isErrorCode(code) ? code : fallback
}

function leadingCode(message: string): string | undefined {
  return /^([A-Z][A-Z0-9_]*)(?::|$)/.exec(message)?.[1]
}

/**
 * The error text that may be sent to a UI port: the whole `CODE:detail`
 * message when it starts with a known code (the detail of
 * `DUPLICATE_CAPTURE` is the folder name the UI shows), else `fallback`.
 */
export function wireErrorOf(err: unknown, fallback: ErrorCode = UNKNOWN_ERROR): string {
  const message = messageOf(err)
  return isErrorCode(leadingCode(message)) ? message : fallback
}
