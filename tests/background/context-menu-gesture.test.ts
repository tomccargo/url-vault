import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'

// sidebarAction.open() (MDN) and sidePanel.open() (Chrome docs) only work
// inside the user-action handler, before the first await. These tests call
// the context-menu listener and check, synchronously, that the surface was
// opened before the listener yielded.

const { listeners, sessionStorage, localStorage } = vi.hoisted(() => {
  const listeners: Record<string, any> = {}
  const sessionStorage: Record<string, any> = {}
  const localStorage: Record<string, any> = { use_side_panel: true }
  // Storage reads resolve on a later macrotask, like the real async API
  const later = <T>(value: T) => new Promise<T>((r) => setTimeout(() => r(value), 5))

  ;(globalThis as any).chrome = {
    runtime: {
      id: 'test-id',
      lastError: undefined as undefined | { message: string },
      getURL: vi.fn((path: string) => `chrome-extension://test-id/${path}`),
      onInstalled: { addListener: vi.fn((fn) => (listeners.installed = fn)) },
      onStartup: { addListener: vi.fn((fn) => (listeners.startup = fn)) },
      onConnect: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn() },
    },
    storage: {
      session: {
        get: vi.fn((key: string) => later({ [key]: sessionStorage[key] })),
        set: vi.fn(async (items: Record<string, any>) => {
          Object.assign(sessionStorage, items)
        }),
        remove: vi.fn(async (key: string) => {
          delete sessionStorage[key]
        }),
      },
      local: {
        get: vi.fn((key: string) => later({ [key]: localStorage[key] })),
        set: vi.fn(async () => {}),
        remove: vi.fn(async () => {}),
      },
      onChanged: { addListener: vi.fn((fn) => (listeners.storageChanged = fn)) },
    },
    action: { onClicked: { addListener: vi.fn() } },
    windows: {
      create: vi.fn(async () => ({ id: 789 })),
      update: vi.fn(async () => ({})),
      getAll: vi.fn(async () => []),
      getLastFocused: vi.fn(async () => ({ id: 100 })),
      onRemoved: { addListener: vi.fn() },
      onBoundsChanged: { addListener: vi.fn() },
    },
    tabs: { query: vi.fn(async () => []) },
    notifications: { create: vi.fn() },
    contextMenus: {
      create: vi.fn(),
      update: vi.fn(),
      removeAll: vi.fn(async () => {}),
      onClicked: { addListener: vi.fn((fn) => (listeners.contextMenu = fn)) },
    },
    alarms: {
      get: vi.fn(async () => null),
      create: vi.fn(async () => {}),
      clear: vi.fn(async () => true),
      onAlarm: { addListener: vi.fn((fn) => (listeners.alarm = fn)) },
    },
  }
  return { listeners, sessionStorage, localStorage }
})

import '../../src/background/service-worker'
import { AUTO_SYNC_ALARM } from '../../src/shared/constants'

const click = (windowId = 444) =>
  listeners.contextMenu(
    { menuItemId: 'add-to-private-bookmarks', pageUrl: 'https://example.com' },
    { title: 'Example', windowId },
  )

describe('context menu', () => {
  it('is not removed or re-created when the worker starts', () => {
    expect(chrome.contextMenus.removeAll).not.toHaveBeenCalled()
    expect(chrome.contextMenus.create).not.toHaveBeenCalled()
  })

  it('is created idempotently: a duplicate id updates its visibility instead', async () => {
    await listeners.installed()
    expect(chrome.contextMenus.create).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'add-to-private-bookmarks', visible: true }),
      expect.any(Function),
    )
    const callback = vi.mocked(chrome.contextMenus.create).mock.calls[0][1] as () => void
    ;(chrome.runtime as any).lastError = { message: 'Cannot create item with duplicate id' }
    callback()
    ;(chrome.runtime as any).lastError = undefined
    expect(chrome.contextMenus.update).toHaveBeenCalledWith(
      'add-to-private-bookmarks',
      { visible: true },
      expect.any(Function),
    )
    expect(chrome.contextMenus.removeAll).not.toHaveBeenCalled()
  })
})

describe('locked capture keeps the user gesture', () => {
  beforeEach(() => {
    vi.mocked(chrome.notifications.create).mockClear()
    for (const key of Object.keys(sessionStorage)) delete sessionStorage[key]
    delete (chrome as any).sidebarAction
    delete (chrome as any).sidePanel
  })

  it('opens the Firefox sidebar synchronously inside the click handler', async () => {
    const open = vi.fn(async () => {})
    ;(chrome as any).sidebarAction = { open }

    const done = click()
    expect(open).toHaveBeenCalledTimes(1) // before the handler's first await
    await done

    expect(chrome.notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Vault Locked' }),
    )
    expect(sessionStorage.pending_bookmarks).toHaveLength(1)
  })

  it('opens the Chrome side panel synchronously when the setting is on', async () => {
    // The worker loaded the setting at startup; give that read time to land
    await new Promise((r) => setTimeout(r, 20))
    const open = vi.fn(async () => {})
    ;(chrome as any).sidePanel = { open }

    const done = click(444)
    expect(open).toHaveBeenCalledWith({ windowId: 444 })
    await done
    expect(chrome.windows.create).not.toHaveBeenCalled()
  })

  it('follows a changed side-panel setting without awaiting storage', async () => {
    listeners.storageChanged({ use_side_panel: { newValue: false } }, 'local')
    localStorage.use_side_panel = false
    const open = vi.fn(async () => {})
    ;(chrome as any).sidePanel = { open }

    await click(444)
    await new Promise((r) => setTimeout(r, 30)) // the popup fallback reads storage
    expect(open).not.toHaveBeenCalled()
    expect(chrome.windows.create).toHaveBeenCalled()
    listeners.storageChanged({ use_side_panel: { newValue: true } }, 'local')
    localStorage.use_side_panel = true
  })
})

describe('auto-sync alarm', () => {
  it('is handled at the top level of the worker without throwing', () => {
    expect(() => listeners.alarm({ name: AUTO_SYNC_ALARM })).not.toThrow()
  })
})
