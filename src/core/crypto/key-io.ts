/**
 * Encode raw bytes as a base64 string (for caching binary material in
 * `chrome.storage.session`, which only holds JSON-serializable values).
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

/**
 * Decode a base64 string produced by {@link bytesToBase64} back into bytes.
 */
export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/**
 * Serialize a vault CryptoKey to base64 so it can be cached in
 * `chrome.storage.session` across background restarts. Requires the key to be
 * extractable (keys from `deriveVaultKey` are).
 */
export async function exportKeyBytes(key: CryptoKey): Promise<string> {
  const raw = await crypto.subtle.exportKey('raw', key)
  return bytesToBase64(new Uint8Array(raw))
}

/**
 * Rehydrate a vault CryptoKey from its base64 export. The imported key is
 * non-extractable: once rehydrated it never needs to be exported again — the
 * base64 copy in `chrome.storage.session` remains the cached form.
 */
export async function importKeyBytes(base64: string): Promise<CryptoKey> {
  const bytes = base64ToBytes(base64)
  return crypto.subtle.importKey('raw', bytes as BufferSource, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ])
}
