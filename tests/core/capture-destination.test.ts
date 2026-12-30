import { describe, it, expect, afterEach, vi } from 'vitest'
import { resolveCaptureDestination } from '../../src/background/router'
import { SESSION_ACTIVE_FOLDER_ID } from '../../src/shared/constants'
import type { Folder, VaultPayload } from '../../src/core/data/types'

const TS = '2026-01-01T00:00:00Z'

function folder(id: string, parentId: string | null, deletedAt: string | null = null): Folder {
  return { id, parentId, name: id, createdAt: TS, updatedAt: TS, deletedAt }
}

function payload(folders: Folder[]): VaultPayload {
  return {
    rootFolderId: 'root',
    dbVersion: 1,
    schemaVersion: 1,
    lastWriterDeviceId: 'device-1',
    folders: [folder('root', null), ...folders],
    bookmarks: [],
    childrenOrder: {},
  }
}

/** Stub `chrome.storage.session.get` to return the given active-folder mirror. */
function stubActiveFolder(value?: string, opts?: { reject?: boolean }) {
  vi.stubGlobal('chrome', {
    storage: {
      session: {
        get: opts?.reject
          ? vi.fn().mockRejectedValue(new Error('storage unavailable'))
          : vi
              .fn()
              .mockResolvedValue(value === undefined ? {} : { [SESSION_ACTIVE_FOLDER_ID]: value }),
      },
    },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('resolveCaptureDestination', () => {
  it('falls back to root when no active folder is mirrored', async () => {
    stubActiveFolder(undefined)
    expect(await resolveCaptureDestination(payload([]))).toBe('root')
  })

  it('uses the mirrored active folder when it is live', async () => {
    stubActiveFolder('work')
    expect(await resolveCaptureDestination(payload([folder('work', 'root')]))).toBe('work')
  })

  it('uses a live nested active folder', async () => {
    stubActiveFolder('sub')
    const state = payload([folder('work', 'root'), folder('sub', 'work')])
    expect(await resolveCaptureDestination(state)).toBe('sub')
  })

  it('falls back to root when the active folder is deleted', async () => {
    stubActiveFolder('work')
    expect(await resolveCaptureDestination(payload([folder('work', 'root', TS)]))).toBe('root')
  })

  it('falls back to root when an ancestor of the active folder is deleted', async () => {
    stubActiveFolder('sub')
    // "sub" itself carries no tombstone — folder deletion is implicit via the
    // ancestor tombstone.
    const state = payload([folder('work', 'root', TS), folder('sub', 'work')])
    expect(await resolveCaptureDestination(state)).toBe('root')
  })

  it('falls back to root when the active folder does not exist', async () => {
    stubActiveFolder('ghost')
    expect(await resolveCaptureDestination(payload([]))).toBe('root')
  })

  it('returns root when the mirror names the root folder itself', async () => {
    stubActiveFolder('root')
    expect(await resolveCaptureDestination(payload([]))).toBe('root')
  })

  it('falls back to root when storage.session is unavailable', async () => {
    stubActiveFolder(undefined, { reject: true })
    expect(await resolveCaptureDestination(payload([folder('work', 'root')]))).toBe('root')
  })
})
