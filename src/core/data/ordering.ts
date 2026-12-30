/**
 * Helpers for managing ordered arrays of child ids within folders.
 * Each folder has an ordered list of child ids (both bookmark and folder ids).
 */

/** Insert `id` at `index` in `order`. Returns a new array. */
export function insertAtPosition(order: string[], id: string, index: number): string[] {
  const clamped = Math.max(0, Math.min(index, order.length))
  const result = [...order]
  result.splice(clamped, 0, id)
  return result
}

/** Remove `id` from `order`. Returns a new array. No-op if not found. */
export function removeFromOrder(order: string[], id: string): string[] {
  return order.filter((item) => item !== id)
}

/** Move `id` to `newIndex` within `order`. Returns a new array. */
export function moveWithinOrder(order: string[], id: string, newIndex: number): string[] {
  const without = order.filter((item) => item !== id)
  const clamped = Math.max(0, Math.min(newIndex, without.length))
  without.splice(clamped, 0, id)
  return without
}

/**
 * Reconcile two orderings of the same folder's children after a merge.
 *
 * Strategy:
 *  - Keep `preferred` (the side whose order changed last) as the base order.
 *  - Insert the ids that appear only in `other` at the top, preserving their
 *    relative order (the project's "insert at top" rule: they are items the
 *    preferred side has not seen, typically new ones).
 *  - Drop duplicates and ids not in `validIds`.
 *
 * This does not decide which folder an item belongs to; the merge runs
 * `normalizeChildrenOrder` afterwards so every live item ends up exactly once,
 * in the order of the folder its parent pointer names.
 */
export function reconcileOrders(
  preferred: string[],
  other: string[],
  validIds: Set<string>,
): string[] {
  const base: string[] = []
  const inBase = new Set<string>()
  for (const id of preferred) {
    if (validIds.has(id) && !inBase.has(id)) {
      base.push(id)
      inBase.add(id)
    }
  }

  const top: string[] = []
  const inTop = new Set<string>()
  for (const id of other) {
    if (validIds.has(id) && !inBase.has(id) && !inTop.has(id)) {
      top.push(id)
      inTop.add(id)
    }
  }

  return [...top, ...base]
}
