import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { requestSyncPermissions } from '../../src/options/utils/syncPermissions'
import {
  firefoxMajorVersion,
  hasSyncDataConsent,
  supportsDataCollectionConsent,
  syncPermissionRequest,
} from '../../src/platform/data-consent'
import * as dataConsent from '../../src/platform/data-consent'

const ORIGINS = ['https://www.googleapis.com/*']
const FF_139 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:139.0) Gecko/20100101 Firefox/139.0'
const FF_140 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0'
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

describe('requestSyncPermissions (Chrome build)', () => {
  const originalChrome = globalThis.chrome

  beforeEach(() => {
    globalThis.chrome = {
      permissions: {
        contains: vi.fn(),
        request: vi.fn(),
      },
    } as any
  })

  afterEach(() => {
    globalThis.chrome = originalChrome
  })

  it('calls permissions.request() directly, without a contains() await before it', async () => {
    vi.mocked(chrome.permissions.request).mockResolvedValue(true as never)

    const result = await requestSyncPermissions()

    expect(result).toBe(true)
    expect(chrome.permissions.request).toHaveBeenCalledWith({
      permissions: ['identity'],
      origins: ORIGINS,
    })
    expect(chrome.permissions.contains).not.toHaveBeenCalled()
  })

  it('returns false when the user denies the request', async () => {
    vi.mocked(chrome.permissions.request).mockResolvedValue(false as never)
    expect(await requestSyncPermissions()).toBe(false)
    expect(chrome.permissions.request).toHaveBeenCalledOnce()
  })

  it('returns false when the request rejects (e.g. outside a user action)', async () => {
    vi.mocked(chrome.permissions.request).mockRejectedValue(
      new Error('permissions.request may only be called from a user input handler') as never,
    )
    expect(await requestSyncPermissions()).toBe(false)
  })

  it('retries without data_collection, still synchronously, when the browser rejects the key', async () => {
    vi.spyOn(dataConsent, 'syncPermissionRequest').mockReturnValue({
      origins: ORIGINS,
      data_collection: ['bookmarksInfo'],
    })
    const request = vi.mocked(chrome.permissions.request)
    request.mockImplementationOnce(() => {
      throw new Error(
        'Type error for parameter permissions (Unexpected property "data_collection")',
      )
    })
    request.mockResolvedValueOnce(true as never)

    expect(await requestSyncPermissions()).toBe(true)
    expect(request).toHaveBeenNthCalledWith(2, { origins: ORIGINS })
    vi.restoreAllMocks()
  })

  it('returns false when chrome.permissions is unavailable', async () => {
    delete (globalThis as any).chrome
    expect(await requestSyncPermissions()).toBe(false)
  })
})

describe('Firefox data collection consent', () => {
  const originalChrome = globalThis.chrome

  afterEach(() => {
    globalThis.chrome = originalChrome
  })

  it('reads the Firefox major version from the user agent', () => {
    expect(firefoxMajorVersion(FF_140)).toBe(140)
    expect(firefoxMajorVersion(FF_139)).toBe(139)
    expect(firefoxMajorVersion(CHROME_UA)).toBeNull()
  })

  it('supports the built-in consent on Firefox 140+ only', () => {
    expect(supportsDataCollectionConsent('firefox', FF_140)).toBe(true)
    expect(supportsDataCollectionConsent('firefox', FF_139)).toBe(false)
    expect(supportsDataCollectionConsent('chrome', FF_140)).toBe(false)
  })

  it('builds one request per browser: identity on Chrome, data_collection on Firefox 140+', () => {
    expect(syncPermissionRequest('chrome', CHROME_UA)).toEqual({
      permissions: ['identity'],
      origins: ORIGINS,
    })
    expect(syncPermissionRequest('firefox', FF_139)).toEqual({ origins: ORIGINS })
    expect(syncPermissionRequest('firefox', FF_140)).toEqual({
      origins: ORIGINS,
      data_collection: ['bookmarksInfo'],
    })
  })

  it('hasSyncDataConsent: Chrome and Firefox below 140 need no grant', async () => {
    globalThis.chrome = {
      permissions: { getAll: vi.fn().mockResolvedValue({ origins: [], permissions: [] }) },
    } as any
    expect(await hasSyncDataConsent('chrome')).toBe(true)
    // No data_collection key in getAll(): a Firefox without built-in consent
    expect(await hasSyncDataConsent('firefox')).toBe(true)
  })

  it('hasSyncDataConsent: Firefox 140+ needs bookmarksInfo granted', async () => {
    const getAll = vi.fn().mockResolvedValue({ origins: [], permissions: [], data_collection: [] })
    globalThis.chrome = { permissions: { getAll } } as any
    expect(await hasSyncDataConsent('firefox')).toBe(false)

    getAll.mockResolvedValue({ origins: [], permissions: [], data_collection: ['bookmarksInfo'] })
    expect(await hasSyncDataConsent('firefox')).toBe(true)

    getAll.mockRejectedValue(new Error('boom'))
    expect(await hasSyncDataConsent('firefox')).toBe(false)
  })
})
