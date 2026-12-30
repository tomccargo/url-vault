import { describe, it, expect } from 'vitest'
import { errorCodeOf, wireErrorOf, isErrorCode } from '../../src/shared/error-codes'
import { errorText } from '../../src/app/utils/rpcErrors'

describe('error codes', () => {
  it('reads a known leading code, with or without detail', () => {
    expect(errorCodeOf(new Error('PASSWORD_MISMATCH'))).toBe('PASSWORD_MISMATCH')
    expect(errorCodeOf(new Error('DUPLICATE_CAPTURE:Work'))).toBe('DUPLICATE_CAPTURE')
    expect(errorCodeOf(new Error('OperationError'))).toBe('UNKNOWN_ERROR')
    expect(errorCodeOf(new Error('NOT_A_KNOWN_CODE'), 'SYNC_FAILED')).toBe('SYNC_FAILED')
    expect(isErrorCode('KEY_ROTATED')).toBe(true)
  })

  it('lets only coded messages cross the port', () => {
    expect(wireErrorOf(new Error('DUPLICATE_CAPTURE:Work'))).toBe('DUPLICATE_CAPTURE:Work')
    expect(wireErrorOf(new Error('Invalid snapshot envelope: not an object'))).toBe('UNKNOWN_ERROR')
    expect(wireErrorOf(new DOMException('The operation failed', 'OperationError'))).toBe(
      'UNKNOWN_ERROR',
    )
  })

  it('every code the background sends has user text in the UI', () => {
    const fallback = '<fallback>'
    for (const code of [
      'VAULT_LOCKED',
      'NO_VAULT',
      'INVALID_FORMAT',
      'UNSUPPORTED_SCHEMA',
      'VAULT_CHANGED',
      'INVALID_URL',
      'DUPLICATE_CAPTURE',
      'CAPTURE_QUEUE_FULL',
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
    ]) {
      expect(errorText(code, fallback), code).not.toBe(fallback)
    }
    expect(errorText('UNKNOWN_ERROR', fallback)).toBe(fallback)
  })
})
