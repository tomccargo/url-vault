import { generateCodeVerifier, generateCodeChallenge, base64UrlEncode } from '../core/crypto/pkce'
import type { GoogleAuthAdapter } from './platform'

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
/** https://developers.google.com/identity/protocols/oauth2/native-app#tokenrevoke */
export const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke'
const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata'

// Storage keys for OAuth tokens managed by the WebAuthFlow PKCE path.
// The access token and its expiry live in chrome.storage.session (memory
// only); the refresh token lives in chrome.storage.local (PLAN.md 4.3,
// disclosed in the privacy policy). Older builds kept the access token in
// storage.local: it is deleted there whenever found.
export const KEY_GOOGLE_ACCESS_TOKEN = 'google_access_token'
export const KEY_GOOGLE_REFRESH_TOKEN = 'google_refresh_token'
export const KEY_GOOGLE_EXPIRES_AT = 'google_token_expires_at'

/** Remaining lifetime (ms) below which a cached access token is refreshed. */
const EXPIRY_BUFFER_MS = 60 * 1000

export interface GoogleWebAuthConfig {
  clientId: string
  missingClientIdError?: string
}

export type GoogleWebAuthClient = GoogleAuthAdapter

/** Thrown by the token endpoint helpers; `invalidGrant` marks a rejected refresh token. */
class TokenEndpointError extends Error {
  constructor(
    code: 'AUTH_FAILED' | 'NETWORK_ERROR',
    readonly invalidGrant = false,
  ) {
    super(code)
  }
}

/** POST a form to Google's token endpoint; maps failures to sync error codes. */
async function postTokenRequest(params: Record<string, string>): Promise<Record<string, unknown>> {
  let response: Response
  try {
    response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    })
  } catch {
    throw new TokenEndpointError('NETWORK_ERROR')
  }

  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (!response.ok) {
    // Google answers a revoked, expired or otherwise invalid refresh token
    // with `invalid_grant` (RFC 6749 §5.2).
    throw new TokenEndpointError('AUTH_FAILED', data?.error === 'invalid_grant')
  }
  if (!data || typeof data.access_token !== 'string' || data.access_token === '') {
    throw new TokenEndpointError('AUTH_FAILED')
  }
  return data
}

const AUTH_ERROR_CODES = new Set(['AUTH_REQUIRED', 'AUTH_FAILED', 'NETWORK_ERROR'])

/** Map any failure to one of the auth error codes (`AUTH_FAILED` for raw errors). */
export function toAuthError(err: unknown): Error {
  if (err instanceof Error && AUTH_ERROR_CODES.has(err.message)) return new Error(err.message)
  return new Error('AUTH_FAILED')
}

/** Random OAuth `state` value from the platform CSPRNG (128 bits). */
function generateState(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return base64UrlEncode(bytes.buffer)
}

/** Revoke a token at Google. Best effort: errors are swallowed. */
export async function revokeGoogleToken(token: string): Promise<void> {
  try {
    // Token in the form body, not the URL, so it never lands in a URL log.
    await fetch(GOOGLE_REVOKE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
    })
  } catch {
    // Offline: the local tokens are gone anyway; the grant can still be
    // removed at https://myaccount.google.com/permissions.
  }
}

/**
 * Creates a Google OAuth 2.0 client using `chrome.identity.launchWebAuthFlow`
 * with Authorization Code + PKCE and no client secret. Used by Firefox and as
 * a fallback on Chromium browsers that do not implement
 * `chrome.identity.getAuthToken` (such as Microsoft Edge, Brave, Opera, and
 * Vivaldi).
 */
export function createGoogleWebAuth(config: GoogleWebAuthConfig): GoogleWebAuthClient {
  const { clientId } = config

  async function storeTokens(data: Record<string, unknown>): Promise<string> {
    const accessToken = data.access_token as string
    const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600
    await chrome.storage.session.set({
      [KEY_GOOGLE_ACCESS_TOKEN]: accessToken,
      [KEY_GOOGLE_EXPIRES_AT]: Date.now() + expiresIn * 1000,
    })
    if (typeof data.refresh_token === 'string' && data.refresh_token !== '') {
      await chrome.storage.local.set({ [KEY_GOOGLE_REFRESH_TOKEN]: data.refresh_token })
    }
    return accessToken
  }

  async function exchangeGoogleCode(
    code: string,
    verifier: string,
    redirectUri: string,
  ): Promise<string> {
    const data = await postTokenRequest({
      client_id: clientId,
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    })
    return storeTokens(data)
  }

  async function refreshGoogleToken(refreshToken: string): Promise<string> {
    const data = await postTokenRequest({
      client_id: clientId,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    })
    return storeTokens(data)
  }

  /** Delete an access token that older builds kept in storage.local. */
  async function removeLegacyAccessToken(): Promise<void> {
    const legacy = await chrome.storage.local.get([KEY_GOOGLE_ACCESS_TOKEN, KEY_GOOGLE_EXPIRES_AT])
    if (KEY_GOOGLE_ACCESS_TOKEN in legacy || KEY_GOOGLE_EXPIRES_AT in legacy) {
      await chrome.storage.local.remove([KEY_GOOGLE_ACCESS_TOKEN, KEY_GOOGLE_EXPIRES_AT])
    }
  }

  function runWebAuthFlow(): Promise<string> {
    return (async () => {
      const redirectUri = chrome.identity.getRedirectURL()
      const verifier = generateCodeVerifier()
      const challenge = await generateCodeChallenge(verifier)
      const state = generateState()

      const authUrl =
        `${GOOGLE_AUTH_ENDPOINT}?` +
        new URLSearchParams({
          client_id: clientId,
          response_type: 'code',
          redirect_uri: redirectUri,
          scope: GOOGLE_SCOPE,
          access_type: 'offline',
          prompt: 'consent',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state,
        }).toString()

      const responseUrl = await new Promise<string>((resolve, reject) => {
        chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: true }, (url) => {
          const lastError = chrome.runtime.lastError
          if (lastError || !url) {
            // Cancelled window or provider error page.
            if (lastError) console.warn('Google sign-in failed:', lastError.message)
            reject(new Error('AUTH_FAILED'))
            return
          }
          resolve(url)
        })
      })

      const parsedUrl = new URL(responseUrl)
      const code = parsedUrl.searchParams.get('code')
      if (parsedUrl.searchParams.get('state') !== state || !code) {
        throw new Error('AUTH_FAILED')
      }
      return exchangeGoogleCode(code, verifier, redirectUri)
    })()
  }

  return {
    isSupported() {
      return clientId !== ''
    },

    async authenticate(options?: { interactive?: boolean }): Promise<string> {
      const interactive = options?.interactive ?? true
      if (!clientId) {
        throw new Error(
          config.missingClientIdError ?? 'VITE_GOOGLE_CLIENT_ID_FIREFOX is not configured',
        )
      }

      await removeLegacyAccessToken()

      // 1. A valid cached access token (memory-only storage.session)
      const session = await chrome.storage.session.get([
        KEY_GOOGLE_ACCESS_TOKEN,
        KEY_GOOGLE_EXPIRES_AT,
      ])
      const accessToken = session[KEY_GOOGLE_ACCESS_TOKEN] as string | undefined
      const expiresAt = (session[KEY_GOOGLE_EXPIRES_AT] as number | undefined) ?? 0
      if (accessToken && expiresAt > Date.now() + EXPIRY_BUFFER_MS) {
        return accessToken
      }

      // 2. Silent refresh with the stored refresh token
      const local = await chrome.storage.local.get(KEY_GOOGLE_REFRESH_TOKEN)
      const refreshToken = local[KEY_GOOGLE_REFRESH_TOKEN] as string | undefined
      if (refreshToken) {
        try {
          return await refreshGoogleToken(refreshToken)
        } catch (err) {
          if (!(err instanceof TokenEndpointError) || !err.invalidGrant) {
            // Network trouble or a transient server error: keep the refresh
            // token and report the failure instead of forcing a new sign-in.
            throw toAuthError(err)
          }
          // The refresh token itself was rejected: only now is it deleted.
          await chrome.storage.local.remove(KEY_GOOGLE_REFRESH_TOKEN)
        }
      }

      // 3. Full PKCE authorization flow — only when allowed to show UI
      if (!interactive) {
        throw new Error('AUTH_REQUIRED')
      }
      try {
        return await runWebAuthFlow()
      } catch (err) {
        throw toAuthError(err)
      }
    },

    async clearCachedToken(token: string): Promise<void> {
      // A 401 invalidates this access token only; the refresh token stays.
      const session = await chrome.storage.session.get(KEY_GOOGLE_ACCESS_TOKEN)
      if (session[KEY_GOOGLE_ACCESS_TOKEN] === token) {
        await chrome.storage.session.remove([KEY_GOOGLE_ACCESS_TOKEN, KEY_GOOGLE_EXPIRES_AT])
      }
    },

    async signOut(): Promise<void> {
      try {
        const [session, local] = await Promise.all([
          chrome.storage.session.get(KEY_GOOGLE_ACCESS_TOKEN),
          chrome.storage.local.get([KEY_GOOGLE_REFRESH_TOKEN, KEY_GOOGLE_ACCESS_TOKEN]),
        ])
        const keys = [KEY_GOOGLE_ACCESS_TOKEN, KEY_GOOGLE_REFRESH_TOKEN, KEY_GOOGLE_EXPIRES_AT]
        await Promise.all([chrome.storage.session.remove(keys), chrome.storage.local.remove(keys)])

        // Revoking the refresh token also revokes its access tokens; revoke
        // the access tokens on their own when there is no refresh token.
        const refreshToken = local[KEY_GOOGLE_REFRESH_TOKEN] as string | undefined
        const accessTokens = [session[KEY_GOOGLE_ACCESS_TOKEN], local[KEY_GOOGLE_ACCESS_TOKEN]]
        if (refreshToken) {
          await revokeGoogleToken(refreshToken)
        } else {
          for (const t of new Set(accessTokens)) {
            if (typeof t === 'string' && t !== '') await revokeGoogleToken(t)
          }
        }
      } catch (err) {
        console.warn('Google sign-out cleanup failed:', err)
      }
    },
  }
}
