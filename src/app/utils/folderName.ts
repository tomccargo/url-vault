import { VaultPayload } from '../../core/data/types'

/**
 * Suggests a name for a new folder that does not collide with any sibling
 * folder name: `new`, then `new-1`, `new-2`, … (compared case-insensitively).
 * Duplicate folder names are allowed in the vault by design — the suggestion
 * is a convenience so the form opens pre-filled with a valid, distinct name,
 * not a validity requirement.
 */
export function nextFolderName(siblingNames: string[]): string {
  const taken = new Set(siblingNames.map((name) => name.trim().toLowerCase()))
  if (!taken.has('new')) return 'new'
  for (let i = 1; ; i++) {
    const candidate = `new-${i}`
    if (!taken.has(candidate)) return candidate
  }
}

/**
 * Collects the names of the live (non-deleted) child folders of `parentId`
 * and returns the first free `new` / `new-N` suggestion among them.
 */
export function suggestNewFolderName(
  vault: Pick<VaultPayload, 'folders' | 'childrenOrder'>,
  parentId: string,
): string {
  const foldersById = new Map(vault.folders.map((f) => [f.id, f]))
  const siblingNames = (vault.childrenOrder[parentId] ?? [])
    .map((id) => foldersById.get(id))
    .filter((f): f is NonNullable<typeof f> => !!f && !f.deletedAt)
    .map((f) => f.name)
  return nextFolderName(siblingNames)
}
