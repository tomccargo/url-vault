import { describe, it, expect } from 'vitest'
import { deriveVaultKey, generateSalt } from '@core/crypto/kdf'
import { KDF_SALT_LENGTH } from '@shared/constants'

describe('generateSalt', () => {
  it('returns a Uint8Array of the correct length', () => {
    const salt = generateSalt()
    expect(salt).toBeInstanceOf(Uint8Array)
    expect(salt.length).toBe(KDF_SALT_LENGTH)
  })

  it('returns different values on each call', () => {
    const a = generateSalt()
    const b = generateSalt()
    expect(a).not.toEqual(b)
  })
})

describe('deriveVaultKey', () => {
  it('derives a CryptoKey from a password and salt', async () => {
    const salt = generateSalt()
    const key = await deriveVaultKey('test-password', salt, 1000)
    expect(key).toBeDefined()
    expect(key.type).toBe('secret')
    expect(key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 })
    expect(key.usages).toContain('encrypt')
    expect(key.usages).toContain('decrypt')
    // Extractable so the key can be cached in storage.session (Phase 3)
    expect(key.extractable).toBe(true)
  })

  it('produces the same key for the same password and salt', async () => {
    const salt = generateSalt()
    const key1 = await deriveVaultKey('password', salt, 1000)
    const key2 = await deriveVaultKey('password', salt, 1000)

    // Verify equivalence by encrypting with one key and decrypting with the other
    const data = new Uint8Array([1, 2, 3, 4])
    const iv = new Uint8Array(12)

    const ct1 = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key1, data)
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key2, ct1)
    expect(new Uint8Array(pt)).toEqual(data)
  })

  it('produces different keys for different passwords', async () => {
    const salt = generateSalt()
    const key1 = await deriveVaultKey('password-a', salt, 1000)
    const key2 = await deriveVaultKey('password-b', salt, 1000)

    const data = new Uint8Array([1, 2, 3, 4])
    const iv = new Uint8Array(12)

    const ct1 = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key1, data)
    await expect(crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key2, ct1)).rejects.toThrow()
  })

  it('produces different keys for different salts', async () => {
    const salt1 = generateSalt()
    const salt2 = generateSalt()
    const key1 = await deriveVaultKey('same-password', salt1, 1000)
    const key2 = await deriveVaultKey('same-password', salt2, 1000)

    const data = new Uint8Array([1, 2, 3, 4])
    const iv = new Uint8Array(12)

    const ct1 = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key1, data)
    await expect(crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key2, ct1)).rejects.toThrow()
  })
})
