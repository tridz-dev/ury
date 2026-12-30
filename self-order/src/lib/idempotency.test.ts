import { beforeEach, describe, expect, it } from 'vitest'
import { cartSignature, clearPendingOrder, isPendingFromLink, loadPendingOrder, savePendingOrder } from './idempotency'
import { sha256Hex } from './sha256'

const lines = [
  { item: 'TEA', qty: 2 },
  { item: 'CAKE', qty: 1, comment: 'no nuts' },
]

describe('unanswered order', () => {
  beforeEach(() => {
    sessionStorage.clear()
    clearPendingOrder('S1')
    clearPendingOrder('S2')
  })

  it('keeps one key and one send for the same cart (retry, double tap)', () => {
    expect(savePendingOrder('S1', lines)).toBe(savePendingOrder('S1', [...lines].reverse()))
    expect(loadPendingOrder('S1')?.sends).toHaveLength(1)
  })

  it('keeps the key for a changed cart, and every cart sent with it', () => {
    const first = savePendingOrder('S1', lines)
    const changed = [{ item: 'TEA', qty: 3 }]
    expect(savePendingOrder('S1', changed)).toBe(first)
    expect(loadPendingOrder('S1')?.sends).toEqual([lines, changed])
  })

  it('is stored for a reload, without the session token or the link', () => {
    const key = savePendingOrder('S1', lines, 'link-token')
    const raw = sessionStorage.getItem('ury_order_idem:' + sha256Hex('S1'))!
    expect(JSON.parse(raw)).toEqual({ key, sends: [lines], link: sha256Hex('link-token') })
    expect(isPendingFromLink('S1', 'link-token')).toBe(true)
    expect(isPendingFromLink('S1', 'another')).toBe(false)
    expect(isPendingFromLink('S2', 'link-token')).toBe(false)
  })

  it('starts a new key once the order was answered', () => {
    const first = savePendingOrder('S1', lines)
    clearPendingOrder('S1')
    expect(loadPendingOrder('S1')).toBeNull()
    expect(savePendingOrder('S1', lines)).not.toBe(first)
  })

  it('keeps sessions apart', () => {
    expect(savePendingOrder('S1', lines)).not.toBe(savePendingOrder('S2', lines))
  })

  it('tells carts apart by comment, variant and add-ons', () => {
    const sigs = [{}, { comment: 'hot' }, { variant: 'TEA-L' }, { addons: ['MILK'] }].map((o) =>
      cartSignature([{ item: 'TEA', qty: 1, ...o }]),
    )
    expect(new Set(sigs).size).toBe(4)
    expect(cartSignature([{ item: 'A', qty: 1 }])).toBe(cartSignature([{ item: 'A', qty: 1, comment: '' }]))
  })
})
