import { describe, it, expect, beforeEach } from 'vitest'
import { useStore } from '../../src/app/store'
import type { VaultPayload } from '../../src/core/data/types'

const vault: VaultPayload = {
  rootFolderId: 'root',
  dbVersion: 1,
  schemaVersion: 1,
  lastWriterDeviceId: 'd',
  folders: [],
  bookmarks: [],
  childrenOrder: { root: [] },
}

describe('useStore', () => {
  beforeEach(() => {
    useStore.getState().reset()
  })

  it('should have initial state', () => {
    const state = useStore.getState()
    expect(state.status).toBe('locked')
    expect(state.vault).toBeNull()
    expect(state.unlockError).toBeNull()
    expect(state.syncError).toBeNull()
    expect(state.isFirstRun).toBe(false)
  })

  it('should update status', () => {
    useStore.getState().setStatus('unlocked')
    expect(useStore.getState().status).toBe('unlocked')
  })

  it('keeps unlock and sync errors apart', () => {
    useStore.getState().setUnlockError({ message: 'Invalid password', kind: 'password' })
    useStore.getState().setSyncError({ code: 'NETWORK_ERROR', message: 'offline' })
    expect(useStore.getState().unlockError?.kind).toBe('password')
    expect(useStore.getState().syncError?.code).toBe('NETWORK_ERROR')
  })

  it('should update first run', () => {
    useStore.getState().setFirstRun(true)
    expect(useStore.getState().isFirstRun).toBe(true)
  })

  it('reset() wipes all vault-derived UI state on lock', () => {
    const s = useStore.getState()
    s.setStatus('unlocked')
    s.setVault(vault)
    s.toggleFolderExpanded('f1')
    s.setActiveFolderId('f1')
    s.setSelectedItems(['a', 'b'])
    s.setSyncError({ code: 'KEY_ROTATED', message: 'x' })
    s.setUnlockError({ message: 'x', kind: 'other' })
    s.setLastOpenedBookmarkId('b1')
    s.setFirstRun(true)

    useStore.getState().reset()

    const after = useStore.getState()
    expect(after.status).toBe('locked')
    expect(after.vault).toBeNull()
    expect(after.expandedFolderIds.size).toBe(0)
    expect(after.activeFolderId).toBeNull()
    expect(after.organizeSelectedIds.size).toBe(0)
    expect(after.syncError).toBeNull()
    expect(after.unlockError).toBeNull()
    expect(after.lastOpenedBookmarkId).toBeNull()
    expect(after.searchQuery).toBe('')
    // First-run state comes from the background, not from the vault.
    expect(after.isFirstRun).toBe(true)
  })

  it('bumpSyncGeneration increments', () => {
    const before = useStore.getState().syncGeneration
    useStore.getState().bumpSyncGeneration()
    expect(useStore.getState().syncGeneration).toBe(before + 1)
  })
})
