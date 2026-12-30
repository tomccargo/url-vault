import type { VaultPayload } from '../../core/data/types'
import type { TreeRow } from '../hooks/useTreeData'

/** Where a dropped item goes: its new parent and its index in that parent's order. */
export interface DropTarget {
  parentId: string
  /**
   * Index in the parent's children order **without** the dragged item, which
   * is what `VaultModel.moveItem` expects (it removes the item first).
   */
  index: number
}

function orderWithout(vault: VaultPayload, parentId: string, draggedId: string): string[] {
  return (vault.childrenOrder[parentId] ?? []).filter((id) => id !== draggedId)
}

/**
 * Resolves a drop **between** rows.
 *
 * `@hello-pangea/dnd` reports `destinationIndex` as the dragged row's index in
 * the list after the move, i.e. in the row list with the dragged row taken
 * out. In that list the row at `destinationIndex` ends up directly below the
 * dropped item and the row before it directly above. (Indexing the original
 * list instead is off by one for downward drags: there `rows[destinationIndex]`
 * is the row that ends up above the item — the old bug, which was only
 * compensated within one parent.)
 *
 * The item is placed directly before the row that follows it, in that row's
 * parent; this holds for all four cases (up or down, same or other parent).
 * At the end of the list it goes directly after the last row, in that row's
 * parent. Returns `null` when the drop changes nothing or cannot be resolved.
 */
export function resolveDropBetween(
  rows: TreeRow[],
  vault: VaultPayload,
  draggedId: string,
  destinationIndex: number,
): DropTarget | null {
  const without = rows.filter((r) => r.id !== draggedId)
  if (without.length === rows.length) return null // dragged row not in the list

  const below = without[destinationIndex]
  if (below) {
    const order = orderWithout(vault, below.parentId, draggedId)
    const index = order.indexOf(below.id)
    return { parentId: below.parentId, index: index === -1 ? 0 : index }
  }

  const above = without[without.length - 1]
  if (!above) return { parentId: vault.rootFolderId, index: 0 }
  const order = orderWithout(vault, above.parentId, draggedId)
  const index = order.indexOf(above.id)
  return { parentId: above.parentId, index: index === -1 ? order.length : index + 1 }
}

/**
 * Resolves a keyboard reorder (Alt+ArrowUp / Alt+ArrowDown): moves `itemId`
 * one position among the **live** (not deleted) children of `parentId`, past
 * exactly one visible sibling. Tombstoned ids in the children order are
 * skipped, so every move is visible. Returns `null` at either end, or when
 * the item is not a live child of `parentId`.
 *
 * The index is in the parent's order without the item, as
 * `VaultModel.moveItem` expects.
 */
export function resolveKeyboardMove(
  vault: VaultPayload,
  parentId: string,
  itemId: string,
  direction: -1 | 1,
): DropTarget | null {
  const live = new Set<string>()
  for (const f of vault.folders) if (f.deletedAt === null) live.add(f.id)
  for (const b of vault.bookmarks) if (b.deletedAt === null) live.add(b.id)

  const siblings = (vault.childrenOrder[parentId] ?? []).filter((id) => live.has(id))
  const position = siblings.indexOf(itemId)
  if (position === -1) return null
  const neighbour = siblings[position + direction]
  if (neighbour === undefined) return null

  const order = orderWithout(vault, parentId, itemId)
  const at = order.indexOf(neighbour)
  return { parentId, index: direction === -1 ? at : at + 1 }
}

/**
 * Resolves a drop **onto** a row (combine): onto a folder, the item becomes its
 * first child; onto a bookmark, the item takes that bookmark's place in the
 * bookmark's folder (directly before it).
 */
export function resolveDropOnto(
  rows: TreeRow[],
  vault: VaultPayload,
  draggedId: string,
  targetId: string,
): DropTarget | null {
  const target = rows.find((r) => r.id === targetId)
  if (!target || targetId === draggedId) return null
  if (target.type === 'folder') return { parentId: target.id, index: 0 }
  const order = orderWithout(vault, target.parentId, draggedId)
  const index = order.indexOf(target.id)
  return { parentId: target.parentId, index: index === -1 ? 0 : index }
}
