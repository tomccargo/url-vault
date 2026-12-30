/** DOM id of a tree row, referenced by the tree's `aria-activedescendant`. */
export function treeRowDomId(id: string): string {
  return `tree-row-${id}`
}

/** ARIA tree-item attributes passed down to the row components. */
export interface RowAria {
  id: string
  level: number
  setSize: number
  posInSet: number
}

/**
 * Class for a row's action bar: visible on hover, and while the row is the
 * tree's focused row (so keyboard users see the buttons Tab reaches).
 */
export function rowActionsClass(isFocused: boolean | undefined): string {
  return `${isFocused ? 'flex' : 'hidden group-hover:flex'} items-center space-x-1 ml-2`
}
