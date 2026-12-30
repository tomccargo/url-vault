import { AES_IV_LENGTH } from '@shared/constants'

/** Result of {@link encrypt}: the random IV and the AES-GCM ciphertext (tag appended). */
export interface CipherResult {
  iv: Uint8Array
  ciphertext: Uint8Array
}

/**
 * Build the AES-GCM parameters. `additionalData` is authenticated but not
 * encrypted; the same bytes must be passed to decrypt, or decryption throws
 * (https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams).
 * It is omitted entirely when not given, which keeps version-1 envelopes
 * (encrypted without additional data) decryptable.
 */
function gcmParams(iv: Uint8Array, additionalData?: Uint8Array): AesGcmParams {
  return additionalData === undefined
    ? { name: 'AES-GCM', iv: iv as BufferSource }
    : { name: 'AES-GCM', iv: iv as BufferSource, additionalData: additionalData as BufferSource }
}

/**
 * Encrypt plaintext using AES-GCM with a random IV.
 * @param additionalData optional bytes to authenticate along with the
 *   ciphertext (not encrypted); decryption must supply the same bytes.
 */
export async function encrypt(
  key: CryptoKey,
  plaintext: Uint8Array,
  additionalData?: Uint8Array,
): Promise<CipherResult> {
  const iv = crypto.getRandomValues(new Uint8Array(AES_IV_LENGTH))
  const ciphertext = await crypto.subtle.encrypt(
    gcmParams(iv, additionalData),
    key,
    plaintext as BufferSource,
  )
  return { iv, ciphertext: new Uint8Array(ciphertext) }
}

/**
 * Decrypt ciphertext using AES-GCM.
 * Throws if the key, IV, ciphertext or additional data is wrong
 * (authentication failure).
 */
export async function decrypt(
  key: CryptoKey,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  additionalData?: Uint8Array,
): Promise<Uint8Array> {
  const plaintext = await crypto.subtle.decrypt(
    gcmParams(iv, additionalData),
    key,
    ciphertext as BufferSource,
  )
  return new Uint8Array(plaintext)
}
