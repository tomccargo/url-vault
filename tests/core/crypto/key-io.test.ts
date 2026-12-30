import { describe, it, expect } from 'vitest'
import { exportKeyBytes, importKeyBytes } from '@core/crypto/key-io'
import { deriveVaultKey, generateSalt } from '@core/crypto/kdf'
import { encrypt, decrypt } from '@core/crypto/cipher'
import { AES_KEY_LENGTH } from '@shared/constants'

async function makeKey(): Promise<CryptoKey> {
  return deriveVaultKey('test-password', generateSalt(), 1000)
}

describe('exportKeyBytes / importKeyBytes', () => {
  it('round-trips: imported key decrypts what the original encrypted', async () => {
    const original = await makeKey()
    const exported = await exportKeyBytes(original)
    const imported = await importKeyBytes(exported)

    const plaintext = new TextEncoder().encode('vault payload')
    const { iv, ciphertext } = await encrypt(original, plaintext)
    const decrypted = await decrypt(imported, iv, ciphertext)

    expect(Array.from(decrypted)).toEqual(Array.from(plaintext))
  })

  it('round-trips in the other direction: original decrypts what the imported key encrypted', async () => {
    const original = await makeKey()
    const imported = await importKeyBytes(await exportKeyBytes(original))

    const plaintext = new TextEncoder().encode('other direction')
    const { iv, ciphertext } = await encrypt(imported, plaintext)
    const decrypted = await decrypt(original, iv, ciphertext)

    expect(Array.from(decrypted)).toEqual(Array.from(plaintext))
  })

  it('exports base64 of the raw key length', async () => {
    const exported = await exportKeyBytes(await makeKey())
    const raw = atob(exported)
    expect(raw.length).toBe(AES_KEY_LENGTH / 8)
  })

  it('imports as a non-extractable AES-GCM key', async () => {
    const imported = await importKeyBytes(await exportKeyBytes(await makeKey()))

    expect(imported.extractable).toBe(false)
    expect(imported.algorithm).toMatchObject({ name: 'AES-GCM' })
    expect(imported.usages).toContain('encrypt')
    expect(imported.usages).toContain('decrypt')
    await expect(crypto.subtle.exportKey('raw', imported)).rejects.toThrow()
  })
})
