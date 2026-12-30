/**
 * PKCE (Proof Key for Code Exchange) utilities.
 * Uses standard Web Crypto APIs available in both browser and service worker contexts.
 */

/**
 * Base64url encodes an ArrayBuffer.
 * Replaces '+' with '-', '/' with '_', and removes padding '='.
 */
export function base64UrlEncode(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}

/**
 * Generates a high-entropy PKCE code verifier.
 * Returns a 43-character base64url-encoded random string (from 32 random bytes).
 */
export function generateCodeVerifier(): string {
  const array = new Uint8Array(32)
  crypto.getRandomValues(array)
  return base64UrlEncode(array.buffer)
}

/**
 * Generates a PKCE code challenge from a code verifier.
 * Uses SHA-256 to hash the verifier and encodes it in base64url format.
 */
export async function generateCodeChallenge(verifier: string): Promise<string> {
  const encoder = new TextEncoder()
  const data = encoder.encode(verifier)
  const hash = await crypto.subtle.digest('SHA-256', data)
  return base64UrlEncode(hash)
}
