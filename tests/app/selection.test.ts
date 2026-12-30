import { describe, it, expect } from 'vitest'
import { resolveBookmarksToOpen } from '../../src/app/utils/selectionUtils'
import { VaultPayload, Bookmark, Folder } from '../../src/core/data/types'
import { TreeRow } from '../../src/app/hooks/useTreeData'

describe('selectionUtils - resolveBookmarksToOpen', () => {
  const rootId = 'root'
  const folder1Id = 'folder-1'
  const subfolderId = 'subfolder-1'

  const folders: Folder[] = [
    {
      id: rootId,
      name: 'Root',
      parentId: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      deletedAt: null,
    },
    {
      id: folder1Id,
      name: 'Folder 1',
      parentId: rootId,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      deletedAt: null,
    },
    {
      id: subfolderId,
      name: 'Subfolder 1',
      parentId: folder1Id,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      deletedAt: null,
    },
  ]

  const bookmarks: Bookmark[] = [
    {
      id: 'bm-1',
      tags: [],
      notes: '',
      url: 'https://example.com/1',
      title: 'BM 1',
      parentFolderId: rootId,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      deletedAt: null,
    },
    {
      id: 'bm-2',
      tags: [],
      notes: '',
      url: 'https://example.com/2',
      title: 'BM 2',
      parentFolderId: folder1Id,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      deletedAt: null,
    },
    {
      id: 'bm-3',
      tags: [],
      notes: '',
      url: 'https://example.com/3',
      title: 'BM 3',
      parentFolderId: subfolderId,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      deletedAt: null,
    },
    {
      id: 'bm-4',
      tags: [],
      notes: '',
      url: 'https://example.com/4',
      title: 'BM 4',
      parentFolderId: rootId,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      deletedAt: null,
    },
  ]

  const vault: VaultPayload = {
    schemaVersion: 1,
    dbVersion: 1,
    lastWriterDeviceId: 'dev',
    rootFolderId: rootId,
    folders,
    bookmarks,
    childrenOrder: {
      [rootId]: ['bm-1', folder1Id, 'bm-4'],
      [folder1Id]: ['bm-2', subfolderId],
      [subfolderId]: ['bm-3'],
    },
  }

  const row = (
    id: string,
    type: 'bookmark' | 'folder',
    depth: number,
    data: Bookmark | Folder,
    parentId: string,
    posInSet: number,
    setSize: number,
  ): TreeRow => ({
    id,
    type,
    depth,
    isExpanded: type === 'folder',
    data,
    parentId,
    posInSet,
    setSize,
  })

  const allRows: TreeRow[] = [
    row('bm-1', 'bookmark', 0, bookmarks[0], rootId, 1, 3),
    row(folder1Id, 'folder', 0, folders[1], rootId, 2, 3),
    row('bm-2', 'bookmark', 1, bookmarks[1], folder1Id, 1, 2),
    row(subfolderId, 'folder', 1, folders[2], folder1Id, 2, 2),
    row('bm-3', 'bookmark', 2, bookmarks[2], subfolderId, 1, 1),
    row('bm-4', 'bookmark', 0, bookmarks[3], rootId, 3, 3),
  ]

  it('returns empty array when no IDs are selected', () => {
    expect(resolveBookmarksToOpen(new Set(), vault, allRows)).toEqual([])
    expect(resolveBookmarksToOpen([], vault, allRows)).toEqual([])
    expect(resolveBookmarksToOpen(['bm-1'], null, allRows)).toEqual([])
  })

  it('resolves selected bookmark IDs in visual tree order', () => {
    const selected = new Set(['bm-4', 'bm-1', 'bm-2'])
    const result = resolveBookmarksToOpen(selected, vault, allRows)
    expect(result.map((b) => b.id)).toEqual(['bm-1', 'bm-2', 'bm-4'])
  })

  it('resolves all bookmarks inside a selected folder and subfolders', () => {
    const selected = new Set([folder1Id])
    const result = resolveBookmarksToOpen(selected, vault, allRows)
    expect(result.map((b) => b.id)).toEqual(['bm-2', 'bm-3'])
  })

  it('excludes already opened bookmark when excludeBookmarkId is provided', () => {
    const selected = new Set(['bm-1', 'bm-2', 'bm-3', 'bm-4'])
    const result = resolveBookmarksToOpen(selected, vault, allRows, 'bm-1')
    expect(result.map((b) => b.id)).toEqual(['bm-2', 'bm-3', 'bm-4'])
  })

  it('handles mixed folder and bookmark selection without duplicates', () => {
    const selected = new Set([folder1Id, 'bm-2', 'bm-4'])
    const result = resolveBookmarksToOpen(selected, vault, allRows)
    expect(result.map((b) => b.id)).toEqual(['bm-2', 'bm-3', 'bm-4'])
  })
})

describe('Range Selection Mechanics', () => {
  const rowIds = ['bm-1', 'folder-1', 'bm-2', 'subfolder-1', 'bm-3', 'bm-4']

  it('selects range from anchor to clicked item in forward direction', () => {
    let anchorId = 'bm-1'
    const clickId = 'bm-3'
    const fromIdx = rowIds.indexOf(anchorId)
    const toIdx = rowIds.indexOf(clickId)
    const selectedRange = rowIds.slice(fromIdx, toIdx + 1)

    expect(selectedRange).toEqual(['bm-1', 'folder-1', 'bm-2', 'subfolder-1', 'bm-3'])
  })

  it('selects range from anchor to clicked item in backward direction', () => {
    let anchorId = 'bm-4'
    const clickId = 'bm-2'
    const anchorIdx = rowIds.indexOf(anchorId)
    const clickIdx = rowIds.indexOf(clickId)
    const [from, to] = anchorIdx <= clickIdx ? [anchorIdx, clickIdx] : [clickIdx, anchorIdx]
    const selectedRange = rowIds.slice(from, to + 1)

    expect(selectedRange).toEqual(['bm-2', 'subfolder-1', 'bm-3', 'bm-4'])
  })

  it('maintains the original anchor when user shifts to another item', () => {
    const anchorId = 'bm-1'
    // First Shift+Click on bm-2
    let clickIdx = rowIds.indexOf('bm-2')
    let fromIdx = rowIds.indexOf(anchorId)
    let range1 = rowIds.slice(fromIdx, clickIdx + 1)
    expect(range1).toEqual(['bm-1', 'folder-1', 'bm-2'])

    // Second Shift+Click expands to bm-4 while preserving anchor bm-1
    clickIdx = rowIds.indexOf('bm-4')
    let range2 = rowIds.slice(fromIdx, clickIdx + 1)
    expect(range2).toEqual(['bm-1', 'folder-1', 'bm-2', 'subfolder-1', 'bm-3', 'bm-4'])
  })
})
