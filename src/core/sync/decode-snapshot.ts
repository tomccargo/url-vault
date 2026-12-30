import { VaultPayload } from '../data/types'
import { runMigrations } from '../data/schema-migration'
import {
  decodeSnapshotWithKey,
  validateEnvelope,
  getEnvelopeSalt,
  SnapshotEnvelope,
} from '../crypto/snapshot-codec'

/** Code thrown for a snapshot that cannot be read: `REMOTE_CORRUPT` (cloud) or `INVALID_FORMAT` (local, file). */
export type CorruptCode = 'REMOTE_CORRUPT' | 'INVALID_FORMAT'

/** A parsed, structurally valid snapshot envelope with its decoded KDF salt. */
export interface ParsedSnapshot {
  envelope: SnapshotEnvelope
  salt: Uint8Array
}

/**
 * Parses untrusted snapshot bytes or text into a validated envelope and its
 * salt. Not JSON, not a valid envelope of a supported format version, or a
 * salt that is not valid base64: throws `corruptCode`.
 */
export function parseSnapshot(
  data: ArrayBuffer | string,
  corruptCode: CorruptCode,
): ParsedSnapshot {
  try {
    const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
    const envelope = validateEnvelope(JSON.parse(text))
    return { envelope, salt: getEnvelopeSalt(envelope) }
  } catch {
    throw new Error(corruptCode)
  }
}

/** True when a migrated payload has the fields every vault needs. */
export function hasVaultShape(payload: VaultPayload): boolean {
  return (
    typeof payload.rootFolderId === 'string' &&
    Array.isArray(payload.folders) &&
    Array.isArray(payload.bookmarks) &&
    typeof payload.childrenOrder === 'object' &&
    payload.childrenOrder !== null
  )
}

/**
 * Decrypts an envelope with `key`, migrates the payload to the current schema
 * and checks its shape.
 *
 * Throws `PASSWORD_MISMATCH` when decryption fails (wrong key or tampered
 * ciphertext), `UNSUPPORTED_SCHEMA` for a payload from a newer schema (it
 * must never be merged or rewritten), and `corruptCode` for a payload that
 * is not a vault (not an object, a missing migration path, a wrong shape).
 */
export async function decryptSnapshot(
  envelope: SnapshotEnvelope,
  key: CryptoKey,
  corruptCode: CorruptCode,
): Promise<VaultPayload> {
  let payload: unknown
  try {
    payload = await decodeSnapshotWithKey<unknown>(envelope, key)
  } catch {
    throw new Error('PASSWORD_MISMATCH')
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error(corruptCode)
  }
  let migrated: VaultPayload
  try {
    migrated = runMigrations(payload, envelope.schemaVersion || 0)
  } catch (err) {
    if (err instanceof Error && err.message === 'UNSUPPORTED_SCHEMA') throw err
    throw new Error(corruptCode, { cause: err })
  }
  if (!hasVaultShape(migrated)) throw new Error(corruptCode)
  return migrated
}
