import { describe, it, expect } from 'vitest'
import type { Bookmark, Folder, VaultPayload } from '../../src/core/data/types'
import { buildTreeRows } from '../../src/app/hooks/useTreeData'
import {
  resolveDropBetween,
  resolveDropOnto,
  resolveKeyboardMove,
} from '../../src/app/utils/dropTarget'
import { searchVault } from '../../src/app/hooks/useSearch'
import { planBulkOperation } from '../../src/app/utils/selectionUtils'
import { bulkSummary } from '../../src/app/hooks/useBulkActions'
import { liveVaultData } from '../../src/app/utils/liveVault'

const T = '2026-01-01T00:00:00.000Z'

function folder(
  id: string,
  parentId: string | null,
  name = id,
  deletedAt: string | null = null,
): Folder {
  return { id, parentId, name, createdAt: T, updatedAt: T, deletedAt }
}

function bookmark(id: string, parentFolderId: string, deletedAt: string | null = null): Bookmark {
  return {
    id,
    parentFolderId,
    url: `https://${id}.example.com`,
    title: id,
    tags: [],
    notes: '',
    createdAt: T,
    updatedAt: T,
    deletedAt,
  }
}

/**
 * root: [A, b1, B]
 *   A: [a1, a2, a3]
 *   B: [c1]
 */
function makeVault(): VaultPayload {
  return {
    rootFolderId: 'root',
    dbVersion: 1,
    schemaVersion: 1,
    lastWriterDeviceId: 'dev',
    folders: [folder('root', null, 'Root'), folder('A', 'root'), folder('B', 'root')],
    bookmarks: [
      bookmark('a1', 'A'),
      bookmark('a2', 'A'),
      bookmark('a3', 'A'),
      bookmark('b1', 'root'),
      bookmark('c1', 'B'),
    ],
    childrenOrder: { root: ['A', 'b1', 'B'], A: ['a1', 'a2', 'a3'], B: ['c1'] },
  }
}

const expanded = new Set(['A', 'B'])

describe('buildTreeRows', () => {
  it('flattens expanded folders with ARIA position data', () => {
    const rows = buildTreeRows(makeVault(), expanded, '', null)
    expect(rows.map((r) => r.id)).toEqual(['A', 'a1', 'a2', 'a3', 'b1', 'B', 'c1'])
    const a2 = rows.find((r) => r.id === 'a2')!
    expect(a2).toMatchObject({ depth: 1, parentId: 'A', posInSet: 2, setSize: 3 })
    const B = rows.find((r) => r.id === 'B')!
    expect(B).toMatchObject({ depth: 0, parentId: 'root', posInSet: 3, setSize: 3 })
  })

  it('lists an item once even when the order names it twice', () => {
    const vault = makeVault()
    vault.childrenOrder.A = ['a1', 'a1', 'a2', 'a3']
    const rows = buildTreeRows(vault, expanded, '', null)
    expect(rows.filter((r) => r.id === 'a1')).toHaveLength(1)
  })

  it('skips children whose parent pointer disagrees with the order', () => {
    const vault = makeVault()
    vault.childrenOrder.B = ['c1', 'a1'] // a1 belongs to A
    const rows = buildTreeRows(vault, expanded, '', null)
    expect(rows.filter((r) => r.id === 'a1')).toHaveLength(1)
    expect(rows.find((r) => r.id === 'a1')!.parentId).toBe('A')
  })

  it('terminates on a cycle in childrenOrder', () => {
    const vault = makeVault()
    vault.childrenOrder.B = ['c1', 'A'] // A listed under its own sibling
    vault.childrenOrder.A = ['a1', 'B']
    const rows = buildTreeRows(vault, expanded, '', null)
    expect(rows.length).toBeLessThan(20)
  })

  it('omits deleted folders and their contents', () => {
    const vault = makeVault()
    vault.folders[1] = folder('A', 'root', 'A', T)
    const rows = buildTreeRows(vault, expanded, '', null)
    expect(rows.map((r) => r.id)).toEqual(['b1', 'B', 'c1'])
  })

  it('never shows the root folder as a search result', () => {
    const rows = buildTreeRows(makeVault(), expanded, 'x', {
      folders: ['root', 'A'],
      bookmarks: ['c1'],
    })
    expect(rows.map((r) => r.id)).toEqual(['A', 'c1'])
    expect(rows[1]).toMatchObject({ posInSet: 2, setSize: 2 })
  })
})

describe('searchVault', () => {
  it('excludes the root folder', () => {
    const result = searchVault(makeVault(), 'root')
    expect(result.folders).not.toContain('root')
  })

  it('finds bookmarks by title and skips items below deleted folders', () => {
    const vault = makeVault()
    expect(searchVault(vault, 'a2').bookmarks).toEqual(['a2'])
    vault.folders[1] = folder('A', 'root', 'A', T)
    expect(searchVault(vault, 'a2').bookmarks).toEqual([])
  })
})

describe('resolveDropBetween', () => {
  const vault = makeVault()
  // rows: A0 a1 1 a2 2 a3 3 b1 4 B5 c1 6
  const rows = buildTreeRows(vault, expanded, '', null)

  it('same parent, downward: a1 between a2 and a3', () => {
    // After the drop the list is A, a2, a1, a3 … so rbd reports index 2.
    expect(resolveDropBetween(rows, vault, 'a1', 2)).toEqual({ parentId: 'A', index: 1 })
  })

  it('same parent, upward: a3 between A and a1', () => {
    expect(resolveDropBetween(rows, vault, 'a3', 1)).toEqual({ parentId: 'A', index: 0 })
  })

  it('other parent, downward: a1 between B and c1', () => {
    // After the drop: A, a2, a3, b1, B, a1, c1 — index 5.
    expect(resolveDropBetween(rows, vault, 'a1', 5)).toEqual({ parentId: 'B', index: 0 })
  })

  it('other parent, upward: c1 between a1 and a2', () => {
    expect(resolveDropBetween(rows, vault, 'c1', 2)).toEqual({ parentId: 'A', index: 1 })
  })

  it('end of the list: after the last row, in its parent', () => {
    expect(resolveDropBetween(rows, vault, 'a1', 6)).toEqual({ parentId: 'B', index: 1 })
  })

  it('returns null for an unknown dragged id', () => {
    expect(resolveDropBetween(rows, vault, 'nope', 0)).toBeNull()
  })
})

describe('resolveKeyboardMove (Alt+ArrowUp / Alt+ArrowDown)', () => {
  /** Applies a target the way VaultModel.moveItem does: remove, then insert at index. */
  function apply(order: string[], id: string, index: number): string[] {
    const without = order.filter((x) => x !== id)
    return [...without.slice(0, index), id, ...without.slice(index)]
  }

  it('moves one position up and down within the parent', () => {
    const vault = makeVault()
    const up = resolveKeyboardMove(vault, 'A', 'a2', -1)!
    expect(up).toEqual({ parentId: 'A', index: 0 })
    expect(apply(vault.childrenOrder.A, 'a2', up.index)).toEqual(['a2', 'a1', 'a3'])

    const down = resolveKeyboardMove(vault, 'A', 'a2', 1)!
    expect(down).toEqual({ parentId: 'A', index: 2 })
    expect(apply(vault.childrenOrder.A, 'a2', down.index)).toEqual(['a1', 'a3', 'a2'])
  })

  it('moves folders among their siblings too', () => {
    const vault = makeVault()
    const target = resolveKeyboardMove(vault, 'root', 'A', 1)!
    expect(apply(vault.childrenOrder.root, 'A', target.index)).toEqual(['b1', 'A', 'B'])
  })

  it('returns null at either end and for an item outside the parent', () => {
    const vault = makeVault()
    expect(resolveKeyboardMove(vault, 'A', 'a1', -1)).toBeNull()
    expect(resolveKeyboardMove(vault, 'A', 'a3', 1)).toBeNull()
    expect(resolveKeyboardMove(vault, 'B', 'a1', 1)).toBeNull()
  })

  it('skips deleted siblings so every move is visible', () => {
    const vault = makeVault()
    vault.bookmarks = vault.bookmarks.map((b) => (b.id === 'a2' ? bookmark('a2', 'A', T) : b))
    const target = resolveKeyboardMove(vault, 'A', 'a3', -1)!
    // a3 passes the visible a1; the tombstoned a2 does not count as a step
    expect(apply(vault.childrenOrder.A, 'a3', target.index)).toEqual(['a3', 'a1', 'a2'])
    expect(resolveKeyboardMove(vault, 'A', 'a1', 1)).toEqual({ parentId: 'A', index: 2 })
  })
})

describe('resolveDropOnto', () => {
  const vault = makeVault()
  const rows = buildTreeRows(vault, expanded, '', null)

  it('onto a folder: first child', () => {
    expect(resolveDropOnto(rows, vault, 'a1', 'B')).toEqual({ parentId: 'B', index: 0 })
  })

  it('onto a bookmark: takes its place in its folder', () => {
    expect(resolveDropOnto(rows, vault, 'a1', 'b1')).toEqual({ parentId: 'root', index: 1 })
  })

  it('onto itself: null', () => {
    expect(resolveDropOnto(rows, vault, 'B', 'B')).toBeNull()
  })
})

describe('planBulkOperation', () => {
  it('acts on folders first and skips items below a selected folder', () => {
    const plan = planBulkOperation(['a1', 'b1', 'A', 'c1'], makeVault())
    expect(plan.folderIds).toEqual(['A'])
    expect(plan.bookmarkIds).toEqual(['b1', 'c1'])
    expect(plan.weight.get('A')).toBe(2) // A and a1
    expect(plan.total).toBe(4)
  })

  it('ignores ids that are not live items', () => {
    const vault = makeVault()
    vault.bookmarks[3] = bookmark('b1', 'root', T)
    const plan = planBulkOperation(['b1', 'ghost', 'c1'], vault)
    expect(plan.bookmarkIds).toEqual(['c1'])
    expect(plan.total).toBe(1)
  })
})

describe('bulkSummary', () => {
  it('reports success counts', () => {
    expect(bulkSummary('Moved', { succeeded: 3, failed: 0 })).toEqual({
      message: 'Moved 3 items',
      type: 'success',
    })
  })

  it('reports partial failure as an error with real counts', () => {
    expect(bulkSummary('Deleted', { succeeded: 2, failed: 1 })).toEqual({
      message: 'Deleted 2 of 3 items; 1 could not be deleted',
      type: 'error',
    })
  })
})

describe('liveVaultData', () => {
  it('drops tombstones, implicitly deleted descendants and their order entries', () => {
    const vault = makeVault()
    vault.folders[1] = folder('A', 'root', 'A', T)
    vault.bookmarks[3] = bookmark('b1', 'root', T)
    const live = liveVaultData(vault)
    expect(live.folders.map((f) => f.id)).toEqual(['root', 'B'])
    expect(live.bookmarks.map((b) => b.id)).toEqual(['c1'])
    expect(live.childrenOrder).toEqual({ root: ['B'], B: ['c1'] })
  })
})
