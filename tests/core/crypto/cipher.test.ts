import { describe, it, expect } from 'vitest'
import { encrypt, decrypt } from '@core/crypto/cipher'
import { deriveVaultKey, generateSalt } from '@core/crypto/kdf'
import { AES_IV_LENGTH } from '@shared/constants'

function expectBytes(actual: Uint8Array, expected: Uint8Array) {
  expect(actual.length).toBe(expected.length)
  expect(Array.from(actual)).toEqual(Array.from(expected))
}

async function makeKey(): Promise<CryptoKey> {
  return deriveVaultKey('test-password', generateSalt(), 1000)
}

describe('encrypt', () => {
  it('returns an IV of the correct length and ciphertext', async () => {
    const key = await makeKey()
    const plaintext = new TextEncoder().encode('hello world')
    const result = await encrypt(key, plaintext)

    expect(result.iv).toBeInstanceOf(Uint8Array)
    expect(result.iv.length).toBe(AES_IV_LENGTH)
    expect(result.ciphertext).toBeInstanceOf(Uint8Array)
    expect(result.ciphertext.length).toBeGreaterThan(0)
  })

  it('produces different ciphertext on each call (random IV)', async () => {
    const key = await makeKey()
    const plaintext = new TextEncoder().encode('same data')
    const a = await encrypt(key, plaintext)
    const b = await encrypt(key, plaintext)

    expect(Array.from(a.iv)).not.toEqual(Array.from(b.iv))
  })
})

describe('decrypt', () => {
  it('round-trips: encrypt then decrypt returns original plaintext', async () => {
    const key = await makeKey()
    const original = new TextEncoder().encode('secret bookmark data')
    const { iv, ciphertext } = await encrypt(key, original)
    const decrypted = await decrypt(key, iv, ciphertext)

    expectBytes(decrypted, original)
  })

  it('handles empty plaintext', async () => {
    const key = await makeKey()
    const original = new Uint8Array(0)
    const { iv, ciphertext } = await encrypt(key, original)
    const decrypted = await decrypt(key, iv, ciphertext)

    expectBytes(decrypted, original)
  })

  it('handles large plaintext', async () => {
    const key = await makeKey()
    const original = new Uint8Array(100_000)
    // Fill in chunks to respect getRandomValues 65536 limit
    for (let i = 0; i < original.length; i += 65536) {
      const chunk = original.subarray(i, Math.min(i + 65536, original.length))
      crypto.getRandomValues(chunk)
    }
    const { iv, ciphertext } = await encrypt(key, original)
    const decrypted = await decrypt(key, iv, ciphertext)

    expectBytes(decrypted, original)
  })

  it('throws on wrong key', async () => {
    const key1 = await makeKey()
    const key2 = await makeKey()
    const { iv, ciphertext } = await encrypt(key1, new TextEncoder().encode('secret'))

    await expect(decrypt(key2, iv, ciphertext)).rejects.toThrow()
  })

  it('throws on tampered ciphertext', async () => {
    const key = await makeKey()
    const { iv, ciphertext } = await encrypt(key, new TextEncoder().encode('secret'))

    // Flip a byte
    ciphertext[0] ^= 0xff

    await expect(decrypt(key, iv, ciphertext)).rejects.toThrow()
  })

  it('throws on wrong IV', async () => {
    const key = await makeKey()
    const { ciphertext } = await encrypt(key, new TextEncoder().encode('secret'))
    const wrongIv = crypto.getRandomValues(new Uint8Array(AES_IV_LENGTH))

    await expect(decrypt(key, wrongIv, ciphertext)).rejects.toThrow()
  })
})

describe('additional data (AES-GCM AAD)', () => {
  it('round-trips with the same additional data', async () => {
    const key = await makeKey()
    const plaintext = new TextEncoder().encode('payload')
    const aad = new TextEncoder().encode('header-1')
    const { iv, ciphertext } = await encrypt(key, plaintext, aad)

    expectBytes(await decrypt(key, iv, ciphertext, aad), plaintext)
  })

  it('fails with different or missing additional data', async () => {
    const key = await makeKey()
    const plaintext = new TextEncoder().encode('payload')
    const { iv, ciphertext } = await encrypt(key, plaintext, new TextEncoder().encode('header-1'))

    await expect(
      decrypt(key, iv, ciphertext, new TextEncoder().encode('header-2')),
    ).rejects.toThrow()
    await expect(decrypt(key, iv, ciphertext)).rejects.toThrow()
  })

  it('ciphertext made without additional data fails when some is supplied', async () => {
    const key = await makeKey()
    const { iv, ciphertext } = await encrypt(key, new TextEncoder().encode('x'))
    await expect(decrypt(key, iv, ciphertext, new Uint8Array([1]))).rejects.toThrow()
  })
})
