import { describe, expect, it } from 'vitest'
import { buildReorder } from './reorder'
import type { MenuItem } from './api'

const m = (item: string, rate = 10, disabled = 0): MenuItem => ({
  item, item_name: item, rate, special_dish: 0, disabled, item_image: null, course: null, course_label: null,
})

describe('buildReorder', () => {
  it('builds cart entries from the menu and keeps notes', () => {
    const r = buildReorder(
      { order: 'O1', items: [{ item: 'A', qty: 2, comment: 'no onion' }, { item: 'B', qty: 1 }], unavailable: [] },
      [m('A', 12), m('B', 5)],
    )
    expect(r.added).toBe(3)
    expect(r.cart.A).toEqual({ item: m('A', 12), qty: 2, comment: 'no onion' })
    expect(r.cart.B.comment).toBeUndefined()
    expect(r.unavailable).toEqual([])
  })
  it('reports server-unavailable names and lines missing from the menu', () => {
    const r = buildReorder(
      { order: 'O1', items: [{ item: 'A', qty: 1 }, { item: 'GONE', item_name: 'Old Dish', qty: 1 }], unavailable: ['Soup'] },
      [m('A')],
    )
    expect(r.added).toBe(1)
    expect(r.unavailable).toEqual(['Soup', 'Old Dish'])
  })
  it('adds nothing when every line is unavailable', () => {
    const r = buildReorder({ order: 'O1', items: [{ item: 'X', qty: 1 }], unavailable: [] }, [])
    expect(r.added).toBe(0)
    expect(r.cart).toEqual({})
  })
})
