import { PlatformAdapter } from './platform'
import { createGoogleWebAuth } from './google-web-auth'

// Public OAuth client: PKCE only, no client secret is read or sent.
const GOOGLE_CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID_FIREFOX as string) || ''

export const FirefoxPlatform: PlatformAdapter = {
  getBrowserName() {
    return 'firefox'
  },
  googleAuth: createGoogleWebAuth({
    clientId: GOOGLE_CLIENT_ID,
    missingClientIdError: 'VITE_GOOGLE_CLIENT_ID_FIREFOX is not configured',
  }),
  isBoundsChangedSupported() {
    return false
  },
}
