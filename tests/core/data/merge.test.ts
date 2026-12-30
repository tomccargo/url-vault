import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { VaultModel } from '@core/data/vault-model'
import { mergeVaults } from '@core/data/merge'
import { now } from '@shared/time'
import type { VaultPayload } from '@core/data/types'

const DEVICE_LOCAL = 'device-local'
const DEVICE_REMOTE = 'device-remote'

/**
 * Every live item whose parent is a live folder appears exactly once across
 * all orders, in its parent's order; orders list nothing else.
 */
function expectOrderInvariant(payload: VaultPayload) {
  const folders = new Map(payload.folders.map((f) => [f.id, f]))
  const liveFolder = (id: string | null) => !!id && folders.get(id)?.deletedAt === null
  const expectedParent = new Map<string, string>()
  for (const f of payload.folders) {
    if (f.deletedAt === null && liveFolder(f.parentId)) expectedParent.set(f.id, f.parentId!)
  }
  for (const b of payload.bookmarks) {
    if (b.deletedAt === null && liveFolder(b.parentFolderId))
      expectedParent.set(b.id, b.parentFolderId)
  }

  const seen = new Map<string, string>()
  for (const [folderId, order] of Object.entries(payload.childrenOrder)) {
    expect(liveFolder(folderId)).toBe(true)
    for (const id of order) {
      expect(seen.has(id), `${id} listed twice`).toBe(false)
      seen.set(id, folderId)
      expect(expectedParent.get(id), `${id} listed in wrong folder`).toBe(folderId)
    }
  }
  for (const [id, parent] of expectedParent) {
    expect(seen.get(id), `${id} missing from its parent's order`).toBe(parent)
  }
}

describe('mergeVaults', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('merges new items from both sides', () => {
    const base = VaultModel.createEmpty(DEVICE_LOCAL)
    const local = VaultModel.fromPayload(base.toPayload())
    const remote = VaultModel.fromPayload(base.toPayload())
    remote.lastWriterDeviceId = DEVICE_REMOTE

    vi.advanceTimersByTime(1000)
    local.addBookmark({ title: 'Local BM', url: 'http://local' })

    vi.advanceTimersByTime(1000)
    remote.addBookmark({ title: 'Remote BM', url: 'http://remote' })

    const merged = mergeVaults(local.toPayload(), remote.toPayload())

    expect(merged.bookmarks).toHaveLength(2)
    expect(merged.bookmarks.map((b) => b.title)).toContain('Local BM')
    expect(merged.bookmarks.map((b) => b.title)).toContain('Remote BM')
    expect(merged.childrenOrder[merged.rootFolderId]).toHaveLength(2)
  })

  it('resolves conflicts using Last-Write-Wins (LWW)', () => {
    const base = VaultModel.createEmpty(DEVICE_LOCAL)
    const bm = base.addBookmark({ title: 'Original Title', url: 'http://test' })

    const local = VaultModel.fromPayload(base.toPayload())
    const remote = VaultModel.fromPayload(base.toPayload())

    vi.advanceTimersByTime(1000)
    local.updateBookmark(bm.id, { title: 'Local Update' })

    vi.advanceTimersByTime(1000)
    remote.updateBookmark(bm.id, { title: 'Remote Update' })

    // Remote should win because it happened later
    const merged = mergeVaults(local.toPayload(), remote.toPayload())
    const mergedBm = merged.bookmarks.find((b) => b.id === bm.id)!
    expect(mergedBm.title).toBe('Remote Update')

    // Test the other way around
    const mergedReverse = mergeVaults(remote.toPayload(), local.toPayload())
    expect(mergedReverse.bookmarks.find((b) => b.id === bm.id)!.title).toBe('Remote Update')
  })

  it('handles tombstones correctly (delete vs edit)', () => {
    const base = VaultModel.createEmpty(DEVICE_LOCAL)
    const bm = base.addBookmark({ title: 'BM', url: 'http://test' })

    const local = VaultModel.fromPayload(base.toPayload())
    const remote = VaultModel.fromPayload(base.toPayload())

    vi.advanceTimersByTime(1000)
    local.updateBookmark(bm.id, { title: 'Updated' })

    vi.advanceTimersByTime(2000)
    remote.deleteBookmark(bm.id)

    // Delete wins because it's later
    const merged = mergeVaults(local.toPayload(), remote.toPayload())
    const mergedBm = merged.bookmarks.find((b) => b.id === bm.id)!
    expect(mergedBm.deletedAt).not.toBeNull()

    // Now make update later
    vi.advanceTimersByTime(1000)
    local.updateBookmark(bm.id, { title: 'Updated Again' }) // Re-updating a deleted (locally not deleted) item

    const merged2 = mergeVaults(local.toPayload(), remote.toPayload())
    const mergedBm2 = merged2.bookmarks.find((b) => b.id === bm.id)!
    expect(mergedBm2.title).toBe('Updated Again')
    expect(mergedBm2.deletedAt).toBeNull()
  })

  it('reconciles children order', () => {
    const base = VaultModel.createEmpty(DEVICE_LOCAL)
    const folder = base.addFolder({ name: 'Folder' })

    const local = VaultModel.fromPayload(base.toPayload())
    const remote = VaultModel.fromPayload(base.toPayload())

    vi.advanceTimersByTime(1000)
    const b1 = local.addBookmark({
      title: 'B1',
      url: 'https://u1.test',
      parentFolderId: folder.id,
    })
    const b2 = local.addBookmark({
      title: 'B2',
      url: 'https://u2.test',
      parentFolderId: folder.id,
    })

    vi.advanceTimersByTime(1000)
    const b3 = remote.addBookmark({
      title: 'B3',
      url: 'https://u3.test',
      parentFolderId: folder.id,
    })
    const b4 = remote.addBookmark({
      title: 'B4',
      url: 'https://u4.test',
      parentFolderId: folder.id,
    })

    const merged = mergeVaults(local.toPayload(), remote.toPayload())
    const order = merged.childrenOrder[folder.id]

    expect(order).toHaveLength(4)
    // Preference: since remote folder wasn't updated, local vs remote order preference
    // actually depends on which folder updatedAt is newer.
    // In this case, neither side updated the folder itself, just added children.
    // VaultModel.addBookmark does not update the folder's updatedAt; it only updates
    // childrenOrder and dbVersion. mergeVaults looks at folder.updatedAt.

    // If folder updatedAt is the same, it picks local as preferred.
    expect(order).toEqual([b2.id, b1.id, b4.id, b3.id])
  })

  it('repairs orphans during merge', () => {
    const base = VaultModel.createEmpty(DEVICE_LOCAL)
    const folder = base.addFolder({ name: 'Work' })

    const local = VaultModel.fromPayload(base.toPayload())
    const remote = VaultModel.fromPayload(base.toPayload())

    vi.advanceTimersByTime(1000)
    // Remote deletes the folder at T=1000
    remote.deleteFolder(folder.id)

    vi.advanceTimersByTime(1000)
    // Local adds a bookmark to that folder at T=2000 (unaware of remote deletion)
    const bm = local.addBookmark({
      title: 'BM',
      url: 'https://url.test',
      parentFolderId: folder.id,
    })

    const merged = mergeVaults(local.toPayload(), remote.toPayload())

    // Folder is deleted
    const mergedFolder = merged.folders.find((f) => f.id === folder.id)!
    expect(mergedFolder.deletedAt).not.toBeNull()

    // Bookmark was added after folder deletion, so it should survive and be reparented to root
    const mergedBm = merged.bookmarks.find((b) => b.id === bm.id)!
    expect(mergedBm.parentFolderId).toBe(merged.rootFolderId)
    expect(merged.childrenOrder[merged.rootFolderId]).toContain(bm.id)
  })

  it('keeps items implicitly deleted if they are older than parent deletion', () => {
    const base = VaultModel.createEmpty(DEVICE_LOCAL)
    const folder = base.addFolder({ name: 'Work' })

    const local = VaultModel.fromPayload(base.toPayload())
    const remote = VaultModel.fromPayload(base.toPayload())

    vi.advanceTimersByTime(1000)
    // Local adds a bookmark at T=1000
    const bm = local.addBookmark({
      title: 'Old BM',
      url: 'https://url.test',
      parentFolderId: folder.id,
    })

    vi.advanceTimersByTime(1000)
    // Remote deletes folder at T=2000
    remote.deleteFolder(folder.id)

    const mergedPayload = mergeVaults(local.toPayload(), remote.toPayload())
    const merged = VaultModel.fromPayload(mergedPayload)

    // Folder is deleted
    expect(merged.foldersById.get(folder.id)!.deletedAt).not.toBeNull()

    // Bookmark is NOT reparented because it is older than deletion
    const mergedBm = merged.bookmarksById.get(bm.id)!
    expect(mergedBm.parentFolderId).toBe(folder.id)

    // Bookmark is implicitly deleted
    expect(merged.bookmarkCount).toBe(0)
    expect(merged.search('Old BM')).toHaveLength(0)
  })

  it('breaks cycles during merge', () => {
    const base = VaultModel.createEmpty(DEVICE_LOCAL)
    const f1 = base.addFolder({ name: 'F1' })
    const f2 = base.addFolder({ name: 'F2' })

    const local = VaultModel.fromPayload(base.toPayload())
    const remote = VaultModel.fromPayload(base.toPayload())

    vi.advanceTimersByTime(1000)
    // Local moves F2 into F1
    local.moveItem(f2.id, f1.id)

    vi.advanceTimersByTime(2000)
    // Remote moves F1 into F2
    remote.moveItem(f1.id, f2.id)

    const merged = mergeVaults(local.toPayload(), remote.toPayload())

    // One of them must be reparented to root to break the cycle.
    // In our implementation, we check all folders.
    // LWW says f1.parentId = f2.id (newer) and f2.parentId = f1.id (older).
    // This is a cycle.

    const mf1 = merged.folders.find((f) => f.id === f1.id)!
    const mf2 = merged.folders.find((f) => f.id === f2.id)!

    // Cycle detection will find F1 -> F2 -> F1 or F2 -> F1 -> F2
    // If it finds a cycle, it reparents to root.
    const isRoot1 = mf1.parentId === merged.rootFolderId
    const isRoot2 = mf2.parentId === merged.rootFolderId

    expect(isRoot1 || isRoot2).toBe(true)
  })

  it('opposite folder moves: orders match the repaired parent pointers', () => {
    const base = VaultModel.createEmpty(DEVICE_LOCAL)
    const f1 = base.addFolder({ name: 'F1' })
    const f2 = base.addFolder({ name: 'F2' })

    const local = VaultModel.fromPayload(base.toPayload())
    const remote = VaultModel.fromPayload(base.toPayload())

    vi.advanceTimersByTime(1000)
    local.moveItem(f2.id, f1.id) // F2 into F1

    vi.advanceTimersByTime(1000)
    remote.moveItem(f1.id, f2.id) // F1 into F2

    const merged = mergeVaults(local.toPayload(), remote.toPayload())
    expectOrderInvariant(merged)

    const root = merged.rootFolderId
    const mf1 = merged.folders.find((f) => f.id === f1.id)!
    const mf2 = merged.folders.find((f) => f.id === f2.id)!
    // F1 (newer move) closes the cycle first and is reparented to root;
    // F2 keeps its pointer into F1.
    expect(mf1.parentId).toBe(root)
    expect(mf2.parentId).toBe(f1.id)

    expect(merged.childrenOrder[root]).toEqual([f1.id])
    expect(merged.childrenOrder[f1.id]).toEqual([f2.id])
    expect(merged.childrenOrder[f2.id]).toEqual([])
  })

  it('a move on one device leaves the item only in its new folder', () => {
    const base = VaultModel.createEmpty(DEVICE_LOCAL)
    const f1 = base.addFolder({ name: 'F1' })
    const f2 = base.addFolder({ name: 'F2' })
    const bm = base.addBookmark({ title: 'B', url: 'https://b.test', parentFolderId: f1.id })
    const other = base.addBookmark({ title: 'O', url: 'https://o.test', parentFolderId: f1.id })

    const local = VaultModel.fromPayload(base.toPayload())
    const remote = VaultModel.fromPayload(base.toPayload())

    vi.advanceTimersByTime(1000)
    local.moveItem(bm.id, f2.id, 0)

    // The remote changes F1's order later, so its (stale) F1 order is preferred.
    vi.advanceTimersByTime(1000)
    remote.reorderItem(other.id, 1)

    for (const merged of [
      mergeVaults(local.toPayload(), remote.toPayload()),
      mergeVaults(remote.toPayload(), local.toPayload()),
    ]) {
      expectOrderInvariant(merged)
      expect(merged.bookmarks.find((b) => b.id === bm.id)!.parentFolderId).toBe(f2.id)
      expect(merged.childrenOrder[f1.id]).toEqual([other.id])
      expect(merged.childrenOrder[f2.id]).toEqual([bm.id])
    }
  })

  it('drops tombstoned and unknown ids from orders', () => {
    const base = VaultModel.createEmpty(DEVICE_LOCAL)
    const bm = base.addBookmark({ title: 'B', url: 'https://b.test' })
    const keep = base.addBookmark({ title: 'K', url: 'https://k.test' })

    const local = VaultModel.fromPayload(base.toPayload())
    const remote = base.toPayload()

    vi.advanceTimersByTime(1000)
    local.deleteBookmark(bm.id)
    const localPayload = local.toPayload()
    // A damaged remote order lists the deleted item, an unknown id and a duplicate.
    remote.childrenOrder[remote.rootFolderId] = [bm.id, 'ghost', keep.id, keep.id]

    const merged = mergeVaults(localPayload, remote)
    expectOrderInvariant(merged)
    expect(merged.childrenOrder[merged.rootFolderId]).toEqual([keep.id])
  })

  describe('order propagation (orderUpdatedAt)', () => {
    it('a reorder on one device wins in both merge directions', () => {
      const base = VaultModel.createEmpty(DEVICE_LOCAL)
      const a = base.addBookmark({ title: 'A', url: 'https://a.test' })
      const b = base.addBookmark({ title: 'B', url: 'https://b.test' })
      const c = base.addBookmark({ title: 'C', url: 'https://c.test' })
      // Root order: [c, b, a]

      const local = VaultModel.fromPayload(base.toPayload())
      const remote = VaultModel.fromPayload(base.toPayload())

      vi.advanceTimersByTime(1000)
      remote.reorderItem(c.id, 2) // [b, a, c]

      expect(
        mergeVaults(local.toPayload(), remote.toPayload()).childrenOrder[base.rootFolderId],
      ).toEqual([b.id, a.id, c.id])
      expect(
        mergeVaults(remote.toPayload(), local.toPayload()).childrenOrder[base.rootFolderId],
      ).toEqual([b.id, a.id, c.id])
    })

    it('a reorder does not win over a concurrent rename, and both survive', () => {
      const base = VaultModel.createEmpty(DEVICE_LOCAL)
      const folder = base.addFolder({ name: 'Old name' })
      const a = base.addBookmark({ title: 'A', url: 'https://a.test', parentFolderId: folder.id })
      const b = base.addBookmark({ title: 'B', url: 'https://b.test', parentFolderId: folder.id })
      // Folder order: [b, a]

      const local = VaultModel.fromPayload(base.toPayload())
      const remote = VaultModel.fromPayload(base.toPayload())

      vi.advanceTimersByTime(1000)
      remote.reorderItem(b.id, 1) // [a, b]

      vi.advanceTimersByTime(1000)
      local.updateFolder(folder.id, { name: 'New name' })

      const merged = mergeVaults(local.toPayload(), remote.toPayload())
      const mf = merged.folders.find((f) => f.id === folder.id)!
      expect(mf.name).toBe('New name')
      expect(merged.childrenOrder[folder.id]).toEqual([a.id, b.id])
      // The merged folder carries the newer order timestamp of both sides.
      expect(mf.orderUpdatedAt).toBe(remote.foldersById.get(folder.id)!.orderUpdatedAt)
    })

    it('items only in the older order are inserted at the top', () => {
      const base = VaultModel.createEmpty(DEVICE_LOCAL)
      const a = base.addBookmark({ title: 'A', url: 'https://a.test' })
      const b = base.addBookmark({ title: 'B', url: 'https://b.test' })
      // Root order: [b, a]

      const local = VaultModel.fromPayload(base.toPayload())
      const remote = VaultModel.fromPayload(base.toPayload())

      vi.advanceTimersByTime(1000)
      const n = local.addBookmark({ title: 'N', url: 'https://n.test', index: 2 }) // [b, a, n]

      vi.advanceTimersByTime(1000)
      remote.reorderItem(b.id, 1) // [a, b] — newer order

      const merged = mergeVaults(local.toPayload(), remote.toPayload())
      expect(merged.childrenOrder[base.rootFolderId]).toEqual([n.id, a.id, b.id])
    })

    it('an order with a timestamp beats one without (data from older builds)', () => {
      const base = VaultModel.createEmpty(DEVICE_LOCAL)
      const a = base.addBookmark({ title: 'A', url: 'https://a.test' })
      const b = base.addBookmark({ title: 'B', url: 'https://b.test' })

      const oldBuild = base.toPayload()
      oldBuild.folders = oldBuild.folders.map(({ orderUpdatedAt: _o, ...f }) => f)

      const local = VaultModel.fromPayload(base.toPayload())
      vi.advanceTimersByTime(1000)
      local.reorderItem(b.id, 1) // [a, b]

      // Older build's side is "local" here and would win the old tie rule.
      const merged = mergeVaults(oldBuild, local.toPayload())
      expect(merged.childrenOrder[base.rootFolderId]).toEqual([a.id, b.id])
    })

    it('without timestamps on either side the old rule applies (local on a tie)', () => {
      const base = VaultModel.createEmpty(DEVICE_LOCAL)
      const a = base.addBookmark({ title: 'A', url: 'https://a.test' })
      const b = base.addBookmark({ title: 'B', url: 'https://b.test' })
      const strip = (p: ReturnType<VaultModel['toPayload']>) => ({
        ...p,
        folders: p.folders.map(({ orderUpdatedAt: _o, ...f }) => f),
      })
      const l = strip(base.toPayload())
      const r = strip(base.toPayload())
      r.childrenOrder = { ...r.childrenOrder, [r.rootFolderId]: [a.id, b.id] }

      expect(mergeVaults(l, r).childrenOrder[l.rootFolderId]).toEqual([b.id, a.id])
      expect(mergeVaults(r, l).childrenOrder[l.rootFolderId]).toEqual([a.id, b.id])
    })
  })

  it('handles 1000 bookmarks merge efficiently', () => {
    const base = VaultModel.createEmpty(DEVICE_LOCAL)
    const local = VaultModel.fromPayload(base.toPayload())
    const remote = VaultModel.fromPayload(base.toPayload())

    for (let i = 0; i < 500; i++) {
      local.addBookmark({ title: `Local ${i}`, url: `http://local/${i}` })
      remote.addBookmark({ title: `Remote ${i}`, url: `http://remote/${i}` })
    }

    const start = performance.now()
    const merged = mergeVaults(local.toPayload(), remote.toPayload())
    const end = performance.now()

    expect(merged.bookmarks).toHaveLength(1000)
    expect(end - start).toBeLessThan(500) // Target: < 500ms for 10k, so 1k should be very fast
  })
})
