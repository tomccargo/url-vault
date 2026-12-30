import { PlatformAdapter } from './platform'
import { createGoogleWebAuth, revokeGoogleToken } from './google-web-auth'

// Web-application OAuth client used by `launchWebAuthFlow` on Chromium browsers
// that do not implement `chrome.identity.getAuthToken` (Edge, Brave, Opera, etc.).
// Public client: PKCE only, no client secret is read or sent.
const WEB_AUTH_CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID_FIREFOX as string) || ''

const webAuthFallback = createGoogleWebAuth({
  clientId: WEB_AUTH_CLIENT_ID,
  missingClientIdError:
    'Google Drive sync on this browser requires VITE_GOOGLE_CLIENT_ID_FIREFOX (Web application OAuth client) in .env.local',
})

function isEdgeBrowser(): boolean {
  return typeof navigator !== 'undefined' && /\bEdg\//.test(navigator.userAgent)
}

function isGetAuthTokenUnsupported(message: string): boolean {
  return /not supported|not implemented/i.test(message)
}

/** True when the native `getAuthToken` path is usable (Chrome itself, identity granted). */
function hasNativeAuth(): boolean {
  return !isEdgeBrowser() && typeof chrome.identity?.getAuthToken === 'function'
}

/**
 * `chrome.identity.getAuthToken`. With `interactive: false` it never shows UI
 * and fails whenever a prompt would be needed
 * (https://developer.chrome.com/docs/extensions/reference/api/identity#method-getAuthToken).
 * Rejects with the raw `lastError` message so the caller can detect "not supported".
 */
function getNativeAuthToken(interactive: boolean): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (result) => {
      const lastError = chrome.runtime.lastError
      if (lastError) {
        reject(new Error(lastError.message))
        return
      }
      // MV3 typings and Chrome 105+ may pass `{ token }` instead of a string.
      const token =
        typeof result === 'string' ? result : (result as { token?: string } | undefined)?.token
      if (!token) {
        reject(new Error('No token'))
        return
      }
      resolve(token)
    })
  })
}

function removeNativeCachedToken(token: string): Promise<void> {
  return new Promise<void>((resolve) => {
    chrome.identity.removeCachedAuthToken({ token }, () => {
      void chrome.runtime.lastError
      resolve()
    })
  })
}

export const ChromePlatform: PlatformAdapter = {
  getBrowserName() {
    return 'chrome'
  },
  googleAuth: {
    async authenticate(options?: { interactive?: boolean }): Promise<string> {
      const interactive = options?.interactive ?? true
      if (!hasNativeAuth()) {
        return webAuthFallback.authenticate({ interactive })
      }

      try {
        return await getNativeAuthToken(interactive)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        if (isGetAuthTokenUnsupported(message)) {
          return webAuthFallback.authenticate({ interactive })
        }
        if (!interactive) throw new Error('AUTH_REQUIRED', { cause: err })
        console.warn('Google sign-in failed:', message)
        throw new Error('AUTH_FAILED', { cause: err })
      }
    },

    async clearCachedToken(token: string): Promise<void> {
      await webAuthFallback.clearCachedToken(token)
      if (!isEdgeBrowser() && typeof chrome.identity?.removeCachedAuthToken === 'function') {
        await removeNativeCachedToken(token)
      }
    },

    async signOut(): Promise<void> {
      await webAuthFallback.signOut()
      if (!hasNativeAuth()) return
      try {
        // Only a token Chrome can hand out silently; never opens a window.
        const token = await getNativeAuthToken(false).catch(() => null)
        if (token) {
          await revokeGoogleToken(token)
          await removeNativeCachedToken(token)
        }
        // Chrome 87+: drop every cached token of this extension.
        if (typeof chrome.identity.clearAllCachedAuthTokens === 'function') {
          await new Promise<void>((resolve) => {
            chrome.identity.clearAllCachedAuthTokens(() => {
              void chrome.runtime.lastError
              resolve()
            })
          })
        }
      } catch (err) {
        console.warn('Google sign-out cleanup failed:', err)
      }
    },

    isSupported() {
      return true
    },
  },
  isBoundsChangedSupported() {
    return true
  },
}
