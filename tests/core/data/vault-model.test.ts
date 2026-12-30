import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { VaultModel } from '@core/data/vault-model'
import type { VaultPayload } from '@core/data/types'

const DEVICE_ID = 'test-device-123'

function createModel(): VaultModel {
  return VaultModel.createEmpty(DEVICE_ID)
}

describe('VaultModel', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('VaultModel.createEmpty', () => {
    it('creates a model with a root folder', () => {
      const model = createModel()
      expect(model.rootFolderId).toBeTruthy()
      expect(model.foldersById.size).toBe(1)
      expect(model.bookmarksById.size).toBe(0)
      expect(model.dbVersion).toBe(1)
      expect(model.lastWriterDeviceId).toBe(DEVICE_ID)

      const root = model.foldersById.get(model.rootFolderId)!
      expect(root.parentId).toBeNull()
      expect(root.name).toBe('Root')
      expect(root.deletedAt).toBeNull()
    })
  })

  describe('VaultModel serialization', () => {
    it('round-trips through toPayload/fromPayload', () => {
      const model = createModel()
      const folder = model.addFolder({ name: 'Work' })
      model.addBookmark({
        url: 'https://example.com',
        title: 'Example',
        parentFolderId: folder.id,
        tags: ['test'],
        notes: 'A note',
      })

      const payload = model.toPayload()
      const restored = VaultModel.fromPayload(payload)

      expect(restored.rootFolderId).toBe(model.rootFolderId)
      expect(restored.dbVersion).toBe(model.dbVersion)
      expect(restored.schemaVersion).toBe(model.schemaVersion)
      expect(restored.lastWriterDeviceId).toBe(model.lastWriterDeviceId)
      expect(restored.foldersById.size).toBe(model.foldersById.size)
      expect(restored.bookmarksById.size).toBe(model.bookmarksById.size)

      // Verify payload structure is plain JSON-safe
      const json = JSON.stringify(payload)
      const reparsed = JSON.parse(json) as VaultPayload
      const restored2 = VaultModel.fromPayload(reparsed)
      expect(restored2.bookmarksById.size).toBe(1)
    })

    it('handles empty children order entries', () => {
      const model = createModel()
      const payload = model.toPayload()
      // Root should have an empty children order
      expect(payload.childrenOrder[model.rootFolderId]).toEqual([])
    })
  })

  describe('Bookmark CRUD', () => {
    let model: VaultModel

    beforeEach(() => {
      model = createModel()
    })

    it('adds a bookmark to root folder', () => {
      const versionBefore = model.dbVersion
      const bm = model.addBookmark({
        url: 'https://example.com',
        title: 'Example',
      })

      expect(bm.id).toBeTruthy()
      expect(bm.url).toBe('https://example.com')
      expect(bm.title).toBe('Example')
      expect(bm.parentFolderId).toBe(model.rootFolderId)
      expect(bm.tags).toEqual([])
      expect(bm.notes).toBe('')
      expect(bm.deletedAt).toBeNull()
      expect(model.dbVersion).toBe(versionBefore + 1)
      expect(model.bookmarksById.size).toBe(1)

      // Should be in root's children order
      const order = model.childrenOrderByFolderId.get(model.rootFolderId)!
      expect(order).toContain(bm.id)
    })

    it('adds a bookmark with all fields', () => {
      const bm = model.addBookmark({
        url: 'https://example.com',
        title: 'Full',
        tags: ['tag1', 'tag2'],
        notes: 'Some notes',
      })
      expect(bm.tags).toEqual(['tag1', 'tag2'])
      expect(bm.notes).toBe('Some notes')
    })

    it('adds new bookmarks at the top (index 0) by default', () => {
      const bm1 = model.addBookmark({ url: 'https://a.com', title: 'A' })
      const bm2 = model.addBookmark({ url: 'https://b.com', title: 'B' })
      const order = model.childrenOrderByFolderId.get(model.rootFolderId)!
      expect(order).toEqual([bm2.id, bm1.id])
    })

    it('adds a bookmark at a specific index', () => {
      const bm1 = model.addBookmark({ url: 'https://a.com', title: 'A' })
      const bm2 = model.addBookmark({ url: 'https://c.com', title: 'C' })
      const bm3 = model.addBookmark({
        url: 'https://b.com',
        title: 'B',
        index: 1,
      })

      const order = model.childrenOrderByFolderId.get(model.rootFolderId)!
      expect(order).toEqual([bm2.id, bm3.id, bm1.id])
    })

    it('throws when adding to non-existent folder', () => {
      expect(() =>
        model.addBookmark({
          url: 'https://example.com',
          title: 'X',
          parentFolderId: 'nonexistent',
        }),
      ).toThrow('does not exist')
    })

    it('updates a bookmark', () => {
      const bm = model.addBookmark({
        url: 'https://old.com',
        title: 'Old',
      })
      const versionBefore = model.dbVersion
      vi.advanceTimersByTime(1000)

      const updated = model.updateBookmark(bm.id, {
        url: 'https://new.com',
        title: 'New',
        tags: ['updated'],
      })

      expect(updated.url).toBe('https://new.com')
      expect(updated.title).toBe('New')
      expect(updated.tags).toEqual(['updated'])
      expect(updated.notes).toBe('') // unchanged
      expect(updated.updatedAt).not.toBe(bm.updatedAt)
      expect(model.dbVersion).toBe(versionBefore + 1)
    })

    it('throws when updating non-existent bookmark', () => {
      expect(() => model.updateBookmark('nonexistent', { title: 'X' })).toThrow('not found')
    })

    it('throws when updating a deleted bookmark', () => {
      const bm = model.addBookmark({
        url: 'https://example.com',
        title: 'X',
      })
      model.deleteBookmark(bm.id)
      expect(() => model.updateBookmark(bm.id, { title: 'Y' })).toThrow('is deleted')
    })

    it('deletes a bookmark (tombstone)', () => {
      const bm = model.addBookmark({
        url: 'https://example.com',
        title: 'X',
      })
      const versionBefore = model.dbVersion

      model.deleteBookmark(bm.id)

      const deleted = model.bookmarksById.get(bm.id)!
      expect(deleted.deletedAt).not.toBeNull()
      expect(model.dbVersion).toBe(versionBefore + 1)

      // Should be removed from children order
      const order = model.childrenOrderByFolderId.get(model.rootFolderId)!
      expect(order).not.toContain(bm.id)
    })

    it('throws when deleting non-existent bookmark', () => {
      expect(() => model.deleteBookmark('nonexistent')).toThrow('not found')
    })
  })

  describe('duplicate URL handling (per-folder scope)', () => {
    let model: VaultModel

    beforeEach(() => {
      model = createModel()
    })

    it('rejects the same URL twice in the same folder', () => {
      model.addBookmark({ url: 'https://example.com', title: 'First' })
      expect(() => model.addBookmark({ url: 'https://example.com', title: 'Second' })).toThrow(
        'DUPLICATE_CAPTURE:Root',
      )
    })

    it('rejects normalized-equivalent URLs in the same folder', () => {
      const folder = model.addFolder({ name: 'Work' })
      model.addBookmark({ url: 'https://Example.com/', title: 'First', parentFolderId: folder.id })
      expect(() =>
        model.addBookmark({
          url: 'HTTPS://EXAMPLE.COM',
          title: 'Second',
          parentFolderId: folder.id,
        }),
      ).toThrow('DUPLICATE_CAPTURE:Work')
    })

    it('allows the same URL in two different folders', () => {
      const folderA = model.addFolder({ name: 'A' })
      const folderB = model.addFolder({ name: 'B' })
      const bm1 = model.addBookmark({
        url: 'https://example.com',
        title: 'In A',
        parentFolderId: folderA.id,
      })
      const bm2 = model.addBookmark({
        url: 'https://example.com',
        title: 'In B',
        parentFolderId: folderB.id,
      })
      expect(bm1.parentFolderId).toBe(folderA.id)
      expect(bm2.parentFolderId).toBe(folderB.id)
      expect(model.bookmarkCount).toBe(2)
    })

    it('allows the same URL at root and inside a folder', () => {
      const folder = model.addFolder({ name: 'Work' })
      model.addBookmark({ url: 'https://example.com', title: 'At root' })
      const nested = model.addBookmark({
        url: 'https://example.com',
        title: 'Nested',
        parentFolderId: folder.id,
      })
      expect(nested.parentFolderId).toBe(folder.id)
    })

    it('allows re-adding a URL to a folder after the original was deleted', () => {
      const bm = model.addBookmark({ url: 'https://example.com', title: 'First' })
      model.deleteBookmark(bm.id)
      const again = model.addBookmark({ url: 'https://example.com', title: 'Again' })
      expect(again.deletedAt).toBeNull()
    })

    it('allows re-adding a URL whose original folder was deleted (implicit tombstone)', () => {
      const folder = model.addFolder({ name: 'Doomed' })
      model.addBookmark({ url: 'https://example.com', title: 'Inside', parentFolderId: folder.id })
      model.deleteFolder(folder.id)
      // The bookmark is implicitly deleted via the ancestor tombstone — a fresh
      // add of the same URL to a new folder with the same purpose must succeed.
      const bm = model.addBookmark({ url: 'https://example.com', title: 'Fresh' })
      expect(bm.parentFolderId).toBe(model.rootFolderId)
    })

    it('still rejects a duplicate in the same folder after an unrelated delete invalidated the cache', () => {
      model.addBookmark({ url: 'https://example.com', title: 'Keep' })
      const other = model.addBookmark({ url: 'https://other.com', title: 'Remove' })
      model.deleteBookmark(other.id)
      expect(() => model.addBookmark({ url: 'https://example.com', title: 'Dup' })).toThrow(
        'DUPLICATE_CAPTURE:Root',
      )
    })
  })

  describe('Folder CRUD', () => {
    let model: VaultModel

    beforeEach(() => {
      model = createModel()
    })

    it('adds a folder to root', () => {
      const versionBefore = model.dbVersion
      const folder = model.addFolder({ name: 'Work' })

      expect(folder.id).toBeTruthy()
      expect(folder.name).toBe('Work')
      expect(folder.parentId).toBe(model.rootFolderId)
      expect(folder.deletedAt).toBeNull()
      expect(model.foldersById.size).toBe(2) // root + new
      expect(model.dbVersion).toBe(versionBefore + 1)

      // Should have its own empty children order
      expect(model.childrenOrderByFolderId.get(folder.id)).toEqual([])

      // Should be in root's children order
      const rootOrder = model.childrenOrderByFolderId.get(model.rootFolderId)!
      expect(rootOrder).toContain(folder.id)
    })

    it('adds new folders at the top (index 0) by default', () => {
      const f1 = model.addFolder({ name: 'F1' })
      const f2 = model.addFolder({ name: 'F2' })
      const rootOrder = model.childrenOrderByFolderId.get(model.rootFolderId)!
      expect(rootOrder).toEqual([f2.id, f1.id])
    })

    it('adds a nested folder', () => {
      const parent = model.addFolder({ name: 'Parent' })
      const child = model.addFolder({ name: 'Child', parentId: parent.id })

      expect(child.parentId).toBe(parent.id)
      const parentOrder = model.childrenOrderByFolderId.get(parent.id)!
      expect(parentOrder).toContain(child.id)
    })

    it('throws when adding to non-existent parent', () => {
      expect(() => model.addFolder({ name: 'X', parentId: 'nonexistent' })).toThrow(
        'does not exist',
      )
    })

    it('renames a folder', () => {
      const folder = model.addFolder({ name: 'Old' })
      vi.advanceTimersByTime(1000)
      const updated = model.updateFolder(folder.id, { name: 'New' })

      expect(updated.name).toBe('New')
      expect(updated.updatedAt).not.toBe(folder.updatedAt)
    })

    it('throws when renaming root folder', () => {
      expect(() => model.updateFolder(model.rootFolderId, { name: 'X' })).toThrow(
        'Cannot rename root',
      )
    })

    it('throws when renaming non-existent folder', () => {
      expect(() => model.updateFolder('nonexistent', { name: 'X' })).toThrow('not found')
    })

    it('deletes a folder (tombstone)', () => {
      const folder = model.addFolder({ name: 'Doomed' })
      model.deleteFolder(folder.id)

      const deleted = model.foldersById.get(folder.id)!
      expect(deleted.deletedAt).not.toBeNull()

      // Should be removed from root's children order
      const rootOrder = model.childrenOrderByFolderId.get(model.rootFolderId)!
      expect(rootOrder).not.toContain(folder.id)
    })

    it('throws when deleting root folder', () => {
      expect(() => model.deleteFolder(model.rootFolderId)).toThrow('Cannot delete root')
    })

    it('throws when deleting non-existent folder', () => {
      expect(() => model.deleteFolder('nonexistent')).toThrow('not found')
    })
  })

  describe('moveItem', () => {
    let model: VaultModel

    beforeEach(() => {
      model = createModel()
    })

    it('moves a bookmark to a different folder', () => {
      const folder = model.addFolder({ name: 'Target' })
      const bm = model.addBookmark({
        url: 'https://example.com',
        title: 'X',
      })

      model.moveItem(bm.id, folder.id)

      const moved = model.bookmarksById.get(bm.id)!
      expect(moved.parentFolderId).toBe(folder.id)

      // Gone from root order
      const rootOrder = model.childrenOrderByFolderId.get(model.rootFolderId)!
      expect(rootOrder).not.toContain(bm.id)

      // Present in target order
      const targetOrder = model.childrenOrderByFolderId.get(folder.id)!
      expect(targetOrder).toContain(bm.id)
    })

    it('moves a folder to a different parent', () => {
      const folderA = model.addFolder({ name: 'A' })
      const folderB = model.addFolder({ name: 'B' })

      model.moveItem(folderA.id, folderB.id)

      const moved = model.foldersById.get(folderA.id)!
      expect(moved.parentId).toBe(folderB.id)
    })

    it('prevents cycle creation', () => {
      const folderA = model.addFolder({ name: 'A' })
      const folderB = model.addFolder({ name: 'B', parentId: folderA.id })

      expect(() => model.moveItem(folderA.id, folderB.id)).toThrow('cycle')
    })

    it('prevents moving root folder', () => {
      const folder = model.addFolder({ name: 'Target' })
      expect(() => model.moveItem(model.rootFolderId, folder.id)).toThrow('Cannot move root')
    })

    it('throws for non-existent item', () => {
      expect(() => model.moveItem('nonexistent', model.rootFolderId)).toThrow('not found')
    })

    it('throws for non-existent target folder', () => {
      const bm = model.addBookmark({
        url: 'https://example.com',
        title: 'X',
      })
      expect(() => model.moveItem(bm.id, 'nonexistent')).toThrow('does not exist')
    })

    it('moves a bookmark to a specific index', () => {
      const folder = model.addFolder({ name: 'Target' })
      model.addBookmark({
        url: 'https://a.com',
        title: 'A',
        parentFolderId: folder.id,
      })
      const bmB = model.addBookmark({
        url: 'https://b.com',
        title: 'B',
      })

      model.moveItem(bmB.id, folder.id, 0)

      const order = model.childrenOrderByFolderId.get(folder.id)!
      expect(order[0]).toBe(bmB.id)
    })
  })

  describe('reorderItem', () => {
    let model: VaultModel

    beforeEach(() => {
      model = createModel()
    })

    it('reorders within a folder', () => {
      const bm1 = model.addBookmark({ url: 'https://a.com', title: 'A' })
      const bm2 = model.addBookmark({ url: 'https://b.com', title: 'B' })
      const bm3 = model.addBookmark({ url: 'https://c.com', title: 'C' })

      model.reorderItem(bm3.id, 2)

      const order = model.childrenOrderByFolderId.get(model.rootFolderId)!
      expect(order).toEqual([bm2.id, bm1.id, bm3.id])
    })

    it('throws for non-existent item', () => {
      expect(() => model.reorderItem('nonexistent', 0)).toThrow('not found')
    })
  })

  describe('getChildren', () => {
    it('returns ordered non-deleted children', () => {
      const model = createModel()
      const folder = model.addFolder({ name: 'Folder' })
      const bm1 = model.addBookmark({ url: 'https://a.com', title: 'A' })
      const bm2 = model.addBookmark({ url: 'https://b.com', title: 'B' })
      model.deleteBookmark(bm1.id)

      const children = model.getChildren(model.rootFolderId)
      expect(children).toHaveLength(2) // bm2 + folder
      expect(children[0]).toMatchObject({ id: bm2.id })
      expect(children[1]).toMatchObject({ id: folder.id })
    })

    it('returns empty array for folder with no children', () => {
      const model = createModel()
      const folder = model.addFolder({ name: 'Empty' })
      expect(model.getChildren(folder.id)).toEqual([])
    })
  })

  describe('getAncestors', () => {
    it('returns ancestors from parent to root', () => {
      const model = createModel()
      const folderA = model.addFolder({ name: 'A' })
      const folderB = model.addFolder({ name: 'B', parentId: folderA.id })
      const bm = model.addBookmark({
        url: 'https://example.com',
        title: 'X',
        parentFolderId: folderB.id,
      })

      const ancestors = model.getAncestors(bm.id)
      expect(ancestors).toHaveLength(3) // folderB, folderA, root
      expect(ancestors[0].id).toBe(folderB.id)
      expect(ancestors[1].id).toBe(folderA.id)
      expect(ancestors[2].id).toBe(model.rootFolderId)
    })
  })

  describe('search', () => {
    it('finds bookmarks by title', () => {
      const model = createModel()
      model.addBookmark({ url: 'https://a.com', title: 'Alpha' })
      model.addBookmark({ url: 'https://b.com', title: 'Beta' })

      const results = model.search('alph')
      expect(results).toHaveLength(1)
      expect(results[0]).toMatchObject({ title: 'Alpha' })
    })

    it('finds bookmarks by url', () => {
      const model = createModel()
      model.addBookmark({ url: 'https://github.com/test', title: 'GH' })
      model.addBookmark({ url: 'https://gitlab.com/test', title: 'GL' })

      const results = model.search('github')
      expect(results).toHaveLength(1)
    })

    it('finds bookmarks by tags', () => {
      const model = createModel()
      model.addBookmark({
        url: 'https://a.com',
        title: 'A',
        tags: ['typescript', 'react'],
      })

      const results = model.search('typescript')
      expect(results).toHaveLength(1)
    })

    it('finds bookmarks by notes', () => {
      const model = createModel()
      model.addBookmark({
        url: 'https://a.com',
        title: 'A',
        notes: 'Important resource',
      })

      const results = model.search('important')
      expect(results).toHaveLength(1)
    })

    it('finds folders by name', () => {
      const model = createModel()
      model.addFolder({ name: 'Work Projects' })
      model.addFolder({ name: 'Personal' })

      const results = model.search('work')
      expect(results).toHaveLength(1)
      expect(results[0]).toMatchObject({ name: 'Work Projects' })
    })

    it('excludes deleted items', () => {
      const model = createModel()
      const bm = model.addBookmark({
        url: 'https://a.com',
        title: 'FindMe',
      })
      model.deleteBookmark(bm.id)

      expect(model.search('findme')).toHaveLength(0)
    })

    it('excludes items under deleted folders (implicit deletion)', () => {
      const model = createModel()
      const folder = model.addFolder({ name: 'Doomed' })
      model.addBookmark({
        url: 'https://a.com',
        title: 'Child',
        parentFolderId: folder.id,
      })
      model.deleteFolder(folder.id)

      expect(model.search('child')).toHaveLength(0)
    })

    it('is case-insensitive', () => {
      const model = createModel()
      model.addBookmark({ url: 'https://a.com', title: 'TypeScript Guide' })

      expect(model.search('TYPESCRIPT')).toHaveLength(1)
      expect(model.search('typescript')).toHaveLength(1)
    })
  })

  describe('bookmarkCount and folderCount', () => {
    it('counts non-deleted items', () => {
      const model = createModel()
      model.addFolder({ name: 'A' })
      model.addFolder({ name: 'B' })
      model.addBookmark({ url: 'https://a.com', title: 'A' })
      model.addBookmark({ url: 'https://b.com', title: 'B' })
      const bm3 = model.addBookmark({ url: 'https://c.com', title: 'C' })
      model.deleteBookmark(bm3.id)

      expect(model.bookmarkCount).toBe(2)
      expect(model.folderCount).toBe(2) // excludes root
    })
  })

  describe('repairOrphans', () => {
    it('reparents orphan bookmarks to root', () => {
      const model = createModel()
      // Manually inject an orphan bookmark
      const orphan = {
        id: 'orphan-bm',
        parentFolderId: 'deleted-folder',
        url: 'https://orphan.com',
        title: 'Orphan',
        tags: [],
        notes: '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        deletedAt: null,
      }
      model.bookmarksById.set(orphan.id, orphan)

      const repaired = model.repairOrphans()
      expect(repaired).toBe(1)

      const fixed = model.bookmarksById.get(orphan.id)!
      expect(fixed.parentFolderId).toBe(model.rootFolderId)
    })
  })

  describe('scale test', () => {
    it('handles 10,000 bookmarks in 100 folders', () => {
      const model = createModel()

      // Create 100 folders
      const folderIds: string[] = []
      for (let i = 0; i < 100; i++) {
        const folder = model.addFolder({
          name: `Folder ${i}`,
          parentId: i < 10 ? undefined : folderIds[Math.floor(i / 10)],
        })
        folderIds.push(folder.id)
      }

      // Create 10,000 bookmarks
      for (let i = 0; i < 10_000; i++) {
        model.addBookmark({
          url: `https://example.com/page/${i}`,
          title: `Bookmark ${i}`,
          parentFolderId: folderIds[i % 100],
          tags: ['tag-a', 'tag-b'],
        })
      }

      expect(model.bookmarkCount).toBe(10_000)
      expect(model.folderCount).toBe(100)

      // Serialize and deserialize
      const payload = model.toPayload()
      const restored = VaultModel.fromPayload(payload)
      expect(restored.bookmarkCount).toBe(10_000)
      expect(restored.folderCount).toBe(100)

      // Search should work
      const results = restored.search('Bookmark 999')
      expect(results.length).toBeGreaterThanOrEqual(1)
    })
  })

  describe('URL policy', () => {
    it.each([
      'javascript:alert(1)',
      'data:text/html,<b>x</b>',
      'file:///etc/passwd',
      'chrome://settings',
      'example.com',
      'https://',
      '',
      '   ',
    ])('addBookmark rejects %j with INVALID_URL', (url) => {
      const model = createModel()
      expect(() => model.addBookmark({ url, title: 't' })).toThrow('INVALID_URL')
      expect(model.bookmarkCount).toBe(0)
    })

    it('updateBookmark rejects a disallowed URL but allows other edits', () => {
      const model = createModel()
      const bm = model.addBookmark({ url: 'https://ok.test', title: 't' })
      expect(() => model.updateBookmark(bm.id, { url: 'javascript:void(0)' })).toThrow(
        'INVALID_URL',
      )
      expect(model.bookmarksById.get(bm.id)!.url).toBe('https://ok.test')
      expect(model.updateBookmark(bm.id, { title: 'new' }).title).toBe('new')
    })

    it('a payload that already holds other URLs still loads and can be edited', () => {
      const model = createModel()
      const bm = model.addBookmark({ url: 'https://ok.test', title: 't' })
      const payload = model.toPayload()
      payload.bookmarks = payload.bookmarks.map((b) =>
        b.id === bm.id ? { ...b, url: 'javascript:legacy()' } : b,
      )
      const loaded = VaultModel.fromPayload(payload)
      expect(loaded.getChildren(loaded.rootFolderId)).toHaveLength(1)
      expect(loaded.updateBookmark(bm.id, { title: 'kept' }).url).toBe('javascript:legacy()')
    })
  })

  describe('order integrity', () => {
    it('fromPayload heals orders damaged by the old union merge', () => {
      const model = createModel()
      const f1 = model.addFolder({ name: 'F1' })
      const f2 = model.addFolder({ name: 'F2', parentId: f1.id })
      const bm = model.addBookmark({ url: 'https://b.test', title: 'B', parentFolderId: f2.id })
      const gone = model.addBookmark({ url: 'https://g.test', title: 'G' })
      model.deleteBookmark(gone.id)
      const root = model.rootFolderId

      const payload = model.toPayload()
      payload.childrenOrder = {
        // bm listed in root and twice in F1 (wrong folders), F2 in root and F1,
        // a tombstoned item and an unknown id; bm missing from F2.
        [root]: [bm.id, f1.id, f2.id, gone.id, 'ghost'],
        [f1.id]: [bm.id, f2.id, bm.id],
        [f2.id]: [],
      }

      const healed = VaultModel.fromPayload(payload)
      const order = Object.fromEntries(healed.childrenOrderByFolderId)
      expect(order).toEqual({ [root]: [f1.id], [f1.id]: [f2.id], [f2.id]: [bm.id] })
      expect(healed.getChildren(root).map((i) => i.id)).toEqual([f1.id])
      expect(healed.getChildren(f2.id).map((i) => i.id)).toEqual([bm.id])
      // Healing on load never changes timestamps.
      expect(healed.foldersById.get(f1.id)).toEqual(payload.folders.find((f) => f.id === f1.id))
    })

    it('fromPayload gives every live folder an order and none to tombstoned folders', () => {
      const model = createModel()
      const keep = model.addFolder({ name: 'keep' })
      const dead = model.addFolder({ name: 'dead' })
      model.deleteFolder(dead.id)
      const payload = model.toPayload()
      delete payload.childrenOrder[keep.id]

      const loaded = VaultModel.fromPayload(payload)
      expect(loaded.childrenOrderByFolderId.get(keep.id)).toEqual([])
      expect(loaded.childrenOrderByFolderId.has(dead.id)).toBe(false)
    })

    it('getChildren ignores duplicates and items whose parent is another folder', () => {
      const model = createModel()
      const f1 = model.addFolder({ name: 'F1' })
      const bm = model.addBookmark({ url: 'https://b.test', title: 'B', parentFolderId: f1.id })
      model.childrenOrderByFolderId.set(model.rootFolderId, [f1.id, bm.id, f1.id])
      expect(model.getChildren(model.rootFolderId).map((i) => i.id)).toEqual([f1.id])
    })
  })

  describe('orderUpdatedAt', () => {
    it('is set on the parent by add, delete, move and reorder, never touching updatedAt', () => {
      const model = createModel()
      const root = model.rootFolderId
      const f1 = model.addFolder({ name: 'F1' })
      const rootUpdatedAt = model.foldersById.get(root)!.updatedAt
      const f1UpdatedAt = model.foldersById.get(f1.id)!.updatedAt

      const stamp = () => {
        vi.advanceTimersByTime(1000)
        return new Date().toISOString()
      }

      let t = stamp()
      const a = model.addBookmark({ url: 'https://a.test', title: 'A', parentFolderId: f1.id })
      expect(model.foldersById.get(f1.id)!.orderUpdatedAt).toBe(t)

      stamp()
      const b = model.addBookmark({ url: 'https://b.test', title: 'B', parentFolderId: f1.id })
      t = stamp()
      model.reorderItem(b.id, 1)
      expect(model.foldersById.get(f1.id)!.orderUpdatedAt).toBe(t)

      t = stamp()
      model.moveItem(a.id, root, 0)
      expect(model.foldersById.get(f1.id)!.orderUpdatedAt).toBe(t)
      expect(model.foldersById.get(root)!.orderUpdatedAt).toBe(t)

      t = stamp()
      model.deleteBookmark(a.id)
      expect(model.foldersById.get(root)!.orderUpdatedAt).toBe(t)

      t = stamp()
      const f2 = model.addFolder({ name: 'F2' })
      expect(model.foldersById.get(root)!.orderUpdatedAt).toBe(t)
      t = stamp()
      model.moveItem(f2.id, f1.id)
      expect(model.foldersById.get(f1.id)!.orderUpdatedAt).toBe(t)
      expect(model.foldersById.get(f2.id)!.parentId).toBe(f1.id)
      t = stamp()
      model.deleteFolder(f2.id)
      expect(model.foldersById.get(f1.id)!.orderUpdatedAt).toBe(t)

      expect(model.foldersById.get(root)!.updatedAt).toBe(rootUpdatedAt)
      expect(model.foldersById.get(f1.id)!.updatedAt).toBe(f1UpdatedAt)
    })

    it('moving a folder within its own parent keeps one entry', () => {
      const model = createModel()
      const f1 = model.addFolder({ name: 'F1' })
      const f2 = model.addFolder({ name: 'F2' })
      model.moveItem(f2.id, model.rootFolderId, 1)
      expect(model.childrenOrderByFolderId.get(model.rootFolderId)).toEqual([f1.id, f2.id])
    })
  })
})
