import { KDF_ITERATIONS, KDF_HASH, KDF_SALT_LENGTH, AES_KEY_LENGTH } from '@shared/constants'

/**
 * Generate a random salt for key derivation.
 */
export function generateSalt(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(KDF_SALT_LENGTH))
}

/**
 * Derive the vault's AES-GCM CryptoKey from a password using PBKDF2-SHA256.
 *
 * Called only at unlock, restore, and password change (rekey) — never per
 * mutation. The salt is stable per vault and rotates only on password change.
 *
 * The returned key is extractable so it can be cached across background
 * restarts via `exportKeyBytes` in `key-io.ts` (`chrome.storage.session`).
 */
export async function deriveVaultKey(
  password: string,
  salt: Uint8Array,
  iterations: number = KDF_ITERATIONS,
): Promise<CryptoKey> {
  const encoder = new TextEncoder()
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  )

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: KDF_HASH,
    },
    keyMaterial,
    { name: 'AES-GCM', length: AES_KEY_LENGTH },
    true,
    ['encrypt', 'decrypt'],
  )
}
