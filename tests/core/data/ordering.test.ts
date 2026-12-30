import { describe, it, expect } from 'vitest'
import {
  insertAtPosition,
  removeFromOrder,
  moveWithinOrder,
  reconcileOrders,
} from '@core/data/ordering'

describe('insertAtPosition', () => {
  it('inserts at the beginning', () => {
    expect(insertAtPosition(['b', 'c'], 'a', 0)).toEqual(['a', 'b', 'c'])
  })

  it('inserts at the end', () => {
    expect(insertAtPosition(['a', 'b'], 'c', 2)).toEqual(['a', 'b', 'c'])
  })

  it('inserts in the middle', () => {
    expect(insertAtPosition(['a', 'c'], 'b', 1)).toEqual(['a', 'b', 'c'])
  })

  it('clamps negative index to 0', () => {
    expect(insertAtPosition(['b'], 'a', -5)).toEqual(['a', 'b'])
  })

  it('clamps oversized index to end', () => {
    expect(insertAtPosition(['a'], 'b', 100)).toEqual(['a', 'b'])
  })

  it('inserts into an empty array', () => {
    expect(insertAtPosition([], 'a', 0)).toEqual(['a'])
  })

  it('does not mutate the original array', () => {
    const original = ['a', 'b']
    insertAtPosition(original, 'c', 1)
    expect(original).toEqual(['a', 'b'])
  })
})

describe('removeFromOrder', () => {
  it('removes an existing item', () => {
    expect(removeFromOrder(['a', 'b', 'c'], 'b')).toEqual(['a', 'c'])
  })

  it('returns same array contents when item not found', () => {
    expect(removeFromOrder(['a', 'b'], 'z')).toEqual(['a', 'b'])
  })

  it('handles empty array', () => {
    expect(removeFromOrder([], 'a')).toEqual([])
  })

  it('removes all occurrences if duplicated', () => {
    expect(removeFromOrder(['a', 'b', 'a'], 'a')).toEqual(['b'])
  })

  it('does not mutate the original array', () => {
    const original = ['a', 'b', 'c']
    removeFromOrder(original, 'b')
    expect(original).toEqual(['a', 'b', 'c'])
  })
})

describe('moveWithinOrder', () => {
  it('moves an item forward', () => {
    expect(moveWithinOrder(['a', 'b', 'c', 'd'], 'a', 2)).toEqual(['b', 'c', 'a', 'd'])
  })

  it('moves an item backward', () => {
    expect(moveWithinOrder(['a', 'b', 'c', 'd'], 'c', 0)).toEqual(['c', 'a', 'b', 'd'])
  })

  it('move to same position is stable', () => {
    expect(moveWithinOrder(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'b', 'c'])
  })

  it('move to end', () => {
    expect(moveWithinOrder(['a', 'b', 'c'], 'a', 2)).toEqual(['b', 'c', 'a'])
  })

  it('clamps oversized index', () => {
    expect(moveWithinOrder(['a', 'b', 'c'], 'a', 100)).toEqual(['b', 'c', 'a'])
  })

  it('does not mutate the original array', () => {
    const original = ['a', 'b', 'c']
    moveWithinOrder(original, 'a', 2)
    expect(original).toEqual(['a', 'b', 'c'])
  })
})

describe('reconcileOrders', () => {
  it('inserts items only the other side lists at the top, in their order', () => {
    const valid = new Set(['a', 'b', 'c', 'd'])
    expect(reconcileOrders(['a', 'b'], ['c', 'd'], valid)).toEqual(['c', 'd', 'a', 'b'])
    expect(reconcileOrders(['a', 'b'], ['c', 'a', 'd', 'b'], valid)).toEqual(['c', 'd', 'a', 'b'])
  })

  it('drops duplicates on both sides', () => {
    const valid = new Set(['a', 'b', 'c'])
    expect(reconcileOrders(['a', 'a', 'b'], ['c', 'c', 'b'], valid)).toEqual(['c', 'a', 'b'])
  })

  it('prefers the first ordering when items overlap', () => {
    const valid = new Set(['a', 'b', 'c'])
    expect(reconcileOrders(['c', 'a', 'b'], ['a', 'b', 'c'], valid)).toEqual(['c', 'a', 'b'])
  })

  it('filters out invalid ids', () => {
    const valid = new Set(['a', 'c'])
    expect(reconcileOrders(['a', 'b', 'c'], ['b', 'd'], valid)).toEqual(['a', 'c'])
  })

  it('handles empty preferred', () => {
    const valid = new Set(['x', 'y'])
    expect(reconcileOrders([], ['x', 'y'], valid)).toEqual(['x', 'y'])
  })

  it('handles empty other', () => {
    const valid = new Set(['x', 'y'])
    expect(reconcileOrders(['x', 'y'], [], valid)).toEqual(['x', 'y'])
  })

  it('handles both empty', () => {
    expect(reconcileOrders([], [], new Set())).toEqual([])
  })

  it('deduplicates ids present in both', () => {
    const valid = new Set(['a', 'b'])
    expect(reconcileOrders(['a', 'b'], ['a', 'b'], valid)).toEqual(['a', 'b'])
  })
})
