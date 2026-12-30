import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { getActionListener, getContextMenuListener, sessionStorage, localStorage } = vi.hoisted(
  () => {
    let actionListener: any = null
    let contextMenuListener: any = null
    const sessionStorage: Record<string, any> = {}
    const localStorage: Record<string, any> = {}

    ;(globalThis as any).chrome = {
      runtime: {
        getURL: vi.fn((path: string) => `chrome-extension://test-id/${path}`),
        onInstalled: { addListener: vi.fn() },
        onStartup: { addListener: vi.fn() },
        onConnect: { addListener: vi.fn() },
        onMessage: { addListener: vi.fn() },
      },
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStorage[key] })),
          set: vi.fn(async (items: Record<string, any>) => {
            Object.assign(sessionStorage, items)
          }),
          remove: vi.fn(async (key: string) => {
            delete sessionStorage[key]
          }),
        },
        local: {
          get: vi.fn(async (key: string) => ({ [key]: localStorage[key] })),
          set: vi.fn(async (items: Record<string, any>) => {
            Object.assign(localStorage, items)
          }),
          remove: vi.fn(async () => {}),
        },
        onChanged: { addListener: vi.fn() },
      },
      action: {
        onClicked: {
          addListener: vi.fn((fn) => {
            actionListener = fn
          }),
        },
      },
      windows: {
        create: vi.fn(async () => ({ id: 789 })),
        remove: vi.fn(async () => {}),
        update: vi.fn(async () => ({ id: 789 })),
        getAll: vi.fn(async () => []),
        getLastFocused: vi.fn(async () => ({ id: 100, incognito: false })),
        get: vi.fn(async () => ({ left: 0, top: 0, width: 420, height: 600 })),
        onRemoved: { addListener: vi.fn() },
        onBoundsChanged: { addListener: vi.fn() },
      },
      tabs: {
        query: vi.fn(async () => []),
      },
      notifications: {
        create: vi.fn(),
      },
      contextMenus: {
        create: vi.fn(),
        removeAll: vi.fn(async () => {}),
        onClicked: {
          addListener: vi.fn((fn) => {
            contextMenuListener = fn
          }),
        },
      },
      alarms: {
        get: vi.fn(async () => null),
        create: vi.fn(async () => {}),
        onAlarm: { addListener: vi.fn() },
      },
    }

    return {
      getActionListener: () => actionListener,
      getContextMenuListener: () => contextMenuListener,
      sessionStorage,
      localStorage,
    }
  },
)

import { openAppWindow, toggleAppWindow, openAppSurface } from '../../src/background/service-worker'
import { APP_WINDOW_ID_KEY, SETTING_USE_SIDE_PANEL } from '../../src/shared/constants'

/** `windows.getAll` resolves `windows` (`vi.mocked` alone picks its callback overload). */
function mockOpenWindows(windows: chrome.windows.Window[]) {
  vi.mocked(chrome.windows.getAll as () => Promise<chrome.windows.Window[]>).mockResolvedValue(
    windows,
  )
}

describe('Window toggle and surface open', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const key of Object.keys(sessionStorage)) delete sessionStorage[key]
    for (const key of Object.keys(localStorage)) delete localStorage[key]
    delete (chrome as any).sidebarAction
    delete (chrome as any).sidePanel

    vi.mocked(chrome.windows.create).mockResolvedValue({ id: 789 } as any)
    mockOpenWindows([])
    vi.mocked(chrome.windows.getLastFocused).mockResolvedValue({ id: 100, incognito: false } as any)
  })

  describe('toggleAppWindow', () => {
    it('opens window if no window is currently open', async () => {
      await toggleAppWindow()

      expect(chrome.windows.create).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'chrome-extension://test-id/app/app.html',
          type: 'popup',
        }),
      )
      expect(sessionStorage[APP_WINDOW_ID_KEY]).toBe(789)
    })

    it('closes window if window ID is stored in session storage', async () => {
      sessionStorage[APP_WINDOW_ID_KEY] = 789

      await toggleAppWindow()

      expect(chrome.windows.remove).toHaveBeenCalledWith(789)
      expect(chrome.windows.create).not.toHaveBeenCalled()
      expect(sessionStorage[APP_WINDOW_ID_KEY]).toBeUndefined()
    })

    it('closes window if found via windows.getAll even if session storage was cleared', async () => {
      mockOpenWindows([
        {
          id: 456,
          type: 'popup',
          tabs: [{ url: 'chrome-extension://test-id/app/app.html', id: 1 }],
        } as any,
      ])

      await toggleAppWindow()

      expect(chrome.windows.remove).toHaveBeenCalledWith(456)
      expect(chrome.windows.create).not.toHaveBeenCalled()
    })

    it('opens a non-incognito popup window even when triggered from an incognito window', async () => {
      vi.mocked(chrome.windows.getLastFocused).mockResolvedValue({
        id: 100,
        incognito: true,
      } as any)

      await toggleAppWindow()

      expect(chrome.windows.create).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'chrome-extension://test-id/app/app.html',
          type: 'popup',
          incognito: false,
        }),
      )
    })
  })

  describe('openAppWindow', () => {
    it('focuses existing window if one is open', async () => {
      mockOpenWindows([
        {
          id: 456,
          type: 'popup',
          tabs: [{ url: 'chrome-extension://test-id/app/app.html', id: 1 }],
        } as any,
      ])

      await openAppWindow()

      expect(chrome.windows.update).toHaveBeenCalledWith(456, { focused: true })
      expect(chrome.windows.create).not.toHaveBeenCalled()
      expect(sessionStorage[APP_WINDOW_ID_KEY]).toBe(456)
    })

    it('creates new window if none is open', async () => {
      await openAppWindow()

      expect(chrome.windows.create).toHaveBeenCalled()
      expect(sessionStorage[APP_WINDOW_ID_KEY]).toBe(789)
    })

    it('opens a non-incognito popup window even when triggered from an incognito window', async () => {
      vi.mocked(chrome.windows.getLastFocused).mockResolvedValue({
        id: 100,
        incognito: true,
      } as any)

      await openAppWindow()

      expect(chrome.windows.create).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'chrome-extension://test-id/app/app.html',
          type: 'popup',
          incognito: false,
        }),
      )
    })
  })

  describe('openAppSurface', () => {
    it('opens Firefox sidebar when sidebarAction is available', async () => {
      const openMock = vi.fn(async () => {})
      ;(chrome as any).sidebarAction = { open: openMock }

      await openAppSurface(123)

      expect(openMock).toHaveBeenCalledWith()
      expect(chrome.windows.create).not.toHaveBeenCalled()
    })

    it('opens Chrome sidepanel when side panel setting is true', async () => {
      localStorage[SETTING_USE_SIDE_PANEL] = true
      const sidePanelOpenMock = vi.fn(async () => {})
      ;(chrome as any).sidePanel = { open: sidePanelOpenMock }

      await openAppSurface(123)

      expect(sidePanelOpenMock).toHaveBeenCalledWith({ windowId: 123 })
      expect(chrome.windows.create).not.toHaveBeenCalled()
    })

    it('falls back to popup window when no sidebar or side panel', async () => {
      await openAppSurface()

      expect(chrome.windows.create).toHaveBeenCalled()
    })
  })

  describe('action.onClicked listener', () => {
    it('toggles Firefox sidebar when sidebarAction is present', async () => {
      const toggleMock = vi.fn(async () => {})
      ;(chrome as any).sidebarAction = { toggle: toggleMock }

      await getActionListener()({ windowId: 555 } as any)

      expect(toggleMock).toHaveBeenCalledWith()
      expect(chrome.windows.create).not.toHaveBeenCalled()
    })
  })

  describe('contextMenus.onClicked listener', () => {
    it('opens app surface when a bookmark is queued while vault is locked', async () => {
      const openMock = vi.fn(async () => {})
      ;(chrome as any).sidebarAction = { open: openMock }

      await getContextMenuListener()(
        { menuItemId: 'add-to-private-bookmarks', pageUrl: 'https://example.com' } as any,
        { title: 'Example', windowId: 444 } as any,
      )

      expect(openMock).toHaveBeenCalledWith()
      expect(chrome.notifications.create).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Vault Locked',
        }),
      )
    })
  })
})
