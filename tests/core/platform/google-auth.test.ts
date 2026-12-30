import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/** In-memory chrome.storage area with the promise API. */
function makeArea() {
  const data: Record<string, unknown> = {}
  return {
    data,
    get: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys]
      const out: Record<string, unknown> = {}
      for (const k of list) if (k in data) out[k] = data[k]
      return out
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(data, items)
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k]
    }),
  }
}

const REDIRECT = 'https://ext-id.chromiumapp.org/'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'

let local: ReturnType<typeof makeArea>
let session: ReturnType<typeof makeArea>
let fetchMock: ReturnType<typeof vi.fn>
const originalChrome = globalThis.chrome
const originalFetch = globalThis.fetch

function tokenResponse(body: Record<string, unknown>, ok = true, status = 200) {
  return { ok, status, json: async () => body }
}

/** Form body of the n-th fetch call as an object. */
function formBody(call: number): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(fetchMock.mock.calls[call][1].body as string))
}

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('VITE_GOOGLE_CLIENT_ID_FIREFOX', 'web-client.apps.googleusercontent.com')
  local = makeArea()
  session = makeArea()
  fetchMock = vi.fn()
  globalThis.fetch = fetchMock as unknown as typeof fetch
  ;(globalThis as any).chrome = {
    runtime: { lastError: undefined },
    storage: { local, session },
    identity: {
      getRedirectURL: vi.fn(() => REDIRECT),
      launchWebAuthFlow: vi.fn((opts: { url: string }, cb: (url?: string) => void) => {
        const state = new URL(opts.url).searchParams.get('state')
        cb(`${REDIRECT}?code=auth-code&state=${state}`)
      }),
    },
  }
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  globalThis.chrome = originalChrome
  globalThis.fetch = originalFetch
})

/** Replaces the callback-style launchWebAuthFlow mock (the typings also declare a promise overload). */
function mockWebAuthFlow(impl: (opts: { url: string }, cb: (url?: string) => void) => void) {
  ;(chrome.identity.launchWebAuthFlow as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    impl,
  )
}

async function webAuth() {
  const { createGoogleWebAuth } = await import('../../../src/platform/google-web-auth')
  return createGoogleWebAuth({ clientId: 'web-client.apps.googleusercontent.com' })
}

describe('createGoogleWebAuth (launchWebAuthFlow + PKCE)', () => {
  it('interactive flow: PKCE only, no client secret, random state, tokens stored apart', async () => {
    const randomSpy = vi.spyOn(Math, 'random')
    const getRandomSpy = vi.spyOn(crypto, 'getRandomValues')
    fetchMock.mockResolvedValueOnce(
      tokenResponse({ access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600 }),
    )

    const token = await (await webAuth()).authenticate()

    expect(token).toBe('at-1')
    expect(randomSpy).not.toHaveBeenCalled()
    expect(getRandomSpy).toHaveBeenCalled()

    const authUrl = new URL(vi.mocked(chrome.identity.launchWebAuthFlow).mock.calls[0][0].url!)
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authUrl.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{22}$/)

    expect(fetchMock.mock.calls[0][0]).toBe(TOKEN_URL)
    const body = formBody(0)
    expect(body.grant_type).toBe('authorization_code')
    expect(body.code_verifier).toBeTruthy()
    expect(body).not.toHaveProperty('client_secret')

    // Access token + expiry in memory-only storage.session; refresh token in storage.local.
    expect(session.data.google_access_token).toBe('at-1')
    expect(session.data.google_token_expires_at).toBeGreaterThan(Date.now())
    expect(local.data.google_refresh_token).toBe('rt-1')
    expect(local.data).not.toHaveProperty('google_access_token')
  })

  it('rejects a response with a wrong state as AUTH_FAILED', async () => {
    mockWebAuthFlow((_o, cb) => cb(`${REDIRECT}?code=c&state=forged`))
    await expect((await webAuth()).authenticate()).rejects.toThrow(/^AUTH_FAILED$/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a cancelled window is AUTH_FAILED', async () => {
    mockWebAuthFlow((_o, cb) => {
      ;(chrome.runtime as any).lastError = { message: 'The user did not approve access.' }
      cb(undefined)
      ;(chrome.runtime as any).lastError = undefined
    })
    await expect((await webAuth()).authenticate()).rejects.toThrow(/^AUTH_FAILED$/)
  })

  it('returns a valid cached access token without any request', async () => {
    session.data.google_access_token = 'cached'
    session.data.google_token_expires_at = Date.now() + 10 * 60_000
    expect(await (await webAuth()).authenticate({ interactive: false })).toBe('cached')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('deletes a legacy access token from storage.local and never uses it', async () => {
    local.data.google_access_token = 'legacy'
    local.data.google_token_expires_at = Date.now() + 10 * 60_000
    await expect((await webAuth()).authenticate({ interactive: false })).rejects.toThrow(
      'AUTH_REQUIRED',
    )
    expect(local.data).not.toHaveProperty('google_access_token')
    expect(local.data).not.toHaveProperty('google_token_expires_at')
  })

  it('non-interactive: refreshes silently with the stored refresh token (no secret)', async () => {
    local.data.google_refresh_token = 'rt-1'
    fetchMock.mockResolvedValueOnce(tokenResponse({ access_token: 'at-2', expires_in: 3600 }))

    expect(await (await webAuth()).authenticate({ interactive: false })).toBe('at-2')
    expect(formBody(0)).toEqual({
      client_id: 'web-client.apps.googleusercontent.com',
      grant_type: 'refresh_token',
      refresh_token: 'rt-1',
    })
    expect(chrome.identity.launchWebAuthFlow).not.toHaveBeenCalled()
    expect(local.data.google_refresh_token).toBe('rt-1')
  })

  it('non-interactive without a refresh token: AUTH_REQUIRED, no window', async () => {
    await expect((await webAuth()).authenticate({ interactive: false })).rejects.toThrow(
      'AUTH_REQUIRED',
    )
    expect(chrome.identity.launchWebAuthFlow).not.toHaveBeenCalled()
  })

  it('invalid_grant deletes the refresh token; non-interactive then needs sign-in', async () => {
    local.data.google_refresh_token = 'revoked'
    fetchMock.mockResolvedValueOnce(tokenResponse({ error: 'invalid_grant' }, false, 400))

    await expect((await webAuth()).authenticate({ interactive: false })).rejects.toThrow(
      'AUTH_REQUIRED',
    )
    expect(local.data).not.toHaveProperty('google_refresh_token')
    expect(chrome.identity.launchWebAuthFlow).not.toHaveBeenCalled()
  })

  it('invalid_grant in interactive mode falls back to the full flow', async () => {
    local.data.google_refresh_token = 'revoked'
    fetchMock
      .mockResolvedValueOnce(tokenResponse({ error: 'invalid_grant' }, false, 400))
      .mockResolvedValueOnce(tokenResponse({ access_token: 'at-3', refresh_token: 'rt-3' }))

    expect(await (await webAuth()).authenticate()).toBe('at-3')
    expect(local.data.google_refresh_token).toBe('rt-3')
  })

  it.each([
    [
      'a server error',
      () => fetchMock.mockResolvedValueOnce(tokenResponse({}, false, 503)),
      'AUTH_FAILED',
    ],
    [
      'a 401 that is not invalid_grant',
      () => fetchMock.mockResolvedValueOnce(tokenResponse({ error: 'invalid_client' }, false, 401)),
      'AUTH_FAILED',
    ],
    [
      'a network failure',
      () => fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')),
      'NETWORK_ERROR',
    ],
  ])('keeps the refresh token on %s', async (_label, arrange, code) => {
    local.data.google_refresh_token = 'rt-keep'
    arrange()
    await expect((await webAuth()).authenticate()).rejects.toThrow(code)
    expect(local.data.google_refresh_token).toBe('rt-keep')
    expect(chrome.identity.launchWebAuthFlow).not.toHaveBeenCalled()
  })

  it('clearCachedToken drops the access token only, never the refresh token', async () => {
    session.data.google_access_token = 'at-1'
    session.data.google_token_expires_at = Date.now() + 60_000
    local.data.google_refresh_token = 'rt-1'

    await (await webAuth()).clearCachedToken('at-1')

    expect(session.data).not.toHaveProperty('google_access_token')
    expect(local.data.google_refresh_token).toBe('rt-1')
  })

  it('signOut removes every token and revokes the refresh token in a POST body', async () => {
    session.data.google_access_token = 'at-1'
    session.data.google_token_expires_at = 1
    local.data.google_refresh_token = 'rt-1'
    local.data.google_access_token = 'legacy'
    fetchMock.mockResolvedValue({ ok: true, status: 200 })

    await (await webAuth()).signOut()

    expect(session.data).toEqual({})
    expect(local.data).toEqual({})
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(REVOKE_URL)
    expect(init.method).toBe('POST')
    expect(formBody(0)).toEqual({ token: 'rt-1' })
  })

  it('signOut revokes access tokens when there is no refresh token, and never throws', async () => {
    session.data.google_access_token = 'at-1'
    fetchMock.mockRejectedValue(new TypeError('offline'))
    await expect((await webAuth()).signOut()).resolves.toBeUndefined()
    expect(formBody(0)).toEqual({ token: 'at-1' })
    expect(session.data).toEqual({})
  })
})

describe('ChromePlatform.googleAuth', () => {
  function withNativeIdentity(getAuthToken: (opts: any, cb: any) => void) {
    Object.assign(chrome.identity, {
      getAuthToken: vi.fn(getAuthToken),
      removeCachedAuthToken: vi.fn((_o: any, cb: () => void) => cb()),
      clearAllCachedAuthTokens: vi.fn((cb: () => void) => cb()),
    })
  }

  it('passes the interactive flag to getAuthToken', async () => {
    withNativeIdentity((_o, cb) => cb('native'))
    const { ChromePlatform } = await import('../../../src/platform/chrome')

    expect(await ChromePlatform.googleAuth.authenticate({ interactive: false })).toBe('native')
    expect(vi.mocked(chrome.identity.getAuthToken).mock.calls[0][0]).toEqual({
      interactive: false,
    })
    await ChromePlatform.googleAuth.authenticate()
    expect(vi.mocked(chrome.identity.getAuthToken).mock.calls[1][0]).toEqual({ interactive: true })
  })

  it('non-interactive failure is AUTH_REQUIRED; interactive failure is AUTH_FAILED', async () => {
    withNativeIdentity((_o, cb) => {
      ;(chrome.runtime as any).lastError = { message: 'OAuth2 not granted or revoked.' }
      cb(undefined)
      ;(chrome.runtime as any).lastError = undefined
    })
    const { ChromePlatform } = await import('../../../src/platform/chrome')
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(ChromePlatform.googleAuth.authenticate({ interactive: false })).rejects.toThrow(
      /^AUTH_REQUIRED$/,
    )
    await expect(ChromePlatform.googleAuth.authenticate()).rejects.toThrow(/^AUTH_FAILED$/)
    expect(chrome.identity.launchWebAuthFlow).not.toHaveBeenCalled()
  })

  it('falls back to the web flow (keeping the flag) when getAuthToken is unsupported', async () => {
    withNativeIdentity((_o, cb) => {
      ;(chrome.runtime as any).lastError = {
        message: 'This API is not supported on Microsoft Edge.',
      }
      cb(undefined)
      ;(chrome.runtime as any).lastError = undefined
    })
    const { ChromePlatform } = await import('../../../src/platform/chrome')

    await expect(ChromePlatform.googleAuth.authenticate({ interactive: false })).rejects.toThrow(
      'AUTH_REQUIRED',
    )
    expect(chrome.identity.launchWebAuthFlow).not.toHaveBeenCalled()

    fetchMock.mockResolvedValueOnce(tokenResponse({ access_token: 'edge', refresh_token: 'r' }))
    expect(await ChromePlatform.googleAuth.authenticate()).toBe('edge')
    expect(formBody(0)).not.toHaveProperty('client_secret')
  })

  it('does not fall back to the web flow when the user cancels the native prompt', async () => {
    withNativeIdentity((_o, cb) => {
      ;(chrome.runtime as any).lastError = { message: 'The user did not approve access.' }
      cb(undefined)
      ;(chrome.runtime as any).lastError = undefined
    })
    const { ChromePlatform } = await import('../../../src/platform/chrome')
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(ChromePlatform.googleAuth.authenticate()).rejects.toThrow(/^AUTH_FAILED$/)
    expect(chrome.identity.launchWebAuthFlow).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('signOut revokes and removes the native cached token and the web-flow tokens', async () => {
    withNativeIdentity((opts, cb) => cb(opts.interactive ? 'never' : 'native-tok'))
    local.data.google_refresh_token = 'rt'
    fetchMock.mockResolvedValue({ ok: true, status: 200 })
    const { ChromePlatform } = await import('../../../src/platform/chrome')

    await ChromePlatform.googleAuth.signOut()

    expect(vi.mocked(chrome.identity.getAuthToken).mock.calls[0][0]).toEqual({ interactive: false })
    const revoked = fetchMock.mock.calls.map((_c, i) => formBody(i).token)
    expect(revoked).toEqual(['rt', 'native-tok'])
    expect(chrome.identity.removeCachedAuthToken).toHaveBeenCalledWith(
      { token: 'native-tok' },
      expect.any(Function),
    )
    expect(chrome.identity.clearAllCachedAuthTokens).toHaveBeenCalledOnce()
    expect(local.data).toEqual({})
  })

  it('clearCachedToken removes the native cached token and keeps the refresh token', async () => {
    withNativeIdentity((_o, cb) => cb('x'))
    local.data.google_refresh_token = 'rt'
    session.data.google_access_token = 'tok-123'
    const { ChromePlatform } = await import('../../../src/platform/chrome')

    await ChromePlatform.googleAuth.clearCachedToken('tok-123')

    expect(session.data).not.toHaveProperty('google_access_token')
    expect(local.data.google_refresh_token).toBe('rt')
    expect(chrome.identity.removeCachedAuthToken).toHaveBeenCalledWith(
      { token: 'tok-123' },
      expect.any(Function),
    )
  })
})

describe('no client secret anywhere', () => {
  it('the platform sources never read VITE_GOOGLE_CLIENT_SECRET_FIREFOX', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    for (const f of ['chrome.ts', 'firefox.ts', 'google-web-auth.ts', 'platform.ts']) {
      const src = fs.readFileSync(path.resolve(__dirname, '../../../src/platform', f), 'utf8')
      expect(src).not.toMatch(/CLIENT_SECRET|client_secret/)
    }
  })
})
