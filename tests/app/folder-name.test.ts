import { describe, it, expect } from 'vitest'
import { nextFolderName, suggestNewFolderName } from '../../src/app/utils/folderName'
import { Folder, VaultPayload } from '../../src/core/data/types'

describe('nextFolderName', () => {
  it('suggests "new" when no sibling uses it', () => {
    expect(nextFolderName([])).toBe('new')
    expect(nextFolderName(['work', 'personal'])).toBe('new')
  })

  it('suggests "new-1" when "new" is taken', () => {
    expect(nextFolderName(['new'])).toBe('new-1')
  })

  it('finds the first free numbered suffix', () => {
    expect(nextFolderName(['new', 'new-1', 'new-2'])).toBe('new-3')
    expect(nextFolderName(['new', 'new-2'])).toBe('new-1')
  })

  it('compares case-insensitively and ignores surrounding whitespace', () => {
    expect(nextFolderName(['New'])).toBe('new-1')
    expect(nextFolderName([' new ', 'NEW-1'])).toBe('new-2')
  })
})

describe('suggestNewFolderName', () => {
  const folder = (id: string, name: string, deletedAt: string | null = null): Folder => ({
    id,
    parentId: 'root',
    name,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    deletedAt,
  })

  const vault = (
    folders: Folder[],
    childrenOrder: Record<string, string[]>,
  ): Pick<VaultPayload, 'folders' | 'childrenOrder'> => ({ folders, childrenOrder })

  it('only considers live child folders of the given parent', () => {
    const v = vault(
      [folder('a', 'new'), folder('b', 'new-1', '2026-01-02T00:00:00Z'), folder('c', 'other')],
      { root: ['a', 'b', 'c', 'bookmark-1'], other: [] },
    )
    // 'new' is taken by a live folder; 'new-1' only by a deleted one.
    expect(suggestNewFolderName(v, 'root')).toBe('new-1')
  })

  it('ignores same-named folders under a different parent', () => {
    const v = vault([folder('a', 'new')], { root: ['a'], sub: [] })
    expect(suggestNewFolderName(v, 'sub')).toBe('new')
  })

  it('handles a parent with no children order entry', () => {
    const v = vault([], {})
    expect(suggestNewFolderName(v, 'missing')).toBe('new')
  })
})
