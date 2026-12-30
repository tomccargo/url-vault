import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBookmarks } from '../../src/app/hooks/useBookmarks'
import { useStore } from '../../src/app/store'
import { MessageType } from '../../src/core/messaging/protocol'
import * as openTabsModule from '../../src/app/utils/openTabs'
import type { VaultPayload } from '../../src/core/data/types'

vi.mock('../../src/app/hooks/useMessaging', () => ({
  useMessaging: () => ({
    port: {
      postMessage: vi.fn(),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      onDisconnect: { addListener: vi.fn() },
    },
  }),
}))

vi.mock('../../src/core/messaging/rpc', () => ({
  rpcCall: vi.fn(async (_port: any, type: string, payload: any) => {
    if (type === MessageType.SETTINGS_GET) {
      if (payload.key === 'open_tabs_delay') return { value: 0.5 }
      if (payload.key === 'always_incognito') return { value: false }
      if (payload.key === 'open_tabs_in_background') return { value: true }
    }
    return { value: undefined }
  }),
}))

describe('openRandomBookmarks hook', () => {
  const rootId = 'root'
  const folderA = 'folder-a'

  const mockVault: VaultPayload = {
    rootFolderId: rootId,
    dbVersion: 1,
    schemaVersion: 1,
    lastWriterDeviceId: 'device-1',
    folders: [
      { id: rootId, name: 'Root', parentId: null, createdAt: '', updatedAt: '', deletedAt: null },
      {
        id: folderA,
        name: 'Folder A',
        parentId: rootId,
        createdAt: '',
        updatedAt: '',
        deletedAt: null,
      },
    ],
    bookmarks: Array.from({ length: 15 }, (_, i) => ({
      id: `bm-${i}`,
      parentFolderId: i < 5 ? folderA : rootId,
      url: `https://example.com/${i}`,
      title: `Example ${i}`,
      tags: [],
      notes: '',
      createdAt: '',
      updatedAt: '',
      deletedAt: null,
    })),
    childrenOrder: {},
  }

  beforeEach(() => {
    vi.clearAllMocks()
    useStore.setState({
      vault: mockVault,
      activeFolderId: null,
      toasts: [],
    })
  })

  it('samples and opens 10 random bookmarks recursively from root with configured delay', async () => {
    const openSpy = vi.spyOn(openTabsModule, 'openFolderTabs').mockResolvedValue({
      opened: 10,
      skipped: 0,
      failed: 0,
      incognitoBlocked: false,
    })

    const { result } = renderHook(() => useBookmarks())

    await act(async () => {
      await result.current.openRandomBookmarks(null, 10)
    })

    expect(openSpy).toHaveBeenCalledTimes(1)
    const [urls, options] = openSpy.mock.calls[0]
    expect(urls).toHaveLength(10)
    expect(new Set(urls).size).toBe(10)
    expect(options).toEqual({
      incognito: false,
      delaySeconds: 0.5,
      background: true,
    })
  })

  it('samples only from the active folder and its descendants when activeFolderId is set', async () => {
    useStore.setState({ activeFolderId: folderA })
    const openSpy = vi.spyOn(openTabsModule, 'openFolderTabs').mockResolvedValue({
      opened: 5,
      skipped: 0,
      failed: 0,
      incognitoBlocked: false,
    })

    const { result } = renderHook(() => useBookmarks())

    await act(async () => {
      await result.current.openRandomBookmarks(folderA, 10)
    })

    expect(openSpy).toHaveBeenCalledTimes(1)
    const [urls] = openSpy.mock.calls[0]
    // folderA has only 5 bookmarks
    expect(urls).toHaveLength(5)
    for (const url of urls) {
      const idNum = parseInt(url.replace('https://example.com/', ''), 10)
      expect(idNum).toBeLessThan(5)
    }
  })

  it('shows an info toast when no bookmarks exist in the location', async () => {
    const emptyVault: VaultPayload = {
      ...mockVault,
      bookmarks: [],
    }
    useStore.setState({ vault: emptyVault })
    const openSpy = vi.spyOn(openTabsModule, 'openFolderTabs')

    const { result } = renderHook(() => useBookmarks())

    await act(async () => {
      await result.current.openRandomBookmarks(rootId, 10)
    })

    expect(openSpy).not.toHaveBeenCalled()
    expect(useStore.getState().toasts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: 'No bookmarks in this location',
          type: 'info',
        }),
      ]),
    )
  })
})
