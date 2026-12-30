import { describe, it, expect } from 'vitest'
import { collectBookmarksRecursively, sampleRandomBookmarks } from '../../src/app/utils/randomUtils'
import type { VaultPayload, Folder, Bookmark } from '../../src/core/data/types'

function makeFolder(
  id: string,
  name: string,
  parentId: string | null = null,
  deletedAt: string | null = null,
): Folder {
  return {
    id,
    parentId,
    name,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt,
  }
}

function makeBookmark(
  id: string,
  parentFolderId: string,
  url: string,
  deletedAt: string | null = null,
): Bookmark {
  return {
    id,
    parentFolderId,
    url,
    title: `Title ${id}`,
    tags: [],
    notes: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt,
  }
}

describe('randomUtils', () => {
  describe('collectBookmarksRecursively', () => {
    const rootId = 'root'
    const folderA = 'folder-a'
    const folderSubA = 'folder-sub-a'
    const folderB = 'folder-b'
    const folderDeleted = 'folder-deleted'

    const testVault: VaultPayload = {
      rootFolderId: rootId,
      dbVersion: 1,
      schemaVersion: 1,
      lastWriterDeviceId: 'device-1',
      folders: [
        makeFolder(rootId, 'Root', null),
        makeFolder(folderA, 'Folder A', rootId),
        makeFolder(folderSubA, 'Sub A', folderA),
        makeFolder(folderB, 'Folder B', rootId),
        makeFolder(folderDeleted, 'Deleted Folder', rootId, '2026-01-02T00:00:00.000Z'),
      ],
      bookmarks: [
        makeBookmark('bm-root-1', rootId, 'https://root1.com'),
        makeBookmark('bm-root-2', rootId, 'https://root2.com'),
        makeBookmark('bm-root-del', rootId, 'https://rootdel.com', '2026-01-02T00:00:00.000Z'),
        makeBookmark('bm-a-1', folderA, 'https://a1.com'),
        makeBookmark('bm-suba-1', folderSubA, 'https://suba1.com'),
        makeBookmark('bm-b-1', folderB, 'https://b1.com'),
        makeBookmark('bm-del-1', folderDeleted, 'https://del1.com'),
      ],
      childrenOrder: {},
    }

    it('collects all live bookmarks recursively from root', () => {
      const bookmarks = collectBookmarksRecursively(testVault, rootId)
      const ids = bookmarks.map((b) => b.id).sort()

      expect(ids).toEqual(['bm-a-1', 'bm-b-1', 'bm-root-1', 'bm-root-2', 'bm-suba-1'].sort())
      expect(ids).not.toContain('bm-root-del')
      expect(ids).not.toContain('bm-del-1')
    })

    it('collects bookmarks recursively from a subfolder including its nested folders', () => {
      const bookmarks = collectBookmarksRecursively(testVault, folderA)
      const ids = bookmarks.map((b) => b.id).sort()

      expect(ids).toEqual(['bm-a-1', 'bm-suba-1'].sort())
    })

    it('returns only bookmarks in leaf folder when starting from leaf', () => {
      const bookmarks = collectBookmarksRecursively(testVault, folderSubA)
      const ids = bookmarks.map((b) => b.id)

      expect(ids).toEqual(['bm-suba-1'])
    })

    it('returns empty array when folder does not exist or is deleted', () => {
      expect(collectBookmarksRecursively(testVault, 'non-existent')).toEqual([])
      expect(collectBookmarksRecursively(testVault, folderDeleted)).toEqual([])
    })
  })

  describe('sampleRandomBookmarks', () => {
    it('returns empty array when count is 0 or list is empty', () => {
      expect(sampleRandomBookmarks([], 10)).toEqual([])
      expect(sampleRandomBookmarks([1, 2, 3], 0)).toEqual([])
    })

    it('returns all items when count >= items.length without duplicates', () => {
      const items = ['a', 'b', 'c', 'd']
      const sampled = sampleRandomBookmarks(items, 10)

      expect(sampled).toHaveLength(4)
      expect(new Set(sampled).size).toBe(4)
      expect(sampled.sort()).toEqual([...items].sort())
    })

    it('samples exactly count unique items when count < items.length', () => {
      const items = Array.from({ length: 50 }, (_, i) => `url-${i}`)
      const sampled = sampleRandomBookmarks(items, 10)

      expect(sampled).toHaveLength(10)
      expect(new Set(sampled).size).toBe(10)
      for (const item of sampled) {
        expect(items).toContain(item)
      }
    })

    it('does not mutate original items array', () => {
      const items = [1, 2, 3, 4, 5]
      const copy = [...items]
      sampleRandomBookmarks(items, 3)
      expect(items).toEqual(copy)
    })
  })
})
