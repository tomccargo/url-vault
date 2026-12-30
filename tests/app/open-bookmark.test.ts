import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useBookmarks } from '../../src/app/hooks/useBookmarks'
import { MessageType } from '../../src/core/messaging/protocol'

/** `isAllowedIncognitoAccess` resolves `allowed` (its typings only declare the callback form). */
function allowIncognito(allowed: boolean) {
  vi.mocked(
    chrome.extension.isAllowedIncognitoAccess as unknown as () => Promise<boolean>,
  ).mockResolvedValue(allowed)
}

/** `windows.getAll` resolves `windows` (`vi.mocked` alone picks its callback overload). */
function mockOpenWindows(windows: chrome.windows.Window[]) {
  vi.mocked(chrome.windows.getAll as () => Promise<chrome.windows.Window[]>).mockResolvedValue(
    windows,
  )
}

let mockOpenInBackground = true
let mockIncognito = true
let mockOpenInNewTab: boolean | undefined = undefined
let mockCtrlCurrent: boolean | undefined = undefined

// Mock useMessaging hook
vi.mock('../../src/app/hooks/useMessaging', () => ({
  useMessaging: () => ({
    port: {
      postMessage: vi.fn(),
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
      onDisconnect: {
        addListener: vi.fn(),
      },
    },
  }),
}))

// Mock rpcCall to simulate settings lookup
vi.mock('../../src/core/messaging/rpc', () => ({
  rpcCall: vi.fn(async (port: any, type: string, payload: any) => {
    if (type === MessageType.SETTINGS_GET) {
      if (payload.key === 'always_incognito') {
        return { value: mockIncognito }
      }
      if (payload.key === 'open_tabs_in_background') {
        return { value: mockOpenInBackground }
      }
      if (payload.key === 'open_in_new_tab') {
        return { value: mockOpenInNewTab }
      }
      if (payload.key === 'ctrl_click_current_tab') {
        return { value: mockCtrlCurrent }
      }
    }
    return { value: undefined }
  }),
}))

describe('openBookmark hook', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockOpenInBackground = true
    mockIncognito = true
    mockOpenInNewTab = undefined
    mockCtrlCurrent = undefined

    // Mock global chrome API
    global.chrome = {
      windows: {
        create: vi.fn(async () => ({ id: 123 })),
        getCurrent: vi.fn(async () => ({ type: 'popup', incognito: false })),
        getLastFocused: vi.fn(async () => ({ id: 7, type: 'normal', incognito: false })),
        getAll: vi.fn(async () => []),
        update: vi.fn(),
      },
      tabs: {
        create: vi.fn(),
        update: vi.fn(),
        query: vi.fn(async () => [{ id: 99 }]),
      },
      extension: {
        isAllowedIncognitoAccess: vi.fn(),
      },
    } as any
  })

  it('creates new incognito window if always_incognito is enabled, allowed, and no incognito window exists', async () => {
    allowIncognito(true)
    mockOpenWindows([]) // no open windows

    const { result } = renderHook(() => useBookmarks())

    const bookmark = {
      id: '1',
      parentFolderId: 'root',
      title: 'Test',
      url: 'https://example.com',
      createdAt: '',
      updatedAt: '',
      deletedAt: null,
      tags: [],
      notes: '',
    }
    await result.current.openBookmark(bookmark)

    expect(chrome.extension.isAllowedIncognitoAccess).toHaveBeenCalled()
    expect(chrome.windows.create).toHaveBeenCalledWith({
      url: 'https://example.com',
      incognito: true,
      focused: false, // mockOpenInBackground is true, so focused is false
    })
    expect(chrome.tabs.create).not.toHaveBeenCalled()
  })

  it('reuses existing incognito window if one exists', async () => {
    allowIncognito(true)
    mockOpenWindows([{ id: 456, type: 'normal', incognito: true, focused: true } as any])

    const { result } = renderHook(() => useBookmarks())

    const bookmark = {
      id: '1',
      parentFolderId: 'root',
      title: 'Test',
      url: 'https://example.com',
      createdAt: '',
      updatedAt: '',
      deletedAt: null,
      tags: [],
      notes: '',
    }
    await result.current.openBookmark(bookmark)

    // Should create a tab in the existing window 456 instead of creating a new window
    expect(chrome.windows.create).not.toHaveBeenCalled()
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      windowId: 456,
      url: 'https://example.com',
      active: false, // mockOpenInBackground is true, so active is false
    })
  })

  it('honors foreground setting if open_tabs_in_background is false', async () => {
    mockOpenInBackground = false
    allowIncognito(true)
    mockOpenWindows([{ id: 456, type: 'normal', incognito: true, focused: true } as any])

    const { result } = renderHook(() => useBookmarks())

    const bookmark = {
      id: '1',
      parentFolderId: 'root',
      title: 'Test',
      url: 'https://example.com',
      createdAt: '',
      updatedAt: '',
      deletedAt: null,
      tags: [],
      notes: '',
    }
    await result.current.openBookmark(bookmark)

    // Should create tab as active and update window focus
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      windowId: 456,
      url: 'https://example.com',
      active: true,
    })
    expect(chrome.windows.update).toHaveBeenCalledWith(456, { focused: true })
  })

  it('blocks opening and does not fall back to normal tab when always_incognito is enabled but private browsing access is not allowed', async () => {
    allowIncognito(false)

    const { result } = renderHook(() => useBookmarks())

    const bookmark = {
      id: '1',
      parentFolderId: 'root',
      title: 'Test',
      url: 'https://example.com',
      createdAt: '',
      updatedAt: '',
      deletedAt: null,
      tags: [],
      notes: '',
    }
    await result.current.openBookmark(bookmark)

    expect(chrome.extension.isAllowedIncognitoAccess).toHaveBeenCalled()
    expect(chrome.windows.create).not.toHaveBeenCalled()
    expect(chrome.tabs.update).not.toHaveBeenCalled()
    expect(chrome.tabs.create).not.toHaveBeenCalled()
  })

  const plain = {
    id: '1',
    title: 'Test',
    url: 'https://example.com',
    parentFolderId: 'r',
    createdAt: '',
    updatedAt: '',
    deletedAt: null,
    tags: [],
    notes: '',
  }

  it('opens a new tab in the last focused normal window, never the popup', async () => {
    mockIncognito = false
    const { result } = renderHook(() => useBookmarks())
    await result.current.openBookmark(plain)

    expect(chrome.windows.getLastFocused).toHaveBeenCalledWith({ windowTypes: ['normal'] })
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      windowId: 7,
      url: 'https://example.com',
      active: false,
    })
    expect(chrome.tabs.update).not.toHaveBeenCalled()
  })

  it('navigates the active tab of that window by id when open_in_new_tab is off', async () => {
    mockIncognito = false
    mockOpenInNewTab = false
    const { result } = renderHook(() => useBookmarks())
    await result.current.openBookmark(plain)

    expect(chrome.tabs.query).toHaveBeenCalledWith({ active: true, windowId: 7 })
    expect(chrome.tabs.update).toHaveBeenCalledWith(99, { url: 'https://example.com' })
    expect(chrome.tabs.create).not.toHaveBeenCalled()
  })

  it('middle click always opens a new tab', async () => {
    mockIncognito = false
    mockOpenInNewTab = false
    const { result } = renderHook(() => useBookmarks())
    await result.current.openBookmark(plain, { gesture: 'middle' })

    expect(chrome.tabs.create).toHaveBeenCalled()
    expect(chrome.tabs.update).not.toHaveBeenCalled()
  })

  it('ctrl+click uses the current tab when ctrl_click_current_tab is on', async () => {
    mockIncognito = false
    mockCtrlCurrent = true
    const { result } = renderHook(() => useBookmarks())
    await result.current.openBookmark(plain, { gesture: 'ctrl' })

    expect(chrome.tabs.update).toHaveBeenCalledWith(99, { url: 'https://example.com' })
    expect(chrome.tabs.create).not.toHaveBeenCalled()
  })

  it('never opens a non-http(s) URL', async () => {
    mockIncognito = false
    const { result } = renderHook(() => useBookmarks())
    await result.current.openBookmark({ ...plain, url: 'javascript:alert(1)' })

    expect(chrome.tabs.create).not.toHaveBeenCalled()
    expect(chrome.tabs.update).not.toHaveBeenCalled()
    expect(chrome.windows.create).not.toHaveBeenCalled()
  })

  it('creates a normal window when no matching normal window exists', async () => {
    mockIncognito = false
    vi.mocked(chrome.windows.getLastFocused).mockRejectedValue(new Error('none'))
    const { result } = renderHook(() => useBookmarks())
    await result.current.openBookmark(plain)

    expect(chrome.windows.create).toHaveBeenCalledWith({
      url: 'https://example.com',
      focused: false,
    })
  })

  it('blocks opening if isAllowedIncognitoAccess throws an error', async () => {
    vi.mocked(chrome.extension.isAllowedIncognitoAccess).mockRejectedValue(
      new Error('Permission error'),
    )

    const { result } = renderHook(() => useBookmarks())

    const bookmark = {
      id: '1',
      parentFolderId: 'root',
      title: 'Test',
      url: 'https://example.com',
      createdAt: '',
      updatedAt: '',
      deletedAt: null,
      tags: [],
      notes: '',
    }
    await result.current.openBookmark(bookmark)

    expect(chrome.windows.create).not.toHaveBeenCalled()
    expect(chrome.tabs.update).not.toHaveBeenCalled()
    expect(chrome.tabs.create).not.toHaveBeenCalled()
  })
})
