import { describe, it, expect } from 'vitest'
import {
  generateCodeVerifier,
  generateCodeChallenge,
  base64UrlEncode,
} from '../../../src/core/crypto/pkce'

describe('PKCE Utilities', () => {
  describe('base64UrlEncode', () => {
    it('should encode ArrayBuffer using base64url format', () => {
      const bytes = new Uint8Array([0, 1, 2, 3, 255])
      const encoded = base64UrlEncode(bytes.buffer)
      expect(encoded).toBe('AAECA_8')
      expect(encoded).not.toContain('+')
      expect(encoded).not.toContain('/')
      expect(encoded).not.toContain('=')
    })
  })

  describe('generateCodeVerifier', () => {
    it('should generate a 43-character string', () => {
      const verifier = generateCodeVerifier()
      expect(verifier).toHaveLength(43)
    })

    it('should only contain URL-safe characters', () => {
      const verifier = generateCodeVerifier()
      expect(verifier).toMatch(/^[A-Za-z0-9\-_.~]+$/)
    })

    it('should generate unique values', () => {
      const verifier1 = generateCodeVerifier()
      const verifier2 = generateCodeVerifier()
      expect(verifier1).not.toBe(verifier2)
    })
  })

  describe('generateCodeChallenge', () => {
    it('should generate a valid challenge for a known verifier (RFC 7636 test vector)', async () => {
      // RFC 7636 Appendix B test vector
      const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
      const expectedChallenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'

      const challenge = await generateCodeChallenge(verifier)
      expect(challenge).toBe(expectedChallenge)
    })

    it('should generate different challenges for different verifiers', async () => {
      const verifier1 = generateCodeVerifier()
      const verifier2 = generateCodeVerifier()
      const challenge1 = await generateCodeChallenge(verifier1)
      const challenge2 = await generateCodeChallenge(verifier2)
      expect(challenge1).not.toBe(challenge2)
    })
  })
})
