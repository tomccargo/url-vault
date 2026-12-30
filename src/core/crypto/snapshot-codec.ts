import { deriveVaultKey } from './kdf'
import { encrypt, decrypt } from './cipher'
import { compress, decompress } from './compression'
import {
  KDF_ITERATIONS,
  KDF_HASH,
  AES_KEY_LENGTH,
  COMPRESSION_ALGORITHM,
  SCHEMA_VERSION,
} from '@shared/constants'

/** Envelope format 1: AES-GCM without additional data (header not authenticated). Read-only. */
export const SNAPSHOT_FORMAT_V1 = 1

/**
 * Envelope format 2: the canonical header (see {@link envelopeAdditionalData})
 * is passed to AES-GCM as `additionalData`, so any change to it makes
 * decryption fail.
 */
export const SNAPSHOT_FORMAT_V2 = 2

/** Format version written by {@link encodeSnapshot}. */
export const CURRENT_SNAPSHOT_FORMAT_VERSION = SNAPSHOT_FORMAT_V2

/**
 * Lowest PBKDF2 iteration count an envelope may declare. An attacker who can
 * edit a stored or synced envelope could otherwise lower it to make a
 * password guess cheap. It never exceeds the configured `KDF_ITERATIONS`, so a
 * test build that lowers that constant still round-trips.
 */
export const KDF_MIN_ITERATIONS = Math.min(100_000, KDF_ITERATIONS)

/**
 * Highest PBKDF2 iteration count an envelope may declare, so a tampered
 * envelope cannot make unlock hang for minutes.
 */
export const KDF_MAX_ITERATIONS = 5_000_000

/**
 * Snapshot envelope — the on-disk/on-wire format.
 * All binary fields are base64-encoded strings.
 */
export interface SnapshotEnvelope {
  formatVersion: number
  createdAt: string
  dbVersion: number
  schemaVersion: number
  kdf: {
    algorithm: string
    hash: string
    iterations: number
    salt: string // base64
  }
  cipher: {
    algorithm: string
    keyLength: number
    iv: string // base64
  }
  compression: {
    algorithm: string
  }
  ciphertext: string // base64
}

/**
 * Structurally validate an untrusted value as a snapshot envelope.
 * Checks the presence and shape of every field required for decryption —
 * it does not verify the ciphertext itself (that happens on decrypt).
 * Rejects unknown format versions and KDF iteration counts outside
 * [{@link KDF_MIN_ITERATIONS}, {@link KDF_MAX_ITERATIONS}].
 * Throws `Invalid snapshot envelope: <reason>` on the first problem found.
 */
export function validateEnvelope(value: unknown): SnapshotEnvelope {
  const fail = (reason: string): never => {
    throw new Error(`Invalid snapshot envelope: ${reason}`)
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('not an object')
  }
  const env = value as Record<string, unknown>

  if (typeof env.formatVersion !== 'number') fail('missing formatVersion')
  if (env.formatVersion !== SNAPSHOT_FORMAT_V1 && env.formatVersion !== SNAPSHOT_FORMAT_V2) {
    fail('unsupported formatVersion')
  }
  if (env.formatVersion === SNAPSHOT_FORMAT_V2) {
    // Both are part of the authenticated header in format 2.
    if (typeof env.dbVersion !== 'number') fail('missing dbVersion')
    if (typeof env.schemaVersion !== 'number') fail('missing schemaVersion')
  }

  const kdf = env.kdf as Record<string, unknown> | undefined
  if (typeof kdf !== 'object' || kdf === null) fail('missing kdf block')
  if (kdf!.algorithm !== 'PBKDF2') fail('unsupported kdf algorithm')
  if (typeof kdf!.hash !== 'string') fail('missing kdf hash')
  if (
    typeof kdf!.iterations !== 'number' ||
    !Number.isInteger(kdf!.iterations) ||
    kdf!.iterations < KDF_MIN_ITERATIONS ||
    kdf!.iterations > KDF_MAX_ITERATIONS
  ) {
    fail('invalid kdf iterations')
  }
  if (typeof kdf!.salt !== 'string' || kdf!.salt === '') fail('missing kdf salt')

  const cipher = env.cipher as Record<string, unknown> | undefined
  if (typeof cipher !== 'object' || cipher === null) fail('missing cipher block')
  if (cipher!.algorithm !== 'AES-GCM') fail('unsupported cipher algorithm')
  if (typeof cipher!.keyLength !== 'number') fail('missing cipher keyLength')
  if (typeof cipher!.iv !== 'string' || cipher!.iv === '') fail('missing cipher iv')

  const compression = env.compression as Record<string, unknown> | undefined
  if (typeof compression !== 'object' || compression === null) fail('missing compression block')
  if (typeof compression!.algorithm !== 'string') fail('missing compression algorithm')

  if (typeof env.ciphertext !== 'string' || env.ciphertext === '') fail('missing ciphertext')

  return value as SnapshotEnvelope
}

/**
 * Extract the KDF salt bytes from an envelope.
 */
export function getEnvelopeSalt(envelope: SnapshotEnvelope): Uint8Array {
  return base64ToUint8(envelope.kdf.salt)
}

/**
 * Encode a plaintext vault payload into an encrypted snapshot envelope.
 *
 * Takes an already-derived key plus the vault's stable salt — no KDF runs
 * here. The salt (and `options.iterations`, which must match how `key` was
 * derived) is recorded in the envelope so password-based decode keeps working.
 * Always writes format 2: the header is authenticated as AES-GCM additional
 * data (see {@link envelopeAdditionalData}).
 */
export async function encodeSnapshot(
  payload: unknown,
  key: CryptoKey,
  salt: Uint8Array,
  options?: {
    dbVersion?: number
    schemaVersion?: number
    iterations?: number
  },
): Promise<SnapshotEnvelope> {
  const dbVersion = options?.dbVersion ?? 1
  const schemaVersion = options?.schemaVersion ?? SCHEMA_VERSION
  const iterations = options?.iterations ?? KDF_ITERATIONS

  // Serialize → compress → encrypt
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload))
  const compressed = await compress(jsonBytes)

  const header = {
    formatVersion: CURRENT_SNAPSHOT_FORMAT_VERSION,
    dbVersion,
    schemaVersion,
    kdf: {
      algorithm: 'PBKDF2',
      hash: KDF_HASH,
      iterations,
      salt: uint8ToBase64(salt),
    },
    cipher: {
      algorithm: 'AES-GCM',
      keyLength: AES_KEY_LENGTH,
    },
    compression: {
      algorithm: COMPRESSION_ALGORITHM,
    },
  }

  const { iv, ciphertext } = await encrypt(key, compressed, envelopeAdditionalData(header))

  return {
    formatVersion: header.formatVersion,
    createdAt: new Date().toISOString(),
    dbVersion,
    schemaVersion,
    kdf: header.kdf,
    cipher: {
      ...header.cipher,
      iv: uint8ToBase64(iv),
    },
    compression: header.compression,
    ciphertext: uint8ToBase64(ciphertext),
  }
}

/**
 * Canonical bytes of the authenticated envelope header (format 2), passed to
 * AES-GCM as `additionalData`. A fixed-order JSON array of: a domain label,
 * `formatVersion`, `dbVersion`, `schemaVersion`, the kdf block (algorithm,
 * hash, iterations, salt), the cipher parameters (algorithm, keyLength) and
 * the compression algorithm. The IV is not included: AES-GCM already binds
 * it (a changed IV fails decryption). `createdAt` is informational only.
 */
export function envelopeAdditionalData(header: {
  formatVersion: number
  dbVersion: number
  schemaVersion: number
  kdf: { algorithm: string; hash: string; iterations: number; salt: string }
  cipher: { algorithm: string; keyLength: number }
  compression: { algorithm: string }
}): Uint8Array {
  const canonical = [
    'url-vault-envelope',
    header.formatVersion,
    header.dbVersion,
    header.schemaVersion,
    header.kdf.algorithm,
    header.kdf.hash,
    header.kdf.iterations,
    header.kdf.salt,
    header.cipher.algorithm,
    header.cipher.keyLength,
    header.compression.algorithm,
  ]
  return new TextEncoder().encode(JSON.stringify(canonical))
}

/**
 * Decode an encrypted snapshot envelope with an already-derived key.
 * No KDF runs; the envelope's kdf block is ignored except for validation.
 * Format 2 envelopes are decrypted with the canonical header as AES-GCM
 * additional data, so a tampered header fails like a wrong key; format 1
 * envelopes (no additional data) still decrypt so existing vaults and backups
 * open. Throws on wrong key (authentication failure), corrupted data, a
 * tampered format-2 header, or an unsupported format.
 */
export async function decodeSnapshotWithKey<T = unknown>(
  envelope: SnapshotEnvelope,
  key: CryptoKey,
): Promise<T> {
  validateEnvelope(envelope)

  let additionalData: Uint8Array | undefined
  if (envelope.formatVersion === SNAPSHOT_FORMAT_V2) {
    additionalData = envelopeAdditionalData(envelope)
  } else if (envelope.formatVersion !== SNAPSHOT_FORMAT_V1) {
    throw new Error(`Unsupported snapshot format version: ${envelope.formatVersion}`)
  }

  const iv = base64ToUint8(envelope.cipher.iv)
  const ciphertext = base64ToUint8(envelope.ciphertext)

  const compressed = await decrypt(key, iv, ciphertext, additionalData)
  const jsonBytes = await decompress(compressed)
  const json = new TextDecoder().decode(jsonBytes)

  return JSON.parse(json) as T
}

/**
 * Decode an encrypted snapshot envelope with a password, deriving the key
 * from the envelope's own salt and iteration count. Used at unlock/restore/
 * rekey — everywhere else, prefer {@link decodeSnapshotWithKey}.
 * Throws on wrong password, corrupted data, or unsupported format.
 */
export async function decodeSnapshot<T = unknown>(
  envelope: SnapshotEnvelope,
  password: string,
): Promise<T> {
  validateEnvelope(envelope)
  const salt = getEnvelopeSalt(envelope)
  const key = await deriveVaultKey(password, salt, envelope.kdf.iterations)
  return decodeSnapshotWithKey<T>(envelope, key)
}

// --- Base64 helpers ---

function uint8ToBase64(data: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < data.length; i++) {
    binary += String.fromCharCode(data[i])
  }
  return btoa(binary)
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}
