import type { VaultPayload } from '../../core/data/types'

/**
 * A copy of `vault` with deleted items left out, for plaintext views and
 * exports: tombstoned folders and bookmarks, everything under a tombstoned
 * folder (deleted implicitly via the ancestor), and their ids in
 * `childrenOrder`. Items whose parent chain does not reach the root are left
 * out too.
 */
export function liveVaultData(vault: VaultPayload): VaultPayload {
  const byId = new Map(vault.folders.map((f) => [f.id, f]))
  const liveCache = new Map<string, boolean>()

  const isLiveFolder = (id: string): boolean => {
    const cached = liveCache.get(id)
    if (cached !== undefined) return cached
    const chain: string[] = []
    const seen = new Set<string>()
    let current: string | null = id
    let live = false
    while (current !== null) {
      if (seen.has(current)) break // cycle: not live
      seen.add(current)
      const known = liveCache.get(current)
      if (known !== undefined) {
        live = known
        break
      }
      chain.push(current)
      const folder = byId.get(current)
      if (!folder || folder.deletedAt) break
      if (current === vault.rootFolderId) {
        live = true
        break
      }
      current = folder.parentId
    }
    for (const c of chain) liveCache.set(c, live)
    return live
  }

  const folders = vault.folders.filter((f) => isLiveFolder(f.id))
  const bookmarks = vault.bookmarks.filter((b) => !b.deletedAt && isLiveFolder(b.parentFolderId))
  const liveIds = new Set<string>([...folders.map((f) => f.id), ...bookmarks.map((b) => b.id)])
  const childrenOrder: Record<string, string[]> = {}
  for (const folder of folders) {
    childrenOrder[folder.id] = (vault.childrenOrder[folder.id] ?? []).filter((id) =>
      liveIds.has(id),
    )
  }
  return { ...vault, folders, bookmarks, childrenOrder }
}
