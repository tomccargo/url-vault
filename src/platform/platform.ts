import { ChromePlatform } from './chrome'
import { FirefoxPlatform } from './firefox'

declare const __TARGET_BROWSER__: 'chrome' | 'firefox'

/** Google OAuth operations every platform provides for Drive sync. */
export interface GoogleAuthAdapter {
  /**
   * Returns a Google access token. With `interactive: false` only a cached or
   * silently refreshed token is used and `AUTH_REQUIRED` is thrown when that
   * is impossible; no window is opened. Defaults to `interactive: true`.
   * Errors are the sync codes `AUTH_REQUIRED`, `AUTH_FAILED` or `NETWORK_ERROR`.
   */
  authenticate(options?: { interactive?: boolean }): Promise<string>
  /** Drops one access token (for example after a 401) from every cache; keeps the refresh token. */
  clearCachedToken(token: string): Promise<void>
  /** Removes all stored and cached tokens and revokes them at Google where possible. Never throws. */
  signOut(): Promise<void>
  isSupported(): boolean
}

export interface PlatformAdapter {
  getBrowserName(): 'chrome' | 'firefox'
  googleAuth: GoogleAuthAdapter
  isBoundsChangedSupported(): boolean
}

export const Platform: PlatformAdapter =
  __TARGET_BROWSER__ === 'chrome' ? ChromePlatform : FirefoxPlatform
