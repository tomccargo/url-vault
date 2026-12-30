import { describe, it, expect } from 'vitest'
import {
  validateEnvelope,
  KDF_MIN_ITERATIONS,
  KDF_MAX_ITERATIONS,
  SNAPSHOT_FORMAT_V1,
  SNAPSHOT_FORMAT_V2,
} from '@core/crypto/snapshot-codec'

// Production constants (no KDF_ITERATIONS mock): validation only, no PBKDF2 runs.
function envelopeWith(iterations: unknown, formatVersion = SNAPSHOT_FORMAT_V2) {
  return {
    formatVersion,
    createdAt: '2026-01-01T00:00:00.000Z',
    dbVersion: 1,
    schemaVersion: 1,
    kdf: { algorithm: 'PBKDF2', hash: 'SHA-256', iterations, salt: 'c2FsdHNhbHRzYWx0c2FsdA==' },
    cipher: { algorithm: 'AES-GCM', keyLength: 256, iv: 'aXZpdml2aXZpdml2' },
    compression: { algorithm: 'gzip' },
    ciphertext: 'Y2lwaGVydGV4dA==',
  }
}

describe('envelope KDF iteration bounds (production values)', () => {
  it('uses 100,000 and 5,000,000 as bounds', () => {
    expect(KDF_MIN_ITERATIONS).toBe(100_000)
    expect(KDF_MAX_ITERATIONS).toBe(5_000_000)
  })

  it.each([100_000, 600_000, 5_000_000])('accepts %i iterations', (n) => {
    expect(() => validateEnvelope(envelopeWith(n))).not.toThrow()
    expect(() => validateEnvelope(envelopeWith(n, SNAPSHOT_FORMAT_V1))).not.toThrow()
  })

  it.each([0, 1, 1000, 99_999, 5_000_001, 1e12, 600_000.5, Infinity, NaN, '600000'])(
    'rejects %s iterations',
    (n) => {
      expect(() => validateEnvelope(envelopeWith(n))).toThrow('invalid kdf iterations')
    },
  )

  it.each([0, 3, 999, -1])('rejects unknown formatVersion %i', (v) => {
    expect(() => validateEnvelope(envelopeWith(600_000, v))).toThrow('unsupported formatVersion')
  })
})
