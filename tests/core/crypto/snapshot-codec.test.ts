import { describe, it, expect, vi, afterEach } from 'vitest'

// Lower PBKDF2 to test-speed iterations. The envelope's minimum iteration
// bound follows it (production bounds: snapshot-codec-bounds.test.ts).
vi.mock('@shared/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/constants')>()),
  KDF_ITERATIONS: 1000,
}))

import {
  encodeSnapshot,
  decodeSnapshot,
  decodeSnapshotWithKey,
  validateEnvelope,
  getEnvelopeSalt,
  envelopeAdditionalData,
  CURRENT_SNAPSHOT_FORMAT_VERSION,
  SNAPSHOT_FORMAT_V1,
  SNAPSHOT_FORMAT_V2,
  type SnapshotEnvelope,
} from '@core/crypto/snapshot-codec'
import { deriveVaultKey, generateSalt } from '@core/crypto/kdf'
import { encrypt } from '@core/crypto/cipher'
import { compress } from '@core/crypto/compression'
import { SCHEMA_VERSION } from '@shared/constants'

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

/** Build a format-1 envelope the way older builds did: AES-GCM without additional data. */
async function encodeV1(payload: unknown, key: CryptoKey, salt: Uint8Array) {
  const compressed = await compress(new TextEncoder().encode(JSON.stringify(payload)))
  const { iv, ciphertext } = await encrypt(key, compressed)
  return {
    formatVersion: SNAPSHOT_FORMAT_V1,
    createdAt: new Date().toISOString(),
    dbVersion: 7,
    schemaVersion: 1,
    kdf: { algorithm: 'PBKDF2', hash: 'SHA-256', iterations: 1000, salt: toBase64(salt) },
    cipher: { algorithm: 'AES-GCM', keyLength: 256, iv: toBase64(iv) },
    compression: { algorithm: 'gzip' },
    ciphertext: toBase64(ciphertext),
  } satisfies SnapshotEnvelope
}

const TEST_PASSWORD = 'test-password-123'
// Use low iterations in tests for speed
const TEST_ITERATIONS = 1000
const TEST_OPTIONS = { iterations: TEST_ITERATIONS }

// The vault's stable salt and derived key, shared across encodes (v2 key model)
const TEST_SALT = generateSalt()
const TEST_KEY = await deriveVaultKey(TEST_PASSWORD, TEST_SALT, TEST_ITERATIONS)

describe('encodeSnapshot', () => {
  it('produces a valid envelope structure', async () => {
    const payload = { hello: 'world' }
    const envelope = await encodeSnapshot(payload, TEST_KEY, TEST_SALT, TEST_OPTIONS)

    expect(envelope.formatVersion).toBe(CURRENT_SNAPSHOT_FORMAT_VERSION)
    expect(envelope.formatVersion).toBe(SNAPSHOT_FORMAT_V2)
    expect(envelope.schemaVersion).toBe(SCHEMA_VERSION)
    expect(envelope.dbVersion).toBe(1)
    expect(envelope.createdAt).toBeTruthy()
    expect(new Date(envelope.createdAt).getTime()).not.toBeNaN()

    expect(envelope.kdf.algorithm).toBe('PBKDF2')
    expect(envelope.kdf.hash).toBe('SHA-256')
    expect(envelope.kdf.iterations).toBe(TEST_ITERATIONS)
    expect(envelope.kdf.salt).toBeTruthy()

    expect(envelope.cipher.algorithm).toBe('AES-GCM')
    expect(envelope.cipher.keyLength).toBe(256)
    expect(envelope.cipher.iv).toBeTruthy()

    expect(envelope.compression.algorithm).toBe('gzip')

    expect(envelope.ciphertext).toBeTruthy()
    // ciphertext should be base64
    expect(() => atob(envelope.ciphertext)).not.toThrow()
  })

  it('respects custom dbVersion and schemaVersion', async () => {
    const envelope = await encodeSnapshot({ data: true }, TEST_KEY, TEST_SALT, {
      ...TEST_OPTIONS,
      dbVersion: 42,
      schemaVersion: 3,
    })
    expect(envelope.dbVersion).toBe(42)
    expect(envelope.schemaVersion).toBe(3)
  })

  it('reuses the same salt across encodes (stable per-vault salt)', async () => {
    const a = await encodeSnapshot({ v: 1 }, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    const b = await encodeSnapshot({ v: 2 }, TEST_KEY, TEST_SALT, TEST_OPTIONS)

    expect(a.kdf.salt).toBe(b.kdf.salt)
    expect(Array.from(getEnvelopeSalt(a))).toEqual(Array.from(TEST_SALT))
  })

  describe('KDF isolation', () => {
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('never runs the KDF (mutations must not trigger PBKDF2)', async () => {
      const deriveSpy = vi.spyOn(crypto.subtle, 'deriveKey')

      await encodeSnapshot({ mutated: true }, TEST_KEY, TEST_SALT, TEST_OPTIONS)

      expect(deriveSpy).not.toHaveBeenCalled()
    })
  })
})

describe('decodeSnapshot (password variant)', () => {
  it('round-trips a simple object', async () => {
    const payload = { name: 'vault', count: 42, nested: { a: [1, 2, 3] } }
    const envelope = await encodeSnapshot(payload, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    const decoded = await decodeSnapshot(envelope, TEST_PASSWORD)

    expect(decoded).toEqual(payload)
  })

  it('round-trips an empty object', async () => {
    const payload = {}
    const envelope = await encodeSnapshot(payload, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    const decoded = await decodeSnapshot(envelope, TEST_PASSWORD)

    expect(decoded).toEqual(payload)
  })

  it('round-trips an array payload', async () => {
    const payload = [1, 'two', { three: 3 }]
    const envelope = await encodeSnapshot(payload, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    const decoded = await decodeSnapshot(envelope, TEST_PASSWORD)

    expect(decoded).toEqual(payload)
  })

  it('round-trips unicode content', async () => {
    const payload = { title: '日本語テスト 🔒', url: 'https://例え.jp/パス' }
    const envelope = await encodeSnapshot(payload, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    const decoded = await decodeSnapshot(envelope, TEST_PASSWORD)

    expect(decoded).toEqual(payload)
  })

  it('fails with wrong password', async () => {
    const envelope = await encodeSnapshot({ secret: true }, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    await expect(decodeSnapshot(envelope, 'wrong-password')).rejects.toThrow()
  })

  it('fails with unsupported format version', async () => {
    const envelope = await encodeSnapshot({ data: true }, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    const tampered: SnapshotEnvelope = { ...envelope, formatVersion: 999 }

    await expect(decodeSnapshot(tampered, TEST_PASSWORD)).rejects.toThrow(
      'unsupported formatVersion',
    )
  })

  it('fails with tampered ciphertext', async () => {
    const envelope = await encodeSnapshot({ data: true }, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    // Corrupt the base64 ciphertext
    const bytes = atob(envelope.ciphertext)
    const corrupted = new Uint8Array(bytes.length)
    for (let i = 0; i < bytes.length; i++) {
      corrupted[i] = bytes.charCodeAt(i)
    }
    corrupted[0] ^= 0xff
    let binary = ''
    for (let i = 0; i < corrupted.length; i++) {
      binary += String.fromCharCode(corrupted[i])
    }
    const tampered: SnapshotEnvelope = {
      ...envelope,
      ciphertext: btoa(binary),
    }

    await expect(decodeSnapshot(tampered, TEST_PASSWORD)).rejects.toThrow()
  })
})

describe('decodeSnapshotWithKey', () => {
  it('round-trips with the derived key and runs no KDF', async () => {
    const payload = { name: 'vault', items: [1, 2, 3] }
    const envelope = await encodeSnapshot(payload, TEST_KEY, TEST_SALT, TEST_OPTIONS)

    const deriveSpy = vi.spyOn(crypto.subtle, 'deriveKey')
    const decoded = await decodeSnapshotWithKey(envelope, TEST_KEY)
    expect(deriveSpy).not.toHaveBeenCalled()
    vi.restoreAllMocks()

    expect(decoded).toEqual(payload)
  })

  it('fails with a key derived from a different salt (same password)', async () => {
    const otherKey = await deriveVaultKey(TEST_PASSWORD, generateSalt(), TEST_ITERATIONS)
    const envelope = await encodeSnapshot({ secret: true }, TEST_KEY, TEST_SALT, TEST_OPTIONS)

    await expect(decodeSnapshotWithKey(envelope, otherKey)).rejects.toThrow()
  })

  it('fails with unsupported format version', async () => {
    const envelope = await encodeSnapshot({ data: true }, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    const tampered: SnapshotEnvelope = { ...envelope, formatVersion: 999 }

    await expect(decodeSnapshotWithKey(tampered, TEST_KEY)).rejects.toThrow(
      'unsupported formatVersion',
    )
  })
})

describe('format 2: authenticated header', () => {
  it.each([
    ['schemaVersion', (e: SnapshotEnvelope) => ({ ...e, schemaVersion: e.schemaVersion + 1 })],
    ['dbVersion', (e: SnapshotEnvelope) => ({ ...e, dbVersion: e.dbVersion + 1 })],
    [
      'kdf iterations',
      (e: SnapshotEnvelope) => ({ ...e, kdf: { ...e.kdf, iterations: e.kdf.iterations + 1 } }),
    ],
    ['kdf hash', (e: SnapshotEnvelope) => ({ ...e, kdf: { ...e.kdf, hash: 'SHA-512' } })],
    [
      'cipher keyLength',
      (e: SnapshotEnvelope) => ({ ...e, cipher: { ...e.cipher, keyLength: 128 } }),
    ],
    ['compression', (e: SnapshotEnvelope) => ({ ...e, compression: { algorithm: 'none' } })],
    [
      'downgrade to format 1',
      (e: SnapshotEnvelope) => ({ ...e, formatVersion: SNAPSHOT_FORMAT_V1 }),
    ],
  ])('a changed %s makes decryption fail', async (_label, tamper) => {
    const envelope = await encodeSnapshot({ secret: 1 }, TEST_KEY, TEST_SALT, {
      ...TEST_OPTIONS,
      dbVersion: 5,
    })
    // Untampered control: decrypts.
    await expect(decodeSnapshotWithKey(envelope, TEST_KEY)).resolves.toEqual({ secret: 1 })
    await expect(decodeSnapshotWithKey(tamper(envelope), TEST_KEY)).rejects.toThrow()
  })

  it('createdAt is informational and not authenticated', async () => {
    const envelope = await encodeSnapshot({ ok: 1 }, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    const changed = { ...envelope, createdAt: '2000-01-01T00:00:00.000Z' }
    await expect(decodeSnapshotWithKey(changed, TEST_KEY)).resolves.toEqual({ ok: 1 })
  })

  it('additional data is a stable canonical serialization of the header', async () => {
    const envelope = await encodeSnapshot({ ok: 1 }, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    const reordered = JSON.parse(
      JSON.stringify({
        ciphertext: envelope.ciphertext,
        compression: envelope.compression,
        cipher: { iv: envelope.cipher.iv, keyLength: 256, algorithm: 'AES-GCM' },
        kdf: { salt: envelope.kdf.salt, iterations: 1000, hash: 'SHA-256', algorithm: 'PBKDF2' },
        schemaVersion: envelope.schemaVersion,
        dbVersion: envelope.dbVersion,
        createdAt: envelope.createdAt,
        formatVersion: envelope.formatVersion,
      }),
    )
    expect(envelopeAdditionalData(reordered)).toEqual(envelopeAdditionalData(envelope))
    await expect(decodeSnapshotWithKey(reordered, TEST_KEY)).resolves.toEqual({ ok: 1 })
  })

  it('rejects a format-2 envelope without numeric dbVersion or schemaVersion', async () => {
    const envelope = await encodeSnapshot({ ok: 1 }, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    expect(() => validateEnvelope({ ...envelope, dbVersion: undefined })).toThrow(
      'missing dbVersion',
    )
    expect(() => validateEnvelope({ ...envelope, schemaVersion: '1' })).toThrow(
      'missing schemaVersion',
    )
  })
})

describe('format 1 (legacy, no additional data)', () => {
  it('still decrypts with the key and with the password', async () => {
    const payload = { legacy: true, items: [1, 2] }
    const envelope = await encodeV1(payload, TEST_KEY, TEST_SALT)

    expect(validateEnvelope(JSON.parse(JSON.stringify(envelope)))).toBeTruthy()
    await expect(decodeSnapshotWithKey(envelope, TEST_KEY)).resolves.toEqual(payload)
    await expect(decodeSnapshot(envelope, TEST_PASSWORD)).resolves.toEqual(payload)
  })

  it('a format-1 envelope relabelled as format 2 fails (no silent upgrade)', async () => {
    const envelope = await encodeV1({ legacy: true }, TEST_KEY, TEST_SALT)
    await expect(
      decodeSnapshotWithKey({ ...envelope, formatVersion: SNAPSHOT_FORMAT_V2 }, TEST_KEY),
    ).rejects.toThrow()
  })
})

describe('validateEnvelope', () => {
  it('accepts a freshly encoded envelope', async () => {
    const envelope = await encodeSnapshot({ ok: true }, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    expect(validateEnvelope(envelope)).toBe(envelope)
    // Survives a JSON round-trip (the on-disk path)
    expect(() => validateEnvelope(JSON.parse(JSON.stringify(envelope)))).not.toThrow()
  })

  it.each([
    ['null', null],
    ['a string', 'not-an-envelope'],
    ['a number', 42],
    ['an array', [1, 2, 3]],
    ['an empty object', {}],
    ['arbitrary JSON', { bookmarks: [], folders: [] }],
  ])('rejects %s', (_label, value) => {
    expect(() => validateEnvelope(value)).toThrow('Invalid snapshot envelope')
  })

  it('rejects an envelope with a missing or broken kdf block', async () => {
    const envelope = await encodeSnapshot({ ok: true }, TEST_KEY, TEST_SALT, TEST_OPTIONS)

    expect(() => validateEnvelope({ ...envelope, kdf: undefined })).toThrow(
      'Invalid snapshot envelope',
    )
    expect(() =>
      validateEnvelope({ ...envelope, kdf: { ...envelope.kdf, algorithm: 'scrypt' } }),
    ).toThrow('unsupported kdf algorithm')
    expect(() =>
      validateEnvelope({ ...envelope, kdf: { ...envelope.kdf, iterations: -1 } }),
    ).toThrow('invalid kdf iterations')
    expect(() => validateEnvelope({ ...envelope, kdf: { ...envelope.kdf, salt: '' } })).toThrow(
      'missing kdf salt',
    )
  })

  it('rejects an envelope with a missing or broken cipher block', async () => {
    const envelope = await encodeSnapshot({ ok: true }, TEST_KEY, TEST_SALT, TEST_OPTIONS)

    expect(() => validateEnvelope({ ...envelope, cipher: undefined })).toThrow(
      'Invalid snapshot envelope',
    )
    expect(() =>
      validateEnvelope({ ...envelope, cipher: { ...envelope.cipher, algorithm: 'AES-CBC' } }),
    ).toThrow('unsupported cipher algorithm')
    expect(() => validateEnvelope({ ...envelope, cipher: { ...envelope.cipher, iv: '' } })).toThrow(
      'missing cipher iv',
    )
  })

  it('rejects an envelope with missing ciphertext', async () => {
    const envelope = await encodeSnapshot({ ok: true }, TEST_KEY, TEST_SALT, TEST_OPTIONS)

    expect(() => validateEnvelope({ ...envelope, ciphertext: '' })).toThrow('missing ciphertext')
    expect(() => validateEnvelope({ ...envelope, ciphertext: undefined })).toThrow(
      'missing ciphertext',
    )
  })
})

describe('snapshot-codec scale test', () => {
  it('round-trips a 10,000-bookmark synthetic dataset', async () => {
    const bookmarks = Array.from({ length: 10_000 }, (_, i) => ({
      id: `bm-${i}`,
      parentFolderId: `folder-${i % 100}`,
      url: `https://example.com/page/${i}`,
      title: `Bookmark ${i} - Some Title`,
      tags: ['tag-a', 'tag-b'],
      notes: `Notes for bookmark ${i}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
    }))

    const folders = Array.from({ length: 100 }, (_, i) => ({
      id: `folder-${i}`,
      parentId: i === 0 ? null : `folder-${Math.floor(i / 10)}`,
      name: `Folder ${i}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
    }))

    const payload = {
      rootFolderId: 'folder-0',
      dbVersion: 1,
      schemaVersion: 1,
      lastWriterDeviceId: 'device-abc',
      folders,
      bookmarks,
      childrenOrder: {},
    }

    const envelope = await encodeSnapshot(payload, TEST_KEY, TEST_SALT, TEST_OPTIONS)
    const decoded = await decodeSnapshot(envelope, TEST_PASSWORD)

    expect(decoded).toEqual(payload)
  })
})
